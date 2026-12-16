#!/usr/bin/env python3
"""Turns downloaded tester feedback (Modal Volume or the Space's private dataset) into one JSONL and one XLSX.

Modal:
  modal volume get simart-demo /feedback llm/serve/modal_demo/_feedback
  python3 -I llm/serve/shared/export_feedback.py llm/serve/modal_demo/_feedback \
      --out llm/serve/modal_demo/_feedback/feedback.jsonl --xlsx llm/serve/modal_demo/_feedback/feedback.xlsx
Hugging Face Space (the `hf` command line, logged in with `hf auth login`; `huggingface-cli` is its old name):
  hf download bglyv/simart-tester-feedback --repo-type dataset --local-dir llm/serve/hf_space/_feedback
  python3 -I llm/serve/shared/export_feedback.py llm/serve/hf_space/_feedback \
      --out llm/serve/hf_space/_feedback/feedback.jsonl --xlsx llm/serve/hf_space/_feedback/feedback.xlsx
  (or pass --hf-dataset bglyv/simart-tester-feedback to download into the folder first; needs the
   huggingface_hub Python package in this python3)

The download folder may hold the date folders directly or under a "feedback" folder. Each exchange gets its
rating and comment merged in. Testers' questions are not training data: use this file to find where the
model fails, not as answers to learn from.
"""
import argparse
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent.parent / "generation"))   # llm/generation

import serve_core as demo_core  # noqa: E402
from simart_gen import xlsx_lite  # noqa: E402

COLUMNS = ["timestamp", "audience", "question", "answer", "rating", "comment", "guard_fired", "guard_reasons",
           "raw_answer", "sections", "history_turns", "previous_id", "finish_reason", "seconds", "id",
           "demo_version", "adapter", "rated_at"]
WIDTHS = {"question": 40, "answer": 60, "comment": 30, "raw_answer": 40, "sections": 40, "guard_reasons": 25}


def flat(row):
    out = {}
    for c in COLUMNS:
        v = row.get(c)
        out[c] = "; ".join(v) if isinstance(v, list) else ("" if v is None else str(v))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder")
    ap.add_argument("--out", required=True)
    ap.add_argument("--xlsx")
    ap.add_argument("--hf-dataset", help="download this private dataset repo into the folder first")
    a = ap.parse_args(argv)
    root = pathlib.Path(a.folder)
    if a.hf_dataset:
        from huggingface_hub import snapshot_download   # uses the login from `hf auth login`
        snapshot_download(a.hf_dataset, repo_type="dataset", local_dir=str(root), allow_patterns=["feedback/*"])
    if (root / "feedback").is_dir():
        root = root / "feedback"
    rows = demo_core.load_feedback(root)
    with open(a.out, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    if a.xlsx:
        xlsx_lite.write(a.xlsx, [flat(r) for r in rows], COLUMNS, WIDTHS)
    up = sum(r["rating"] == "up" for r in rows)
    down = sum(r["rating"] == "down" for r in rows)
    guard = sum(r["guard_fired"] for r in rows)
    print(f"{len(rows)} answers: {up} 👍, {down} 👎, {len(rows) - up - down} not rated; loop guard {guard}. "
          f"-> {a.out}{' and ' + a.xlsx if a.xlsx else ''}")
    return rows


if __name__ == "__main__":
    main()
