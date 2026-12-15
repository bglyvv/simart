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
from simart_gen.review import export_rows, merge, read_sheet, write_csv, write_xlsx  # noqa: E402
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
    args = ap.parse_args()
    if args.cmd == "bundle":
        pathlib.Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    args.fn(args)


if __name__ == "__main__":
    main()
