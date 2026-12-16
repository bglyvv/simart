"""Runs the training job detached from the notebook kernel and follows it by its files.

Same pattern as the drafting notebook (llm/notebooks/draft_data.ipynb), which earlier froze
or killed the Kaggle kernel when the model ran inside it:
- a short-lived launcher starts the job in a new session and exits, so the job is never
  the kernel's child and nothing waits on it;
- the notebook only reads the job's log and status file, prints our own log lines,
  a heartbeat every minute, and stops the job's whole session (never the kernel's group)
  at the hard time limit, when it ends without exiting, or on an interrupt.
"""
import json
import os
import re
import signal
import subprocess
import sys
import time

FINISHED = ("done", "load_failed", "model_unusable", "nan_loss", "error", "preflight_failed")
OURS_RE = re.compile(r"^(step \d|eval_loss|examples:|model ready|versions|LoRA:|warm-up|base answers|tuned answers|"
                     r"adapter saved|validation loss|time budget|job done|REFUSING|fake|Traceback|\w*Error\b|"
                     r"\w*Exception\b|CUDA out of memory)")
NOISE_RE = re.compile(r"^\s*(\([^)]*\)\s*)?(INFO|DEBUG|WARNING)\b|it/s\]|s/it\]|%\||^\s*warnings\.warn|UserWarning")


def proc_table():
    """[(pid, pgid, sid, state)] of all processes, without waiting on any of them.
    Linux: /proc. Elsewhere (Mac tests): ps, with a timeout."""
    rows = []
    if os.path.isdir("/proc/self"):
        for d in os.listdir("/proc"):
            if not d.isdigit():
                continue
            try:
                raw = open(f"/proc/{d}/stat").read()
            except OSError:
                continue
            f = raw[raw.rfind(")") + 2:].split()
            rows.append((int(d), int(f[2]), int(f[3]), f[0]))
        return rows
    try:
        out = subprocess.run(["ps", "-ax", "-o", "pid=,pgid=,stat="], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return rows
    for line in out.splitlines():
        p = line.split()
        if len(p) >= 3 and p[0].isdigit():
            rows.append((int(p[0]), int(p[1]), None, p[2][0]))
    return rows


def job_members(job_pid):
    """Live processes of the job's group or session; never the caller or anything in its own group."""
    mine = {os.getpid(), os.getppid()}
    own_group = os.getpgrp()
    return [pid for pid, pgid, sid, state in proc_table()
            if state != "Z" and pid not in mine and pgid != own_group and (pgid == job_pid or sid == job_pid)]


def stop_job(job_pid):
    """SIGTERM every process of the job's session, then SIGKILL what is left. Waits at most ~12 s."""
    assert job_pid not in (os.getpid(), os.getpgrp()), "refusing to stop the notebook's own process group"
    for sig, wait in ((signal.SIGTERM, 6), (signal.SIGKILL, 6)):
        members = job_members(job_pid)
        if not members:
            return 0
        for pid in members:
            try:
                os.kill(pid, sig)
            except (ProcessLookupError, PermissionError):
                pass
        t = time.time()
        while time.time() - t < wait and job_members(job_pid):
            time.sleep(0.5)
    return len(job_members(job_pid))


def launch(vpy, job, cfg_path, log_path, env, cwd):
    """Starts `vpy -I -u job --config cfg_path` detached; returns its pid (= its session id)."""
    launcher = ("import subprocess, sys\n"
                "log = open(sys.argv[1], 'ab')\n"
                "p = subprocess.Popen(sys.argv[2:], stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,\n"
                "                     start_new_session=True, close_fds=True)\n"
                "print(p.pid, flush=True)\n")
    out = subprocess.run([sys.executable, "-I", "-c", launcher, log_path, vpy, "-I", "-u", job, "--config", cfg_path],
                         capture_output=True, text=True, timeout=60, env=env, cwd=cwd, stdin=subprocess.DEVNULL)
    if out.returncode != 0 or not out.stdout.strip().isdigit():
        raise RuntimeError(f"could not start the training job: {out.stderr[-500:]}")
    return int(out.stdout.strip())


def read_status(path):
    try:
        return json.load(open(path))
    except (OSError, ValueError):
        return {}


def describe(st, started):
    stage = st.get("stage", "starting")
    bits = [f"{time.strftime('%H:%M:%S')} stage {stage}"]
    if stage == "training" and st.get("total_steps"):
        bits.append(f"step {st.get('step')}/{st['total_steps']}")
        if st.get("loss") is not None:
            bits.append(f"loss {st['loss']:.3f}")
        if st.get("eta_min") is not None:
            bits.append(f"~{st['eta_min']:.0f} min left")
    if stage.endswith("_answers"):
        bits.append(f"{st.get('answered')}/{st.get('to_answer')} answers")
    bits.append(f"{(time.time() - started) / 60:.0f} min")
    return ", ".join(bits)


def follow(pid, log_path, status_path, hard_stop, heartbeat_s=60, grace_s=60, poll_s=2.0,
           max_other_lines=150, out=print):
    """Follows the job until it finished, exited, or hit hard_stop (epoch seconds).
    Returns (code, status): code 0 = ok, 3 = could not load the model, 1 = anything else."""
    pos, other, done_at = 0, 0, None
    started = last_beat = time.time()
    try:
        while True:
            time.sleep(poll_s)
            try:
                with open(log_path, "rb") as f:
                    f.seek(pos)
                    chunk = f.read(1 << 20)
                    pos = f.tell()
            except OSError:
                chunk = b""
            for line in re.split(r"[\r\n]+", chunk.decode("utf-8", "replace")):
                line = line.rstrip()
                if not line:
                    continue
                if OURS_RE.search(line):
                    out(line[:400])
                elif not NOISE_RE.search(line):
                    other += 1
                    if other <= max_other_lines:
                        out(line[:400])
                    elif other == max_other_lines + 1:
                        out(f"(more log lines only in {log_path})")
            st = read_status(status_path)
            alive = bool(job_members(pid))
            if st.get("stage") in FINISHED and done_at is None:
                done_at = time.time()
            late = done_at is not None and time.time() - done_at > grace_s
            if not alive or late or time.time() > hard_stop:
                if alive:
                    out("job reported its end but did not exit: stopping it" if late
                        else "time limit reached: stopping the job (files written so far are kept)")
                    if not late:
                        st = dict(st, stage="time_limit", ok=False,
                                  error="stopped by the notebook's hard time limit")
                left = stop_job(pid)
                if left:
                    out(f"WARNING: {left} process(es) of the job could not be stopped")
                if not st:
                    st = {"stage": "crashed", "ok": False, "error": f"the job ended without a status; see {log_path}"}
                elif st.get("stage") not in FINISHED + ("time_limit",):
                    st = dict(st, ok=False, error=st.get("error") or f"the job stopped during '{st.get('stage')}'; "
                              f"see {log_path}")
                code = 0 if st.get("ok") else (3 if st.get("stage") == "load_failed" else 1)
                return code, st
            if time.time() - last_beat >= heartbeat_s:
                last_beat = time.time()
                out("... " + describe(read_status(status_path), started))
    except KeyboardInterrupt:
        out("\nInterrupted: stopping the training job. Files written so far are kept.")
        stop_job(pid)
        return 1, dict(read_status(status_path), stage="interrupted", ok=False)
