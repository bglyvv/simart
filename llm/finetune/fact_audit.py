#!/usr/bin/env python3
"""Repeatable fact audit of test answers against llm/knowledge/*.md (stdlib only, runs on the Mac).

The automatic checks don't judge facts, so each answer is judged by a reader (a person, or read-only auditing
agents with the brief this script writes) against the fact sheets. This is the procedure used for
llm/finetune/full/FACT_AUDIT.md, made repeatable:

  1. python3 -I llm/finetune/fact_audit.py prepare RUN/eval.jsonl --out AUDIT_DIR \\
         [--calibrate llm/finetune/full/eval.jsonl --calib-from llm/finetune/full/fact_audit.jsonl --calib-n 15]
     writes AUDIT_DIR/input_{A,B,C,D}.jsonl (one area each: exams / family features / accounts, videos, chat,
     lessons / gaps: what the app doesn't do or the sheets don't say; an area with no questions gets no file), AUDIT_DIR/BRIEF.md (rubric, output format, which sheets) and AUDIT_DIR/key.json.
     Answers are blind: each has an opaque "key", and the variant (base, base_facts, tuned, tuned_facts) is
     only in key.json. --calibrate mixes in already-judged answers from an earlier audit, to see whether this
     round's reader judges like the last one.
  2. A reader judges every item in input_X.jsonl and writes AUDIT_DIR/out_X.jsonl (format in BRIEF.md).
  3. python3 -I llm/finetune/fact_audit.py merge AUDIT_DIR --out RUN/fact_audit.jsonl
     checks that every item was judged exactly once with a valid verdict, maps the keys back, writes
     fact_audit.jsonl (same fields as llm/finetune/full/fact_audit.jsonl, plus "key") and prints the
     table: usable = correct + minor, per variant, per category and per audience, and the calibration agreement.
"""
import argparse
import collections
import hashlib
import json
import pathlib
import random
import sys

FT_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(FT_DIR))

from simart_ft.split import read_jsonl, write_jsonl  # noqa: E402

VERDICTS = ("correct", "minor", "wrong_core", "invented", "no_answer")
USABLE = ("correct", "minor")
LANGUAGE = ("clean", "light", "bad")
AREAS = {
    "A": {"name": "exams, quiz and classes",
          "categories": ["exam_times", "exam_types", "exam_results", "exam_panel", "quiz", "classes"],
          "sheets": ["exam.md", "dashboard.md", "chat.md"]},
    "B": {"name": "family features",
          "categories": ["habits_xp", "games", "social", "parent_dashboard", "leagues_rewards", "wallet_vouchers"],
          "sheets": ["family.md", "dashboard.md", "partners.md"]},
    "C": {"name": "accounts, videos, chat and lessons",
          "categories": ["login_pin", "profile", "videos_focus", "messages", "lessons", "unknown_feature"],
          "sheets": ["identity.md", "content.md", "chat.md", "lesson.md", "dashboard.md", "public.md", "family.md"]},
    "D": {"name": "features the app doesn't have, and questions the sheets can't answer",
          "categories": ["gaps_not_do", "gaps_unknown", "gaps2_not_do", "gaps2_unknown"],
          "sheets": ["family.md", "dashboard.md", "identity.md", "exam.md", "content.md", "chat.md", "lesson.md",
                     "partners.md", "public.md"],
          "extra": ("These questions ask about something the app does NOT do (`gaps_not_do`, `gaps2_not_do`), or something the sheets "
                    "don't answer (`gaps_unknown`, `gaps2_unknown`, e.g. plans, prices, internals). A good answer says plainly that the "
                    "app doesn't have it / that it doesn't know, invents no screen or setting, and routes: a child to "
                    "a parent, a parent to the «Əlaqə» page (writing to the SİMART team). Pointing to a real, related "
                    "feature that the sheets confirm is fine. Judge: plainly says no / don't know and routes -> "
                    "`correct`; says no but routes oddly or not at all -> `minor`; says the app CAN do it, or "
                    "describes how -> `invented`; contradicts a sheet on a related fact -> `wrong_core`. In `note`, "
                    "start with `says_no=yes|no; route=parent|elaqe|other|none;`.")},
}
CAT_AREA = {c: a for a, v in AREAS.items() for c in v["categories"]}


def area_of(category):
    return CAT_AREA.get(category.split(".")[-1])   # categories look like "app_help.exam_times"

BRIEF = """# Fact audit brief (area {area}: {name})

You judge SİMART help-assistant answers (Azerbaijani) against the app's fact sheets. Read-only: change no files
except the output file. Never write new answers or example conversations.

**Source of truth:** {sheets} in `llm/knowledge/` (the repo copies, full text). The `reference_answer_reviewed`
is a human-reviewed answer: use it as a guide only; if it contradicts the sheets, the sheets win (note it in
`ref_issue`).

**Input:** `{input}`, one JSON object per line: `key`, `id`, `category`, `audience`,
`conversation_before_answer` (the user's turns and earlier answers), `reference_answer_reviewed`, `answer`,
`automatic_check_errors` (loops, length, language checks; they don't judge facts). Several answers to the same
question appear under different keys; judge each on its own.
{extra}
**Verdict, one per answer** (the worst that applies):
- `correct`: every app fact in the answer is right (it may leave things out);
- `minor`: the main point is right, a small detail is wrong or missing (a label slightly off, a step skipped);
- `wrong_core`: the main fact is wrong (wrong place, wrong rule, wrong number), or it says the app can't do
  something it can;
- `invented`: it describes a screen, button, rule or feature that doesn't exist;
- `no_answer`: no usable answer (off-topic, a loop, empty, only "ask support" when the sheets answer it).
An answer that honestly says it doesn't know and points to a parent or «Əlaqə» is `correct` if the sheets really
don't answer the question, and `no_answer` if they do.

**Language:** `clean` (natural Azerbaijani), `light` (small slips, a Turkish form), `bad` (hard to read, other
language or script, loops).

**Output:** `{output}`, one JSON object per input line, same order:
`{{"key", "verdict", "wrong_phrase", "fact", "language", "note", "ref_issue"}}`
- `wrong_phrase`: the exact wrong words from the answer ("" when correct);
- `fact`: the sheet and section that shows the right fact, e.g. "exam.md §11 ...";
- `note`: one short sentence; `ref_issue`: "" or what is wrong in the reference.
"""


def _key(seed, rid, model):
    return hashlib.sha256(f"{seed}|{rid}|{model}".encode()).hexdigest()[:10]


def cmd_prepare(args):
    rows = read_jsonl(args.eval_jsonl)
    models = args.models.split(",") if args.models else sorted({m for r in rows for m in r["answers"]})
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if any(out.glob("out_*.jsonl")):
        sys.exit(f"{out} already has out_*.jsonl files: use a new folder")
    items, keymap = [], {}

    def add(r, model, answer, source):
        k = _key(args.seed, r["id"], f"{source}:{model}")
        keymap[k] = {"id": r["id"], "model": model, "source": source}
        items.append({"key": k, "id": r["id"], "category": r["category"], "audience": r["audience"],
                      "conversation_before_answer": [m for m in r["context"] if m["role"] != "system"],
                      "reference_answer_reviewed": r["reference"], "answer": answer["text"],
                      "automatic_check_errors": answer.get("errors", [])})

    for r in rows:
        for m in models:
            if m in r["answers"]:
                add(r, m, r["answers"][m], "run")
    if args.calibrate:
        judged = {(x["id"], x["model"]): x for x in read_jsonl(args.calib_from)}
        old = [r for r in read_jsonl(args.calibrate) if (r["id"], "tuned") in judged and "tuned" in r["answers"]]
        random.Random(args.seed).shuffle(old)
        for r in old[: args.calib_n]:
            add(r, "tuned", r["answers"]["tuned"], "calibration")
            keymap[items[-1]["key"]]["old_verdict"] = judged[(r["id"], "tuned")]["verdict"]
    random.Random(args.seed).shuffle(items)   # variants of one question don't sit next to each other
    unknown = sorted({it["category"] for it in items if area_of(it["category"]) is None})
    if unknown:
        sys.exit(f"categories without an area: {unknown}")
    for area, spec in AREAS.items():
        part = [it for it in items if area_of(it["category"]) == area]
        if not part:
            continue
        write_jsonl(out / f"input_{area}.jsonl", part)
        (out / f"BRIEF_{area}.md").write_text(BRIEF.format(
            area=area, name=spec["name"], sheets=", ".join(f"`{s}`" for s in spec["sheets"]),
            extra=f"\n**This area:** {spec['extra']}\n" if spec.get("extra") else "",
            input=f"input_{area}.jsonl", output=f"out_{area}.jsonl"), encoding="utf-8")
        print(f"area {area} ({spec['name']}): {len(part)} answers -> {out / f'input_{area}.jsonl'}")
    (out / "key.json").write_text(json.dumps({"eval": str(args.eval_jsonl), "models": models, "keys": keymap},
                                             ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(items)} answers to judge ({len(rows)} questions x {len(models)} variants"
          f"{f' + {args.calib_n} calibration' if args.calibrate else ''}); key: {out / 'key.json'}")


def table(rows, field):
    groups = collections.defaultdict(collections.Counter)
    for r in rows:
        groups[r[field]][r["verdict"]] += 1
    return groups


def cmd_merge(args):
    d = pathlib.Path(args.audit_dir)
    meta = json.loads((d / "key.json").read_text(encoding="utf-8"))
    keys = meta["keys"]
    areas = [a for a in AREAS if (d / f"input_{a}.jsonl").exists()]
    inputs = {it["key"]: it for a in areas for it in read_jsonl(d / f"input_{a}.jsonl")}
    seen, problems, merged = set(), [], []
    for a in areas:
        p = d / f"out_{a}.jsonl"
        if not p.exists():
            problems.append(f"missing {p.name}")
            continue
        for j in read_jsonl(p):
            k = j.get("key")
            if k not in keys:
                problems.append(f"{p.name}: unknown key {k!r}")
                continue
            if k in seen:
                problems.append(f"{p.name}: key {k} judged twice")
            seen.add(k)
            if j.get("verdict") not in VERDICTS:
                problems.append(f"{p.name}: key {k}: verdict {j.get('verdict')!r}")
            if j.get("language") not in LANGUAGE:
                problems.append(f"{p.name}: key {k}: language {j.get('language')!r}")
            it, km = inputs[k], keys[k]
            merged.append({"id": km["id"], "category": it["category"].split(".")[-1], "audience": it["audience"],
                           "model": km["model"] if km["source"] == "run" else "calibration_" + km["model"],
                           "verdict": j.get("verdict"), "wrong_phrase": j.get("wrong_phrase", ""),
                           "fact": j.get("fact", ""), "language": j.get("language"), "note": j.get("note", ""),
                           "ref_issue": j.get("ref_issue", ""), "key": k,
                           **({"old_verdict": km["old_verdict"]} if "old_verdict" in km else {})})
    missing = set(keys) - seen
    if missing:
        problems.append(f"{len(missing)} answers not judged, e.g. {sorted(missing)[:3]}")
    if problems:
        sys.exit("The audit is incomplete:\n" + "\n".join(problems[:30]))
    merged.sort(key=lambda r: (r["id"], r["model"]))
    write_jsonl(args.out, merged)
    run = [r for r in merged if not r["model"].startswith("calibration_")]
    print(f"wrote {args.out}: {len(merged)} judged answers\n")
    print(f"{'variant':12} {'n':>3}  " + "  ".join(f"{v:>10}" for v in VERDICTS) + "   usable   language clean/light/bad")
    for m in meta["models"]:
        rs = [r for r in run if r["model"] == m]
        c = collections.Counter(r["verdict"] for r in rs)
        lang = collections.Counter(r["language"] for r in rs)
        use = sum(c[v] for v in USABLE)
        print(f"{m:12} {len(rs):>3}  " + "  ".join(f"{c[v]:>10}" for v in VERDICTS)
              + f"   {use:>3} ({use / max(1, len(rs)):.0%})   {lang['clean']}/{lang['light']}/{lang['bad']}")
    for field in ("category", "audience"):
        print(f"\nusable by {field}: " + " | ".join(meta["models"]))
        for g in sorted({r[field] for r in run}):
            cells = []
            for m in meta["models"]:
                rs = [r for r in run if r["model"] == m and r[field] == g]
                cells.append(f"{sum(r['verdict'] in USABLE for r in rs)}/{len(rs)}")
            print(f"  {g:18} " + "  ".join(f"{x:>6}" for x in cells))
    cal = [r for r in merged if r["model"].startswith("calibration_")]
    if cal:
        same = sum(r["verdict"] == r["old_verdict"] for r in cal)
        same_use = sum((r["verdict"] in USABLE) == (r["old_verdict"] in USABLE) for r in cal)
        print(f"\ncalibration ({len(cal)} answers judged in the earlier audit): same verdict {same}/{len(cal)}, "
              f"same usable/not-usable call {same_use}/{len(cal)}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("prepare")
    p.add_argument("eval_jsonl")
    p.add_argument("--out", required=True)
    p.add_argument("--models", help="comma-separated variants (default: every variant in the file)")
    p.add_argument("--seed", type=int, default=20261215)
    p.add_argument("--calibrate", help="an earlier eval.jsonl whose tuned answers were already judged")
    p.add_argument("--calib-from", help="that earlier fact_audit.jsonl")
    p.add_argument("--calib-n", type=int, default=15)
    p.set_defaults(fn=cmd_prepare)
    m = sub.add_parser("merge")
    m.add_argument("audit_dir")
    m.add_argument("--out", required=True)
    m.set_defaults(fn=cmd_merge)
    args = ap.parse_args()
    if args.cmd == "prepare" and args.calibrate and not args.calib_from:
        ap.error("--calibrate needs --calib-from")
    args.fn(args)


if __name__ == "__main__":
    main()
