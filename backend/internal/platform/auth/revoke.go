package auth

import (
	"errors"
	"net/http"
	"strings"
	"sync"

	"github.com/google/uuid"
)

// Admin token revocation.
//
// Every admin has a token version in the database (admins.token_version,
// identity's). A token carries the version it was issued at; deactivating an
// admin or changing the password raises the version, and tokens below it are
// refused. A version, not a time: a login that checked the old password just
// before a reset still gets the old version, so its token is dead, and a
// token issued in the same second as the reset still works.
//
// The minimum versions live in memory on the shared Tokens, so a request costs
// a map lookup and no query. Identity loads them at start-up and raises them
// on each change. Services in the same process (cmd/all) share the Tokens;
// a service running in a process of its own doesn't see revocations.

// ErrRevoked is Parse's error for a revoked admin token.
var ErrRevoked = errors.New("token revoked")

type revocations struct {
	mu  sync.RWMutex
	min map[string]int // canonical admin id -> lowest accepted version
}

func (v *revocations) has(adminID string, version int) bool {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return version < v.min[strings.ToLower(adminID)]
}

// RevokeAdminBefore refuses the admin's tokens below version from now on. The
// minimum only ever rises, so calls may arrive in any order.
func (t *Tokens) RevokeAdminBefore(adminID uuid.UUID, version int) {
	v := &t.revoked
	v.mu.Lock()
	defer v.mu.Unlock()
	id := adminID.String()
	if version <= v.min[id] {
		return
	}
	if v.min == nil {
		v.min = map[string]int{}
	}
	v.min[id] = version
}

// AdminVersion is the token version of the caller's admin token (0 for a
// token without one).
func AdminVersion(r *http.Request) int {
	if c := From(r); c != nil {
		return c.AdminVersion
	}
	return 0
}
