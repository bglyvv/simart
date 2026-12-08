package family

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// Game time: a game starts when the child opens it (startGameSession) and
// ends when it's completed (recordGamePlay with the session id). Closing a
// game half way doesn't stop the clock: opening it again the same day
// resumes the same session (same level, same puzzle, time still running), and
// the game's one play of the day is used from the moment it was opened.

// bakuMidnightSQL is the start of today in Baku, as a timestamptz.
const bakuMidnightSQL = `(date_trunc('day', now() AT TIME ZONE 'Asia/Baku') AT TIME ZONE 'Asia/Baku')`

type gameSessionDTO struct {
	ID         uuid.UUID `json:"id"`
	GameID     string    `json:"gameId"` // slug
	Difficulty string    `json:"difficulty"`
	StartedAt  time.Time `json:"startedAt"`
	// ElapsedSeconds is measured on the server, so the client's clock doesn't
	// matter for the timer.
	ElapsedSeconds int `json:"elapsedSeconds"`
	// Resumed is true when the game had already been opened today.
	Resumed bool `json:"resumed"`
}

func elapsedSince(t time.Time) int {
	return max(0, int(now().Sub(t).Seconds()))
}

// todayOpenSession is the child's unfinished session for a game opened today.
func todayOpenSession(ctx context.Context, q querier, childID, gameID uuid.UUID) (*gameSessionDTO, error) {
	var gs gameSessionDTO
	err := q.QueryRow(ctx,
		`SELECT id, difficulty, started_at FROM game_sessions
		  WHERE child_id = $1 AND game_id = $2 AND finished_at IS NULL AND started_at >= `+bakuMidnightSQL+`
		  ORDER BY started_at DESC LIMIT 1`, childID, gameID).Scan(&gs.ID, &gs.Difficulty, &gs.StartedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	gs.ElapsedSeconds = elapsedSince(gs.StartedAt)
	return &gs, nil
}

// startGameSession: POST /api/games/children/{childId}/sessions {gameId}.
// Opens the game (or resumes today's open session); 409 when the game was
// already completed today.
func (s *Service) startGameSession(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	var body struct {
		GameID string `json:"gameId"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	ctx := r.Context()
	var gameID uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT id FROM games WHERE slug = $1 AND NOT is_deleted LIMIT 1`, body.GameID).Scan(&gameID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Game '%s' was not found.", body.GameID))
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	levels, err := s.levelsFor(ctx, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	var out *gameSessionDTO
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockChild(ctx, tx, c.ID); err != nil {
			return err
		}
		var played bool
		if err := tx.QueryRow(ctx, playedTodaySQL, c.ID, gameID).Scan(&played); err != nil {
			return err
		}
		if played {
			return errPlayedToday
		}
		open, err := todayOpenSession(ctx, tx, c.ID, gameID)
		if err != nil {
			return err
		}
		if open != nil {
			open.Resumed = true
			out = open
			return nil
		}
		gs := gameSessionDTO{ID: uuid.New(), Difficulty: levels[body.GameID].Difficulty, StartedAt: now()}
		if gs.Difficulty == "" {
			gs.Difficulty = "easy"
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO game_sessions (id, child_id, game_id, difficulty, started_at) VALUES ($1,$2,$3,$4,$5)`,
			gs.ID, c.ID, gameID, gs.Difficulty, gs.StartedAt); err != nil {
			return err
		}
		out = &gs
		return nil
	})
	if errors.Is(err, errPlayedToday) {
		httpx.Error(w, http.StatusConflict, playedTodayMessage)
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out.GameID = body.GameID
	httpx.JSON(w, http.StatusOK, out)
}

// openGameSessions: GET /api/games/children/{childId}/sessions — games opened
// today and not completed yet (their clocks are still running).
func (s *Service) openGameSessions(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT gs.id, g.slug, gs.difficulty, gs.started_at FROM game_sessions gs
		   JOIN games g ON g.id = gs.game_id AND NOT g.is_deleted
		  WHERE gs.child_id = $1 AND gs.finished_at IS NULL AND gs.started_at >= `+bakuMidnightSQL+`
		  ORDER BY gs.started_at`, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []gameSessionDTO{}
	for rows.Next() {
		var gs gameSessionDTO
		if err := rows.Scan(&gs.ID, &gs.GameID, &gs.Difficulty, &gs.StartedAt); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		gs.ElapsedSeconds = elapsedSince(gs.StartedAt)
		gs.Resumed = true
		out = append(out, gs)
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// durationSeconds is the time from opening a game to completing it (nil for
// plays recorded without a session, e.g. from before game time existed).
func durationSeconds(startedAt *time.Time, playedAt time.Time) *int {
	if startedAt == nil {
		return nil
	}
	d := max(0, int(math.Round(playedAt.Sub(*startedAt).Seconds())))
	return &d
}
