package family

import (
	"testing"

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
