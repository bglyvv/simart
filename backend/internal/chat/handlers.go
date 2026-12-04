package chat

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"simart/internal/platform/httpx"
)

// ---------------------------------------------------------------- reading

const convCols = `c.id, c.kind, c.title, c.teacher_id, coalesce(t.full_name, ''), c.teacher_only,
	c.teacher_last_read_seq, c.created_at, c.child_id`

// msgCols/msgFrom read messages with their sender's name and avatar. A
// removed message's text is never sent.
const msgCols = `m.id, m.seq, m.conversation_id, m.sender_type, m.sender_id,
	coalesce(ch.name, t.full_name, ''), coalesce(ch.avatar_emoji, ''),
	CASE WHEN m.deleted_at IS NULL THEN m.body ELSE '' END, m.created_at, m.deleted_at IS NOT NULL`
const msgFrom = ` FROM chat_messages m
	LEFT JOIN children ch ON m.sender_type = 'child' AND ch.id = m.sender_id
	LEFT JOIN teachers t ON m.sender_type = 'teacher' AND t.id = m.sender_id`

func scanMessage(row pgx.Row) (messageDTO, error) {
	var m messageDTO
	err := row.Scan(&m.ID, &m.Seq, &m.ConversationID, &m.SenderType, &m.SenderID,
		&m.SenderName, &m.SenderAvatar, &m.Body, &m.CreatedAt, &m.Deleted)
	return m, err
}

// conversations returns what the viewer can see, newest activity first, or
// just conversation `only` (nil when not visible). The list leaves out direct
// chats with no messages yet (the one who opened it still gets it by id).
func (s *Service) conversations(ctx context.Context, v viewer, only *uuid.UUID) ([]*conversationDTO, error) {
	var rows pgx.Rows
	var err error
	if v.isTeacher() {
		rows, err = s.pool.Query(ctx, `SELECT `+convCols+`,
		     (SELECT count(*) FROM chat_messages m WHERE m.conversation_id = c.id AND m.seq > c.teacher_last_read_seq
		         AND m.sender_type <> 'teacher' AND m.deleted_at IS NULL)
		   FROM chat_conversations c LEFT JOIN teachers t ON t.id = c.teacher_id
		  WHERE c.teacher_id = $1 AND NOT c.is_deleted AND ($2::uuid IS NULL OR c.id = $2)`, v.teacherID, only)
	} else {
		// a student sees a conversation only while they're in one of its
		// teacher's classes and the teacher's account is active
		rows, err = s.pool.Query(ctx, `SELECT `+convCols+`,
		     (SELECT count(*) FROM chat_messages m WHERE m.conversation_id = c.id AND m.seq > mm.last_read_seq
		         AND NOT (m.sender_type = 'child' AND m.sender_id = $1) AND m.deleted_at IS NULL)
		   FROM chat_conversations c
		   JOIN chat_members mm ON mm.conversation_id = c.id AND mm.child_id = $1
		   JOIN teachers t ON t.id = c.teacher_id AND NOT t.is_deleted
		  WHERE NOT c.is_deleted AND ($2::uuid IS NULL OR c.id = $2) AND `+linkedSQL("c.teacher_id", "$1"), v.childID, only)
	}
	if err != nil {
		return nil, err
	}
	var list []*conversationDTO
	directChild := map[uuid.UUID]uuid.UUID{}
	for rows.Next() {
		c := &conversationDTO{Members: []memberDTO{}}
		var childID *uuid.UUID
		if err := rows.Scan(&c.ID, &c.Kind, &c.Title, &c.TeacherID, &c.TeacherName, &c.TeacherOnly,
			&c.TeacherLastReadSeq, &c.CreatedAt, &childID, &c.Unread); err != nil {
			rows.Close()
			return nil, err
		}
		if childID != nil {
			directChild[c.ID] = *childID
		}
		list = append(list, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return list, nil
	}
	ids := make([]uuid.UUID, len(list))
	byID := map[uuid.UUID]*conversationDTO{}
	for i, c := range list {
		ids[i] = c.ID
		byID[c.ID] = c
	}

	// members (students no longer in the teacher's classes drop out of
	// groups; a direct chat keeps its student but can't be written to)
	linkedDirect := map[uuid.UUID]bool{}
	rows, err = s.pool.Query(ctx, `SELECT mm.conversation_id, ch.id, ch.name, coalesce(ch.avatar_emoji, ''), mm.last_read_seq,
	        `+linkedSQL("c.teacher_id", "mm.child_id")+`
	   FROM chat_members mm
	   JOIN chat_conversations c ON c.id = mm.conversation_id
	   JOIN children ch ON ch.id = mm.child_id AND NOT ch.is_deleted
	  WHERE mm.conversation_id = ANY($1) ORDER BY ch.name`, ids)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var convID uuid.UUID
		var m memberDTO
		var isLinked bool
		if err := rows.Scan(&convID, &m.ChildID, &m.Name, &m.AvatarEmoji, &m.LastReadSeq, &isLinked); err != nil {
			rows.Close()
			return nil, err
		}
		c := byID[convID]
		if c.Kind == kindDirect {
			linkedDirect[convID] = isLinked
		} else if !isLinked {
			continue
		}
		c.Members = append(c.Members, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	rows, err = s.pool.Query(ctx, `SELECT DISTINCT ON (m.conversation_id) `+msgCols+msgFrom+`
	  WHERE m.conversation_id = ANY($1) ORDER BY m.conversation_id, m.seq DESC`, ids)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		byID[m.ConversationID].LastMessage = &m
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := list[:0]
	for _, c := range list {
		if c.Kind == kindDirect {
			if only == nil && c.LastMessage == nil {
				continue
			}
			if v.isTeacher() {
				c.Title = ""
				if len(c.Members) > 0 {
					c.Title = c.Members[0].Name
				}
				c.CanWrite = linkedDirect[c.ID]
			} else {
				c.Title = c.TeacherName
				c.CanWrite = true
			}
		} else {
			c.CanWrite = v.isTeacher() || !c.TeacherOnly
		}
		out = append(out, c)
	}
	slices.SortStableFunc(out, func(a, b *conversationDTO) int { return b.activity().Compare(a.activity()) })
	return out, nil
}

// one returns a conversation the viewer can see, or writes 404.
func (s *Service) one(w http.ResponseWriter, r *http.Request, v viewer) (*conversationDTO, bool) {
	id, ok := httpx.PathUUID(w, r, "conversationId")
	if !ok {
		return nil, false
	}
	return s.oneByID(w, r, v, id)
}

func (s *Service) oneByID(w http.ResponseWriter, r *http.Request, v viewer, id uuid.UUID) (*conversationDTO, bool) {
	list, err := s.conversations(r.Context(), v, &id)
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if len(list) == 0 {
		httpx.Error(w, http.StatusNotFound, "Söhbət tapılmadı.")
		return nil, false
	}
	return list[0], true
}

func (s *Service) listConversations(w http.ResponseWriter, r *http.Request, v viewer) {
	list, err := s.conversations(r.Context(), v, nil)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if list == nil {
		list = []*conversationDTO{}
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (s *Service) getConversation(w http.ResponseWriter, r *http.Request, v viewer) {
	if c, ok := s.one(w, r, v); ok {
		httpx.JSON(w, http.StatusOK, c)
	}
}

// listMessages returns the latest page of messages, oldest first;
// ?before=<seq> pages further back.
func (s *Service) listMessages(w http.ResponseWriter, r *http.Request, v viewer) {
	c, ok := s.one(w, r, v)
	if !ok {
		return
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	rows, err := s.pool.Query(r.Context(), `SELECT `+msgCols+msgFrom+`
	  WHERE m.conversation_id = $1 AND ($2::bigint <= 0 OR m.seq < $2)
	  ORDER BY m.seq DESC LIMIT $3`, c.ID, before, messagePage+1)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	msgs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (messageDTO, error) { return scanMessage(row) })
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	hasMore := len(msgs) > messagePage
	if hasMore {
		msgs = msgs[:messagePage]
	}
	slices.Reverse(msgs)
	if msgs == nil {
		msgs = []messageDTO{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"messages": msgs, "hasMore": hasMore})
}

// ---------------------------------------------------------------- writing

func (s *Service) sendMessage(w http.ResponseWriter, r *http.Request, v viewer) {
	c, ok := s.one(w, r, v)
	if !ok {
		return
	}
	if !c.CanWrite {
		if v.isTeacher() {
			httpx.Error(w, http.StatusConflict, "Bu şagird artıq siniflərinizdə deyil.")
		} else {
			httpx.Error(w, http.StatusForbidden, "Bu qrupda yalnız müəllim yaza bilər.")
		}
		return
	}
	var in struct {
		Body string `json:"body"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	body, problem := cleanBody(in.Body)
	if problem != "" {
		httpx.Error(w, http.StatusBadRequest, problem)
		return
	}
	if !s.senders.Allow(v.key()) {
		httpx.Error(w, http.StatusTooManyRequests, "Çox tez-tez yazırsınız. Bir az gözləyin.")
		return
	}

	m := messageDTO{ID: uuid.New(), ConversationID: c.ID, SenderType: v.senderType(), SenderID: v.id(),
		Body: body, CreatedAt: now()}
	if v.isTeacher() {
		m.SenderName = c.TeacherName
	} else {
		for _, mem := range c.Members {
			if mem.ChildID == v.childID {
				m.SenderName, m.SenderAvatar = mem.Name, mem.AvatarEmoji
			}
		}
	}
	err := pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		if err := tx.QueryRow(r.Context(),
			`INSERT INTO chat_messages (id, conversation_id, sender_type, sender_id, body, created_at)
			 VALUES ($1, $2, $3, $4, $5, $6) RETURNING seq`,
			m.ID, m.ConversationID, m.SenderType, m.SenderID, m.Body, m.CreatedAt).Scan(&m.Seq); err != nil {
			return err
		}
		// your own message counts as read
		_, err := s.setRead(r.Context(), tx, v, c.ID, m.Seq)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.touch(r.Context(), c.ID, c.TeacherID)
	httpx.JSON(w, http.StatusCreated, m)
}

// querier is the pool or a transaction.
type querier interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// setRead moves the viewer's read position forward to seq (never back, never
// past the last message); reports whether it moved.
func (s *Service) setRead(ctx context.Context, q querier, v viewer, conversationID uuid.UUID, seq int64) (bool, error) {
	const notPastLast = ` AND $2 <= (SELECT coalesce(max(seq), 0) FROM chat_messages WHERE conversation_id = $1)`
	if v.isTeacher() {
		tag, err := q.Exec(ctx, `UPDATE chat_conversations SET teacher_last_read_seq = $2
		  WHERE id = $1 AND teacher_last_read_seq < $2`+notPastLast, conversationID, seq)
		return tag.RowsAffected() > 0, err
	}
	tag, err := q.Exec(ctx, `UPDATE chat_members SET last_read_seq = $2
	  WHERE conversation_id = $1 AND child_id = $3 AND last_read_seq < $2`+notPastLast, conversationID, seq, v.childID)
	return tag.RowsAffected() > 0, err
}

// markRead: POST .../read {seq} — everything up to seq has been seen.
func (s *Service) markRead(w http.ResponseWriter, r *http.Request, v viewer) {
	c, ok := s.one(w, r, v)
	if !ok {
		return
	}
	var in struct {
		Seq int64 `json:"seq"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	moved, err := s.setRead(r.Context(), s.pool, v, c.ID, in.Seq)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if moved {
		s.touch(r.Context(), c.ID, c.TeacherID) // the others' read ticks
	}
	httpx.NoContent(w)
}

// openDirect returns the one-to-one chat between a teacher and a student,
// creating it the first time. A teacher sends {childId}, a student
// {teacherId}; they must share a class.
func (s *Service) openDirect(w http.ResponseWriter, r *http.Request, v viewer) {
	var in struct {
		ChildID   uuid.UUID `json:"childId"`
		TeacherID uuid.UUID `json:"teacherId"`
	}
	if !httpx.Decode(w, r, &in) {
		return
	}
	teacherID, childID := v.teacherID, in.ChildID
	if !v.isTeacher() {
		teacherID, childID = in.TeacherID, v.childID
	}
	if teacherID == uuid.Nil || childID == uuid.Nil {
		httpx.Error(w, http.StatusBadRequest, "Kiminlə yazışmaq istədiyinizi seçin.")
		return
	}
	ok, err := s.linked(r.Context(), teacherID, childID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !ok {
		if v.isTeacher() {
			httpx.Error(w, http.StatusForbidden, "Bu şagird siniflərinizdə deyil.")
		} else {
			httpx.Error(w, http.StatusForbidden, "Bu müəllimin sinfində deyilsiniz.")
		}
		return
	}
	var id uuid.UUID
	at := now()
	err = pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(r.Context(),
			`INSERT INTO chat_conversations (id, kind, teacher_id, child_id, created_at)
			 VALUES ($1, 'direct', $2, $3, $4)
			 ON CONFLICT (teacher_id, child_id) WHERE kind = 'direct' DO NOTHING`,
			uuid.New(), teacherID, childID, at); err != nil {
			return err
		}
		if err := tx.QueryRow(r.Context(),
			`SELECT id FROM chat_conversations WHERE kind = 'direct' AND teacher_id = $1 AND child_id = $2`,
			teacherID, childID).Scan(&id); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(),
			`INSERT INTO chat_members (conversation_id, child_id, added_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
			id, childID, at)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if c, ok := s.oneByID(w, r, v, id); ok {
		httpx.JSON(w, http.StatusOK, c)
	}
}

// ---------------------------------------------------------------- teacher

type studentDTO struct {
	ChildID     uuid.UUID `json:"childId"`
	Name        string    `json:"name"`
	AvatarEmoji string    `json:"avatarEmoji"`
	ClassNames  []string  `json:"classNames"`
}

type classDTO struct {
	ID       uuid.UUID   `json:"id"`
	Name     string      `json:"name"`
	ChildIDs []uuid.UUID `json:"childIds"`
}

// teacherStudents lists the students in the teacher's classes (to start a
// chat or build a group), and each class's students for "add the whole class".
func (s *Service) teacherStudents(w http.ResponseWriter, r *http.Request, v viewer) {
	rows, err := s.pool.Query(r.Context(),
		`SELECT cl.id, cl.name, ch.id, ch.name, coalesce(ch.avatar_emoji, '')
		   FROM classes cl
		   JOIN class_members cm ON cm.class_id = cl.id
		   JOIN children ch ON ch.id = cm.child_id AND NOT ch.is_deleted
		  WHERE cl.teacher_id = $1 AND NOT cl.is_deleted
		  ORDER BY cl.name, ch.name`, v.teacherID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	classes := []*classDTO{}
	classByID := map[uuid.UUID]*classDTO{}
	students := []*studentDTO{}
	studentByID := map[uuid.UUID]*studentDTO{}
	for rows.Next() {
		var classID, childID uuid.UUID
		var className, name, avatar string
		if err := rows.Scan(&classID, &className, &childID, &name, &avatar); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		cl := classByID[classID]
		if cl == nil {
			cl = &classDTO{ID: classID, Name: className, ChildIDs: []uuid.UUID{}}
			classByID[classID] = cl
			classes = append(classes, cl)
		}
		cl.ChildIDs = append(cl.ChildIDs, childID)
		st := studentByID[childID]
		if st == nil {
			st = &studentDTO{ChildID: childID, Name: name, AvatarEmoji: avatar, ClassNames: []string{}}
			studentByID[childID] = st
			students = append(students, st)
		}
		st.ClassNames = append(st.ClassNames, className)
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	slices.SortStableFunc(students, func(a, b *studentDTO) int {
		switch {
		case a.Name < b.Name:
			return -1
		case a.Name > b.Name:
			return 1
		}
		return 0
	})
	httpx.JSON(w, http.StatusOK, map[string]any{"classes": classes, "students": students})
}

// checkGroup validates a group body and that every student is in one of the
// teacher's classes; writes 400 and returns false otherwise.
func (s *Service) checkGroup(w http.ResponseWriter, r *http.Request, v viewer, in *groupIn) bool {
	if problem := in.clean(); problem != "" {
		httpx.Error(w, http.StatusBadRequest, problem)
		return false
	}
	var n int
	if err := s.pool.QueryRow(r.Context(),
		`SELECT count(DISTINCT cm.child_id)
		   FROM class_members cm
		   JOIN classes cl ON cl.id = cm.class_id AND NOT cl.is_deleted
		   JOIN children ch ON ch.id = cm.child_id AND NOT ch.is_deleted
		  WHERE cl.teacher_id = $1 AND cm.child_id = ANY($2)`, v.teacherID, in.ChildIDs).Scan(&n); err != nil {
		httpx.Internal(w, r, err)
		return false
	}
	if n != len(in.ChildIDs) {
		httpx.Error(w, http.StatusBadRequest, "Yalnız siniflərinizdəki şagirdləri əlavə edə bilərsiniz.")
		return false
	}
	return true
}

func (s *Service) createGroup(w http.ResponseWriter, r *http.Request, v viewer) {
	var in groupIn
	if !httpx.Decode(w, r, &in) || !s.checkGroup(w, r, v, &in) {
		return
	}
	id, at := uuid.New(), now()
	err := pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(r.Context(),
			`INSERT INTO chat_conversations (id, kind, teacher_id, title, teacher_only, created_at)
			 VALUES ($1, 'group', $2, $3, $4, $5)`, id, v.teacherID, in.Title, in.TeacherOnly, at); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(),
			`INSERT INTO chat_members (conversation_id, child_id, added_at) SELECT $1, unnest($2::uuid[]), $3`,
			id, in.ChildIDs, at)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.touch(r.Context(), id, v.teacherID)
	if c, ok := s.oneByID(w, r, v, id); ok {
		httpx.JSON(w, http.StatusCreated, c)
	}
}

// updateGroup replaces a group's name, write setting and students.
func (s *Service) updateGroup(w http.ResponseWriter, r *http.Request, v viewer) {
	id, ok := httpx.PathUUID(w, r, "conversationId")
	if !ok {
		return
	}
	var in groupIn
	if !httpx.Decode(w, r, &in) || !s.checkGroup(w, r, v, &in) {
		return
	}
	var removed []uuid.UUID
	err := pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(r.Context(),
			`UPDATE chat_conversations SET title = $3, teacher_only = $4
			  WHERE id = $1 AND teacher_id = $2 AND kind = 'group' AND NOT is_deleted`,
			id, v.teacherID, in.Title, in.TeacherOnly)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return pgx.ErrNoRows
		}
		rows, err := tx.Query(r.Context(),
			`DELETE FROM chat_members WHERE conversation_id = $1 AND NOT (child_id = ANY($2)) RETURNING child_id`,
			id, in.ChildIDs)
		if err != nil {
			return err
		}
		if removed, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID]); err != nil {
			return err
		}
		_, err = tx.Exec(r.Context(),
			`INSERT INTO chat_members (conversation_id, child_id, added_at)
			 SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING`, id, in.ChildIDs, now())
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "Qrup tapılmadı.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.touch(r.Context(), id, v.teacherID, removed...)
	if c, ok := s.oneByID(w, r, v, id); ok {
		httpx.JSON(w, http.StatusOK, c)
	}
}

func (s *Service) deleteGroup(w http.ResponseWriter, r *http.Request, v viewer) {
	id, ok := httpx.PathUUID(w, r, "conversationId")
	if !ok {
		return
	}
	tag, err := s.pool.Exec(r.Context(),
		`UPDATE chat_conversations SET is_deleted = true, deleted_at = $3
		  WHERE id = $1 AND teacher_id = $2 AND kind = 'group' AND NOT is_deleted`, id, v.teacherID, now())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusNotFound, "Qrup tapılmadı.")
		return
	}
	s.touch(r.Context(), id, v.teacherID)
	httpx.NoContent(w)
}

// deleteMessage removes a message from one of the teacher's conversations
// (moderation). It stays in place as "removed", without its text.
func (s *Service) deleteMessage(w http.ResponseWriter, r *http.Request, v viewer) {
	id, ok := httpx.PathUUID(w, r, "messageId")
	if !ok {
		return
	}
	var convID uuid.UUID
	err := s.pool.QueryRow(r.Context(),
		`UPDATE chat_messages m SET deleted_at = $3
		   FROM chat_conversations c
		  WHERE m.id = $1 AND c.id = m.conversation_id AND c.teacher_id = $2 AND NOT c.is_deleted
		    AND m.deleted_at IS NULL
		 RETURNING m.conversation_id`, id, v.teacherID, now()).Scan(&convID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "Mesaj tapılmadı.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.touch(r.Context(), convID, v.teacherID)
	httpx.NoContent(w)
}

// ---------------------------------------------------------------- child

type teacherDTO struct {
	TeacherID  uuid.UUID `json:"teacherId"`
	Name       string    `json:"name"`
	ClassNames []string  `json:"classNames"`
}

// childTeachers lists the teachers of the child's classes (to start a chat).
func (s *Service) childTeachers(w http.ResponseWriter, r *http.Request, v viewer) {
	rows, err := s.pool.Query(r.Context(),
		`SELECT t.id, t.full_name, array_agg(cl.name ORDER BY cl.name)
		   FROM class_members cm
		   JOIN classes cl ON cl.id = cm.class_id AND NOT cl.is_deleted
		   JOIN teachers t ON t.id = cl.teacher_id AND NOT t.is_deleted
		  WHERE cm.child_id = $1
		  GROUP BY t.id, t.full_name ORDER BY t.full_name`, v.childID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (teacherDTO, error) {
		var t teacherDTO
		err := row.Scan(&t.TeacherID, &t.Name, &t.ClassNames)
		return t, err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if list == nil {
		list = []teacherDTO{}
	}
	httpx.JSON(w, http.StatusOK, list)
}
