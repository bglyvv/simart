# "Facts don't cover it" drafts (`app_help_gaps`), reviewed

- **Drafts:** Kaggle run of `draft_data.ipynb` with `TASKS = ("app_help_gaps",)`, model `Qwen/Qwen3-32B-AWQ`
  (`summary.json`). 180 generated, 141 kept by the checks (`drafts.jsonl`), 39 rejected (`rejected.jsonl`).
- **Review sheet:** `review.xlsx`. The returned sheet is `review_reviewed.xlsx`
  (sha256 `9c6754c0ea331f2f…`).
  - 141 rows, all `edit`, each with a full replacement answer.
  - Reviewer: **ZAHRA**.

## Provenance

Two earlier returned versions of this sheet were written by Claude. They were discarded and are not used anywhere.

The coordinator told the user two things about this version:

- The file was saved by a script. It has no `docProps` (no Excel/Numbers application or author metadata).
- Every row has the same comment («Tam əvəzləyici cavab; təsdiqlənməyən məlumatlar ehtiyatla ifadə edilib.»).

After being told this, **the user confirmed on 2026-12-15 that ZAHRA wrote the corrections by hand.** Each
merged record's `review.provenance` says so.

## Merge (2026-12-15)

```sh
python3 -I llm/generation/gen.py merge-review llm/data/drafts/gaps/review_reviewed.xlsx \
    llm/data/drafts/gaps/drafts.jsonl --out llm/data/drafts/gaps/reviewed.jsonl \
    --first-exchange @llm/data/drafts/gaps/first_exchange.txt \
    --provenance "Corrections hand-written by the reviewer ZAHRA (user-confirmed, 2026-12-15)"
```

### Result

- 141 edited; 0 failed the checks (validator and route/label guard). Nothing was rejected or left out.
- **Multi-turn rows.** The 15 multi-turn conversations got a single answer with no `[..]` markers.
  - The simart-llm agent read each one. In each, the answer is to the first question.
  - So those records keep only the first user turn (verbatim) and her answer; `review.first_exchange_only` is set.
  - The ids and the reasons are in `first_exchange.txt`.
  - No text was written or changed by an agent.

### Counts

| | child 6–8 | child 9–11 | child 12–14 | parent | all |
|---|---|---|---|---|---|
| gaps_not_do | 12 | 13 | 8 | 38 | 71 |
| gaps_unknown | 13 | 11 | 8 | 38 | 70 |

### Soft spec flags

These are the spec's style hints (`post.rag_flags`), not rules. Records with them were merged.

| Flag | Answers | What it means |
|---|---|---|
| `route?` | 68 | no parent / «Əlaqə» pointer |
| `plain?` | 58 | the first sentence doesn't say "no" or "don't know" in a form the check knows |
| `label?` | 18 flags, about 17 records | a quoted name not in the facts the model will see |
| `facts?` | 13 | no "does NOT do" list retrieved for a `gaps_not_do` question |

- **Guard flags:** 4 labels not in the fact sheets («Qar qovşağı», «İştirakçılar», «SİMART qutusu» twice).
- **Validator warning:** 1, on `gaps_not_do-00053` ("voice messages: chats are text and emoji only").

## Used in

`llm/data/splits/app_help_v3`: `prep.py facts-split --extra`. 120 records went to train and 14 to test, after 7
train near-duplicates of test records were dropped.
