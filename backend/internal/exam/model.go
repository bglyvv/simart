package exam

import (
	"crypto/rand"
	"fmt"
	"math"
	"math/big"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Kinds, question types and owner types as stored in the database.
const (
	kindExam = "exam"
	kindQuiz = "quiz"

	typeSingle   = "single"
	typeMultiple = "multiple"
	typeOpen     = "open"

	ownerAdmin   = "admin"
	ownerTeacher = "teacher"

	statusInProgress    = "in_progress"
	statusPendingReview = "pending_review"
	statusGraded        = "graded"
	// statusUpcoming: assigned, but its start time hasn't come (list only).
	statusUpcoming = "upcoming"

	// sourceExam tags exam XP in xp_transactions (family's ledger).
	sourceExam = "exam_attempt"
)

// Limits.
const (
	maxQuestions        = 100
	minOptions          = 2
	maxOptions          = 6
	maxPoints           = 100
	minQuizSeconds      = 5
	maxQuizSeconds      = 120
	defaultQuizSeconds  = 20
	maxTitleRunes       = 150
	maxTextRunes        = 2000
	maxOptionRunes      = 300
	maxOpenAnswerRunes  = 5000
	maxTimeLimitMinutes = 300
	submitGrace         = 30 * time.Second
	// focusViolationLimit: leaving the exam panel this many times hands the
	// exam in (the panel does it; the count is shown to the author).
	focusViolationLimit = 3
)

func now() time.Time { return time.Now().UTC() }

// ---------------------------------------------------------------- authoring input

type optionIn struct {
	Text      string `json:"text"`
	IsCorrect bool   `json:"isCorrect"`
}

type questionIn struct {
	Type             string     `json:"type"`
	Text             string     `json:"text"`
	Points           int        `json:"points"`
	TimeLimitSeconds *int       `json:"timeLimitSeconds"`
	ModelAnswer      string     `json:"modelAnswer"`
	Options          []optionIn `json:"options"`
	// DoublePoints: a live-quiz question worth twice the points.
	DoublePoints bool `json:"doublePoints"`
}

type examIn struct {
	Kind             string       `json:"kind"`
	Title            string       `json:"title"`
	Description      string       `json:"description"`
	TimeLimitMinutes *int         `json:"timeLimitMinutes"`
	Questions        []questionIn `json:"questions"`
	// Result visibility (all default to true = shown). Exams: show the score,
	// points and correct answers right after hand-in, or only once the author
	// declares the results. Quizzes: show the right answer and points after
	// each question; show the podium and an answer review at the end.
	ShowResultsImmediately *bool `json:"showResultsImmediately"`
	QuizRevealEach         *bool `json:"quizRevealEach"`
	QuizRevealEnd          *bool `json:"quizRevealEnd"`
	// QuizAutoAdvance: when a question's time is up (or everyone answered),
	// show the results briefly and move on without the host.
	QuizAutoAdvance *bool `json:"quizAutoAdvance"`
}

func boolOr(p *bool, def bool) bool {
	if p == nil {
		return def
	}
	return *p
}

func runes(s string) int { return len([]rune(s)) }

// normalize trims text and fills quiz defaults. Call before validate.
func (e *examIn) normalize() {
	e.Kind = strings.TrimSpace(e.Kind)
	e.Title = strings.TrimSpace(e.Title)
	e.Description = strings.TrimSpace(e.Description)
	for i := range e.Questions {
		q := &e.Questions[i]
		q.Type = strings.TrimSpace(q.Type)
		q.Text = strings.TrimSpace(q.Text)
		q.ModelAnswer = strings.TrimSpace(q.ModelAnswer)
		for j := range q.Options {
			q.Options[j].Text = strings.TrimSpace(q.Options[j].Text)
		}
		if e.Kind == kindQuiz {
			// Quiz points come from speed; the stored value is informational.
			q.Points = 1
			q.ModelAnswer = ""
			if q.TimeLimitSeconds == nil {
				d := defaultQuizSeconds
				q.TimeLimitSeconds = &d
			}
		} else {
			q.TimeLimitSeconds = nil
			q.DoublePoints = false // exams score by points, not speed
		}
		if q.Type == typeOpen {
			q.Options = nil
		}
	}
	if e.Kind == kindQuiz {
		e.TimeLimitMinutes = nil
	}
}

// validate returns an Azerbaijani message for the first problem, or "".
func (e *examIn) validate() string {
	if e.Kind != kindExam && e.Kind != kindQuiz {
		return "Növ 'exam' və ya 'quiz' olmalıdır."
	}
	if e.Title == "" || runes(e.Title) > maxTitleRunes {
		return fmt.Sprintf("Başlıq tələb olunur (ən çox %d simvol).", maxTitleRunes)
	}
	if runes(e.Description) > maxTextRunes {
		return fmt.Sprintf("Təsvir ən çox %d simvol ola bilər.", maxTextRunes)
	}
	if e.TimeLimitMinutes != nil && (*e.TimeLimitMinutes < 1 || *e.TimeLimitMinutes > maxTimeLimitMinutes) {
		return fmt.Sprintf("Vaxt limiti 1–%d dəqiqə olmalıdır.", maxTimeLimitMinutes)
	}
	if len(e.Questions) == 0 || len(e.Questions) > maxQuestions {
		return fmt.Sprintf("Ən azı 1, ən çox %d sual olmalıdır.", maxQuestions)
	}
	for i, q := range e.Questions {
		n := i + 1
		if msg := q.validate(e.Kind); msg != "" {
			return fmt.Sprintf("Sual %d: %s", n, msg)
		}
	}
	return ""
}

func (q *questionIn) validate(kind string) string {
	switch q.Type {
	case typeSingle, typeMultiple:
	case typeOpen:
		if kind == kindQuiz {
			return "viktorinada açıq sual ola bilməz."
		}
	default:
		return "növ 'single', 'multiple' və ya 'open' olmalıdır."
	}
	if q.Text == "" || runes(q.Text) > maxTextRunes {
		return fmt.Sprintf("mətn tələb olunur (ən çox %d simvol).", maxTextRunes)
	}
	if kind == kindExam && (q.Points < 1 || q.Points > maxPoints) {
		return fmt.Sprintf("bal 1–%d olmalıdır.", maxPoints)
	}
	if kind == kindQuiz && (*q.TimeLimitSeconds < minQuizSeconds || *q.TimeLimitSeconds > maxQuizSeconds) {
		return fmt.Sprintf("vaxt %d–%d saniyə olmalıdır.", minQuizSeconds, maxQuizSeconds)
	}
	if runes(q.ModelAnswer) > maxTextRunes {
		return fmt.Sprintf("nümunə cavab ən çox %d simvol ola bilər.", maxTextRunes)
	}
	if q.Type == typeOpen {
		return ""
	}
	if len(q.Options) < minOptions || len(q.Options) > maxOptions {
		return fmt.Sprintf("%d–%d variant olmalıdır.", minOptions, maxOptions)
	}
	correct := 0
	for _, o := range q.Options {
		if o.Text == "" || runes(o.Text) > maxOptionRunes {
			return fmt.Sprintf("hər variantın mətni olmalıdır (ən çox %d simvol).", maxOptionRunes)
		}
		if o.IsCorrect {
			correct++
		}
	}
	if q.Type == typeSingle && correct != 1 {
		return "tək cavablı sualda düz bir doğru variant olmalıdır."
	}
	if q.Type == typeMultiple && correct < 1 {
		return "ən azı bir doğru variant seçin."
	}
	return ""
}

// ---------------------------------------------------------------- scoring

// round2 rounds to two decimals (scores are stored as numeric(8,2)).
func round2(v float64) float64 { return math.Round(v*100) / 100 }

// scoreChoice scores a single/multiple-choice answer.
//   - single: full points only for exactly the one correct option.
//   - multiple: partial credit, max(0, (correct picked − wrong picked) / correct total) × points.
//
// Duplicate ids count once; ids that aren't options of the question count as wrong.
func scoreChoice(qType string, points int, correct map[uuid.UUID]bool, picked []uuid.UUID) float64 {
	seen := map[uuid.UUID]bool{}
	right, wrong := 0, 0
	for _, id := range picked {
		if seen[id] {
			continue
		}
		seen[id] = true
		if correct[id] {
			right++
		} else {
			wrong++
		}
	}
	total := 0
	for _, ok := range correct {
		if ok {
			total++
		}
	}
	if total == 0 {
		return 0
	}
	switch qType {
	case typeSingle:
		if right == 1 && wrong == 0 {
			return float64(points)
		}
		return 0
	case typeMultiple:
		ratio := float64(right-wrong) / float64(total)
		if ratio < 0 {
			ratio = 0
		}
		return round2(ratio * float64(points))
	}
	return 0
}

// examXP is the XP for a finished exam: the same curve as a mini-game,
// round(5 + percent/5), between 5 and 25.
func examXP(score float64, maxScore int) int {
	percent := 0.0
	if maxScore > 0 {
		percent = score / float64(maxScore) * 100
	}
	xp := int(math.Round(5 + percent/5))
	return min(max(xp, 5), 25)
}

// quizPoints: a correct live-quiz answer is worth 500–1000 depending on speed.
func quizPoints(elapsed, limit time.Duration) int {
	if limit <= 0 {
		return 500
	}
	frac := float64(elapsed) / float64(limit)
	frac = min(max(frac, 0), 1)
	return int(math.Round(1000 * (1 - 0.5*frac)))
}

// sameSet reports whether picked (deduplicated) is exactly the correct set.
func sameSet(correct map[uuid.UUID]bool, picked []uuid.UUID) bool {
	seen := map[uuid.UUID]bool{}
	for _, id := range picked {
		if !correct[id] {
			return false
		}
		seen[id] = true
	}
	for id, ok := range correct {
		if ok && !seen[id] {
			return false
		}
	}
	return true
}

// ---------------------------------------------------------------- codes

// codeAlphabet has no lookalikes (no 0/O, 1/I/L).
const codeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

func randomFrom(alphabet string, n int) string {
	b := make([]byte, n)
	limit := big.NewInt(int64(len(alphabet)))
	for i := range b {
		v, err := rand.Int(rand.Reader, limit)
		if err != nil {
			panic(err) // crypto/rand never fails on supported platforms
		}
		b[i] = alphabet[v.Int64()]
	}
	return string(b)
}

// newJoinCode is a class's 6-character join code.
func newJoinCode() string { return randomFrom(codeAlphabet, 6) }

// newPin is a live quiz's 6-digit PIN (never starting with 0).
func newPin() string { return randomFrom("123456789", 1) + randomFrom("0123456789", 5) }

// newToken is a quiz player's secret.
func newToken() string { return randomFrom("abcdefghijklmnopqrstuvwxyz0123456789", 32) }

// normalizeCode upper-cases and strips spaces/dashes from a typed join code.
func normalizeCode(s string) string {
	s = strings.ToUpper(s)
	return strings.Map(func(r rune) rune {
		if r == ' ' || r == '-' {
			return -1
		}
		return r
	}, s)
}

// ageOn is the age in whole years on day `on`.
func ageOn(dob, on time.Time) int {
	age := on.Year() - dob.Year()
	if on.Month() < dob.Month() || (on.Month() == dob.Month() && on.Day() < dob.Day()) {
		age--
	}
	return age
}
