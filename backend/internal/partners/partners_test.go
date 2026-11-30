package partners

import "testing"

func strp(s string) *string { return &s }

func TestProposalValidate(t *testing.T) {
	cases := []struct {
		in   proposalInput
		want string
	}{
		{proposalInput{Title: "Kitab", CostXP: 100}, ""},
		{proposalInput{Title: "  ", CostXP: 100}, "Title is required."},
		{proposalInput{Title: "Kitab", CostXP: 0}, "CostXp must be between 1 and 5000."},
		{proposalInput{Title: "Kitab", CostXP: 5001}, "CostXp must be between 1 and 5000."},
		{proposalInput{Title: "Kitab", CostXP: 5000}, ""},
	}
	for _, c := range cases {
		if got := c.in.validate(); got != c.want {
			t.Errorf("validate(%+v) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestChangeNote(t *testing.T) {
	p := &proposalDTO{Title: "Kitab", Description: strp("a"), CostXP: 100, Icon: "book"}
	if got := changeNote(p, proposalInput{Title: "Kitab", Description: strp("a"), CostXP: 100, Icon: "book"}); got != "No fields actually changed" {
		t.Errorf("unchanged: %q", got)
	}
	got := changeNote(p, proposalInput{Title: "Kitab 2", Description: nil, CostXP: 150, Icon: "gift"})
	want := "Title: 'Kitab' → 'Kitab 2'; Description changed; CostXp: 100 → 150; Icon: 'book' → 'gift'"
	if got != want {
		t.Errorf("changeNote = %q, want %q", got, want)
	}
}
