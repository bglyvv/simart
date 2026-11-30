// Package partners is the service for the businesses and sponsors behind the
// rewards: they look up and fulfil the QR vouchers children receive, and
// propose new XP rewards that an admin accepts, edits or declines (an admin
// edit goes back to the partner to approve or reject). Partner login itself
// lives in identity with the other account types.
//
// Owns: vouchers (issued by family with a redemption/donation — see the
// README "Service boundaries"), reward_proposals, reward_proposal_events.
// Outside its tables: reads children (name on a voucher), partners (name on a
// proposal) and reward_redemptions (whether a reward voucher may be
// fulfilled); writes rewards when a proposal is published.
package partners

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// Proposal statuses and event types (stored as text).
const (
	statusPendingAdmin      = "pending_admin_review"
	statusEditedPending     = "admin_edited_pending_partner"
	statusRejectedByPartner = "rejected_by_partner"
	statusApproved          = "approved"
	statusDeclined          = "declined_by_admin"

	eventSubmitted         = "submitted"
	eventEditedByAdmin     = "edited_by_admin"
	eventAcceptedByAdmin   = "accepted_by_admin"
	eventDeclinedByAdmin   = "declined_by_admin"
	eventApprovedByPartner = "approved_by_partner"
	eventRejectedByPartner = "rejected_by_partner"
	eventPublished         = "published"

	actorPartner = "partner"
	actorAdmin   = "admin"

	minCostXP = 1
	maxCostXP = 5000

	sourceRedemption = "reward_redemption"
)

// Service holds the dependencies of every handler.
type Service struct {
	pool   *pgxpool.Pool
	tokens *auth.Tokens
}

// New builds the service.
func New(pool *pgxpool.Pool, tokens *auth.Tokens) *Service {
	return &Service{pool: pool, tokens: tokens}
}

// Routes registers every endpoint this service owns.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	need := s.tokens.Require
	mux.HandleFunc("GET /healthz", httpx.Health)

	mux.HandleFunc("GET /api/partners/vouchers/{code}", need(s.voucher))
	mux.HandleFunc("POST /api/partners/vouchers/{code}/fulfill", need(s.fulfillVoucher))

	mux.HandleFunc("POST /api/partners/reward-proposals", need(s.submitProposal))
	mux.HandleFunc("GET /api/partners/reward-proposals", need(s.partnerProposals))
	mux.HandleFunc("POST /api/partners/reward-proposals/{proposalId}/approve", need(s.partnerApprove))
	mux.HandleFunc("POST /api/partners/reward-proposals/{proposalId}/reject", need(s.partnerReject))

	mux.HandleFunc("GET /api/admin/reward-proposals", need(s.adminProposals))
	mux.HandleFunc("POST /api/admin/reward-proposals/{proposalId}/accept", need(s.adminAccept))
	mux.HandleFunc("POST /api/admin/reward-proposals/{proposalId}/edit", need(s.adminEdit))
	mux.HandleFunc("POST /api/admin/reward-proposals/{proposalId}/decline", need(s.adminDecline))
	return mux
}

func now() time.Time { return time.Now().UTC() }

// ================================================================ vouchers

type voucherDTO struct {
	ID          uuid.UUID  `json:"id"`
	Code        string     `json:"code"`
	ChildName   string     `json:"childName"`
	Title       string     `json:"title"`
	SourceType  string     `json:"sourceType"`
	Status      string     `json:"status"`
	CreatedAt   time.Time  `json:"createdAt"`
	FulfilledAt *time.Time `json:"fulfilledAt"`
	partnerID   uuid.UUID
	sourceID    uuid.UUID
}

func (s *Service) voucherByCode(ctx context.Context, code string) (*voucherDTO, error) {
	var v voucherDTO
	err := s.pool.QueryRow(ctx,
		`SELECT v.id, v.code, c.name, v.title, v.source_type, v.status, v.created_at, v.fulfilled_at, v.partner_id, v.source_id
		 FROM vouchers v JOIN children c ON c.id = v.child_id AND NOT c.is_deleted WHERE v.code = $1`, code).
		Scan(&v.ID, &v.Code, &v.ChildName, &v.Title, &v.SourceType, &v.Status, &v.CreatedAt, &v.FulfilledAt, &v.partnerID, &v.sourceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &v, err
}

// ownVoucher loads a voucher by code and checks it is one of the caller's:
// a partner never sees another partner's voucher, even with a guessed code.
func (s *Service) ownVoucher(w http.ResponseWriter, r *http.Request) (*voucherDTO, bool) {
	partnerID, ok := auth.PartnerID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	code := r.PathValue("code")
	v, err := s.voucherByCode(r.Context(), code)
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if v == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Voucher '%s' was not found.", code))
		return nil, false
	}
	if v.partnerID != partnerID {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	return v, true
}

func (s *Service) voucher(w http.ResponseWriter, r *http.Request) {
	if v, ok := s.ownVoucher(w, r); ok {
		httpx.JSON(w, http.StatusOK, v)
	}
}

// fulfillVoucher marks a voucher collected. A reward voucher additionally
// needs its redemption approved by a parent; a donation voucher doesn't.
func (s *Service) fulfillVoucher(w http.ResponseWriter, r *http.Request) {
	v, ok := s.ownVoucher(w, r)
	if !ok {
		return
	}
	if v.Status == "fulfilled" {
		httpx.Error(w, http.StatusConflict, fmt.Sprintf("Voucher '%s' has already been fulfilled.", v.Code))
		return
	}
	ctx := r.Context()
	if v.SourceType == sourceRedemption {
		var status string
		err := s.pool.QueryRow(ctx,
			`SELECT rr.status FROM reward_redemptions rr
			 JOIN rewards rw ON rw.id = rr.reward_id AND NOT rw.is_deleted
			 JOIN children c ON c.id = rr.child_id AND NOT c.is_deleted
			 WHERE rr.id = $1`, v.sourceID).Scan(&status)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			httpx.Internal(w, r, err)
			return
		}
		if status != "approved" {
			httpx.Error(w, http.StatusConflict,
				fmt.Sprintf("Voucher '%s' is for a redemption that hasn't been approved by a parent yet.", v.Code))
			return
		}
	}
	at := now()
	tag, err := s.pool.Exec(ctx,
		`UPDATE vouchers SET status = 'fulfilled', fulfilled_at = $2 WHERE id = $1 AND status <> 'fulfilled'`, v.ID, at)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 { // fulfilled by someone else in the meantime
		httpx.Error(w, http.StatusConflict, fmt.Sprintf("Voucher '%s' has already been fulfilled.", v.Code))
		return
	}
	v.Status, v.FulfilledAt = "fulfilled", &at
	httpx.JSON(w, http.StatusOK, v)
}

// ================================================================ reward proposals

type proposalEventDTO struct {
	EventType  string    `json:"eventType"`
	ActorType  string    `json:"actorType"`
	Note       *string   `json:"note"`
	OccurredAt time.Time `json:"occurredAt"`
}

type proposalDTO struct {
	ID                uuid.UUID          `json:"id"`
	PartnerID         uuid.UUID          `json:"partnerId"`
	PartnerName       string             `json:"partnerName"`
	Title             string             `json:"title"`
	Description       *string            `json:"description"`
	CostXP            int                `json:"costXp"`
	Icon              string             `json:"icon"`
	Status            string             `json:"status"`
	PublishedRewardID *uuid.UUID         `json:"publishedRewardId"`
	CreatedAt         time.Time          `json:"createdAt"`
	UpdatedAt         time.Time          `json:"updatedAt"`
	Events            []proposalEventDTO `json:"events"`
}

type proposalInput struct {
	Title       string  `json:"title"`
	Description *string `json:"description"`
	CostXP      int     `json:"costXp"`
	Icon        string  `json:"icon"`
	Note        *string `json:"note"`
}

func (in proposalInput) validate() string {
	if strings.TrimSpace(in.Title) == "" {
		return "Title is required."
	}
	if in.CostXP < minCostXP || in.CostXP > maxCostXP {
		return fmt.Sprintf("CostXp must be between %d and %d.", minCostXP, maxCostXP)
	}
	return ""
}

func (in proposalInput) description() *string {
	if in.Description == nil || strings.TrimSpace(*in.Description) == "" {
		return nil
	}
	d := strings.TrimSpace(*in.Description)
	return &d
}

const proposalSelect = `SELECT p.id, p.partner_id, pa.name, p.title, p.description, p.cost_xp, p.icon, p.status,
	p.published_reward_id, p.created_at, p.updated_at
	FROM reward_proposals p JOIN partners pa ON pa.id = p.partner_id`

// proposals loads proposals (newest first) with their full history.
func (s *Service) proposals(ctx context.Context, where string, args ...any) ([]proposalDTO, error) {
	rows, err := s.pool.Query(ctx, proposalSelect+" "+where+" ORDER BY p.created_at DESC", args...)
	if err != nil {
		return nil, err
	}
	out := []proposalDTO{}
	index := map[uuid.UUID]int{}
	var ids []uuid.UUID
	for rows.Next() {
		p := proposalDTO{Events: []proposalEventDTO{}}
		if err := rows.Scan(&p.ID, &p.PartnerID, &p.PartnerName, &p.Title, &p.Description, &p.CostXP, &p.Icon, &p.Status,
			&p.PublishedRewardID, &p.CreatedAt, &p.UpdatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		index[p.ID] = len(out)
		ids = append(ids, p.ID)
		out = append(out, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(out) == 0 {
		return out, err
	}
	rows, err = s.pool.Query(ctx,
		`SELECT proposal_id, event_type, actor_type, note, occurred_at FROM reward_proposal_events
		 WHERE proposal_id = ANY($1) ORDER BY occurred_at`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var e proposalEventDTO
		if err := rows.Scan(&id, &e.EventType, &e.ActorType, &e.Note, &e.OccurredAt); err != nil {
			return nil, err
		}
		out[index[id]].Events = append(out[index[id]].Events, e)
	}
	return out, rows.Err()
}

func (s *Service) proposalByID(ctx context.Context, id uuid.UUID) (*proposalDTO, error) {
	list, err := s.proposals(ctx, "WHERE p.id = $1", id)
	if err != nil || len(list) == 0 {
		return nil, err
	}
	return &list[0], nil
}

// event appends to a proposal's history. at lets two events written in the
// same step keep their order.
func event(ctx context.Context, tx pgx.Tx, proposalID uuid.UUID, eventType, actorType string, actorID uuid.UUID, note *string, at time.Time) error {
	_, err := tx.Exec(ctx,
		`INSERT INTO reward_proposal_events (id, proposal_id, event_type, actor_type, actor_id, note, occurred_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7)`, uuid.New(), proposalID, eventType, actorType, actorID, note, at)
	return err
}

func statusError(w http.ResponseWriter, actual, expected string) {
	httpx.Error(w, http.StatusConflict,
		fmt.Sprintf("This action requires status '%s', but the proposal is '%s'.", expected, actual))
}

// loadProposal reads {proposalId}: 404 when missing.
func (s *Service) loadProposal(w http.ResponseWriter, r *http.Request) (*proposalDTO, bool) {
	id, ok := httpx.PathUUID(w, r, "proposalId")
	if !ok {
		return nil, false
	}
	p, err := s.proposalByID(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if p == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Reward proposal '%s' was not found.", id))
		return nil, false
	}
	return p, true
}

func (s *Service) respondProposal(w http.ResponseWriter, r *http.Request, id uuid.UUID) {
	p, err := s.proposalByID(r.Context(), id)
	if err != nil || p == nil {
		httpx.Internal(w, r, fmt.Errorf("reload proposal: %v", err))
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

// publish creates the public reward from the proposal (the reward catalog's
// only write path besides its seed) and marks the proposal approved.
func publish(ctx context.Context, tx pgx.Tx, p *proposalDTO) error {
	rewardID := uuid.New()
	if _, err := tx.Exec(ctx,
		`INSERT INTO rewards (id, title, description, cost_xp, icon, sponsor, partner_id, is_deleted)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,false)`,
		rewardID, p.Title, p.Description, p.CostXP, p.Icon, p.PartnerName, p.PartnerID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx,
		`UPDATE reward_proposals SET published_reward_id = $2, status = $3, updated_at = $4 WHERE id = $1`,
		p.ID, rewardID, statusApproved, now())
	return err
}

// ---------------------------------------------------------------- partner side

func (s *Service) submitProposal(w http.ResponseWriter, r *http.Request) {
	partnerID, ok := auth.PartnerID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	var in proposalInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	if msg := in.validate(); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	id, at := uuid.New(), now()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO reward_proposals (id, partner_id, title, description, cost_xp, icon, status, created_at, updated_at)
			 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
			id, partnerID, strings.TrimSpace(in.Title), in.description(), in.CostXP, in.Icon, statusPendingAdmin, at); err != nil {
			return err
		}
		return event(ctx, tx, id, eventSubmitted, actorPartner, partnerID, nil, at)
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.respondProposal(w, r, id)
}

func (s *Service) partnerProposals(w http.ResponseWriter, r *http.Request) {
	partnerID, ok := auth.PartnerID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	list, err := s.proposals(r.Context(), "WHERE p.partner_id = $1", partnerID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

// partnerOwned loads the proposal and checks it is the caller's own.
func (s *Service) partnerOwned(w http.ResponseWriter, r *http.Request) (*proposalDTO, uuid.UUID, bool) {
	partnerID, ok := auth.PartnerID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return nil, uuid.Nil, false
	}
	p, ok := s.loadProposal(w, r)
	if !ok {
		return nil, uuid.Nil, false
	}
	if p.PartnerID != partnerID {
		httpx.Status(w, http.StatusForbidden)
		return nil, uuid.Nil, false
	}
	return p, partnerID, true
}

// partnerApprove accepts the admin's edit and publishes the reward.
func (s *Service) partnerApprove(w http.ResponseWriter, r *http.Request) {
	p, partnerID, ok := s.partnerOwned(w, r)
	if !ok {
		return
	}
	if p.Status != statusEditedPending {
		statusError(w, p.Status, statusEditedPending)
		return
	}
	ctx := r.Context()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := publish(ctx, tx, p); err != nil {
			return err
		}
		at := now()
		if err := event(ctx, tx, p.ID, eventApprovedByPartner, actorPartner, partnerID, nil, at); err != nil {
			return err
		}
		return event(ctx, tx, p.ID, eventPublished, actorPartner, partnerID, nil, at.Add(time.Microsecond))
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.respondProposal(w, r, p.ID)
}

// partnerReject sends the admin's edit back to the admin (not final).
func (s *Service) partnerReject(w http.ResponseWriter, r *http.Request) {
	p, partnerID, ok := s.partnerOwned(w, r)
	if !ok {
		return
	}
	var in proposalInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	if p.Status != statusEditedPending {
		statusError(w, p.Status, statusEditedPending)
		return
	}
	ctx := r.Context()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE reward_proposals SET status = $2, updated_at = $3 WHERE id = $1`,
			p.ID, statusRejectedByPartner, now()); err != nil {
			return err
		}
		return event(ctx, tx, p.ID, eventRejectedByPartner, actorPartner, partnerID, in.Note, now())
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.respondProposal(w, r, p.ID)
}

// ---------------------------------------------------------------- admin side

func (s *Service) adminProposals(w http.ResponseWriter, r *http.Request) {
	if !auth.IsAdmin(r) {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	var list []proposalDTO
	var err error
	if r.URL.Query().Has("status") {
		list, err = s.proposals(r.Context(), "WHERE p.status = $1", r.URL.Query().Get("status"))
	} else {
		list, err = s.proposals(r.Context(), "")
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

// adminAccept publishes the proposal as it is (no partner reconfirmation).
func (s *Service) adminAccept(w http.ResponseWriter, r *http.Request) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	p, ok := s.loadProposal(w, r)
	if !ok {
		return
	}
	if p.Status != statusPendingAdmin && p.Status != statusRejectedByPartner {
		statusError(w, p.Status, "pending_admin_review or rejected_by_partner")
		return
	}
	ctx := r.Context()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := publish(ctx, tx, p); err != nil {
			return err
		}
		at := now()
		if err := event(ctx, tx, p.ID, eventAcceptedByAdmin, actorAdmin, adminID, nil, at); err != nil {
			return err
		}
		return event(ctx, tx, p.ID, eventPublished, actorAdmin, adminID, nil, at.Add(time.Microsecond))
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.respondProposal(w, r, p.ID)
}

// adminEdit changes the terms and hands the proposal to the partner to approve.
func (s *Service) adminEdit(w http.ResponseWriter, r *http.Request) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	id, ok := httpx.PathUUID(w, r, "proposalId")
	if !ok {
		return
	}
	var in proposalInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	if msg := in.validate(); msg != "" { // validated before the lookup, as in .NET
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	p, err := s.proposalByID(ctx, id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if p == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Reward proposal '%s' was not found.", id))
		return
	}
	if p.Status == statusApproved || p.Status == statusDeclined {
		statusError(w, p.Status, "a non-final status")
		return
	}
	note := changeNote(p, in)
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`UPDATE reward_proposals SET title = $2, description = $3, cost_xp = $4, icon = $5, status = $6, updated_at = $7
			 WHERE id = $1`, id, strings.TrimSpace(in.Title), in.description(), in.CostXP, in.Icon, statusEditedPending, now()); err != nil {
			return err
		}
		return event(ctx, tx, id, eventEditedByAdmin, actorAdmin, adminID, &note, now())
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.respondProposal(w, r, id)
}

// changeNote describes what an admin edit changed, compared against the raw
// input exactly as .NET did.
func changeNote(p *proposalDTO, in proposalInput) string {
	var changes []string
	if p.Title != in.Title {
		changes = append(changes, fmt.Sprintf("Title: '%s' → '%s'", p.Title, in.Title))
	}
	if !samePtr(p.Description, in.Description) {
		changes = append(changes, "Description changed")
	}
	if p.CostXP != in.CostXP {
		changes = append(changes, fmt.Sprintf("CostXp: %d → %d", p.CostXP, in.CostXP))
	}
	if p.Icon != in.Icon {
		changes = append(changes, fmt.Sprintf("Icon: '%s' → '%s'", p.Icon, in.Icon))
	}
	if len(changes) == 0 {
		return "No fields actually changed"
	}
	return strings.Join(changes, "; ")
}

func samePtr(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// adminDecline closes the proposal for good.
func (s *Service) adminDecline(w http.ResponseWriter, r *http.Request) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	p, ok := s.loadProposal(w, r)
	if !ok {
		return
	}
	var in proposalInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	if p.Status == statusApproved || p.Status == statusDeclined {
		statusError(w, p.Status, "a non-final status")
		return
	}
	ctx := r.Context()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE reward_proposals SET status = $2, updated_at = $3 WHERE id = $1`,
			p.ID, statusDeclined, now()); err != nil {
			return err
		}
		return event(ctx, tx, p.ID, eventDeclinedByAdmin, actorAdmin, adminID, in.Note, now())
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.respondProposal(w, r, p.ID)
}
