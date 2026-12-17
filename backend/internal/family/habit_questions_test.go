package family

import (
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func testQuestion(correct ...bool) adminQuestionDTO {
	q := adminQuestionDTO{ID: uuid.New()}
	for _, c := range correct {
		q.Options = append(q.Options, adminOptionDTO{ID: uuid.New(), IsCorrect: c})
	}
	return q
}

func TestWrongQuestionIDs(t *testing.T) {
	single := testQuestion(false, true, false)
	multi := testQuestion(true, false, true, false)
	qs := []adminQuestionDTO{single, multi}
	opt := func(q adminQuestionDTO, i ...int) []uuid.UUID {
		var ids []uuid.UUID
		for _, n := range i {
			ids = append(ids, q.Options[n].ID)
		}
		return ids
	}
	cases := []struct {
		name    string
		answers []answerInput
		want    []uuid.UUID
	}{
		{"all right", []answerInput{{single.ID, opt(single, 1)}, {multi.ID, opt(multi, 0, 2)}}, nil},
		{"order of options doesn't matter", []answerInput{{multi.ID, opt(multi, 2, 0)}, {single.ID, opt(single, 1)}}, nil},
		{"no answers", nil, []uuid.UUID{single.ID, multi.ID}},
		{"missing answer", []answerInput{{single.ID, opt(single, 1)}}, []uuid.UUID{multi.ID}},
		{"empty selection", []answerInput{{single.ID, nil}, {multi.ID, opt(multi, 0, 2)}}, []uuid.UUID{single.ID}},
		{"wrong option", []answerInput{{single.ID, opt(single, 0)}, {multi.ID, opt(multi, 0, 2)}}, []uuid.UUID{single.ID}},
		{"extra option", []answerInput{{single.ID, opt(single, 1, 2)}, {multi.ID, opt(multi, 0, 2)}}, []uuid.UUID{single.ID}},
		{"multiple: only one of two correct", []answerInput{{single.ID, opt(single, 1)}, {multi.ID, opt(multi, 0)}}, []uuid.UUID{multi.ID}},
		{"multiple: all correct plus a wrong one", []answerInput{{single.ID, opt(single, 1)}, {multi.ID, opt(multi, 0, 1, 2)}}, []uuid.UUID{multi.ID}},
		{"option of another question", []answerInput{{single.ID, opt(multi, 0)}, {multi.ID, opt(multi, 0, 2)}}, []uuid.UUID{single.ID}},
		{"unknown option", []answerInput{{single.ID, append(opt(single, 1), uuid.New())}, {multi.ID, opt(multi, 0, 2)}}, []uuid.UUID{single.ID}},
		{"duplicate option ids", []answerInput{{single.ID, opt(single, 1, 1)}, {multi.ID, opt(multi, 0, 2)}}, nil},
		{"answer split over two entries", []answerInput{{single.ID, opt(single, 1)}, {multi.ID, opt(multi, 0)}, {multi.ID, opt(multi, 2)}}, nil},
		{"unknown question ignored", []answerInput{{uuid.New(), nil}, {single.ID, opt(single, 1)}, {multi.ID, opt(multi, 0, 2)}}, nil},
	}
	for _, c := range cases {
		got := wrongQuestionIDs(qs, c.answers)
		if got == nil {
			t.Errorf("%s: got nil, want a slice", c.name)
		}
		if !slices.Equal(got, c.want) && !(len(got) == 0 && len(c.want) == 0) {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
	if got := wrongQuestionIDs(nil, nil); got == nil || len(got) != 0 {
		t.Errorf("no questions: got %v, want []", got)
	}
}

func TestValidateCatalogTask(t *testing.T) {
	opts := func(correct ...bool) []optionInput {
		var out []optionInput
		for _, c := range correct {
			out = append(out, optionInput{Text: "Variant", IsCorrect: c})
		}
		return out
	}
	good := questionInput{Text: "Sual?", Options: opts(true, false)}
	many := make([]questionInput, 11)
	for i := range many {
		many[i] = good
	}
	cases := []struct {
		name  string
		title string
		xp    int
		qs    []questionInput
		want  string // substring of the message; "" = valid
	}{
		{"valid without questions", "Dişlər", 3, nil, ""},
		{"valid with questions", "Dişlər", 3, []questionInput{good, {Text: "İki?", Options: opts(true, true, false, false, false, false)}}, ""},
		{"ten questions", "Dişlər", 3, many[:10], ""},
		{"blank title", "  ", 3, nil, "Başlıq"},
		{"zero xp", "Dişlər", 0, nil, "XP"},
		{"negative xp", "Dişlər", -1, nil, "XP"},
		{"eleven questions", "Dişlər", 3, many, "Ən çox 10"},
		{"blank question", "Dişlər", 3, []questionInput{{Text: " ", Options: opts(true, false)}}, "Sual 1: sualın mətni"},
		{"one option", "Dişlər", 3, []questionInput{good, {Text: "?", Options: opts(true)}}, "Sual 2: 2–6"},
		{"seven options", "Dişlər", 3, []questionInput{{Text: "?", Options: opts(true, false, false, false, false, false, false)}}, "2–6"},
		{"blank option", "Dişlər", 3, []questionInput{{Text: "?", Options: []optionInput{{Text: "A", IsCorrect: true}, {Text: ""}}}}, "variantın mətni"},
		{"no correct option", "Dişlər", 3, []questionInput{{Text: "?", Options: opts(false, false)}}, "düzgün variant"},
	}
	for _, c := range cases {
		got := validateCatalogTask(c.title, c.xp, c.qs)
		if c.want == "" && got != "" || c.want != "" && !strings.Contains(got, c.want) {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}
