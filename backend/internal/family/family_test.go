package family

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/dates"
)

func TestSocialHandleMatchesDotNetByteOrder(t *testing.T) {
	// .NET Guid.ToByteArray() of 00112233-4455-6677-8899-aabbccddeeff starts
	// 33 22 11 00 …: bytes[0]=0x33 (51 % 20 = 11 -> "UlduzGücü"),
	// number = (0x22*256 + 0x11) % 100 = 8721 % 100 = 21.
	id := uuid.MustParse("00112233-4455-6677-8899-aabbccddeeff")
	if got, want := socialHandle(id), "@UlduzGücü_21"; got != want {
		t.Fatalf("socialHandle = %q, want %q", got, want)
	}
	if socialHandle(id) != socialHandle(id) {
		t.Fatal("handle must be stable")
	}
}

func TestGameXP(t *testing.T) {
	for score, want := range map[int]int{0: 5, 12: 7, 13: 8, 52: 15, 57: 16, 80: 21, 100: 25} {
		if got := gameXP(score); got != want {
			t.Errorf("gameXP(%d) = %d, want %d", score, got, want)
		}
	}
}

func TestStreakBonus(t *testing.T) {
	for days, want := range map[int]int{0: 0, 1: 0, 2: 1, 6: 5, 7: 5, 30: 5} {
		if got := streakBonus(days); got != want {
			t.Errorf("streakBonus(%d) = %d, want %d", days, got, want)
		}
	}
}

func TestComputeStreak(t *testing.T) {
	thursday, _ := dates.Parse("2026-11-26")
	done := map[string]bool{"2026-11-23": true, "2026-11-24": true} // Mon, Tue; Wed missed
	s := computeStreak(thursday, done)
	if s.ConsecutiveDays != 0 {
		t.Errorf("a missed Wednesday breaks the streak, got %d", s.ConsecutiveDays)
	}
	want := []string{"done", "done", "missed", "today", "upcoming", "upcoming", "upcoming"}
	for i, d := range s.Week {
		if d.State != want[i] {
			t.Errorf("day %d (%s) = %s, want %s", i, d.Date, d.State, want[i])
		}
	}
	if s.Week[0].Date.String() != "2026-11-23" {
		t.Errorf("week should start on Monday, got %s", s.Week[0].Date)
	}

	done["2026-11-25"] = true // Wed done: yesterday keeps today's streak alive
	if got := computeStreak(thursday, done).ConsecutiveDays; got != 3 {
		t.Errorf("streak alive from yesterday = %d, want 3", got)
	}
	done["2026-11-26"] = true
	if got := computeStreak(thursday, done).ConsecutiveDays; got != 4 {
		t.Errorf("streak including today = %d, want 4", got)
	}
}

func TestVoucherCode(t *testing.T) {
	code, err := voucherCode()
	if err != nil || len(code) != 10 {
		t.Fatalf("code %q err %v", code, err)
	}
	for _, ch := range code {
		if !containsRune(voucherAlphabet, ch) {
			t.Fatalf("unexpected character %q in %q", ch, code)
		}
	}
}

func containsRune(s string, r rune) bool {
	for _, c := range s {
		if c == r {
			return true
		}
	}
	return false
}

func TestComputeLevel(t *testing.T) {
	p := func(score int, diff string) levelPlay { return levelPlay{Score: score, Difficulty: diff} }
	for _, tc := range []struct {
		name  string
		plays []levelPlay
		want  string
		good  int
		bad   int
	}{
		{"no plays starts easy", nil, levelEasy, 0, 0},
		{"one good play is not enough", []levelPlay{p(90, "easy")}, levelEasy, 1, 0},
		{"two good plays move up", []levelPlay{p(90, "easy"), p(85, "easy")}, levelMedium, 0, 0},
		{"a middling play breaks the run", []levelPlay{p(90, "easy"), p(70, "easy"), p(95, "easy")}, levelEasy, 1, 0},
		{"up twice to hard", []levelPlay{p(90, "easy"), p(90, "easy"), p(88, "medium"), p(100, "medium")}, levelHard, 0, 0},
		{"hard is the top", []levelPlay{p(90, "hard"), p(90, "hard"), p(90, "hard")}, levelHard, 3, 0},
		{"two bad plays move down", []levelPlay{p(90, "easy"), p(90, "easy"), p(40, "medium"), p(30, "medium")}, levelEasy, 0, 0},
		{"easy is the floor", []levelPlay{p(10, "easy"), p(20, "easy"), p(0, "easy")}, levelEasy, 0, 3},
		{"plays from before levels count at the current level", []levelPlay{p(90, ""), p(95, ""), p(90, ""), p(85, "")}, levelHard, 0, 0},
		{"a play at another level (another tab) is followed", []levelPlay{p(90, "easy"), p(60, "medium")}, levelMedium, 0, 0},
		{"50 is not a bad score", []levelPlay{p(50, "medium"), p(50, "medium")}, levelMedium, 0, 0},
	} {
		got := computeLevel(tc.plays)
		if got.Difficulty != tc.want || got.GoodRun != tc.good || got.BadRun != tc.bad || got.Plays != len(tc.plays) {
			t.Errorf("%s: got %+v, want %s good %d bad %d", tc.name, got, tc.want, tc.good, tc.bad)
		}
	}
}

func TestGameXPAtLevel(t *testing.T) {
	for _, tc := range []struct {
		score int
		level string
		want  int
	}{
		{80, "", 21}, {80, levelEasy, 21}, {80, levelMedium, 26}, {80, levelHard, 32},
		{100, levelHard, 38}, {0, levelHard, 8}, {0, levelMedium, 6},
	} {
		if got := gameXPAt(tc.score, tc.level); got != tc.want {
			t.Errorf("gameXPAt(%d, %q) = %d, want %d", tc.score, tc.level, got, tc.want)
		}
	}
	if minLevel(levelHard, levelMedium) != levelMedium || minLevel(levelEasy, levelHard) != levelEasy {
		t.Error("minLevel")
	}
}

func TestDurationSeconds(t *testing.T) {
	end := time.Date(2026, 12, 8, 10, 2, 15, 400_000_000, time.UTC)
	if got := durationSeconds(nil, end); got != nil {
		t.Errorf("no start: got %d, want nil", *got)
	}
	start := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	if got := durationSeconds(&start, end); got == nil || *got != 135 {
		t.Errorf("got %v, want 135", got)
	}
	later := end.Add(time.Minute)
	if got := durationSeconds(&later, end); got == nil || *got != 0 {
		t.Errorf("start after end: got %v, want 0", got)
	}
}
