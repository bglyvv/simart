package exam

import (
	"encoding/json"
	"strings"
	"testing"
)

func marshal(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// The author-facing student shapes always carry "school" (a string or null).
func TestSchoolInStudentShapes(t *testing.T) {
	s := "Bakı şəhəri 6 nömrəli tam orta məktəb"
	for name, v := range map[string]any{
		"roster member": memberDTO{},
		"result row":    resultRowDTO{},
		"grading item":  gradingItemDTO{},
	} {
		if got := marshal(t, v); !strings.Contains(got, `"school":null`) {
			t.Errorf("%s without a school: %s", name, got)
		}
	}
	if got := marshal(t, memberDTO{School: &s}); !strings.Contains(got, `"school":"`+s+`"`) {
		t.Errorf("roster member with a school: %s", got)
	}
	if got := marshal(t, gradingItemDTO{School: &s}); !strings.Contains(got, `"school":"`+s+`"`) {
		t.Errorf("grading item with a school: %s", got)
	}
}

// One attempt's result: the child's own view has neither childName nor
// school; the author's view has school as a string or an explicit null.
func TestSchoolInAttemptResult(t *testing.T) {
	if got := marshal(t, attemptResultDTO{}); strings.Contains(got, `"school"`) || strings.Contains(got, `"childName"`) {
		t.Errorf("child view leaks the student fields: %s", got)
	}
	if got := marshal(t, attemptResultDTO{ChildName: "Aylin", School: &nullableString{}}); !strings.Contains(got, `"school":null`) {
		t.Errorf("author view without a school: %s", got)
	}
	s := "Quba rayonu 1 nömrəli məktəb"
	if got := marshal(t, attemptResultDTO{ChildName: "Aylin", School: &nullableString{&s}}); !strings.Contains(got, `"school":"`+s+`"`) {
		t.Errorf("author view with a school: %s", got)
	}
}
