package family

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// Another family's parent (and an admin) can neither list nor delete a
// family's custom habits; both are refused before any database read.
func TestFamilyTasksOtherFamilyRefused(t *testing.T) {
	f := newAccessFixture(t)
	fam, other := uuid.New(), uuid.New()
	h := f.svc.Routes()
	for _, tok := range []string{f.parentToken(other), f.adminToken()} {
		for _, c := range []struct{ method, path string }{
			{"GET", "/api/habits/families/" + fam.String() + "/tasks"},
			{"DELETE", "/api/habits/families/" + fam.String() + "/tasks/" + uuid.NewString()},
		} {
			rec := do(h, c.method, c.path, tok, "")
			if rec.Code != http.StatusForbidden || rec.Body.Len() != 0 {
				t.Errorf("%s %s: got %d %q, want an empty 403", c.method, c.path, rec.Code, rec.Body.String())
			}
		}
	}
	if rec := do(h, "DELETE", "/api/habits/families/"+fam.String()+"/tasks/"+uuid.NewString(), "", ""); rec.Code != http.StatusUnauthorized {
		t.Errorf("no token: got %d, want 401", rec.Code)
	}
	if rec := do(h, "DELETE", "/api/habits/families/"+fam.String()+"/tasks/not-a-uuid", f.parentToken(fam), ""); rec.Code != http.StatusNotFound {
		t.Errorf("bad task id: got %d, want 404", rec.Code)
	}
}

// A parent's new habit is validated before any database read, with
// Azerbaijani messages.
func TestAddFamilyTaskValidationAzerbaijani(t *testing.T) {
	f := newAccessFixture(t)
	fam := uuid.New()
	h := f.svc.Routes()
	cat := uuid.NewString()
	for _, c := range []struct{ body, want string }{
		{`{"categoryId":"` + cat + `","title":"  ","xpValue":3}`, "Vərdişin başlığı tələb olunur."},
		{`{"categoryId":"` + cat + `","title":"Oxu","xpValue":0}`, "XP müsbət ədəd olmalıdır."},
		{`{"categoryId":"` + cat + `","title":"Oxu","xpValue":11}`, "Ailənin vərdişi ən çox 10 XP ola bilər."},
	} {
		rec := do(h, "POST", "/api/habits/families/"+fam.String()+"/tasks", f.parentToken(fam), c.body)
		var got struct{ Error string }
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		if rec.Code != http.StatusBadRequest || got.Error != c.want {
			t.Errorf("%s: got %d %q, want 400 %q", c.body, rec.Code, got.Error, c.want)
		}
	}
}
