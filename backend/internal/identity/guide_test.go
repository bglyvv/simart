package identity

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
)

func strp(s string) *string { return &s }

func TestGuideUpdateValidate(t *testing.T) {
	child := uuid.New()
	for _, tc := range []struct {
		name      string
		in        guideUpdate
		wantErr   bool
		wantChild uuid.UUID
	}{
		{"parent completed", guideUpdate{Subject: "parent", Version: 2, Status: "completed"}, false, uuid.Nil},
		{"child skipped", guideUpdate{Subject: "child", ChildID: strp(child.String()), Version: 1, Status: "skipped"}, false, child},
		{"max version", guideUpdate{Subject: "parent", Version: 1000, Status: "skipped"}, false, uuid.Nil},
		{"unknown subject", guideUpdate{Subject: "teacher", Version: 1, Status: "completed"}, true, uuid.Nil},
		{"empty subject", guideUpdate{Version: 1, Status: "completed"}, true, uuid.Nil},
		{"child without id", guideUpdate{Subject: "child", Version: 1, Status: "completed"}, true, uuid.Nil},
		{"child with bad id", guideUpdate{Subject: "child", ChildID: strp("x"), Version: 1, Status: "completed"}, true, uuid.Nil},
		{"version 0", guideUpdate{Subject: "parent", Version: 0, Status: "completed"}, true, uuid.Nil},
		{"version too big", guideUpdate{Subject: "parent", Version: 1001, Status: "completed"}, true, uuid.Nil},
		{"negative version", guideUpdate{Subject: "parent", Version: -1, Status: "completed"}, true, uuid.Nil},
		{"unknown status", guideUpdate{Subject: "parent", Version: 1, Status: "started"}, true, uuid.Nil},
		{"status case matters", guideUpdate{Subject: "parent", Version: 1, Status: "Completed"}, true, uuid.Nil},
	} {
		got, msg := tc.in.validate()
		if (msg != "") != tc.wantErr {
			t.Errorf("%s: message %q, wantErr %v", tc.name, msg, tc.wantErr)
		}
		if got != tc.wantChild {
			t.Errorf("%s: child %s, want %s", tc.name, got, tc.wantChild)
		}
	}
}

// TestRoutesRegister catches overlapping patterns (http.ServeMux panics) and
// checks the guide routes' auth and validation, which all answer before the
// database is touched (the store has no pool here).
func TestRoutesRegister(t *testing.T) {
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	h := New(nil, tokens, Config{}).Routes()

	familyID := uuid.New()
	own, _ := tokens.IssueFamily(familyID, uuid.New(), "p@example.com")
	other, _ := tokens.IssueFamily(uuid.New(), uuid.New(), "o@example.com")
	admin, _ := tokens.IssueAdmin(uuid.New(), "a@example.com")
	guide := "/api/identity/families/" + familyID.String() + "/guide"
	for _, tc := range []struct {
		name, method, path, token, body string
		want                            int
	}{
		{"GET no token", "GET", guide, "", "", http.StatusUnauthorized},
		{"PUT no token", "PUT", guide, "", `{"subject":"parent","version":1,"status":"completed"}`, http.StatusUnauthorized},
		{"GET bad token", "GET", guide, "nope", "", http.StatusUnauthorized},
		{"GET other family", "GET", guide, other, "", http.StatusForbidden},
		{"PUT other family", "PUT", guide, other, `{"subject":"parent","version":1,"status":"completed"}`, http.StatusForbidden},
		{"GET admin token", "GET", guide, admin, "", http.StatusForbidden},
		{"GET malformed family id", "GET", "/api/identity/families/x/guide", own, "", http.StatusNotFound},
		{"PUT bad JSON", "PUT", guide, own, `{`, http.StatusBadRequest},
		{"PUT fractional version", "PUT", guide, own, `{"subject":"parent","version":1.5,"status":"completed"}`, http.StatusBadRequest},
		{"PUT bad subject", "PUT", guide, own, `{"subject":"x","version":1,"status":"completed"}`, http.StatusBadRequest},
		{"PUT bad status", "PUT", guide, own, `{"subject":"parent","version":1,"status":"done"}`, http.StatusBadRequest},
		{"PUT bad version", "PUT", guide, own, `{"subject":"parent","version":0,"status":"skipped"}`, http.StatusBadRequest},
		{"PUT child without id", "PUT", guide, own, `{"subject":"child","version":1,"status":"skipped"}`, http.StatusBadRequest},
		{"POST not allowed", "POST", guide, own, `{}`, http.StatusMethodNotAllowed},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		if tc.token != "" {
			req.Header.Set("Authorization", "Bearer "+tc.token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, rec.Code, tc.want)
		}
	}
}
