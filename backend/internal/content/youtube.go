package content

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// youtube calls the YouTube Data API v3 for the SİMART channel. Missing
// YOUTUBE_API_KEY only fails when a call is actually made.
type youtube struct {
	apiKey string
	base   string
	handle string
	client *http.Client
}

func newYouTube(apiKey string) *youtube {
	return &youtube{apiKey: apiKey, base: "https://www.googleapis.com/youtube/v3/", handle: "@Simartaz",
		client: &http.Client{Timeout: 30 * time.Second}}
}

type discoveredVideo struct {
	YoutubeVideoID  string
	Title           string
	Duration        string // "m:ss" / "h:mm:ss"
	FoundInPlaylist string // "" when not in any known playlist
	PublishedAt     *time.Time
}

type playlistMeta struct {
	Title      string
	VideoCount int
}

func (y *youtube) get(ctx context.Context, path string, q url.Values, dst any) error {
	if y.apiKey == "" {
		return errors.New("missing YOUTUBE_API_KEY")
	}
	q.Set("key", y.apiKey)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, y.base+path+"?"+q.Encode(), nil)
	if err != nil {
		return err
	}
	resp, err := y.client.Do(req)
	if err != nil {
		// net/http's error quotes the URL, which has the key in it; keep only
		// the cause so it never reaches a log.
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return fmt.Errorf("youtube %s: %w", path, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("youtube %s returned %s", path, resp.Status)
	}
	return json.NewDecoder(resp.Body).Decode(dst)
}

// playlistMetadata is nil when the id isn't a real, public playlist.
func (y *youtube) playlistMetadata(ctx context.Context, playlistID string) (*playlistMeta, error) {
	var res struct {
		Items []struct {
			Snippet        struct{ Title string } `json:"snippet"`
			ContentDetails struct {
				ItemCount int `json:"itemCount"`
			} `json:"contentDetails"`
		} `json:"items"`
	}
	if err := y.get(ctx, "playlists", url.Values{"part": {"snippet,contentDetails"}, "id": {playlistID}}, &res); err != nil {
		return nil, err
	}
	if len(res.Items) == 0 {
		return nil, nil
	}
	return &playlistMeta{Title: res.Items[0].Snippet.Title, VideoCount: res.Items[0].ContentDetails.ItemCount}, nil
}

type playlistItem struct{ videoID, title string }

// playlistItems pages through a playlist, skipping private and deleted videos.
func (y *youtube) playlistItems(ctx context.Context, playlistID string) ([]playlistItem, error) {
	var items []playlistItem
	pageToken := ""
	for {
		q := url.Values{"part": {"snippet"}, "playlistId": {playlistID}, "maxResults": {"50"}}
		if pageToken != "" {
			q.Set("pageToken", pageToken)
		}
		var res struct {
			Items []struct {
				Snippet struct {
					Title      string `json:"title"`
					ResourceID struct {
						VideoID string `json:"videoId"`
					} `json:"resourceId"`
				} `json:"snippet"`
			} `json:"items"`
			NextPageToken string `json:"nextPageToken"`
		}
		if err := y.get(ctx, "playlistItems", q, &res); err != nil {
			return nil, err
		}
		for _, it := range res.Items {
			if it.Snippet.Title == "Private video" || it.Snippet.Title == "Deleted video" {
				continue
			}
			items = append(items, playlistItem{it.Snippet.ResourceID.VideoID, it.Snippet.Title})
		}
		if res.NextPageToken == "" {
			return items, nil
		}
		pageToken = res.NextPageToken
	}
}

// videosPerCall is the most ids one videos.list call takes.
const videosPerCall = 50

type videoDetail struct {
	duration    string     // "m:ss" / "h:mm:ss"
	publishedAt *time.Time // the video's own date; nil if YouTube gave none
}

// videoDetails maps video ids to their duration and publish date
// (videos.list). Ids YouTube doesn't return (removed, private) are missing.
func (y *youtube) videoDetails(ctx context.Context, ids []string) (map[string]videoDetail, error) {
	out := map[string]videoDetail{}
	for start := 0; start < len(ids); start += videosPerCall {
		end := min(start+videosPerCall, len(ids))
		var res struct {
			Items []struct {
				ID      string `json:"id"`
				Snippet struct {
					PublishedAt string `json:"publishedAt"`
				} `json:"snippet"`
				ContentDetails struct {
					Duration string `json:"duration"`
				} `json:"contentDetails"`
			} `json:"items"`
		}
		if err := y.get(ctx, "videos", url.Values{"part": {"snippet,contentDetails"}, "id": {strings.Join(ids[start:end], ",")}}, &res); err != nil {
			return nil, err
		}
		for _, it := range res.Items {
			d := videoDetail{duration: formatDuration(parseISODuration(it.ContentDetails.Duration))}
			if at, err := time.Parse(time.RFC3339, it.Snippet.PublishedAt); err == nil {
				d.publishedAt = &at
			}
			out[it.ID] = d
		}
	}
	return out, nil
}

func uniqueVideoIDs(items []playlistItem) []string {
	seen := map[string]bool{}
	var ids []string
	for _, it := range items {
		if !seen[it.videoID] {
			seen[it.videoID] = true
			ids = append(ids, it.videoID)
		}
	}
	return ids
}

// playlistVideos lists a playlist's videos with durations.
func (y *youtube) playlistVideos(ctx context.Context, playlistID string) ([]discoveredVideo, error) {
	items, err := y.playlistItems(ctx, playlistID)
	if err != nil {
		return nil, err
	}
	details, err := y.videoDetails(ctx, uniqueVideoIDs(items))
	if err != nil {
		return nil, err
	}
	out := make([]discoveredVideo, len(items))
	for i, it := range items {
		d, ok := details[it.videoID]
		if !ok {
			d.duration = "0:00"
		}
		out[i] = discoveredVideo{it.videoID, it.title, d.duration, playlistID, d.publishedAt}
	}
	return out, nil
}

// channelVideos lists every upload on the channel, noting the first known
// playlist each one appears in (playlists are scanned in the given order).
func (y *youtube) channelVideos(ctx context.Context, knownPlaylists []string) ([]discoveredVideo, error) {
	foundIn := map[string]string{}
	for _, pl := range knownPlaylists {
		items, err := y.playlistItems(ctx, pl)
		if err != nil {
			return nil, err
		}
		for _, it := range items {
			if _, seen := foundIn[it.videoID]; !seen {
				foundIn[it.videoID] = pl
			}
		}
	}
	var ch struct {
		Items []struct {
			ContentDetails struct {
				RelatedPlaylists struct {
					Uploads string `json:"uploads"`
				} `json:"relatedPlaylists"`
			} `json:"contentDetails"`
		} `json:"items"`
	}
	if err := y.get(ctx, "channels", url.Values{"part": {"contentDetails"}, "forHandle": {y.handle}}, &ch); err != nil {
		return nil, err
	}
	if len(ch.Items) == 0 {
		return nil, fmt.Errorf("YouTube channels.list returned no channel for handle '%s'", y.handle)
	}
	uploads, err := y.playlistItems(ctx, ch.Items[0].ContentDetails.RelatedPlaylists.Uploads)
	if err != nil {
		return nil, err
	}
	details, err := y.videoDetails(ctx, uniqueVideoIDs(uploads))
	if err != nil {
		return nil, err
	}
	out := make([]discoveredVideo, len(uploads))
	for i, it := range uploads {
		d, ok := details[it.videoID]
		if !ok {
			d.duration = "0:00"
		}
		out[i] = discoveredVideo{it.videoID, it.title, d.duration, foundIn[it.videoID], d.publishedAt}
	}
	return out, nil
}

var isoDuration = regexp.MustCompile(`^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$`)

// parseISODuration reads YouTube's ISO 8601 durations ("PT1H2M3S", "P1DT2S").
func parseISODuration(s string) int {
	m := isoDuration.FindStringSubmatch(s)
	if m == nil {
		return 0
	}
	num := func(v string) float64 { f, _ := strconv.ParseFloat(v, 64); return f }
	return int(num(m[1])*86400 + num(m[2])*3600 + num(m[3])*60 + num(m[4]))
}

// formatDuration: "m:ss", or "h:mm:ss" from an hour up — same as .NET's DurationFormat.
func formatDuration(total int) string {
	h, m, s := total/3600, total%3600/60, total%60
	if h > 0 {
		return fmt.Sprintf("%d:%02d:%02d", h, m, s)
	}
	return fmt.Sprintf("%d:%02d", m, s)
}

// parseDuration turns "m:ss" / "h:mm:ss" into seconds.
func parseDuration(s string) (int, error) {
	total := 0
	for _, part := range strings.Split(s, ":") {
		n, err := strconv.Atoi(strings.TrimSpace(part))
		if err != nil {
			return 0, fmt.Errorf("invalid duration %q", s)
		}
		total = total*60 + n
	}
	return total, nil
}
