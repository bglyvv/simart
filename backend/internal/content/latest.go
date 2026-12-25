package content

import (
	"context"
	"embed"
	"log/slog"
	"net/http"
	"time"

	"simart/internal/platform/httpx"
)

// Migrations are this service's SQL migrations, applied at start-up.
//
//go:embed migrations/*.sql
var Migrations embed.FS

const (
	// latestPerKind is how many animations and how many podcasts /latest returns.
	latestPerKind = 3
	// minPodcastSeconds: the parents' playlists also hold short teaser clips
	// of the episodes. Real episodes are far longer than ten minutes, so
	// anything shorter isn't listed as one.
	minPodcastSeconds = 600

	// assignLookupTimeout bounds the date lookup while an admin waits for a save.
	assignLookupTimeout = 5 * time.Second
	// backfillTimeout bounds the whole start-up backfill.
	backfillTimeout = 2 * time.Minute
)

type latestVideoDTO struct {
	YoutubeID     string     `json:"youtubeId"`
	Title         string     `json:"title"`
	Duration      string     `json:"duration"`
	PlaylistTitle string     `json:"playlistTitle"`
	PublishedAt   *time.Time `json:"publishedAt"`
}

type latestDTO struct {
	Animations []latestVideoDTO `json:"animations"`
	Podcasts   []latestVideoDTO `json:"podcasts"`
}

// latest: the newest animations and podcast episodes, for the public landing
// page. The playlist's audience decides which list a video belongs to.
func (s *Service) latest(w http.ResponseWriter, r *http.Request) {
	rows, err := s.pool.Query(r.Context(),
		`SELECT audience, youtube_video_id, title, duration_seconds, playlist_title, published_at FROM (
			SELECT p.audience, v.youtube_video_id, v.title, v.duration_seconds, p.title AS playlist_title, v.published_at,
			       row_number() OVER (PARTITION BY p.audience
			                          ORDER BY v.published_at DESC NULLS LAST, v.sort_order, v.id) AS n
			FROM videos v JOIN playlists p ON p.id = v.playlist_id
			WHERE NOT v.is_deleted AND NOT p.is_deleted
			  AND (p.audience = 'child' OR (p.audience = 'parent' AND v.duration_seconds >= $1))
		 ) ranked WHERE n <= $2 ORDER BY audience, n`, minPodcastSeconds, latestPerKind)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := latestDTO{Animations: []latestVideoDTO{}, Podcasts: []latestVideoDTO{}}
	for rows.Next() {
		var audience string
		var v latestVideoDTO
		var secs int
		if err := rows.Scan(&audience, &v.YoutubeID, &v.Title, &secs, &v.PlaylistTitle, &v.PublishedAt); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		v.Duration = formatDuration(secs)
		if v.PublishedAt != nil {
			utc := v.PublishedAt.UTC()
			v.PublishedAt = &utc
		}
		if audience == "parent" {
			out.Podcasts = append(out.Podcasts, v)
		} else {
			out.Animations = append(out.Animations, v)
		}
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// lookupPublishedAt asks YouTube when one video was published. Nil when that
// can't be found out: the date is never worth failing an admin's save for, and
// the next start-up's backfill tries again.
func (s *Service) lookupPublishedAt(ctx context.Context, youtubeID string) *time.Time {
	ctx, cancel := context.WithTimeout(ctx, assignLookupTimeout)
	defer cancel()
	details, err := s.yt.videoDetails(ctx, []string{youtubeID})
	if err != nil {
		slog.Warn("video saved without its publish date", "video", youtubeID, "err", err)
		return nil
	}
	return details[youtubeID].publishedAt
}

// BackfillPublishedDates fills videos.published_at from YouTube where it's
// missing: rows from before the column existed, the seed's rows, and saves
// whose lookup failed. It returns at once and works in the background, once
// per start (no timer, so an idle database can sleep). Without an API key it
// does nothing. Call it after SeedLibrary.
func (s *Service) BackfillPublishedDates(ctx context.Context) {
	if s.yt.apiKey == "" {
		return
	}
	go func() {
		defer func() {
			if p := recover(); p != nil {
				slog.Error("publish date backfill panicked", "panic", p)
			}
		}()
		ctx, cancel := context.WithTimeout(ctx, backfillTimeout)
		defer cancel()
		missing, filled, err := s.backfillPublishedDates(ctx)
		switch {
		case err != nil:
			slog.Warn("publish date backfill stopped early", "missing", missing, "filled", filled, "err", err)
		case missing > 0:
			slog.Info("filled video publish dates", "missing", missing, "filled", filled)
		}
	}()
}

func (s *Service) backfillPublishedDates(ctx context.Context) (missing int, filled int64, err error) {
	rows, err := s.pool.Query(ctx, `SELECT DISTINCT youtube_video_id FROM videos WHERE published_at IS NULL`)
	if err != nil {
		return 0, 0, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return 0, 0, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return 0, 0, err
	}
	filled, err = fillDates(ctx, ids, s.yt.videoDetails, func(ctx context.Context, ids []string, dates []time.Time) (int64, error) {
		tag, err := s.pool.Exec(ctx,
			`UPDATE videos v SET published_at = d.published_at
			 FROM unnest($1::text[], $2::timestamptz[]) AS d(youtube_video_id, published_at)
			 WHERE v.youtube_video_id = d.youtube_video_id AND v.published_at IS NULL`, ids, dates)
		return tag.RowsAffected(), err
	})
	return len(ids), filled, err
}

// fillDates fetches and saves one YouTube batch at a time, so a failure keeps
// what was already saved. Videos YouTube doesn't return (removed or private)
// are left alone.
func fillDates(ctx context.Context, ids []string,
	fetch func(context.Context, []string) (map[string]videoDetail, error),
	save func(context.Context, []string, []time.Time) (int64, error),
) (int64, error) {
	var filled int64
	for start := 0; start < len(ids); start += videosPerCall {
		batch := ids[start:min(start+videosPerCall, len(ids))]
		details, err := fetch(ctx, batch)
		if err != nil {
			return filled, err
		}
		var found []string
		var dates []time.Time
		for _, id := range batch {
			if at := details[id].publishedAt; at != nil {
				found, dates = append(found, id), append(dates, *at)
			}
		}
		if len(found) == 0 {
			continue
		}
		n, err := save(ctx, found, dates)
		if err != nil {
			return filled, err
		}
		filled += n
	}
	return filled, nil
}
