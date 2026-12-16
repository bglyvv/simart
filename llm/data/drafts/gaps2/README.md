# Second "facts don't cover it" drafts (`app_help_gaps2`), reviewed

- **Drafts:** Kaggle run of `draft_data.ipynb` with `TASKS = ("app_help_gaps2",)`, model `Qwen/Qwen3-32B-AWQ`
  (`summary.json`). 96 generated, 87 kept by the checks (`drafts.jsonl`), 9 rejected (`rejected.jsonl`).
- **Review sheet:** `review.xlsx`. The returned sheet is `review_reviewed.xlsx`
  (received as `review_3_ZAHRA_updated.xlsx`, sha256 `96678251ac3f77aa…`).
  - 87 rows: 85 `edit`, each with a full replacement answer, and 2 `reject`.
  - Reviewer: **ZAHRA**.

## Provenance

The coordinator noted the same signs as in round 1 (`../gaps/README.md`):

- The file was saved by a script (openpyxl).
- Only two comments are used, one on every row.

The answers are also very uniform:

- 47 of the 85 are one of two fixed sentences, both meaning "I don't know":
  - parents: «Bu barədə dəqiq məlumatım yoxdur. «Əlaqə» səhifəsindən SİMART komandasına müraciət edə bilərsiniz.»
  - children: «Bu barədə əmin deyiləm. Valideynindən kömək istəyə bilərsən.»
- 37 start «Xeyr.».

On 2026-12-15 the user confirmed that ZAHRA writes her corrections by hand. This sheet was not separately confirmed.
Each merged record's `review.provenance` says this.

## Merge (2026-12-16)

```sh
python3 -I llm/generation/gen.py merge-review llm/data/drafts/gaps2/review_reviewed.xlsx \
    llm/data/drafts/gaps2/drafts.jsonl --out llm/data/drafts/gaps2/reviewed.jsonl \
    --provenance "Corrections by the reviewer ZAHRA (review_3_ZAHRA_updated.xlsx, 2026-12-16); the user confirmed on 2026-12-15 that she writes corrections by hand; this sheet was not separately confirmed"
```

- **Result:** 85 edited, 2 rejected, 0 failed the checks. There were no multi-turn rows.
- **Used in:** `prep.py all` puts the 85 records into `llm/data/splits/app_help_v4`: 73 train, 9 test, and the
  rest dropped as near-duplicates. v4 is v3 plus these.
- **Watch in the next fact audit:** whether the uniform "I don't know" answers make the model refuse questions the
  facts do answer (the `no_answer` count).
