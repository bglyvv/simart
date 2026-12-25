package content

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"simart/internal/platform/migrate"
)

func testYouTube(t *testing.T, h http.HandlerFunc) *youtube {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	y := newYouTube("secret-key")
	y.base = srv.URL + "/"
	return y
}

func TestMigrationsLoad(t *testing.T) {
	files, err := migrate.Load(Migrations, "migrations")
	if err != nil || len(files) == 0 || files[0].Version != "0001_video_published_at" {
		t.Fatalf("migrations = %v, %v", files, err)
	}
}

func TestVideoDetails(t *testing.T) {
	y := testYouTube(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/videos" || r.URL.Query().Get("id") != "a,b,gone" {
			t.Errorf("unexpected request %s id=%s", r.URL.Path, r.URL.Query().Get("id"))
		}
		fmt.Fprint(w, `{"items":[
			{"id":"a","snippet":{"publishedAt":"2026-05-01T10:00:00Z"},"contentDetails":{"duration":"PT42M19S"}},
			{"id":"b","snippet":{"publishedAt":"soon"},"contentDetails":{"duration":"PT9S"}}]}`)
	})
	got, err := y.videoDetails(context.Background(), []string{"a", "b", "gone"})
	if err != nil {
		t.Fatal(err)
	}
	if a := got["a"]; a.duration != "42:19" || a.publishedAt == nil || !a.publishedAt.Equal(time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)) {
		t.Errorf("a = %+v", a)
	}
	if b := got["b"]; b.duration != "0:09" || b.publishedAt != nil { // a bad date is unknown, not an error
		t.Errorf("b = %+v", b)
	}
	if _, ok := got["gone"]; ok {
		t.Error("a video YouTube doesn't know should be missing")
	}
}

// The key is in the request URL, which net/http puts in its errors.
func TestErrorsDontCarryTheKey(t *testing.T) {
	y := newYouTube("secret-key")
	y.base = "http://127.0.0.1:1/" // nothing listens here
	_, err := y.videoDetails(context.Background(), []string{"a"})
	if err == nil || strings.Contains(err.Error(), "secret-key") {
		t.Errorf("err = %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := y.videoDetails(ctx, []string{"a"}); !errors.Is(err, context.Canceled) {
		t.Errorf("the cause should survive, got %v", err)
	}
}

func TestLookupPublishedAtFailureIsNil(t *testing.T) {
	y := testYouTube(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusForbidden) })
	for _, s := range []*Service{{yt: y}, {yt: newYouTube("")}} {
		if at := s.lookupPublishedAt(context.Background(), "a"); at != nil {
			t.Errorf("got %v, want nil", at)
		}
	}
}

func TestBackfillWithoutKeyDoesNothing(t *testing.T) {
	New(nil, nil, "").BackfillPublishedDates(context.Background()) // would panic on the nil pool
}

func TestFillDates(t *testing.T) {
	ids := make([]string, 120)
	for i := range ids {
		ids[i] = fmt.Sprintf("v%d", i)
	}
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	var calls []int
	failOn := 0
	fetch := func(_ context.Context, batch []string) (map[string]videoDetail, error) {
		calls = append(calls, len(batch))
		if len(calls) == failOn {
			return nil, errors.New("quota")
		}
		out := map[string]videoDetail{}
		for _, id := range batch {
			if id != "v0" { // removed from YouTube
				out[id] = videoDetail{publishedAt: &at}
			}
		}
		return out, nil
	}
	save := func(_ context.Context, ids []string, dates []time.Time) (int64, error) {
		if len(ids) != len(dates) || len(ids) == 0 {
			t.Errorf("save got %d ids, %d dates", len(ids), len(dates))
		}
		return int64(len(ids)), nil
	}
	n, err := fillDates(context.Background(), ids, fetch, save)
	if err != nil || n != 119 || fmt.Sprint(calls) != "[50 50 20]" {
		t.Errorf("filled %d, %v, calls %v", n, err, calls)
	}
	// A failing batch stops, keeping what was saved.
	calls, failOn = nil, 2
	n, err = fillDates(context.Background(), ids, fetch, save)
	if err == nil || n != 49 || len(calls) != 2 {
		t.Errorf("filled %d, %v, calls %v", n, err, calls)
	}
}
