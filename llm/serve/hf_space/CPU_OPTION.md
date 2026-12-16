# Option kept for later: the tester page on a CPU Space (llama.cpp)

> **Not the current plan.** The tester Space now runs on ZeroGPU (see `README.md` in this folder). Docker Spaces need
> HF PRO on new accounts, so this path is kept only in case it's wanted later (e.g. a paid CPU upgrade). Package it
> with `package_space.py --target cpu` (output `_build/space_cpu/`); its templates are in `space_files_cpu/`.

A public link for a few outside testers, free.

- **Model:** the final model (Qwen3-4B with the facts_run3 adapter), as a GGUF on the Space's 2 CPU cores.
- **Request path:** the same as the Modal version (`llm/serve/modal_demo/`, kept for later).
- **Speed:** answers are slower, about a minute or more, and stream in word by word.

You create the accounts, tokens, Kaggle dataset and Space, and run the commands. Nothing here logs in or uploads for you.

## What is where

| | |
|---|---|
| `llm/serve/shared/serve_core.py` | the one request path both demos use: retrieval (`simart_ft.retrieve`, k=3, 4,500 chars), system prompts, loop guard, rate limits, feedback records, and (Space only) the queue and token stream |
| `llm/serve/shared/llama_backend.py` | the GGUF on CPU with llama-cpp-python: the eval's prompt, greedy decoding, thinking off, per-audience prompt cache |
| `llm/serve/shared/hf_decoding.py` | the eval's `repetition_penalty 1.1` and `no_repeat_ngram_size 24`, copied from transformers as llama.cpp logits processors |
| `llm/serve/shared/page.html` | the page (Azerbaijani UI copy, not training data); on the Space it shows the "about a minute" note, `Növbədə: N` and the streamed answer |
| `llm/serve/shared/export_feedback.py` | feedback → `feedback.jsonl` + `feedback.xlsx` (reads the Space's dataset or the Modal Volume download) |
| `llm/serve/hf_space/space_app.py` | the Space server (FastAPI): tester code, queue, streaming, model download, feedback push |
| `llm/serve/hf_space/package_space.py` | writes the Space's files to `_build/space_cpu/`, and the Kaggle bundle |
| `llm/serve/hf_space/space_files_cpu/` | the Space's `Dockerfile`, `requirements.txt` and `README.md` (the Space card) |
| `llm/notebooks/hf_convert.ipynb` | Kaggle: merge, GGUF conversion, quantizing, the CPU comparison, upload |
| `llm/serve/hf_space/tests/test_space.py` | Mac checks (also run `llm/serve/modal_demo/tests/test_demo.py`) |

`modal_demo/demo_core.py` and `modal_demo/export_feedback.py` are now thin shims that load the shared files. There is one copy of the logic.

## Choices

**Docker Space, not Gradio.**
- It serves the same page and JSON API as the Modal version from `serve_core`.
- It streams tokens and the queue position line by line.
- A Gradio Space would need a second UI, and Gradio's own queue would replace the shared one.

**Quant: Q5_K_M by default. Q4_K_M and Q8_0 are made and compared too.**
- **The prompt is the expensive part on CPU.** A question with its fact block is about 1,700 tokens. Each audience's system prompt is kept in a cache (160–480 tokens), so about 1,200–1,550 tokens are processed per question, and processing them takes most of the time.
- **So a bigger quant costs little time:**
  - Prompt speed is about the same for Q4_K_M and Q5_K_M.
  - Q5_K_M only slows the short answer part, about 70–90 tokens, by roughly 15%. That is about 5–10% more time overall, for answers closer to the fp16 model. This matters for a small 4B model in a less common language.
  - Q8_0 is close to fp16 but slows answer writing by about 1.7×, about 15–25% more time overall.
- **Memory:** all three fit in 16 GB easily: about 2.5, 2.9 and 4.3 GB.
- **The notebook decides:** it measures quality and speed for each quant on the Space's 2 threads. If Q5_K_M isn't clearly better than Q4_K_M, use Q4_K_M by setting the `GGUF_FILE` variable (step 6).

**Decoding.**
- **The same rules as the eval:** llama.cpp has no `no_repeat_ngram_size`, and its own repeat penalty only looks at the last 64 tokens. So `hf_decoding.py` applies the eval's rules exactly as transformers does: penalty 1.1 on every token in the prompt and the answer, and no 24-token sequence repeated. They run as logits processors with greedy decoding.
  - On the Mac they match a plain re-implementation of transformers' rules on 60 random cases.
  - The notebook checks on the real library that a processor sees the whole prompt.
- **What can still differ:** the numbers themselves, since the model is quantized. The loop guard still catches loops and the 400-token limit.
- **Fallback:** if the processors fail on the real library, set the variable `EXACT_DECODING=0`. That uses llama.cpp's own repeat penalty 1.1 (last 64 tokens) plus the guard. The notebook also measures 5 answers this way.

**Feedback.**
- Free Spaces have no lasting disk. Records go to `/tmp/feedback`, and `huggingface_hub.CommitScheduler` pushes them every 5 minutes to a **private dataset repo**.
- The fields are the same as Modal's: no IPs, no session ids, and e-mails and phone numbers masked. The server's access log is off.
- An answer rated after a restart but before the next push can't be matched and gets "not found". At most 5 minutes of records can be lost when a Space stops.

## Speed (estimates, to be replaced by the notebook's numbers)

| | estimate |
|---|---|
| Prompt processing, Q4/Q5, 2 vCPU | about 15–35 tokens/s, so 1,200–1,550 tokens take about 40–100 s |
| Answer writing, 2 vCPU | about 4–7 tokens/s (Q5_K_M), so 70–90 tokens take about 12–22 s |
| Typical answer | **about 1–2 minutes**; the longest (400 tokens) up to about 3 minutes |
| Waiting behind others | plus one answer time per tester ahead (`Növbədə: N`) |
| Wake from sleep | about 2–4 minutes: container start, 2.9 GB download from the private repo, loading. The prompt caches build in the background after that (about 1 minute). |
| First build of the Space | about 2–5 minutes with a prebuilt llama-cpp-python wheel; 10–20 minutes if pip has to compile it |

The notebook prints the real figures on 2 threads. A Space vCPU may be faster or slower than a Kaggle one.

**If the typical answer is over about 2 minutes,** these are the options. They are for the leader and you to choose; none is applied:
1. **Q4_K_M** instead of Q5_K_M: a little faster, slightly lower quality.
2. **A smaller fact budget** (for example k=2 or 3,000 characters): about 30% faster. But it changes the retrieval the adapter was trained with, so it needs your decision and ideally a fact audit. I haven't changed it.
3. **A paid CPU upgrade** (8 vCPU, 32 GB; at the time of writing about $0.03/hour, roughly $22/month if always on, less with sleep): about 3–4× faster. Check the current price on HF.
4. **ZeroGPU** (needs HF PRO, about $9/month): a GPU for a few seconds per request, answers in seconds. It only works with a Gradio Space and PyTorch (transformers), not llama.cpp, so the Space would need a Gradio front end.

## Steps

### 1. Create the Hugging Face account (you)

Sign up at huggingface.co and confirm the e-mail. The account name is `<user>` below.

### 2. Create three repos and three tokens (you, in the web UI)

**Repos** (New → …):

| repo | type and settings |
|---|---|
| `<user>/simart-qwen3-4b-run3-gguf` | Model, **Private** |
| `<user>/simart-tester-feedback` | Dataset, **Private** |
| `<user>/simart-tester` | Space: SDK **Docker**, template **Blank**, hardware **CPU basic (free)**, **Public** |

Public is needed so testers without an HF account can open the link. The tester code keeps strangers out of the chat.

**A public Space shows its files to anyone (the Files tab):**
- the server code;
- the system prompts;
- the fact sheets: the bundle copies, with staff-only and internal sections removed.

The model, adapter, feedback and tokens stay private. If the prompts and sheets must stay private too, say so before deploying, and they can be moved to the private model repo and downloaded at startup.

**Tokens** (Settings → Access Tokens → Create new token → **Fine-grained**). Under "Repositories permissions" pick each repo and tick only:

| token name | where it goes | repo permissions |
|---|---|---|
| `simart-kaggle-upload` | Kaggle secret `HF_WRITE_TOKEN` | `simart-qwen3-4b-run3-gguf`: **Write access to contents/settings** |
| `simart-space-runtime` | Space secret `HF_TOKEN` | `simart-qwen3-4b-run3-gguf`: **Read access to contents**; `simart-tester-feedback`: **Write access to contents/settings** |
| `simart-mac` | `huggingface-cli login` on the Mac | `simart-tester` (the Space): **Write access to contents/settings**; `simart-tester-feedback`: **Read access to contents** |

- Leave every user-level and organization permission unticked.
- Copy each token once, straight into the place shown. Don't paste tokens into files, chats or the repo.

### 3. Convert the model on Kaggle

1. **On the Mac,** make the code bundle. It checks that the fact retrieval still matches the adapter's training split, and refuses otherwise:
   ```
   python3 -I llm/serve/hf_space/package_space.py --target cpu --kaggle-bundle
   ```
   This writes `llm/generation/dist/simart-hfconvert-bundle.zip` (about 250 KB, git-ignored).
2. **Upload both inputs as one private dataset.** kaggle.com → Datasets → **New Dataset** → drop in `llm/finetune/facts_run3/simart-lora-adapter.zip` (122 MB) and `llm/generation/dist/simart-hfconvert-bundle.zip` → title `simart-hfconvert` → visibility **Private** → Create. Kaggle may unpack the zips; the notebook accepts either form.
3. **Import the notebook.** Create → New Notebook → File → **Import Notebook** → `llm/notebooks/hf_convert.ipynb`.
4. **Set up the notebook:**
   - Add Input → Your Datasets → `simart-hfconvert`.
   - Settings: **Internet on**. Accelerator: **GPU T4 x1** to get the fp16 reference answers; this uses about 3 hours of GPU quota. Choose None to skip them.
   - Add-ons → **Secrets** → Add `HF_WRITE_TOKEN` with the `simart-kaggle-upload` token, and attach it to this notebook.
   - In cell 1, set `HF_MODEL_REPO = "<user>/simart-qwen3-4b-run3-gguf"`.
5. **Run it:** Save Version → **Save & Run All (Commit)**. It takes about 2.5–4 hours (estimate).

   When it is done, the model repo holds `simart-run3-Q4_K_M.gguf`, `simart-run3-Q5_K_M.gguf`, `simart-run3-Q8_0.gguf` and `hf_convert_summary.json`.
   - The notebook refuses to upload if the repo is public.
   - The token is never printed or stored in a variable.
6. **Send `hf_convert_summary.json` to the leader** (from the version's Output). Its per-quant figures decide `GGUF_FILE` and whether the speed is acceptable:
   - quality: same as the audited answer, same as fp16, automatic checks passed, guard fired;
   - speed: seconds per answer and tokens/s.

### 4. (Mac) Install the HF command line and log in (you)

```
python3 -m venv ~/.venvs/hf
source ~/.venvs/hf/bin/activate
pip install -U "huggingface_hub[cli]"
huggingface-cli login            # paste the simart-mac token when asked; you do this yourself
```

### 5. Space secrets and variables (you, in the Space's Settings)

Settings → **Variables and secrets**:

| name | kind | value |
|---|---|---|
| `TESTER_CODE` | secret | a code of 8+ characters, e.g. from `python3 -c "import secrets; print(secrets.token_urlsafe(9))"` |
| `HF_TOKEN` | secret | the `simart-space-runtime` token |
| `MODEL_REPO` | variable | `<user>/simart-qwen3-4b-run3-gguf` |
| `GGUF_FILE` | variable | `simart-run3-Q5_K_M.gguf` (or what step 3.6 decided) |
| `FEEDBACK_REPO` | variable | `<user>/simart-tester-feedback` |

**Optional variables:**
- `ANSWERS_PER_DAY` (default 300);
- `PER_SESSION_PER_MIN` (6) and `GLOBAL_PER_MIN` (30);
- `N_THREADS` (2);
- `EXACT_DECODING` (1);
- `FEEDBACK_PUSH_MINUTES` (5).

### 6. Push the Space files (Mac)

```
python3 -I llm/serve/hf_space/package_space.py --target cpu
huggingface-cli upload <user>/simart-tester llm/serve/hf_space/_build/space_cpu . \
    --repo-type space --exclude ".simart-space-build" --commit-message "SİMART tester page"
```

**What gets uploaded:**
- `package_space.py` writes only the files listed in its `SPACE_FILES`, plus the fact sheets and the Docker files.
- It refuses archives, weights, `.env` files, anything that looks like a token, and files over 2 MB.
- It refuses to package if the retrieval no longer matches app_help_v4.

**After the push,** the Space builds and starts. Watch the **Logs** tab: `model file ready: … GiB`, `model ready in … s`, then `prefix for … ready`.

**To push a later change:** run the same two commands, adding `--delete "llm/**"` to the upload so old code files are removed.

### 7. Test, share, export, pause

- **Test it yourself first:**
  1. Open `https://huggingface.co/spaces/<user>/simart-tester` (or the direct `https://<user>-simart-tester.hf.space`).
  2. Enter the code and ask one parent and one child question.
  3. Open a second browser window and ask at the same time: it should show `Növbədə: 1`.
  4. Rate an answer.
- **Share:** send testers the link and the code separately.
- **Sleep:** a free Space sleeps after a stretch without visitors (48 hours at the time of writing). The next visitor wakes it, which takes a few minutes (see the speed table). The page says the model is loading, and a question asked meanwhile waits for it.
- **Export the feedback:**
  ```
  huggingface-cli download <user>/simart-tester-feedback --repo-type dataset --local-dir llm/serve/hf_space/_feedback
  python3 -I llm/serve/shared/export_feedback.py llm/serve/hf_space/_feedback \
      --out llm/serve/hf_space/_feedback/feedback.jsonl --xlsx llm/serve/hf_space/_feedback/feedback.xlsx
  ```
  `_feedback/` is git-ignored. Testers' questions are for finding where the model fails, not training data.
- **Pause:** Space Settings → **Pause** (the link stops answering; nothing runs). Restart it from the same place.
- **Delete:** Space Settings → Delete. The model and feedback repos are deleted from their own Settings pages. Delete the three tokens under Access Tokens once testing is over.
- **Change the tester code:** edit the `TESTER_CODE` secret; the Space restarts.

## Checked on the Mac (no model, no accounts)

`python3 -I -B llm/serve/hf_space/tests/test_space.py` and `python3 -I -B llm/serve/modal_demo/tests/test_demo.py`:

- **The shared core**, through both demos' tests:
  - all 118 test prompts are rebuilt byte for byte;
  - the loop guard and its reviewed fallback answers;
  - records, masking and rate limits.
- **Decoding:** both processors match a plain re-implementation of transformers' rules, step by step.
- **The llama backend, with a fake `llama_cpp`:**
  - the eval's prompt, with thinking off;
  - greedy, at most 400 tokens, the processors in exact mode and penalty 1.1 in fallback mode;
  - per-audience prompt states;
  - streaming, the token-limit finish, and refusing an over-long prompt.
- **Queue and streaming with a fake model:**
  - a tester waits behind another and sees `Növbədə: 1`;
  - a model still loading shows "loading";
  - the streamed text equals the final answer, and tickets are always released;
  - a model error, a full line, and a ticket that stopped polling.
- **Endpoints, with stand-ins for FastAPI:**
  - wrong or short codes are refused;
  - the page is marked CPU;
  - streaming NDJSON, `queue_full`, a bad audience, and feedback.
- **Feedback push with a fake `CommitScheduler`:**
  - a private dataset, writes under its lock, and only the record files pushed;
  - masking, and no token in the files;
  - the export reads what was pushed.
- **Packaging:**
  - the exact file list, with no archives, weights, data, run folders or tokens;
  - it won't clean a folder it didn't make;
  - the packaged tree, run on its own, rebuilds all 118 test prompts from its own fact sheets.
- **The notebook:**
  - cells parse;
  - the token is read only into `HfApi` and never printed;
  - it refuses a public repo;
  - its llama-cpp-python pin equals the Space's;
  - it uses the Space's code path.
- **The page script** passes `node --check`. The Dockerfile has the port and entry point and no secrets.

## Only the real runs can check

- **Kaggle:**
  - that the merge, the conversion with the current llama.cpp and the quantizing work;
  - that the pinned llama-cpp-python (0.3.16) installs and loads the new GGUF. If not, change the pin in both the notebook and `space_files_cpu/requirements.txt`.
  - the chat-template and tokenizer checks on the real Qwen3 tokenizer;
  - that logits processors see the whole prompt on the real library;
  - answer quality per quant, and the real CPU speed.
- **The Space:**
  - the Docker build and the wheel;
  - the model download with the fine-grained token;
  - speed on its vCPUs;
  - the stream through HF's proxy;
  - CommitScheduler pushing to the dataset;
  - the wake-up time.
