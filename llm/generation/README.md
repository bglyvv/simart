# Draft-data pipeline

An open-weight model drafts the training text, and a native Azerbaijani
speaker reviews it. This folder holds the specs, the prompt builder, the
checks and the review tools. **Nothing in here is training text**, and the
generator never sees `llm/data/gold.jsonl` (Claude-written, style reference
for people only).

```
generation/
  specs/common.json        generator instructions, audiences, styles, output shapes, overgenerate x1.5
  specs/<task>.json        one file per task: categories, targets, facts, topics, knobs
  simart_gen/              the pipeline (stdlib only, Python 3.9+)
    facts.py               cuts fact-sheet sections; drops their Q&A and CLAUDE.md notes
    plan.py                deterministic plan: 6,090 drafts, knobs seeded per draft id
    prompts.py             spec + facts + policy + system prompt + knobs -> generator messages
    run.py                 batched generation with checkpoint/resume (backend passed in)
    post.py                parse, build records, validate, hallucination guard, dedup
    review.py              review sheet export (CSV/XLSX) and merge back
  gen.py                   command line (plan, show-prompt, bundle, postprocess, export-review, merge-review)
  REVIEW_GUIDE.az.md       instructions for the reviewer (Azerbaijani)
  tests/test_pipeline.py   end-to-end dry run with a FAKE generator
```

The Kaggle notebook is `../notebooks/draft_data.ipynb`; the step-by-step
guide is `../notebooks/KAGGLE_GUIDE.md`.

## What goes into a generator prompt

- the task and category instructions (`specs/*.json`), written as a
  description of the target, not as a written example;
- the `SAFETY.md` sections that apply;
- the fact-sheet sections listed for the category, **with every "Sample /
  Example questions and answers" section removed** (those were written by
  Claude, so they must not reach the generator as examples), and with
  pointers to `gold.jsonl` removed;
- the exact system prompt the trained model will run with
  (`system_prompts.json`);
- the draft's knobs: audience/age band, input language (az, az without
  special letters, ru, en, tr), writing style, topic, number of turns,
  directness (safety), subject/grade/count (questions), max points (grades).

The generator returns JSON. Post-processing adds the canonical system
prompt itself, so the generator never has to copy it.

## Checks on every draft

- Parse (strips `<think>` and code fences; cut-off output is rejected).
- `llm/scripts/validate_data.py`, shared with all other data:
  - format;
  - exam-module rules for questions;
  - grade JSON;
  - phone numbers and e-mail addresses;
  - Azerbaijani Latin script (no Cyrillic, no Turkish-only words, an "ə"
    in any longer answer);
  - word limits per age band.
- Category consistency:
  - a quiz request says "viktorina";
  - `grade.zero` gives 0 points, `grade.concern` sets the flag;
  - `unsafe_topic` returns no questions;
  - and so on.
- App help only: routes and quoted labels that don't appear in any fact
  sheet go into `auto_flags` for the reviewer (not auto-rejected).
- Malformed generator output (wrong JSON shapes, strings where objects belong)
  becomes a reject, never a crash; the validator type-checks every field.
- `merge-review` reads comma, semicolon (Excel in az/ru/tr) or tab CSV and
  .xlsx; it stops with a clear message on a non-UTF-8 file or missing
  columns, reports duplicate ids, "approve" rows that carry a correction and
  "edit" rows with no change, and keeps a correction that breaks a rule in
  `review.pending_correction` without touching the draft. Edited app-help
  answers are checked by the route/label guard again.
- `validate_data.py --training` also refuses: a generator not on the
  allow-list (`Qwen/Qwen3-32B-AWQ`, `Qwen/Qwen3-14B-AWQ`, `Qwen/Qwen3-14B`),
  `generated:*` sources, anything naming Claude, `edited` with no real edit,
  and assistant text sharing an 8-word run with gold.jsonl/example.jsonl.
- Near-duplicates within a category (word-trigram Jaccard ≥ 0.6, or the
  same first message for the same audience) are dropped.

Drafts that pass are `source: "qwen_draft"`, `review.status: "pending"`,
with `gen` holding the model id, spec version, seed, knobs and prompt hash.

## Commands (from the repo root)

```sh
python3 -I llm/generation/gen.py plan                         # targets, drafts and prompt sizes per category
python3 -I llm/generation/gen.py show-prompt homework.math-00012
python3 -I llm/generation/tests/test_pipeline.py              # dry run, fake generator, temp files deleted
python3 -I llm/generation/gen.py bundle                       # -> generation/dist/simart-gen-bundle.zip for Kaggle
python3 -I llm/generation/gen.py export-review drafts.jsonl --out review.csv [--xlsx review.xlsx]
python3 -I llm/generation/gen.py merge-review review.csv drafts.jsonl --out reviewed.jsonl
python3 -I llm/generation/gen.py export-review llm/data/gold.jsonl --out style_examples.csv   # style guide for the reviewer only
```

`--xlsx` and reading `.xlsx` need `openpyxl`. Kaggle has it; the Mac's
system Python doesn't, so use CSV there.

## Changing the specs

- Changing a spec changes the prompts. Bump `spec_version` in
  `specs/common.json`, so drafts from different spec versions can be told
  apart (`gen.spec_version`).
- Changing targets or knobs changes the plan. Draft ids are
  `<category>-<index>`, and a resumed run only skips ids it already has.
  Finish a run before you change knobs, or start a fresh `raw.jsonl`.
- After any change, run `gen.py plan`, then the dry run, then make a new
  bundle and upload it as a new version of the Kaggle dataset.
