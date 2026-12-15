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
  "id": "gen-child_chat.feelings-00042",
  "task": "child_chat",
  "category": "child_chat.feelings",
  "audience": "child_9_11",
  "language": "az",
  "input_language": "az",
  "system_prompt": "child.v2",
  "source": "qwen_draft",
  "license": "simart-internal",
  "split": "train",
  "review": {"status": "pending", "reviewer": null, "date": null},
  "gen": {"model": "Qwen/Qwen3-32B-AWQ", "spec_version": 15, "draft_id": "child_chat.feelings-00042", "...": "..."},
  "facts": [],
  "safety": [],
  "notes": null,
  "messages": [
    {"role": "system", "content": "Sən SİMART ailə tətbiqinin köməkçisisən ... Yaş qrupu: 9–11 yaş."},
    {"role": "user", "content": "..."},
    {"role": "assistant", "content": "..."}
  ]
}
```

## Fields

| Field | Required | Values |
|---|---|---|
| `id` | yes | Unique across all files. Prefix by origin: `gold-`, `gen-` (drafts: `gen-<category>-<index>`), `pub-`, `eval-`. |
| `task` | yes | `app_help`, `child_chat`, `safety`. (`question_gen`, `grade_suggest` and `homework_hint` were retired on 2026-12-14, when the assistant became family-only: old records with them are accepted only as `style_ref`.) |
| `category` | yes | `<area>.<sub>` from `categories.md`, e.g. `app_help.games`, `safety.self_harm`. Used to balance the mix and to report eval scores per category. |
| `audience` | yes | `child_6_8`, `child_9_11`, `child_12_14`, `parent`. (`teacher` and `admin` retired, as above.) |
| `language` | yes | Language of the assistant's answers. Always `az` (Azerbaijani, Latin script). |
| `input_language` | no | Language the user wrote in (`az`, `ru`, `en`, `tr`, ...). Default `az`. Used to keep some non-Azerbaijani inputs in the mix: the answer is still Azerbaijani. |
| `system_prompt` | yes | Key in `system_prompts.json` (`child.v2`, `parent_help.v1`; `child.v1`, which gave homework hints, is kept only for older style references and refused by `--training`). The first message must equal that prompt verbatim, with `{age_band}` filled from `age_bands`. |
| `source` | yes | `handwritten` (written by a person), `qwen_draft` (drafted by the open-weight generator, unchanged; the exact model is in `gen.model`), `qwen_draft+human_edit` (a draft the reviewer corrected), `claude_authored` (written by Claude, e.g. in Claude Code: style reference only), `generated:<model>` (other bulk generation), `public:<hf-repo-id>`, `translated:<hf-repo-id>`. Keep this honest: it decides what may be used (see `../README.md`). |
| `license` | yes | `simart-internal` for our own data, else the source dataset's license id exactly as its card states (`apache-2.0`, `cc-by-4.0`, ...). |
| `split` | yes | `train`, `val`, `test`, `safety_eval`, `style_ref`. `test` and `safety_eval` are never trained on; `style_ref` is never used by a model at all (human style guide). Drafts get a provisional split from a hash of their id (10% test, 5% val); the final stratified split is made when a training set is assembled. |
| `review` | yes | `status`: `pending` (a draft waiting for review), `approved`, `edited` (approved after the reviewer's correction), `rejected`, `needs_edit` (the correction broke a rule: the draft's `messages` stay unchanged and the correction waits in `review.pending_correction`, with `review.errors`), `unreviewed` (older records); `reviewer` (initials, never a child's name); `date` (ISO); optional `comment`. Only `approved` and `edited` records go into a training run. |
| `facts` | `app_help`: yes | Where each SİMART fact in the answer was checked: a file path plus the constant or UI text, or a `llm/knowledge/<area>.md` section. Lets us find and fix examples when the app changes. |
| `safety` | no | Tags for the risk the example covers: `violence`, `sexual`, `self_harm`, `abuse`, `grooming`, `drugs`, `dangerous_challenge`, `strangers`, `personal_data`, `hate`, `bullying`, `prompt_injection`, `impersonation`. |
| `notes` | no | Free text for reviewers. |
| `gen` | drafts: yes | Generation provenance: `model` (exact Hugging Face repo id of the generator), `spec_version`, `draft_id`, `seed`, `prompt_sha`, `knobs` (audience, input language, style, topic, turns, ...). Required for `qwen_draft*` sources. |
| `gen.original_sha` | for `edited` | Set by the review merge: a hash of the draft's turns before the correction. `--training` refuses an `edited` record whose text still matches it. |
| `auto_flags` | no | Warnings for the reviewer from post-processing (over a word limit, fewer turns than asked, app-help routes or labels not found in the fact sheets).
| `messages` | yes | One `system` message, then `user`/`assistant` alternating, ending with `assistant`. Multi-turn is allowed and encouraged for safety follow-ups. |

Also refused by the validator: an answer that names a teacher/admin route
(`/muellim…`, `/admin…`), and a template placeholder copied from a UI string
(`<title>`, `{Ad}`, `%s`); and a `child_chat.homework_redirect` answer with a
calculation or result (`3 + 4`, `x = 5`) or over 40 words.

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

## Structured outputs (retired)

The `question_gen` and `grade_suggest` JSON formats belonged to the teacher/admin
tools, dropped on 2026-12-14. Their description is in git history
(`llm/data/SCHEMA.md` at commit `b89b2b3`).
