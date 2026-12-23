package resources

import (
	"context"
	"io/fs"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// cpuWindow is how long the CPU use is measured over when there is no
	// recent sample to average from.
	cpuWindow = 250 * time.Millisecond
	// A sample from cpuReuse to cpuMaxAge old is averaged from; a younger one
	// is reused as it is. The page polls every 10 seconds.
	cpuReuse  = 2 * time.Second
	cpuMaxAge = time.Minute
)

// clockTicks is Linux's USER_HZ, the unit of /proc/self/stat times. It is 100
// on every platform Go supports.
const clockTicks = 100

// noLimitV1: cgroup v1 writes "unlimited" as a number just under 2^63.
const noLimitV1 = 1 << 60

// host reads memory and CPU from the container's cgroup (v2, then v1), with
// /proc/self for what the cgroup doesn't say. Elsewhere (macOS) the files don't
// exist and everything is nil.
type host struct {
	fs   fs.FS // the filesystem root
	now  func() time.Time
	wait func(ctx context.Context, d time.Duration)

	mu   sync.Mutex
	last *cpuSample // never changed once stored, so its fields may be shared
}

func newHost(root fs.FS) *host {
	return &host{fs: root, now: time.Now, wait: func(ctx context.Context, d time.Duration) {
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-t.C:
		case <-ctx.Done():
		}
	}}
}

func (h *host) read(path string) (string, bool) {
	b, err := fs.ReadFile(h.fs, path)
	return strings.TrimSpace(string(b)), err == nil
}

func (h *host) readInt(path string) (int64, bool) {
	s, ok := h.read(path)
	if !ok {
		return 0, false
	}
	n, err := strconv.ParseInt(s, 10, 64)
	return n, err == nil
}

// readField reads one number from a cgroup stat file of "name value" lines.
func (h *host) readField(path, name string) (int64, bool) {
	s, _ := h.read(path)
	for line := range strings.Lines(s) {
		if f := strings.Fields(line); len(f) == 2 && f[0] == name {
			n, err := strconv.ParseInt(f[1], 10, 64)
			return n, err == nil
		}
	}
	return 0, false
}

// memory: the cgroup's usage and limit when there is a real limit, otherwise
// this process's resident memory and no limit.
func (h *host) memory() (used, limit *int64) {
	for _, f := range []struct{ limit, usage, stat, cache string }{
		{"sys/fs/cgroup/memory.max", "sys/fs/cgroup/memory.current", "sys/fs/cgroup/memory.stat", "inactive_file"},
		{"sys/fs/cgroup/memory/memory.limit_in_bytes", "sys/fs/cgroup/memory/memory.usage_in_bytes",
			"sys/fs/cgroup/memory/memory.stat", "total_inactive_file"},
	} {
		limit, ok := h.readInt(f.limit) // v2 writes "max" for no limit, which isn't a number
		if !ok || limit <= 0 || limit >= noLimitV1 {
			continue
		}
		if n, ok := h.readInt(f.usage); ok {
			// Like docker stats: file cache the kernel can drop at any time
			// isn't counted as used.
			if cache, ok := h.readField(f.stat, f.cache); ok && cache > 0 {
				n = max(n-cache, 0)
			}
			return &n, &limit
		}
		return h.rss(), &limit
	}
	return h.rss(), nil
}

// rss is VmRSS from /proc/self/status.
func (h *host) rss() *int64 {
	s, _ := h.read("proc/self/status")
	for line := range strings.Lines(s) {
		rest, ok := strings.CutPrefix(line, "VmRSS:")
		if !ok {
			continue
		}
		f := strings.Fields(rest)
		if len(f) != 2 || f[1] != "kB" {
			return nil
		}
		kb, err := strconv.ParseInt(f[0], 10, 64)
		if err != nil {
			return nil
		}
		n := kb * 1024
		return &n
	}
	return nil
}

// cpuSample is one reading of the CPU time counter and the use worked out then.
type cpuSample struct {
	at    time.Time
	spent time.Duration
	cores float64
}

// cpu is the cores in use: the average since the previous call's sample when
// that is recent, else over cpuWindow. A sample younger than cpuReuse is
// simply reused, so several admins polling at once don't shorten each other's
// averages; callers arriving during a window wait for it and reuse its result.
func (h *host) cpu(ctx context.Context) (used, limit *float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	read, limit := h.cpuSource()
	if last := h.last; last != nil {
		age := h.now().Sub(last.at)
		if age >= 0 && age < cpuReuse {
			return &last.cores, limit
		}
		if age >= cpuReuse && age <= cpuMaxAge {
			if s := h.sample(read, last); s != nil {
				h.last = s
				return &s.cores, limit
			}
		}
	}
	h.last = nil
	start := h.now()
	spent, ok := read()
	if !ok {
		return nil, limit
	}
	h.wait(ctx, cpuWindow)
	if ctx.Err() != nil { // cut short: too little to go by
		return nil, limit
	}
	if h.last = h.sample(read, &cpuSample{at: start, spent: spent}); h.last == nil {
		return nil, limit
	}
	return &h.last.cores, limit
}

// sample reads the counter now and averages since the given sample. It is nil
// when the counter can't be read or went back.
func (h *host) sample(read func() (time.Duration, bool), since *cpuSample) *cpuSample {
	now := h.now()
	spent, ok := read()
	elapsed := now.Sub(since.at)
	if !ok || elapsed <= 0 || spent < since.spent {
		return nil
	}
	cores := math.Round(float64(spent-since.spent)/float64(elapsed)*1000) / 1000
	return &cpuSample{at: now, spent: spent, cores: cores}
}

// cpuSource picks the counter of CPU time used so far, and the core limit. A
// cgroup counts only when it has a quota file: the machine's root cgroup has
// none, and its counter covers every program on the machine.
func (h *host) cpuSource() (read func() (time.Duration, bool), limit *float64) {
	if s, ok := h.read("sys/fs/cgroup/cpu.max"); ok { // "<quota|max> <period>", microseconds
		if f := strings.Fields(s); len(f) == 2 {
			limit = quota(f[0], f[1])
		}
		if _, ok := h.cgroupV2CPU(); ok {
			return h.cgroupV2CPU, limit
		}
		return h.processCPU, limit
	}
	if q, ok := h.read("sys/fs/cgroup/cpu/cpu.cfs_quota_us"); ok { // -1 = no limit
		period, _ := h.read("sys/fs/cgroup/cpu/cpu.cfs_period_us")
		limit = quota(q, period)
		if _, ok := h.cgroupV1CPU(); ok {
			return h.cgroupV1CPU, limit
		}
	}
	return h.processCPU, limit
}

func quota(quota, period string) *float64 {
	q, err1 := strconv.ParseFloat(quota, 64)
	p, err2 := strconv.ParseFloat(period, 64)
	if err1 != nil || err2 != nil || !(q > 0) || !(p > 0) {
		return nil
	}
	cores := q / p
	return &cores
}

func (h *host) cgroupV2CPU() (time.Duration, bool) {
	n, ok := h.readField("sys/fs/cgroup/cpu.stat", "usage_usec")
	return time.Duration(n) * time.Microsecond, ok
}

func (h *host) cgroupV1CPU() (time.Duration, bool) {
	n, ok := h.readInt("sys/fs/cgroup/cpuacct/cpuacct.usage") // nanoseconds
	return time.Duration(n), ok
}

// processCPU is utime + stime from /proc/self/stat (fields 14 and 15). The
// second field, the program's name, may contain spaces and brackets, so count
// from the last ")".
func (h *host) processCPU() (time.Duration, bool) {
	s, _ := h.read("proc/self/stat")
	f := strings.Fields(s[strings.LastIndex(s, ")")+1:])
	if len(f) < 13 {
		return 0, false
	}
	user, err1 := strconv.ParseInt(f[11], 10, 64)
	system, err2 := strconv.ParseInt(f[12], 10, 64)
	return time.Duration(user+system) * time.Second / clockTicks, err1 == nil && err2 == nil
}
