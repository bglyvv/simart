# Public data sources

Checked on 2026-12-14 from each dataset's Hugging Face card (metadata,
README text and the viewer's row counts). **Nothing was downloaded.**
"License" is what the card says; "Commercial?" is our reading, not legal
advice. Cards change: re-check the license on the day you download, and
record it in each record's `license` field.

## Recommended (top 5)

1. **`allmalab/az-multiple-choice-questions`**: Apache-2.0; the card says
   "educational, research, and commercial purposes". 241 MB, 10K–100K rows,
   22 subjects (mostly school subjects), 2–7 options. Gated (accept
   conditions). Formatting issues noted on the card; provenance hints at
   scraping. Use (was: seeds for the dropped `question_gen` task): a held-out
   slice for eval. Curated by aLLMA Lab (arXiv 2407.02337).
2. **`az-llm/az_instruct_qa-v1.0` (6,821 rows) + `az-llm/az_creative-v1.0`
   (3,713 rows)**: CC-BY 4.0 in the card body (metadata field empty).
   Native Azerbaijani explanatory QA and stories/role-play; generation
   method not stated (rows carry a "context used to generate the answer",
   so likely model-generated). Use: general child chat style, after
   filtering adult topics and spot-checking.
3. **`LocalDoc/databricks-dolly-azerbaijan`**: CC-BY-SA-3.0, 10K–100K rows,
   translation of the human-written Dolly set (no model-output terms
   attached). Gated. Use: general instruction following. ShareAlike applies
   to redistributing the data; whether it reaches model weights is a
   question for counsel.
4. **Eval-only suite** (never train on these):
   - `CohereLabs/include-base-44`, config `Azerbaijani`: 578 real exam
     questions, Apache-2.0.
   - `LocalDoc/YOXLA-Benchmark`: 1,443 closed-answer items, CC-BY-4.0.
   - AZ-Eval (`github.com/nihatgaribli/AZ-Eval`): 356 human-verified
     short-answer items (a newer repo has 1,006), data CC BY 4.0, code MIT.
   - `facebook/belebele`, `azj_Latn`: 900 reading-comprehension items,
     CC-BY-SA-4.0.
5. **`LocalDoc/ai2_arc_AZ`** (7,787 rows, Apache-2.0, grade-school science
   MCQ, translated) and an easy-problem slice of
   **`LocalDoc/numina_math_azerbaijani`** (358,100 rows, Apache-2.0,
   translated competition math, mostly too hard for children). Use:
   homework-hint and question-generation material at a child's level.

## Full table

| Dataset | Size | License (card) | Commercial? | How made | Use |
|---|---|---|---|---|---|
| az-llm/az_instruct_qa-v1.0 | 6,821 | CC-BY 4.0 (body) | yes | not stated, likely generated | SFT, filtered |
| az-llm/az_academic_qa-v1.0 | 6,533 | CC-BY 4.0 (body) | yes | not stated | sparingly (adult register) |
| az-llm/az_creative-v1.0 | 3,713 | CC-BY 4.0 (body) | yes | not stated | SFT (stories) |
| allmalab/az-multiple-choice-questions | 10K–100K | Apache-2.0 | yes | curated, partly scraped | eval (question_gen dropped 2026-12-14) |
| CohereLabs/include-base-44 (Azerbaijani) | 578 | Apache-2.0 | yes | real exams | eval only |
| LocalDoc/YOXLA-Benchmark | 1,443 | CC-BY-4.0 | yes | rule/Wikidata answers | eval only |
| AZ-Eval (GitHub) | 356 / 1,006 | CC BY 4.0 | yes | hand-written + templated, verified | eval only |
| facebook/belebele azj_Latn | 900 | CC-BY-SA-4.0 | yes (SA) | human translation | eval only |
| openlanguagedata/flores_plus azj_Latn | 997 + 1,012 | CC BY-SA 4.0 | card: not for training | human translation | translation eval only |
| LocalDoc/databricks-dolly-azerbaijan | 10K–100K | CC-BY-SA-3.0 | yes (SA) | translation of human data | SFT |
| LocalDoc/smoltalk_az | 512,096 | CC-BY-4.0 | yes | MT of a synthetic set | SFT sample, filtered |
| LocalDoc/ai2_arc_AZ | 7,787 | Apache-2.0 | yes | translation | hints, question seeds, eval |
| LocalDoc/MMLU-Pro-AZ | 11,927 | Apache-2.0 | yes | translation | eval |
| LocalDoc/numina_math_azerbaijani | 358,100 | Apache-2.0 | yes | translation of model-written solutions | easy slice only |
| LocalDoc/gsm8k_azerbaijan | 10K–100K | **conflicting** (metadata CC-BY-NC-4.0, text CC BY-SA 4.0) | treat as NC | translation | avoid until clarified |
| LocalDoc/Bilik-Instruct | 1,009,256 | CC-BY-SA-4.0 | SA + made with GPT-5; card says follow OpenAI's policies | model-generated | avoid unless that risk is accepted |
| LocalDoc/alpaca_cleaned_azerbaijani, omar07ibrahim/Alpaca_Stanford_Azerbaijan | 10K–100K / 19,157 | CC-BY-4.0 / not stated | Alpaca came from text-davinci-003 (OpenAI terms) | translated model output | avoid |
| CohereLabs/aya_collection_language_split `north_azerbaijani` | 4.1M | Apache-2.0 | yes | templated + MT, noisy | small filtered sample at most |
| LocalDoc/toxic_dataset_classification_azerbaijani | 10K–100K | CC-BY-4.0 | yes | not checked | input/output filter classifier, not SFT |
| wikimedia/wikipedia 20231101.az | 196,158 articles | CC-BY-SA-3.0 + GFDL | yes (SA) | human | grounding, fact checks |
| HuggingFaceFW/fineweb-2 azj_Latn | 7.3M docs, 11.3 GB | ODC-BY | yes | web crawl | pretraining only (not planned) |
| LocalDoc/LDQuAd_v2, allmalab/DOLLMA, BHOSAI/QA_3sualaz_on_Azerbaijani | various | NC licenses | **no** | | skip |
| tahmaz/azerbaijani_text_math_qa1, jafarisbarov/AzerbaijaniMMLU | 6,513 / small | **not stated** | unknown | templated / unverified | skip |

## Gaps

- **No Azerbaijani child-safety or refusal data exists** in what we found
  (aya_redteaming, PolygloToxicityPrompts, oasst2, Global-MMLU, MGSM, xP3 and
  aya_dataset have no Azerbaijani). Safety data has to be written by us.
- **No graded open answers** anywhere: grade-suggestion data must be
  written with a teacher, or come from SİMART's own grading history with
  consent and anonymisation.
- **Safety classifier option**: `Qwen/Qwen3Guard-Gen` (0.6B / 4B / 8B,
  Apache-2.0) classifies prompts and responses as Safe / Controversial /
  Unsafe in 119 languages and includes categories for PII, self-harm,
  sexual content and jailbreaks. Qwen3's language list includes North
  Azerbaijani; how well the guard model works on Azerbaijani has to be
  measured on our `safety_eval` set before relying on it.
