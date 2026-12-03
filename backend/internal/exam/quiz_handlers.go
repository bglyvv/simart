package exam

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// playerTokenHeader carries a quiz player's secret (no account, no JWT).
const playerTokenHeader = "X-Player-Token"

// hubError maps hub errors to status codes; their text is already Azerbaijani.
func hubError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, errNotHost):
		httpx.Status(w, http.StatusForbidden)
	case errors.Is(err, errSessionNotFound), errors.Is(err, errPlayerUnknown):
		httpx.Error(w, http.StatusNotFound, err.Error())
	case errors.Is(err, errSessionEnded):
		httpx.Error(w, http.StatusGone, err.Error())
	case errors.Is(err, errNickname):
		httpx.Error(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, errNicknameTaken), errors.Is(err, errFull), errors.Is(err, errBadAction),
		errors.Is(err, errNotQuestion), errors.Is(err, errAlreadyAnswered), errors.Is(err, errTooLate):
		httpx.Error(w, http.StatusConflict, err.Error())
	case errors.Is(err, context.Canceled):
		// the client went away mid long-poll
	default:
		httpx.Internal(w, r, err)
	}
}

// afterParam is the long-poll's ?after=<version> (-1, i.e. "answer at once",
// when missing).
func afterParam(r *http.Request) int64 {
	v, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil {
		return -1
	}
	return v
}

// ---------------------------------------------------------------- host

func (s *Service) createSession(w http.ResponseWriter, r *http.Request) {
	o, ok := authorOf(w, r)
	if !ok {
		return
	}
	var body struct {
		ExamID uuid.UUID `json:"examId"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	ctx := r.Context()
	e, err := s.examByID(ctx, body.ExamID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if e == nil {
		httpx.Error(w, http.StatusNotFound, "Viktorina tapılmadı.")
		return
	}
	if e.ownerType != o.Type || e.ownerID != o.ID {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	if e.Kind != kindQuiz {
		httpx.Error(w, http.StatusBadRequest, "Yalnız viktorina canlı keçirilə bilər.")
		return
	}
	questions, err := loadQuestions(ctx, s.pool, e.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	live := make([]liveQuestion, 0, len(questions))
	for _, q := range questions {
		limit := defaultQuizSeconds
		if q.TimeLimitSeconds != nil {
			limit = *q.TimeLimitSeconds
		}
		lq := liveQuestion{ID: q.ID, Type: q.Type, Text: q.Text, Limit: time.Duration(limit) * time.Second,
			DoublePoints: q.DoublePoints}
		for _, opt := range q.Options {
			lq.Options = append(lq.Options, liveOption{ID: opt.ID, Text: opt.Text, Correct: opt.IsCorrect})
		}
		live = append(live, lq)
	}
	if len(live) == 0 {
		httpx.Error(w, http.StatusBadRequest, "Viktorinada sual yoxdur.")
		return
	}
	id := uuid.New()
	sess := s.hub.create(id, e.ID, o, e.Title, live, quizSettings{RevealEach: e.QuizRevealEach, RevealEnd: e.QuizRevealEnd, AutoAdvance: e.QuizAutoAdvance})
	if _, err := s.pool.Exec(ctx,
		`INSERT INTO quiz_sessions (id, exam_id, host_type, host_id, pin, started_at) VALUES ($1, $2, $3, $4, $5, $6)`,
		id, e.ID, o.Type, o.ID, sess.Pin, now()); err != nil {
		s.hub.remove(id)
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/quiz/sessions/"+id.String(), map[string]any{"sessionId": id, "pin": sess.Pin})
}

func (s *Service) hostState(w http.ResponseWriter, r *http.Request) {
	o, ok := authorOf(w, r)
	if !ok {
		return
	}
	id, ok := httpx.PathUUID(w, r, "sessionId")
	if !ok {
		return
	}
	v, err := s.hub.hostState(r.Context(), id, o, afterParam(r))
	if err != nil {
		hubError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, v)
}

func (s *Service) hostAction(action string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		o, ok := authorOf(w, r)
		if !ok {
			return
		}
		id, ok := httpx.PathUUID(w, r, "sessionId")
		if !ok {
			return
		}
		if err := s.hub.act(id, o, action); err != nil {
			hubError(w, r, err)
			return
		}
		httpx.NoContent(w)
	}
}

type pastSessionDTO struct {
	SessionID   uuid.UUID  `json:"sessionId"`
	ExamTitle   string     `json:"examTitle"`
	StartedAt   time.Time  `json:"startedAt"`
	EndedAt     *time.Time `json:"endedAt"`
	PlayerCount int        `json:"playerCount"`
	Podium      []rankView `json:"podium"`
}

// pastSessions lists the host's last 50 quiz sessions with their top three.
func (s *Service) pastSessions(w http.ResponseWriter, r *http.Request) {
	o, ok := authorOf(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	rows, err := s.pool.Query(ctx,
		`SELECT qs.id, e.title, qs.started_at, qs.ended_at, (SELECT count(*) FROM quiz_players p WHERE p.session_id = qs.id)
		 FROM quiz_sessions qs JOIN exams e ON e.id = qs.exam_id
		 WHERE qs.host_type = $1 AND qs.host_id = $2 AND qs.ended_at IS NOT NULL
		 ORDER BY qs.started_at DESC LIMIT 50`, o.Type, o.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pastSessionDTO, error) {
		var x pastSessionDTO
		err := row.Scan(&x.SessionID, &x.ExamTitle, &x.StartedAt, &x.EndedAt, &x.PlayerCount)
		x.Podium = []rankView{}
		return x, err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if len(list) == 0 {
		httpx.JSON(w, http.StatusOK, []pastSessionDTO{})
		return
	}
	ids := make([]uuid.UUID, len(list))
	index := map[uuid.UUID]int{}
	for i, x := range list {
		ids[i] = x.SessionID
		index[x.SessionID] = i
	}
	rows, err = s.pool.Query(ctx,
		`SELECT session_id, nickname, score, rank FROM quiz_players
		 WHERE session_id = ANY($1) AND rank <= 3 ORDER BY rank, nickname`, ids)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var sid uuid.UUID
		var rv rankView
		if err := rows.Scan(&sid, &rv.Nickname, &rv.Score, &rv.Rank); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if i, ok := index[sid]; ok {
			list[i].Podium = append(list[i].Podium, rv)
		}
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

// persistQuizResults saves a finished quiz's standings. It runs after the
// hub's lock is released, with its own timeout (the host's request may end).
func (s *Service) persistQuizResults(sessionID uuid.UUID, endedAt time.Time, results []QuizResult) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE quiz_sessions SET ended_at = $2 WHERE id = $1 AND ended_at IS NULL`, sessionID, endedAt)
		if err != nil || tag.RowsAffected() == 0 {
			return err // already saved
		}
		b := &pgx.Batch{}
		for _, res := range results {
			b.Queue(`INSERT INTO quiz_players (id, session_id, nickname, score, rank) VALUES ($1, $2, $3, $4, $5)`,
				res.PlayerID, sessionID, res.Nickname, res.Score, res.Rank)
		}
		return tx.SendBatch(ctx, b).Close()
	})
	if err != nil {
		slog.Error("saving quiz results failed", "session", sessionID, "err", err)
	}
}

// ---------------------------------------------------------------- players (no account)

func (s *Service) checkPin(w http.ResponseWriter, r *http.Request) {
	title, err := s.hub.check(r.PathValue("pin"))
	if err != nil {
		hubError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"title": title})
}

func (s *Service) joinQuiz(w http.ResponseWriter, r *http.Request) {
	if !s.joinLimiter.Allow(httpx.ClientIP(r)) {
		httpx.Error(w, http.StatusTooManyRequests, "Çox cəhd edildi. Bir az sonra yenidən yoxlayın.")
		return
	}
	var body struct {
		Nickname string `json:"nickname"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	pin := r.PathValue("pin")
	token, err := s.hub.join(pin, body.Nickname)
	if err != nil {
		hubError(w, r, err)
		return
	}
	title, _ := s.hub.check(pin)
	httpx.JSON(w, http.StatusOK, map[string]string{"token": token, "title": title})
}

func (s *Service) playerState(w http.ResponseWriter, r *http.Request) {
	v, err := s.hub.playerState(r.Context(), r.Header.Get(playerTokenHeader), afterParam(r))
	if err != nil {
		hubError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, v)
}

func (s *Service) playerAnswer(w http.ResponseWriter, r *http.Request) {
	var body struct {
		OptionIDs []uuid.UUID `json:"optionIds"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	if err := s.hub.answer(r.Header.Get(playerTokenHeader), body.OptionIDs); err != nil {
		hubError(w, r, err)
		return
	}
	httpx.NoContent(w)
}
