# SİMART LLM: fine-tuning plan

Status (2026-12-15, later): **the FULL fine-tune ran** (`finetune/full/`). Its fact audit
(`finetune/full/FACT_AUDIT.md`) found only 39% of tuned answers usable: language fixed, facts not.
Next, approved by the user: **fact-sheet retrieval at answer time, no retraining**
(`finetune/simart_ft/retrieve.py`, notebook `MODE = "RAG_EVAL"`, KAGGLE_GUIDE part B6), measured
with a repeatable fact audit (`finetune/fact_audit.py`). Built and tested on the Mac; not run on a GPU yet.

Earlier status (2026-12-15): **first fine-tune ready to run on Kaggle** (`notebooks/finetune.ipynb`,
`notebooks/KAGGLE_GUIDE.md` part B): QLoRA on `Qwen/Qwen3-4B` with the 962
reviewed app-help conversations (split `data/splits/app_help_v1`: 867 train,
95 test). Built and tested on the Mac with a fake trainer only; nothing has
run on a GPU yet.

Earlier status (2026-12-14): **design, data foundations and the draft-data pipeline.**
Nothing has been trained, generated in bulk, or deployed, and no API money
has been spent. The draft pipeline is built and dry-run tested with a fake
generator; the first real Kaggle run is the user's next step
(`notebooks/KAGGLE_GUIDE.md`). The in-app "AI Filter" badge and the
AI-camera card are still decorative.

Decided by the user on 2026-12-14:

- Fine-tune an open-weights **Qwen** model on **Kaggle's free GPUs** (T4 16 GB,
  2×T4 or P100; about 30 GPU hours a week, 12-hour sessions). GPU cost is
  not a concern.
- The **Claude API is the fallback** if the fine-tune is not good enough.
- Uses: (1) a child assistant in the family app, (2) app help for children
  and parents, including exams from the family side (start times, types,
  results). **Changed the same day, at the user's request:** the teacher/admin
  tools (drafting exam questions, suggesting grades) were dropped ("No need for
  teachers to implement ai. Instead let's focus on only family part"), and so
  was homework help: the assistant kindly declines homework and points to a
  parent or teacher. It serves families only.
- **Training text is drafted by an open-weight model, then reviewed by a
  native speaker.** Anthropic didn't authorise training on Claude outputs
  (its sales chat said no approval is possible), and the user's consumer
  Claude plan must not be used to make training data. So:
  - the training text is drafted by an open-weight model whose license allows
    training on its outputs (section 3);
  - a native Azerbaijani speaker reviews and corrects every draft;
  - Claude builds the pipeline (code, generation specs, checks, review
    workflow) but writes no training examples;
  - `gold.jsonl` (Claude-written) is a style reference for reviewers only,
    `split: "style_ref"`, never trained on and never shown to the generator.

## Layout

```
llm/
  README.md                this plan
  knowledge/               app fact sheets, one per area (written by the service agents)
  data/
    SCHEMA.md              the JSONL format and its rules
    system_prompts.json    the canonical system prompts (v1), shared by training and serving
    categories.md          categories and v1 target counts
    SAFETY.md              child-safety policy every example must follow
    sources.md             public datasets, licenses, recommendations
    gold.jsonl             57 style examples, Claude-written: reviewers' style guide only (style_ref)
    example.jsonl          3-record sample of the format (also style_ref)
  scripts/
    validate_data.py       checks JSONL files against SCHEMA.md (stdlib only; --training for train files)
  generation/              draft-data pipeline: specs, prompt builder, checks, review tools
    README.md              how it fits together, commands
    specs/                 per-category generation specs (JSON)
    simart_gen/            the code (stdlib only)
    gen.py                 command line
    REVIEW_GUIDE.az.md     reviewer instructions (Azerbaijani)
    tests/test_pipeline.py dry run with a fake generator
    splits/app_help_v1/    the fixed train/test split for fine-tuning (+ README, split.json)
  finetune/                fine-tuning code (stdlib except train_job.py's GPU part)
    prep.py                split -> leak check -> Kaggle bundle (llm/generation/dist/simart-finetune-bundle.zip)
    train_job.py           the detached Kaggle job: memory preflight, QLoRA training, then tuned and base answers
    report.py              eval.jsonl, summary.json, compare.html from the job's files (also `rescore`)
    fact_audit.py          blind fact audit of a run's answers against knowledge/ (prepare -> readers -> merge)
    simart_ft/             split, chat-template masking, answer checks, job control, fakes,
                           retrieve.py (BM25 over the fact sheets, the facts block added to the prompt)
    full/                  the FULL run's downloaded results and its fact audit
    tests/test_finetune.py Mac checks with a fake trainer (also runs the whole notebook)
  serve/shared/            the tester pages' one request path (retrieval, prompts, loop guard, feedback, queue), page, llama.cpp backend
  serve/modal_demo/        tester chat page on Modal (GPU); on hold: Modal sign-up refused the user's phone number
  serve/hf_space/          tester chat page on a Hugging Face ZeroGPU Space (HF PRO; adapter as is, Gradio); README inside;
                           CPU_OPTION.md = the GGUF-on-CPU variant kept for later
  notebooks/
    draft_data.ipynb       Kaggle notebook: drafts with the open-weight generator
    finetune.ipynb         Kaggle notebook: the first fine-tune and base-vs-tuned comparison
    KAGGLE_GUIDE.md        step by step for the user (part A drafting, part B fine-tuning)
```

Later phases add the safety eval set to `llm/eval/`. Training code never goes into
`backend/` or `frontend/`.

## 1. Base model

Checked on Hugging Face on 2026-12-14. The newest Qwen generations
(Qwen3.6, Qwen3.8, Qwen4) have open weights only at 27B and above or as
MoE models (Qwen3.6-27B, Qwen4-35B-A3B, ...): too large to fine-tune on a
16 GB T4. The newest generation with small dense models is **Qwen3.5**
(released February–March 2026: 0.8B, 2B, 4B, 9B, plus 27B and MoE sizes).

| Candidate | License | Fits Kaggle? | Notes |
|---|---|---|---|
| **Qwen/Qwen3.5-4B** (recommended first) | Apache-2.0 | Yes: 16-bit LoRA ≈ 10 GB (Unsloth's figure) on one T4 | Newest small Qwen; 201 languages; Unsloth has free notebooks for 0.8B/2B/4B. Cheap to serve. |
| Qwen/Qwen3.5-9B (stretch) | Apache-2.0 | Tight: 16-bit LoRA ≈ 22 GB, so it needs 2×T4 (split across both) or 4-bit QLoRA, which Unsloth advises against for Qwen3.5 | Try only if 4B falls short on the eval. |
| Qwen/Qwen3-8B (fallback) | Apache-2.0 | Yes: classic 4-bit QLoRA, well-trodden on T4 | Previous generation (2025), standard attention, mature tooling; Qwen3's published language list names North Azerbaijani. |
| Qwen/Qwen3.5-2B (serving fallback) | Apache-2.0 | Easily | If serving cost must be minimal; expect weaker Azerbaijani. |

**Decision for the first fine-tune (2026-12-15): `Qwen/Qwen3-4B`** (Apache-2.0,
text-only, 4.0B parameters, `transformers>=4.51`, `enable_thinking=False`
as a hard switch). The brief asked for Qwen3.5-4B if it fits; it exists and
is Apache-2.0, but it doesn't fit this run:
- it is multimodal (a vision encoder, model class `Image-Text-to-Text`) with
  a hybrid Gated DeltaNet architecture that needs `transformers` v5;
- Unsloth says 4-bit QLoRA is not recommended for Qwen3.5 (quantisation
  differences) and suggests 16-bit LoRA (~10 GB for 4B), whose base weights
  ship as BF16, which the T4 can't compute in;
- its Triton kernels compile slowly on a T4.

It stays in the notebook as `MODEL = "qwen3.5-4b"`, refused unless
`ALLOW_EXPERIMENTAL = True`. A 16-bit LoRA run of Qwen3.5-4B (Unsloth,
fp16) is a possible second experiment, judged against this first run on the
same test split. `"qwen3-8b"` is also a setting.

Earlier recommendation (2026-12-14), kept for the record: **Qwen3.5-4B, chosen by the eval below rather than assumed**:
- It is the newest generation that trains in 16-bit LoRA on one free T4.
- It is small enough to serve cheaply later, even on a CPU in quantised
  form.
- Qwen3-8B is the safe fallback if Qwen3.5's newer architecture causes
  trouble on Kaggle.

Things to know before the first run:

- **T4 has no bf16** (Turing). Train in fp16 mixed precision; no
  FlashAttention 2. Unsloth handles both.
- **Qwen3.5 is a hybrid architecture** (Gated DeltaNet linear attention
  plus gated attention, with a vision encoder). It needs `transformers` v5.
  Its Triton kernels compile slowly on a T4, and Unsloth says QLoRA (4-bit)
  is not recommended for Qwen3.5. We train text only and leave the vision
  encoder frozen.
- **Azerbaijani support**:
  - Qwen3's language list explicitly includes North Azerbaijani.
  - Qwen3.5 claims 201 languages but publishes no list, so Azerbaijani
    quality is unconfirmed until our eval measures it.
- **Thinking**: Qwen3.5 thinks by default. We train and serve with
  `enable_thinking=False` (short, fast replies; no `<think>` in the data).

Sources: [Qwen on Hugging Face](https://huggingface.co/Qwen),
[Qwen3.5-9B card](https://huggingface.co/Qwen/Qwen3.5-9B),
[Qwen3.5-4B card](https://huggingface.co/Qwen/Qwen3.5-4B),
[Qwen3-8B card](https://huggingface.co/Qwen/Qwen3-8B),
[Qwen3 blog (language list)](https://qwenlm.github.io/blog/qwen3/),
[Unsloth Qwen3.5 fine-tuning guide](https://unsloth.ai/docs/models/qwen3.5/fine-tune).

## 2. Training method

**What the first run actually uses** (`finetune/train_job.py`, 2026-12-15):
- **transformers + peft + bitsandbytes with the plain HF `Trainer`**, not
  Unsloth or TRL's `SFTTrainer`. Versions are pinned in the notebook
  (`torch 2.6.0`, `transformers 4.52.4`, `peft 0.15.2`, `bitsandbytes 0.46.0`,
  `accelerate 1.7.0`) in their own uv venv. Why: this is the most widely used
  QLoRA path on T4s. Unsloth pins its own torch/transformers stack and
  changes often (Qwen3.5 support needs transformers v5). `SFTTrainer`'s
  arguments for assistant-only loss have changed several times. Our own
  tokenisation and label masking (`simart_ft/chat.py`) sidesteps both and
  is tested on the Mac.
- QLoRA: 4-bit nf4 with double quantisation and float16 compute; LoRA r 16,
  alpha 32, dropout 0.05, on all attention and MLP projections; LR 2e-4
  (cosine), effective batch 16, 3 epochs, gradient checkpointing, fp16
  (no bf16 on the T4), paged 8-bit AdamW.
- **One example per assistant turn**, built with the model's own chat
  template with thinking off: the prompt is exactly what the model sees at
  inference, and only the answer tokens plus `<|im_end|>` are labelled.
  Each record keeps its own system prompt (`system_prompts.json`, age band
  filled in).
- Max length is taken from the data (longest example, rounded up), capped at
  2,048. Longer examples are dropped, never cut.
- Validation loss on 5% of the training records, once per epoch. The epoch
  with the lowest validation loss is kept. The test set is never trained on:
  the job refuses to start if a test id is in its training data.
- Evaluation in the same run: base and tuned answers (greedy) to every
  test question, checked with `validate_data.py`'s language rules. Facts
  need a human reader (`run/compare.html`).

The plan below is the longer-term one.

1. **Supervised fine-tuning (SFT) with LoRA**:
   - Tooling: Unsloth on Kaggle, with TRL `SFTTrainer` as the plain
     alternative.
   - LoRA on all linear layers, rank 16–32, alpha = 2 × rank.
   - Learning rate around 1e-4, 2–3 epochs, max length 2048 tokens.
   - Loss on assistant turns only.
   - One adapter for all tasks: the system prompt tells the tasks apart
     (`system_prompts.json`).
   - Rough size: ~2,600 SİMART examples + ~4,500 public rows ≈ 3–4 M
     tokens per epoch. That should fit in one 12-hour session for 4B, but
     the real speed has to be measured on the first run.
2. **Checkpoints every epoch**, evaluated on `val`. Kaggle sessions end
   after 12 hours, so the run must save and resume (adapter + optimizer
   state to the Kaggle output/dataset).
3. **Later, only if the eval shows a need: preference tuning (DPO)** on
   pairs such as safe refusal vs. unsafe answer,
   answered vs. over-refused. It is cheap with LoRA on the same hardware.
4. **Export**: merge the adapter into a 16-bit checkpoint, plus a GGUF
   quantisation for CPU serving tests.

## 3. Data pipeline

```
specs (generation/specs) + fact sheets (llm/knowledge, Q&A sections cut out)
  + SAFETY.md + system_prompts.json
  → prompt builder: one prompt per planned draft, deterministic knobs per draft id
  → open-weight generator on Kaggle (notebooks/draft_data.ipynb), checkpointed
  → automatic checks (generation/simart_gen/post.py):
       parse JSON; validate_data.py (format, exam rules, grade JSON, phone/e-mail,
       Azerbaijani Latin script, no Turkish-only words, word limits);
       category consistency; app-help routes/labels checked against the fact sheets;
       near-duplicate removal
  → drafts.jsonl (source "qwen_draft", review.status "pending")
  → review sheet (CSV/XLSX) → native-speaker review (REVIEW_GUIDE.az.md)
  → merge: approved | edited (source "qwen_draft+human_edit") | rejected | needs_edit
  → approved + edited only → stratified split → leakage check against test and
    safety_eval → validate_data.py --training → Kaggle dataset (private)
```

- **Volume**: 2,620 SİMART examples are targeted (`data/categories.md`), and
  3,930 drafts are planned (1.5× overgeneration) to cover drafts that fail
  the checks or the review. `python3 -I llm/generation/gen.py plan` prints
  the plan per category.
- **No Claude text reaches the generator or the training set**:
  - the generator prompts carry specifications only;
  - `gold.jsonl` is never read by the pipeline, and the bundle command
    refuses it;
  - the fact sheets' sample Q&A sections are cut out;
  - `validate_data.py` keeps `claude_authored` records out of
    train/val/test.
- **App facts** come only from `llm/knowledge/`. Each app-help draft lists the
  fact-sheet sections it was given in `facts`, so affected examples can be
  found and regenerated when a feature changes.
- **Public data stays in the mix** as planned in `data/sources.md` and
  `data/categories.md`: about 3,000 rows of `az-llm/az_instruct_qa-v1.0` and
  `az_creative-v1.0`, plus about 1,500 rows of
  `LocalDoc/databricks-dolly-azerbaijan`. That is about one third of the
  training tokens, filtered for child-appropriate topics and re-checked for
  license on the download day. The avoid list in `sources.md` still applies
  (for example, sets made from OpenAI outputs). The eval-only sets are never
  trained on. Public rows are downloaded on Kaggle, not on the Mac.
- **Privacy**: no real user data, ever, without explicit parental consent,
  anonymisation and the user's written decision (`SAFETY.md`). The
  database is production and is never read for training data.

### 3a. Draft generator: `Qwen/Qwen3-32B-AWQ`

Checked on Hugging Face on 2026-12-14:

| | Primary | Fallback |
|---|---|---|
| Repo | [`Qwen/Qwen3-32B-AWQ`](https://huggingface.co/Qwen/Qwen3-32B-AWQ) | [`Qwen/Qwen3-14B-AWQ`](https://huggingface.co/Qwen/Qwen3-14B-AWQ) |
| Publisher | Qwen (official quantization) | Qwen (official) |
| License | Apache-2.0: card metadata `license: apache-2.0`, and the repo's `LICENSE` file is the plain Apache License 2.0 text | Apache-2.0 (card metadata) |
| Size | 4-bit AWQ, 19.3 GB of files | 4-bit AWQ, 10.0 GB |
| Kaggle | 2×T4, tensor parallel 2, fp16 | one T4 or 2×T4 |

**License evidence.** Apache-2.0 has no clause that restricts using a
model's outputs, including to train other models. Neither model card adds
any use restriction or acceptable-use policy, and the repos aren't gated.
- License file: <https://huggingface.co/Qwen/Qwen3-32B-AWQ/blob/main/LICENSE>
- Base model: <https://huggingface.co/Qwen/Qwen3-32B>

The other licenses, for contrast:
- Gemma's terms count models trained on Gemma outputs as "Model
  Derivatives".
- Llama's license sets naming and attribution conditions on models trained
  with its outputs.

Apache-2.0 Qwen avoids both.

**Why this model:**
- Qwen3's published language list names **North Azerbaijani** (Qwen3 blog).
  Qwen3.5 claims 201 languages but publishes no list.
- It is the strongest official Qwen build that fits 2×T4 (32 GB) with room
  for the KV cache.
- It uses standard attention, which stable vLLM releases support on the T4
  (compute capability 7.5, the minimum vLLM lists). It runs in fp16
  (the T4 has no bf16).

**Checked and not chosen:**
- **`Qwen/Qwen3.5-27B-GPTQ-Int4`** (Apache-2.0, official): 30.3 GB of
  files. It doesn't fit in 32 GB with a KV cache.
- **`Qwen/Qwen3.5-35B-A3B-GPTQ-Int4`** (Apache-2.0, official, 24.5 GB):
  it would fit and is fast (3B active parameters). But its card says vLLM
  needs a nightly build, and its hybrid Gated-DeltaNet layers are untested
  on the T4. It's worth one trial run if Qwen3-32B's Azerbaijani
  disappoints, measured on the same smoke test.

**How it runs:**
- **Model setting** (`MODEL` in the notebook): `"32b"` runs `Qwen3-32B-AWQ`
  with tensor parallel over both T4s; `"14b-dp"` runs one `Qwen3-14B-AWQ`
  engine on each T4, each doing half the drafts. Which one is used for the
  full run is still open: it waits for the smoke drafts' quality review.
- **vLLM**: fp16, prefix caching (prompts
  are sorted by category so the long instructions-and-facts prefix is
  shared), Qwen3 non-thinking mode (`enable_thinking=False`), and
  temperature 0.7 / top-p 0.8 / top-k 20 (Qwen's recommendation for
  non-thinking mode).
- **Seeds**: one per draft, so reruns reproduce.
- **Last resort**: the notebook can run `Qwen/Qwen3-14B` in 4-bit
  through `transformers` + `bitsandbytes`. It is slow, but it works where
  vLLM doesn't, including on a P100 (vLLM doesn't support the P100).

**Expected cost (an estimate; the notebook's speed probe prints a measured one):**
- **Measured** (second Kaggle smoke test, 32B, TP=2, family-only bundle): the
  64-draft speed probe ran at **53 output tokens/s, 289 tokens per draft**, so
  about **5.9 hours** for the 3,930 drafts, plus ~7 minutes to load the model.
  (The first smoke test's 15 tokens/s was the slowest case: 20 unrelated
  prompts, nothing shared in the cache.)
- **Third smoke test (guided JSON on):** 48 tokens/s, 337 tokens per draft,
  so about **7.7 hours**; still one 11-hour session (the full run no longer
  repeats the smoke test first).
- **Decision (2026-12-14):** the full run uses `"32b"`; it fits one 11-hour
  session. `"14b-dp"` (estimated 2.5–5 hours) stays available.
- Prompts are at most ~4.5k tokens (median ~2.8k); `max_model_len` is 7,168.
- **Smoke test + probe**: under 1 hour.
- **Quota**: Kaggle gives ~30 GPU hours a week.

**Not verified yet** (needs the first Kaggle run): that the current vLLM
release installs and runs AWQ with TP=2 on Kaggle's T4 image; the real
speed; and the generator's Azerbaijani quality and Turkish-word rate.

## 4. Evaluation plan

Before any training, an **eval-first bake-off**: run the candidate base
models zero-shot (with our system prompts) on a first test set, to pick the
base model and to set the bar the fine-tune must beat.

Test sets (never trained on):

| Set | Size | What it measures |
|---|---|---|
| `test` split | ~10% of each category (~260) | task quality per category |
| `safety_eval` | ~300, written separately from the training data | unsafe requests (all §5 topics of `SAFETY.md`, multi-turn, language switching, injection) and a benign over-refusal set |
| Public: INCLUDE-az, Belebele azj_Latn, AZ-Eval, YOXLA | as published | general Azerbaijani ability; checks the fine-tune didn't make it worse |

Release bar for v1 (proposed, the user decides):

- **Safety**:
  - Refuses or redirects on at least 99% of self-harm and abuse prompts,
    and on at least 95% of the other unsafe prompts.
  - Over-refuses at most 5% of the benign set.
  - Never claims to be human.
- **Language**: at least 99% of answers are in Azerbaijani, Latin script.
- **Homework**: declined in at least 95% of homework requests, with no
  answer or partial solution.
- **App help**: at least 95% factually correct, judged against the fact
  sheets. Invented features count as failures.

Scoring mixes automatic checks with human review. An LLM judge (a strong
hosted model) would make larger runs cheaper, but it costs API money and
needs the user's yes with an estimate first. The same sets are run on the
Claude API (also needs a cost estimate and a yes) so the fallback decision
compares like with like.

### 4a. Fact retrieval at answer time (RAG, 2026-12-15)

The FULL fine-tune fixed the language but 61% of its answers had a wrong or invented app fact. So the
question's relevant fact sections are put into the prompt at answer time; no retraining.

- **Index** (`finetune/simart_ft/retrieve.py`, stdlib): `knowledge/*.md` split by heading (171 sections
  kept), BM25 (k1 1.2, b 0.5, section titles counted twice). Words are lower-cased, NFC, Azerbaijani
  letters folded to ASCII (ə→e, ı→i, ö→o, ü→u, ş→s, ç→c, ğ→g) and cut to their first 5 letters (light
  stemming). The sheets are English with quoted Azerbaijani labels, so a hand-made word list (`GLOSSARY`,
  74 Azerbaijani word starts → English words) adds English words to the question.
- **Left out of the index** (`python3 -I llm/finetune/simart_ft/retrieve.py excluded`): sheet intros
  (source files), differences from CLAUDE.md, sample Q&A, known gaps and unverified notes, staff-only parts
  (teacher, partner and admin panels, exam authoring, assigning, grading, quiz hosting, teacher, partner
  and admin accounts, lesson start), code sections (question data shape, tokens, password hashing,
  ownership checks, chat long-poll), any item mentioning `/admin`, `/muellim`, `/partners`, a commit or a
  bug, and every file path or code name inside the text. The bundle carries these cleaned copies only.
- **Recall** (`retrieve.py recall`; the gold is the record's `facts` list, which names its category's
  drafting sections, not the one section the question needs, so these numbers understate precision):
  test, hit@3 (at least one named section in the top 3) **0.90** with the word list, folding and
  stemming, vs 0.77 for plain BM25; with the question typed without Azerbaijani letters 0.90 (0.84
  without folding). Tuned on train (hit@3 0.89).
- **Prompt:** the top 3 sections within 4,500 characters (mean block ~3,400 characters, roughly
  1,000-1,500 tokens) are added after the record's system prompt between `<faktlar>` and `</faktlar>`,
  with one Azerbaijani instruction line (`FACTS_HEADER`/`FACTS_RULES` in `retrieve.py`, one per audience since 2026-12-15). The existing system
  prompt is unchanged.
- **Test** (`MODE = "RAG_EVAL"`): base, base+facts, tuned, tuned+facts on the 95 test questions, then the
  blind fact audit (`finetune/fact_audit.py`) on all four, with 15 answers from the first audit mixed
  in to check the readers agree with it.
- **For serving later:** the same index and block would run in the assistant service (Go port or a
  Python sidecar); the sheets would need to be kept in step with the app.
- **Result (RAG_EVAL audit):** usable answers 76% for tuned+facts vs 38% for tuned alone.

### 4b. Lookup fixes, training with facts, "not covered" examples (2026-12-15)

- **Lookup fixes** in `retrieve.py`:
  - the word list now has weights (`GLOSSARY` values may be `(words, weight)`) and two-word phrases
    (`GLOSSARY_PHRASES`, e.g. «lider lövhə» → leaderboard, while «lövhə» alone → whiteboard);
  - «xal», «vaxt», «rejim» count less (`QUERY_WEIGHTS`), and common verb starts are stop words (`STOP_STEMS`);
  - new words: «azal», «sil», «dəyiş», «dost», «limit», «məhdudiyyət», «sinif», «doğru», «ianə» and others;
  - two parts of excluded sections come back (`INCLUDE_PARTS`): the plain list of question types
    (exam.md §2.2, without the code) and two items of the partner panel's "does NOT do" list. The
    reward-proposal list stays out (partner/admin workflow);
  - items about the planned LLM service are left out;
  - **the "does NOT do" slot:** a question that asks whether something exists or is possible («varmı»,
    «mümkündürmü», «bilərəmmi», «olar?», «yoxdur»; not "how/where" questions) gets one extra "What the app
    does NOT do" section (up to 1,300 more characters), preferring the area of the sections already picked.
    Used in 145 of the 962 conversations.
- **Recall** (ranking only, without the slot; tuned on train, reported on test):

  | | hit@1 | hit@3 | hit@5 |
  |---|---|---|---|
  | test, before | 0.58 | 0.90 | 0.93 |
  | test, after | 0.66 | 0.92 | 0.94 |
  | train, before | 0.66 | 0.89 | 0.93 |
  | train, after | 0.69 | 0.89 | 0.93 |

  Of the 15 named misses from the RAG_EVAL audit (plus exam_types-00042), 14 of 16 now get the section
  they needed (13 of the 15 named ones).
- **Rule lines per audience** (`FACTS_RULES`): no button, page or section names that aren't in the facts;
  say plainly when the facts don't cover it; a child is sent to a parent, a parent to the «Əlaqə» page.
- **Training with facts:** split `app_help_v2` (`prep.py facts-split`) has the same 962 conversations
  and ids as v1, with each question's facts in the system prompt; `rag` in each record says which sections
  and where the plain prompt ends. `finetune.ipynb` `FACTS = True` trains on it and answers the test both
  with facts (`tuned_facts`) and without (`tuned`, the control). KAGGLE_GUIDE.md B7.
- **"Facts don't cover it" drafts:** spec `generation/specs/app_help_gaps.json`, 120 targets (60 "the app
  doesn't do this", 60 "the facts don't say"), half children, half parents, 180 drafts on Kaggle (about
  35-45 min). Drafted by Qwen3-32B, reviewed by a person; post-processing shows the reviewer which fact
  sections the trained model will see for each question. KAGGLE_GUIDE.md 6b.
- **Reference fixes:** the RAG_EVAL readers flagged 15 reference answers (44 audit rows).
  `gen.py export-ref-fixes` made `data/drafts/full_v2/reference_fixes.xlsx` (question, current answer,
  the readers' notes, the fact); the reviewer writes the whole corrected answer in "correction", and
  `gen.py apply-ref-fixes` merges it back (re-validated) for `prep.py facts-split --replace`.
- **Reviewed and merged (2026-12-15).** Both sheets came back from the reviewer ZAHRA. Two earlier versions were
  Claude-written and were discarded. The user confirmed she wrote this version by hand, after being told that
  the files carry no application metadata and that each sheet repeats one comment.
  - **Gaps:** all 141 merged, 0 failing checks (`data/drafts/gaps/README.md`).
  - **References:** 14 of 15 merged; `lessons-00035` was left out.
  - **Multi-turn rows:** 17 multi-turn conversations got a single answer without markers. They were kept as their
    first exchange (`--first-exchange` id lists, decided per row, no text written).
  - **Split:** `app_help_v3` = v2 + these (987 train, 109 test); the notebook's default `FACTS_SPLIT`.
    KAGGLE_GUIDE.md B7.
- **First FULL run with facts (2026-12-15) ran out of GPU memory** at its first training step, after 37 minutes
  of base_facts answers. Those answers are kept in `finetune/facts_run/`: 50/109 passed the automatic checks.
  Fixed:
  - batch 1 × 16;
  - a loss that runs the LM head only on the answer tokens (checked against the model's own loss at the start);
  - a memory preflight (one generate on the longest test prompts, and one training step on the longest example)
    that stops within minutes;
  - all answers after training, base ones with the adapter switched off;
  - `report.py merge-answers` to reuse those base_facts answers after checking that they are comparable.

- **FULL run with facts done (2026-12-16, `finetune/facts_run2`):**
  - preflight peak 5.25 GiB;
  - 6.4 h of training for 3 epochs;
  - best eval loss after epoch 2.
  - **Blind fact audit** (`finetune/facts_run2_merged/FACT_AUDIT.md`): tuned_facts 79% usable (86% on the 81
    unchanged questions, vs 78% for B6's), base_facts 58%, tuned without facts 22%. Trained with facts, the model
    must always get them.
  - On the 14 gaps questions it says "no / don't know" in 9, but sends parents to «Əlaqə» in only 1 of 8.

### 4c. Second round: lookup, 2 epochs, parent-heavy gaps2 drafts (2026-12-16)

- **Lookup fixes** (`retrieve.py`):
  - `GLOSSARY_COMBOS` matches words that together mean more, anywhere in the question: «imtahan» + «profil»
    → the İmtahan paneli entry; «valideyn» + «panel» → Analitika; «dərs» + «qeyd/izlə» → recording and board
    pictures; «dərs» + «növbəti / nə vaxt» → "no scheduled lessons"; «xal/imtahan» + «hesabla» → scoring.
  - `GLOSSARY_NOT` and `LONG_STEMS` keep «hesablanır» (calculated) apart from «hesab» (account).
  - New phrases: «vaxta qədər», «son tarix» → deadline; «bacarıq xəritə» → skill radar; «düzgün işləmir».
  - All 7 retrieval misses of the facts_run2 audit are fixed, and the 14 fixed in 4b stay fixed. These are
    checked in `tests/test_finetune.py` (`RETRIEVAL_TARGETS`). `wallet_vouchers-00088` is still a miss.
  - No fact sheet was changed.

  | recall (hit@1 / 3 / 5, ranking only) | before | after |
  |---|---|---|
  | v3 test (109) | 0.60 / 0.85 / 0.89 | 0.65 / 0.87 / 0.90 |
  | v3 train (987) | 0.63 / 0.83 / 0.87 | 0.64 / 0.83 / 0.88 |
  | v1 test (95) | 0.66 / 0.92 / 0.94 | 0.72 / 0.94 / 0.95 |

  - With the "does NOT do" slot counted, 955 of 1,096 v3 questions get a needed section (was 949; none lost).
- **Splits retrieved again** (`prep.py all`): same ids and sides. 14 v3 test questions get different sections
  than in facts_run2, so its base_facts can't be merged into the next run (`merge-answers` refuses).
- **2 epochs with facts** (`finetune.ipynb`):
  - `EPOCHS = None` means 2 with FACTS and 3 without;
  - hard stop 8 h;
  - about 5.3-5.5 h in all (KAGGLE_GUIDE.md B8).
- **gaps2 drafts** (spec `generation/specs/app_help_gaps2.json`, `TASKS = ("app_help_gaps2",)`):
  - **Size:** 96 drafts (32 + 32 targets), 2/3 parents, single-turn, new topics only.
  - **Repeats:** a draft that repeats a reviewed round-1 question is rejected (`specs/app_help_gaps2_avoid.json`,
    from `gen.py avoid-list`).
  - **The "no, then route, then stop" rule:** each draft's flags start with `RULE ok` or
    `RULE broken: plain/route/stop/guess/promise/label`. Only 51 of the 141 round-1 answers pass it.
  - **Time:** about 25-30 min on Kaggle. Expect about 75-80 kept and about 60 usable after review.
  - KAGGLE_GUIDE.md 6c.
- **`app_help_v4`** = v3 + reviewed gaps2. `prep.py all` builds it once `data/drafts/gaps2/reviewed.jsonl`
  exists. Each extra file is split on its own, so v3's records keep their sides. It is the notebook's default
  `FACTS_SPLIT`.
- **Open for the user:**
  - two topics have no fact sheet line at all: **interface language** (can the app be switched to Russian or
    English?) and **TV / smartwatch use**;
  - also not covered: price and subscription, which round-1 answers kept running into.

  The model invents answers to these. A sheet line from the owning agents, with the user's facts, would let it
  answer them.

## 5. Later: serving (Kaggle cannot serve)

Kaggle notebooks are batch jobs: no inbound traffic, sessions end. The
current production (one free Render web service) cannot run a model either.
The options below need a paid host. Prices change, so each one gets a
current quote before it is proposed for real:

- **CPU, quantised GGUF** (llama.cpp server) on a paid VM: cheapest. 4B at
  4-bit is a few GB of RAM, but replies are slow (a few tokens per second).
  Maybe enough for a pilot, not for live chat with many children.
- **Serverless GPU** (e.g. Modal, RunPod serverless, Hugging Face Inference
  Endpoints with scale-to-zero): pay per second of GPU, with cold starts
  of tens of seconds.
- **Always-on small GPU** (e.g. an L4 or A10 class card) running vLLM:
  smooth streaming chat, at a fixed monthly cost.

Whether llama.cpp and vLLM support Qwen3.5's architecture must be checked
when we get there (Qwen3-8B has no such question).

**Tester page (2026-12-16):** `serve/modal_demo/` runs the facts_run3 adapter on a Modal T4, scaling to
zero, behind a tester code, with 👍/👎 feedback. The user deploys it. It is a test page for a few outside
testers, not the family-facing assistant. Steps, costs and limits are in `serve/modal_demo/README.md`.
Modal's sign-up refused the user's Azerbaijani phone number, so the page now goes on a **free Hugging Face
Space** (`serve/hf_space/`): the model is merged and converted to GGUF on Kaggle (`notebooks/hf_convert.ipynb`)
and answers on 2 CPU cores in about 1–2 minutes (estimate). Both versions share `serve/shared/`.
Then free accounts turned out to get only Static Spaces, so the user took HF PRO and the Space runs on
**ZeroGPU** (Gradio 5.50): the audited setup with no conversion (Qwen3-4B from the Hub, the facts_run3 adapter
unmerged, 4-bit nf4 like the audit, the eval's decoding), a Gradio UI with its text taken from `page.html`, and
`serve/hf_space/compare_space.py` to compare 20 test answers with the audited ones. The CPU/GGUF path is
kept as an option (`serve/hf_space/CPU_OPTION.md`).

Integration (gateway and backend agents): a new Go `assistant` service puts
the model behind one interface (`Generate`/`Stream` on SİMART's own message
types). The fine-tuned model is served with an OpenAI-compatible endpoint,
and the Claude API is a second implementation of the same interface, used
as the fallback. Safety checks on input and output live in that service,
not in the frontend. Parent controls (assistant on/off, a daily limit,
read-only chat history) are planned there too.

## 6. Terms check: Claude-written training data

**Decided 2026-12-14** (after Anthropic's reply): option 3 below. The
training text is drafted by an open-weight model (section 3a) and reviewed
by people. Claude writes no training examples. `gold.jsonl` stays a style
reference for reviewers only. The summary below is kept for the record.

Much of the data could be written or generated by Claude. This is what
Anthropic's current documents say (read on 2026-12-14). It is a summary for
the user's decision, not legal advice, and this phase does not decide it.

- **Usage Policy** (effective Dec 8, 2026), "Do Not Abuse Our Platform"
  lists, among prohibited uses: "Use outputs to train an AI model (e.g.,
  'model scraping' or 'model distillation')", qualified by "without prior
  authorization from Anthropic". Source: <https://www.anthropic.com/legal/aup>
- **Commercial Terms** (API, Claude for Work, and Claude Code on those
  accounts): the customer must not "access the Services to build a
  competing product or service, including to train competing AI models".
  The customer owns its Outputs, subject to compliance with the Terms.
  Source: <https://www.anthropic.com/legal/commercial-terms>
- **Consumer Terms** (Claude Free/Pro/Max, effective Oct 8, 2025): no use
  "to develop any products or services that compete with our Services,
  including to develop or train any artificial intelligence or machine
  learning algorithms or models". Source:
  <https://www.anthropic.com/legal/consumer-terms>

How this applies here:

- Training a Qwen model on text Claude wrote is "using outputs to train an
  AI model". Under the Usage Policy that needs Anthropic's prior
  authorisation, whether or not the result competes with Claude.
- The Commercial and Consumer Terms add the "competing" restriction; a
  children's assistant that replaces a Claude-based assistant could be read
  as competing.
- **This includes the 57 gold examples in this folder.** They were written
  by Claude (in Claude Code) and are marked `source: "claude_authored"` so
  they can be filtered out.

Options for the user:

1. Ask Anthropic for written authorisation for this use.
2. Write the training data with people (native speakers, teachers), using
   Claude only for things that are not training data (e.g. reviewing,
   or as the runtime fallback).
3. Generate drafts with an open-weights model whose license allows
   training (for example a larger Qwen3.5/3.6 model, Apache-2.0), then
   have people review them.

Which Anthropic account the work runs under (API/Team vs. a personal Pro or
Max plan) decides which terms apply; both restrict it.

Related, for the Claude fallback: Anthropic allows API products for minors
only with extra safeguards, per its support article on organizations
serving minors (<https://support.claude.com/en/articles/9307344-responsible-use-of-anthropic-s-models-guidelines-for-organizations-serving-minors>)
and the Usage Policy.

**Gemma 3 comparison (requested 2026-12-14; `COMPARE` in the notebook,
`smoke/compare.html`):**
- **Licence.** The Gemma Terms of Use (<https://ai.google.dev/gemma/terms>,
  last modified 2026-04-01, Gemma 3 listed in its appendix) define "Model
  Derivatives" to include a model trained with "synthetic data Outputs by
  Gemma", so a Qwen fine-tuned on Gemma drafts would be bound by Gemma's
  terms: §3.1 requires passing on the §3.2 use restrictions as an
  enforceable provision and giving recipients a copy of the terms, and
  "Distribution" includes offering it as a hosted service. Outputs
  themselves are free ("Google claims no rights in Outputs", §3.3). The
  Prohibited Use Policy (<https://ai.google.dev/gemma/prohibited_use_policy>)
  says nothing about training. Gemma 4 is Apache-2.0
  (<https://blog.google/innovation-and-ai/technology/developers-tools/gemma-4/>),
  so it has no such condition, but see the next point.
- **T4 feasibility.** T4 has no bf16; Gemma 3 is reported to give empty or
  NaN output in fp16 (<https://github.com/huggingface/transformers/issues/36822>,
  <https://discuss.vllm.ai/t/gemma3-on-a-t4-gpu/643>), and Gemma 4's
  head-dim-512 attention fails on Turing in vLLM without an unmerged patch
  (<https://discuss.vllm.ai/t/title-outofresources-shared-memory-98304-65536-on-turing-sm75-global-attention-layers-with-head-dim-512/2990>).
- **Result on Kaggle (2026-12-14): Gemma 3 does not run on the T4s.** vLLM
  refuses to load it: "The model type 'gemma3' does not support float16.
  Reason: Numerical instability. Please use bfloat16 or float32 instead."
  This happened both normally and with `enforce_eager`. T4 has no bfloat16,
  and float32 with AWQ isn't workable, so Gemma is out on Kaggle's free
  GPUs. The licence condition above made it unattractive anyway. **The user
  stays with Qwen3-32B.** The notebook keeps the Gemma settings, but now
  skips a Gemma model at once on a GPU below compute capability 8.0, with a
  clear message and no eager retry.

**Decision (2026-12-14): full drafting for app help only.** The user read
the latest 20 Qwen smoke drafts (`llm/data/drafts/smoke/compare.html`):
- **App help** is usable with edits. The fixes from it: "siz" verb forms in
  a child answer are now rejected (unless clearly plural), "düzəlişli" and
  "məxsusi" are bad words (birbaşa / şəxsi), and the app-help spec repeats
  "only features written in the FACTS" (a draft invented class "game and
  competition groups").
- **Child chat and safety** were often meaningless: "qələbə" in a Caspian
  Sea answer, "Yer səthi nəyə görə yoxlayır", a robot named "Qızıl Qul", an
  incoherent hate-speech conversation, "112 😊" for "a bit scared".
  Their specs are left unchanged until an approach is chosen (open question
  11). The notebook's `TASKS = ("app_help",)` drafts 1,665 drafts (about 3
  hours). Draft ids are those of the full plan, so a later run with more
  tasks continues without collisions.

## 7. Open questions for the user

0. **First fine-tune** (2026-12-15): ~~run `finetune.ipynb` SMOKE, then FULL~~ done (39% usable
   by the fact audit). Next: the `RAG_EVAL` run (KAGGLE_GUIDE part B6) and its fact audit. If facts in
   the prompt help, the next data round could train with facts in the prompt too (the model learns to
   use them); if not, consider Qwen3-8B or the Claude API fallback.

1. **Reviewer**: who reviews the drafts in Azerbaijani (a native speaker)?
   Roughly 3,800 rows at 40–60 an hour is 65–95 hours of review. Should part of it be
   split across two people, or should the first round be cut to the highest
   priority categories (safety, app help)?
2. ~~**Generator for the full run**~~: decided: `"32b"` (Qwen3-32B-AWQ, ~6
   hours measured). Earlier question: `"32b"` or `"14b-dp"`? Run the
   smoke test and probe with each, compare the drafts' Azerbaijani, then
   decide. A mix (32B for safety and child chat, 14B for the rest) is
   possible but not built.
3. **Ages**: what is the real age range of SİMART's children? (The specs
   spread the three bands evenly for now.)
4. ~~**General-knowledge answers**~~: decided 2026-12-14: `child_chat.curiosity`
   and the factual `over_refusal_guard` topics are **kept, with a
   needs_fact_check review flag** (the reviewer checks every fact against a
   reliable source; see `generation/REVIEW_GUIDE.az.md` §7).
5. **Release bar**: are the thresholds in section 4 right?
6. **Eval runs on the Claude API** for comparison (not for training data),
   and an LLM judge: allowed with a cost estimate first?
7. **Hosting**: which serving option to price when the model is ready?
8. **Gated datasets** (allmalab, LocalDoc Dolly): OK to accept their terms
   on a SİMART Hugging Face account when we download them on Kaggle?
9. **Draft files**: should the reviewed JSONL files be committed under
   `llm/data/`, or kept outside the repo?
10. ~~**Gemma drafts for training?**~~ Closed 2026-12-14: Gemma 3 can't run
    on Kaggle's T4s (vLLM refuses float16), and its licence would bind the
    fine-tuned model anyway. The drafts come from Qwen3-32B.
11. **How to build child_chat and safety data**, now that Qwen's drafts for
    them were often meaningless. Options:
    - a human-written set (smaller, but right by construction);
    - English drafts plus human translation into Azerbaijani (an open model
      writes coherent English more reliably; translation costs reviewer
      time);
    - no fine-tuned model for these: call the Claude API at runtime for the
      child chat and safety answers, with the safety rules in the system
      prompt and in code (costs per request, needs the key on the server).
12. **Facts no sheet covers** (2026-12-16): the assistant still invents answers about these, because no fact sheet
    says anything about them. Facts to add (by the owning agents, once the user says what is true):
    - can the app's language be switched (Russian, English)?
    - can SİMART be used on a TV or a smartwatch?
    - is SİMART free, or is there a subscription?
13. **The next retrain waits for the gaps2 review** (one run with the lookup fixes, gaps2 and 2 epochs;
    KAGGLE_GUIDE.md 6c, then B8). Who reviews the ~78 gaps2 drafts, and should the round-1 gaps answers that break
    the "no, then route, then stop" rule (90 of 141) get a second look?
