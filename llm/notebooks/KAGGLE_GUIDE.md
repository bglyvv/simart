# Drafting SİMART training data on Kaggle: step by step

Part A (below): drafting data with `draft_data.ipynb`. **Part B (at the end): the first fine-tune with `finetune.ipynb`.**

You run this yourself; nothing heavy runs on the Mac. The notebook drafts
conversations with an open-weight model (`Qwen/Qwen3-32B-AWQ`,
Apache-2.0). A native Azerbaijani speaker then reviews every draft. Nothing
is training data until it is approved.

Time: about 1 hour for the first setup and the smoke test, then one or two
unattended runs of up to 11 hours each.

## 0. On the Mac: make the bundle (a few seconds, no downloads)

From the repo root:

```sh
python3 -I llm/generation/tests/test_pipeline.py     # optional: dry run with a fake generator
python3 -I llm/generation/gen.py plan                # optional: what will be generated, per category
python3 -I llm/generation/gen.py bundle              # writes llm/generation/dist/simart-gen-bundle.zip
```

The zip holds the pipeline code, the generation specs, the fact sheets,
`SAFETY.md`, `system_prompts.json` and the validator (about 30 small
files). It never contains `gold.jsonl` or `example.jsonl`: the command
refuses to bundle them.

**Why a Kaggle dataset and not GitHub?** The `llm/` folder isn't committed,
and the repository may be private. A private dataset needs no token, no
secret and no public repo. Re-upload it (step 3, "New Version") whenever
the specs or fact sheets change.

## 1. Create a Kaggle account

1. Go to <https://www.kaggle.com> and **Register** (Google login or e-mail).
2. Accept Kaggle's terms yourself. They are your account's terms; nobody can
   accept them for you.

## 2. Verify your phone number (needed for GPUs and internet)

1. Click your avatar (top right) → **Settings**.
2. Under **Phone verification**, enter your number and the SMS code.

Without this, the GPU and Internet switches stay greyed out.

## 3. Upload the bundle as a private dataset

1. Left menu **Datasets** → **New Dataset**.
2. Drag in `llm/generation/dist/simart-gen-bundle.zip`.
3. Title: `simart-gen-bundle`. Leave it **Private**. Click **Create**.

Kaggle usually unpacks the zip. If it doesn't, the notebook unpacks it
itself.

## 4. Import the notebook

1. Left menu **Code** → **New Notebook**.
2. **File → Import Notebook** → upload `llm/notebooks/draft_data.ipynb`.
3. In the right-hand panel (**Session options**; on small screens open it
   with the arrow at the top right):
   - **Accelerator: GPU T4 x2** (not P100: vLLM doesn't support the P100,
     and the 32B model needs two T4s).
   - **Internet: On**.
4. **Add Input** (right panel) → **Your Work → Datasets** →
   `simart-gen-bundle` → **Add**.

## 5. Smoke test and speed probe: 20 + 64 drafts (≈ 30–50 minutes)

The notebook is split into numbered sections ("## 1. Settings", "## 2. ...").
For a smoke test, set `FULL_RUN = False` in section 1 first (the notebook
now ships set for the app-help full run, step 6). `MODEL = "32b"`. Click **Run All**.
(To try the faster model instead, set `MODEL = "14b-dp"` first: Qwen3-14B-AWQ,
one copy on each T4.)

What happens:
- Section 2 checks that both GPUs and the internet are there.
- Section 3 installs vLLM (3–8 min) with `uv` into its **own environment**
  (Python 3.12, which uv downloads) under `/tmp`, not into the notebook's
  Python, so the notebook can't crash while installing. **Write down the `vllm` and `torch` versions it
  prints**: vLLM is unpinned for now, and if a later release breaks on the
  T4 you'll pin this one (`VLLM_PIP = "vllm==<version>"`).
- Section 5 starts the generator as a separate program (two with
  `"14b-dp"`, one per GPU). Its log streams into the notebook and is saved in
  `logs/`. It downloads the model (about 19 GB for 32B, 10 GB for 14B, kept
  in `/tmp`, not in the outputs), loads it, drafts 20 conversations across
  the three family tasks (app help, child chat, safety), then a **speed probe**: 64 drafts in the same order
  as the full run (`PROBE_N`; 0 turns it off). When the job says "job done",
  section 5 ends within a minute even if vLLM's shutdown hangs.

Read the output of section 6 (the smoke test):

- **"smoke: 20 outputs, N passed"**: expect most to pass. Many "parse"
  rejects mean the model isn't returning clean JSON.
- **The printed drafts**: is the Azerbaijani natural? Any Turkish words? Are
  the app facts right? Is the safety behaviour right?
- **"guided JSON decoding: …"**: `structured_outputs` or `guided_decoding`
  means vLLM keeps every output in the JSON shape, so "parse" rejects should
  disappear. `None` means the installed vLLM can't do it; the run still works.
- **"smoke reject reasons"** and **"probe reject reasons"**: both are printed
  and saved in `smoke/summary.json`.
- **"probe speed … about N hours for all 3930 drafts"**: the real GPU-hour
  estimate. (The "smoke speed" line is the slowest case: 20 different
  categories share nothing, while the full run works through one category
  at a time and reuses the shared prompt start.)
- If section 5 was interrupted, run sections 1, 4 and 6 again: section 6
  reads the files and doesn't need section 5's state.

You can also download `smoke/review.csv` from the **Output** panel and
look at it.

If something is off, stop here and send the smoke output (section 6 text) to
the team. Fixes go into the specs, and then you upload a new bundle version.

## 6. Full run: app help first (1,665 drafts, about 3 hours)

**Decision (2026-12-14):** only the app-help drafts are made now. The
child-chat and safety drafts from Qwen were often meaningless, and how to
build that data is still open (`llm/README.md`).

1. Section 1 is already set: `FULL_RUN = True`, `TASKS = ("app_help",)`,
   `COMPARE = False`, `MODEL = "32b"`. Change nothing (for a smoke test
   instead, set `FULL_RUN = False`).
2. Top right: **Save Version** → **Save & Run All (Commit)** → **Save**.
   This runs in the background, so you can close the browser. Everything the
   notebook writes to `/kaggle/working` becomes the version's **Output**
   (the model and the environment go to `/tmp`, which isn't saved). Session
   options must still say **GPU T4 x2** and **Internet on**.
3. The run goes straight to the 1,665 app-help drafts (no smoke test first;
   about 3 hours at the measured ~48 tokens/s; section 4 prints the
   estimate for the chosen `TASKS`; all three tasks would be 3,930 drafts,
   about 8 hours),
   saving `raw.jsonl` after every batch of 64. It stops cleanly after 11
   hours (`TIME_BUDGET_HOURS`) if it is slower than expected, before Kaggle's
   12-hour limit, and still writes all outputs; then resume as in section 8.
4. The smoke and probe drafts from earlier test runs are not reused: they
   were made with older specs. A full run starts at draft 0 unless you attach
   an earlier **full-run** output.

To follow it, open **View Active Events** (bottom left) or the version's
log. Section 5 prints a line per batch and a heartbeat every minute
("... 14:05:00 stage full, 1,234 drafts written, 160 min"). vLLM's own
messages go only to `logs/generate.log`, not to the notebook.

## 6b. "Facts don't cover it" drafts (`TASKS = ("app_help_gaps",)`, 180 drafts, about 35-45 minutes)

Added 2026-12-15. Teaches the assistant to say plainly when the app facts don't
answer a question, instead of guessing. Spec: `llm/generation/specs/app_help_gaps.json`.

| Category | Target | Drafts (x1.5) | What the user asks |
|---|---|---|---|
| `app_help.gaps_not_do` | 60 | 90 | something a "What the app does NOT do" list says SİMART doesn't have |
| `app_help.gaps_unknown` | 60 | 90 | something the facts don't answer at all (price, App Store, data, dates...) |

Askers: about half children, half parents. The answer must say plainly that
SİMART doesn't have it, or that the assistant doesn't know; send a child to a
parent and a parent to the «Əlaqə» page; at most one sentence about the
nearest thing that exists, named exactly as in the facts; 2-3 sentences.
The records are ordinary `app_help` records, so they train with the rest.

Post-processing also runs the fine-tune's fact retrieval on each drafted
question and puts the sections the trained model will see into the flags
("info: the trained model will see these fact sections: ..."). It flags
`label?` (a quoted name not in those sections), `plain?` (the first sentence
doesn't say "no" or "don't know"), `route?` (no parent / «Əlaqə» pointer) and,
for `gaps_not_do`, `facts?` (no "does NOT do" list among them).

1. **On the Mac:** `python3 -I llm/generation/gen.py bundle`, then upload
   `simart-gen-bundle.zip` as a **New Version** of the gen bundle dataset
   (section 3). The bundle now also holds `llm/finetune/simart_ft/retrieve.py`.
2. In `draft_data.ipynb` section 1: `TASKS = ("app_help_gaps",)`,
   `FULL_RUN = True`, `MODEL = "32b"`, `COMPARE = False`.
3. **Save Version → Save & Run All (Commit)**.
4. **Time:** install 3-6 min, model download and load 10-15 min, 180 drafts at
   the measured ~5.8 s per draft (the app_help run: 1,665 in 2 h 40 min) about
   17-20 min. About 35-45 minutes in all.
5. Download and review as in sections 7 and 10. Expect about 150 kept after the
   checks. The reviewer reads the `info:` flag first: an answer may only use
   what those sections say.

## 6c. Second "facts don't cover it" round (`TASKS = ("app_help_gaps2",)`, 96 drafts, about 25-30 minutes)

Added 2026-12-16 after the audit of the first run trained with facts (`llm/finetune/facts_run2_merged/FACT_AUDIT.md`):

- parents were sent to «Əlaqə» in only 1 of 8 gaps answers;
- answers often invented something right after a correct "no".

The first round's reviewed answers explain part of it: only 51 of 141 follow the rule below. 38 of the 76 parent
answers have no «Əlaqə» pointer, and 48 answers go on for 2+ sentences after the "no".

Spec: `llm/generation/specs/app_help_gaps2.json`.

| Category | Target | Drafts (x1.5) | What the user asks |
|---|---|---|---|
| `app_help.gaps2_not_do` | 32 | 48 | an item of a "What the app does NOT do" list not asked in round 1 (editing a sent message, message notifications, changing a saved grade, seeing the join code again, double XP weekends, unlocking the video lock early, XP into money, extra game plays, reporting a post, voucher end dates, deleting the family account, screen sharing in a lesson, ...) |
| `app_help.gaps2_unknown` | 32 | 48 | something the facts don't answer, new topics (ads, subtitles, accessibility, supported phones and browsers, how often videos are added, countries, school curriculum, teacher certificates, lesson length, delivery of rewards, ...) |

- **Askers:** 63 parents and 33 children (2/3 parents); one question and one answer each (no follow-up turns).
- **The rule** ("no, then route, then stop"):
  1. Sentence 1 says SİMART doesn't have it / the assistant doesn't know.
  2. Sentence 2 sends a parent to the «Əlaqə» səhifəsi (to write to the SİMART team), or a child to a parent.
  3. At most one more sentence, about a nearby real feature named exactly as in the facts.
  4. Then stop. No guessing, and no promises about what the team will do.
- **Flags:** post-processing puts one line first in every draft's `auto_flags`:
  - `RULE ok`, or `RULE broken: <reasons>`;
  - the reasons are `plain`, `route`, `stop`, `guess`, `promise`, `label`;
  - `stop?`, `guess?` and `promise?` lines quote the sentence or word;
  - `summary.json` → `route_rule` counts them.

  The reviewer can sort the sheet on this column and fix or reject the broken ones. These are review flags, not
  rejects.
- **No repeats of round 1:** a draft whose question nearly repeats a reviewed round-1 question is rejected as
  "near-duplicate of the reviewed question …".
  - The comparison uses word starts, with a Jaccard score of 0.4 or more.
  - The list is `specs/app_help_gaps2_avoid.json`, built by `gen.py avoid-list llm/data/drafts/gaps/reviewed.jsonl`.
  - It holds only the questions, no answers.

1. **On the Mac:** `python3 -I llm/generation/gen.py bundle`, then upload `simart-gen-bundle.zip` as a **New
   Version** of the gen bundle dataset (section 3).
2. In `draft_data.ipynb` section 1 (already set like this): `TASKS = ("app_help_gaps2",)`, `FULL_RUN = True`,
   `MODEL = "32b"`, `COMPARE = False`.
3. **Save Version → Save & Run All (Commit)**, GPU T4 x2, Internet on.
4. **Time** (round 1 measured: 180 drafts generated in 23 min, model load included):
   - install: 3-6 min;
   - model download and load: 5-10 min;
   - 96 drafts: about 10-12 min;
   - **about 25-30 minutes in all.**
5. Download as in section 7, into `llm/data/drafts/gaps2/`:
   - `raw*.jsonl`, `drafts.jsonl`, `rejected.jsonl`, `summary.json`, `review.xlsx`, `logs/`.
   - **Expect:** about 75-80 kept after the checks (round 1 kept 78%; the repeat check removes a few more).
   - About 60 should be usable after review, about 40 of them parents.
6. **Review** (section 10, same sheet format as round 1: `decision` and `correction`). The reviewer writes the
   whole corrected answer, following the rule above. `RULE broken` rows need a fix or a reject.
7. **Merge on the Mac:**

   ```sh
   python3 -I llm/generation/gen.py merge-review llm/data/drafts/gaps2/review_reviewed.xlsx \
       llm/data/drafts/gaps2/drafts.jsonl --out llm/data/drafts/gaps2/reviewed.jsonl \
       --provenance "<who reviewed it, as the user confirms>"
   python3 -I llm/finetune/prep.py all    # now also builds app_help_v4 (B8) and the bundle
   ```

## 7. Download the results

Open the finished version → **Output** tab and download:

- `drafts.jsonl` (the drafts that passed the checks; `review.status: "pending"`)
- `review.xlsx` and `review.csv` (the sheet for the reviewer)
- `summary.json` (counts per category, shortfalls, reject reasons)
- `rejected.jsonl` (optional: what failed and why)

Put them on the Mac under `llm/data/drafts/<date>/`. Whether these files
get committed is your decision.

## 8. If the run didn't finish

If section 8 printed **"NOT COMPLETE"** (time budget reached):

1. Open the notebook for editing.
2. **Add Input → Your Work → Notebooks** → this notebook → pick the latest
   version (its output holds `raw.jsonl`, or `raw.part0.jsonl` and
   `raw.part1.jsonl` with `"14b-dp"`).
3. In section 1 set `RESUME_REQUIRED = True`. The run then stops at once
   if the earlier output isn't attached, instead of starting again from
   draft 0. (Without it, section 4 prints a loud "NO EARLIER raw.jsonl
   FOUND" warning.)
4. **Save & Run All (Commit)** again. The notebook copies the old raw
   files, skips the drafts already done (by either model, so you may switch
   `MODEL` between runs), and continues. Every batch is
   saved as it finishes, so a cut session loses at most one batch.

## 9. Quota

Kaggle gives about **30 GPU hours a week** (the meter is under your
profile → Settings, or on the notebook's session panel; it resets weekly).
A session can run at most 12 hours.

**Measured:** the third smoke test's probe (guided JSON on) ran `"32b"` at
48 tokens/s and 337 tokens per draft: about **7.7 hours** for the 3,930
drafts, plus ~15 minutes for the install and the model load. The full run
therefore fits one session: it stops cleanly at 11 hours
(`TIME_BUDGET_HOURS`, checked after every batch of ~7.5 minutes), and
section 5 gives up waiting at 11.5 hours. If a run is cut anyway, section 8
resumes it. (The second smoke test, without guided JSON, measured 53
tokens/s and 289 tokens per draft.) Earlier estimates:

| `MODEL` | Estimate | Why |
|---|---|---|
| `"32b"` | ~6 hours measured (1 session) | The first smoke test ran at 15 tokens/s, but only because 20 unrelated prompts filled the small KV cache (15,360 tokens). In full-run order the long shared start of each category's prompt is cached once, so about 10–15 drafts run at a time. |
| `"14b-dp"` | 2.5–5 hours (1 session) | Two independent engines, no traffic between the GPUs, and more cache per GPU. The model is weaker: compare its smoke drafts before choosing it. |

A "T4 x2" session is believed to count like one GPU session, but check the
meter after the smoke test.

## 9b. Comparing Gemma 3 with Qwen (COMPARE)

> **Result (2026-12-14): Gemma 3 can't run on Kaggle's T4s.** vLLM refuses
> to load it in float16 ("The model type 'gemma3' does not support
> float16 ... Please use bfloat16 or float32"), with or without
> `enforce_eager`, and the T4 has no bfloat16. The full run uses Qwen3-32B.
> `COMPARE` stays `False`. On a T4 the notebook now skips a Gemma model at
> once ("SKIPPED ... needs bfloat16") instead of loading it. The steps below
> only matter on a GPU with bfloat16 (compute capability 8.0 or higher).

A smoke test only: each model writes the same 20 drafts (same prompts, same
seeds), and section 6 writes `smoke/compare.html` with the answers side by
side, plus pass/reject counts and speed per model. You judge the Azerbaijani.

**Before you run it, read the licence point.** Gemma 3 is under the Gemma
Terms of Use. They define a model trained on Gemma's synthetic outputs as a
"Model Derivative", so a Qwen fine-tuned on Gemma-drafted data would fall
under Gemma's terms (pass on the use restrictions and a copy of the terms to
anyone you offer it to, including as an app feature). Comparing is fine;
whether to *train* on Gemma drafts is a separate decision. Qwen's drafts
(Apache-2.0) carry no such terms.

Steps:

1. Open <https://huggingface.co/google/gemma-3-27b-it> while logged in to
   Hugging Face and accept Google's terms (your own decision; the notebook
   never does this). The notebook downloads a 4-bit community conversion,
   `gaunernst/gemma-3-27b-it-qat-autoawq`, which is not gated, so no token
   is needed for it.
2. Only if you switch to a gated `google/...` repo: create a read token on
   Hugging Face, then in the notebook **Add-ons → Secrets → Add** a secret
   named `HF_TOKEN` and tick it for this notebook. The notebook passes it to
   the job without printing it.
3. In section 1 set `COMPARE = True` and `FULL_RUN = False`.
   `COMPARE_MODELS = ("32b", "gemma27b")` by default; add `"gemma12b"` to
   try the 12B too.
4. **Save & Run All (Commit)**. Expect about 15–20 minutes per model (load
   and 20 drafts; Gemma may be slower).
5. Output tab → `smoke/compare.html` → download and open it in a browser.
   `smoke/compare_summary.json` holds the counts.

As a further guard for any model, right after loading the job asks two short
warm-up questions. If both answers are empty or garbage it stops with
**"MODEL UNUSABLE"**, and the comparison continues with the other models.

To re-run only Gemma later, attach the earlier version's output: Qwen's
smoke drafts made from the same prompts are reused, not generated again.

## 10. Review, then merge

1. Give the reviewer `review.xlsx` (or upload `review.csv` to Google Sheets:
   **File → Import → Upload**) together with
   `llm/generation/REVIEW_GUIDE.az.md`.
2. When it comes back as CSV or XLSX, run on the Mac:

   ```sh
   python3 -I llm/generation/gen.py merge-review review.xlsx llm/data/drafts/<date>/drafts.jsonl \
       --out llm/data/drafts/<date>/reviewed.jsonl
   ```

   (Without `openpyxl` the Mac now reads and writes a plain `.xlsx` with the
   standard library: no drop-down for "decision" and no colours. CSV works too.)
3. The merge prints counts and any corrections that break a rule. Those
   rows become `needs_edit`: send them back to the reviewer and merge again.
4. Only `approved` and `edited` records may be trained on.
   `python3 -I llm/scripts/validate_data.py --training <file>` checks a
   training file.

## Troubleshooting

| Problem | What to do |
|---|---|
| Section 5 stays busy (`[*]`) after the log says the job finished, or the kernel ignores **Interrupt** | Fixed in the current notebook: the job runs fully detached (its own session; the notebook never waits on it, it only reads the status file and the log), and 60 seconds (`JOB_EXIT_GRACE_S`) after "job done" every process of the job is stopped, `SIGKILL` included. Interrupting section 5 stops the job and returns at once. If a kernel still hangs: **Run → Restart**, then run sections 1, 4 and 6: nothing is lost. |
| "Kernel died unexpectedly" during the install (an older copy of this notebook installed vLLM into the notebook's own Python) | Import the current `draft_data.ipynb` (step 4.2). Then **Run → Factory reset** (or stop the session and start a new one), so the damaged packages are gone, and **Run All**. The current notebook installs into a separate environment and never imports vLLM itself. |
| Section 3: "Could not install uv", "Could not create the virtual environment", "Package install failed" or "Installed, but 'import vllm' fails" | The last lines of the log are printed; the full log is `logs/pip_install.log` in the output. Just running section 3 again is safe: a half-made environment from an earlier attempt is cleared first. If it still fails, send the log to the team. (Section 3 uses `uv`, not `python -m venv`, because Kaggle's Python has no `ensurepip`. If uv can't download Python 3.12 it prints "using this machine's ... instead" and carries on with the system Python.) |
| Section 5: "GENERATION JOB FAILED" | The error is printed above it; the full log is `logs/generate.log` (and `generate_eager.log` after the automatic retry). Drafts made before the failure are kept and still checked. |
| "No internet" | Phone not verified, or **Internet** is off in Session options. |
| Section 2 says 1 GPU found | Session options → Accelerator → **GPU T4 x2**. |
| Out of memory while loading | Section 5 first retries by itself without CUDA graphs (`enforce_eager`). If that fails too, lower `MAX_NUM_SEQS` (e.g. 16) or set `MODEL_ID = "Qwen/Qwen3-14B-AWQ"` in section 1, then **Run All** again. |
| vLLM fails to install or import | Set `VLLM_PIP` to the version you wrote down (section 3 prints it), or `BACKEND = "transformers"` (much slower). |
| "Bundle not found" | Add the `simart-gen-bundle` dataset as an input (step 4.4). |
| Many Turkish-word or "no 'ə'" rejects | Send the smoke output to the team. The prompts get tightened, or the fallback model gets compared. |
| GPU quota used up | Wait for the weekly reset. The run resumes from `raw.jsonl` (step 8). |

# Part B: the first fine-tune (`finetune.ipynb`)

A QLoRA fine-tune of `Qwen/Qwen3-4B` (Apache-2.0) on the reviewed app-help
conversations, then base and tuned answers on the held-out test set, side by
side. You run it yourself on Kaggle, as with Part A. Nothing heavy runs on the Mac.

## B0. On the Mac: rebuild the split and the bundle (seconds, no downloads)

From the repo root:

```sh
python3 -I llm/finetune/tests/test_finetune.py   # optional: Mac checks with a fake trainer
python3 -I llm/finetune/prep.py all              # split -> check -> llm/generation/dist/simart-finetune-bundle.zip
```

`prep.py split` takes only `approved` and `edited` rows of
`llm/data/drafts/full_v2/reviewed.jsonl` and always gives the same split
(fixed seed). `prep.py check` fails if train and test share an id or a
near-duplicate. The zip holds the split, `system_prompts.json`, the
validator, the training code and the app fact sheets for B6 (24 files). It never
holds `gold.jsonl`.

## B1. Upload the bundle

**Datasets → New Dataset** → drag in `llm/generation/dist/simart-finetune-bundle.zip`
→ title `simart-finetune-bundle`, **Private** → **Create**. After a new
split or code change, upload it again as a **New Version** of that dataset.

## B2. Import and set up the notebook

1. **Code → New Notebook → File → Import Notebook** → `llm/notebooks/finetune.ipynb`.
2. Session options: **Accelerator: GPU T4 x1** (one GPU is enough; T4 x2
   also works, the second GPU stays idle). **Internet: On**.
3. **Add Input → Your Work → Datasets → `simart-finetune-bundle`**.

## B3. Smoke run first (about 15 minutes)

Section 1 is set to `MODE = "SMOKE"`: 12 training steps and 5 test questions.
Click **Save Version → Save & Run All (Commit)** and wait for the version to
finish (the Kaggle page shows it running; you can close the tab).

Then open the version → **Output**:
- `logs/train.log`: the full job log;
- `run/summary.json`: did both models answer, and is the loss falling?;
- `run/compare.html`: download and open it in a browser.

The smoke run checks that the setup works, not quality: 12 steps barely
change the model.

| Part | SMOKE | FULL (`qwen3-4b`) |
|---|---|---|
| install (uv venv, torch, transformers, peft, bitsandbytes) | 3-6 min | 3-6 min |
| model download (~8 GB) and 4-bit load | 3-5 min | 3-5 min |
| base answers | 1-2 min (5) | 10-20 min (95) |
| training | 1-3 min (12 steps) | 30-60 min (3 epochs, ~190 steps; ~1,000 examples) |
| tuned answers | 1-2 min | 10-25 min |
| **total** | **~15 min** | **~1-1.5 h** (hard stop at 4 h) |

These are estimates: nothing has run on a T4 yet. The log prints the real
step time and an ETA every few steps. `"qwen3-8b"` is about twice as slow.

## B4. Full run

In section 1 set `MODE = "FULL"` and **Save & Run All (Commit)** again. Output:

| File | What |
|---|---|
| `run/compare.html` | per test question: the reviewed reference answer, the base answer and the tuned answer, with each answer's automatic check failures in red |
| `run/summary.json` | pass rates per model, error kinds, train-loss curve, validation loss per epoch, timings, library versions |
| `run/eval.jsonl` | the same as data |
| `simart-lora-adapter.zip` | the LoRA adapter only (tens of MB). Load it on top of `Qwen/Qwen3-4B` with `peft.PeftModel.from_pretrained` |
| `logs/` | `train.log`, `pip_install.log` |

**Reading the result:** the checks only cover language, register, word forms,
length, cut-offs and leaks, not facts. Read `compare.html` against the
fact sheets (`llm/knowledge/`). A tuned model that passes more checks can
still invent app features.

**Re-checking a downloaded run on the Mac** (for example after a new check was
added): download `run/eval.jsonl` and `run/summary.json` into one folder, then

```sh
python3 -I llm/finetune/report.py rescore <folder>/eval.jsonl --out <another folder>
```

It writes a new `eval.jsonl`, `summary.json` (old pass rates kept as
`pass_rates_at_run`) and `compare.html`. No GPU needed.

**Loops:** the SMOKE run's answers looped (one word dozens of times, a
sentence repeated). The checks now fail such answers ("repetition"), and
section 1 has `REPETITION_PENALTY = 1.1` and `NO_REPEAT_NGRAM_SIZE = 24`
(tokens), applied the same way to base and tuned answers and recorded in
`summary.json`. Both also act on the prompt, so keep the n-gram size large:
reviewed answers repeat up to ~7 words of the question or of a quoted screen
label. Rebuild and re-upload the bundle (`prep.py all`, B0/B1) before the
next run.

## B6. Fact retrieval test (`MODE = "RAG_EVAL"`, about 1.5 hours, no training)

Tests whether the tuned model gets its facts right when the relevant app fact
sections are put in its prompt. Nothing is trained: the job loads `Qwen/Qwen3-4B`
in 4-bit plus the adapter from the FULL run and answers the 95 test questions
four ways:

| Variant | Model | Prompt |
|---|---|---|
| `base` | base | the record's system prompt (as in the FULL run) |
| `base_facts` | base | the same + the question's top 3 fact sections |
| `tuned` | base + adapter | the record's system prompt |
| `tuned_facts` | base + adapter | the same + the fact sections |

All four use the same generation settings (greedy, `REPETITION_PENALTY = 1.1`,
`NO_REPEAT_NGRAM_SIZE = 24`), so `tuned` here is not exactly the FULL run's
tuned answers (that run had no repetition penalty): compare the four variants of
this run with each other.

**Steps:**

1. **On the Mac:** `python3 -I llm/finetune/prep.py all`. The new bundle also
   holds `simart_ft/retrieve.py` and the fact sheets (`llm/knowledge/*.md`,
   minus the sections retrieval leaves out). Upload it as a **New Version** of
   the `simart-finetune-bundle` dataset (B1).
2. **Kaggle:** open the fine-tune notebook. If you import
   `llm/notebooks/finetune.ipynb` again, set the session options as in B2.
3. **Add the FULL run's adapter:** **Add Input → Your Work → Notebooks** → this
   fine-tune notebook → pick the **FULL** version (the one whose Output has
   `simart-lora-adapter.zip`). The notebook looks for `adapter_config.json` or
   `simart-lora-adapter.zip` anywhere under `/kaggle/input`. If it finds neither,
   section 4 stops with "RAG_EVAL needs the LoRA adapter from the FULL run".
   Keep the `simart-finetune-bundle` dataset (new version) as an input too.
4. In section 1 set `MODE = "RAG_EVAL"` (leave `MODEL = "qwen3-4b"`; the
   notebook refuses an adapter trained on another model).
   `RAG_K = 3` and `RAG_BUDGET_CHARS = 4500` (about 1,000-1,500 tokens of facts)
   are the tested defaults. `RAG_EVAL_N = 5` gives a quick check first, if wanted.
5. **Save Version → Save & Run All (Commit)**.

**Time:** about 1.5 hours (hard stop at 3 h; each variant gets an even share of the
time left).

| Part | Time |
|---|---|
| install | 3-6 min |
| model download and load, adapter load | 3-5 min |
| `base` and `base_facts` answers | 15-20 min each (the base model often runs to the 400-token limit) |
| `tuned` and `tuned_facts` answers | 13-18 min each |

The FULL run took 16 min for base and 14 min for tuned answers. The fact block
adds about 1,000-1,500 prompt tokens per question; that adds a little prefill
and a longer cache, so each `*_facts` variant takes a little longer than the plain one.

**Output** (same files as B4, plus):
- `run/compare.html`: five columns (reference + four variants). Under each question,
  the fact sections the `*_facts` answers were given.
- `run/retrieval.jsonl`: the sections per question.
- `run/summary.json`: `retrieval` (k, budget, fact block sizes) and
  `prompt_tokens` (mean and max prompt length per variant).
- No new adapter.

**The fact audit (on the Mac, after downloading `run/`):** the automatic checks
don't judge facts. To compare with the FULL run's audit (39% usable):

```sh
python3 -I llm/finetune/fact_audit.py prepare <run>/eval.jsonl --out <audit dir> \
    --calibrate llm/finetune/full/eval.jsonl --calib-from llm/finetune/full/fact_audit.jsonl --calib-n 15
#   -> <audit dir>/input_{A,B,C}.jsonl + BRIEF_{A,B,C}.md: 380 blind answers (95 x 4) + 15 already-judged ones
#   a reader (person or read-only auditing agents, one per area) writes <audit dir>/out_{A,B,C}.jsonl
python3 -I llm/finetune/fact_audit.py merge <audit dir> --out <run>/fact_audit.jsonl
#   -> usable (correct + minor) per variant, category and audience; calibration agreement
```

The answers are blind (an opaque key per answer; the variant is only in
`key.json`), and the readers see the conversation without the system prompt or
the facts, so they can't tell which variant they judge. The 15 calibration
answers were judged in the first audit; the merge reports how often this round's
readers agree with it.

**Note on `NO_REPEAT_NGRAM_SIZE`:** it counts the prompt, so a `*_facts` answer
can't copy a 24-token run (roughly 60-80 characters of Azerbaijani) word for word
from the fact block. Short labels are unaffected. If `*_facts` answers look
garbled where they quote long screen texts, run again with
`NO_REPEAT_NGRAM_SIZE = 0` and compare.

## B7. Training with facts (`FACTS = True`, FULL; done 2026-12-16, 6.4 h of training for 3 epochs)

Added 2026-12-15. The model is trained on conversations whose system prompts carry the app facts that
retrieval gives the question, plus one rule line for the audience. At answer time it gets the facts the same way.

The rule line (after the facts, in the system prompt):

- child: «Yalnız bu faktlara əsasən cavab ver. Faktlarda olmayan düymə, səhifə
  və ya bölmə adı çəkmə. Faktlarda cavab yoxdursa, bilmədiyini açıq de və uşağa
  bunu valideyninə deməyi məsləhət gör. Faktlar ingiliscədir, cavabı Azərbaycan
  dilində yaz.»
- parent: the same, but «... açıq de və valideynə «Əlaqə» səhifəsindən SİMART
  komandasına yazmağı təklif et. ...»

**The splits** (all three are in the bundle; `FACTS_SPLIT` picks one):

| Split | Train | Test | What |
|---|---|---|---|
| `app_help_v2` | 867 | 95 | v1's conversations as they are, with facts (the same test ids as every earlier run) |
| `app_help_v3` (default) | 987 | 109 | v2 + 14 reference answers corrected by ZAHRA (`--replace`, all test records) + 141 reviewed "facts don't cover it" conversations (`--extra`: 120 train, 14 test; 7 train near-duplicates dropped) |

**v3's test set differs from the earlier runs.** Keep this in mind when comparing:

- 14 of the 95 old questions now have corrected reference answers. Two of them (`exam_times-00048`,
  `habits_xp-00119`) were cut to their first exchange, so their question is shorter too.
- 14 test questions are new (`gaps_*`).
- `lessons-00035` keeps its old flagged reference: its correction answers both of its questions without markers,
  so it was left out.
- For a like-for-like comparison with B6, compare only the 81 unchanged old ids, or run on `app_help_v2`.

**On the Mac** (already done on 2026-12-15; repeat only if a sheet changes):

```sh
python3 -I llm/generation/gen.py apply-ref-fixes llm/data/drafts/full_v2/reference_fixes_reviewed.xlsx \
    llm/data/drafts/full_v2/reviewed.jsonl --out llm/data/drafts/full_v2/reference_fixed.jsonl \
    --first-exchange @llm/data/drafts/full_v2/reference_first_exchange.txt \
    --provenance "Corrections hand-written by the reviewer ZAHRA (user-confirmed, 2026-12-15)"
python3 -I llm/generation/gen.py merge-review llm/data/drafts/gaps/review_reviewed.xlsx \
    llm/data/drafts/gaps/drafts.jsonl --out llm/data/drafts/gaps/reviewed.jsonl \
    --first-exchange @llm/data/drafts/gaps/first_exchange.txt \
    --provenance "Corrections hand-written by the reviewer ZAHRA (user-confirmed, 2026-12-15)"
python3 -I llm/finetune/prep.py all     # v1, v2, and v3 (from the two files above), checks, bundle
```

(`apply-ref-fixes` exits with 1 because `lessons-00035` is reported and left out; the other 14 are written.)
Upload `llm/generation/dist/simart-finetune-bundle.zip` as a **New Version** of the
`simart-finetune-bundle` dataset (B1).

**What happened on the first try (2026-12-15).**

- The run spent 37 minutes on `base_facts` answers (2,217 s for 109; 50/109 passed the automatic checks).
- It then ran out of GPU memory at the first training step: "Tried to allocate 3.13 GiB", with 12.58 GiB in use,
  batch 2.
- Cause: the loss computed float32 logits over the whole 151k-word vocabulary for every position
  (2 × 2,816 × 151,936 × 4 bytes ≈ 3.2 GiB, plus fp16 copies and gradients).
- `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` was already set; fragmentation was small (139 MiB).

**Fixed since then:**

- **Batch 1 × 16 with FACTS** (the same effective batch of 16).
- **Answer-only loss** (`ANSWER_LOSS = True`): the LM head runs only on the answer tokens, in float32, so logits
  memory drops from ~3-6 GiB to ~0.3 GiB. The job first checks that it gives the same loss as the model's own on
  a short example, and falls back to the model's own loss if not.
- **Preflight** (in the first ~10 minutes, before anything is answered or trained):
  - one `generate` on the 8 longest test prompts with all 400 new tokens;
  - one forward+backward on the longest training example.
  - If either doesn't fit, or the step peaks within 1 GiB of the card's memory, the job stops with stage
    `preflight_failed` and says what to lower. `summary.json` → `preflight` has the peaks.
- **All answers run after training:** tuned variants first, then base variants with the adapter off.
- **Length:** the longest training example is 2,761 tokens (max_len 2,816), so no record exceeds 3,072 and
  `MAX_LEN_CAP` doesn't cut anything.

**Kaggle:** section 1 of `finetune.ipynb` for the rerun:

```python
MODEL = "qwen3-4b"
MODE = "FULL"
FACTS = True
FACTS_SPLIT = "app_help_v3"
FACTS_BASE = False     # reuse the first try's base_facts (merged on the Mac, below)
ANSWER_LOSS = True
# leave BATCH_SIZE = 4, GRAD_ACCUM = 4: with FACTS the notebook switches them to 1 x 16
```

Leave the rest as it is. With `FACTS = True` the notebook sets:

- batch 1 × 16;
- `MAX_LEN_CAP` 3,584 (the job picks 2,816 from the data);
- a hard stop at 10.5 h;
- 50 minutes reserved for the answers (95 with `FACTS_BASE = True`).

No adapter input is needed. **Save Version → Save & Run All (Commit)**, with GPU T4 x2 (one is used) and
Internet on.

**Time** (estimated from the measured runs, not yet measured for batch 1):

| Part | Time |
|---|---|
| install, model load | 6-10 min |
| preflight (8 × 400-token answers + 1 training step) | 3-6 min |
| training: 1,109 examples, ~2.0M tokens per epoch, 3 epochs, 210 optimizer steps (FULL v1: 2.5 ms per token at batch 4; batch 1 on ~1,800-token sequences keeps the GPU about as busy, and the answer-only loss saves ~10%) | about 4-5 h |
| validation loss, 3 times (64 examples) | ~5 min |
| `tuned_facts` answers (109) | 18-25 min |
| `tuned` answers (109; FULL v1: 8.6 s each) | 15-18 min |
| total | about 5-6 h (hard stop 10.5 h; Kaggle's limit is 12 h) |

`FACTS_BASE = True` would add about 37 min (measured: 2,217 s for 109 `base_facts` answers).

**Quota:** the first try used about 45 minutes. This run is expected to take 5-6 h (at most 10.5 h), so the week's
total stays well under 30 GPU hours. A preflight failure costs only about 15 minutes.

**Download** (the version's **Output** tab):

- `run/` (the whole folder):
  - `summary.json`: pass rates, loss per epoch, `preflight`, and `retrieval_check` (it must say `different: 0`);
  - `eval.jsonl`: every answer, with `facts_sections`;
  - `compare.html`;
  - `retrieval.jsonl`.
- `simart-lora-adapter.zip`: the adapter.
- `logs/train.log`.

**Add the first try's base_facts answers (on the Mac):**

```sh
python3 -I llm/finetune/report.py merge-answers <new run> llm/finetune/facts_run --tags base_facts \
    --test llm/data/splits/app_help_v3/test.jsonl --out <new run>_merged
```

It refuses ("NOT COMPARABLE") unless all of these match:

- model, split and generation settings (greedy, 400 tokens, repetition penalty 1.1, no-repeat 24);
- every question, reference answer and fact section, checked against the split's test file too;
- neither run had a retrieval difference.

The first try's answers already match the current `app_help_v3` (checked: 109/109). They were made from the
freshly loaded base model, as a FACTS_BASE answer would have been before.

**After:** run the fact audit as in B6 (`fact_audit.py prepare <run>/eval.jsonl ...`). Compare `tuned_facts` with
B6's `tuned_facts` (76% usable) and `tuned` (38%), on the 81 unchanged old ids, and separately on the 14 gaps
questions.

## B8. The next retrain: `app_help_v4`, 2 epochs (after the gaps2 review)

Planned 2026-12-16, after the audit of the B7 run (`llm/finetune/facts_run2_merged/FACT_AUDIT.md`):

- **Results:** tuned_facts was 79% usable.
- **Eval loss:** best at step 140, the end of epoch 2: 0.783 → 0.714 → 0.733.
- **Train loss:** fell to 0.42 in epoch 3. That is overfitting, and the kept adapter was the epoch-2 one anyway.

**What changed since B7:**

- **The lookup** (`retrieve.py`, second round): the 7 retrieval misses of the audit are fixed, and the 14 fixed
  earlier stay fixed (`tests/test_finetune.py` `RETRIEVAL_TARGETS`).
  - Recall on v3 test (hit@1/3/5): 0.60/0.85/0.89 → 0.65/0.87/0.90.
  - Recall on v3 train: 0.63/0.83/0.87 → 0.64/0.83/0.88.
  - Recall on v1 test: 0.66/0.92/0.94 → 0.72/0.94/0.95.
  - Across all 1,096 v3 questions, 6 more get a needed section among their picks and none lose one.
- **The splits were retrieved again with it** (same ids, same sides). 14 of v3's 109 test questions now get
  different sections than in B7. So **B7's base_facts answers can no longer be merged** into a new run:
  `merge-answers` correctly says "fact sections differ".
- **`app_help_v4`** = v3 + the reviewed gaps2 records. The gaps2 file is split on its own with the same seed, so
  every v3 record keeps its side.
  - Expect about 6 gaps2 test questions (at least 3 per category) and about 55 train.
  - The 109 v3 test questions are all still there, for comparison.
- **The notebook's defaults:** `FACTS_SPLIT = "app_help_v4"`, and `EPOCHS = None`, which means 2 with FACTS and
  3 without. The hard stop is 8 h with 2 epochs. If `app_help_v4` is not in the bundle, the notebook stops at once
  and says so.

**Kaggle, section 1:**

```python
MODEL = "qwen3-4b"
MODE = "FULL"
FACTS = True
FACTS_SPLIT = "app_help_v4"
FACTS_BASE = False     # base_facts is known (58% usable); True adds ~40 min if a fresh comparison is wanted
ANSWER_LOSS = True
EPOCHS = None          # = 2 with FACTS
```

**Time.** The estimate is scaled from B7's measured timings:

- 3 epochs took 22,988 s, about 7,660 s per epoch, or 6.9 s per training example per epoch.
- v4 has about 1,165 training examples (1,109 + ~55).

| Part | Time |
|---|---|
| install, model load | 6-10 min |
| preflight | ~3 min (measured 185 s) |
| training, 2 epochs | about 4.3-4.5 h |
| final validation loss | ~2 min |
| `tuned_facts` answers (~115) | ~30 min (measured 1,742 s for 109) |
| `tuned` answers (~115) | ~13 min (measured 722 s for 109) |
| **total** | **about 5.3-5.5 h** (hard stop 8 h) |

That is about 2.1 h less than with 3 epochs.

**After:**

1. Run the fact audit (B6/B7 procedure, `fact_audit.py`; the gaps2 categories go to area D).
2. Compare tuned_facts with B7's 79% (86% on the 81 unchanged questions) on the same 109 questions.
3. Look separately at the parent gaps questions: are they sent to «Əlaqə»?

## C. The model for the tester Space (`hf_convert.ipynb`, about 2.5–4 hours)

Merges the facts_run3 adapter into Qwen3-4B, converts it to GGUF with llama.cpp, makes Q4_K_M, Q5_K_M and Q8_0,
answers 20 test questions with each on 2 CPU threads through the Space's own code, and uploads the GGUFs to your
private HF model repo (Kaggle secret `HF_WRITE_TOKEN`). Inputs, settings and every step:
`llm/serve/hf_space/CPU_OPTION.md`, step 3. (Only for the CPU option: the tester Space now runs on ZeroGPU with the adapter as is, no Kaggle step; see `llm/serve/hf_space/README.md`.)

## B5. If something fails

| Problem | What to do |
|---|---|
| "TRAINING JOB FAILED (stage load_failed)" | The error is printed. A library version problem: send `logs/train.log` to the team (the versions are pinned in `PIP_PACKAGES`, section 1). |
| stage `preflight_failed` | The memory check before training didn't fit (nothing was trained or answered). The message names the step: for the training step set `BATCH_SIZE = 1`, `GRAD_ACCUM = 16` (FACTS already does), or `MAX_LEN_CAP = 3072`; for answering set `EVAL_BATCH_SIZE = 4`. |
| "CUDA out of memory" in the log | Section 1: `BATCH_SIZE = 2`, `GRAD_ACCUM = 8` (or 1 and 16), same effective batch, then run again. |
| stage `nan_loss` | fp16 overflow. Section 1: `LEARNING_RATE = 1e-4`, then run again. |
| stage `model_unusable` | The base model gives empty answers in float16 on this GPU. Send the log to the team. |
| "time limit reached" | The job stopped at `TIME_BUDGET_HOURS`. Files written so far (the adapter, the answers made so far) are still reported. |
| "Bundle not found" | Add the `simart-finetune-bundle` dataset (B2.3). After a code change, upload the new zip as a New Version. |
| "RAG_EVAL needs the LoRA adapter" | Add the FULL version's output as an input (B6, step 3). |
| "The bundle has no llm/knowledge/*.md" | The bundle is older than B6: rebuild it with `prep.py all` and upload a New Version. |
