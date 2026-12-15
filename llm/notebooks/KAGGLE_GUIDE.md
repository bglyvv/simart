# Drafting SİMART training data on Kaggle: step by step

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

   (Reading `.xlsx` needs `openpyxl`. Without it, have the reviewer save
   or export the sheet as CSV.)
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
