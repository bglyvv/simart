package family

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

// The feed and leaderboard span every family on purpose; only acting as a
// child is limited to that child's own family (or, for a child token, to the
// child itself).
//
// Social needs a parent: every endpoint answers 403 parent_required when
// called with the token of a parentless child (a child account whose family
// has no non-deleted parent, i.e. not linked yet), or when acting as a
// parentless child. It is checked on every request from the database, so
// linking or unlinking takes effect at once.

// parentRequiredMsg is the gate's message; the frontend keys on the code.
const parentRequiredMsg = "Sosial bölməyə daxil olmaq üçün valideynini əlavə et."

func writeParentRequired(w http.ResponseWriter) {
	httpx.JSON(w, http.StatusForbidden, map[string]string{"error": parentRequiredMsg, "code": "parent_required"})
}

// socialGate runs first in every social handler. For a child token it reads
// the token's child and refuses it without a parent (404 if the child no
// longer exists); it returns that child. Other tokens pass with nil.
func (s *Service) socialGate(w http.ResponseWriter, r *http.Request) (self *childInfo, ok bool) {
	id, isChild := auth.ChildID(r)
	if !isChild {
		return nil, true
	}
	c, err := s.childByID(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if c == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Child '%s' was not found.", id))
		return nil, false
	}
	if !c.HasParent {
		writeParentRequired(w)
		return nil, false
	}
	return c, true
}

// socialActorID is the child a social request acts as: the caller's own (see
// ownedChildID) and with a parent. self is socialGate's result.
func (s *Service) socialActorID(w http.ResponseWriter, r *http.Request, self *childInfo, id uuid.UUID) (*childInfo, bool) {
	if self != nil { // child token, already checked by the gate
		if id != self.ID {
			httpx.Status(w, http.StatusForbidden)
			return nil, false
		}
		return self, true
	}
	c, ok := s.ownedChildID(w, r, id)
	if !ok {
		return nil, false
	}
	if !c.HasParent {
		writeParentRequired(w)
		return nil, false
	}
	return c, true
}

// socialActor is the gate plus socialActorID for the {childId} path segment.
func (s *Service) socialActor(w http.ResponseWriter, r *http.Request) (*childInfo, bool) {
	self, ok := s.socialGate(w, r)
	if !ok {
		return nil, false
	}
	if self == nil {
		if _, ok := callerOf(r); !ok {
			httpx.Status(w, http.StatusForbidden)
			return nil, false
		}
	}
	id, ok := httpx.PathUUID(w, r, "childId")
	if !ok {
		return nil, false
	}
	return s.socialActorID(w, r, self, id)
}

const maxSocialText = 280

var handleWords = []string{
	"UlduzKəşfiyyatçı", "BalacaAlim", "Kəşfiyyatçı", "TədqiqatçıUlduz", "QəhrəmanBala",
	"ŞənKəşfiyyatçı", "ÇevikTülkü", "ParlaqUlduz", "CəsurPələng", "GöyQartal",
	"KiçikAlim", "UlduzGücü", "BalacaQəhrəman", "Tədqiqatçı", "UlduzDostu",
	"ÇevikDovşan", "CəsurAslan", "ŞənBala", "GöyUlduz", "Kəşfiyyatçı",
}

// socialHandle is a child's stable anonymous handle, identical to the .NET
// SocialHandle.Generate. That one reads Guid.ToByteArray(), whose first three
// groups are little-endian: its bytes[0..2] are this UUID's bytes 3, 2 and 1.
func socialHandle(childID uuid.UUID) string {
	b0, b1, b2 := int(childID[3]), int(childID[2]), int(childID[1])
	return fmt.Sprintf("@%s_%d", handleWords[b0%len(handleWords)], (b1*256+b2)%100)
}

func utf16Len(s string) int { return len(utf16.Encode([]rune(s))) }

type postDTO struct {
	ID             uuid.UUID `json:"id"`
	ChildID        uuid.UUID `json:"childId"`
	Handle         string    `json:"handle"`
	AvatarEmoji    string    `json:"avatarEmoji"`
	Caption        string    `json:"caption"`
	MediaEmoji     *string   `json:"mediaEmoji"`
	CreatedAt      time.Time `json:"createdAt"`
	LikeCount      int       `json:"likeCount"`
	CommentCount   int       `json:"commentCount"`
	LikedByMe      bool      `json:"likedByMe"`
	ApprovalStatus string    `json:"approvalStatus"`
}

type commentDTO struct {
	ID              uuid.UUID  `json:"id"`
	PostID          uuid.UUID  `json:"postId"`
	ChildID         uuid.UUID  `json:"childId"`
	Handle          string     `json:"handle"`
	AvatarEmoji     string     `json:"avatarEmoji"`
	Body            string     `json:"body"`
	ParentCommentID *uuid.UUID `json:"parentCommentId"`
	CreatedAt       time.Time  `json:"createdAt"`
}

type leaderboardEntryDTO struct {
	ChildID     uuid.UUID `json:"childId"`
	Handle      string    `json:"handle"`
	AvatarEmoji string    `json:"avatarEmoji"`
	TotalXP     int       `json:"totalXp"`
}

func (s *Service) postExists(r *http.Request, postID uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(r.Context(),
		`SELECT EXISTS(SELECT 1 FROM social_posts WHERE id = $1 AND NOT is_deleted)`, postID).Scan(&ok)
	return ok, err
}

func postNotFound(w http.ResponseWriter, postID uuid.UUID) {
	httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Post '%s' was not found.", postID))
}

// posts is the shared feed (newest first) as seen by one of the caller's children.
func (s *Service) posts(w http.ResponseWriter, r *http.Request) {
	self, ok := s.socialGate(w, r)
	if !ok {
		return
	}
	childID, ok := queryUUID(w, r, "childId")
	if !ok {
		return
	}
	limit, ok := queryLimit(w, r, 20)
	if !ok {
		return
	}
	c, ok := s.socialActorID(w, r, self, childID)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT p.id, p.child_id, p.handle, p.avatar_emoji, p.caption, p.media_emoji, p.created_at, p.approval_status,
		        (SELECT COUNT(*) FROM post_likes l WHERE l.post_id = p.id)::int,
		        (SELECT COUNT(*) FROM social_comments sc WHERE sc.post_id = p.id AND NOT sc.is_deleted)::int,
		        EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.child_id = $1)
		 FROM social_posts p WHERE NOT p.is_deleted ORDER BY p.created_at DESC LIMIT $2`, c.ID, limit)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []postDTO{}
	for rows.Next() {
		var p postDTO
		if err := rows.Scan(&p.ID, &p.ChildID, &p.Handle, &p.AvatarEmoji, &p.Caption, &p.MediaEmoji, &p.CreatedAt,
			&p.ApprovalStatus, &p.LikeCount, &p.CommentCount, &p.LikedByMe); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		out = append(out, p)
	}
	httpx.JSON(w, http.StatusOK, out)
}

// createPost: new posts wait for a parent's approval. The handle and avatar
// are frozen onto the post so old posts never change byline.
func (s *Service) createPost(w http.ResponseWriter, r *http.Request) {
	c, ok := s.socialActor(w, r)
	if !ok {
		return
	}
	var body struct {
		Caption    string  `json:"caption"`
		MediaEmoji *string `json:"mediaEmoji"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	caption := strings.TrimSpace(body.Caption)
	if n := utf16Len(caption); n == 0 || n > maxSocialText {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Caption must be 1-%d characters.", maxSocialText))
		return
	}
	p := postDTO{ID: uuid.New(), ChildID: c.ID, Handle: socialHandle(c.ID), AvatarEmoji: c.AvatarEmoji, Caption: caption,
		MediaEmoji: body.MediaEmoji, CreatedAt: now(), ApprovalStatus: "pending"}
	if _, err := s.pool.Exec(r.Context(),
		`INSERT INTO social_posts (id, child_id, handle, avatar_emoji, caption, media_emoji, created_at, approval_status, is_deleted)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',false)`,
		p.ID, p.ChildID, p.Handle, p.AvatarEmoji, p.Caption, p.MediaEmoji, p.CreatedAt); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/social/posts/"+p.ID.String(), p)
}

// likePost is idempotent.
func (s *Service) likePost(w http.ResponseWriter, r *http.Request) {
	c, ok := s.socialActor(w, r)
	if !ok {
		return
	}
	postID, ok := httpx.PathUUID(w, r, "postId")
	if !ok {
		return
	}
	exists, err := s.postExists(r, postID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !exists {
		postNotFound(w, postID)
		return
	}
	if _, err := s.pool.Exec(r.Context(),
		`INSERT INTO post_likes (id, child_id, post_id, created_at)
		 SELECT $1, $2, $3, $4 WHERE NOT EXISTS (SELECT 1 FROM post_likes WHERE child_id = $2 AND post_id = $3)`,
		uuid.New(), c.ID, postID, now()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// unlikePost is idempotent (and, as in .NET, doesn't check the post exists).
func (s *Service) unlikePost(w http.ResponseWriter, r *http.Request) {
	c, ok := s.socialActor(w, r)
	if !ok {
		return
	}
	postID, ok := httpx.PathUUID(w, r, "postId")
	if !ok {
		return
	}
	if _, err := s.pool.Exec(r.Context(), `DELETE FROM post_likes WHERE child_id = $1 AND post_id = $2`, c.ID, postID); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// comments: any signed-in caller may read a post's comments, oldest first.
func (s *Service) comments(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.socialGate(w, r); !ok {
		return
	}
	postID, ok := httpx.PathUUID(w, r, "postId")
	if !ok {
		return
	}
	exists, err := s.postExists(r, postID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !exists {
		postNotFound(w, postID)
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT sc.id, sc.post_id, sc.child_id, c.avatar_emoji, sc.body, sc.parent_comment_id, sc.created_at
		 FROM social_comments sc JOIN children c ON c.id = sc.child_id AND NOT c.is_deleted
		 WHERE sc.post_id = $1 AND NOT sc.is_deleted ORDER BY sc.created_at`, postID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []commentDTO{}
	for rows.Next() {
		var cm commentDTO
		if err := rows.Scan(&cm.ID, &cm.PostID, &cm.ChildID, &cm.AvatarEmoji, &cm.Body, &cm.ParentCommentID, &cm.CreatedAt); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		cm.Handle = socialHandle(cm.ChildID)
		out = append(out, cm)
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) createComment(w http.ResponseWriter, r *http.Request) {
	c, ok := s.socialActor(w, r)
	if !ok {
		return
	}
	postID, ok := httpx.PathUUID(w, r, "postId")
	if !ok {
		return
	}
	var body struct {
		Body            string     `json:"body"`
		ParentCommentID *uuid.UUID `json:"parentCommentId"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	text := strings.TrimSpace(body.Body)
	if n := utf16Len(text); n == 0 || n > maxSocialText {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Comment must be 1-%d characters.", maxSocialText))
		return
	}
	exists, err := s.postExists(r, postID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !exists {
		postNotFound(w, postID)
		return
	}
	ctx := r.Context()
	if body.ParentCommentID != nil {
		var parentPost uuid.UUID
		err := s.pool.QueryRow(ctx, `SELECT post_id FROM social_comments WHERE id = $1 AND NOT is_deleted`, *body.ParentCommentID).
			Scan(&parentPost)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && parentPost != postID) {
			httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Comment '%s' does not belong to this post.", *body.ParentCommentID))
			return
		}
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
	}
	cm := commentDTO{ID: uuid.New(), PostID: postID, ChildID: c.ID, Handle: socialHandle(c.ID), AvatarEmoji: c.AvatarEmoji,
		Body: text, ParentCommentID: body.ParentCommentID, CreatedAt: now()}
	if _, err := s.pool.Exec(ctx,
		`INSERT INTO social_comments (id, post_id, child_id, parent_comment_id, body, created_at, is_deleted)
		 VALUES ($1,$2,$3,$4,$5,$6,false)`,
		cm.ID, cm.PostID, cm.ChildID, cm.ParentCommentID, cm.Body, cm.CreatedAt); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, fmt.Sprintf("/api/social/posts/%s/comments/%s", postID, cm.ID), cm)
}

// leaderboard ranks children by real total XP (positive totals only).
func (s *Service) leaderboard(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.socialGate(w, r); !ok {
		return
	}
	limit, ok := queryLimit(w, r, 10)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`WITH top AS (
		   SELECT child_id, SUM(amount)::int AS total FROM xp_transactions
		   GROUP BY child_id HAVING SUM(amount) > 0 ORDER BY total DESC LIMIT $1)
		 SELECT top.child_id, c.avatar_emoji, top.total FROM top
		 JOIN children c ON c.id = top.child_id AND NOT c.is_deleted
		 ORDER BY top.total DESC`, limit)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []leaderboardEntryDTO{}
	for rows.Next() {
		var e leaderboardEntryDTO
		if err := rows.Scan(&e.ChildID, &e.AvatarEmoji, &e.TotalXP); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		e.Handle = socialHandle(e.ChildID)
		out = append(out, e)
	}
	httpx.JSON(w, http.StatusOK, out)
}

// approvePost: a parent approving their own child's post. Idempotent.
// Parent only; a child token gets the gate's answer or an empty 403.
func (s *Service) approvePost(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.socialGate(w, r); !ok {
		return
	}
	if !requireParent(w, r) {
		return
	}
	postID, ok := httpx.PathUUID(w, r, "postId")
	if !ok {
		return
	}
	var childID uuid.UUID
	err := s.pool.QueryRow(r.Context(), `SELECT child_id FROM social_posts WHERE id = $1 AND NOT is_deleted`, postID).Scan(&childID)
	if errors.Is(err, pgx.ErrNoRows) {
		postNotFound(w, postID)
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if _, ok := s.ownedChildID(w, r, childID); !ok {
		return
	}
	if _, err := s.pool.Exec(r.Context(),
		`UPDATE social_posts SET approval_status = 'approved' WHERE id = $1 AND approval_status <> 'approved'`, postID); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}
