package family

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"simart/internal/platform/auth"
	"simart/internal/platform/dates"
	"simart/internal/platform/httpx"
)

func now() time.Time { return time.Now().UTC() }

// querier is a pool or a transaction.
type querier interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// ---------------------------------------------------------------- child ownership

// childInfo is the slice of a child (identity's table, read-only here) this
// service needs: whose child it is, and how it appears on the social feed.
type childInfo struct {
	ID          uuid.UUID
	FamilyID    uuid.UUID
	Name        string
	AvatarEmoji string
}

func (s *Service) childByID(ctx context.Context, id uuid.UUID) (*childInfo, error) {
	var c childInfo
	err := s.pool.QueryRow(ctx,
		`SELECT id, family_id, name, avatar_emoji FROM children WHERE id = $1 AND NOT is_deleted`, id).
		Scan(&c.ID, &c.FamilyID, &c.Name, &c.AvatarEmoji)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &c, err
}

// ownedChildID checks that child id (an active child) belongs to the caller's
// family: 404 {"error": "Child '…' was not found."} or an empty 403 otherwise,
// exactly like the .NET *ChildOwnership helpers.
func (s *Service) ownedChildID(w http.ResponseWriter, r *http.Request, id uuid.UUID) (*childInfo, bool) {
	familyID, ok := auth.FamilyID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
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
	if c.FamilyID != familyID {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	return c, true
}

// ownedChild is ownedChildID for the {childId} path segment.
func (s *Service) ownedChild(w http.ResponseWriter, r *http.Request) (*childInfo, bool) {
	if _, ok := auth.FamilyID(r); !ok {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	id, ok := httpx.PathUUID(w, r, "childId")
	if !ok {
		return nil, false
	}
	return s.ownedChildID(w, r, id)
}

// ---------------------------------------------------------------- query parameters

// queryDate reads a required date query parameter (ASP.NET answered a missing
// or malformed required parameter with 400 too).
func queryDate(w http.ResponseWriter, r *http.Request, name string) (dates.Date, bool) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Required parameter \"%s\" was not provided.", name))
		return dates.Date{}, false
	}
	d, err := dates.Parse(raw)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Failed to bind parameter \"%s\" from \"%s\".", name, raw))
		return dates.Date{}, false
	}
	return d, true
}

// queryUUID reads a required GUID query parameter.
func queryUUID(w http.ResponseWriter, r *http.Request, name string) (uuid.UUID, bool) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Required parameter \"%s\" was not provided.", name))
		return uuid.Nil, false
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Failed to bind parameter \"%s\" from \"%s\".", name, raw))
		return uuid.Nil, false
	}
	return id, true
}

// optionalUUID reads an optional GUID query parameter; a malformed one is 400.
func optionalUUID(w http.ResponseWriter, r *http.Request, name string) (*uuid.UUID, bool) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return nil, true
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Failed to bind parameter \"%s\" from \"%s\".", name, raw))
		return nil, false
	}
	return &id, true
}

// queryLimit reads an optional "limit" with a default; never negative.
func queryLimit(w http.ResponseWriter, r *http.Request, def int) (int, bool) {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return def, true
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Failed to bind parameter \"limit\" from \"%s\".", raw))
		return 0, false
	}
	return max(n, 0), true
}

// ---------------------------------------------------------------- XP ledger
//
// xp_transactions is the single source of truth for a child's XP: habits and
// games add to it, rewards and donations spend from it, a rejected reward
// refunds. A child's XP is SUM(amount).

const (
	sourceHabit      = "habit_completion"
	sourceGame       = "game_play"
	sourceRedemption = "reward_redemption"
	sourceDonation   = "donation"
	sourceAllowance  = "parent_allowance"
)

func totalXP(ctx context.Context, q querier, childID uuid.UUID) (int, error) {
	var total int
	err := q.QueryRow(ctx, `SELECT COALESCE(SUM(amount), 0)::int FROM xp_transactions WHERE child_id = $1`, childID).Scan(&total)
	return total, err
}

func addXP(ctx context.Context, q querier, childID uuid.UUID, amount int, reason, sourceType string, sourceID uuid.UUID) error {
	_, err := q.Exec(ctx,
		`INSERT INTO xp_transactions (id, child_id, amount, reason, source_type, source_id, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		uuid.New(), childID, amount, reason, sourceType, sourceID, now())
	return err
}

// xpBySource maps source ids to their XP amount for one source type.
func xpBySource(ctx context.Context, q querier, sourceType string, ids []uuid.UUID) (map[uuid.UUID]int, error) {
	out := map[uuid.UUID]int{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := q.Query(ctx,
		`SELECT source_id, amount FROM xp_transactions WHERE source_type = $1 AND source_id = ANY($2)`, sourceType, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var amount int
		if err := rows.Scan(&id, &amount); err != nil {
			return nil, err
		}
		out[id] = amount
	}
	return out, rows.Err()
}

// lockChild serialises XP spending for one child for the rest of the
// transaction, so two simultaneous redeems can't both pass the balance check.
// (The .NET backend had no such guard.)
func lockChild(ctx context.Context, tx pgx.Tx, childID uuid.UUID) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`, childID.String())
	return err
}

// insufficientXP is the .NET InsufficientXpException message, used for both
// rewards and donations.
func insufficientXP(cost, available int) string {
	return fmt.Sprintf("This reward costs %d XP; only %d is available.", cost, available)
}
