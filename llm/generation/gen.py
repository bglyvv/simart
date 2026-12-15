#!/usr/bin/env python3
"""Command line for the SİMART draft-data pipeline (stdlib only, Python 3.9+).

Run from anywhere; paths are resolved from this file.

  python3 -I llm/generation/gen.py plan                     # counts per category, facts sizes
  python3 -I llm/generation/gen.py show-prompt app_help.games-00003
  python3 -I llm/generation/gen.py bundle                   # zip for the Kaggle dataset
  python3 -I llm/generation/gen.py postprocess raw.jsonl --out DIR --model Qwen/Qwen3-32B-AWQ
  python3 -I llm/generation/gen.py recheck drafts.jsonl --out NEW_DIR [--tasks app_help] [--soft term,spelling]   # re-run the checks
  python3 -I llm/generation/gen.py export-review drafts.jsonl --out review.csv [--xlsx review.xlsx]
  python3 -I llm/generation/gen.py merge-review review.csv drafts.jsonl --out reviewed.jsonl
  python3 -I llm/generation/gen.py apply-corrections REVIEWED.xlsx drafts.jsonl --out APPLIED.xlsx [--needs NEEDS.xlsx] [--reviewer R1]

Generation itself runs on Kaggle (llm/notebooks/draft_data.ipynb), never here.
"""
import argparse
import collections
import json
import pathlib
import re
import sys
import zipfile

CLAUDE_RECORD_RE = re.compile(r'"source"\s*:\s*"claude_authored"')

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from simart_gen import FORBIDDEN_INPUTS, GEN_DIR, LLM_DIR  # noqa: E402
from simart_gen.plan import load_specs, plan_all  # noqa: E402
from simart_gen.prompts import PromptContext, build_messages  # noqa: E402
from simart_gen.post import FactGuard, postprocess, validate, validator  # noqa: E402
from simart_gen.review import COLUMNS, export_rows, merge, read_sheet, write_csv, write_xlsx  # noqa: E402
from simart_gen.run import read_jsonl, write_jsonl  # noqa: E402


def setup():
    common, cats = load_specs()
    return common, cats, PromptContext(common, cats), plan_all(common, cats)


def cmd_plan(args):
    common, cats, ctx, drafts = setup()
    per = collections.Counter(d["category"] for d in drafts)
    by_task = collections.Counter()
    print(f"{'category':34} {'target':>6} {'drafts':>6}  facts chars per pack")
    for c in cats:
        sizes = []
        npacks = 1 + len(c.get("packs", []))
        for p in range(npacks):
            head, _ = ctx.head(c["id"], p)
            sizes.append(len(head))
        by_task[c["task"]] += per[c["id"]]
        print(f"{c['id']:34} {c['target']:>6} {per[c['id']]:>6}  {sizes}")
    print(f"total: {sum(c['target'] for c in cats)} targets, {len(drafts)} drafts planned "
          f"(x{common['overgenerate']}); by task {dict(by_task)}")
    aud = collections.Counter(d["audience"] for d in drafts)
    lang = collections.Counter(d["input_language"] for d in drafts)
    turns = collections.Counter(d["n_user_turns"] for d in drafts)
    print("audiences", dict(aud))
    print("input languages", dict(lang))
    print("user turns", dict(turns))


def cmd_show(args):
    _, _, ctx, drafts = setup()
    d = next((x for x in drafts if x["draft_id"] == args.draft_id), None)
    if d is None:
        sys.exit(f"no draft {args.draft_id}")
    msgs, refs = build_messages(d, ctx)
    print(json.dumps(d, ensure_ascii=False, indent=1))
    for m in msgs:
        print(f"\n===== {m['role']} =====\n{m['content']}")
    print("\nfacts refs:", refs)


def cmd_bundle(args):
    out = pathlib.Path(args.out)
    include = [GEN_DIR, LLM_DIR / "knowledge", LLM_DIR / "data" / "system_prompts.json",
               LLM_DIR / "data" / "SAFETY.md", LLM_DIR / "scripts" / "validate_data.py"]
    root = LLM_DIR.parent
    n = 0
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for base in include:
            files = [base] if base.is_file() else sorted(p for p in base.rglob("*") if p.is_file())
            for p in files:
                rel = p.relative_to(root)
                if "__pycache__" in rel.parts or "dist" in rel.parts or p.suffix not in (".py", ".json", ".md"):
                    continue
                if p.name in FORBIDDEN_INPUTS or CLAUDE_RECORD_RE.search(p.read_text(encoding="utf-8")):
                    sys.exit(f"refusing to bundle {rel}: contains Claude-written records")
                z.write(p, str(rel))
                n += 1
    print(f"wrote {out} ({n} files). Upload it as a private Kaggle dataset (see llm/notebooks/KAGGLE_GUIDE.md).")


def cmd_postprocess(args):
    common, cats, ctx, drafts = setup()
    rows = read_jsonl(args.raw)
    kept, rejected, summary = postprocess(rows, {d["draft_id"]: d for d in drafts}, ctx, args.model)
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    write_jsonl(str(out / "drafts.jsonl"), kept)
    write_jsonl(str(out / "rejected.jsonl"), rejected)
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: summary[k] for k in ("raw_outputs", "kept", "rejected", "flagged_for_reviewer")}))


def cmd_recheck(args):
    """Applies the current checks to an earlier drafts.jsonl and writes the result to a NEW folder."""
    from simart_gen.post import recheck
    common, cats, ctx, drafts = setup()
    out = pathlib.Path(args.out)
    if out.resolve() == pathlib.Path(args.drafts).resolve().parent:
        sys.exit("--out must be a new folder: the earlier output is never overwritten")
    tasks = tuple(args.tasks.split(",")) if args.tasks else None
    soft = tuple(x for x in args.soft.split(",") if x)
    kept, rejected, summary = recheck(read_jsonl(args.drafts), {d["draft_id"]: d for d in drafts}, ctx, tasks, soft)
    out.mkdir(parents=True, exist_ok=True)
    write_jsonl(str(out / "drafts.jsonl"), kept)
    write_jsonl(str(out / "rejected.jsonl"), rejected)
    summary["source"] = str(args.drafts)
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    rows = export_rows(kept)
    write_csv(str(out / "review.csv"), rows)
    xlsx = write_xlsx(str(out / "review.xlsx"), rows)
    print(json.dumps({k: summary[k] for k in ("input_records", "kept", "rejected", "flagged_for_reviewer")}))
    print("review.xlsx written" if xlsx else "openpyxl not installed: review.csv only")


def cmd_export(args):
    rows = export_rows(read_jsonl(args.drafts))
    write_csv(args.out, rows)
    print(f"wrote {args.out} ({len(rows)} rows)")
    if args.xlsx:
        print(f"wrote {args.xlsx}" if write_xlsx(args.xlsx, rows) else "openpyxl not installed: no .xlsx written")


def cmd_merge(args):
    common, cats, ctx, _ = setup()
    try:
        sheet = read_sheet(args.review)
    except ValueError as e:
        sys.exit(str(e))
    guard = FactGuard()
    recs, report = merge(read_jsonl(args.drafts), sheet, lambda r: validate(r, ctx),
                         guard_fn=guard.check, sha_fn=validator().turns_sha)
    write_jsonl(args.out, recs)
    print(json.dumps(report, ensure_ascii=False, indent=1))
    if report["duplicate_ids"]:
        print("Duplicate ids in the sheet: only the first row of each was used.")
    if report["approve_with_correction"]:
        print("Some rows say 'approve' but have a correction: the correction was ignored. Use 'edit' to apply it.")
    if report["edit_unchanged"]:
        print("Some 'edit' rows had no change: recorded as approved.")
    if report["edit_errors"]:
        print("Some corrections break a rule (status needs_edit): fix them in the sheet and merge again.")


APPLIED_COLUMNS = COLUMNS + ["apply_status", "apply_reason"]
NEEDS_COLUMNS = ["id", "category", "conversation", "instruction", "reason", "correction"]


def cmd_apply(args):
    """Short correction instructions ("old" → "new", "old" sil, T<n>:, a bare full answer) become full
    corrected conversations, using only the reviewer's quoted words. A row is applied only if every
    piece applies; otherwise the instruction stays and the row is listed for full-text rewriting."""
    from simart_gen.corrections import NotApplied, apply_instruction, parse_instruction
    from simart_gen.review import USER_MARK, ASSISTANT_MARK, norm_decision, DECISIONS
    if pathlib.Path(args.out).resolve() == pathlib.Path(args.reviewed).resolve():
        sys.exit("--out must be a new file: the reviewer's sheet is never overwritten")
    recs = {r["id"]: r for r in read_jsonl(args.drafts)}
    try:
        sheet = read_sheet(args.reviewed)
    except ValueError as e:
        sys.exit(str(e))
    out, needs, counts, reasons = [], [], collections.Counter(), collections.Counter()
    for row in sheet:
        rid = (row.get("id") or "").strip()
        if not rid:
            continue
        r = {k: row.get(k, "") for k in COLUMNS}
        r["reviewer"] = (row.get("reviewer") or "").strip() or args.reviewer
        r["apply_status"] = r["apply_reason"] = ""
        status = DECISIONS.get(norm_decision(row.get("decision")))
        instruction = row.get("correction") or ""
        rec = recs.get(rid)
        if status == "edited" and rec is None:
            r["apply_status"], r["apply_reason"] = "needs_full_text", "id not in the drafts file"
        elif status == "edited" and instruction.strip():
            turns = rec["messages"][1:]
            try:
                new = apply_instruction(turns, instruction)
                mark = USER_MARK[rec["audience"]]
                r["correction"] = "\n\n".join(f"[{mark if t['role'] == 'user' else ASSISTANT_MARK}]\n{t['content']}"
                                               for t in new)
                r["apply_status"] = "applied"
                fulls = [p for p in parse_instruction(instruction) if p["kind"] == "full"]
                short = [p for p in fulls if len(p["news"][0]) < 0.4 * min(len(t["content"]) for t in turns
                                                                         if t["role"] == "assistant")]
                if short:
                    r["apply_reason"] = "full answer is much shorter than the draft's: check it was meant as the whole answer"
            except NotApplied as e:
                r["apply_status"], r["apply_reason"] = "needs_full_text", str(e)
        elif status == "edited":
            r["apply_status"], r["apply_reason"] = "needs_full_text", "edit without a correction"
        if r["apply_status"]:
            counts[r["apply_status"]] += 1
        if r["apply_status"] == "needs_full_text":
            reasons[re.sub(r'(: ).*|\d+', lambda m: "N" if m.group(0).isdigit() else "", r["apply_reason"])] += 1
            needs.append({"id": rid, "category": r["category"], "conversation": r["conversation"],
                          "instruction": instruction, "reason": r["apply_reason"], "correction": ""})
        out.append(r)
    widths = {"apply_status": 16, "apply_reason": 40}
    if not write_xlsx(args.out, out, APPLIED_COLUMNS, dict(widths, **{
            "id": 30, "category": 26, "audience": 12, "input_language": 10, "auto_flags": 45, "generator_note": 30,
            "conversation": 90, "decision": 12, "correction": 90, "comment": 30, "reviewer": 9})):
        sys.exit("openpyxl is needed for apply-corrections")
    needs_path = args.needs or str(pathlib.Path(args.out).with_name("needs_full_text.xlsx"))
    write_xlsx(needs_path, needs, NEEDS_COLUMNS, {"id": 30, "category": 26, "conversation": 90, "instruction": 60,
                                                  "reason": 40, "correction": 90})
    print(json.dumps({"rows": len(out), **counts, "needs_full_text_reasons": dict(reasons.most_common())},
                     ensure_ascii=False, indent=1))
    print(f"wrote {args.out} and {needs_path} ({len(needs)} rows)")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("plan").set_defaults(fn=cmd_plan)
    p = sub.add_parser("show-prompt")
    p.add_argument("draft_id")
    p.set_defaults(fn=cmd_show)
    p = sub.add_parser("bundle")
    p.add_argument("--out", default=str(GEN_DIR / "dist" / "simart-gen-bundle.zip"))
    p.set_defaults(fn=cmd_bundle)
    p = sub.add_parser("postprocess")
    p.add_argument("raw")
    p.add_argument("--out", required=True)
    p.add_argument("--model", required=True)
    p.set_defaults(fn=cmd_postprocess)
    p = sub.add_parser("recheck")
    p.add_argument("drafts")
    p.add_argument("--out", required=True)
    p.add_argument("--tasks", default="", help="e.g. app_help (targets counted for these tasks only)")
    p.add_argument("--soft", default="", help="check kinds flagged instead of rejected for this batch: term,spelling")
    p.set_defaults(fn=cmd_recheck)
    p = sub.add_parser("export-review")
    p.add_argument("drafts")
    p.add_argument("--out", required=True)
    p.add_argument("--xlsx")
    p.set_defaults(fn=cmd_export)
    p = sub.add_parser("merge-review")
    p.add_argument("review")
    p.add_argument("drafts")
    p.add_argument("--out", required=True)
    p.set_defaults(fn=cmd_merge)
    p = sub.add_parser("apply-corrections")
    p.add_argument("reviewed")
    p.add_argument("drafts")
    p.add_argument("--out", required=True)
    p.add_argument("--needs", help="sheet of edit rows still needing full text (default: needs_full_text.xlsx next to --out)")
    p.add_argument("--reviewer", default="R1", help="used where the sheet's reviewer cell is empty")
    p.set_defaults(fn=cmd_apply)
    args = ap.parse_args()
    if args.cmd == "bundle":
        pathlib.Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    args.fn(args)


if __name__ == "__main__":
    main()
