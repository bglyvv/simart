package family

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/dates"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// ================================================================ focus mode

const (
	minLockMinutes     = 1
	maxLockMinutes     = 180
	maxScreenTimeDelta = 300 // seconds per report; the player reports every few seconds
)

type focusLockDTO struct {
	ID            uuid.UUID `json:"id"`
	ChildID       uuid.UUID `json:"childId"`
	StartedAt     time.Time `json:"startedAt"`
	LockedUntil   time.Time `json:"lockedUntil"`
	Minutes       int       `json:"minutes"`
	TriggerReason string    `json:"triggerReason"`
}

type screenTimeDTO struct {
	Date         dates.Date `json:"date"`
	TotalSeconds int        `json:"totalSeconds"`
}

func (s *Service) activeLock(r *http.Request, q querier, childID uuid.UUID) (*focusLockDTO, error) {
	var l focusLockDTO
	err := q.QueryRow(r.Context(),
		`SELECT id, child_id, started_at, locked_until, minutes, trigger_reason FROM focus_sessions
		 WHERE child_id = $1 AND locked_until > $2 ORDER BY locked_until DESC LIMIT 1`, childID, now()).
		Scan(&l.ID, &l.ChildID, &l.StartedAt, &l.LockedUntil, &l.Minutes, &l.TriggerReason)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &l, err
}

// startLock starts the video-limit lock. Idempotent: an active lock is
// returned as it is, never stacked.
func (s *Service) startLock(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	var body struct {
		Minutes int     `json:"minutes"`
		Reason  *string `json:"reason"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	if body.Minutes < minLockMinutes || body.Minutes > maxLockMinutes {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf(
			"Lock duration %d minutes is outside the allowed range (%d-%d).", body.Minutes, minLockMinutes, maxLockMinutes))
		return
	}
	reason := ""
	if body.Reason != nil {
		reason = *body.Reason
	}
	ctx := r.Context()
	var lock *focusLockDTO
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockChild(ctx, tx, c.ID); err != nil {
			return err
		}
		existing, err := s.activeLock(r, tx, c.ID)
		if err != nil || existing != nil {
			lock = existing
			return err
		}
		start := now()
		lock = &focusLockDTO{ID: uuid.New(), ChildID: c.ID, StartedAt: start,
			LockedUntil: start.Add(time.Duration(body.Minutes) * time.Minute), Minutes: body.Minutes, TriggerReason: reason}
		_, err = tx.Exec(ctx,
			`INSERT INTO focus_sessions (id, child_id, started_at, locked_until, minutes, trigger_reason) VALUES ($1,$2,$3,$4,$5,$6)`,
			lock.ID, lock.ChildID, lock.StartedAt, lock.LockedUntil, lock.Minutes, lock.TriggerReason)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, lock)
}

// activeLockHandler: 204 when there's no active lock (routine, not missing).
func (s *Service) activeLockHandler(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	lock, err := s.activeLock(r, s.pool, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if lock == nil {
		httpx.NoContent(w)
		return
	}
	httpx.JSON(w, http.StatusOK, lock)
}

// addScreenTime adds real playback seconds to the child's total for a day.
func (s *Service) addScreenTime(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	var body struct {
		Date         dates.Date `json:"date"`
		SecondsDelta int        `json:"secondsDelta"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	if body.SecondsDelta < 1 || body.SecondsDelta > maxScreenTimeDelta {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf(
			"Screen time delta %d seconds is outside the allowed range (1-%d).", body.SecondsDelta, maxScreenTimeDelta))
		return
	}
	if body.Date.IsZero() {
		body.Date = dates.Date{Time: time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC)}
	}
	ctx := r.Context()
	var total int
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockChild(ctx, tx, c.ID); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx,
			`UPDATE screen_time_entries SET total_seconds = total_seconds + $3 WHERE child_id = $1 AND date = $2`,
			c.ID, body.Date.Time, body.SecondsDelta)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			if _, err := tx.Exec(ctx,
				`INSERT INTO screen_time_entries (id, child_id, date, total_seconds) VALUES ($1,$2,$3,$4)`,
				uuid.New(), c.ID, body.Date.Time, body.SecondsDelta); err != nil {
				return err
			}
		}
		return tx.QueryRow(ctx, `SELECT total_seconds FROM screen_time_entries WHERE child_id = $1 AND date = $2 LIMIT 1`,
			c.ID, body.Date.Time).Scan(&total)
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, screenTimeDTO{Date: body.Date, TotalSeconds: total})
}

func (s *Service) screenTime(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	date, ok := queryDate(w, r, "date")
	if !ok {
		return
	}
	total := 0
	err := s.pool.QueryRow(r.Context(),
		`SELECT total_seconds FROM screen_time_entries WHERE child_id = $1 AND date = $2 LIMIT 1`, c.ID, date.Time).Scan(&total)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, screenTimeDTO{Date: date, TotalSeconds: total})
}

// ================================================================ games

type gamePlayDTO struct {
	ID        uuid.UUID `json:"id"`
	GameID    string    `json:"gameId"` // the game's slug
	Axis      string    `json:"axis"`
	Score     int       `json:"score"`
	XPAwarded int       `json:"xpAwarded"`
	PlayedAt  time.Time `json:"playedAt"`
	// Difficulty the play counted at ("" for plays from before levels).
	Difficulty string `json:"difficulty"`
	// Level is the child's level in this game after this play (only in the
	// response to recording one).
	Level *gameLevel `json:"level,omitempty"`
}

// gameXP mirrors the frontend's formula: 5 + score/5, rounded half away from
// zero, between 5 and 25.
func gameXP(score int) int {
	xp := int(math.Round(5 + float64(score)/5.0))
	return min(max(xp, 5), 25)
}

func (s *Service) recordGamePlay(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	var body struct {
		GameID     string `json:"gameId"`
		Score      int    `json:"score"`
		Difficulty string `json:"difficulty"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	if body.Score < 0 || body.Score > 100 {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Score %d is outside the allowed range (0-100).", body.Score))
		return
	}
	ctx := r.Context()
	var gameID uuid.UUID
	var title, axis string
	err := s.pool.QueryRow(ctx, `SELECT id, title, axis FROM games WHERE slug = $1 AND NOT is_deleted LIMIT 1`, body.GameID).
		Scan(&gameID, &title, &axis)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Game '%s' was not found.", body.GameID))
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if body.Difficulty != "" && !validLevel(body.Difficulty) {
		httpx.Error(w, http.StatusBadRequest, "Çətinlik səviyyəsi easy, medium və ya hard olmalıdır.")
		return
	}
	levels, err := s.levelsFor(ctx, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	current := levels[body.GameID]
	// A play counts at the level it was played at, but never above the
	// child's current level (no claiming "hard" for an easy round's XP).
	difficulty := body.Difficulty
	if difficulty != "" {
		difficulty = minLevel(difficulty, current.Difficulty)
	}
	play := gamePlayDTO{ID: uuid.New(), GameID: body.GameID, Axis: axis, Score: body.Score,
		XPAwarded: gameXPAt(body.Score, difficulty), PlayedAt: now(), Difficulty: difficulty}
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO game_results (id, child_id, game_id, score, played_at, difficulty) VALUES ($1,$2,$3,$4,$5,NULLIF($6, ''))`,
			play.ID, c.ID, gameID, play.Score, play.PlayedAt, difficulty); err != nil {
			return err
		}
		return addXP(ctx, tx, c.ID, play.XPAwarded, "Oyun: "+title, sourceGame, play.ID)
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if after, err := s.levelsFor(ctx, c.ID); err == nil {
		lv := after[body.GameID]
		play.Level = &lv
	}
	httpx.JSON(w, http.StatusOK, play)
}

func (s *Service) gamePlays(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	limit, ok := queryLimit(w, r, 30)
	if !ok {
		return
	}
	ctx := r.Context()
	rows, err := s.pool.Query(ctx,
		`SELECT gr.id, g.slug, g.axis, gr.score, gr.played_at, coalesce(gr.difficulty, '') FROM game_results gr
		 JOIN games g ON g.id = gr.game_id AND NOT g.is_deleted
		 WHERE gr.child_id = $1 ORDER BY gr.played_at DESC LIMIT $2`, c.ID, limit)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := []gamePlayDTO{}
	var ids []uuid.UUID
	for rows.Next() {
		var p gamePlayDTO
		if err := rows.Scan(&p.ID, &p.GameID, &p.Axis, &p.Score, &p.PlayedAt, &p.Difficulty); err != nil {
			rows.Close()
			httpx.Internal(w, r, err)
			return
		}
		out = append(out, p)
		ids = append(ids, p.ID)
	}
	rows.Close()
	paid, err := xpBySource(ctx, s.pool, sourceGame, ids)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	for i := range out {
		out[i].XPAwarded = paid[out[i].ID]
	}
	httpx.JSON(w, http.StatusOK, out)
}

// ================================================================ watch progress

type watchProgressDTO struct {
	YoutubeVideoID string `json:"youtubeVideoId"`
	WatchedPct     int    `json:"watchedPct"`
}

// watchProgress lists the child's progress on videos that are still listed.
func (s *Service) watchProgress(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT v.youtube_video_id, wp.watched_pct FROM watch_progresses wp
		 JOIN videos v ON v.id = wp.video_id AND NOT v.is_deleted
		 WHERE wp.child_id = $1`, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []watchProgressDTO{}
	for rows.Next() {
		var p watchProgressDTO
		if err := rows.Scan(&p.YoutubeVideoID, &p.WatchedPct); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		out = append(out, p)
	}
	httpx.JSON(w, http.StatusOK, out)
}

// upsertWatchProgress keeps the highest percentage ever reported (scrubbing
// back never lowers it).
func (s *Service) upsertWatchProgress(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	var body watchProgressDTO
	if !httpx.Decode(w, r, &body) {
		return
	}
	if body.WatchedPct < 0 || body.WatchedPct > 100 {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Watched percentage %d must be between 0 and 100.", body.WatchedPct))
		return
	}
	ctx := r.Context()
	var videoID uuid.UUID
	// Deleted videos included, as in .NET: progress on a hidden video is kept.
	err := s.pool.QueryRow(ctx, `SELECT id FROM videos WHERE youtube_video_id = $1 LIMIT 1`, body.YoutubeVideoID).Scan(&videoID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Video '%s' was not found.", body.YoutubeVideoID))
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	merged := body.WatchedPct
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockChild(ctx, tx, c.ID); err != nil {
			return err
		}
		var existing int
		err := tx.QueryRow(ctx,
			`SELECT watched_pct FROM watch_progresses WHERE child_id = $1 AND video_id = $2 LIMIT 1`, c.ID, videoID).Scan(&existing)
		if errors.Is(err, pgx.ErrNoRows) {
			_, err = tx.Exec(ctx,
				`INSERT INTO watch_progresses (id, child_id, parent_id, video_id, watched_pct, updated_at) VALUES ($1,$2,NULL,$3,$4,$5)`,
				uuid.New(), c.ID, videoID, merged, now())
			return err
		}
		if err != nil {
			return err
		}
		merged = max(existing, body.WatchedPct)
		_, err = tx.Exec(ctx,
			`UPDATE watch_progresses SET watched_pct = $3, updated_at = $4 WHERE child_id = $1 AND video_id = $2`,
			c.ID, videoID, merged, now())
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, watchProgressDTO{YoutubeVideoID: body.YoutubeVideoID, WatchedPct: merged})
}
