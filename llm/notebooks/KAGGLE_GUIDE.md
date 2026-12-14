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

## 5. Smoke test: about 20 drafts (≈ 30–45 minutes)

The notebook is split into numbered sections ("## 1. Settings", "## 2. ...").
Section 1 already has `FULL_RUN = False`. Click **Run All**.

What happens: section 2 checks that both GPUs and the internet are there,
then the notebook installs vLLM (3–6 min). **Write down the vLLM version
that section 3 prints**: vLLM is unpinned for now, and if a later release
breaks on the T4 you'll pin this one (`VLLM_PIP = "vllm==<version>"`). It
then downloads the model
(about 19 GB, 5–10 min), loads it on both GPUs, then drafts 20
conversations across 20 categories.

Read the output of section 6 (the smoke test):

- **"smoke: 20 outputs, N passed"**: expect most to pass. Many "parse"
  rejects mean the model isn't returning clean JSON.
- **The printed drafts**: is the Azerbaijani natural? Any Turkish words? Are
  the app facts right? Is the safety behaviour right?
- **"speed" and "rough full-run estimate"**: this tells us the real GPU
  hours. The estimate is pessimistic, because the full run batches more
  prompts at once.

You can also download `smoke/review.csv` from the **Output** panel and
look at it.

If something is off, stop here and send the smoke output (section 6 text) to
the team. Fixes go into the specs, and then you upload a new bundle version.

## 6. Full run: about 6,090 drafts (estimated 5–10 GPU hours)

1. In section 1 set `FULL_RUN = True`.
2. Top right: **Save Version** → **Save & Run All (Commit)** → **Save**.
   This runs in the background, so you can close the browser.
3. The run stops cleanly after 11 hours (`TIME_BUDGET_HOURS`), before
   Kaggle's 12-hour limit, and still writes all outputs.

To follow it, open **View Active Events** (bottom left) or the version's
log.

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
   version (its output holds `raw.jsonl`).
3. In section 1 set `RESUME_REQUIRED = True`. The run then stops at once
   if the earlier output isn't attached, instead of starting again from
   draft 0. (Without it, section 4 prints a loud "NO EARLIER raw.jsonl
   FOUND" warning.)
4. **Save & Run All (Commit)** again. The notebook copies the old
   `raw.jsonl`, skips the drafts already done, and continues. Every batch is
   saved as it finishes, so a cut session loses at most one batch.

## 9. Quota

Kaggle gives about **30 GPU hours a week** (the meter is under your
profile → Settings, or on the notebook's session panel; it resets weekly).
A session can run at most 12 hours.

Our estimate for the full run with `Qwen3-32B-AWQ` is **5–10 GPU hours**,
plus about 1 hour for the smoke test. That fits in one week's quota. With
the fallback `Qwen3-14B-AWQ` it is roughly half. The smoke test prints the
measured speed; trust it over this estimate. Based on what we know, a
"T4 x2" session counts like one GPU session, but check the meter after the
smoke test.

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
| "No internet" | Phone not verified, or **Internet** is off in Session options. |
| Section 2 says 1 GPU found | Session options → Accelerator → **GPU T4 x2**. |
| Out of memory while loading | Section 5 first retries by itself without CUDA graphs (`enforce_eager`). If that fails too, lower `MAX_NUM_SEQS` (e.g. 16) or set `MODEL_ID = "Qwen/Qwen3-14B-AWQ"` in section 1, then **Restart & Run All**. |
| vLLM fails to install or import | Set `VLLM_PIP` to the version you wrote down (section 3 prints it), or `BACKEND = "transformers"` (much slower). |
| "Bundle not found" | Add the `simart-gen-bundle` dataset as an input (step 4.4). |
| Many Turkish-word or "no 'ə'" rejects | Send the smoke output to the team. The prompts get tightened, or the fallback model gets compared. |
| GPU quota used up | Wait for the weekly reset. The run resumes from `raw.jsonl` (step 8). |
