# SİMART tester page on Modal

A chat page for a few outside testers. It runs the final model:

- **Model:** Qwen3-4B with the `facts_run3` LoRA adapter.
- **Facts:** the app's fact retrieval, as in training.
- **Feedback:** 👍/👎 with an optional comment on each answer, saved for review.

You create the Modal account, log in and deploy. Nothing here does that for you.

| File | What it is |
|---|---|
| `modal_app.py` | the Modal app: a GPU model class and the web page/API |
| `demo_core.py` | a shim for `llm/serve/shared/serve_core.py`: everything except the model (retrieval wiring, loop guard, feedback log, rate limits), shared with the Hugging Face Space |
| `../shared/page.html` | the page, shared with the Space (Azerbaijani UI copy for testers, not training data) |
| `export_feedback.py` | downloaded feedback → `feedback.jsonl` + `feedback.xlsx` |
| `tests/test_demo.py` | Mac checks, no GPU or account: `python3 -I -B llm/serve/modal_demo/tests/test_demo.py` |

## How it works

- **The page and API** run in a small CPU container. A page load never starts the GPU.
  - The GPU starts when a tester enters the code (a warm-up) or asks a question.
  - It stops after 2 minutes without questions.
- **What happens to a question:**
  1. The tester code and the rate limits are checked.
  2. The fact sections are retrieved with `llm/finetune/simart_ft/retrieve.py`: k=3, 4,500 characters, the same rule line and system prompt per audience as in training.
  3. The GPU model answers: greedy, repetition_penalty 1.1, no_repeat_ngram_size 24, at most 400 new tokens, thinking off. These are the eval's settings.
  4. The loop guard runs (below).
  5. The exchange is written to the Volume.
- **Same prompts as the test answers:** the tests rebuild all 118 `app_help_v4` test prompts through the page's code. All 118 are byte-for-byte the prompts the test answers were generated from, with the same fact sections as `facts_run3/run/retrieval.jsonl`.
- **Facts are checked before deploying:** `modal deploy` first writes the fact sheets into `_build/knowledge/` and checks that the retrieval still matches the adapter's split. If `retrieve.py` or the sheets changed since the adapter was trained, it refuses to deploy.
  - The sheets are the bundle copies: staff-only, internal and sample-answer sections are removed, as in the Kaggle bundle.
- **Loop guard:** an answer is replaced if it loops, stops at the 400-token limit, is empty or contains thinking text.
  - The replacement is the plain "don't know" answer, copied from reviewed answers in `llm/data/drafts/gaps2/reviewed.jsonl`.
  - Parent: «Bu barədə dəqiq məlumatım yoxdur. «Əlaqə» səhifəsindən SİMART komandasına müraciət edə bilərsiniz.»
  - Child: «Bu barədə əmin deyiləm. Valideynindən kömək istəyə bilərsən.»
  - The record keeps the original answer and why it was replaced, and the container log shows `loop guard fired`.
  - On the run3 test answers it fires only on the one known loop, gaps2_unknown-00044 (the country list).
- **What the feedback log stores** (Volume `simart-demo`, `/feedback/<date>/<id>.json`, plus `<id>.rating.json`):
  - when and for whom: time, audience;
  - what was asked and answered: question, number of earlier turns, the previous answer's id, retrieved section titles, answer, `finish_reason`, seconds;
  - the guard: whether it fired, why, and the replaced answer;
  - the tester's rating and comment.
  - It stores no IP address, browser data or session id. E-mail addresses and phone numbers typed by mistake are replaced with `[silindi]` before saving.
- **Limits** (all can be changed, see step 4):
  - a tester code is required;
  - 6 questions a minute per open page and 30 a minute in all;
  - 300 answers a day, counted in a Modal Dict so the count survives restarts;
  - questions up to 500 characters, and the last 3 exchanges are sent as context.
- **Scale:** min 0 containers and max 1 for both the GPU and the web part, so testers' questions wait in line for the one GPU.

### Why transformers with the merged adapter (not vLLM)

The GPU is a T4, Modal's cheapest. The model runs in fp16 (the T4 has no bf16), with the adapter merged into the base at start-up.

1. **It decodes exactly like the eval.** It uses the same library versions as the training run (torch 2.6.0, transformers 4.52.4, peft 0.15.2) and the same `generate()` call. vLLM has no `no_repeat_ngram_size`, so its answers would differ from the ones that were audited.
2. **Cold starts are shorter.** With min 0 containers every quiet spell ends in a cold start, and vLLM adds engine start-up and CUDA-graph capture to each one. vLLM's speed advantage is throughput across many users at once, which a handful of testers don't need.
3. **Less risk on a T4.** Recent vLLM targets newer GPUs, and LoRA in fp16 on a T4 is the least-tested path.

Merging removes the adapter's extra cost per token.

**One difference from the audit:** the training run's test answers came from the 4-bit (nf4) base with the adapter unmerged. fp16 merged is usually as good or slightly better, but it is not the exact setup that was audited. Two ways to check:
- `compare` (step 6) measures how often the answers come out the same;
- `Model(quant="4bit")` reproduces the audited setup exactly. It is slower and only used by `compare --quant 4bit`.

## Steps

All commands run from the repo root (`~/Projects/simart`).

### 1. Install the Modal CLI and log in (you do this)

```
python3 -m venv ~/.venvs/modal
source ~/.venvs/modal/bin/activate
pip install modal
modal setup          # opens the browser; you log in or create the account yourself
```

### 2. (Optional) Note the adapter's checksum

```
shasum -a 256 llm/finetune/facts_run3/simart-lora-adapter.zip
```

The model prints the first 16 characters of the same checksum when it starts (step 5 logs), so you can see it loaded the right file.

### 3. Upload the adapter to a Modal Volume

```
modal volume create simart-demo
modal volume put simart-demo llm/finetune/facts_run3/simart-lora-adapter.zip /adapter/simart-lora-adapter.zip
```

The 122 MB zip goes only to your Modal Volume. It is git-ignored and never added to the image or the repo.

### 4. Create the tester code (a Modal Secret)

Pick a code of at least 8 characters, for example from `python3 -c "import secrets; print(secrets.token_urlsafe(9))"`. Then either:

```
modal secret create simart-demo-access TESTER_CODE=<the code>
```

or create it in the dashboard under Secrets, which keeps the code out of your shell history. Use the name `simart-demo-access` and the key `TESTER_CODE`.

- **Optional keys** in the same secret: `ANSWERS_PER_DAY` (default 300), `PER_SESSION_PER_MIN` (6), `GLOBAL_PER_MIN` (30).
- **Changing the code later:** run `modal secret create simart-demo-access TESTER_CODE=<new> --force`, then deploy again (step 5).

### 5. Deploy and get the link

```
modal deploy llm/serve/modal_demo/modal_app.py
```

- **The first deploy takes longer (estimate: 5–10 minutes):** Modal builds two images and downloads Qwen3-4B (about 8 GB) on its own servers, not on the Mac. Later deploys reuse them.
- **The link:** the output shows the page URL, like `https://<your-workspace>--simart-demo-web.modal.run`. It is also under Apps → simart-demo in the dashboard.
- **Try it before sharing:**
  1. Open the link and enter the code.
  2. Ask one question as a parent and one as a child.
  3. Rate one answer.
  4. Look at the logs with `modal app logs simart-demo`. You should see `model ready (fp16) … adapter sha256 …`, and no question text.

Send testers the link and the code separately.

### 6. (Optional) Compare with the audited answers

```
modal run llm/serve/modal_demo/modal_app.py::compare --n 20
modal run llm/serve/modal_demo/modal_app.py::compare --n 20 --quant 4bit
```

This answers 20 of the 118 test questions on the deployed GPU and writes `_build/compare_<quant>.jsonl`. It reports:
- how many answers have the same text as the run3 test answer;
- how many pass the automatic checks;
- how many trip the loop guard;
- the seconds per answer.

Cost: a cold start plus about 20 × 5 s on the T4, under $0.10 per run (estimate). Use `--n 118` for the full set.

### 7. Set a spending limit (you do this, in the dashboard)

In the Modal dashboard, open the workspace settings (Usage and billing) and set a **Workspace budget** for the month, for example $25. Modal's pricing page describes it as the way to limit monthly spend.

- The Starter plan's free $30 of compute per month is used first.
- **Check before you start:** whether a payment method is on file, and what the billing page says happens at the limit.

The daily cap of 300 answers is a second guard, but on its own it would allow more than $30 a month.

### 8. Export the feedback

```
modal volume get simart-demo /feedback llm/serve/modal_demo/_feedback
python3 -I llm/serve/modal_demo/export_feedback.py llm/serve/modal_demo/_feedback \
    --out llm/serve/modal_demo/_feedback/feedback.jsonl --xlsx llm/serve/modal_demo/_feedback/feedback.xlsx
```

`_feedback/` is git-ignored. Testers' questions are for finding where the model fails, not training data. Turning any of them into training data would need its own decision and review.

### 9. Stop or delete

```
modal app stop simart-demo                 # the link stops working; nothing runs or costs anything
modal volume delete simart-demo            # deletes the adapter copy AND the feedback: export first
modal dict delete simart-demo-limits
modal secret delete simart-demo-access
```

All four can also be done in the dashboard. Without `stop`, an idle app costs nothing: min containers is 0. Only the Volume's storage stays, and it is a few hundred MB.

## Cost and speed (all estimates; check them with step 6 and the dashboard)

| | estimate | basis |
|---|---|---|
| T4 price | $0.54/hour | Modal pricing page, December 2026: $0.000150/s |
| GPU container while up | about $0.60/hour | T4 plus its CPU and memory |
| Web container while up | about $0.03/hour | 0.5 core, 1 GiB, stops 5 min after the last request |
| Cold start (first answer after a quiet spell) | 45–120 s | container start, 8 GB of weights to the GPU, merge, one warm-up token |
| Seconds per answer, warm | 4–8 s typical, about 20 s at the 400-token limit | about 1,800–2,600 prompt tokens and a 70–90 token answer at roughly 20 tokens/s in fp16 |
| Cost per tester session | about $0.10–0.15 | 1.5 min start, 10 min of questions, 2 min idle |
| Answers covered by the free $30 a month | about 2,000–3,000 in normal use, up to about 20,000 if back to back | about 45 GPU-hours |

- **The answer time is an estimate.** The training run's 15 s per answer came from a batch of 8 in 4-bit and isn't a one-question figure. `compare` prints the real one.
- **The warm-up has a cost:** a tester who enters the code but never asks still costs one cold start plus the 2-minute idle window, about $0.03.

## Checked on the Mac (no GPU, no account)

`python3 -I -B llm/serve/modal_demo/tests/test_demo.py` checks:

- **Fact sheets:** the shipped sheets index exactly like the repo's, and the retrieval sha matches `app_help_v4`.
- **Prompts:** all 118 test prompts and their section lists are identical to the training run's, with both the repo's sheets and the shipped ones.
- **Generation settings:** they match `facts_run3/run/summary.json`.
- **The fallback answers:** both are reviewed answers.
- **Loop guard:**
  - it catches a loop, the token limit, empty answers and thinking text;
  - on run3's test answers it fires only on the known loop.
- **Feedback records:**
  - exact fields, no identifiers;
  - masking of e-mails and phone numbers;
  - rating validation.
- **Rate limits:** per page, global, the daily cap, and the reset the next day.
- **The whole request path with a fake model:**
  - it checks the facts block, history and the guard, and refuses bad input with 400 and too many questions with 429;
  - ratings and re-ratings work;
  - the export to JSONL and XLSX works.
- **Modal settings,** read through a stand-in for the `modal` package:
  - min 0 and max 1 containers;
  - the GPU type and scale-down window;
  - web concurrency;
  - the secret;
  - no adapter, `.env` or run folder in the image.
- **The page:** no outside resources, the privacy note, a message for every error code, the controls.

## Only a real deploy can check

- **Modal API names:** the code follows Modal 1.x as documented in December 2026 (`min_containers`, `max_containers`, `scaledown_window`, `@modal.concurrent`, `modal.parameter`, `Image.add_local_dir`), but it has never run against Modal.
- **Builds:** the image build and the model download.
- **Quality in fp16:** that fp16 with the merged adapter loads without fp16 trouble (the start-up check fails loudly on an empty answer), and how close its answers are to the audited 4-bit ones (step 6).
- **The estimates:** real cold-start, per-answer and cost figures.
- **The live page:** the page in a real browser through the Modal URL, the Volume and Dict writes, and the daily counter across restarts.
