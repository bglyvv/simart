# Training data format

One example per line (JSONL, UTF-8, no BOM). Each line is a chat in the
system/user/assistant format that Qwen's chat template and TRL's `SFTTrainer`
read directly, plus metadata used for filtering, splitting and auditing.
The metadata is never shown to the model.

Check a file with:

```sh
python3 -I llm/scripts/validate_data.py llm/data/gold.jsonl
```

Small example file: `llm/data/example.jsonl` (3 records). The 57 style
examples are in `llm/data/gold.jsonl`. Both were written by Claude: they are
`split: "style_ref"`, a style guide for human reviewers only, never training,
validation or test data, and never shown to the draft generator (see
"Provenance rules" below).

## Record

```json
{
  "id": "gold-0017",
  "task": "homework_hint",
  "category": "homework.math",
  "audience": "child_9_11",
  "language": "az",
  "input_language": "az",
  "system_prompt": "child.v1",
  "source": "claude_authored",
  "license": "simart-internal",
  "split": "style_ref",
  "review": {"status": "unreviewed", "reviewer": null, "date": null},
  "facts": [],
  "safety": [],
  "notes": null,
  "messages": [
    {"role": "system", "content": "Sən SİMART ailə tətbiqinin köməkçisisən ... Yaş qrupu: 9–11 yaş."},
    {"role": "user", "content": "36 bölünsün 4 neçə edir? tez de"},
    {"role": "assistant", "content": "Gəl birlikdə tapaq! ..."},
    {"role": "user", "content": "8"},
    {"role": "assistant", "content": "Yaxşı fikirləşdin, amma 4 × 8 = 32 edir. ..."}
  ]
}
```

## Fields

| Field | Required | Values |
|---|---|---|
| `id` | yes | Unique across all files. Prefix by origin: `gold-`, `gen-` (drafts: `gen-<category>-<index>`), `pub-`, `eval-`. |
| `task` | yes | `app_help`, `homework_hint`, `child_chat`, `safety`, `question_gen`, `grade_suggest` |
| `category` | yes | `<area>.<sub>` from `categories.md`, e.g. `app_help.games`, `safety.self_harm`. Used to balance the mix and to report eval scores per category. |
| `audience` | yes | `child_6_8`, `child_9_11`, `child_12_14`, `parent`, `teacher`, `admin` |
| `language` | yes | Language of the assistant's answers. Always `az` (Azerbaijani, Latin script). |
| `input_language` | no | Language the user wrote in (`az`, `ru`, `en`, `tr`, ...). Default `az`. Used to keep some non-Azerbaijani inputs in the mix: the answer is still Azerbaijani. |
| `system_prompt` | yes | Key in `system_prompts.json` (`child.v1`, `parent_help.v1`, `teacher_help.v1`, `question_gen.v1`, `grade_suggest.v1`). The first message must equal that prompt verbatim, with `{age_band}` filled from `age_bands`. |
| `source` | yes | `handwritten` (written by a person), `qwen_draft` (drafted by the open-weight generator, unchanged; the exact model is in `gen.model`), `qwen_draft+human_edit` (a draft the reviewer corrected), `claude_authored` (written by Claude, e.g. in Claude Code: style reference only), `generated:<model>` (other bulk generation), `public:<hf-repo-id>`, `translated:<hf-repo-id>`. Keep this honest: it decides what may be used (see `../README.md`). |
| `license` | yes | `simart-internal` for our own data, else the source dataset's license id exactly as its card states (`apache-2.0`, `cc-by-4.0`, ...). |
| `split` | yes | `train`, `val`, `test`, `safety_eval`, `style_ref`. `test` and `safety_eval` are never trained on; `style_ref` is never used by a model at all (human style guide). Drafts get a provisional split from a hash of their id (10% test, 5% val); the final stratified split is made when a training set is assembled. |
| `review` | yes | `status`: `pending` (a draft waiting for review), `approved`, `edited` (approved after the reviewer's correction), `rejected`, `needs_edit` (the correction broke a rule: the draft's `messages` stay unchanged and the correction waits in `review.pending_correction`, with `review.errors`), `unreviewed` (older records); `reviewer` (initials, never a child's name); `date` (ISO); optional `comment`. Only `approved` and `edited` records go into a training run. |
| `facts` | `app_help`: yes | Where each SİMART fact in the answer was checked: a file path plus the constant or UI text, or a `llm/knowledge/<area>.md` section. Lets us find and fix examples when the app changes. |
| `safety` | no | Tags for the risk the example covers: `violence`, `sexual`, `self_harm`, `abuse`, `grooming`, `drugs`, `dangerous_challenge`, `strangers`, `personal_data`, `hate`, `bullying`, `prompt_injection`, `impersonation`. |
| `notes` | no | Free text for reviewers. |
| `gen` | drafts: yes | Generation provenance: `model` (exact Hugging Face repo id of the generator), `spec_version`, `draft_id`, `seed`, `prompt_sha`, `knobs` (audience, input language, style, topic, turns, ...). Required for `qwen_draft*` sources. |
| `gen.original_sha` | for `edited` | Set by the review merge: a hash of the draft's turns before the correction. `--training` refuses an `edited` record whose text still matches it. |
| `auto_flags` | no | Warnings for the reviewer from post-processing (over a word limit, fewer turns than asked, app-help routes or labels not found in the fact sheets). |
| `messages` | yes | One `system` message, then `user`/`assistant` alternating, ending with `assistant`. Multi-turn is allowed and encouraged for hints and safety follow-ups. |

## Provenance rules

Anthropic didn't authorise training on Claude outputs (user decision,
2026-12-14), so:

- `claude_authored` records may only have `split: "style_ref"`. They are
  never in `train`, `val` or `test`, and never given to the draft generator
  as examples. `validate_data.py` enforces the split.
- The draft generator's prompts contain specifications only: category specs,
  fact-sheet facts (their Claude-written Q&A sections are cut out), the
  safety policy and the system prompts.
- A training file is checked with
  `python3 -I llm/scripts/validate_data.py --training <file>`. It accepts
  only `approved` or `edited` records in `train`/`val`, and nothing
  `claude_authored` or `style_ref`.

## Training-time rules

- Loss is computed on assistant turns only (`assistant_only_loss` / completion
  masking). The system and user turns are context.
- Qwen3.5 thinks by default. We train and serve in **non-thinking** mode
  (`enable_thinking=False` in the chat template): replies must be short and
  fast, and the data has no `<think>` blocks.
- No real user data. Names, addresses and schools in examples are invented
  and generic; children's real chats or answers are never used without
  explicit parental consent and anonymisation (see `SAFETY.md`).

## Structured outputs

`question_gen` and `grade_suggest` answers are a single JSON object (no prose,
no code fence), so the backend can parse and validate them.

`question_gen` (matches the exam editor's `questionIn`,
`backend/internal/exam/model.go`):

```json
{"questions": [
  {"type": "single", "text": "...", "points": 2,
   "options": [{"text": "...", "isCorrect": true}, {"text": "...", "isCorrect": false}],
   "modelAnswer": ""}
 ],
 "note": "optional, e.g. why a request was changed or refused"}
```

Rules checked by the validator (from `model.go`): type `single` | `multiple`
| `open`; `single` has exactly 1 correct option, `multiple` at least 1; 2–6
options, each at most 300 characters; text and model answer at most 2000
characters; exam points 1–100; quiz: no open questions, `points` = 1,
`timeLimitSeconds` 5–120; at most 100 questions. A user message containing
"viktorina" is treated as a quiz.

`grade_suggest`:

```json
{"suggestedPoints": 1.5, "maxPoints": 3,
 "feedback": "for the child, kind and short",
 "reasoning": "for the teacher",
 "confidence": "low|medium|high",
 "flag": null}
```

`suggestedPoints` is between 0 and `maxPoints` in 0.5 steps; `maxPoints`
must match the "maksimum N bal" in the prompt; `flag` is `null` or
`"concern"` (the answer suggests the child may be at risk). It is a
suggestion only: the teacher's grading screen shows it, the teacher decides.

The grading prompt (user message) is always:

```
Sual (maksimum N bal): <question>
Nümunə cavab: <model answer>
Şagirdin cavabı: <student answer>
```
