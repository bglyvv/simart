#!/usr/bin/env python3
"""Builds the run's results from the job's files (stdlib only; runs in the notebook kernel or on a Mac).

  python3 -I llm/finetune/report.py --run DIR --test llm/data/splits/app_help_v1/test.jsonl
  python3 -I llm/finetune/report.py rescore DOWNLOADED/eval.jsonl --out DIR
  python3 -I llm/finetune/report.py merge-answers NEW_RUN OLD_RUN --tags base_facts --test SPLIT/test.jsonl --out DIR

merge-answers: adds answer variants from an earlier run (e.g. base_facts, so a rerun needn't make them again) to a
run's eval.jsonl, after checking they are comparable: same model, split, generation settings and test questions
(context, reference and fact sections, against the split's test file too), and no retrieval differences.
Writes DIR/eval.jsonl, summary.json (with "answers_merged_from") and compare.html; the downloads stay as they were.

rescore: re-checks the answers of a downloaded eval.jsonl with the current checks (e.g. a check added after
the run) and writes DIR/eval.jsonl, DIR/summary.json and DIR/compare.html. No GPU, no test file needed: the
questions and reference answers are in eval.jsonl. If the run's summary.json sits next to it, its training
numbers are kept and its old pass rates are shown as "pass_rates_at_run".

Reads DIR/answers.jsonl, DIR/loss.jsonl, DIR/status.json (written by train_job.py) and writes
  DIR/eval.jsonl      one row per test question: reference + each model's answer + its check results
  DIR/summary.json    pass rates per model, error kinds, train-loss curve, eval loss, timings, settings
  DIR/compare.html    question, reference, base and tuned answers side by side, with check failures
                      (RAG_EVAL runs: four answers, base / base_facts / tuned / tuned_facts; FACTS runs on
                      app_help_v2: tuned_facts and tuned (no facts, the control); with the fact sections each
                      *_facts answer was given, from DIR/retrieval.jsonl)
Missing answers (a stopped or crashed run) are reported as such; whatever exists is still written.
"""
import argparse
import json
import os
import pathlib
import sys

FT_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(FT_DIR))

from simart_ft.chat import eval_items  # noqa: E402
from simart_ft.evalcheck import check_answer, compare_html, summarize  # noqa: E402
from simart_ft.split import read_jsonl  # noqa: E402

MODELS = ("base", "base_facts", "tuned", "tuned_facts")   # *_facts: RAG_EVAL mode, fact sections in the prompt


def _read(path):
    return read_jsonl(path) if os.path.exists(path) else []


def build(run_dir, test_path, settings=None):
    run = pathlib.Path(run_dir)
    test = read_jsonl(test_path)
    items = {it["id"]: it for it in eval_items(test)}
    rag = {r["id"]: r["rag"] for r in test if r.get("rag")}
    if rag:   # a facts split: questions are shown (and checked) with the plain system prompt
        from simart_ft.facts_split import strip_facts
        for i, it in items.items():
            it["context"] = strip_facts(it["context"], rag[i])
    answers = _read(run / "answers.jsonl")
    status = json.loads((run / "status.json").read_text()) if (run / "status.json").exists() else {}
    retrieved = {x["id"]: x for x in _read(run / "retrieval.jsonl")}
    by_id = {}
    for a in answers:
        it = items.get(a["id"])
        if it is None:
            continue
        row = by_id.setdefault(a["id"], {"id": it["id"], "category": it["category"], "audience": it["audience"],
                                         "context": it["context"], "reference": it["reference"], "answers": {}})
        if a["id"] in retrieved:
            row["facts_sections"] = retrieved[a["id"]]["sections"]
        errs, warns = check_answer(it, a["text"], it["context"][0]["content"], a.get("finish_reason"))
        row["answers"][a["model"]] = {"text": a["text"], "finish_reason": a.get("finish_reason"),
                                      "seconds": a.get("seconds"), "errors": errs, "warnings": warns}
    rows = [by_id[k] for k in sorted(by_id)]
    models = [m for m in MODELS if any(m in r["answers"] for r in rows)]
    # reference answers through the same checks: how strict the checks are on reviewed text
    ref_pass = sum(1 for r in rows if not check_answer(items[r["id"]], r["reference"],
                                                        r["context"][0]["content"])[0])
    loss = _read(run / "loss.jsonl")
    summ = {
        "run_ok": status.get("ok"), "stage": status.get("stage"), "error": status.get("error"),
        "model_id": status.get("model_id"), "mode": status.get("mode"), "settings": settings or {},
        "versions": status.get("versions"), "gpu": status.get("gpu"), "generation": status.get("generation"),
        "questions": len(rows), "test_items": len(items),
        "pass_rates": summarize(rows, models),
        "reference_pass": {"passed": ref_pass, "of": len(rows)},
        "train_loss": [[x["step"], x["loss"]] for x in loss if "loss" in x],
        "eval_loss": [[x["step"], x["eval_loss"]] for x in loss if "eval_loss" in x],
        "final_eval_loss": status.get("eval_loss"),
        "train_examples": status.get("train_examples"), "val_examples": status.get("val_examples"),
        "max_len": status.get("max_len"), "lengths": status.get("lengths"),
        "dropped_too_long": status.get("dropped_too_long"),
        "train_stopped_early": status.get("train_stopped_early", False),
        "eval_truncated": status.get("eval_truncated"),
        "timings_s": status.get("timings"),
        "retrieval": status.get("retrieval"), "prompt_tokens": status.get("prompt_tokens"),
        "retrieval_check": status.get("retrieval_check"), "facts_split": bool(rag),
        "adapter": status.get("adapter"), "preflight": status.get("preflight"),
    }
    with open(run / "eval.jsonl", "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps({k: v for k, v in r.items()}, ensure_ascii=False) + "\n")
    (run / "summary.json").write_text(json.dumps(summ, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    title = f"SİMART fine-tune: {summ['model_id']} ({summ['mode']}), test answers"
    (run / "compare.html").write_text(compare_html(rows, models, summ["pass_rates"], title), encoding="utf-8")
    return summ


def rescore(eval_path, out_dir):
    """Re-checks every answer of an eval.jsonl; returns the new summary."""
    src = pathlib.Path(eval_path)
    rows = read_jsonl(src)
    for r in rows:
        item = {"category": r["category"], "audience": r["audience"], "context": r["context"]}
        for a in r["answers"].values():
            a["errors"], a["warnings"] = check_answer(item, a["text"], r["context"][0]["content"], a.get("finish_reason"))
    models = [m for m in MODELS if any(m in r["answers"] for r in rows)]
    models += sorted({m for r in rows for m in r["answers"]} - set(models))
    old_path = src.parent / "summary.json"
    old = json.loads(old_path.read_text(encoding="utf-8")) if old_path.exists() else {}
    summ = dict(old)
    summ["pass_rates_at_run"] = old.get("pass_rates")
    summ["pass_rates"] = summarize(rows, models)
    summ["reference_pass"] = {"passed": sum(1 for r in rows if not check_answer(
        {"category": r["category"], "audience": r["audience"], "context": r["context"]}, r["reference"],
        r["context"][0]["content"])[0]), "of": len(rows)}
    summ["questions"] = len(rows)
    summ["rescored_from"] = str(src)
    out = pathlib.Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    if out.resolve() == src.parent.resolve():
        raise SystemExit("--out must be another folder: the downloaded run stays as it was")
    with open(out / "eval.jsonl", "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    (out / "summary.json").write_text(json.dumps(summ, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    title = f"SİMART fine-tune: {summ.get('model_id')} ({summ.get('mode')}), test answers, re-checked"
    (out / "compare.html").write_text(compare_html(rows, models, summ["pass_rates"], title), encoding="utf-8")
    return summ


COMPARABLE_KEYS = ("model_id", "generation")
COMPARABLE_SETTINGS = ("split", "max_new_tokens", "repetition_penalty", "no_repeat_ngram_size", "seed")


def merge_answers(new_dir, old_dir, tags, test_path, out_dir):
    """Returns the new summary; raises SystemExit naming the first difference that makes them not comparable."""
    from simart_ft.facts_split import strip_facts
    new_dir, old_dir, out = pathlib.Path(new_dir), pathlib.Path(old_dir), pathlib.Path(out_dir)
    if out.resolve() in (new_dir.resolve(), old_dir.resolve()):
        raise SystemExit("--out must be another folder: the downloaded runs stay as they were")
    ns, os_ = (json.loads((d / "summary.json").read_text(encoding="utf-8")) for d in (new_dir, old_dir))
    nrows, orows = read_jsonl(new_dir / "eval.jsonl"), read_jsonl(old_dir / "eval.jsonl")
    problems = []
    for k in COMPARABLE_KEYS:
        if ns.get(k) != os_.get(k):
            problems.append(f"{k}: {ns.get(k)!r} vs {os_.get(k)!r}")
    for k in COMPARABLE_SETTINGS:
        if (ns.get("settings") or {}).get(k) != (os_.get("settings") or {}).get(k):
            problems.append(f"settings.{k}: {(ns.get('settings') or {}).get(k)!r} vs {(os_.get('settings') or {}).get(k)!r}")
    for name, sm in (("new", ns), ("old", os_)):
        rc = sm.get("retrieval_check") or {}
        if rc.get("different"):
            problems.append(f"{name} run: retrieval differed from the split for {rc['different']} questions")
    test = {r["id"]: r for r in read_jsonl(test_path)}
    olds = {r["id"]: r for r in orows}
    for tag in tags:
        have = {i for i, r in olds.items() if tag in r["answers"]}
        if have != set(test):
            problems.append(f"{tag}: the old run answered {len(have)} of the {len(test)} test questions")
        if any(tag in r["answers"] for r in nrows):
            problems.append(f"{tag}: the new run already has these answers")
    for r in nrows:
        o, t = olds.get(r["id"]), test.get(r["id"])
        if o is None or t is None:
            problems.append(f"{r['id']}: not in the old run or the test file")
            continue
        plain = strip_facts(t["messages"], t["rag"]) if t.get("rag") else t["messages"]
        if o["context"] != r["context"] or plain[:-1] != r["context"] or o["reference"] != r["reference"]:
            problems.append(f"{r['id']}: question or reference differs")
        if t.get("rag") and not (o.get("facts_sections") == r.get("facts_sections") == t["rag"]["sections"]):
            problems.append(f"{r['id']}: fact sections differ")
    if problems:
        raise SystemExit("NOT COMPARABLE, nothing merged:\n- " + "\n- ".join(problems[:20]))
    for r in nrows:
        for tag in tags:
            r["answers"][tag] = olds[r["id"]]["answers"][tag]
    out.mkdir(parents=True, exist_ok=True)
    with open(out / "eval.jsonl", "w", encoding="utf-8") as f:
        for r in nrows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    (out / "summary.json").write_text(json.dumps(ns, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    summ = rescore(out / "eval.jsonl", out / "merged")
    summ["answers_merged_from"] = {"run": str(old_dir), "tags": list(tags), "pass_rates": {
        t: (os_.get("pass_rates") or {}).get(t) for t in tags}}
    for f in ("eval.jsonl", "compare.html"):
        os.replace(out / "merged" / f, out / f)
    (out / "summary.json").write_text(json.dumps(summ, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (out / "merged" / "summary.json").unlink()
    (out / "merged").rmdir()
    return summ


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "merge-answers":
        ap = argparse.ArgumentParser(prog="report.py merge-answers")
        ap.add_argument("new_run")
        ap.add_argument("old_run")
        ap.add_argument("--tags", default="base_facts")
        ap.add_argument("--test", required=True)
        ap.add_argument("--out", required=True)
        args = ap.parse_args(sys.argv[2:])
        s = merge_answers(args.new_run, args.old_run, [t for t in args.tags.split(",") if t], args.test, args.out)
        for m, v in s["pass_rates"].items():
            print(f"{m:11} passed {v['passed']}/{v['answers']} ({v['pass_rate']})")
        print(f"wrote {args.out}")
        return
    if len(sys.argv) > 1 and sys.argv[1] == "rescore":
        ap = argparse.ArgumentParser(prog="report.py rescore")
        ap.add_argument("eval_jsonl")
        ap.add_argument("--out", required=True)
        args = ap.parse_args(sys.argv[2:])
        s = rescore(args.eval_jsonl, args.out)
        for m, v in s["pass_rates"].items():
            before = (s.get("pass_rates_at_run") or {}).get(m) or {}
            print(f"{m:6} passed {v['passed']}/{v['answers']} ({v['pass_rate']}); at run: "
                  f"{before.get('passed')}/{before.get('answers')}; errors {json.dumps(v['error_kinds'], ensure_ascii=False)}")
        print(f"reference answers pass: {s['reference_pass']['passed']}/{s['reference_pass']['of']}; wrote {args.out}")
        return
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", required=True)
    ap.add_argument("--test", required=True)
    args = ap.parse_args()
    s = build(args.run, args.test)
    for m, v in s["pass_rates"].items():
        print(f"{m:6} passed {v['passed']}/{v['answers']} ({v['pass_rate']})")


if __name__ == "__main__":
    main()
