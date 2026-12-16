# Draft-data pipeline

An open-weight model drafts the training text, and a native Azerbaijani
speaker reviews it. This folder holds the specs, the prompt builder, the
checks and the review tools. **Nothing in here is training text**, and the
generator never sees `llm/data/gold.jsonl` (Claude-written, style reference
for people only).

**Scope (2026-12-14):** the assistant serves families only, children and
parents: app help (with expanded exam help from the family side), child chat
and safety. Homework help was dropped too: `child_chat.homework_redirect`
teaches the assistant to decline it kindly. The teacher/admin tools (exam question
generation, grade suggestions) and the teacher/admin audiences were dropped
at the user's request; their specs are in git history (commit `b89b2b3`).

```
generation/
  specs/common.json        generator instructions, audiences, styles, output shapes, overgenerate x1.5
  specs/<task>.json        one file per task: categories, targets, facts, topics, knobs
  simart_gen/              the pipeline (stdlib only, Python 3.9+)
    facts.py               cuts fact-sheet sections; drops their Q&A and CLAUDE.md notes
    plan.py                deterministic plan: 3,930 drafts, knobs seeded per draft id
    prompts.py             spec + facts + policy + system prompt + knobs -> generator messages
    run.py                 batched generation with checkpoint/resume (backend passed in)
    post.py                parse, build records, validate, hallucination guard, dedup
    review.py              review sheet export (CSV/XLSX) and merge back
  gen.py                   command line (plan, show-prompt, bundle, postprocess, recheck, export-review, merge-review, apply-corrections,
                           export-ref-fixes, apply-ref-fixes)
  run_gen_job.py           the generator process on Kaggle (run with the venv Python; vllm / transformers / fake)
  REVIEW_GUIDE.az.md       instructions for the reviewer (Azerbaijani)
  tests/test_pipeline.py   end-to-end dry run with a FAKE generator
```

The Kaggle notebook is `../notebooks/draft_data.ipynb`; the step-by-step
guide is `../notebooks/KAGGLE_GUIDE.md`.

On Kaggle the model never runs in the notebook's own Python: the notebook
installs vLLM (or transformers) into a separate virtual environment under
`/tmp` (with `uv`) and starts `run_gen_job.py` with that environment's
Python. The job loads the model once, runs the smoke test and the speed probe
(or, with `FULL_RUN`, the full run) through `simart_gen.run.run_generation`
(same checkpoint, resume and deadline), writes a status file, and ends with
`os._exit` so a hanging vLLM shutdown can't keep it alive. Exit code 3 means
the model failed to load; the notebook then retries once with
`enforce_eager=True`.

The notebook starts each job in its own process group, writes its output to
a log file (never a pipe it could block on), follows that file, and stops
the whole group when the job reports done (after `JOB_EXIT_GRACE_S`), when
it exits, or at the time limit. With `MODEL = "14b-dp"` two jobs run side by
side, one 14B engine per T4 (`CUDA_VISIBLE_DEVICES`), each taking every
other draft and writing its own `raw.partN.jsonl`; every job skips drafts
already present in any raw file, so a run can switch models and still
resume. Prompts longer than `max_model_len` are not sent to vLLM (that
would fail the whole batch): they come back as a "prompt too long" reject.
Post-processing stays in the notebook (stdlib only). `backend: "fake"`
uses the test suite's placeholder generator, to test all of this without a
GPU.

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
  directness (safety).
- the FACTS are capped at 9,300 characters per pack (large app-help
  categories are split into packs, each with its own topics), and units of
  fact text with teacher/admin routes are left out.

The generator returns JSON. Post-processing adds the canonical system
prompt itself, so the generator never has to copy it.

## Checks on every draft

- On Kaggle, vLLM's JSON-schema guided decoding (`chat_schema` in `post.py`:
  the turns object with exactly 2 × the asked user turns) keeps outputs
  parseable; the job turns it off by itself if the installed vLLM can't.
- Parse (strips `<think>` and code fences; cut-off output is rejected).
- `llm/scripts/validate_data.py`, shared with all other data:
  - format;
  - phone numbers and e-mail addresses;
  - template placeholders copied from UI strings (`<title>`, `{Ad}`, `%s`);
  - wrong word forms and English words (`valideyin…`, `-malısız`, `live`,
    `online`, ...);
  - register: a parent addressed with "sən" or "-inlə" forms is rejected; a
    possible "sən" imperative in a parent answer, or "siz" in a child answer,
    is a reviewer flag;
  - user turns: Cyrillic or mostly-English user text is rejected unless the
    draft asked for another input language (only `safety.language_switch`);
  - teacher/admin routes (`/muellim…`, `/admin…`) in an answer;
  - `child_chat.homework_redirect`: a calculation or result (`3 + 4`,
    `x = 5`) or more than 40 words in an answer;
  - Azerbaijani Latin script (no Cyrillic, no Turkish-only words, an "ə"
    in any longer answer);
  - word limits per age band.
- Spec flags for the reviewer: every `child_chat.curiosity` draft, and
  `over_refusal_guard` drafts on the topics in its `fact_check_topics`, get
  `needs_fact_check` in `auto_flags` (kept when an edit is merged back).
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
- `apply-corrections` turns short reviewer instructions into full corrected
  conversations, using only the reviewer's quoted words (it never writes text
  itself): `"old" → "new"`, `"old" sil`, `"a"/"b" → "c"`, `(hər yerdə)`,
  `(N yerdə)`, `„…“ → '…'`, a `T<n>:` scope (exchange n: the n-th user turn and
  its answer, checked on the first reviewed sheet) and a bare quoted full
  answer. Each old text must match exactly once (whole words first) in the
  original conversation. A row is applied only if every piece applies;
  otherwise it gets `apply_status: needs_full_text` with a reason and is
  listed in `needs_full_text.xlsx` for the reviewer. Tests:
  `tests/test_corrections.py`.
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
python3 -I llm/generation/gen.py show-prompt child_chat.homework_redirect-00012
python3 -I llm/generation/tests/test_pipeline.py              # dry run, fake generator, temp files deleted
python3 -I llm/generation/gen.py bundle                       # -> generation/dist/simart-gen-bundle.zip for Kaggle
python3 -I llm/generation/gen.py export-review drafts.jsonl --out review.csv [--xlsx review.xlsx]
python3 -I llm/generation/gen.py merge-review review.csv drafts.jsonl --out reviewed.jsonl
python3 -I llm/generation/gen.py apply-corrections review_reviewed.xlsx drafts.jsonl --out review_applied.xlsx   # then merge-review review_applied.xlsx
python3 -I llm/generation/gen.py export-review llm/data/gold.jsonl --out style_examples.csv   # style guide for the reviewer only
```

Without `openpyxl` (the Mac's system Python), `.xlsx` is read and written by
`simart_gen/xlsx_lite.py` (stdlib; a plain sheet without the decision drop-down).

A correction without `[..]` marker lines is taken as the whole answer. For a conversation with several answers
that is refused (needs_edit), unless the row's id is in `--first-exchange ID,ID` or `@file`: then the record
keeps only the first user turn and that answer (`review.first_exchange_only`). Decide per row that the text
answers the first question. `--provenance TEXT` is stored in every decided record's review.

## Changing the specs

- Changing a spec changes the prompts. Bump `spec_version` in
  `specs/common.json`, so drafts from different spec versions can be told
  apart (`gen.spec_version`).
- Changing targets or knobs changes the plan. Draft ids are
  `<category>-<index>`, and a resumed run only skips ids it already has.
  Finish a run before you change knobs, or start a fresh `raw.jsonl`.
- After any change, run `gen.py plan`, then the dry run, then make a new
  bundle and upload it as a new version of the Kaggle dataset.

## Changes after the third smoke test (spec 14)

- **Token budget per draft** (`plan.token_budget`): 1,000 output tokens at least, more for
  longer audiences and multi-turn drafts (up to 2,400). `summary.json` counts outputs that used the
  whole budget (`hit_token_limit`), and a parse reject at the limit says so.
- **Compact guided JSON**: where vLLM supports it, `disable_any_whitespace=True`, so the grammar
  can't pad the answer with spaces and newlines until the budget runs out.
- **Placeholders**: UI texts in the FACTS (`<sinif>`, `{Ad}`) reach the generator as plain
  descriptions (`[the class name]`); copying either form is still a reject.
- **Validator**: a share-of-Azerbaijani-letters check (answers typed without ə ı ö ü ş ç ğ, or
  Turkish), Turkish forms (`tuş/tuğma`, `kilitlen-`, `göster-/gostar-`, `neden`, `bitdiyinde`,
  `ve`), and `Caspian`.
- **Generator rules**: always standard Azerbaijani with all letters even when the user types
  without them; Azerbaijani place names; answer only the asker. `app_help.messages` states
  that students can write in teacher groups unless the group is teacher-only.
- **Gemma**: `run_gen_job.py` takes `fold_system` (no system role in Gemma's template),
  `llm_kwargs`, and a two-question warm-up check that stops a model whose float16 output is
  empty or garbage (stage `model_unusable`). `simart_gen/compare.py` writes the side-by-side
  page for the notebook's `COMPARE` mode.

## Spec 15: app help first

- `run_gen_job.py` takes `tasks` (the notebook's `TASKS`, now `("app_help",)`): only those tasks are
  generated, with the full plan's draft ids, so a later run with more tasks resumes without collisions.
  `postprocess(..., tasks=...)` counts targets for those tasks only.
- Validator: "siz" verb forms (`bilərsiniz`, `edirsiniz`) in a child answer are an error unless the answer
  is clearly plural (`hamınız`, `ikiniz`, `birlikdə`); a bare `siz`/`sizin` stays a warning. New bad words
  `düzəlişli` (→ birbaşa) and `məxsusi` (→ şəxsi/xüsusi).
- The app-help instructions repeat: name only features written in the FACTS.
