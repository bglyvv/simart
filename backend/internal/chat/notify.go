package chat

import (
	"context"
	"sync"
	"time"
)

// notifier wakes long-polls. Every participant (a teacher or a child) has a
// version that changes whenever something they can see changes: a message,
// a read receipt, a group edit. A client polls with the last version it saw
// and gets an answer as soon as its version differs, or after the timeout.
//
// It lives in memory, so the chat service must run as one instance. After a
// restart every version starts from a new value, so each client's next poll
// returns at once and it reloads; nothing is lost because the data itself is
// in the database.
type notifier struct {
	mu       sync.Mutex
	start    int64
	counter  int64
	versions map[string]int64
	waiters  map[string]map[chan struct{}]struct{}
}

func newNotifier(start int64) *notifier {
	return &notifier{
		start:    start,
		counter:  start,
		versions: map[string]int64{},
		waiters:  map[string]map[chan struct{}]struct{}{},
	}
}

func (n *notifier) current(key string) int64 {
	if v, ok := n.versions[key]; ok {
		return v
	}
	return n.start
}

// bump gives every key a new version and wakes their waiting polls.
func (n *notifier) bump(keys ...string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.counter++
	for _, k := range keys {
		n.versions[k] = n.counter
		for ch := range n.waiters[k] {
			close(ch)
		}
		delete(n.waiters, k)
	}
}

// wait returns key's version as soon as it differs from after, or after
// timeout (or when ctx ends) with whatever it is then.
func (n *notifier) wait(ctx context.Context, key string, after int64, timeout time.Duration) int64 {
	n.mu.Lock()
	if v := n.current(key); v != after {
		n.mu.Unlock()
		return v
	}
	ch := make(chan struct{})
	if n.waiters[key] == nil {
		n.waiters[key] = map[chan struct{}]struct{}{}
	}
	n.waiters[key][ch] = struct{}{}
	n.mu.Unlock()

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-ch:
	case <-timer.C:
	case <-ctx.Done():
	}

	n.mu.Lock()
	defer n.mu.Unlock()
	if w := n.waiters[key]; w != nil {
		delete(w, ch)
		if len(w) == 0 {
			delete(n.waiters, key)
		}
	}
	return n.current(key)
}
