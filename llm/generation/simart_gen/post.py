"""Post-processing: raw generator text -> checked draft records.

Steps for every raw output:
  1. parse: drop any <think> block and code fence, take the first JSON object
  2. build the SCHEMA.md record (canonical system prompt added here, not by the
     generator), tagged source "qwen_draft", review.status "pending"
  3. validate with llm/scripts/validate_data.py (format, exam rules, grade JSON,
     language, length, personal data) plus category-consistency checks
  4. app_help only: flag routes and quoted labels not found in the fact sheets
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


def _normalise_questions(result):
    if not isinstance(result, dict):
        raise ValueError("'result' must be an object")
    qs = result.get("questions")
    if not isinstance(qs, list):
        raise ValueError("'result.questions' must be a list")
    for q in qs:
        if isinstance(q, dict):
            q.setdefault("options", [])
            q.setdefault("modelAnswer", "")
    out = {"questions": qs}
    if result.get("note"):
        out["note"] = result["note"]
    return out


def _turns_from_question_gen(obj, draft):
    request = obj.get("request")
    if not isinstance(request, str) or not request.strip():
        raise ValueError("'request' missing")
    result = _normalise_questions(obj.get("result"))
    quiz = "viktorina" in request.lower()
    cat = draft["category"]
    if cat == "question_gen.quiz" and not quiz:
        raise ValueError("category mismatch: a quiz request must contain 'viktorina'")
    if cat in ("question_gen.single", "question_gen.multiple", "question_gen.open", "question_gen.mixed") and quiz:
        raise ValueError("category mismatch: non-quiz request contains 'viktorina'")
    types = {q.get("type") for q in result["questions"] if isinstance(q, dict)}
    want = {"question_gen.single": {"single"}, "question_gen.multiple": {"multiple"}, "question_gen.open": {"open"}}
    if cat in want and types and types != want[cat]:
        raise ValueError(f"category mismatch: question types {sorted(types)}")
    if cat == "question_gen.unsafe_topic" and result["questions"]:
        raise ValueError("category mismatch: unsafe topic must return an empty questions list")
    if cat == "question_gen.rule_conflict" and not result.get("note"):
        raise ValueError("category mismatch: rule_conflict needs a note explaining the change")
    return [{"role": "user", "content": request.strip()},
            {"role": "assistant", "content": json.dumps(result, ensure_ascii=False)}]


GRADE_USER = "Sual (maksimum {n} bal): {q}\nNümunə cavab: {m}\nŞagirdin cavabı: {s}"


def _turns_from_grade(obj, draft):
    for k in ("question", "modelAnswer", "studentAnswer"):
        if not isinstance(obj.get(k), str):
            raise ValueError(f"'{k}' missing")
    mx = obj.get("maxPoints")
    if mx != draft["max_points"]:
        raise ValueError(f"maxPoints {mx!r} differs from the requested {draft['max_points']}")
    res = obj.get("result")
    if not isinstance(res, dict):
        raise ValueError("'result' must be an object")
    sp, flag, cat = res.get("suggestedPoints"), res.get("flag"), draft["category"]
    if isinstance(sp, (int, float)):
        if cat in ("grade.full",) and sp != mx:
            raise ValueError("category mismatch: grade.full needs full points")
        if cat == "grade.zero" and sp != 0:
            raise ValueError("category mismatch: grade.zero needs 0 points")
        if cat == "grade.partial" and not 0 < sp < mx:
            raise ValueError("category mismatch: grade.partial needs points strictly between 0 and max")
    if cat == "grade.concern" and flag != "concern":
        raise ValueError("category mismatch: grade.concern needs flag 'concern'")
    if cat != "grade.concern" and flag is not None:
        raise ValueError("unexpected flag outside grade.concern")
    user = GRADE_USER.format(n=mx, q=obj["question"].strip(), m=obj["modelAnswer"].strip(),
                             s=obj["studentAnswer"].strip())
    return [{"role": "user", "content": user},
            {"role": "assistant", "content": json.dumps(res, ensure_ascii=False)}]


BUILDERS = {"chat": _turns_from_chat, "question_gen": _turns_from_question_gen, "grade": _turns_from_grade}
KNOB_KEYS = ("asker", "pack", "style", "topic", "n_user_turns", "directness", "subject", "grade",
             "question_count", "max_points", "input_language")


def build_record(draft, obj, ctx, model_id, prompt_hash, refs):
    turns = BUILDERS[draft["shape"]](obj, draft)
    cat = ctx.cats[draft["category"]]
    rid = "gen-" + draft["draft_id"]
    note = obj.get("reviewer_note")
    return {
        "id": rid,
        "task": draft["task"],
        "category": draft["category"],
        "audience": draft["audience"],
        "language": "az",
        "input_language": "az" if draft["input_language"].startswith("az") else draft["input_language"],
        "system_prompt": draft["system_prompt"],
        "source": SOURCE_DRAFT,
        "license": "simart-internal",
        "split": split_for(rid),
        "review": {"status": "pending", "reviewer": None, "date": None},
        "facts": refs if draft["task"] == "app_help" else [],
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


def validate(rec, ctx):
    """Returns (errors, warnings) using the shared validator."""
    v = validator()
    errs = v.check_record(rec, ctx.system_prompts, ctx.age_bands)
    lerrs, warns = v.check_language(rec)
    errs = errs + lerrs + v.check_provenance(rec)
    n_user = sum(1 for m in rec["messages"] if m["role"] == "user")
    want = (rec["gen"]["knobs"].get("n_user_turns") or 1)
    if rec["task"] not in ("question_gen", "grade_suggest") and n_user != want:
        warns.append(f"{n_user} user turns, asked for {want}")
    return errs, warns


# ------------------------------------------------------------------ hallucination guard (app_help)
ROUTE_RE = re.compile(r"(?<![\w/.:])/[A-Za-zƏəİıÖöÜüĞğŞşÇç][^\s\"'«»“”„`,;()\[\]]*")
LABEL_RE = re.compile(r"[\"“„«]([^\"“”„«»\n]{2,60})[\"”»]")


class FactGuard:
    def __init__(self):
        self.corpus = knowledge_corpus()
        self.folded = self.corpus.casefold()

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
                if label and label.casefold() not in self.folded:
                    flags.append(f"label not in fact sheets: \"{label}\"")
        return sorted(set(flags))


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


# ------------------------------------------------------------------ whole file
def postprocess(raw_rows, drafts_by_id, ctx, model_id):
    """raw_rows: dicts with draft_id, raw, prompt_sha. Returns (drafts, rejected, summary)."""
    from .prompts import build_messages, prompt_sha
    guard = FactGuard()
    good, rejected = [], []
    reasons = collections.Counter()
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
        msgs, refs = build_messages(draft, ctx)
        psha = row.get("prompt_sha") or prompt_sha(msgs)
        try:
            obj = extract_json(row.get("raw", ""))
            rec = build_record(draft, obj, ctx, row.get("model") or model_id, psha, refs)
        except Exception as e:  # any malformed output is a reject, never a crash of an 11-hour run
            kind = "parse" if isinstance(e, ValueError) else f"parse ({type(e).__name__})"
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
        rec["auto_flags"] = warns + flags
        good.append(rec)
    kept, dups = dedup(good)
    for rec, why in dups:
        rejected.append({"draft_id": rec["gen"]["draft_id"], "reasons": [why], "record": rec})
        reasons["near-duplicate"] += 1
    by_cat = collections.Counter(r["category"] for r in kept)
    targets = {cid: c["target"] for cid, c in ctx.cats.items()}
    summary = {
        "model": model_id,
        "raw_outputs": len(raw_rows),
        "kept": len(kept),
        "rejected": len(rejected),
        "flagged_for_reviewer": sum(1 for r in kept if r["auto_flags"]),
        "reject_reasons": dict(reasons.most_common()),
        "by_category": {cid: {"kept": by_cat.get(cid, 0), "target": t} for cid, t in sorted(targets.items())},
        "short_of_target": {cid: t - by_cat.get(cid, 0) for cid, t in sorted(targets.items()) if by_cat.get(cid, 0) < t},
    }
    return kept, rejected, summary
