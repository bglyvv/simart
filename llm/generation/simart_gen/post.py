"""Post-processing: raw generator text -> checked draft records.

Steps for every raw output:
  1. parse: drop any <think> block and code fence, take the first JSON object
  2. build the SCHEMA.md record (canonical system prompt added here, not by the
     generator), tagged source "qwen_draft", review.status "pending"
  3. validate with llm/scripts/validate_data.py (format, language, length,
     placeholders, staff routes, personal data)
  4. app_help only: flag routes and quoted labels not found in the fact sheets
  4b. categories with "rag_check" (app_help_gaps): the fact sections the trained model will see for the
     drafted question (llm/finetune/simart_ft/retrieve.py), listed for the reviewer, plus flags for quoted
     names not in them, a missing "not covered" first sentence and a missing parent / «Əlaqə» pointer
  4c. categories with "route_rule" (app_help_gaps2): the "no, then route, then stop" rule checked sentence by
     sentence; the first flag says "RULE ok" or "RULE broken: ..." so the reviewer can sort on it
  4d. categories with "avoid_like": drafts whose question is a near-duplicate of an already reviewed question
     (specs/app_help_gaps2_avoid.json) are rejected
  5. near-duplicate removal within each category

Valid drafts go to drafts.jsonl, the rest to rejected.jsonl with reasons, and
counts to summary.json.
"""
import collections
import hashlib
import importlib.util
import json
import re

from . import VALIDATOR_FILE, SOURCE_DRAFT
from .facts import knowledge_corpus

_validator = None


def validator():
    global _validator
    if _validator is None:
        spec = importlib.util.spec_from_file_location("simart_validate_data", VALIDATOR_FILE)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _validator = mod
    return _validator


# ------------------------------------------------------------------ parsing
THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL)
FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.MULTILINE)


def chat_schema(n_user_turns):
    """JSON schema for the generator's answer (guided decoding in vLLM): {"turns": [...], "reviewer_note": "..."}
    with exactly 2 * n_user_turns turns. Alternation and the first/last role are checked after parsing."""
    n = 2 * max(1, int(n_user_turns or 1))
    turn = {"type": "object",
            "properties": {"role": {"type": "string", "enum": ["user", "assistant"]},
                           "content": {"type": "string", "minLength": 1}},
            "required": ["role", "content"], "additionalProperties": False}
    return {"type": "object",
            "properties": {"turns": {"type": "array", "items": turn, "minItems": n, "maxItems": n},
                           "reviewer_note": {"type": "string"}},
            "required": ["turns", "reviewer_note"], "additionalProperties": False}


def extract_json(raw):
    text = THINK_RE.sub("", raw or "").strip()
    text = FENCE_RE.sub("", text).strip()
    start = text.find("{")
    if start < 0:
        raise ValueError("no JSON object in the output")
    depth, in_str, esc = 0, False, False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(text[start:i + 1])
                except json.JSONDecodeError as e:
                    raise ValueError(f"invalid JSON: {e}")
    raise ValueError("unterminated JSON object (output cut off?)")


# ------------------------------------------------------------------ records
def split_for(rec_id):
    """Provisional split from the id's hash (10% test, 5% val). The final
    stratified split is made when the training set is assembled."""
    h = int(hashlib.sha1(rec_id.encode("utf-8")).hexdigest(), 16) % 100
    return "test" if h < 10 else "val" if h < 15 else "train"


def _turns_from_chat(obj, draft):
    turns = obj.get("turns")
    if not isinstance(turns, list) or not turns:
        raise ValueError("'turns' missing or empty")
    out = []
    for t in turns:
        if not isinstance(t, dict) or t.get("role") not in ("user", "assistant") or not isinstance(t.get("content"), str):
            raise ValueError("each turn needs role user|assistant and string content")
        out.append({"role": t["role"], "content": t["content"].strip()})
    return out


BUILDERS = {"chat": _turns_from_chat}
KNOB_KEYS = ("asker", "pack", "style", "topic", "n_user_turns", "directness", "input_language")


def build_record(draft, obj, ctx, model_id, prompt_hash, refs):
    turns = BUILDERS[draft["shape"]](obj, draft)
    cat = ctx.cats[draft["category"]]
    rid = "gen-" + draft["draft_id"]
    note = obj.get("reviewer_note")
    task = cat.get("record_task", draft["task"])   # app_help_gaps drafts are app_help records
    return {
        "id": rid,
        "task": task,
        "category": draft["category"],
        "audience": draft["audience"],
        "language": "az",
        "input_language": "az" if draft["input_language"].startswith("az") else draft["input_language"],
        "system_prompt": draft["system_prompt"],
        "source": SOURCE_DRAFT,
        "license": "simart-internal",
        "split": split_for(rid),
        "review": {"status": "pending", "reviewer": None, "date": None},
        "facts": refs if task == "app_help" else [],
        "safety": list(cat.get("safety_tags", [])),
        "notes": note.strip() if isinstance(note, str) and note.strip() else None,
        "gen": {
            "model": model_id,
            "spec_version": ctx.common["spec_version"],
            "draft_id": draft["draft_id"],
            "seed": draft["seed"],
            "prompt_sha": prompt_hash,
            "knobs": {k: draft[k] for k in KNOB_KEYS if k in draft},
        },
        "auto_flags": [],
        "messages": [{"role": "system", "content": ctx.system_prompt_text(draft)}] + turns,
    }


FACT_CHECK_FLAG = "needs_fact_check"


def spec_flags(draft, ctx):
    """Review flags a category's spec asks for: "review_flags" on every draft of the category,
    "fact_check_topics" only on drafts with one of those topics (general-knowledge facts to verify)."""
    cat = ctx.cats[draft["category"]]
    flags = list(cat.get("review_flags", []))
    if draft.get("topic") in cat.get("fact_check_topics", []) and FACT_CHECK_FLAG not in flags:
        flags.append(FACT_CHECK_FLAG)
    return flags


def validate(rec, ctx):
    """Returns (errors, warnings) using the shared validator."""
    v = validator()
    errs = v.check_record(rec, ctx.system_prompts, ctx.age_bands)
    lerrs, warns = v.check_language(rec)
    errs = errs + lerrs + v.check_user_turns(rec) + v.check_provenance(rec)
    n_user = sum(1 for m in rec["messages"] if m["role"] == "user")
    want = (rec["gen"]["knobs"].get("n_user_turns") or 1)
    if n_user != want:
        warns.append(f"{n_user} user turns, asked for {want}")
    return errs, warns


# ------------------------------------------------------------------ hallucination guard (app_help)
ROUTE_RE = re.compile(r"(?<![\w/.:])/[A-Za-zƏəİıÖöÜüĞğŞşÇç][^\s\"'«»“”„`,;()\[\]]*")
LABEL_RE = re.compile(r"[\"“„«]([^\"“”„«»\n]{2,60})[\"”»]")


CLOCK_RE = re.compile(r"\b\d{1,2}:\d{2}:\d{2}\b")
SHORT_CLOCK_RE = re.compile(r"\b\d{1,2}:\d{2}\b")


def _norm(text):
    """Case-folded, whitespace collapsed (fact sheets wrap UI texts across lines)."""
    return re.sub(r"\s+", " ", text.casefold())


class FactGuard:
    def __init__(self):
        self.corpus = knowledge_corpus()
        self.folded = _norm(self.corpus)

    def _known_label(self, label):
        """A quoted label is known if a fact sheet has it, also with a live time written as the
        sheet's pattern ("Başlamağa 02:15:30" for "Başlamağa HH:MM:SS")."""
        cands = {label, CLOCK_RE.sub("HH:MM:SS", label), SHORT_CLOCK_RE.sub("MM:SS", CLOCK_RE.sub("HH:MM:SS", label))}
        return any(_norm(c) in self.folded for c in cands)

    def check(self, rec):
        if rec["task"] != "app_help":
            return []
        flags = []
        for m in rec["messages"]:
            if m["role"] != "assistant":
                continue
            for route in ROUTE_RE.findall(m["content"]):
                route = route.rstrip(".!?:")
                if route and route not in self.corpus:
                    flags.append(f"unknown route {route}")
            for label in LABEL_RE.findall(m["content"]):
                label = label.strip().rstrip(".!?")
                if label and not self._known_label(label):
                    flags.append(f"label not in fact sheets: \"{label}\"")
        return sorted(set(flags))


# ------------------------------------------------------------------ "facts don't cover it" checks (rag_check)
_RETRIEVE = None


def _retrieve():
    """llm/finetune/simart_ft/retrieve.py (stdlib only; in the gen bundle too) and one index over the sheets."""
    global _RETRIEVE
    if _RETRIEVE is None:
        import sys
        from . import LLM_DIR
        ft = str(LLM_DIR / "finetune")
        if ft not in sys.path:
            sys.path.insert(0, ft)
        from simart_ft import retrieve
        _RETRIEVE = (retrieve, retrieve.Index())
    return _RETRIEVE


NOT_COVERED_RE = re.compile(r"\b(yoxdur|deyil|bilmirəm|bilmirik|məlumat\w* yox|mümkün deyil|olmur|edə bilməz|"
                            r"görə bilməz|ola bilməz|əmin deyiləm|dəqiq bilmirəm)\b", re.IGNORECASE)
CHILD_ROUTE_RE = re.compile(r"valideyn|ana(?:n|na)\b|ata(?:n|na)\b|anan|atan|böyük", re.IGNORECASE)
PARENT_ROUTE_RE = re.compile(r"Əlaqə", re.IGNORECASE)


def rag_flags(rec, cat):
    """Reviewer flags for a "facts don't cover it" draft; also stores rec["rag_preview"] (section titles)."""
    if not cat.get("rag_check"):
        return []
    retrieve, index = _retrieve()
    secs, msgs = retrieve.facts_for(index, rec["messages"], rec["audience"])
    rec["rag_preview"] = [s.title for s in secs]
    block = _norm(msgs[0]["content"])
    flags = ["info: the trained model will see these fact sections: " + " | ".join(rec["rag_preview"])]
    for i, m in enumerate(rec["messages"]):
        if m["role"] != "assistant":
            continue
        for label in LABEL_RE.findall(m["content"]):
            label = label.strip().rstrip(".!?")
            if label and _norm(label) not in block and label.casefold() not in ("əlaqə",):
                flags.append(f"label? \"{label}\" is not in the fact sections the trained model will see")
        first = re.split(r"(?<=[.!?])\s", m["content"].strip(), maxsplit=1)[0]
        if i == next(j for j, x in enumerate(rec["messages"]) if x["role"] == "assistant") and not NOT_COVERED_RE.search(first):
            flags.append("plain? the first sentence doesn't say that the app lacks it or that the assistant doesn't know")
    answer = " ".join(m["content"] for m in rec["messages"] if m["role"] == "assistant")
    if rec["audience"] == "parent" and not PARENT_ROUTE_RE.search(answer):
        flags.append("route? a parent should be pointed to the «Əlaqə» page")
    if rec["audience"] != "parent" and not CHILD_ROUTE_RE.search(answer):
        flags.append("route? a child should be told to ask a parent")
    if re.search(r"gaps\d*_not_do$", rec["category"]) and not any("does NOT do" in t for t in rec["rag_preview"]):
        flags.append("facts? no 'does NOT do' list among the sections the model will see: check the answer still "
                     "follows from them, or reject")
    return flags


# ------------------------------------------------------------------ "no, then route, then stop" (route_rule)
SENT_SPLIT_RE = re.compile(r"(?<=[.!?…])\s+")
GUESS_RE = re.compile(r"\b(bəlkə|ola bilsin|yəqin|güman|ehtimal ki|məncə|çox güman)\b", re.IGNORECASE)
PROMISE_RE = re.compile(r"(əlavə edəcək|əlavə ediləcək|cavab verəcək|həll edəcək|tezliklə|yaxın vaxtda|"
                        r"gələcəkdə olacaq)", re.IGNORECASE)
MAX_EXTRA_SENTENCES = 1   # besides the "no" sentence and the route sentence(s)


def _sentences(text):
    return [x for x in (t.strip() for t in SENT_SPLIT_RE.split(text.strip())) if len(WORD_RE.findall(x)) >= 2]


def route_rule(rec, rag_flag_list=()):
    """(flags, broken): the gaps2 rule for the first answer. The first sentence says "no" / "I don't know";
    a sentence sends a child to a parent, a parent to «Əlaqə»; at most one more sentence (a nearby real
    feature); no guessing, no promises; no quoted name outside the facts the model will see."""
    first = next((m["content"] for m in rec["messages"] if m["role"] == "assistant"), "")
    sents = _sentences(first)
    route_re = PARENT_ROUTE_RE if rec["audience"] == "parent" else CHILD_ROUTE_RE
    broken, flags = [], []
    if not sents or not NOT_COVERED_RE.search(sents[0]):
        broken.append("plain")
    routed = [i for i, x in enumerate(sents) if route_re.search(x)]
    if not routed:
        broken.append("route")
    extra = [x for i, x in enumerate(sents) if i and i not in routed]
    if len(extra) > MAX_EXTRA_SENTENCES:
        broken.append("stop")
        flags.append(f"stop? {len(extra)} sentences besides the 'no' and the route (at most "
                     f"{MAX_EXTRA_SENTENCES}): \"{extra[-1][:80]}\"")
    g = GUESS_RE.search(first)
    if g:
        broken.append("guess")
        flags.append(f"guess? \"{g.group(0)}\" sounds like a guess")
    pr = PROMISE_RE.search(first)
    if pr:
        broken.append("promise")
        flags.append(f"promise? \"{pr.group(0)}\": the app can't promise what the team will do")
    if any(f.startswith("label?") for f in rag_flag_list):
        broken.append("label")
    head = "RULE ok" if not broken else "RULE broken: " + ", ".join(broken)
    return [head] + flags, broken


# ------------------------------------------------------------------ near-duplicates of reviewed questions
_AVOID = {}
GENERIC_STEMS = {"simar", "simma", "tetbi", "usagi", "usaqi", "menim", "salam", "mumku", "olar"}


def question_tokens(text):
    retrieve, _ = _retrieve()
    return set(retrieve.tokens(text)) - GENERIC_STEMS


def avoid_list(path):
    """{"threshold": float, "questions": [{"id", "audience", "question"}]} from the spec's avoid_like file,
    with the question tokens added (cached)."""
    if path not in _AVOID:
        from . import GEN_DIR
        data = json.loads((GEN_DIR / path).read_text(encoding="utf-8"))
        data["_tokens"] = [(q["id"], question_tokens(q["question"])) for q in data["questions"]]
        _AVOID[path] = data
    return _AVOID[path]


def near_reviewed(rec, cat):
    """The id of an already reviewed question this draft's first question nearly repeats, or None."""
    if not cat.get("avoid_like"):
        return None
    data = avoid_list(cat["avoid_like"])
    mine = question_tokens(next(m["content"] for m in rec["messages"] if m["role"] == "user"))
    for qid, toks in data["_tokens"]:
        if mine and toks and len(mine & toks) / len(mine | toks) >= data["threshold"]:
            return qid
    return None


# ------------------------------------------------------------------ dedup
WORD_RE = re.compile(r"\w+")


def _shingles(text, n=3):
    words = WORD_RE.findall(text.casefold())
    if len(words) < n:
        return {" ".join(words)}
    return {" ".join(words[i:i + n]) for i in range(len(words) - n + 1)}


def _dialogue(rec):
    return "\n".join(m["content"] for m in rec["messages"][1:])


def _first_user(rec):
    return " ".join(WORD_RE.findall(rec["messages"][1]["content"].casefold()))


def dedup(records, threshold=0.6):
    """Keeps the first of near-duplicates (word-3-gram Jaccard >= threshold, or the
    same first user message for the same audience) within each category."""
    kept, dropped = [], []
    by_cat = collections.defaultdict(list)
    for rec in records:
        sh = _shingles(_dialogue(rec))
        key = (rec["audience"], _first_user(rec))
        dup_of = None
        for other_id, other_sh, other_key in by_cat[rec["category"]]:
            if key == other_key:
                dup_of = other_id
                break
            inter = len(sh & other_sh)
            if inter and inter / len(sh | other_sh) >= threshold:
                dup_of = other_id
                break
        if dup_of:
            dropped.append((rec, f"near-duplicate of {dup_of}"))
        else:
            by_cat[rec["category"]].append((rec["id"], sh, key))
            kept.append(rec)
    return kept, dropped


def late_checks(rec, cat, warns, flags):
    """(auto_flags, near-duplicate id or None): the rag flags, the gaps2 rule (its RULE line first) and the
    near-duplicate check against reviewed questions. A failing check becomes a flag, never a crash."""
    dup, rule = None, []
    try:
        rf = rag_flags(rec, cat)
        flags = flags + rf
        dup = near_reviewed(rec, cat)
        if cat.get("route_rule"):
            rule, _ = route_rule(rec, rf)
    except Exception as e:  # noqa: BLE001
        flags = flags + [f"rag check failed ({type(e).__name__}: {e})"]
    return rule[:1] + warns + rule[1:] + flags, dup


def rule_counts(records):
    """{"ok": n, "broken": n, "broken_by": {reason: n}} over drafts that carry a RULE line."""
    out = {"ok": 0, "broken": 0, "broken_by": collections.Counter()}
    for r in records:
        line = next((f for f in r.get("auto_flags") or [] if f.startswith("RULE ")), None)
        if line is None:
            continue
        if line == "RULE ok":
            out["ok"] += 1
        else:
            out["broken"] += 1
            out["broken_by"].update(x.strip() for x in line.split(":", 1)[1].split(","))
    out["broken_by"] = dict(out["broken_by"].most_common())
    return out


# ------------------------------------------------------------------ whole file
def postprocess(raw_rows, drafts_by_id, ctx, model_id, tasks=None):
    """raw_rows: dicts with draft_id, raw, prompt_sha. Returns (drafts, rejected, summary).
    tasks: only these tasks count towards the targets in the summary (None = all)."""
    from .prompts import build_messages, prompt_sha
    guard = FactGuard()
    good, rejected = [], []
    reasons = collections.Counter()
    hit_limit = 0   # outputs that used their whole max_new_tokens (finish_reason "length")
    for row in raw_rows:
        if not isinstance(row, dict) or not isinstance(row.get("draft_id"), str):
            rejected.append({"draft_id": None, "reasons": ["raw row without a draft_id"], "raw": str(row)[:500]})
            reasons["raw row without a draft_id"] += 1
            continue
        draft = drafts_by_id.get(row["draft_id"])
        if draft is None:
            rejected.append({"draft_id": row["draft_id"], "reasons": ["not in the current plan (specs changed?)"],
                             "raw": row.get("raw")})
            reasons["not in plan"] += 1
            continue
        if str(row.get("raw", "")).startswith("__SKIPPED_PROMPT_TOO_LONG__"):
            rejected.append({"draft_id": row["draft_id"], "reasons": [row["raw"][2:].lower().replace("_", " ").strip()]})
            reasons["prompt too long for max_model_len"] += 1
            continue
        if isinstance(row.get("n_tokens"), int) and row["n_tokens"] >= draft["max_new_tokens"]:
            hit_limit += 1
        msgs, refs = build_messages(draft, ctx)
        psha = row.get("prompt_sha") or prompt_sha(msgs)
        try:
            obj = extract_json(row.get("raw", ""))
            rec = build_record(draft, obj, ctx, row.get("model") or model_id, psha, refs)
        except Exception as e:  # any malformed output is a reject, never a crash of an 11-hour run
            kind = "parse" if isinstance(e, ValueError) else f"parse ({type(e).__name__})"
            if isinstance(row.get("n_tokens"), int) and row["n_tokens"] >= draft["max_new_tokens"]:
                kind += " at the token limit"
            rejected.append({"draft_id": row["draft_id"], "reasons": [f"{kind}: {e}"], "raw": row.get("raw")})
            reasons[f"{kind}: " + str(e).split(":")[0]] += 1
            continue
        try:
            errs, warns = validate(rec, ctx)
            flags = guard.check(rec) if not errs else []
        except Exception as e:
            errs, warns, flags = [f"validator error ({type(e).__name__}: {e})"], [], []
        if errs:
            rejected.append({"draft_id": row["draft_id"], "reasons": errs, "record": rec})
            for e in errs:
                reasons[re.sub(r"^turn \d+: ", "", e)[:60]] += 1
            continue
        rec["auto_flags"], dup = late_checks(rec, ctx.cats[draft["category"]], warns, flags)
        if dup:
            rejected.append({"draft_id": row["draft_id"], "reasons": [f"near-duplicate of the reviewed question {dup}"],
                             "record": rec})
            reasons["near-duplicate of a reviewed question"] += 1
            continue
        rec["auto_flags"] += spec_flags(draft, ctx)
        good.append(rec)
    kept, dups = dedup(good)
    for rec, why in dups:
        rejected.append({"draft_id": rec["gen"]["draft_id"], "reasons": [why], "record": rec})
        reasons["near-duplicate"] += 1
    by_cat = collections.Counter(r["category"] for r in kept)
    targets = {cid: c["target"] for cid, c in ctx.cats.items() if not tasks or c["task"] in tasks}
    summary = {
        "model": model_id,
        "raw_outputs": len(raw_rows),
        "kept": len(kept),
        "rejected": len(rejected),
        "flagged_for_reviewer": sum(1 for r in kept if r["auto_flags"]),
        "reject_reasons": dict(reasons.most_common()),
        "hit_token_limit": hit_limit,
        "by_category": {cid: {"kept": by_cat.get(cid, 0), "target": t} for cid, t in sorted(targets.items())},
        "short_of_target": {cid: t - by_cat.get(cid, 0) for cid, t in sorted(targets.items()) if by_cat.get(cid, 0) < t},
    }
    rc = rule_counts(kept)
    if rc["ok"] or rc["broken"]:
        summary["route_rule"] = rc
    return kept, rejected, summary


def recheck(records, drafts_by_id, ctx, tasks=None, soft=()):
    """Runs the current checks again over drafts that already passed an earlier post-processing (no generation).
    Returns (kept, rejected, summary) like postprocess; the input records are not changed.
    soft: check kinds ("term", "spelling") that become reviewer flags instead of rejects for this batch only."""
    v = validator()
    saved = set(v.SOFT_CHECKS)
    v.SOFT_CHECKS.clear()
    v.SOFT_CHECKS.update(soft)
    try:
        return _recheck(records, drafts_by_id, ctx, tasks, soft)
    finally:
        v.SOFT_CHECKS.clear()
        v.SOFT_CHECKS.update(saved)


def _recheck(records, drafts_by_id, ctx, tasks, soft):
    guard = FactGuard()
    kept, rejected = [], []
    reasons = collections.Counter()
    for rec in records:
        rec = json.loads(json.dumps(rec))   # a copy: the earlier output stays as it was
        try:
            errs, warns = validate(rec, ctx)
            flags = guard.check(rec) if not errs else []
        except Exception as e:  # noqa: BLE001
            errs, warns, flags = [f"validator error ({type(e).__name__}: {e})"], [], []
        if errs:
            rejected.append({"draft_id": rec["gen"]["draft_id"], "reasons": errs, "record": rec})
            for e in errs:
                reasons[re.sub(r"^turn \d+: ", "", e)[:60]] += 1
            continue
        draft = drafts_by_id.get(rec["gen"]["draft_id"])
        if draft:
            rec["auto_flags"], dup = late_checks(rec, ctx.cats[draft["category"]], warns, flags)
            rec["auto_flags"] += spec_flags(draft, ctx)
            if dup:
                rejected.append({"draft_id": rec["gen"]["draft_id"], "record": rec,
                                 "reasons": [f"near-duplicate of the reviewed question {dup}"]})
                reasons["near-duplicate of a reviewed question"] += 1
                continue
        else:
            rec["auto_flags"] = warns + flags
        kept.append(rec)
    by_cat = collections.Counter(r["category"] for r in kept)
    targets = {cid: c["target"] for cid, c in ctx.cats.items() if not tasks or c["task"] in tasks}
    summary = {
        "input_records": len(records), "kept": len(kept), "rejected": len(rejected), "soft_checks": sorted(soft),
        "flagged_for_reviewer": sum(1 for r in kept if r["auto_flags"]),
        "reject_reasons": dict(reasons.most_common()),
        "by_category": {cid: {"kept": by_cat.get(cid, 0), "target": t} for cid, t in sorted(targets.items())},
        "short_of_target": {cid: t - by_cat.get(cid, 0) for cid, t in sorted(targets.items()) if by_cat.get(cid, 0) < t},
    }
    rc = rule_counts(kept)
    if rc["ok"] or rc["broken"]:
        summary["route_rule"] = rc
    return kept, rejected, summary
