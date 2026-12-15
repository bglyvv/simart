# SİMART LLM: fine-tuning plan

Status (2026-12-14): **design, data foundations and the draft-data pipeline.**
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
  notebooks/
    draft_data.ipynb       Kaggle notebook: drafts with the open-weight generator
    KAGGLE_GUIDE.md        step by step for the user
```

Later phases add the training and eval notebooks to `llm/notebooks/` and
`llm/eval/` (test and safety sets, scoring). Training code never goes into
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

**Recommendation: Qwen3.5-4B, chosen by the eval below rather than assumed**:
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
