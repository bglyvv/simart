# SİMART tester page on a Hugging Face ZeroGPU Space

A link for a few outside testers: `https://huggingface.co/spaces/bglyv/simart-tester`. Testers need the tester code.

- **Model:** the audited setup, with no conversion. Qwen/Qwen3-4B comes from the Hub, and the facts_run3 LoRA adapter (unmerged, peft) comes from the private repo `bglyv/simart-qwen3-4b-run3-gguf`. It loads in 4-bit nf4 with fp16 compute, as in the audit, and decodes with the eval's settings.
- **Request path:** the same as the Modal and CPU versions, from `llm/serve/shared/`. That covers retrieval, prompts, the loop guard, the tester code, rate limits and feedback.
- **Hardware:** ZeroGPU (HF PRO). A GPU is attached only while an answer is being written.

The user makes the tokens, pastes the secrets and runs `hf auth login`. The coordinator uploads and pushes with the commands below. Nothing in this folder logs in or uploads by itself.

The GGUF-on-CPU variant is kept as an option in `CPU_OPTION.md`. Package it with `package_space.py --target cpu`.

## What is where

| | |
|---|---|
| `llm/serve/shared/serve_core.py` | The one request path every demo uses: retrieval (k=3, 4,500 chars, checked against app_help_v4 when packaging), system prompts, loop guard, rate limits, feedback records. `page_text()` gives the UI copy from `page.html`. |
| `llm/serve/shared/hf_backend.py` | transformers + peft: loads the model (nf4 / bf16 / fp16) and streams answers with the eval's exact settings. |
| `llm/serve/shared/page.html` | The Azerbaijani UI copy for testers (not training data). The ZeroGPU UI takes every string from here. |
| `llm/serve/shared/export_feedback.py` | Turns feedback into `feedback.jsonl` + `feedback.xlsx`. |
| `llm/serve/hf_space/zerogpu_app.py` | The Space: Gradio 5.50 UI, tester code, `@spaces.GPU` answer stream, hidden `compare` endpoint. |
| `llm/serve/hf_space/hf_feedback.py` | Feedback folder plus a `CommitScheduler` pushing it to the private dataset (shared with the CPU option). |
| `llm/serve/hf_space/compare_space.py` | Mac: answers 20 v4 test questions through the live Space and compares them with the audited facts_run3 answers. |
| `llm/serve/hf_space/package_space.py` | Writes the Space's files to `_build/space/`. |
| `llm/serve/hf_space/space_files_zerogpu/` | The Space card (`README.md` with the YAML) and `requirements.txt`. |
| `llm/serve/hf_space/tests/test_zerogpu.py` | Mac checks with stand-ins. Also run `test_space.py` and `llm/serve/modal_demo/tests/test_demo.py`. |

## Choices

**A Gradio UI, not our `page.html` mounted on Gradio's server.**
- ZeroGPU charges each GPU call to the visitor who made it. It reads an `X-IP-Token` header that Hugging Face's proxy adds to Gradio's own requests.
- A plain `fetch()` from `page.html` doesn't carry it. Without it, `spaces` puts every call in one "Space-anonymous" bucket, which runs out after a few answers. This is in the `spaces` 0.53 source and a published fix in another Space.
- So the UI is built in Gradio with the same elements as the page:
  - the test/privacy note;
  - the code field;
  - the "Kim soruşur?" audience switch;
  - "Yeni söhbət";
  - the streamed answer;
  - 👍/👎 and a comment for the latest answer.
- Every text comes from `page.html` (`serve_core.page_text()`), so there is still one copy of the UI text. A test fails if the UI shows a string that isn't there.
- Two strings were added to the page's `T` for this Space: `gpu_quota` and `rated_last`.
- Gradio shows its own queue position ("queue: 2/3") in English. Azerbaijani isn't among Gradio's languages, so «Növbədə: N» from the page isn't used here.

**Gradio 5.50.0, not 6.x.**
- Gradio 6 needs `huggingface_hub>=1.16`, and the audited `transformers==4.52.4` refuses `huggingface_hub>=1.0`.
- 5.50 runs with the training run's exact transformers/peft/accelerate versions. ZeroGPU supports Gradio 4+.

**Precision: nf4 by default (the audit's own load), with an automatic bf16 fallback.**
- The audit ran 4-bit nf4 (double quantization, fp16 compute) with the adapter unmerged. `hf_backend.load("nf4")` uses the same `BitsAndBytesConfig`, and the adapter stays unmerged.
- `spaces` 0.53 supports bitsandbytes 0.46 and later; it falls back to a legacy patch below that.
- Older forum reports say 4-bit loading on ZeroGPU could fail. If it fails at start:
  - the Space loads bf16 instead;
  - it logs `4-bit load failed … loading bf16 instead`;
  - every feedback record and the compare summary carry `[bf16, nf4 failed]`.
  - the log line also names the file and line where 4-bit failed (bitsandbytes, transformers or peft).
- **Startup never touches the real GPU.** ZeroGPU has no GPU outside `@spaces.GPU`; it only pretends `cuda` exists and holds "cuda" weights in CPU memory until a GPU call. So the base model is placed with `.to("cuda")` / `device_map={"": "cuda"}` (intercepted by `spaces`), and the adapter file is read into CPU memory (`torch_device="cpu"`), then copied into LoRA layers that sit on their base layer's device. The first live start crashed because peft, seeing `cuda` "available", asked safetensors to load the adapter straight onto a GPU that wasn't there (`No CUDA GPUs are available`), in both nf4 and the bf16 fallback.
- Quantizing inside the GPU call instead isn't workable: each `@spaces.GPU` call runs in a forked worker, so the quantized weights would never reach the main process and would be rebuilt on every call.
- `NF4_FALLBACK=0` turns this off. `MODEL_PRECISION=bf16` chooses bf16 outright: it is faster, but not the audited precision.
- Even nf4 won't reproduce the audit exactly. The audit generated in batches with left padding on a T4. `compare_space.py` shows how close it gets.

**What runs on the GPU:**
- Only generation runs under `@spaces.GPU(duration=GPU_DURATION)`, default 40 s.
- Checks, retrieval, the guard, the rate limits and the feedback write run in the main process. So the limits and the feedback lock work, and quota is spent only on generation.
- The model is placed on `cuda` at start, as the ZeroGPU docs ask.

**Decoding:** exactly the eval's.
- greedy, `repetition_penalty 1.1`, `no_repeat_ngram_size 24`, `max_new_tokens 400`;
- temperature/top_p/top_k cleared, so Qwen3's own sampling defaults can't apply;
- thinking off; stop at `<|im_end|>`;
- the answer is decoded from the token ids, not from the stream.

The loop guard stays on top, as in every version.

## ZeroGPU quota: how many answers a tester gets

From the Hugging Face ZeroGPU docs, read on 2026-12-16 (`huggingface.co/docs/hub/spaces-zerogpu`). The `spaces` 0.53.0 source agrees on 40 min for PRO.

| Visitor | Included daily GPU time | Queue priority |
|---|---|---|
| Not logged in to Hugging Face | 2 minutes | low |
| Free HF account (logged in) | 5 minutes | medium |
| PRO (e.g. you, and `compare_space.py` with your token) | 40 minutes, more with prepaid credits at $1 per 10 min | highest |

**How the quota works:**
- It resets 24 hours after the visitor's first GPU use.
- It belongs to the **visitor**, not the Space owner. Your PRO doesn't give testers more; I found no documented way to pay for visitors' use.
- A call starts only if the visitor has at least the requested duration left: `GPU_DURATION`, 40 s.
- What is charged is the effective time used. The docs speak of "effective task duration"; the 40 s is a ceiling.
- Hugging Face links a logged-in visitor's account through the login cookie, so testers don't need to press any sign-in button. They do need to open the page on huggingface.co.

**Estimated GPU time per answer** (to be replaced by `compare_space.py`'s numbers):
- A typical answer (about 65 tokens) takes about 4–8 s in nf4 and about 2–4 s in bf16.
- The longest (400 tokens) takes about 16–35 s in nf4.

**So a day's answers per tester, estimated:**
- **Not logged in:** about 10–20 answers. About 80 s are usable, because a call needs 40 s left.
- **Free account:** about 35–65 answers.
- **PRO:** several hundred.

**That's thin for testers who aren't logged in.** I didn't make login required. The page's quota message (`gpu_quota`) suggests logging in or coming back tomorrow. Options, for you and the user to pick:
1. **Ask testers to sign in to a free Hugging Face account** before opening the link. This gives 5 minutes and about 35–65 answers. It's the cheapest fix, and the page still works without it.
2. **`MODEL_PRECISION=bf16`:** about twice as many answers, but not the audited precision. Check it with `compare_space.py` first.
3. **Lower `GPU_DURATION`** (e.g. 25) once `compare_space.py` shows the longest real answer's GPU seconds. More of the 2 minutes becomes usable. Set too low, a long answer is cut off and shows the error message.
4. A paid dedicated GPU Space (billed per hour while running; see Hugging Face's pricing page) has no per-visitor quota. It is not built: it would be the Docker/llama.cpp or transformers path on paid hardware.

## Speed (estimates)

| | estimate |
|---|---|
| First token after pressing «Göndər» | about 1–3 s when a GPU is free; ZeroGPU can queue for up to 60 s when busy |
| Typical answer, written | about 4–8 s (nf4), 2–4 s (bf16) |
| Longest answer (400 tokens) | about 16–35 s (nf4) |
| Space start after sleeping or a push | about 3–6 minutes: pip install (first build only, about 5–10 min), base model download (about 8 GB), 4-bit load |

Spaces go to sleep when unused. The next visitor sees "Building/Starting" until it's back.

## Steps

### 1. Subscribe to PRO (user): done

### 2. Tokens (user, in the web UI: Settings → Access Tokens → Create new token → Fine-grained)

Only the two below are needed. Kaggle is no longer involved.

| Token | Repository permissions (add each repo under "Repositories permissions") | Used by |
|---|---|---|
| `simart-space-runtime` | `bglyv/simart-qwen3-4b-run3-gguf`: **Read access to contents of selected repos**. `bglyv/simart-tester-feedback`: **Write access to contents/settings of selected repos**. | the Space, as the secret `HF_TOKEN` |
| `simart-mac` | `bglyv/simart-qwen3-4b-run3-gguf`: **Write**. `bglyv/simart-tester`: **Write**. `bglyv/simart-tester-feedback`: **Read**. | `hf auth login` on the Mac |

- Leave every user, org, inference and webhook permission off.
- Qwen/Qwen3-4B is public, so it needs no permission.
- `compare_space.py` also sends the Mac token to **your own Space**, as gradio_client does, so its GPU time counts against your PRO quota. If a fine-grained token isn't accepted for that, it runs on the anonymous 2 minutes; use `--n 5`.

### 3. Log in on the Mac (user)

```
export PATH=/opt/homebrew/bin:$PATH
brew install hf              # the Hugging Face CLI ("huggingface-cli" is its old name)
hf auth login                # paste the simart-mac token; answer "n" to adding it as a git credential
hf auth whoami               # should print bglyv
```

### 4. Upload the adapter (coordinator)

The adapter goes into the model repo's `adapter/` folder:
- `adapter/adapter_config.json`
- `adapter/adapter_model.safetensors` (126 MB)
- the two READMEs

The Space downloads only `adapter/*`. The repo name says "gguf" for historical reasons; keep it. If you rename it, set the Space variable `MODEL_REPO` to match.

```
export PATH=/opt/homebrew/bin:$PATH
cd /Users/bglyvv/Projects/simart
T=$(mktemp -d)
unzip -q llm/finetune/facts_run3/simart-lora-adapter.zip -d "$T"
hf upload bglyv/simart-qwen3-4b-run3-gguf "$T/simart-lora-adapter" adapter --repo-type model \
    --commit-message "facts_run3 LoRA adapter (Qwen3-4B, app_help_v4, 2 epochs)"
rm -rf "$T"
```

Check on the web: the repo shows `adapter/adapter_config.json` and `adapter/adapter_model.safetensors`, and it is still **private**.

### 5. Create the Space (coordinator): done

`bglyv/simart-tester`: Gradio SDK, hardware ZeroGPU, visibility **Protected**. Protected means the app is reachable by link, while the code, prompts and fact sheets stay private. The Space card in `space_files_zerogpu/README.md` sets `sdk: gradio`, `sdk_version: 5.50.0`, `python_version: "3.12"` and the `app_file`. The hardware itself is only a setting, which is already chosen.

### 6. Secrets and variables (user, Space → Settings → Variables and secrets)

| Name | Kind | Value |
|---|---|---|
| `TESTER_CODE` | Secret | the code testers type; 8+ characters, not a reused password |
| `HF_TOKEN` | Secret | the `simart-space-runtime` token |
| `ADMIN_CODE` | Secret | a second, different code (8+ characters) for `compare_space.py`; leave it unset to keep compare off |
| `MODEL_REPO` | Variable | `bglyv/simart-qwen3-4b-run3-gguf` |
| `FEEDBACK_REPO` | Variable | `bglyv/simart-tester-feedback` |

Optional variables:
- `MODEL_PRECISION`: `nf4` (default), `bf16` or `fp16`.
- `NF4_FALLBACK`: 1 (default) or 0.
- `GPU_DURATION`: 40 (default).
- `ANSWER_CONCURRENCY`: 2 (default).
- `QUEUE_SIZE`: 16 (default).
- `PER_SESSION_PER_MIN`, `GLOBAL_PER_MIN`, `ANSWERS_PER_DAY`: the rate limits, 6, 30 and 300 by default.
- `BASE_REVISION`: pins a Qwen3-4B commit.
- `FEEDBACK_PUSH_MINUTES`: 5 (default).

### 7. Push the Space (coordinator)

```
export PATH=/opt/homebrew/bin:$PATH
cd /Users/bglyvv/Projects/simart
python3 -I llm/serve/hf_space/package_space.py
hf upload bglyv/simart-tester llm/serve/hf_space/_build/space . --repo-type space \
    --exclude ".simart-space-build" --commit-message "SİMART tester page (ZeroGPU)"
```

**What `package_space.py` does:**
- It checks first that retrieval still matches app_help_v4.
- It writes only its list of files: the shared core, `page.html`, `hf_backend.py`, `zerogpu_app.py`, `hf_feedback.py`, the `simart_ft` modules, `validate_data.py`, `system_prompts.json`, the fact-sheet copies (staff-only/internal sections removed), the card and `requirements.txt`.
- It refuses archives, weights, `.env` files, anything that looks like a token, and files over 2 MB.

No adapter or model weights are ever in the Space. If the blank Space came with its own `app.py`, it is ignored, because the card's `app_file` points at `zerogpu_app.py`.

### 8. Test, compare, export, pause

- **Test:**
  - Watch the Space's **Logs** until you see `model loaded: Qwen/Qwen3-4B + adapter (nf4, adapter unmerged)`. If 4-bit failed, you'll see the bf16 fallback line; tell the LLM agent.
  - Open `https://huggingface.co/spaces/bglyv/simart-tester`. Use this link, not the `….hf.space` one, so a logged-in tester's own quota is used.
  - Enter `TESTER_CODE`, ask a parent and a child question, then try 👍/👎 with a comment and "Yeni söhbət".
- **Compare** (uses your PRO quota, about 20 × 4–8 s):
  ```
  python3 -I llm/serve/hf_space/compare_space.py --space bglyv/simart-tester     # asks for ADMIN_CODE (hidden)
  ```
  - Results go to `llm/serve/hf_space/_compare/compare.jsonl` and `summary.json`, which are git-ignored.
  - The summary gives:
    - how many answers are identical to the audited run3 answer;
    - automatic-check passes for the Space and for run3;
    - guard firings;
    - GPU seconds (mean, max) and tokens/s.
  - The max GPU seconds tells whether `GPU_DURATION` can come down.
- **Export feedback** (CommitScheduler pushes every 5 minutes):
  ```
  hf download bglyv/simart-tester-feedback --repo-type dataset --local-dir llm/serve/hf_space/_feedback
  python3 -I llm/serve/shared/export_feedback.py llm/serve/hf_space/_feedback \
      --out llm/serve/hf_space/_feedback/feedback.jsonl --xlsx llm/serve/hf_space/_feedback/feedback.xlsx
  ```
  Testers' questions are not training data. Use them to find where the model fails.
- **Pause or delete:**
  - Space → Settings → **Pause** stops it.
  - **Delete** removes the Space; the model repo and feedback dataset stay.
  - When testing ends, delete both tokens (Settings → Access Tokens) and rotate `TESTER_CODE`/`ADMIN_CODE` if they were shared widely.

## Checked on the Mac (stand-ins, no model, no accounts)

`python3 -I -B llm/serve/hf_space/tests/test_zerogpu.py`, plus the CPU option's `test_space.py` and the shared core's `llm/serve/modal_demo/tests/test_demo.py`.

- **hf_backend:**
  - the generation settings equal the eval's;
  - the prompt is the eval's (Qwen3 template, thinking off, no special tokens added);
  - tokens stream, and the final text is decoded from the ids;
  - stop vs length, and errors re-raised;
  - nf4 builds the audit's `BitsAndBytesConfig`, and the adapter stays unmerged;
  - bf16 loads the full model.
- **load_backend:** only `adapter/*` is downloaded, with the Space token; another base model is refused; the nf4 → bf16 fallback works and is tagged.
- **ZeroGPU's startup, simulated:** `cuda` reported available, but any real CUDA use outside `@spaces.GPU` (safetensors loading onto `cuda`, a kernel, a bitsandbytes op) raises `No CUDA GPUs are available`. nf4 and bf16 load without real CUDA, LoRA sits with its base layer, generation works only inside the GPU call, and removing the CPU read reproduces the first live crash.
- **`@spaces.GPU(duration=40)`** wraps the answer generator.
- **The request path:**
  - code checks, including a code under 8 characters;
  - the streaming chat, and the guard's fallback;
  - masked feedback records with the precision tag;
  - rating;
  - the rate limit;
  - a ZeroGPU quota error shows the quota message and stores nothing;
  - compare stores nothing and needs `ADMIN_CODE`.
- **The Gradio UI** with a stand-in that only accepts gradio 5.50's parameter names, taken from its source:
  - every text is from `page.html`;
  - inputs and outputs line up;
  - the answer events are queued with a limit and hidden from the API page;
  - the compare endpoint is named;
  - the login, answer, 👍 and reset functions were driven directly.
- **`compare_space.py`** against a fake Space: Gradio's REST call and SSE result, the token in `x-hf-authorization`, nothing secret written, the fixed question spread, a bad code stopping the run.
- **Packaging:**
  - the exact file list, with no weights, data, run folders or CPU-only files;
  - the card and requirement pins;
  - the packaged tree imports on its own and rebuilds all 118 test prompts.

## Only the live Space can check

- That pip resolves `requirements.txt` with Gradio 5.50 and `spaces`, and that torch 2.9.1 / bitsandbytes 0.48.2 run on the ZeroGPU GPU (an RTX Pro 6000 Blackwell slice).
- Whether **bitsandbytes' 4-bit quantization runs under ZeroGPU's CUDA emulation** at startup (`spaces` says it supports bitsandbytes 0.46+; the Mac can only simulate it). If not, the log shows the bf16 fallback and where 4-bit failed.
- Streaming from a `@spaces.GPU` generator, and the per-visitor quota attribution (`X-IP-Token`) for logged-out and logged-in testers.
- The real GPU seconds per answer, so the answers per day, and whether 40 s is enough for a 400-token answer.
- How close the answers are to the audited ones (`compare_space.py`).
- Whether a fine-grained token in `x-hf-authorization` counts `compare_space.py` against the PRO quota.
- CommitScheduler pushing to the dataset, and the start-up time after sleep.
