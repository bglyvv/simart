package lesson

import (
	"context"
	"encoding/json"
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"
)

const (
	// presenceWindow: someone counts as present while they polled this
	// recently (a poll waits up to pollTimeout, so this leaves slack).
	presenceWindow = 35 * time.Second
	pollTimeout    = 25 * time.Second
	// abandonAfter: a lesson whose teacher has been away this long ends.
	abandonAfter = 10 * time.Minute
	// endedKeep: an ended room stays this long so clients see "ended".
	endedKeep   = 2 * time.Minute
	mailboxCap  = 100
	teacherMail = "teacher"
)

// signal is a connection-setup message (WebRTC offer/answer) between the
// teacher's browser and a student's. The server only passes it on.
type signal struct {
	Seq  int64           `json:"seq"`
	From string          `json:"from"`
	Data json.RawMessage `json:"data"`
}

type mailbox struct {
	seq  int64
	msgs []signal
}

type participant struct {
	childID  uuid.UUID
	name     string
	avatar   string
	lastSeen time.Time
	present  bool
	hand     bool
	mic      bool
	pen      bool
}

// room is one live lesson's state. Everything is guarded by hub.mu.
type room struct {
	id           uuid.UUID
	teacherID    uuid.UUID
	version      int64
	changed      chan struct{}
	teacherSeen  time.Time
	teacherOn    bool
	teacherEpoch string
	participants map[uuid.UUID]*participant
	mail         map[string]*mailbox
	board        json.RawMessage
	boardVersion int64
	ended        bool
	endedAt      time.Time
}

// hub holds the live rooms. A room is created when its lesson starts (or,
// after a restart, on the first request for a lesson the database says is
// live) and dropped a little after it ends.
type hub struct {
	mu        sync.Mutex
	rooms     map[uuid.UUID]*room
	now       func() time.Time
	onAbandon func(lessonID uuid.UUID, at time.Time)
}

func newHub(now func() time.Time, onAbandon func(uuid.UUID, time.Time)) *hub {
	return &hub{rooms: map[uuid.UUID]*room{}, now: now, onAbandon: onAbandon}
}

// open returns the room for a live lesson, creating it if needed.
func (h *hub) open(id, teacherID uuid.UUID) *room {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[id]
	if r == nil {
		r = &room{
			id:           id,
			teacherID:    teacherID,
			version:      h.now().UnixMilli(),
			changed:      make(chan struct{}),
			teacherSeen:  h.now(), // the teacher gets abandonAfter to come (back)
			participants: map[uuid.UUID]*participant{},
			mail:         map[string]*mailbox{},
		}
		h.rooms[id] = r
	}
	return r
}

// notify wakes the room's waiting polls; bump also marks the state changed.
func (r *room) notify() {
	close(r.changed)
	r.changed = make(chan struct{})
}

func (r *room) bump() {
	r.version++
	r.notify()
}

func (r *room) box(key string) *mailbox {
	b := r.mail[key]
	if b == nil {
		b = &mailbox{}
		r.mail[key] = b
	}
	return b
}

// seenTeacher records a teacher poll; a new epoch (a reloaded teacher page)
// tells students to connect again.
func (h *hub) seenTeacher(r *room, epoch string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r.teacherSeen = h.now()
	changed := !r.teacherOn
	r.teacherOn = true
	if epoch != "" && epoch != r.teacherEpoch {
		r.teacherEpoch = epoch
		changed = true
	}
	if changed {
		r.bump()
	}
}

// seenChild records a student poll (joining the lesson on the first one).
func (h *hub) seenChild(r *room, childID uuid.UUID, name, avatar string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := r.participants[childID]
	if p == nil {
		p = &participant{childID: childID, name: name, avatar: avatar}
		r.participants[childID] = p
	}
	p.lastSeen = h.now()
	if !p.present {
		p.present = true
		r.bump()
	}
}

// setPermissions: the teacher turns a student's mic or pen on or off.
// Granting either lowers their hand. False when the student never joined.
func (h *hub) setPermissions(r *room, childID uuid.UUID, mic, pen bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := r.participants[childID]
	if p == nil {
		return false
	}
	if (mic && !p.mic) || (pen && !p.pen) {
		p.hand = false
	}
	p.mic, p.pen = mic, pen
	r.bump()
	return true
}

func (h *hub) setHand(r *room, childID uuid.UUID, raised bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := r.participants[childID]
	if p == nil {
		return false
	}
	if p.hand != raised {
		p.hand = raised
		r.bump()
	}
	return true
}

// send queues a message for `to` ("teacher" or a child id).
func (h *hub) send(r *room, to, from string, data json.RawMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()
	b := r.box(to)
	b.seq++
	b.msgs = append(b.msgs, signal{Seq: b.seq, From: from, Data: data})
	if len(b.msgs) > mailboxCap {
		b.msgs = b.msgs[len(b.msgs)-mailboxCap:]
	}
	r.notify()
}

// setBoard stores the teacher's copy of the board (for students without a
// direct connection, and for anyone joining before theirs is up).
func (h *hub) setBoard(r *room, board json.RawMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r.board = board
	r.boardVersion++
	r.bump()
}

func (h *hub) getBoard(r *room) (json.RawMessage, int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return r.board, r.boardVersion
}

func (h *hub) end(id uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r := h.rooms[id]; r != nil && !r.ended {
		r.ended = true
		r.endedAt = h.now()
		r.bump()
	}
}

// wait returns as soon as the room's version differs from v or the mailbox
// `key` has messages after s, or after timeout.
func (h *hub) wait(ctx context.Context, r *room, key string, v, s int64, timeout time.Duration) {
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	for {
		h.mu.Lock()
		if r.version != v || r.box(key).seq > s || r.ended {
			h.mu.Unlock()
			return
		}
		ch := r.changed
		h.mu.Unlock()
		select {
		case <-ch:
		case <-deadline.C:
			return
		case <-ctx.Done():
			return
		}
	}
}

type participantDTO struct {
	ChildID     uuid.UUID `json:"childId"`
	Name        string    `json:"name"`
	AvatarEmoji string    `json:"avatarEmoji"`
	Present     bool      `json:"present"`
	Hand        bool      `json:"hand"`
	Mic         bool      `json:"mic"`
	Pen         bool      `json:"pen"`
}

func (p *participant) dto() participantDTO {
	return participantDTO{ChildID: p.childID, Name: p.name, AvatarEmoji: p.avatar,
		Present: p.present, Hand: p.hand, Mic: p.mic, Pen: p.pen}
}

type liveDTO struct {
	Version       int64            `json:"version"`
	Ended         bool             `json:"ended"`
	TeacherOnline bool             `json:"teacherOnline"`
	TeacherEpoch  string           `json:"teacherEpoch"`
	Participants  []participantDTO `json:"participants"`
	BoardVersion  int64            `json:"boardVersion"`
	// Me is the asking student (nil for the teacher).
	Me *participantDTO `json:"me"`
	// Signals are the messages for the asker after the poll's `s`.
	Signals []signal `json:"signals"`
}

// snapshot is what `key` sees; signals up to s are dropped (delivered).
func (h *hub) snapshot(r *room, key string, me *uuid.UUID, s int64) liveDTO {
	h.mu.Lock()
	defer h.mu.Unlock()
	b := r.box(key)
	keep := b.msgs[:0]
	for _, m := range b.msgs {
		if m.Seq > s {
			keep = append(keep, m)
		}
	}
	b.msgs = keep
	out := liveDTO{
		Version:       r.version,
		Ended:         r.ended,
		TeacherOnline: r.teacherOn,
		TeacherEpoch:  r.teacherEpoch,
		BoardVersion:  r.boardVersion,
		Participants:  []participantDTO{},
		Signals:       append([]signal{}, keep...),
	}
	for _, p := range r.participants {
		out.Participants = append(out.Participants, p.dto())
	}
	sort.Slice(out.Participants, func(i, j int) bool {
		a, b := out.Participants[i], out.Participants[j]
		if a.Present != b.Present {
			return a.Present
		}
		return a.Name < b.Name
	})
	if me != nil {
		if p := r.participants[*me]; p != nil {
			d := p.dto()
			out.Me = &d
		}
	}
	return out
}

// sweep marks people who stopped polling as away, ends lessons whose teacher
// is gone, and drops rooms that ended a while ago.
func (h *hub) sweep() {
	h.mu.Lock()
	now := h.now()
	var abandoned []*room
	for id, r := range h.rooms {
		if r.ended {
			if now.Sub(r.endedAt) > endedKeep {
				delete(h.rooms, id)
			}
			continue
		}
		changed := false
		if r.teacherOn && now.Sub(r.teacherSeen) > presenceWindow {
			r.teacherOn = false
			changed = true
		}
		for _, p := range r.participants {
			if p.present && now.Sub(p.lastSeen) > presenceWindow {
				p.present = false
				p.hand = false
				changed = true
			}
		}
		if now.Sub(r.teacherSeen) > abandonAfter {
			r.ended = true
			r.endedAt = now
			changed = true
			abandoned = append(abandoned, r)
		}
		if changed {
			r.bump()
		}
	}
	h.mu.Unlock()
	for _, r := range abandoned {
		if h.onAbandon != nil {
			h.onAbandon(r.id, r.teacherSeen)
		}
	}
}

// counts is how many lessons are live and how many students are present in them.
func (h *hub) counts() (lessons, students int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, r := range h.rooms {
		if r.ended {
			continue
		}
		lessons++
		for _, p := range r.participants {
			if p.present {
				students++
			}
		}
	}
	return lessons, students
}

func (h *hub) janitor(every time.Duration) {
	for range time.Tick(every) {
		h.sweep()
	}
}
