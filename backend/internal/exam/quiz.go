package exam

import (
	"context"
	"errors"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Live quiz phases.
const (
	phaseLobby    = "lobby"
	phaseQuestion = "question"
	// phaseIntro: the screens announce a double-points question (the bomb
	// animation); the question and its timer start after introDuration.
	phaseIntro  = "intro"
	phaseReveal = "reveal"
	phaseEnded  = "ended"
)

// Host actions.
const (
	actionStart  = "start"
	actionReveal = "reveal"
	actionNext   = "next"
	actionEnd    = "end"
	// actionRelease declares the results of an ended quiz whose results were
	// set to stay hidden at the end.
	actionRelease = "release"
)

const (
	maxPlayers      = 100
	answerGrace     = 500 * time.Millisecond
	longPollTimeout = 25 * time.Second
	leaderboardSize = 5
	// revealPause: with auto-advance, how long the results of a question stay
	// up before the next question starts by itself.
	revealPause = 5 * time.Second
	// introDuration: how long a double-points question is announced first.
	introDuration = 4 * time.Second
	endedKeep     = 30 * time.Minute // players can still see the podium
	idleKeep      = 3 * time.Hour
)

// Hub errors carry the Azerbaijani message shown to the user.
var (
	errSessionNotFound = errors.New("Bu PIN ilə aktiv viktorina tapılmadı.")
	errSessionEnded    = errors.New("Viktorina artıq bitib.")
	errNickname        = errors.New("Ad 2–20 simvol olmalıdır.")
	errNicknameTaken   = errors.New("Bu ad artıq götürülüb, başqa ad seçin.")
	errFull            = errors.New("Viktorina doludur (ən çox 100 oyunçu).")
	errBadAction       = errors.New("Bu addım indi mümkün deyil.")
	errNotQuestion     = errors.New("Hazırda sual yoxdur.")
	errAlreadyAnswered = errors.New("Artıq cavab vermisiniz.")
	errTooLate         = errors.New("Vaxt bitdi.")
	errNotHost         = errors.New("not the host")
	errPlayerUnknown   = errors.New("Oyunçu tapılmadı, yenidən qoşulun.")
)

type liveOption struct {
	ID      uuid.UUID
	Text    string
	Correct bool
}

type liveQuestion struct {
	ID      uuid.UUID
	Type    string
	Text    string
	Limit   time.Duration
	Options []liveOption
	// DoublePoints: a correct answer scores twice.
	DoublePoints bool
}

func (q liveQuestion) correctSet() map[uuid.UUID]bool {
	m := map[uuid.UUID]bool{}
	for _, o := range q.Options {
		if o.Correct {
			m[o.ID] = true
		}
	}
	return m
}

type liveAnswer struct {
	OptionIDs []uuid.UUID
	Correct   bool
	Points    int
}

type livePlayer struct {
	ID          uuid.UUID
	Token       string
	Nickname    string
	Score       int
	LastPoints  int
	LastCorrect bool
	joined      int                // join order, the tie-breaker
	history     map[int]liveAnswer // answers by question index, for the end review
}

type session struct {
	ID            uuid.UUID
	Pin           string
	ExamID        uuid.UUID
	Host          owner
	Title         string
	Questions     []liveQuestion
	Phase         string
	Index         int
	QuestionStart time.Time
	Players       []*livePlayer
	answers       map[uuid.UUID]liveAnswer // this question's answers by player id
	version       int64
	changed       chan struct{}
	lastActive    time.Time
	endedAt       time.Time
	timer         *time.Timer
	// Settings copied from the quiz when the session starts.
	RevealEach  bool // right answer + points after each question
	RevealEnd   bool // podium + answer review at the end without the host declaring
	AutoAdvance bool // next question by itself after the reveal pause
	released    bool // the host declared the results at the end
	nextAt      time.Time
}

// quizSettings are the reveal switches of a quiz.
type quizSettings struct {
	RevealEach  bool
	RevealEnd   bool
	AutoAdvance bool
}

// endVisible: may everyone see the final standings and the answer review?
func (s *session) endVisible() bool { return s.RevealEnd || s.released }

type playerRef struct {
	s *session
	p *livePlayer
}

// QuizResult is one player's final standing, saved when a quiz ends.
type QuizResult struct {
	PlayerID uuid.UUID
	Nickname string
	Score    int
	Rank     int
}

// hub holds every live quiz in memory. It needs a single backend process (the
// deployment runs cmd/all as one service); a restart loses running quizzes.
type hub struct {
	mu       sync.Mutex
	now      func() time.Time
	sessions map[uuid.UUID]*session
	pins     map[string]*session
	tokens   map[string]playerRef
	persist  func(sessionID uuid.UUID, endedAt time.Time, results []QuizResult)
	// afterFunc schedules the automatic reveal; tests replace it.
	afterFunc func(d time.Duration, f func()) *time.Timer
}

func newHub(now func() time.Time, persist func(uuid.UUID, time.Time, []QuizResult)) *hub {
	return &hub{
		now:       now,
		sessions:  map[uuid.UUID]*session{},
		pins:      map[string]*session{},
		tokens:    map[string]playerRef{},
		persist:   persist,
		afterFunc: time.AfterFunc,
	}
}

// bump records a change and wakes every waiting long-poll. Call with h.mu held.
func (h *hub) bump(s *session) {
	s.version++
	s.lastActive = h.now()
	close(s.changed)
	s.changed = make(chan struct{})
}

// create starts a session in the lobby. id is the quiz_sessions row's id.
func (h *hub) create(id, examID uuid.UUID, host owner, title string, questions []liveQuestion, settings quizSettings) *session {
	h.mu.Lock()
	defer h.mu.Unlock()
	pin := newPin()
	for h.pins[pin] != nil {
		pin = newPin()
	}
	s := &session{ID: id, Pin: pin, ExamID: examID, Host: host, Title: title, Questions: questions,
		Phase: phaseLobby, answers: map[uuid.UUID]liveAnswer{}, changed: make(chan struct{}), lastActive: h.now(),
		RevealEach: settings.RevealEach, RevealEnd: settings.RevealEnd, AutoAdvance: settings.AutoAdvance}
	h.sessions[id] = s
	h.pins[pin] = s
	return s
}

func (h *hub) byPin(pin string) (*session, error) {
	s := h.pins[strings.TrimSpace(pin)]
	if s == nil {
		return nil, errSessionNotFound
	}
	if s.Phase == phaseEnded {
		return nil, errSessionEnded
	}
	return s, nil
}

// check reports whether a PIN belongs to a joinable quiz, and its title.
func (h *hub) check(pin string) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	s, err := h.byPin(pin)
	if err != nil {
		return "", err
	}
	return s.Title, nil
}

// join adds a player and returns their secret token. Late joiners start at 0.
func (h *hub) join(pin, nickname string) (string, error) {
	nickname = strings.Join(strings.Fields(nickname), " ")
	if n := runes(nickname); n < 2 || n > 20 {
		return "", errNickname
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	s, err := h.byPin(pin)
	if err != nil {
		return "", err
	}
	for _, p := range s.Players {
		if strings.EqualFold(p.Nickname, nickname) {
			return "", errNicknameTaken
		}
	}
	if len(s.Players) >= maxPlayers {
		return "", errFull
	}
	p := &livePlayer{ID: uuid.New(), Token: newToken(), Nickname: nickname, joined: len(s.Players),
		history: map[int]liveAnswer{}}
	s.Players = append(s.Players, p)
	h.tokens[p.Token] = playerRef{s, p}
	h.bump(s)
	return p.Token, nil
}

// act runs a host action. Ending saves results (outside the lock).
func (h *hub) act(id uuid.UUID, host owner, action string) error {
	h.mu.Lock()
	s := h.sessions[id]
	if s == nil {
		h.mu.Unlock()
		return errSessionNotFound
	}
	if s.Host != host {
		h.mu.Unlock()
		return errNotHost
	}
	var err error
	wasEnded := s.Phase == phaseEnded
	switch {
	case action == actionRelease && s.Phase == phaseEnded && !s.endVisible():
		s.released = true
		h.bump(s)
	case action == actionStart && s.Phase == phaseLobby:
		h.askQuestion(s, 0)
	case action == actionReveal && s.Phase == phaseQuestion:
		h.reveal(s)
	case action == actionNext && s.Phase == phaseReveal:
		if s.Index+1 < len(s.Questions) {
			h.askQuestion(s, s.Index+1)
		} else {
			h.end(s)
		}
	case action == actionEnd && s.Phase != phaseEnded:
		if s.Phase == phaseQuestion {
			h.reveal(s) // count the answers already given
		}
		h.end(s)
	default:
		err = errBadAction
	}
	var results []QuizResult
	if err == nil && !wasEnded && s.Phase == phaseEnded {
		results = standings(s)
	}
	endedAt := s.endedAt
	h.mu.Unlock()
	if results != nil && h.persist != nil {
		h.persist(s.ID, endedAt, results)
	}
	return err
}

// askQuestion moves to question `index`. A double-points question is
// announced first (phaseIntro), so its timer starts only once it's shown.
func (h *hub) askQuestion(s *session, index int) {
	if s.timer != nil {
		s.timer.Stop()
	}
	s.Index = index
	s.answers = map[uuid.UUID]liveAnswer{}
	if s.Questions[index].DoublePoints {
		s.Phase = phaseIntro
		s.timer = h.afterFunc(introDuration, func() { h.introDone(s.ID, index) })
		h.bump(s)
		return
	}
	h.beginQuestion(s, index)
}

// beginQuestion shows the question and starts its timer.
func (h *hub) beginQuestion(s *session, index int) {
	s.Phase = phaseQuestion
	s.Index = index
	s.QuestionStart = h.now()
	limit := s.Questions[index].Limit
	s.timer = h.afterFunc(limit+answerGrace, func() { h.timeUp(s.ID, index) })
	h.bump(s)
}

// introDone ends a double-points announcement (if still on it).
func (h *hub) introDone(id uuid.UUID, index int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s := h.sessions[id]; s != nil && s.Phase == phaseIntro && s.Index == index {
		h.beginQuestion(s, index)
	}
}

// timeUp reveals the question when its time runs out (if still on it).
func (h *hub) timeUp(id uuid.UUID, index int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s := h.sessions[id]; s != nil && s.Phase == phaseQuestion && s.Index == index {
		h.reveal(s)
	}
}

// reveal adds this question's points to the scores. Call with h.mu held.
func (h *hub) reveal(s *session) {
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	for _, p := range s.Players {
		a, ok := s.answers[p.ID]
		p.LastPoints, p.LastCorrect = 0, false
		if ok {
			p.LastPoints, p.LastCorrect = a.Points, a.Correct
			p.Score += a.Points
		}
	}
	s.Phase = phaseReveal
	if s.AutoAdvance {
		index := s.Index
		s.nextAt = h.now().Add(revealPause)
		s.timer = h.afterFunc(revealPause, func() { h.autoNext(s.ID, index) })
	}
	h.bump(s)
}

// autoNext moves an auto-advancing quiz on after the reveal pause: the next
// question, or the end after the last one (saving the results).
func (h *hub) autoNext(id uuid.UUID, index int) {
	h.mu.Lock()
	s := h.sessions[id]
	if s == nil || s.Phase != phaseReveal || s.Index != index {
		h.mu.Unlock()
		return // the host moved on already
	}
	var results []QuizResult
	if index+1 < len(s.Questions) {
		h.askQuestion(s, index+1)
	} else {
		h.end(s)
		results = standings(s)
	}
	endedAt := s.endedAt
	h.mu.Unlock()
	if results != nil && h.persist != nil {
		h.persist(s.ID, endedAt, results)
	}
}

func (h *hub) end(s *session) {
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	s.Phase = phaseEnded
	s.endedAt = h.now()
	h.bump(s)
}

// answer records a player's answer to the current question; when everyone has
// answered, the question is revealed at once.
func (h *hub) answer(token string, optionIDs []uuid.UUID) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	ref, ok := h.tokens[token]
	if !ok {
		return errPlayerUnknown
	}
	s, p := ref.s, ref.p
	if s.Phase != phaseQuestion {
		return errNotQuestion
	}
	if _, done := s.answers[p.ID]; done {
		return errAlreadyAnswered
	}
	q := s.Questions[s.Index]
	elapsed := h.now().Sub(s.QuestionStart)
	if elapsed > q.Limit+answerGrace {
		return errTooLate
	}
	a := liveAnswer{OptionIDs: optionIDs, Correct: len(optionIDs) > 0 && sameSet(q.correctSet(), optionIDs)}
	if q.Type == typeSingle && len(optionIDs) != 1 {
		a.Correct = false
	}
	if a.Correct {
		a.Points = quizPoints(elapsed, q.Limit)
		if q.DoublePoints {
			a.Points *= 2
		}
	}
	s.answers[p.ID] = a
	p.history[s.Index] = a
	if len(s.answers) == len(s.Players) {
		h.reveal(s)
	} else {
		h.bump(s)
	}
	return nil
}

// standings ranks players by score (ties share a rank; join order breaks the
// display order). Call with h.mu held.
func standings(s *session) []QuizResult {
	players := append([]*livePlayer(nil), s.Players...)
	sort.SliceStable(players, func(i, j int) bool {
		if players[i].Score != players[j].Score {
			return players[i].Score > players[j].Score
		}
		return players[i].joined < players[j].joined
	})
	out := make([]QuizResult, len(players))
	for i, p := range players {
		rank := i + 1
		if i > 0 && p.Score == players[i-1].Score {
			rank = out[i-1].Rank
		}
		out[i] = QuizResult{PlayerID: p.ID, Nickname: p.Nickname, Score: p.Score, Rank: rank}
	}
	return out
}

// ---------------------------------------------------------------- views

type liveOptionView struct {
	ID      uuid.UUID `json:"id"`
	Text    string    `json:"text"`
	Correct *bool     `json:"correct,omitempty"`
}

type liveQuestionView struct {
	Text             string           `json:"text"`
	Type             string           `json:"type"`
	TimeLimitSeconds int              `json:"timeLimitSeconds"`
	Options          []liveOptionView `json:"options"`
	DoublePoints     bool             `json:"doublePoints"`
}

type rankView struct {
	Nickname string `json:"nickname"`
	Score    int    `json:"score"`
	Rank     int    `json:"rank"`
}

type hostView struct {
	SessionID     uuid.UUID         `json:"sessionId"`
	Pin           string            `json:"pin"`
	Title         string            `json:"title"`
	Phase         string            `json:"phase"`
	Version       int64             `json:"version"`
	QuestionIndex int               `json:"questionIndex"`
	QuestionCount int               `json:"questionCount"`
	Question      *liveQuestionView `json:"question"`
	RemainingMs   int64             `json:"remainingMs"`
	AnsweredCount int               `json:"answeredCount"`
	PlayerCount   int               `json:"playerCount"`
	Players       []string          `json:"players"`
	Distribution  []int             `json:"distribution"`
	Leaderboard   []rankView        `json:"leaderboard"`
	// ResultsHidden: the quiz keeps right answers and points hidden at this
	// point (after a question, or at the end until the host declares them).
	ResultsHidden bool `json:"resultsHidden"`
	// CanRelease: the quiz ended with hidden results; the host may declare them.
	CanRelease bool             `json:"canRelease"`
	Review     []hostReviewItem `json:"review"`
	// AutoAdvance and NextInMs: the next question starts by itself in NextInMs.
	AutoAdvance bool  `json:"autoAdvance"`
	NextInMs    int64 `json:"nextInMs"`
}

// hostReviewItem is one question in the end review: right answers and how
// many players picked each option.
type hostReviewItem struct {
	Text         string           `json:"text"`
	Options      []liveOptionView `json:"options"`
	Distribution []int            `json:"distribution"`
}

// playerReviewItem is one question in a player's end review.
type playerReviewItem struct {
	Text          string           `json:"text"`
	Options       []liveOptionView `json:"options"`
	YourOptionIDs []uuid.UUID      `json:"yourOptionIds"`
	YourCorrect   bool             `json:"yourCorrect"`
	YourPoints    int              `json:"yourPoints"`
}

type playerView struct {
	Phase            string            `json:"phase"`
	Version          int64             `json:"version"`
	Title            string            `json:"title"`
	Nickname         string            `json:"nickname"`
	Score            int               `json:"score"`
	Rank             int               `json:"rank"`
	PlayerCount      int               `json:"playerCount"`
	QuestionIndex    int               `json:"questionIndex"`
	QuestionCount    int               `json:"questionCount"`
	Question         *liveQuestionView `json:"question"`
	RemainingMs      int64             `json:"remainingMs"`
	Answered         bool              `json:"answered"`
	LastCorrect      bool              `json:"lastCorrect"`
	LastPoints       int               `json:"lastPoints"`
	CorrectOptionIDs []uuid.UUID       `json:"correctOptionIds"`
	Leaderboard      []rankView        `json:"leaderboard"`
	// ResultsHidden: right answers, points, score and rank are withheld now.
	ResultsHidden bool               `json:"resultsHidden"`
	Review        []playerReviewItem `json:"review"`
	AutoAdvance   bool               `json:"autoAdvance"`
	NextInMs      int64              `json:"nextInMs"`
}

// nextInMs: time until an auto-advancing quiz leaves the reveal.
func (h *hub) nextInMs(s *session) int64 {
	if !s.AutoAdvance || s.Phase != phaseReveal {
		return 0
	}
	return max(int64(s.nextAt.Sub(h.now())/time.Millisecond), 0)
}

// optionsWithCorrect lists a question's options with their correct marks.
func optionsWithCorrect(q liveQuestion) []liveOptionView {
	out := []liveOptionView{}
	for _, o := range q.Options {
		c := o.Correct
		out = append(out, liveOptionView{ID: o.ID, Text: o.Text, Correct: &c})
	}
	return out
}

// questionView shows the current question; correct marks only after reveal.
func (h *hub) questionView(s *session, showCorrect bool) (*liveQuestionView, int64) {
	if s.Phase != phaseQuestion && s.Phase != phaseReveal {
		return nil, 0
	}
	q := s.Questions[s.Index]
	v := &liveQuestionView{Text: q.Text, Type: q.Type, TimeLimitSeconds: int(q.Limit / time.Second),
		Options: []liveOptionView{}, DoublePoints: q.DoublePoints}
	for _, o := range q.Options {
		ov := liveOptionView{ID: o.ID, Text: o.Text}
		if showCorrect {
			c := o.Correct
			ov.Correct = &c
		}
		v.Options = append(v.Options, ov)
	}
	var remaining int64
	if s.Phase == phaseQuestion {
		remaining = max(int64((q.Limit-h.now().Sub(s.QuestionStart))/time.Millisecond), 0)
	}
	return v, remaining
}

func top(results []QuizResult, n int) []rankView {
	out := []rankView{}
	for i, r := range results {
		if i >= n {
			break
		}
		out = append(out, rankView{Nickname: r.Nickname, Score: r.Score, Rank: r.Rank})
	}
	return out
}

func (h *hub) hostViewLocked(s *session) hostView {
	v := hostView{SessionID: s.ID, Pin: s.Pin, Title: s.Title, Phase: s.Phase, Version: s.version,
		QuestionIndex: s.Index, QuestionCount: len(s.Questions), AnsweredCount: len(s.answers),
		PlayerCount: len(s.Players), Players: []string{}, Distribution: []int{}, Leaderboard: []rankView{},
		Review: []hostReviewItem{}, AutoAdvance: s.AutoAdvance, NextInMs: h.nextInMs(s)}
	// The host screen is usually projected for the players, so it follows the
	// same reveal settings as the phones.
	v.Question, v.RemainingMs = h.questionView(s, s.Phase == phaseReveal && s.RevealEach)
	for _, p := range s.Players {
		v.Players = append(v.Players, p.Nickname)
	}
	if s.Phase == phaseReveal {
		counts := map[uuid.UUID]int{}
		for _, a := range s.answers {
			for _, id := range a.OptionIDs {
				counts[id]++
			}
		}
		for _, o := range s.Questions[s.Index].Options {
			v.Distribution = append(v.Distribution, counts[o.ID])
		}
	}
	switch s.Phase {
	case phaseReveal:
		if s.RevealEach {
			v.Leaderboard = top(standings(s), leaderboardSize)
		} else {
			v.ResultsHidden = true
		}
	case phaseEnded:
		if !s.endVisible() {
			v.ResultsHidden, v.CanRelease = true, true
			break
		}
		v.Leaderboard = top(standings(s), maxPlayers)
		for i, q := range s.Questions {
			counts := map[uuid.UUID]int{}
			for _, p := range s.Players {
				for _, id := range p.history[i].OptionIDs {
					counts[id]++
				}
			}
			item := hostReviewItem{Text: q.Text, Options: optionsWithCorrect(q), Distribution: []int{}}
			for _, o := range q.Options {
				item.Distribution = append(item.Distribution, counts[o.ID])
			}
			v.Review = append(v.Review, item)
		}
	}
	return v
}

func (h *hub) playerViewLocked(ref playerRef) playerView {
	s, p := ref.s, ref.p
	v := playerView{Phase: s.Phase, Version: s.version, Title: s.Title, Nickname: p.Nickname, Score: p.Score,
		PlayerCount: len(s.Players), QuestionIndex: s.Index, QuestionCount: len(s.Questions),
		CorrectOptionIDs: []uuid.UUID{}, Leaderboard: []rankView{}, Review: []playerReviewItem{},
		AutoAdvance: s.AutoAdvance, NextInMs: h.nextInMs(s)}
	v.Question, v.RemainingMs = h.questionView(s, false)
	_, v.Answered = s.answers[p.ID]
	results := standings(s)
	for _, r := range results {
		if r.PlayerID == p.ID {
			v.Rank = r.Rank
		}
	}
	// What may be shown now: during the game only with RevealEach; at the end
	// once the results are visible there.
	visible := s.RevealEach
	if s.Phase == phaseEnded {
		visible = s.endVisible()
	}
	if !visible {
		v.ResultsHidden = true
		v.Score, v.Rank = 0, 0
		return v
	}
	if s.Phase == phaseReveal || s.Phase == phaseEnded {
		v.LastCorrect, v.LastPoints = p.LastCorrect, p.LastPoints
		v.Leaderboard = top(results, leaderboardSize)
	}
	if s.Phase == phaseReveal {
		for id := range s.Questions[s.Index].correctSet() {
			v.CorrectOptionIDs = append(v.CorrectOptionIDs, id)
		}
	}
	if s.Phase == phaseEnded {
		for i, q := range s.Questions {
			a := p.history[i]
			ids := a.OptionIDs
			if ids == nil {
				ids = []uuid.UUID{}
			}
			v.Review = append(v.Review, playerReviewItem{Text: q.Text, Options: optionsWithCorrect(q),
				YourOptionIDs: ids, YourCorrect: a.Correct, YourPoints: a.Points})
		}
	}
	return v
}

// waitFor blocks until the session's version passes `after` (or 25 s, or the
// client leaves), then returns the view built by `view` under the lock.
func waitFor[T any](ctx context.Context, h *hub, find func() (*session, error), after int64, view func() T) (T, error) {
	var zero T
	deadline := time.NewTimer(longPollTimeout)
	defer deadline.Stop()
	for {
		h.mu.Lock()
		s, err := find()
		if err != nil {
			h.mu.Unlock()
			return zero, err
		}
		if s.version > after {
			v := view()
			h.mu.Unlock()
			return v, nil
		}
		ch := s.changed
		h.mu.Unlock()
		select {
		case <-ch:
		case <-deadline.C:
			h.mu.Lock()
			v := view()
			h.mu.Unlock()
			return v, nil
		case <-ctx.Done():
			return zero, ctx.Err()
		}
	}
}

// hostState long-polls the host's view.
func (h *hub) hostState(ctx context.Context, id uuid.UUID, host owner, after int64) (hostView, error) {
	var s *session
	find := func() (*session, error) {
		s = h.sessions[id]
		if s == nil {
			return nil, errSessionNotFound
		}
		if s.Host != host {
			return nil, errNotHost
		}
		return s, nil
	}
	return waitFor(ctx, h, find, after, func() hostView { return h.hostViewLocked(s) })
}

// playerState long-polls a player's view.
func (h *hub) playerState(ctx context.Context, token string, after int64) (playerView, error) {
	var ref playerRef
	find := func() (*session, error) {
		r, ok := h.tokens[token]
		if !ok {
			return nil, errPlayerUnknown
		}
		ref = r
		return r.s, nil
	}
	return waitFor(ctx, h, find, after, func() playerView { return h.playerViewLocked(ref) })
}

// janitor drops ended and idle sessions.
func (h *hub) janitor(every time.Duration) {
	for range time.Tick(every) {
		h.sweep()
	}
}

// counts is how many quizzes are running (lobby included, ended ones not) and
// how many players they have.
func (h *hub) counts() (quizzes, players int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, s := range h.sessions {
		if s.Phase != phaseEnded {
			quizzes++
			players += len(s.Players)
		}
	}
	return quizzes, players
}

func (h *hub) sweep() {
	h.mu.Lock()
	defer h.mu.Unlock()
	t := h.now()
	for id, s := range h.sessions {
		ended := s.Phase == phaseEnded && t.Sub(s.endedAt) > endedKeep
		if ended || t.Sub(s.lastActive) > idleKeep {
			if s.timer != nil {
				s.timer.Stop()
			}
			for _, p := range s.Players {
				delete(h.tokens, p.Token)
			}
			delete(h.pins, s.Pin)
			delete(h.sessions, id)
		}
	}
}

// remove drops a session that never got going (its database row failed).
func (h *hub) remove(id uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s := h.sessions[id]; s != nil {
		delete(h.pins, s.Pin)
		delete(h.sessions, id)
	}
}
