#!/usr/bin/env python3
"""Fine-tuning prep (stdlib only, Python 3.9+). Run from anywhere; paths come from this file.

  python3 -I llm/finetune/prep.py split     # reviewed.jsonl -> llm/data/splits/app_help_v1/{train,test}.jsonl + README
  python3 -I llm/finetune/prep.py facts-split [--replace FIXED.jsonl] [--extra GAPS.jsonl]
                                            # app_help_v1 + the retrieved app facts in every system prompt
                                            # -> llm/data/splits/app_help_v2 (same ids; see simart_ft/facts_split.py)
  python3 -I llm/finetune/prep.py check     # train/test share no ids or near-duplicates; only approved/edited
  python3 -I llm/finetune/prep.py bundle    # -> llm/generation/dist/simart-finetune-bundle.zip (git-ignored)
  python3 -I llm/finetune/prep.py all       # split, facts-split (v2; v3 and v4 when their reviewed files exist),
                                            # check them all, bundle

The split is deterministic (fixed seed, records sorted by id): running it again on the same
reviewed.jsonl gives byte-identical files. The bundle holds only what the Kaggle notebook
needs: the split, system_prompts.json, the validator, the fine-tuning code and the app fact sheets
(llm/knowledge/*.md, minus the sections retrieve.py leaves out, for MODE = "RAG_EVAL"). Never gold.jsonl.
"""
import argparse
import json
import pathlib
import sys
import zipfile

FT_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(FT_DIR))

from simart_ft import FORBIDDEN_INPUTS, LLM_DIR, PROMPTS_FILE, SPLITS_DIR, TRAINABLE, VALIDATOR_FILE  # noqa: E402
from simart_ft.retrieve import export_sheets  # noqa: E402
from simart_ft.split import file_sha, leaks, make_split, read_jsonl, readme_text, write_jsonl  # noqa: E402

SPLIT_NAME = "app_help_v1"
FACTS_SPLIT_NAME = "app_help_v2"   # v1's records and sides with facts (the interim comparison)
# v3 (2026-12-15): v2 plus the reviewer's corrected reference answers (--replace) and the reviewed
# "facts don't cover it" conversations (--extra). Built by `all` when both files exist.
REVIEWED_SPLIT_NAME = "app_help_v3"
# v4 (2026-12-16): v3 plus the reviewed second "facts don't cover it" round (gaps2, parent-heavy). Built by `all`
# when its reviewed file exists; the earlier gaps records keep their train/test side (each file is split alone).
NEXT_SPLIT_NAME = "app_help_v4"
GAPS2_REVIEWED = LLM_DIR / "data" / "drafts" / "gaps2" / "reviewed.jsonl"
REF_FIXED = LLM_DIR / "data" / "drafts" / "full_v2" / "reference_fixed.jsonl"
GAPS_REVIEWED = LLM_DIR / "data" / "drafts" / "gaps" / "reviewed.jsonl"
BUNDLE_SPLITS = (SPLIT_NAME, FACTS_SPLIT_NAME, REVIEWED_SPLIT_NAME, NEXT_SPLIT_NAME)   # all go into the bundle; FACTS_SPLIT picks one
SEED = 20261215
TEST_FRACTION = 0.10
MIN_TEST_PER_CATEGORY = 3
SOURCE = LLM_DIR / "data" / "drafts" / "full_v2" / "reviewed.jsonl"
BUNDLE = LLM_DIR / "generation" / "dist" / "simart-finetune-bundle.zip"
REPO = LLM_DIR.parent


def split_dir(name=SPLIT_NAME):
    return SPLITS_DIR / name


def cmd_split(args):
    cfg = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
    train, test, report = make_split(args.source, cfg, args.seed, TEST_FRACTION, MIN_TEST_PER_CATEGORY)
    out = split_dir(args.name)
    out.mkdir(parents=True, exist_ok=True)
    write_jsonl(out / "train.jsonl", train)
    write_jsonl(out / "test.jsonl", test)
    report["source"] = str(pathlib.Path(args.source).resolve().relative_to(REPO)) \
        if pathlib.Path(args.source).resolve().is_relative_to(REPO) else pathlib.Path(args.source).name
    report["train_sha256"] = file_sha(out / "train.jsonl")
    report["test_sha256"] = file_sha(out / "test.jsonl")
    (out / "split.json").write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (out / "README.md").write_text(readme_text(report, args.name), encoding="utf-8")
    print(f"{out}: train {len(train)}, test {len(test)}, "
          f"{len(report['dropped_from_train_as_near_duplicates'])} dropped from train as near-duplicates")
    for c, v in report["by_category"].items():
        print(f"  {c:32} train {v['train']:4}  test {v['test']:3}")


def cmd_facts_split(args):
    from simart_ft.facts_split import make_facts_split, readme_text as facts_readme
    base = split_dir(args.base)
    train, test, report = make_facts_split(base, SEED, TEST_FRACTION, MIN_TEST_PER_CATEGORY,
                                           replace_path=args.replace, extra_path=args.extra)
    out = split_dir(args.facts_name)
    out.mkdir(parents=True, exist_ok=True)
    write_jsonl(out / "train.jsonl", train)
    write_jsonl(out / "test.jsonl", test)
    report["train_sha256"] = file_sha(out / "train.jsonl")
    report["test_sha256"] = file_sha(out / "test.jsonl")
    (out / "split.json").write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (out / "README.md").write_text(facts_readme(report, args.facts_name), encoding="utf-8")
    f = report["facts"]
    print(f"{out}: train {len(train)}, test {len(test)} (same ids as {args.base}: {report['same_ids_as_base']}); "
          f"fact block mean {f['mean_block_chars']} chars, max {f['max_block_chars']}; "
          f"'does NOT do' slot in {f['not_do_slot_used']} records; replaced {len(report['replaced'])}")


def check_split(name=SPLIT_NAME):
    """-> list of problems (empty = fine)."""
    out = split_dir(name)
    problems = []
    train, test = read_jsonl(out / "train.jsonl"), read_jsonl(out / "test.jsonl")
    for split, rows in (("train", train), ("test", test)):
        for r in rows:
            if (r.get("review") or {}).get("status") not in TRAINABLE:
                problems.append(f"{split}: {r['id']} has review status {(r.get('review') or {}).get('status')}")
            if r.get("split") != split:
                problems.append(f"{split}: {r['id']} says split {r.get('split')!r}")
            if str(r.get("source", "")).startswith("claude"):
                problems.append(f"{split}: {r['id']} is Claude-written")
        ids = [r["id"] for r in rows]
        if len(ids) != len(set(ids)):
            problems.append(f"{split}: duplicate ids")
    problems += [f"leak: train {a} ~ test {b} ({why})" for a, b, why in leaks(train, test)]
    cats = {r["category"] for r in train + test}
    for c in sorted(cats):
        n = sum(1 for r in test if r["category"] == c)
        if n < MIN_TEST_PER_CATEGORY:
            problems.append(f"test has only {n} record(s) of {c}")
    meta = json.loads((out / "split.json").read_text(encoding="utf-8"))
    if "facts" in meta:
        from simart_ft.facts_split import check_facts_records, retrieval_sha
        problems += check_facts_records(train + test)
        if meta["facts"]["retrieval_sha256"] != retrieval_sha():
            problems.append("retrieve.py or the fact sheets changed since this facts split was made "
                            "(run prep.py facts-split again)")
    if file_sha(out / "train.jsonl") != meta.get("train_sha256") or file_sha(out / "test.jsonl") != meta.get("test_sha256"):
        problems.append("train/test files differ from split.json (edited by hand? run prep.py split again)")
    return problems


def cmd_check(args):
    problems = check_split(args.name)
    for p in problems:
        print("PROBLEM:", p)
    if problems:
        sys.exit(1)
    print(f"{split_dir(args.name)}: no shared ids, no near-duplicates, only approved/edited records")


BUNDLE_FILES = [
    "llm/finetune/train_job.py",
    "llm/finetune/report.py",
    "llm/finetune/simart_ft/__init__.py",
    "llm/finetune/simart_ft/split.py",
    "llm/finetune/simart_ft/chat.py",
    "llm/finetune/simart_ft/evalcheck.py",
    "llm/finetune/simart_ft/jobctl.py",
    "llm/finetune/simart_ft/fake.py",
    "llm/finetune/simart_ft/retrieve.py",
    "llm/finetune/simart_ft/facts_split.py",
    "llm/scripts/validate_data.py",
    "llm/data/system_prompts.json",
]


def cmd_bundle(args):
    names = [n for n in BUNDLE_SPLITS if (split_dir(n) / "split.json").exists()]
    for n in names:
        problems = check_split(n)
        if problems:
            sys.exit(f"The split {n} has problems; fix them first:\n" + "\n".join(problems))
    files = BUNDLE_FILES + [f"llm/data/splits/{n}/{f}" for n in names
                            for f in ("train.jsonl", "test.jsonl", "split.json", "README.md")]
    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for rel in files:
            if pathlib.Path(rel).name in FORBIDDEN_INPUTS:
                sys.exit(f"refusing to bundle {rel}")
            src = REPO / rel
            info = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))   # fixed time: same input, same zip
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, src.read_bytes())
        # the app fact sheets for RAG_EVAL, without the sections retrieval leaves out (see retrieve.py)
        for fname, text in sorted(export_sheets().items()):
            info = zipfile.ZipInfo(f"llm/knowledge/{fname}", date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, text.encode("utf-8"))
    names = zipfile.ZipFile(out).namelist()
    assert not any(pathlib.Path(n).name in FORBIDDEN_INPUTS for n in names)
    print(f"wrote {out} ({len(names)} files, {out.stat().st_size / 1e6:.2f} MB). Upload it as a private Kaggle "
          "dataset (llm/notebooks/KAGGLE_GUIDE.md, fine-tuning part).")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, fn in (("split", cmd_split), ("facts-split", cmd_facts_split), ("check", cmd_check),
                     ("bundle", cmd_bundle), ("all", None)):
        p = sub.add_parser(name)
        p.add_argument("--name", default=SPLIT_NAME)
        if name in ("facts-split", "all"):
            p.add_argument("--base", default=SPLIT_NAME, help="the split whose records and sides are kept")
            p.add_argument("--facts-name", default=FACTS_SPLIT_NAME)
            p.add_argument("--replace", help="reviewed records replacing base records with the same id")
            p.add_argument("--extra", action="append",
                           help="new reviewed records (e.g. the reviewed 'facts don't cover it' drafts); repeatable")
        if name in ("split", "all"):
            p.add_argument("--source", default=str(SOURCE))
            p.add_argument("--seed", type=int, default=SEED)
        if name in ("bundle", "all"):
            p.add_argument("--out", default=str(BUNDLE))
        p.set_defaults(fn=fn)
    args = ap.parse_args()
    if args.cmd == "all":
        cmd_split(args)
        cmd_facts_split(args)
        names = [args.name, args.facts_name]
        if REF_FIXED.exists() and GAPS_REVIEWED.exists() and not (args.replace or args.extra):
            cmd_facts_split(argparse.Namespace(**dict(vars(args), facts_name=REVIEWED_SPLIT_NAME,
                                                      replace=str(REF_FIXED), extra=str(GAPS_REVIEWED))))
            names.append(REVIEWED_SPLIT_NAME)
            if GAPS2_REVIEWED.exists():
                cmd_facts_split(argparse.Namespace(**dict(vars(args), facts_name=NEXT_SPLIT_NAME, replace=str(REF_FIXED),
                                                          extra=[str(GAPS_REVIEWED), str(GAPS2_REVIEWED)])))
                names.append(NEXT_SPLIT_NAME)
        for n in names:
            args_n = argparse.Namespace(**dict(vars(args), name=n))
            cmd_check(args_n)
        cmd_bundle(args)
    else:
        args.fn(args)


if __name__ == "__main__":
    main()
