package family

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/dates"
)

func TestNextProgress(t *testing.T) {
	cases := []struct {
		name          string
		count, target int
		completed     bool
		step          int
		wantCount     int
		wantAction    progressAction
	}{
		{"first tap", 0, 8, false, 1, 1, progressStore},
		{"middle tap", 3, 8, false, 1, 4, progressStore},
		{"last part completes", 7, 8, false, 1, 8, progressComplete},
		{"target 1 completes at once", 0, 1, false, 1, 1, progressComplete},
		{"tap when complete is idempotent", 8, 8, true, 1, 8, progressComplete},
		{"complete without a progress row", 0, 1, true, 1, 1, progressComplete},
		{"count above a lowered target completes", 6, 3, false, 1, 3, progressComplete},
		{"minus from partial", 4, 8, false, -1, 3, progressStore},
		{"minus at 0 stays 0", 0, 8, false, -1, 0, progressStore},
		{"minus from full uncompletes", 8, 8, true, -1, 7, progressUncomplete},
		{"minus from full without a row", 0, 3, true, -1, 2, progressUncomplete},
		{"minus on completed target 1", 1, 1, true, -1, 0, progressUncomplete},
		{"minus above a lowered target", 6, 3, false, -1, 2, progressStore},
	}
	for _, c := range cases {
		n, a := nextProgress(c.count, c.target, c.completed, c.step)
		if n != c.wantCount || a != c.wantAction {
			t.Errorf("%s: got (%d, %d), want (%d, %d)", c.name, n, a, c.wantCount, c.wantAction)
		}
	}
	// Eight taps fill an 8-part habit exactly once.
	count, completes := 0, 0
	for range 8 {
		var a progressAction
		count, a = nextProgress(count, 8, false, 1)
		if a == progressComplete {
			completes++
		}
	}
	if count != 8 || completes != 1 {
		t.Errorf("8 taps: count %d, completes %d", count, completes)
	}
}

func TestValidatePartsFields(t *testing.T) {
	ip := func(n int) *int { return &n }
	sp := func(s string) *string { return &s }
	cases := []struct {
		name       string
		target     *int
		icon       *string
		wantTarget int
		wantIcon   string // "" = nil
		wantMsg    string
	}{
		{"defaults", nil, nil, 1, "", ""},
		{"water", ip(8), sp("droplet"), 8, "droplet", ""},
		{"max", ip(20), sp("screen"), 20, "screen", ""},
		{"empty icon is none", ip(2), sp(""), 2, "", ""},
		{"zero", ip(0), nil, 0, "", "Hissə sayı 1 ilə 20 arasında olmalıdır."},
		{"21", ip(21), nil, 0, "", "Hissə sayı 1 ilə 20 arasında olmalıdır."},
		{"unknown icon", ip(1), sp("rocket"), 0, "", "Naməlum ikon."},
		{"icon case matters", nil, sp("Droplet"), 0, "", "Naməlum ikon."},
		{"learning icon", nil, sp("magnifier"), 1, "magnifier", ""},
		{"social icon", ip(1), sp("dice"), 1, "dice", ""},
	}
	for _, c := range cases {
		n, icon, msg := validatePartsFields(c.target, c.icon)
		got := ""
		if icon != nil {
			got = *icon
		}
		if msg != c.wantMsg || (msg == "" && (n != c.wantTarget || got != c.wantIcon)) {
			t.Errorf("%s: got (%d, %q, %q), want (%d, %q, %q)", c.name, n, got, msg, c.wantTarget, c.wantIcon, c.wantMsg)
		}
	}
	for k := range animIcons {
		if _, _, msg := validatePartsFields(nil, &k); msg != "" {
			t.Errorf("icon %q rejected", k)
		}
	}
	if len(animIcons) != 23 {
		t.Errorf("want exactly 23 icons, got %d", len(animIcons))
	}
}

func TestStreakFromDates(t *testing.T) {
	day := mustDate("2026-12-17")
	ds := func(s ...string) []time.Time {
		var out []time.Time
		for _, v := range s {
			out = append(out, mustDate(v).Time)
		}
		return out
	}
	cases := []struct {
		name  string
		prior []time.Time
		want  int
	}{
		{"no history", nil, 1},
		{"yesterday", ds("2026-12-16"), 2},
		{"three before", ds("2026-12-14", "2026-12-15", "2026-12-16"), 4},
		{"gap breaks it", ds("2026-12-14", "2026-12-16"), 2},
		{"only older", ds("2026-12-10", "2026-12-11"), 1},
		{"unordered", ds("2026-12-16", "2026-12-14", "2026-12-15"), 4},
		{"across a month", ds("2026-11-30", "2026-12-01"), 1},
	}
	for _, c := range cases {
		if got := streakFromDates(day, c.prior); got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
	}
	if got := streakFromDates(mustDate("2026-12-01"), ds("2026-11-29", "2026-11-30")); got != 3 {
		t.Errorf("month boundary: got %d, want 3", got)
	}
	// Twelve prior days in a row (the whole read window) give 13, as before.
	var prior []time.Time
	for i := 1; i <= streakWindowDays; i++ {
		prior = append(prior, day.AddDays(-i).Time)
	}
	if got := streakFromDates(day, prior); got != streakWindowDays+1 {
		t.Errorf("full window: got %d", got)
	}
}

func TestPlanCompletion(t *testing.T) {
	child := uuid.New()
	day := mustDate("2026-12-17")
	task := &completionTask{ID: uuid.New(), Title: "Su", XPValue: 3, TargetCount: 8}
	q := testQuestion(false, true)

	// New completion, two days of streak: 3 + 1 bonus, two writes.
	st := habitState{task: task, priorDates: []time.Time{day.AddDays(-1).Time}}
	res, writes, err := st.planCompletion(child, day, nil)
	if err != nil || res.XPAwarded != 4 || res.BaseXP != 3 || res.BonusXP != 1 || res.StreakDays != 2 || len(writes) != 2 {
		t.Fatalf("new: %+v %d %v", res, len(writes), err)
	}
	if writes[1].args[2] != 4 || writes[1].args[5] != res.ID {
		t.Errorf("xp write: %v", writes[1].args)
	}

	// Questions: wrong (or missing) answers write nothing.
	st = habitState{task: task, questions: []adminQuestionDTO{q}}
	if _, writes, err := st.planCompletion(child, day, nil); err == nil || writes != nil {
		t.Errorf("missing answers: %v %v", writes, err)
	}
	right := []answerInput{{QuestionID: q.ID, OptionIDs: []uuid.UUID{q.Options[1].ID}}}
	if _, writes, err := st.planCompletion(child, day, right); err != nil || len(writes) != 2 {
		t.Errorf("right answers: %v %v", writes, err)
	}

	// Already completed: no writes, no answer check, the paid amount reported.
	existing, paid := uuid.New(), 7
	st = habitState{task: task, completionID: &existing, paid: &paid, questions: []adminQuestionDTO{q},
		priorDates: []time.Time{day.AddDays(-1).Time, day.AddDays(-2).Time}}
	res, writes, err = st.planCompletion(child, day, nil)
	if err != nil || writes != nil || res.ID != existing || res.XPAwarded != 7 || res.BonusXP != 2 || res.BaseXP != 5 || res.StreakDays != 3 {
		t.Errorf("idempotent: %+v %v %v", res, writes, err)
	}
	// Without a ledger row the task's XP is reported.
	st.paid = nil
	if res, _, _ := st.planCompletion(child, day, nil); res.XPAwarded != 3 {
		t.Errorf("no ledger row: %+v", res)
	}
}

func TestProgressWriteAndRemove(t *testing.T) {
	child, task := uuid.New(), uuid.New()
	day := mustDate("2026-12-17")
	if w := progressWrite(child, task, day, 0); !strings.HasPrefix(w.sql, "DELETE") {
		t.Errorf("count 0 should delete: %s", w.sql)
	}
	if w := progressWrite(child, task, day, 3); !strings.HasPrefix(w.sql, "INSERT") || w.args[3] != 3 {
		t.Errorf("count 3 should upsert: %s %v", w.sql, w.args)
	}
	st := habitState{}
	if st.removeCompletion() != nil {
		t.Error("nothing to remove")
	}
	id := uuid.New()
	st.completionID = &id
	if ws := st.removeCompletion(); len(ws) != 2 || ws[0].args[1] != id || ws[1].args[0] != id {
		t.Errorf("remove: %v", ws)
	}
}

func mustDate(s string) dates.Date {
	d, err := dates.Parse(s)
	if err != nil {
		panic(err)
	}
	return d
}
