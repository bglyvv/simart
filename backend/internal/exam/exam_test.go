package exam

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
)

func ids(n int) []uuid.UUID {
	out := make([]uuid.UUID, n)
	for i := range out {
		out[i] = uuid.New()
	}
	return out
}

func TestScoreChoiceSingle(t *testing.T) {
	o := ids(3)
	correct := map[uuid.UUID]bool{o[0]: true}
	cases := []struct {
		picked []uuid.UUID
		want   float64
	}{
		{[]uuid.UUID{o[0]}, 4},
		{[]uuid.UUID{o[0], o[0]}, 4}, // duplicates count once
		{[]uuid.UUID{o[1]}, 0},
		{[]uuid.UUID{o[0], o[1]}, 0}, // two picks on a single-answer question
		{nil, 0},
	}
	for i, c := range cases {
		if got := scoreChoice(typeSingle, 4, correct, c.picked); got != c.want {
			t.Errorf("case %d: got %v want %v", i, got, c.want)
		}
	}
}

func TestScoreChoiceMultiplePartialCredit(t *testing.T) {
	o := ids(4)
	correct := map[uuid.UUID]bool{o[0]: true, o[1]: true, o[2]: true} // 3 correct, o[3] wrong
	cases := []struct {
		picked []uuid.UUID
		want   float64
	}{
		{[]uuid.UUID{o[0], o[1], o[2]}, 6},       // all correct
		{[]uuid.UUID{o[0], o[1]}, 4},             // 2/3
		{[]uuid.UUID{o[0]}, 2},                   // 1/3
		{[]uuid.UUID{o[0], o[1], o[2], o[3]}, 4}, // (3-1)/3
		{[]uuid.UUID{o[0], o[3]}, 0},             // (1-1)/3
		{[]uuid.UUID{o[3]}, 0},                   // never negative
		{[]uuid.UUID{uuid.New()}, 0},             // unknown id counts as wrong
	}
	for i, c := range cases {
		if got := scoreChoice(typeMultiple, 6, correct, c.picked); got != c.want {
			t.Errorf("case %d: got %v want %v", i, got, c.want)
		}
	}
	if got := scoreChoice(typeMultiple, 10, correct, []uuid.UUID{o[0]}); got != 3.33 {
		t.Errorf("rounding: got %v want 3.33", got)
	}
}

func TestExamXP(t *testing.T) {
	cases := map[[2]float64]int{
		{0, 10}: 5, {5, 10}: 15, {10, 10}: 25, {7.5, 10}: 20, {0, 0}: 5,
	}
	for in, want := range cases {
		if got := examXP(in[0], int(in[1])); got != want {
			t.Errorf("examXP(%v, %v) = %d, want %d", in[0], in[1], got, want)
		}
	}
}

func TestQuizPoints(t *testing.T) {
	limit := 20 * time.Second
	cases := map[time.Duration]int{0: 1000, 10 * time.Second: 750, 20 * time.Second: 500, 25 * time.Second: 500, -time.Second: 1000}
	for elapsed, want := range cases {
		if got := quizPoints(elapsed, limit); got != want {
			t.Errorf("quizPoints(%v) = %d, want %d", elapsed, got, want)
		}
	}
}

func validExam() examIn {
	return examIn{Kind: kindExam, Title: "  Riyaziyyat  ", Questions: []questionIn{
		{Type: typeSingle, Text: "2+2?", Points: 2, Options: []optionIn{{Text: "4", IsCorrect: true}, {Text: "5"}}},
		{Type: typeMultiple, Text: "Cüt ədədlər", Points: 3, Options: []optionIn{{Text: "2", IsCorrect: true}, {Text: "3"}, {Text: "4", IsCorrect: true}}},
		{Type: typeOpen, Text: "İzah edin", Points: 5, ModelAnswer: "..."},
	}}
}

func TestExamValidation(t *testing.T) {
	e := validExam()
	e.normalize()
	if msg := e.validate(); msg != "" {
		t.Fatalf("valid exam rejected: %s", msg)
	}
	if e.Title != "Riyaziyyat" {
		t.Fatalf("title not trimmed: %q", e.Title)
	}

	bad := []func(*examIn){
		func(e *examIn) { e.Title = "" },
		func(e *examIn) { e.Kind = "test" },
		func(e *examIn) { e.Questions = nil },
		func(e *examIn) { e.Questions[0].Options[1].IsCorrect = true }, // single with 2 correct
		func(e *examIn) {
			e.Questions[1].Options[0].IsCorrect = false
			e.Questions[1].Options[2].IsCorrect = false
		}, // multiple with none
		func(e *examIn) { e.Questions[0].Options = e.Questions[0].Options[:1] }, // 1 option
		func(e *examIn) { e.Questions[0].Points = 0 },
		func(e *examIn) { e.Questions[2].Type = "essay" },
		func(e *examIn) { m := 0; e.TimeLimitMinutes = &m },
	}
	for i, mutate := range bad {
		e := validExam()
		mutate(&e)
		e.normalize()
		if e.validate() == "" {
			t.Errorf("case %d: invalid exam accepted", i)
		}
	}
}

func TestQuizValidation(t *testing.T) {
	q := examIn{Kind: kindQuiz, Title: "Viktorina", Questions: []questionIn{
		{Type: typeSingle, Text: "Paytaxt?", Options: []optionIn{{Text: "Bakı", IsCorrect: true}, {Text: "Gəncə"}}},
	}}
	q.normalize()
	if msg := q.validate(); msg != "" {
		t.Fatalf("valid quiz rejected: %s", msg)
	}
	if *q.Questions[0].TimeLimitSeconds != defaultQuizSeconds || q.Questions[0].Points != 1 {
		t.Fatalf("quiz defaults not applied: %+v", q.Questions[0])
	}
	open := examIn{Kind: kindQuiz, Title: "x", Questions: []questionIn{{Type: typeOpen, Text: "?"}}}
	open.normalize()
	if open.validate() == "" {
		t.Fatal("open question accepted in a quiz")
	}
	fast := 2
	q.Questions[0].TimeLimitSeconds = &fast
	if q.validate() == "" {
		t.Fatal("2-second question accepted")
	}
}

func TestGradeSubmission(t *testing.T) {
	o := ids(5)
	questions := []questionFull{
		{ID: uuid.New(), Type: typeSingle, Points: 2, Options: []optionFull{{ID: o[0], IsCorrect: true}, {ID: o[1]}}},
		{ID: uuid.New(), Type: typeMultiple, Points: 3, Options: []optionFull{{ID: o[2], IsCorrect: true}, {ID: o[3], IsCorrect: true}, {ID: o[4]}}},
		{ID: uuid.New(), Type: typeOpen, Points: 5},
		{ID: uuid.New(), Type: typeOpen, Points: 5},
	}
	got := gradeSubmission(questions, []answerIn{
		{QuestionID: questions[0].ID, OptionIDs: []uuid.UUID{o[0], o[2]}}, // o[2] belongs to another question: dropped
		{QuestionID: questions[1].ID, OptionIDs: []uuid.UUID{o[2]}},
		{QuestionID: questions[2].ID, Text: "  cavab  "},
		{QuestionID: questions[3].ID, Text: "   "},
	})
	if len(got) != 4 {
		t.Fatalf("got %d answers", len(got))
	}
	if *got[0].Points != 2 || len(got[0].OptionIDs) != 1 {
		t.Errorf("single: %+v", got[0])
	}
	if *got[1].Points != 1.5 {
		t.Errorf("multiple: %v", *got[1].Points)
	}
	if got[2].Points != nil || got[2].Text != "cavab" {
		t.Errorf("open answer should wait for the grader: %+v", got[2])
	}
	if got[3].Points == nil || *got[3].Points != 0 {
		t.Errorf("empty open answer should be 0: %+v", got[3])
	}
}

func TestValidateGrades(t *testing.T) {
	q1, q2 := uuid.New(), uuid.New()
	waiting := map[uuid.UUID]int{q1: 5, q2: 3}
	if msg := validateGrades([]gradeIn{{QuestionID: q1, Points: 5}, {QuestionID: q2, Points: 0}}, waiting); msg != "" {
		t.Fatalf("valid grades rejected: %s", msg)
	}
	bad := [][]gradeIn{
		{{QuestionID: q1, Points: 5}},                                      // one missing
		{{QuestionID: q1, Points: 6}, {QuestionID: q2, Points: 1}},         // over the max
		{{QuestionID: q1, Points: -1}, {QuestionID: q2, Points: 1}},        // negative
		{{QuestionID: q1, Points: 1}, {QuestionID: q1, Points: 1}},         // twice
		{{QuestionID: uuid.New(), Points: 1}, {QuestionID: q2, Points: 1}}, // not waiting
	}
	for i, g := range bad {
		if validateGrades(g, waiting) == "" {
			t.Errorf("case %d accepted", i)
		}
	}
}

func TestAssignmentValidation(t *testing.T) {
	at := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	class := uuid.New()
	future, past, later := at.Add(time.Hour), at.Add(-time.Hour), at.Add(3*time.Hour)
	six, ten := 6, 10
	ok := []struct {
		owner string
		in    assignmentIn
	}{
		{ownerTeacher, assignmentIn{ClassID: &class}},
		{ownerTeacher, assignmentIn{ClassID: &class, DueAt: &future}},
		{ownerTeacher, assignmentIn{ClassID: &class, StartsAt: &future}},
		{ownerAdmin, assignmentIn{StartsAt: &future, DueAt: &later}},
		{ownerAdmin, assignmentIn{}},
		{ownerAdmin, assignmentIn{MinAge: &six, MaxAge: &ten}},
	}
	for i, c := range ok {
		if msg := c.in.validate(c.owner, at); msg != "" {
			t.Errorf("ok case %d rejected: %s", i, msg)
		}
	}
	bad := []struct {
		owner string
		in    assignmentIn
	}{
		{ownerTeacher, assignmentIn{}},                              // no class
		{ownerAdmin, assignmentIn{ClassID: &class}},                 // admin with class
		{ownerTeacher, assignmentIn{ClassID: &class, MinAge: &six}}, // teacher with ages
		{ownerAdmin, assignmentIn{MinAge: &ten, MaxAge: &six}},      // min > max
		{ownerTeacher, assignmentIn{ClassID: &class, DueAt: &past}},
		{ownerAdmin, assignmentIn{StartsAt: &past}},                   // start in the past
		{ownerAdmin, assignmentIn{StartsAt: &later, DueAt: &future}},  // due before start
		{ownerAdmin, assignmentIn{StartsAt: &future, DueAt: &future}}, // due equal to start
	}
	for i, c := range bad {
		if c.in.validate(c.owner, at) == "" {
			t.Errorf("bad case %d accepted", i)
		}
	}
}

func TestDeadline(t *testing.T) {
	start := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	thirty := 30
	due := start.Add(10 * time.Minute)
	if d := deadline(start, nil, nil); d != nil {
		t.Fatal("no limit and no due date should have no deadline")
	}
	if d := deadline(start, &thirty, nil); !d.Equal(start.Add(30 * time.Minute)) {
		t.Fatalf("limit: %v", d)
	}
	if d := deadline(start, &thirty, &due); !d.Equal(due) {
		t.Fatalf("earlier due date should win: %v", d)
	}
}

func TestCodesAndAge(t *testing.T) {
	for range 200 {
		c := newJoinCode()
		if len(c) != 6 || strings.ContainsAny(c, "0O1IL") {
			t.Fatalf("bad join code %q", c)
		}
		p := newPin()
		if len(p) != 6 || p[0] == '0' || strings.Trim(p, "0123456789") != "" {
			t.Fatalf("bad pin %q", p)
		}
	}
	if normalizeCode(" ab-c 12 ") != "ABC12" {
		t.Fatal("normalizeCode")
	}
	dob := time.Date(2018, 6, 15, 0, 0, 0, 0, time.UTC)
	if ageOn(dob, time.Date(2026, 6, 14, 0, 0, 0, 0, time.UTC)) != 7 || ageOn(dob, time.Date(2026, 6, 15, 0, 0, 0, 0, time.UTC)) != 8 {
		t.Fatal("ageOn")
	}
}

// TestRoutesRegister catches overlapping patterns (http.ServeMux panics).
func TestRoutesRegister(t *testing.T) {
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{tokens: tokens, hub: newHub(time.Now, nil)}
	if s.Routes() == nil {
		t.Fatal("no handler")
	}
}

func TestMergeAnswers(t *testing.T) {
	q1, q2, q3 := uuid.New(), uuid.New(), uuid.New()
	o1, o2 := uuid.New(), uuid.New()
	drafts := []answerIn{{QuestionID: q1, OptionIDs: []uuid.UUID{o1}}, {QuestionID: q2, Text: "qaralama"}}
	submitted := []answerIn{{QuestionID: q1, OptionIDs: []uuid.UUID{o2}}, {QuestionID: q3, Text: "yeni"}}
	got := map[uuid.UUID]answerIn{}
	for _, a := range mergeAnswers(drafts, submitted) {
		got[a.QuestionID] = a
	}
	if len(got) != 3 {
		t.Fatalf("got %d answers", len(got))
	}
	if got[q1].OptionIDs[0] != o2 {
		t.Error("a submitted answer must win over its draft")
	}
	if got[q2].Text != "qaralama" {
		t.Error("a question missing from the submission keeps its draft")
	}
	if got[q3].Text != "yeni" {
		t.Error("a new submitted answer is kept")
	}
}

func TestAttemptExpired(t *testing.T) {
	start := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	ten := 10
	a := &attemptRow{StartedAt: start, TimeLimitMinutes: &ten}
	if _, e := a.expired(start.Add(10*time.Minute + 20*time.Second)); e {
		t.Fatal("inside the 30 s grace period is not expired")
	}
	closed, e := a.expired(start.Add(10*time.Minute + 31*time.Second))
	if !e || !closed.Equal(start.Add(10*time.Minute)) {
		t.Fatalf("after the grace period: expired=%v closedAt=%v", e, closed)
	}
	if _, e := (&attemptRow{StartedAt: start}).expired(start.Add(1000 * time.Hour)); e {
		t.Fatal("no limit and no due date never expires")
	}
}
