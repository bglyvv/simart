package ratelimit

import (
	"testing"
	"time"
)

func TestFixedWindow(t *testing.T) {
	l := New(2, time.Minute)
	clock := time.Unix(0, 0)
	l.now = func() time.Time { return clock }

	if !l.Allow("a") || !l.Allow("a") {
		t.Fatal("first two requests should pass")
	}
	if l.Allow("a") {
		t.Fatal("third request in the window should be rejected")
	}
	if !l.Allow("b") {
		t.Fatal("another key has its own window")
	}
	clock = clock.Add(time.Minute)
	if !l.Allow("a") {
		t.Fatal("a new window should allow again")
	}
}
