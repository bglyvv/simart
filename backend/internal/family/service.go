// Package family is the parental-control dashboard service: everything a
// family does day to day — habits and XP, focus mode and screen time, the
// leagues reward store with parent approval, the wallet, mini-games, the
// social feed, and video watch progress.
//
// Data it owns: habit_categories, habit_tasks, habit_task_assignments,
// habit_task_questions, habit_task_question_options, habit_progress, habit_completions, xp_transactions, focus_sessions, screen_time_entries,
// rewards, reward_redemptions, donation_campaigns, wallet_transactions,
// games, game_results, game_sessions, social_posts, post_likes, social_comments,
// comment_likes, watch_progresses.
//
// Read-only outside its own tables: children (identity's) for ownership
// checks and avatars, parents (identity's: does a child's family have one,
// for the Social gate), videos (content's) to resolve a YouTube id. Writes
// outside: vouchers, issued with a redeem/donate (see economy.go).
package family

import (
	"context"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

// Service holds the dependencies of every handler.
type Service struct {
	pool   *pgxpool.Pool
	tokens *auth.Tokens
	// lookupChild replaces the children read in tests (nil = the database).
	lookupChild func(ctx context.Context, id uuid.UUID) (*childInfo, error)
}

// New builds the service.
func New(pool *pgxpool.Pool, tokens *auth.Tokens) *Service {
	return &Service{pool: pool, tokens: tokens}
}

// Routes registers every endpoint this service owns.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	need, maybe := s.tokens.Require, s.tokens.Optional

	mux.HandleFunc("GET /healthz", httpx.Health)

	// habits & XP
	mux.HandleFunc("GET /api/habits/categories", maybe(s.habitCategories))
	mux.HandleFunc("POST /api/habits/categories", need(s.createHabitCategory))
	mux.HandleFunc("POST /api/habits/categories/{categoryId}/tasks", need(s.addCatalogTask))
	mux.HandleFunc("POST /api/habits/families/{familyId}/tasks", need(s.addFamilyTask))
	mux.HandleFunc("GET /api/habits/families/{familyId}/tasks", need(s.familyTasks))
	mux.HandleFunc("DELETE /api/habits/families/{familyId}/tasks/{taskId}", need(s.deleteFamilyTask))
	mux.HandleFunc("GET /api/habits/tasks/{taskId}", need(s.getCatalogTask))
	mux.HandleFunc("PUT /api/habits/tasks/{taskId}", need(s.updateCatalogTask))
	mux.HandleFunc("POST /api/habits/children/{childId}/completions", need(s.completeHabit))
	mux.HandleFunc("DELETE /api/habits/children/{childId}/completions/{taskId}", need(s.uncompleteHabit))
	mux.HandleFunc("GET /api/habits/children/{childId}/completions", need(s.habitCompletions))
	mux.HandleFunc("POST /api/habits/children/{childId}/progress", need(s.stepHabitProgress))
	mux.HandleFunc("GET /api/habits/children/{childId}/progress", need(s.habitProgress))
	mux.HandleFunc("GET /api/habits/children/{childId}/streak", need(s.habitStreak))
	mux.HandleFunc("GET /api/habits/children/{childId}/xp", need(s.childXP))

	// focus mode & screen time
	mux.HandleFunc("POST /api/focus/children/{childId}/lock", need(s.startLock))
	mux.HandleFunc("GET /api/focus/children/{childId}/lock/active", need(s.activeLockHandler))
	mux.HandleFunc("POST /api/focus/children/{childId}/screen-time", need(s.addScreenTime))
	mux.HandleFunc("GET /api/focus/children/{childId}/screen-time", need(s.screenTime))

	// leagues: reward store + parent approval
	mux.HandleFunc("GET /api/leagues/children/{childId}/rewards", need(s.rewards))
	mux.HandleFunc("POST /api/leagues/children/{childId}/rewards/{rewardId}/redeem", need(s.redeemReward))
	mux.HandleFunc("GET /api/leagues/pending-redemptions", need(s.pendingRedemptions))
	mux.HandleFunc("POST /api/leagues/redemptions/{redemptionId}/approve", need(s.approveRedemption))
	mux.HandleFunc("POST /api/leagues/redemptions/{redemptionId}/reject", need(s.rejectRedemption))

	// wallet
	mux.HandleFunc("GET /api/wallet/donation-campaigns", s.donationCampaigns)
	mux.HandleFunc("GET /api/wallet/children/{childId}/balance", need(s.walletBalance))
	mux.HandleFunc("GET /api/wallet/children/{childId}/transactions", need(s.walletTransactions))
	mux.HandleFunc("POST /api/wallet/children/{childId}/donations", need(s.donate))
	mux.HandleFunc("POST /api/wallet/children/{childId}/allowance", need(s.grantAllowance))

	// mini-games
	mux.HandleFunc("POST /api/games/children/{childId}/plays", need(s.recordGamePlay))
	mux.HandleFunc("GET /api/games/children/{childId}/plays", need(s.gamePlays))
	mux.HandleFunc("GET /api/games/children/{childId}/levels", need(s.gameLevels))
	mux.HandleFunc("POST /api/games/children/{childId}/sessions", need(s.startGameSession))
	mux.HandleFunc("GET /api/games/children/{childId}/sessions", need(s.openGameSessions))

	// social
	mux.HandleFunc("GET /api/social/posts", need(s.posts))
	mux.HandleFunc("POST /api/social/children/{childId}/posts", need(s.createPost))
	mux.HandleFunc("POST /api/social/children/{childId}/posts/{postId}/like", need(s.likePost))
	mux.HandleFunc("DELETE /api/social/children/{childId}/posts/{postId}/like", need(s.unlikePost))
	mux.HandleFunc("GET /api/social/posts/{postId}/comments", need(s.comments))
	mux.HandleFunc("POST /api/social/children/{childId}/posts/{postId}/comments", need(s.createComment))
	mux.HandleFunc("GET /api/social/leaderboard", need(s.leaderboard))
	mux.HandleFunc("POST /api/social/posts/{postId}/approve", need(s.approvePost))

	// video watch progress (the child's own data, so it lives here, not in content)
	mux.HandleFunc("GET /api/content/children/{childId}/watch-progress", need(s.watchProgress))
	mux.HandleFunc("POST /api/content/children/{childId}/watch-progress", need(s.upsertWatchProgress))

	return mux
}
