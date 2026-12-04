package lesson

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/httpx"
)

const (
	maxSignalBytes = 64 << 10
	maxBoardBytes  = 4 << 20
	maxImageBytes  = 8 << 20
	maxBoardImages = 50
)

var pngMagic = []byte("\x89PNG\r\n\x1a\n")

type boardRef struct {
	ID       uuid.UUID `json:"id"`
	Position int       `json:"position"`
}

type lessonDTO struct {
	ID          uuid.UUID       `json:"id"`
	Title       string          `json:"title"`
	ClassID     uuid.UUID       `json:"classId"`
	ClassName   string          `json:"className"`
	TeacherName string          `json:"teacherName"`
	StartedAt   time.Time       `json:"startedAt"`
	EndedAt     *time.Time      `json:"endedAt"`
	Live        bool            `json:"live"`
	Boards      json.RawMessage `json:"boards"`
}

func (s *Service) iceServers(w http.ResponseWriter, _ *http.Request, _ viewer) {
	httpx.JSON(w, http.StatusOK, s.ice)
}

// listLessons is the history: newest first, with each lesson's board pictures.
func (s *Service) listLessons(w http.ResponseWriter, r *http.Request, where string, arg uuid.UUID) {
	rows, err := s.pool.Query(r.Context(),
		`SELECT l.id, l.title, l.class_id, coalesce(cl.name, ''), coalesce(t.full_name, ''), l.started_at, l.ended_at,
		        coalesce((SELECT json_agg(json_build_object('id', b.id, 'position', b.position) ORDER BY b.position)
		                    FROM lesson_boards b WHERE b.lesson_id = l.id), '[]'::json)
		   FROM lessons l
		   LEFT JOIN classes cl ON cl.id = l.class_id
		   LEFT JOIN teachers t ON t.id = l.teacher_id
		  WHERE `+where+`
		  ORDER BY l.started_at DESC LIMIT 100`, arg)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (lessonDTO, error) {
		var l lessonDTO
		var boards []byte
		err := row.Scan(&l.ID, &l.Title, &l.ClassID, &l.ClassName, &l.TeacherName, &l.StartedAt, &l.EndedAt, &boards)
		l.Boards = boards
		l.Live = l.EndedAt == nil
		return l, err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if list == nil {
		list = []lessonDTO{}
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (s *Service) teacherLessons(w http.ResponseWriter, r *http.Request, v viewer) {
	s.listLessons(w, r, `l.teacher_id = $1`, v.teacherID)
}

// childLessons: lessons for the classes the student is in now (live first
// in the UI, by the `live` flag).
func (s *Service) childLessons(w http.ResponseWriter, r *http.Request, v viewer) {
	s.listLessons(w, r, `NOT cl.is_deleted AND EXISTS (SELECT 1 FROM class_members cm
	                       WHERE cm.class_id = l.class_id AND cm.child_id = $1)`, v.childID)
}

// startLesson starts a live lesson for one of the teacher's classes. A
// teacher has one live lesson at a time: if one is running, it's returned
// (200) so the teacher goes back to it.
func (s *Service) startLesson(w http.ResponseWriter, r *http.Request, v viewer) {
	var in struct {
		ClassID uuid.UUID `json:"classId"`
		Title   string    `json:"title"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	title, problem := cleanTitle(in.Title)
	if problem != "" {
		httpx.Error(w, http.StatusBadRequest, problem)
		return
	}
	var running uuid.UUID
	err := s.pool.QueryRow(r.Context(),
		`SELECT id FROM lessons WHERE teacher_id = $1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`, v.teacherID).Scan(&running)
	if err == nil {
		l, err := s.lessonFor(r.Context(), v, running)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusOK, toDTO(l))
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		httpx.Internal(w, r, err)
		return
	}
	var className string
	err = s.pool.QueryRow(r.Context(),
		`SELECT name FROM classes WHERE id = $1 AND teacher_id = $2 AND NOT is_deleted`, in.ClassID, v.teacherID).Scan(&className)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusBadRequest, "Siniflərinizdən birini seçin.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	id := uuid.New()
	if _, err := s.pool.Exec(r.Context(),
		`INSERT INTO lessons (id, teacher_id, class_id, title, started_at) VALUES ($1, $2, $3, $4, $5)`,
		id, v.teacherID, in.ClassID, title, time.Now().UTC()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.hub.open(id, v.teacherID)
	l, err := s.lessonFor(r.Context(), v, id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, toDTO(l))
}

func toDTO(l *lessonInfo) lessonDTO {
	return lessonDTO{ID: l.ID, Title: l.Title, ClassID: l.ClassID, ClassName: l.ClassName, TeacherName: l.TeacherName,
		StartedAt: l.StartedAt, EndedAt: l.EndedAt, Live: l.live(), Boards: json.RawMessage("[]")}
}

func (s *Service) endLesson(w http.ResponseWriter, r *http.Request, v viewer) {
	l, ok := s.lesson(w, r, v)
	if !ok {
		return
	}
	if _, err := s.pool.Exec(r.Context(),
		`UPDATE lessons SET ended_at = $2 WHERE id = $1 AND ended_at IS NULL`, l.ID, time.Now().UTC()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.hub.end(l.ID)
	httpx.NoContent(w)
}

type stateDTO struct {
	Lesson lessonDTO `json:"lesson"`
	liveDTO
}

// state is the long-poll: GET .../state?v=<version>&s=<last signal seq>
// (&epoch=<id of the teacher's page>) answers as soon as the room changes or
// a message for the asker arrives, or after ~25 s. Polling is also how
// presence works: a student joins with their first poll.
func (s *Service) state(w http.ResponseWriter, r *http.Request, v viewer) {
	l, ok := s.lesson(w, r, v)
	if !ok {
		return
	}
	if !l.live() {
		httpx.JSON(w, http.StatusOK, stateDTO{Lesson: toDTO(l), liveDTO: liveDTO{Ended: true,
			Participants: []participantDTO{}, Signals: []signal{}}})
		return
	}
	q := r.URL.Query()
	ver, err := strconv.ParseInt(q.Get("v"), 10, 64)
	if err != nil {
		ver = -1
	}
	seq, _ := strconv.ParseInt(q.Get("s"), 10, 64)
	rm := s.hub.open(l.ID, l.TeacherID)
	var me *uuid.UUID
	if v.isTeacher() {
		s.hub.seenTeacher(rm, q.Get("epoch"))
	} else {
		s.hub.seenChild(rm, v.childID, v.name, v.avatar)
		me = &v.childID
	}
	s.hub.wait(r.Context(), rm, v.mailKey(), ver, seq, pollTimeout)
	if v.isTeacher() {
		s.hub.seenTeacher(rm, "")
	} else {
		s.hub.seenChild(rm, v.childID, v.name, v.avatar)
	}
	snap := s.hub.snapshot(rm, v.mailKey(), me, seq)
	dto := toDTO(l)
	dto.Live = !snap.Ended
	httpx.JSON(w, http.StatusOK, stateDTO{Lesson: dto, liveDTO: snap})
}

// signal passes a connection-setup message: the teacher to a student
// ({to: childId}), a student always to the teacher.
func (s *Service) signal(w http.ResponseWriter, r *http.Request, v viewer) {
	_, rm, ok := s.liveRoom(w, r, v)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxSignalBytes)
	var in struct {
		To   string          `json:"to"`
		Data json.RawMessage `json:"data"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	if len(in.Data) == 0 {
		httpx.Error(w, http.StatusBadRequest, "Boş mesaj.")
		return
	}
	if v.isTeacher() {
		if _, err := uuid.Parse(in.To); err != nil {
			httpx.Error(w, http.StatusBadRequest, "Şagird seçilməyib.")
			return
		}
		s.hub.send(rm, in.To, teacherMail, in.Data)
	} else {
		s.hub.send(rm, teacherMail, v.childID.String(), in.Data)
	}
	httpx.NoContent(w)
}

// setPermissions: PUT .../participants/{childId} {mic, pen}.
func (s *Service) setPermissions(w http.ResponseWriter, r *http.Request, v viewer) {
	_, rm, ok := s.liveRoom(w, r, v)
	if !ok {
		return
	}
	childID, ok := httpx.PathUUID(w, r, "participantId")
	if !ok {
		return
	}
	var in struct {
		Mic bool `json:"mic"`
		Pen bool `json:"pen"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	if !s.hub.setPermissions(rm, childID, in.Mic, in.Pen) {
		httpx.Error(w, http.StatusNotFound, "Şagird dərsdə deyil.")
		return
	}
	httpx.NoContent(w)
}

func (s *Service) raiseHand(w http.ResponseWriter, r *http.Request, v viewer) {
	_, rm, ok := s.liveRoom(w, r, v)
	if !ok {
		return
	}
	var in struct {
		Raised bool `json:"raised"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	if !s.hub.setHand(rm, v.childID, in.Raised) {
		httpx.Error(w, http.StatusConflict, "Əvvəlcə dərsə qoşulun.")
		return
	}
	httpx.NoContent(w)
}

// putBoard stores the teacher's copy of the board (JSON, any shape the
// frontend uses) for students without a direct connection.
func (s *Service) putBoard(w http.ResponseWriter, r *http.Request, v viewer) {
	_, rm, ok := s.liveRoom(w, r, v)
	if !ok {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBoardBytes))
	if err != nil {
		httpx.Error(w, http.StatusRequestEntityTooLarge, "Lövhə çox böyükdür.")
		return
	}
	if !json.Valid(body) {
		httpx.Error(w, http.StatusBadRequest, "Lövhə oxunmadı.")
		return
	}
	s.hub.setBoard(rm, body)
	httpx.NoContent(w)
}

func (s *Service) getBoard(w http.ResponseWriter, r *http.Request, v viewer) {
	_, rm, ok := s.liveRoom(w, r, v)
	if !ok {
		return
	}
	board, version := s.hub.getBoard(rm)
	if board == nil {
		board = json.RawMessage("null")
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"version": version, "board": board})
}

// saveBoardImage stores a PNG of the board (the body itself, image/png):
// at the end of the lesson and before each clear.
func (s *Service) saveBoardImage(w http.ResponseWriter, r *http.Request, v viewer) {
	l, ok := s.lesson(w, r, v)
	if !ok {
		return
	}
	png, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxImageBytes))
	if err != nil {
		httpx.Error(w, http.StatusRequestEntityTooLarge, "Şəkil ən çox 8 MB ola bilər.")
		return
	}
	if !bytes.HasPrefix(png, pngMagic) {
		httpx.Error(w, http.StatusBadRequest, "Şəkil PNG olmalıdır.")
		return
	}
	var ref boardRef
	err = pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		// one at a time per lesson, so positions don't clash
		if _, err := tx.Exec(r.Context(), `SELECT pg_advisory_xact_lock(hashtext($1))`, l.ID.String()); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(r.Context(),
			`SELECT count(*), coalesce(max(position), 0) + 1 FROM lesson_boards WHERE lesson_id = $1`, l.ID).
			Scan(&n, &ref.Position); err != nil {
			return err
		}
		if n >= maxBoardImages {
			return errTooMany
		}
		ref.ID = uuid.New()
		_, err := tx.Exec(r.Context(),
			`INSERT INTO lesson_boards (id, lesson_id, position, png, created_at) VALUES ($1, $2, $3, $4, $5)`,
			ref.ID, l.ID, ref.Position, png, time.Now().UTC())
		return err
	})
	if errors.Is(err, errTooMany) {
		httpx.Error(w, http.StatusConflict, "Bir dərsdə ən çox 50 lövhə şəkli saxlanıla bilər.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, ref)
}

var errTooMany = errors.New("too many board images")

func (s *Service) boardImage(w http.ResponseWriter, r *http.Request, v viewer) {
	l, ok := s.lesson(w, r, v)
	if !ok {
		return
	}
	boardID, ok := httpx.PathUUID(w, r, "boardId")
	if !ok {
		return
	}
	var png []byte
	err := s.pool.QueryRow(r.Context(),
		`SELECT png FROM lesson_boards WHERE id = $1 AND lesson_id = $2`, boardID, l.ID).Scan(&png)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "Şəkil tapılmadı.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = w.Write(png)
}
