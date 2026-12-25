// Package content is the video catalog service: playlists and videos (always
// played from YouTube, never stored), the YouTube sync where an admin reviews
// every new upload, importing a whole YouTube playlist, soft delete with
// cascade, the "Silinmiş" views and restore.
//
// Owns: playlists, videos. A child's watch progress lives in the family
// service (it reads videos to resolve a YouTube id).
//
// A playlist's public id is its YouTube playlist id, or its database id for a
// playlist that isn't on YouTube; every route that takes a playlist id
// accepts either, deleted playlists included.
package content

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// Service holds the dependencies of every handler.
type Service struct {
	pool   *pgxpool.Pool
	tokens *auth.Tokens
	yt     *youtube
}

// New builds the service.
func New(pool *pgxpool.Pool, tokens *auth.Tokens, youtubeAPIKey string) *Service {
	return &Service{pool: pool, tokens: tokens, yt: newYouTube(youtubeAPIKey)}
}

// Routes registers every endpoint this service owns.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	need := s.tokens.Require
	mux.HandleFunc("GET /healthz", httpx.Health)

	mux.HandleFunc("GET /api/content/playlists", s.playlists) // open: the family app's video library
	mux.HandleFunc("GET /api/content/latest", s.latest)       // open: the landing page
	mux.HandleFunc("POST /api/content/playlists", need(s.createPlaylist))
	mux.HandleFunc("POST /api/content/playlists/verify-youtube", need(s.verifyYoutube))
	mux.HandleFunc("POST /api/content/playlists/import-youtube", need(s.importYoutube))
	mux.HandleFunc("POST /api/content/sync", need(s.sync))
	mux.HandleFunc("POST /api/content/videos", need(s.assignVideo))
	mux.HandleFunc("DELETE /api/content/videos/{youtubeVideoId}", need(s.deleteVideo))
	mux.HandleFunc("DELETE /api/content/playlists/{playlistId}", need(s.deletePlaylist))
	mux.HandleFunc("GET /api/content/deleted-playlists", need(s.deletedPlaylists))
	mux.HandleFunc("GET /api/content/deleted-videos", need(s.deletedVideos))
	mux.HandleFunc("POST /api/content/videos/{youtubeVideoId}/restore", need(s.restoreVideo))
	mux.HandleFunc("POST /api/content/playlists/{playlistId}/restore", need(s.restorePlaylist))
	mux.HandleFunc("GET /api/content/playlists/{playlistId}/videos", need(s.playlistVideos))
	mux.HandleFunc("POST /api/content/videos/{youtubeVideoId}/move", need(s.moveVideo))
	return mux
}

func now() time.Time { return time.Now().UTC() }

func requireAdmin(w http.ResponseWriter, r *http.Request) bool {
	if !auth.IsAdmin(r) {
		httpx.Status(w, http.StatusForbidden)
		return false
	}
	return true
}

func playlistNotFound(w http.ResponseWriter, id string) {
	httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Playlist '%s' was not found.", id))
}

func videoNotFound(w http.ResponseWriter, id string) {
	httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Video '%s' was not found.", id))
}

const notOnYouTube = "Playlist YouTube-da tapılmadı."

// resolvePlaylist turns a public id (YouTube id or database id) into the
// database id, deleted playlists included. Nil when nothing matches.
func (s *Service) resolvePlaylist(ctx context.Context, publicID string) (*uuid.UUID, error) {
	var id uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT id FROM playlists WHERE youtube_playlist_id = $1 LIMIT 1`, publicID).Scan(&id)
	if err == nil {
		return &id, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	parsed, perr := uuid.Parse(publicID)
	if perr != nil {
		return nil, nil
	}
	var exists bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM playlists WHERE id = $1)`, parsed).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		return nil, nil
	}
	return &parsed, nil
}

func (s *Service) youtubePlaylistExists(ctx context.Context, youtubeID string) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM playlists WHERE youtube_playlist_id = $1)`, youtubeID).Scan(&ok)
	return ok, err
}

// ================================================================ the catalog

type videoDTO struct {
	YoutubeID string `json:"youtubeId"`
	Title     string `json:"title"`
	Duration  string `json:"duration"`
}

type playlistDTO struct {
	ID                string     `json:"id"`
	YoutubePlaylistID *string    `json:"youtubePlaylistId"`
	Title             string     `json:"title"`
	Audience          string     `json:"audience"`
	Description       *string    `json:"description"`
	ColorFrom         string     `json:"colorFrom"`
	ColorTo           string     `json:"colorTo"`
	Videos            []videoDTO `json:"videos"`
}

// playlists: the active playlists with their active videos; ?audience=parent|child filters.
func (s *Service) playlists(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	audience := ""
	if q.Has("audience") {
		audience = q.Get("audience")
		if audience != "parent" && audience != "child" {
			httpx.Error(w, http.StatusBadRequest,
				fmt.Sprintf("Unknown audience '%s'. Use 'parent' or 'child', or omit it for both.", audience))
			return
		}
	}
	ctx := r.Context()
	rows, err := s.pool.Query(ctx,
		`SELECT id, youtube_playlist_id, title, audience, description, color_from, color_to FROM playlists WHERE NOT is_deleted`)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := []playlistDTO{}
	index := map[uuid.UUID]int{}
	var ids []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		var p playlistDTO
		var aud string
		if err := rows.Scan(&id, &p.YoutubePlaylistID, &p.Title, &aud, &p.Description, &p.ColorFrom, &p.ColorTo); err != nil {
			rows.Close()
			httpx.Internal(w, r, err)
			return
		}
		p.Audience = "child"
		if aud == "parent" {
			p.Audience = "parent"
		}
		if audience != "" && p.Audience != audience {
			continue
		}
		p.ID = id.String()
		if p.YoutubePlaylistID != nil {
			p.ID = *p.YoutubePlaylistID
		}
		p.Videos = []videoDTO{}
		index[id] = len(out)
		ids = append(ids, id)
		out = append(out, p)
	}
	rows.Close()
	if len(ids) > 0 {
		vrows, err := s.pool.Query(ctx,
			`SELECT playlist_id, youtube_video_id, title, duration_seconds FROM videos
			 WHERE playlist_id = ANY($1) AND NOT is_deleted ORDER BY sort_order`, ids)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		defer vrows.Close()
		for vrows.Next() {
			var pid uuid.UUID
			var v videoDTO
			var secs int
			if err := vrows.Scan(&pid, &v.YoutubeID, &v.Title, &secs); err != nil {
				httpx.Internal(w, r, err)
				return
			}
			v.Duration = formatDuration(secs)
			out[index[pid]].Videos = append(out[index[pid]].Videos, v)
		}
	}
	httpx.JSON(w, http.StatusOK, out)
}

// ================================================================ playlists (admin)

type playlistInput struct {
	YoutubePlaylistID *string `json:"youtubePlaylistId"`
	Title             string  `json:"title"`
	Audience          string  `json:"audience"`
	Description       *string `json:"description"`
	ColorFrom         string  `json:"colorFrom"`
	ColorTo           string  `json:"colorTo"`
}

// validate checks the fields shared by create and import.
func (in playlistInput) validate(w http.ResponseWriter) bool {
	switch {
	case strings.TrimSpace(in.Title) == "":
		httpx.Error(w, http.StatusBadRequest, "title is required.")
	case in.Audience != "parent" && in.Audience != "child":
		httpx.Error(w, http.StatusBadRequest, "audience must be 'parent' or 'child'.")
	case strings.TrimSpace(in.ColorFrom) == "" || strings.TrimSpace(in.ColorTo) == "":
		httpx.Error(w, http.StatusBadRequest, "colorFrom and colorTo are required.")
	default:
		return true
	}
	return false
}

func (in playlistInput) description() *string {
	if in.Description == nil {
		return nil
	}
	d := strings.TrimSpace(*in.Description)
	return &d
}

type createdPlaylistDTO struct {
	ID                uuid.UUID `json:"id"`
	PublicID          string    `json:"publicId"`
	YoutubePlaylistID *string   `json:"youtubePlaylistId"`
	Title             string    `json:"title"`
	Audience          string    `json:"audience"`
	Description       *string   `json:"description"`
	ColorFrom         string    `json:"colorFrom"`
	ColorTo           string    `json:"colorTo"`
}

// execer is satisfied by both the pool and a transaction.
type execer interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func insertPlaylist(ctx context.Context, q execer, p createdPlaylistDTO) error {
	_, err := q.Exec(ctx,
		`INSERT INTO playlists (id, youtube_playlist_id, title, audience, description, color_from, color_to, is_deleted)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,false)`,
		p.ID, p.YoutubePlaylistID, p.Title, p.Audience, p.Description, p.ColorFrom, p.ColorTo)
	return err
}

// createPlaylist registers a playlist; the YouTube id is optional. A YouTube
// id that already exists (even deleted) is rejected rather than duplicated.
func (s *Service) createPlaylist(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var in playlistInput
	if !httpx.Decode(w, r, &in) || !in.validate(w) {
		return
	}
	ctx := r.Context()
	var ytID *string
	if in.YoutubePlaylistID != nil && strings.TrimSpace(*in.YoutubePlaylistID) != "" {
		v := strings.TrimSpace(*in.YoutubePlaylistID)
		ytID = &v
		exists, err := s.youtubePlaylistExists(ctx, v)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if exists {
			httpx.Error(w, http.StatusConflict, fmt.Sprintf("Playlist '%s' already exists.", v))
			return
		}
	}
	p := createdPlaylistDTO{ID: uuid.New(), YoutubePlaylistID: ytID, Title: strings.TrimSpace(in.Title), Audience: in.Audience,
		Description: in.description(), ColorFrom: in.ColorFrom, ColorTo: in.ColorTo}
	p.PublicID = p.ID.String()
	if ytID != nil {
		p.PublicID = *ytID
	}
	if err := insertPlaylist(ctx, s.pool, p); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/content/playlists/"+p.PublicID, p)
}

// verifyYoutube is the create form's "Yoxla" dry run: does this playlist exist on YouTube?
func (s *Service) verifyYoutube(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var body struct {
		YoutubePlaylistID string `json:"youtubePlaylistId"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	id := strings.TrimSpace(body.YoutubePlaylistID)
	if id == "" {
		httpx.Error(w, http.StatusBadRequest, "youtubePlaylistId is required.")
		return
	}
	meta, err := s.yt.playlistMetadata(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if meta == nil {
		httpx.Error(w, http.StatusNotFound, notOnYouTube)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"youtubePlaylistId": id, "title": meta.Title, "videoCount": meta.VideoCount})
}

// importYoutube registers a YouTube playlist and adds all of its videos that
// aren't in the catalog yet.
func (s *Service) importYoutube(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var in playlistInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	ytID := ""
	if in.YoutubePlaylistID != nil {
		ytID = strings.TrimSpace(*in.YoutubePlaylistID)
	}
	if ytID == "" {
		httpx.Error(w, http.StatusBadRequest, "youtubePlaylistId is required.")
		return
	}
	if !in.validate(w) {
		return
	}
	ctx := r.Context()
	if exists, err := s.youtubePlaylistExists(ctx, ytID); err != nil {
		httpx.Internal(w, r, err)
		return
	} else if exists {
		httpx.Error(w, http.StatusConflict, fmt.Sprintf("Playlist '%s' already exists.", ytID))
		return
	}
	meta, err := s.yt.playlistMetadata(ctx, ytID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if meta == nil {
		httpx.Error(w, http.StatusNotFound, notOnYouTube)
		return
	}
	videos, err := s.yt.playlistVideos(ctx, ytID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	p := createdPlaylistDTO{ID: uuid.New(), PublicID: ytID, YoutubePlaylistID: &ytID, Title: strings.TrimSpace(in.Title),
		Audience: in.Audience, Description: in.description(), ColorFrom: in.ColorFrom, ColorTo: in.ColorTo}
	imported, skipped := 0, 0
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := insertPlaylist(ctx, tx, p); err != nil {
			return err
		}
		existing, err := existingVideoIDs(ctx, tx)
		if err != nil {
			return err
		}
		for i, v := range videos {
			if existing[v.YoutubeVideoID] {
				skipped++
				continue
			}
			secs, _ := parseDuration(v.Duration)
			if _, err := tx.Exec(ctx,
				`INSERT INTO videos (id, playlist_id, youtube_video_id, title, duration_seconds, audience, sort_order, published_at, is_deleted)
				 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false)`,
				uuid.New(), p.ID, v.YoutubeVideoID, v.Title, secs, in.Audience, i-skipped, v.PublishedAt); err != nil {
				return err
			}
			existing[v.YoutubeVideoID] = true
			imported++
		}
		return nil
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/content/playlists/"+ytID,
		map[string]any{"playlist": p, "importedVideoCount": imported, "skippedExistingCount": skipped})
}

func existingVideoIDs(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}) (map[string]bool, error) {
	rows, err := q.Query(ctx, `SELECT youtube_video_id FROM videos`) // deleted ones too
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// ================================================================ sync & review

type discoveredDTO struct {
	YoutubeVideoID         string  `json:"youtubeVideoId"`
	Title                  string  `json:"title"`
	Duration               string  `json:"duration"`
	SuggestedPlaylistID    *string `json:"suggestedPlaylistId"`
	SuggestedPlaylistTitle *string `json:"suggestedPlaylistTitle"`
	SuggestedAudience      *string `json:"suggestedAudience"`
}

// sync lists every upload on the channel that isn't in the catalog yet, with
// the known playlist it was found in as a suggestion. It writes nothing: the
// admin confirms each video with POST /api/content/videos.
func (s *Service) sync(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	ctx := r.Context()
	rows, err := s.pool.Query(ctx,
		`SELECT youtube_playlist_id, title, audience FROM playlists WHERE NOT is_deleted AND youtube_playlist_id IS NOT NULL`)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	type known struct{ title, audience string }
	knownByID := map[string]known{}
	var order []string
	for rows.Next() {
		var id, title, aud string
		if err := rows.Scan(&id, &title, &aud); err != nil {
			rows.Close()
			httpx.Internal(w, r, err)
			return
		}
		knownByID[id] = known{title, aud}
		order = append(order, id)
	}
	rows.Close()
	existing, err := existingVideoIDs(ctx, s.pool)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	videos, err := s.yt.channelVideos(ctx, order)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := []discoveredDTO{}
	for _, v := range videos {
		if existing[v.YoutubeVideoID] {
			continue
		}
		d := discoveredDTO{YoutubeVideoID: v.YoutubeVideoID, Title: v.Title, Duration: v.Duration}
		if v.FoundInPlaylist != "" {
			pl := v.FoundInPlaylist
			d.SuggestedPlaylistID = &pl
			if k, ok := knownByID[pl]; ok {
				d.SuggestedPlaylistTitle, d.SuggestedAudience = &k.title, &k.audience
			}
		}
		out = append(out, d)
	}
	httpx.JSON(w, http.StatusOK, out)
}

// assignVideo adds one reviewed video, to a playlist or to none.
func (s *Service) assignVideo(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var body struct {
		YoutubeVideoID    string  `json:"youtubeVideoId"`
		Title             string  `json:"title"`
		Duration          string  `json:"duration"`
		YoutubePlaylistID *string `json:"youtubePlaylistId"`
		Audience          string  `json:"audience"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	switch {
	case strings.TrimSpace(body.YoutubeVideoID) == "":
		httpx.Error(w, http.StatusBadRequest, "youtubeVideoId is required.")
		return
	case strings.TrimSpace(body.Title) == "":
		httpx.Error(w, http.StatusBadRequest, "title is required.")
		return
	case body.Audience != "parent" && body.Audience != "child":
		httpx.Error(w, http.StatusBadRequest, "audience must be 'parent' or 'child'.")
		return
	}
	ctx := r.Context()
	var playlistID *uuid.UUID
	if body.YoutubePlaylistID != nil {
		id, err := s.resolvePlaylist(ctx, *body.YoutubePlaylistID)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if id == nil {
			playlistNotFound(w, *body.YoutubePlaylistID)
			return
		}
		playlistID = id
	}
	secs, err := parseDuration(body.Duration)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "duration must look like m:ss or h:mm:ss.")
		return
	}
	publishedAt := s.lookupPublishedAt(ctx, body.YoutubeVideoID)
	id, title := uuid.New(), strings.TrimSpace(body.Title)
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		sortOrder := 0
		if playlistID != nil {
			if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM videos WHERE playlist_id = $1 AND NOT is_deleted`, *playlistID).
				Scan(&sortOrder); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx,
			`INSERT INTO videos (id, playlist_id, youtube_video_id, title, duration_seconds, audience, sort_order, published_at, is_deleted)
			 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false)`, id, playlistID, body.YoutubeVideoID, title, secs, body.Audience, sortOrder, publishedAt)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/content/videos/"+id.String(), map[string]any{
		"id": id, "youtubeVideoId": body.YoutubeVideoID, "title": title, "playlistId": playlistID, "audience": body.Audience})
}

// ================================================================ delete / restore / move

// deleteVideo hides a video from the feed (soft delete).
func (s *Service) deleteVideo(w http.ResponseWriter, r *http.Request) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	ytID := r.PathValue("youtubeVideoId")
	tag, err := s.pool.Exec(r.Context(),
		`UPDATE videos SET is_deleted = true, deleted_at = $2, deleted_by = $3
		 WHERE id = (SELECT id FROM videos WHERE youtube_video_id = $1 AND NOT is_deleted LIMIT 1)`, ytID, now(), adminID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		videoNotFound(w, ytID)
		return
	}
	httpx.NoContent(w)
}

// deletePlaylist soft-deletes the playlist and its active videos with one
// shared timestamp, so restoring brings back exactly those videos.
func (s *Service) deletePlaylist(w http.ResponseWriter, r *http.Request) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	publicID := r.PathValue("playlistId")
	ctx := r.Context()
	id, err := s.resolvePlaylist(ctx, publicID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if id == nil {
		playlistNotFound(w, publicID)
		return
	}
	found := false
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		at := now()
		tag, err := tx.Exec(ctx,
			`UPDATE playlists SET is_deleted = true, deleted_at = $2, deleted_by = $3 WHERE id = $1 AND NOT is_deleted`, *id, at, adminID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		found = true
		_, err = tx.Exec(ctx,
			`UPDATE videos SET is_deleted = true, deleted_at = $2, deleted_by = $3 WHERE playlist_id = $1 AND NOT is_deleted`, *id, at, adminID)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !found {
		playlistNotFound(w, publicID)
		return
	}
	httpx.NoContent(w)
}

func (s *Service) deletedPlaylists(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT p.id, p.youtube_playlist_id, p.title, p.audience, p.color_from, p.color_to, p.deleted_at,
		        (SELECT COUNT(*) FROM videos v WHERE v.playlist_id = p.id AND NOT v.is_deleted)::int
		 FROM playlists p WHERE p.is_deleted ORDER BY p.deleted_at DESC`)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	type deletedPlaylistDTO struct {
		ID                string     `json:"id"`
		YoutubePlaylistID *string    `json:"youtubePlaylistId"`
		Title             string     `json:"title"`
		Audience          string     `json:"audience"`
		ColorFrom         string     `json:"colorFrom"`
		ColorTo           string     `json:"colorTo"`
		DeletedAt         *time.Time `json:"deletedAt"`
		VideoCount        int        `json:"videoCount"`
	}
	out := []deletedPlaylistDTO{}
	for rows.Next() {
		var d deletedPlaylistDTO
		var id uuid.UUID
		if err := rows.Scan(&id, &d.YoutubePlaylistID, &d.Title, &d.Audience, &d.ColorFrom, &d.ColorTo, &d.DeletedAt, &d.VideoCount); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		d.ID = id.String() // always the database id here, as in .NET
		out = append(out, d)
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) deletedVideos(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT v.youtube_video_id, v.title, v.duration_seconds, v.audience, p.title, p.id, p.youtube_playlist_id,
		        COALESCE(p.is_deleted, false), v.deleted_at
		 FROM videos v LEFT JOIN playlists p ON p.id = v.playlist_id
		 WHERE v.is_deleted ORDER BY v.deleted_at DESC`)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	type deletedVideoDTO struct {
		YoutubeVideoID    string     `json:"youtubeVideoId"`
		Title             string     `json:"title"`
		Duration          string     `json:"duration"`
		Audience          string     `json:"audience"`
		PlaylistTitle     *string    `json:"playlistTitle"`
		PlaylistID        *string    `json:"playlistId"`
		IsPlaylistDeleted bool       `json:"isPlaylistDeleted"`
		DeletedAt         *time.Time `json:"deletedAt"`
	}
	out := []deletedVideoDTO{}
	for rows.Next() {
		var d deletedVideoDTO
		var secs int
		var pid *uuid.UUID
		var pyt *string
		if err := rows.Scan(&d.YoutubeVideoID, &d.Title, &secs, &d.Audience, &d.PlaylistTitle, &pid, &pyt, &d.IsPlaylistDeleted, &d.DeletedAt); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		d.Duration = formatDuration(secs)
		switch {
		case pyt != nil:
			d.PlaylistID = pyt
		case pid != nil:
			s := pid.String()
			d.PlaylistID = &s
		}
		out = append(out, d)
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) restoreVideo(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	ytID := r.PathValue("youtubeVideoId")
	tag, err := s.pool.Exec(r.Context(),
		`UPDATE videos SET is_deleted = false, deleted_at = NULL, deleted_by = NULL
		 WHERE id = (SELECT id FROM videos WHERE youtube_video_id = $1 AND is_deleted LIMIT 1)`, ytID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		videoNotFound(w, ytID)
		return
	}
	httpx.NoContent(w)
}

// restorePlaylist brings back the playlist and the videos deleted with it
// (not ones deleted separately before).
func (s *Service) restorePlaylist(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	publicID := r.PathValue("playlistId")
	ctx := r.Context()
	id, err := s.resolvePlaylist(ctx, publicID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if id == nil {
		playlistNotFound(w, publicID)
		return
	}
	found := false
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var deletedAt *time.Time
		var deletedBy *uuid.UUID
		err := tx.QueryRow(ctx, `SELECT deleted_at, deleted_by FROM playlists WHERE id = $1 AND is_deleted FOR UPDATE`, *id).
			Scan(&deletedAt, &deletedBy)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		found = true
		if _, err := tx.Exec(ctx, `UPDATE playlists SET is_deleted = false, deleted_at = NULL, deleted_by = NULL WHERE id = $1`, *id); err != nil {
			return err
		}
		_, err = tx.Exec(ctx,
			`UPDATE videos SET is_deleted = false, deleted_at = NULL, deleted_by = NULL
			 WHERE playlist_id = $1 AND is_deleted AND deleted_at IS NOT DISTINCT FROM $2 AND deleted_by IS NOT DISTINCT FROM $3`,
			*id, deletedAt, deletedBy)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !found {
		playlistNotFound(w, publicID)
		return
	}
	httpx.NoContent(w)
}

// playlistVideos lists every video of a playlist (deleted ones flagged) — the
// "Silinmiş" tab's expand view; works for active playlists too.
func (s *Service) playlistVideos(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	publicID := r.PathValue("playlistId")
	ctx := r.Context()
	id, err := s.resolvePlaylist(ctx, publicID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if id == nil {
		playlistNotFound(w, publicID)
		return
	}
	rows, err := s.pool.Query(ctx,
		`SELECT youtube_video_id, title, duration_seconds, audience, is_deleted, deleted_at FROM videos
		 WHERE playlist_id = $1 ORDER BY sort_order`, *id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	type statusDTO struct {
		YoutubeVideoID string     `json:"youtubeVideoId"`
		Title          string     `json:"title"`
		Duration       string     `json:"duration"`
		Audience       string     `json:"audience"`
		IsDeleted      bool       `json:"isDeleted"`
		DeletedAt      *time.Time `json:"deletedAt"`
	}
	out := []statusDTO{}
	for rows.Next() {
		var d statusDTO
		var secs int
		if err := rows.Scan(&d.YoutubeVideoID, &d.Title, &secs, &d.Audience, &d.IsDeleted, &d.DeletedAt); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		d.Duration = formatDuration(secs)
		out = append(out, d)
	}
	httpx.JSON(w, http.StatusOK, out)
}

// moveVideo puts a video (active or deleted) in another playlist, or in none.
func (s *Service) moveVideo(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	ytID := r.PathValue("youtubeVideoId")
	var body struct {
		YoutubePlaylistID *string `json:"youtubePlaylistId"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	ctx := r.Context()
	var videoID uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT id FROM videos WHERE youtube_video_id = $1 LIMIT 1`, ytID).Scan(&videoID)
	if errors.Is(err, pgx.ErrNoRows) {
		videoNotFound(w, ytID)
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	var playlistID *uuid.UUID
	if body.YoutubePlaylistID != nil {
		playlistID, err = s.resolvePlaylist(ctx, *body.YoutubePlaylistID)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if playlistID == nil {
			playlistNotFound(w, *body.YoutubePlaylistID)
			return
		}
	}
	if _, err := s.pool.Exec(ctx, `UPDATE videos SET playlist_id = $2 WHERE id = $1`, videoID, playlistID); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}
