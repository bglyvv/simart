package family

import (
	"context"
	"embed"
	"math"
	"net/http"

	"github.com/google/uuid"

	"simart/internal/platform/httpx"
)

// Migrations holds the family service's SQL migrations (applied at startup).
// The family tables themselves are the .NET era's; migrations only add to them.
//
//go:embed migrations/*.sql
var Migrations embed.FS

// Adaptive difficulty for the mini-games. Every game has three levels; a
// child's level in a game follows their recent results there:
//   - two results in a row at the current level scoring >= levelUpScore move
//     the child up one level;
//   - two in a row scoring < levelDownScore move them down one level.
//
// A result recorded before levels existed (difficulty NULL) counts at
// whatever level the child was at then (starting at easy).
const (
	levelEasy   = "easy"
	levelMedium = "medium"
	levelHard   = "hard"

	levelUpScore   = 85
	levelDownScore = 50
	levelRun       = 2
	// levelHistory: how many recent results per game the level is worked
	// out from (enough to follow every change in practice).
	levelHistory = 30
)

var levelOrder = []string{levelEasy, levelMedium, levelHard}

func levelIndex(l string) int {
	for i, x := range levelOrder {
		if x == l {
			return i
		}
	}
	return -1
}

func validLevel(l string) bool { return levelIndex(l) >= 0 }

// levelPlay is one past result: its score and the level it was played at
// ("" when recorded before levels existed).
type levelPlay struct {
	Score      int
	Difficulty string
}

// gameLevel is a child's standing in one game.
type gameLevel struct {
	Difficulty string `json:"difficulty"`
	// GoodRun / BadRun: consecutive results at the current level at or above
	// levelUpScore / below levelDownScore (levelRun of either changes it).
	GoodRun int `json:"goodRun"`
	BadRun  int `json:"badRun"`
	// Plays counted (at most levelHistory).
	Plays int `json:"plays"`
}

// computeLevel replays a game's results, oldest first, and returns where the
// child stands now.
func computeLevel(oldestFirst []levelPlay) gameLevel {
	lv := gameLevel{Difficulty: levelEasy}
	for _, p := range oldestFirst {
		if p.Difficulty != "" && validLevel(p.Difficulty) && p.Difficulty != lv.Difficulty {
			// played at another level (e.g. a level change in another tab)
			lv.Difficulty, lv.GoodRun, lv.BadRun = p.Difficulty, 0, 0
		}
		switch {
		case p.Score >= levelUpScore:
			lv.GoodRun, lv.BadRun = lv.GoodRun+1, 0
		case p.Score < levelDownScore:
			lv.GoodRun, lv.BadRun = 0, lv.BadRun+1
		default:
			lv.GoodRun, lv.BadRun = 0, 0
		}
		i := levelIndex(lv.Difficulty)
		if lv.GoodRun >= levelRun && i < len(levelOrder)-1 {
			lv.Difficulty, lv.GoodRun, lv.BadRun = levelOrder[i+1], 0, 0
		} else if lv.BadRun >= levelRun && i > 0 {
			lv.Difficulty, lv.GoodRun, lv.BadRun = levelOrder[i-1], 0, 0
		}
		lv.Plays++
	}
	return lv
}

// levelMultiplier: harder levels earn more XP.
func levelMultiplier(l string) float64 {
	switch l {
	case levelMedium:
		return 1.25
	case levelHard:
		return 1.5
	}
	return 1
}

// gameXPAt is gameXP scaled by the level (rounded half away from zero).
func gameXPAt(score int, level string) int {
	return int(math.Round(float64(gameXP(score)) * levelMultiplier(level)))
}

// minLevel is the lower of two levels.
func minLevel(a, b string) string {
	if levelIndex(a) <= levelIndex(b) {
		return a
	}
	return b
}

// levelsFor works out the child's level in every game (all seeded games are
// listed, including ones never played).
func (s *Service) levelsFor(ctx context.Context, childID uuid.UUID) (map[string]gameLevel, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT g.slug, x.score, coalesce(x.difficulty, '')
		   FROM games g
		   LEFT JOIN LATERAL (
		        SELECT gr.score, gr.difficulty, gr.played_at FROM game_results gr
		         WHERE gr.game_id = g.id AND gr.child_id = $1
		         ORDER BY gr.played_at DESC LIMIT $2) x ON true
		  WHERE NOT g.is_deleted
		  ORDER BY g.slug, x.played_at ASC NULLS FIRST`, childID, levelHistory)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	plays := map[string][]levelPlay{}
	for rows.Next() {
		var slug, diff string
		var score *int
		if err := rows.Scan(&slug, &score, &diff); err != nil {
			return nil, err
		}
		if _, ok := plays[slug]; !ok {
			plays[slug] = []levelPlay{}
		}
		if score != nil {
			plays[slug] = append(plays[slug], levelPlay{Score: *score, Difficulty: diff})
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make(map[string]gameLevel, len(plays))
	for slug, p := range plays {
		out[slug] = computeLevel(p)
	}
	return out, nil
}

// gameLevels: GET /api/games/children/{childId}/levels — the child's level
// in each game, keyed by game slug.
func (s *Service) gameLevels(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	levels, err := s.levelsFor(r.Context(), c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, levels)
}
