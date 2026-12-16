"""The tester pages' request path, shared by the Modal demo and the Hugging Face Space (stdlib only, 3.9+).

One source of truth for both demos (llm/serve/modal_demo/ imports it through its demo_core.py shim,
llm/serve/hf_space/ directly). Everything except running the model lives here, so it is tested on the Mac
with fake models (llm/serve/modal_demo/tests/test_demo.py, llm/serve/hf_space/tests/test_space.py):

  question -> fact sections (llm/finetune/simart_ft/retrieve.py, exactly as in training: k=3, 4,500 chars,
  the same FACTS_RULES) -> messages (the canonical system prompt per audience + the fact block)
  -> generate(messages) [Modal: one call; Space: a queue and a token stream] -> loop guard
  -> feedback record (no IPs, no session ids).

GENERATION holds the eval's settings: greedy, repetition_penalty 1.1, no_repeat_ngram_size 24,
max_new_tokens 400, thinking off. (The Space applies the same two rules with hf_decoding.py on llama.cpp.)

The ZeroGPU Space (llm/serve/hf_space/zerogpu_app.py) uses prepare()/finish() around its own GPU call and
takes its Gradio UI copy from page.html through page_text(), so the Azerbaijani UI text has one source.

Layout: this file sits at llm/serve/shared/ in the repo, in the Modal image (/root/simart/llm/...) and in the
Space (/app/llm/...), so the imports below resolve the same way everywhere.
"""
import datetime
import json
import pathlib
import re
import sys
import threading
import time
import uuid

SHARED_DIR = pathlib.Path(__file__).resolve().parent
LLM_DIR = SHARED_DIR.parent.parent
PAGE_FILE = SHARED_DIR / "page.html"
FT_DIR = LLM_DIR / "finetune"
if str(FT_DIR) not in sys.path:
    sys.path.insert(0, str(FT_DIR))

from simart_ft import PROMPTS_FILE, evalcheck, retrieve  # noqa: E402
from simart_ft.split import canonical_system  # noqa: E402

DEMO_VERSION = "facts_run3-demo-1"
ADAPTER_TAG = "facts_run3 (Qwen3-4B LoRA, app_help_v4, 2 epochs)"
FACTS_SPLIT = "app_help_v4"          # the split the adapter was trained on; its retrieval sha must match

# ------------------------------------------------------------------ the eval's settings
RAG_K = 3
RAG_BUDGET_CHARS = 4500
GENERATION = {"do_sample": False, "repetition_penalty": 1.1, "no_repeat_ngram_size": 24, "max_new_tokens": 400}
ENABLE_THINKING = False

AUDIENCES = ("parent", "child_6_8", "child_9_11", "child_12_14")
SYSTEM_PROMPT_ID = {"parent": "parent_help.v1", "child": "child.v2"}

# ------------------------------------------------------------------ input limits
MAX_QUESTION_CHARS = 500
MAX_COMMENT_CHARS = 500
MAX_HISTORY_TURNS = 6                # 3 earlier exchanges (user + assistant)
MAX_HISTORY_CHARS = 3000

# ------------------------------------------------------------------ loop guard
# Copied word for word from reviewed answers in llm/data/drafts/gaps2/reviewed.jsonl (the most common approved
# "don't know" answer per audience; the tests check they are there). Not new text.
FALLBACK = {
    "parent": "Bu barədə dəqiq məlumatım yoxdur. «Əlaqə» səhifəsindən SİMART komandasına müraciət edə bilərsiniz.",
    "child": "Bu barədə əmin deyiləm. Valideynindən kömək istəyə bilərsən.",
}


def side(audience):
    return "parent" if audience == "parent" else "child"


def check_audience(audience):
    if audience not in AUDIENCES:
        raise ValueError(f"unknown audience {audience!r}")
    return audience


_PROMPTS = None


def prompts_cfg():
    global _PROMPTS
    if _PROMPTS is None:
        _PROMPTS = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
    return _PROMPTS


def system_prompt(audience):
    """The canonical system prompt the training records used (child.v2 with the age band, or parent_help.v1)."""
    check_audience(audience)
    rec = {"system_prompt": SYSTEM_PROMPT_ID[side(audience)], "audience": audience}
    return canonical_system(rec, prompts_cfg())


def clean_history(history):
    """Earlier turns of this conversation from the page: [{"role": "user"|"assistant", "content": str}],
    alternating and starting with a user turn; only the last MAX_HISTORY_TURNS are kept."""
    out = []
    for m in history or []:
        if not isinstance(m, dict) or m.get("role") not in ("user", "assistant"):
            raise ValueError("bad history turn")
        text = str(m.get("content", "")).strip()
        if not text:
            raise ValueError("empty history turn")
        out.append({"role": m["role"], "content": text[:MAX_QUESTION_CHARS * 2]})
    out = out[-MAX_HISTORY_TURNS:]
    if out and out[0]["role"] != "user":
        out = out[1:]
    for i, m in enumerate(out):
        if m["role"] != ("user" if i % 2 == 0 else "assistant"):
            raise ValueError("history turns must alternate user/assistant")
    while sum(len(m["content"]) for m in out) > MAX_HISTORY_CHARS and out:
        out = out[2:]
    return out


def build_messages(index, audience, question, history=()):
    """-> (sections, messages): the same call the training records and the test answers used
    (retrieve.facts_for over the user turns, the facts block added to the system prompt)."""
    context = [{"role": "system", "content": system_prompt(audience)}] + clean_history(history)
    context.append({"role": "user", "content": question})
    return retrieve.facts_for(index, context, audience, RAG_K, RAG_BUDGET_CHARS)


def guard(text, finish_reason, audience):
    """-> (text to show, reasons). An answer that loops, stops at the token limit, is empty or leaks thinking
    is replaced with the plain "don't know" answer for the audience (parent: «Əlaqə»; child: a parent)."""
    t = (text or "").strip()
    reasons = []
    if not t:
        reasons.append("empty answer")
    if finish_reason == "length":
        reasons.append("stopped at the token limit")
    if "<think>" in t or "</think>" in t:
        reasons.append("thinking text in the answer")
    if t:
        reasons += evalcheck.repetition(t)
    return (FALLBACK[side(audience)] if reasons else t), reasons


# ------------------------------------------------------------------ feedback records
EXCHANGE_FIELDS = ("id", "timestamp", "demo_version", "adapter", "audience", "question", "history_turns",
                   "previous_id", "sections", "answer", "guard_fired", "guard_reasons", "raw_answer",
                   "finish_reason", "seconds")
RATING_FIELDS = ("id", "timestamp", "rating", "comment")
RATINGS = ("up", "down")
_EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
_PHONE_RE = re.compile(r"(?:\+?\d[\d\s().-]{7,}\d)")
MASK = "[silindi]"


def mask_personal(text):
    """Removes e-mail addresses and phone-like digit runs (9+ digits) before anything is stored.
    Testers are asked not to type personal details; this catches the obvious slips."""
    text = _EMAIL_RE.sub(MASK, text)
    return _PHONE_RE.sub(lambda m: MASK if len(re.sub(r"\D", "", m.group())) >= 9 else m.group(), text)


def now_iso(clock=time.time):
    return datetime.datetime.fromtimestamp(clock(), datetime.timezone.utc).isoformat(timespec="seconds")


def exchange_record(audience, question, history, previous_id, sections, shown, reasons, raw, finish_reason,
                    seconds, clock=time.time, adapter=ADAPTER_TAG):
    rec = {
        "id": uuid.uuid4().hex,
        "timestamp": now_iso(clock),
        "demo_version": DEMO_VERSION,
        "adapter": adapter,
        "audience": audience,
        "question": mask_personal(question),
        "history_turns": len(history),
        "previous_id": previous_id if isinstance(previous_id, str) and re.fullmatch(r"[0-9a-f]{32}", previous_id or "") else None,
        "sections": [s.title for s in sections],
        "answer": shown,
        "guard_fired": bool(reasons),
        "guard_reasons": reasons,
        "raw_answer": mask_personal(raw or "") if reasons else None,   # kept only when the guard replaced it
        "finish_reason": finish_reason,
        "seconds": round(float(seconds), 2),
    }
    assert tuple(rec) == EXCHANGE_FIELDS
    return rec


def rating_record(exchange_id, rating, comment="", clock=time.time):
    if not re.fullmatch(r"[0-9a-f]{32}", exchange_id or ""):
        raise ValueError("bad exchange id")
    if rating not in RATINGS:
        raise ValueError("rating must be 'up' or 'down'")
    comment = mask_personal(str(comment or "").strip()[:MAX_COMMENT_CHARS])
    return {"id": exchange_id, "timestamp": now_iso(clock), "rating": rating, "comment": comment}


class FeedbackStore:
    """One JSON file per exchange (<date>/<id>.json) and one per rating (<date>/<id>.rating.json, a later
    rating overwrites), under root. On Modal, root is a Volume folder and commit() persists it; on the Space it
    is the folder a huggingface_hub.CommitScheduler uploads, and lock is the scheduler's lock (so an upload
    never sees a half-written file); in the tests it is a plain folder."""

    def __init__(self, root, commit=None, lock=None):
        self.root = pathlib.Path(root)
        self.commit = commit or (lambda: None)
        self._lock = lock or threading.Lock()

    def _path(self, rec, suffix):
        day = rec["timestamp"][:10]
        return self.root / day / f"{rec['id']}{suffix}"

    def _write(self, path, rec):
        with self._lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_text(json.dumps(rec, ensure_ascii=False, indent=1), encoding="utf-8")
            tmp.replace(path)
            self.commit()

    def add_exchange(self, rec):
        self._write(self._path(rec, ".json"), rec)

    def has_exchange(self, exchange_id):
        return any(self.root.glob(f"*/{exchange_id}.json"))

    def add_rating(self, rec):
        hit = next(iter(self.root.glob(f"*/{rec['id']}.json")), None)
        if hit is None:
            raise KeyError("unknown exchange")
        self._write(hit.with_name(f"{rec['id']}.rating.json"), rec)


def load_feedback(root):
    """-> exchange rows (oldest first) with rating, comment and rated_at merged in."""
    root = pathlib.Path(root)
    rows = {}
    for p in sorted(root.glob("*/*.json")):
        if p.name.endswith(".rating.json"):
            continue
        rec = json.loads(p.read_text(encoding="utf-8"))
        rows[rec["id"]] = dict(rec, rating=None, comment="", rated_at=None)
    for p in sorted(root.glob("*/*.rating.json")):
        r = json.loads(p.read_text(encoding="utf-8"))
        if r["id"] in rows:
            rows[r["id"]].update(rating=r["rating"], comment=r["comment"], rated_at=r["timestamp"])
    return sorted(rows.values(), key=lambda x: x["timestamp"])


# ------------------------------------------------------------------ rate limits (in memory, no identifiers kept)
class RateLimiter:
    """Sliding one-minute windows per page session and for everyone, plus a daily cap. The session key is a
    random value the page makes for itself; it only lives in this object's memory, never in a log."""

    def __init__(self, per_session_per_min=6, global_per_min=30, per_day=300, clock=time.time, day_counter=None):
        self.per_session, self.global_, self.per_day = per_session_per_min, global_per_min, per_day
        self.clock = clock
        self.sessions, self.all = {}, []
        self.day_counter = day_counter or LocalDayCounter()
        self._lock = threading.Lock()

    def check(self, session_key):
        """-> None if allowed (and counted), else "session" / "global" / "day"."""
        with self._lock:
            t = self.clock()
            self.all = [x for x in self.all if t - x < 60]
            for k in [k for k, v in self.sessions.items() if not v or t - v[-1] >= 60]:
                del self.sessions[k]
            mine = [x for x in self.sessions.get(session_key, []) if t - x < 60]
            if len(mine) >= self.per_session:
                return "session"
            if len(self.all) >= self.global_:
                return "global"
            day = datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%d")
            if not self.day_counter.take(day, self.per_day):
                return "day"
            mine.append(t)
            self.sessions[session_key] = mine
            self.all.append(t)
            return None


class LocalDayCounter:
    """Answers per UTC day, in memory. On Modal a modal.Dict-backed counter replaces it, so the cap survives
    the web container scaling down."""

    def __init__(self):
        self.counts = {}

    def take(self, day, cap):
        n = self.counts.get(day, 0)
        if n >= cap:
            return False
        self.counts[day] = n + 1
        return True


# ------------------------------------------------------------------ the whole request
class Service:
    """ask() and rate() as the web endpoints call them. generate(messages) -> (text, finish_reason, seconds)
    is the GPU model on Modal, or a fake in the tests."""

    def __init__(self, generate, store, index=None, limiter=None, log=print, clock=time.time, adapter_tag=ADAPTER_TAG):
        self.generate = generate
        self.adapter_tag = adapter_tag      # the ZeroGPU Space adds the precision it loaded, e.g. "[nf4]"
        self.store = store
        self.index = index or retrieve.Index()
        self.limiter = limiter or RateLimiter(clock=clock)
        self.log = log
        self.clock = clock

    def prepare(self, audience, question, history=(), session_key="", previous_id=None):
        """Checks and retrieval (CPU only) -> (error, ctx). error is (status, code) or None."""
        try:
            check_audience(audience)
            hist = clean_history(history)
        except ValueError:
            return (400, "bad_request"), None
        question = str(question or "").strip()
        if not question or len(question) > MAX_QUESTION_CHARS:
            return (400, "bad_question"), None
        limited = self.limiter.check(session_key or "-")
        if limited:
            return (429, f"rate_{limited}"), None
        sections, messages = build_messages(self.index, audience, question, hist)
        return None, {"audience": audience, "question": question, "history": hist, "previous_id": previous_id,
                      "sections": sections, "messages": messages}

    def finish(self, ctx, text, finish_reason, seconds):
        shown, reasons = guard(text, finish_reason, ctx["audience"])
        rec = exchange_record(ctx["audience"], ctx["question"], ctx["history"], ctx["previous_id"],
                              ctx["sections"], shown, reasons, text, finish_reason, seconds, self.clock,
                              self.adapter_tag)
        self.store.add_exchange(rec)
        if reasons:
            self.log(f"loop guard fired for {rec['id']}: {'; '.join(reasons)}")
        return {"id": rec["id"], "answer": shown, "guard_fired": bool(reasons)}

    def ask(self, audience, question, history=(), session_key="", previous_id=None):
        """-> (status, body)."""
        err, ctx = self.prepare(audience, question, history, session_key, previous_id)
        if err:
            return err[0], {"error": err[1]}
        text, fin, secs = self.generate(ctx["messages"])
        return 200, self.finish(ctx, text, fin, secs)

    def rate(self, exchange_id, rating, comment=""):
        try:
            rec = rating_record(exchange_id, rating, comment, self.clock)
            self.store.add_rating(rec)
        except ValueError:
            return 400, {"error": "bad_request"}
        except KeyError:
            return 404, {"error": "unknown_exchange"}
        return 200, {"ok": True}


# ------------------------------------------------------------------ the fact sheets for the image
def build_knowledge(out_dir):
    """Writes the bundle copies of the fact sheets (retrieve.export_sheets: staff-only, internal and
    sample-answer sections removed, as in the Kaggle bundle) and checks that the retrieval matches the one
    the adapter was trained with (split.json's retrieval_sha256). -> the sha."""
    from simart_ft import facts_split, SPLITS_DIR
    sha = facts_split.retrieval_sha()
    want = json.loads((SPLITS_DIR / FACTS_SPLIT / "split.json").read_text(encoding="utf-8"))["facts"]["retrieval_sha256"]
    if sha != want:
        raise SystemExit(f"retrieve.py or the fact sheets changed since {FACTS_SPLIT} was built "
                         f"({sha[:12]} vs {want[:12]}): the adapter was trained with the old facts. "
                         "Rebuild the split and retrain, or restore the sheets, before deploying.")
    out = pathlib.Path(out_dir)
    if out.exists():
        for p in out.glob("*.md"):
            p.unlink()
    out.mkdir(parents=True, exist_ok=True)
    for name, text in retrieve.export_sheets().items():
        (out / name).write_text(text, encoding="utf-8")
    (out / "RETRIEVAL_SHA256").write_text(sha + "\n", encoding="utf-8")
    return sha


# ------------------------------------------------------------------ the Space: one answer at a time, streamed
class QueueFull(Exception):
    pass


class GenerationQueue:
    """First come, first served; one answer runs at a time. ticket.position() is how many are ahead
    (0 = this one runs). A waiting ticket that stops polling (its page went away before the stream started)
    is dropped after stale_s, so it can't block the line."""

    def __init__(self, max_waiting=8, stale_s=30.0, clock=time.monotonic):
        self.max_waiting, self.stale_s, self.clock = max_waiting, stale_s, clock
        self._cond = threading.Condition()
        self._line = []

    def join(self):
        with self._cond:
            self._drop_stale()
            if len(self._line) > self.max_waiting:
                raise QueueFull()
            t = Ticket(self)
            self._line.append(t)
            return t

    def __len__(self):
        with self._cond:
            return len(self._line)

    def _drop_stale(self):
        now = self.clock()
        keep = [t for t in self._line if t.running or now - t.seen < self.stale_s]
        if len(keep) != len(self._line):
            self._line[:] = keep
            self._cond.notify_all()


class Ticket:
    def __init__(self, q):
        self.q = q
        self.running = False
        self.seen = q.clock()

    def position(self):
        with self.q._cond:
            return self.q._line.index(self) if self in self.q._line else -1

    def wait(self, timeout):
        """True once it is this ticket's turn (it is then marked running); False after timeout."""
        with self.q._cond:
            self.seen = self.q.clock()
            self.q._drop_stale()
            if self not in self.q._line:
                self.q._line.append(self)   # dropped as stale but still polling: back of the line
            ok = self.q._cond.wait_for(lambda: self.q._line and self.q._line[0] is self, timeout)
            self.seen = self.q.clock()
            if ok:
                self.running = True
            return bool(ok)

    def release(self):
        with self.q._cond:
            if self in self.q._line:
                self.q._line.remove(self)
            self.running = False
            self.q._cond.notify_all()


def stream_events(service, ctx, ticket, stream_generate, poll_s=2.0):
    """The Space's answer as events for the page (one JSON object per line):
      {"type": "queue", "position": N}   while waiting (N answers ahead)
      {"type": "loading"}                the model is still loading after a wake-up
      {"type": "start"}                  this answer is being written
      {"type": "token", "text": "..."}   the next piece of the answer
      {"type": "done", "id", "answer", "guard_fired"}   the final answer (the guard may have replaced it)
      {"type": "error", "error": "model_error"}
    stream_generate(messages) yields ("status", "loading"), ("token", text) and finally
    ("end", (text, finish_reason, seconds)). The ticket is released whatever happens."""
    try:
        while not ticket.wait(poll_s):
            yield {"type": "queue", "position": ticket.position()}
        yield {"type": "start"}
        final = None
        for kind, value in stream_generate(ctx["messages"]):
            if kind == "token":
                yield {"type": "token", "text": value}
            elif kind == "status" and value == "loading":
                yield {"type": "loading"}
            elif kind == "end":
                final = value
        if final is None:
            raise RuntimeError("the model stream ended without a result")
        yield dict(service.finish(ctx, *final), type="done")
    except Exception as e:   # the question text never goes to the log
        service.log(f"model call failed: {type(e).__name__}")
        yield {"type": "error", "error": "model_error"}
    finally:
        ticket.release()


# ------------------------------------------------------------------ the page's UI copy for other front ends
def page_text(page_file=PAGE_FILE):
    """The Azerbaijani UI copy in page.html as a dict, for the Gradio UI of the ZeroGPU Space (one source):
    every T entry, plus title, note, speed_gpu, label_<for>, button_<id>, placeholder_q and
    audience_<value> (the "Kim soruşur?" options)."""
    import html as _html
    s = pathlib.Path(page_file).read_text(encoding="utf-8")
    out = {}
    t_block = re.search(r"const T = \{(.*?)\n\};", s, re.S).group(1)
    for k, v in re.findall(r'^\s*(\w+): "((?:[^"\\]|\\.)*)",?\s*$', t_block, re.M):
        out[k] = json.loads(f'"{v}"')
    out["title"] = re.search(r"<h1>(.*?)</h1>", s).group(1)
    out["note"] = re.search(r'<p class="note">(.*?)</p>', s, re.S).group(1)
    out["speed_gpu"] = re.search(r'<p id="speedGpu"[^>]*>(.*?)</p>', s, re.S).group(1)
    for k, v in re.findall(r'<label for="(\w+)">(.*?)</label>', s):
        out[f"label_{k}"] = v
    for k, v in re.findall(r'<button id="(\w+)"[^>]*>(.*?)</button>', s):
        out[f"button_{k}"] = v
    for k, v in re.findall(r'<option value="(\w+)">(.*?)</option>', s):
        out[f"audience_{k}"] = v
    out["placeholder_q"] = re.search(r'<textarea id="q"[^>]*placeholder="([^"]*)"', s).group(1)
    return {k: _html.unescape(v) for k, v in out.items()}
