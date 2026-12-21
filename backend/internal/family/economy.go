package family

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"simart/internal/platform/auth"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// Money is numeric(…, 2) in Postgres. It travels as the exact decimal text
// (json.Number), so "5.00" stays "5.00" — the same JSON the .NET decimal gave.

// ================================================================ vouchers
//
// A redeemed reward or a donation whose catalog row has a partner hands the
// child a QR voucher. The vouchers table belongs to the partners domain (who
// look them up and fulfil them); issuing happens here, in the same
// transaction as the XP spend, so a voucher can never exist without its
// payment or the other way round. When the partners service is built this
// becomes a call to it (or an outbox event) — see README "Service boundaries".

const voucherAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ" // no 0/O/1/I, easy to read aloud

func voucherCode() (string, error) {
	b := make([]byte, 10)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	for i := range b {
		b[i] = voucherAlphabet[int(b[i])%len(voucherAlphabet)]
	}
	return string(b), nil
}

// issueVoucher inserts a pending voucher, retrying on the (very unlikely)
// unique-code collision.
func issueVoucher(ctx context.Context, tx pgx.Tx, childID, partnerID uuid.UUID, sourceType string, sourceID uuid.UUID, title string) (string, error) {
	for attempt := 0; attempt < 5; attempt++ {
		code, err := voucherCode()
		if err != nil {
			return "", err
		}
		// A savepoint keeps the outer transaction usable after a collision.
		_, err = tx.Exec(ctx, `SAVEPOINT voucher`)
		if err != nil {
			return "", err
		}
		_, err = tx.Exec(ctx,
			`INSERT INTO vouchers (id, code, child_id, partner_id, source_type, source_id, title, status, created_at)
			 VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8)`,
			uuid.New(), code, childID, partnerID, sourceType, sourceID, title, now())
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			if _, err := tx.Exec(ctx, `ROLLBACK TO SAVEPOINT voucher`); err != nil {
				return "", err
			}
			continue
		}
		if err != nil {
			return "", err
		}
		return code, nil
	}
	return "", errors.New("could not generate a unique voucher code")
}

// ================================================================ leagues: reward store

type rewardDTO struct {
	ID               uuid.UUID `json:"id"`
	Title            string    `json:"title"`
	Description      *string   `json:"description"`
	CostXP           int       `json:"costXp"`
	Sponsor          *string   `json:"sponsor"`
	Icon             string    `json:"icon"`
	RedemptionStatus *string   `json:"redemptionStatus"`
}

type redemptionDTO struct {
	ID          uuid.UUID `json:"id"`
	ChildID     uuid.UUID `json:"childId"`
	ChildName   string    `json:"childName"`
	RewardID    uuid.UUID `json:"rewardId"`
	RewardTitle string    `json:"rewardTitle"`
	CostXP      int       `json:"costXp"`
	Status      string    `json:"status"`
	RedeemedAt  time.Time `json:"redeemedAt"`
	VoucherCode *string   `json:"voucherCode"`
}

// latestRedemptionStatus maps reward id -> status of the child's most recent
// redemption of it.
func latestRedemptionStatus(ctx context.Context, q querier, childID uuid.UUID) (map[uuid.UUID]string, error) {
	rows, err := q.Query(ctx,
		`SELECT DISTINCT ON (reward_id) reward_id, status FROM reward_redemptions
		 WHERE child_id = $1 ORDER BY reward_id, redeemed_at DESC`, childID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID]string{}
	for rows.Next() {
		var id uuid.UUID
		var status string
		if err := rows.Scan(&id, &status); err != nil {
			return nil, err
		}
		out[id] = status
	}
	return out, rows.Err()
}

func (s *Service) rewards(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	status, err := latestRedemptionStatus(ctx, s.pool, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	rows, err := s.pool.Query(ctx,
		`SELECT id, title, description, cost_xp, sponsor, icon FROM rewards WHERE NOT is_deleted ORDER BY cost_xp`)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []rewardDTO{}
	for rows.Next() {
		var rw rewardDTO
		if err := rows.Scan(&rw.ID, &rw.Title, &rw.Description, &rw.CostXP, &rw.Sponsor, &rw.Icon); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if st, ok := status[rw.ID]; ok {
			rw.RedemptionStatus = &st
		}
		out = append(out, rw)
	}
	httpx.JSON(w, http.StatusOK, out)
}

// redeemReward reserves the XP straight away and waits for a parent: approve
// keeps it spent, reject refunds it. A rejected reward can be tried again.
func (s *Service) redeemReward(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	rewardID, ok := httpx.PathUUID(w, r, "rewardId")
	if !ok {
		return
	}
	ctx := r.Context()
	var title string
	var cost int
	var partnerID *uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT title, cost_xp, partner_id FROM rewards WHERE id = $1 AND NOT is_deleted`, rewardID).
		Scan(&title, &cost, &partnerID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Reward '%s' was not found.", rewardID))
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}

	var result redemptionDTO
	var clientErr *apiError
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockChild(ctx, tx, c.ID); err != nil {
			return err
		}
		status, err := latestRedemptionStatus(ctx, tx, c.ID)
		if err != nil {
			return err
		}
		if st, ok := status[rewardID]; ok && st != "rejected" {
			clientErr = &apiError{http.StatusConflict, fmt.Sprintf("Reward '%s' has already been redeemed or is awaiting approval.", rewardID)}
			return nil
		}
		available, err := totalXP(ctx, tx, c.ID)
		if err != nil {
			return err
		}
		if available < cost {
			clientErr = &apiError{http.StatusBadRequest, insufficientXP(cost, available)}
			return nil
		}
		result = redemptionDTO{ID: uuid.New(), ChildID: c.ID, RewardID: rewardID, RewardTitle: title, CostXP: cost,
			Status: "pending", RedeemedAt: now()}
		if _, err := tx.Exec(ctx,
			`INSERT INTO reward_redemptions (id, child_id, reward_id, status, redeemed_at, approved_by_parent_id)
			 VALUES ($1,$2,$3,'pending',$4,NULL)`, result.ID, c.ID, rewardID, result.RedeemedAt); err != nil {
			return err
		}
		if err := addXP(ctx, tx, c.ID, -cost, "Mükafat: "+title, sourceRedemption, result.ID); err != nil {
			return err
		}
		if partnerID != nil {
			code, err := issueVoucher(ctx, tx, c.ID, *partnerID, sourceRedemption, result.ID, title)
			if err != nil {
				return err
			}
			result.VoucherCode = &code
		}
		return nil
	})
	switch {
	case err != nil:
		httpx.Internal(w, r, err)
	case clientErr != nil:
		httpx.Error(w, clientErr.status, clientErr.msg)
	default:
		httpx.JSON(w, http.StatusOK, result)
	}
}

type apiError struct {
	status int
	msg    string
}

const redemptionSelect = `SELECT rr.id, rr.child_id, c.name, rr.reward_id, rw.title, rw.cost_xp, rr.status, rr.redeemed_at
	FROM reward_redemptions rr
	JOIN rewards rw ON rw.id = rr.reward_id AND NOT rw.is_deleted
	JOIN children c ON c.id = rr.child_id AND NOT c.is_deleted`

func scanRedemption(row pgx.Row) (*redemptionDTO, error) {
	var d redemptionDTO
	err := row.Scan(&d.ID, &d.ChildID, &d.ChildName, &d.RewardID, &d.RewardTitle, &d.CostXP, &d.Status, &d.RedeemedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &d, err
}

func (s *Service) pendingRedemptions(w http.ResponseWriter, r *http.Request) {
	familyID, ok := queryUUID(w, r, "familyId")
	if !ok {
		return
	}
	if caller, ok := auth.FamilyID(r); !ok || caller != familyID {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	rows, err := s.pool.Query(r.Context(),
		redemptionSelect+` WHERE c.family_id = $1 AND rr.status = 'pending' ORDER BY rr.redeemed_at`, familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []redemptionDTO{}
	for rows.Next() {
		d, err := scanRedemption(rows)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		out = append(out, *d)
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) approveRedemption(w http.ResponseWriter, r *http.Request) {
	s.resolveRedemption(w, r, true)
}
func (s *Service) rejectRedemption(w http.ResponseWriter, r *http.Request) {
	s.resolveRedemption(w, r, false)
}

// resolveRedemption: approve keeps the XP spent; reject refunds it.
func (s *Service) resolveRedemption(w http.ResponseWriter, r *http.Request, approve bool) {
	if !requireParent(w, r) { // never a child token
		return
	}
	parentID, ok := auth.Subject(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	redemptionID, ok := httpx.PathUUID(w, r, "redemptionId")
	if !ok {
		return
	}
	ctx := r.Context()
	d, err := scanRedemption(s.pool.QueryRow(ctx, redemptionSelect+` WHERE rr.id = $1`, redemptionID))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if d == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Redemption '%s' was not found.", redemptionID))
		return
	}
	if _, ok := s.ownedChildID(w, r, d.ChildID); !ok {
		return
	}
	status := "approved"
	if !approve {
		status = "rejected"
	}
	resolved := false
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx,
			`UPDATE reward_redemptions SET status = $2, approved_by_parent_id = $3 WHERE id = $1 AND status = 'pending'`,
			redemptionID, status, parentID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		resolved = true
		if !approve {
			return addXP(ctx, tx, d.ChildID, d.CostXP, "Mükafat ləğv edildi: "+d.RewardTitle, sourceRedemption, redemptionID)
		}
		return nil
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !resolved {
		httpx.Error(w, http.StatusConflict, fmt.Sprintf("Redemption '%s' has already been resolved.", redemptionID))
		return
	}
	d.Status = status
	httpx.JSON(w, http.StatusOK, d)
}

// ================================================================ wallet

type campaignDTO struct {
	ID        uuid.UUID   `json:"id"`
	Title     string      `json:"title"`
	Sponsor   *string     `json:"sponsor"`
	XPCost    int         `json:"xpCost"`
	AznAmount json.Number `json:"aznAmount"`
	Icon      string      `json:"icon"`
}

type walletTxDTO struct {
	ID         uuid.UUID   `json:"id"`
	Title      string      `json:"title"`
	Direction  string      `json:"direction"`
	AmountAzn  json.Number `json:"amountAzn"`
	OccurredAt time.Time   `json:"occurredAt"`
}

type donationResultDTO struct {
	TransactionID uuid.UUID   `json:"transactionId"`
	CampaignTitle string      `json:"campaignTitle"`
	XPCost        int         `json:"xpCost"`
	AznAmount     json.Number `json:"aznAmount"`
	NewBalanceAzn json.Number `json:"newBalanceAzn"`
	VoucherCode   *string     `json:"voucherCode"`
}

// balance is sum(in) - sum(out) of the child's wallet transactions.
func balance(ctx context.Context, q querier, childID uuid.UUID) (json.Number, error) {
	var s string
	err := q.QueryRow(ctx,
		`SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount_azn ELSE -amount_azn END), 0)::text
		 FROM wallet_transactions WHERE child_id = $1`, childID).Scan(&s)
	return json.Number(s), err
}

// donationCampaigns is open: a campaign has no per-child state.
func (s *Service) donationCampaigns(w http.ResponseWriter, r *http.Request) {
	rows, err := s.pool.Query(r.Context(),
		`SELECT id, title, sponsor, xp_cost, azn_amount::text, icon FROM donation_campaigns WHERE NOT is_deleted ORDER BY xp_cost`)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []campaignDTO{}
	for rows.Next() {
		var c campaignDTO
		var amount string
		if err := rows.Scan(&c.ID, &c.Title, &c.Sponsor, &c.XPCost, &amount, &c.Icon); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		c.AznAmount = json.Number(amount)
		out = append(out, c)
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) walletBalance(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	b, err := balance(r.Context(), s.pool, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]json.Number{"balanceAzn": b})
}

func (s *Service) walletTransactions(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	limit, ok := queryLimit(w, r, 30)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT id, title, direction, amount_azn::text, occurred_at FROM wallet_transactions
		 WHERE child_id = $1 ORDER BY occurred_at DESC LIMIT $2`, c.ID, limit)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []walletTxDTO{}
	for rows.Next() {
		var t walletTxDTO
		var amount string
		if err := rows.Scan(&t.ID, &t.Title, &t.Direction, &amount, &t.OccurredAt); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		t.AmountAzn = json.Number(amount)
		out = append(out, t)
	}
	httpx.JSON(w, http.StatusOK, out)
}

// donate spends the campaign's XP and logs the sponsor-matched AZN as an "out"
// wallet entry (the AZN comes from the sponsor; only XP is needed).
func (s *Service) donate(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	var body struct {
		CampaignID uuid.UUID `json:"campaignId"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	ctx := r.Context()
	var title, amount string
	var cost int
	var partnerID *uuid.UUID
	err := s.pool.QueryRow(ctx,
		`SELECT title, xp_cost, azn_amount::text, partner_id FROM donation_campaigns WHERE id = $1 AND NOT is_deleted`, body.CampaignID).
		Scan(&title, &cost, &amount, &partnerID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Donation campaign '%s' was not found.", body.CampaignID))
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	var result donationResultDTO
	var clientErr *apiError
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockChild(ctx, tx, c.ID); err != nil {
			return err
		}
		available, err := totalXP(ctx, tx, c.ID)
		if err != nil {
			return err
		}
		if available < cost {
			clientErr = &apiError{http.StatusBadRequest, insufficientXP(cost, available)}
			return nil
		}
		txID := uuid.New()
		if _, err := tx.Exec(ctx,
			`INSERT INTO wallet_transactions (id, child_id, title, direction, amount_azn, source_type, source_id, occurred_at)
			 VALUES ($1,$2,$3,'out',$4::numeric,$5,$6,$7)`,
			txID, c.ID, title, amount, sourceDonation, body.CampaignID, now()); err != nil {
			return err
		}
		if err := addXP(ctx, tx, c.ID, -cost, "İanə: "+title, sourceDonation, txID); err != nil {
			return err
		}
		result = donationResultDTO{TransactionID: txID, CampaignTitle: title, XPCost: cost, AznAmount: json.Number(amount)}
		if partnerID != nil {
			code, err := issueVoucher(ctx, tx, c.ID, *partnerID, sourceDonation, txID, title)
			if err != nil {
				return err
			}
			result.VoucherCode = &code
		}
		result.NewBalanceAzn, err = balance(ctx, tx, c.ID)
		return err
	})
	switch {
	case err != nil:
		httpx.Internal(w, r, err)
	case clientErr != nil:
		httpx.Error(w, clientErr.status, clientErr.msg)
	default:
		httpx.JSON(w, http.StatusOK, result)
	}
}

// grantAllowance: a parent crediting their own child's pocket money (0.01–500 AZN).
// Parent only: a child token gets 403.
func (s *Service) grantAllowance(w http.ResponseWriter, r *http.Request) {
	if !requireParent(w, r) {
		return
	}
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	var body struct {
		AmountAzn json.Number `json:"amountAzn"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	raw := strings.TrimSpace(string(body.AmountAzn))
	if raw == "" {
		raw = "0"
	}
	amount, ok := new(big.Rat).SetString(raw)
	if !ok || amount.Cmp(big.NewRat(1, 100)) < 0 || amount.Cmp(big.NewRat(500, 1)) > 0 {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("Amount %s AZN is outside the allowed range (0.01-500).", raw))
		return
	}
	t := walletTxDTO{ID: uuid.New(), Title: "Valideyn Cib Pulu", Direction: "in", AmountAzn: json.Number(raw), OccurredAt: now()}
	if _, err := s.pool.Exec(r.Context(),
		`INSERT INTO wallet_transactions (id, child_id, title, direction, amount_azn, source_type, source_id, occurred_at)
		 VALUES ($1,$2,$3,'in',$4::numeric,$5,$1,$6)`,
		t.ID, c.ID, t.Title, raw, sourceAllowance, t.OccurredAt); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, t)
}
