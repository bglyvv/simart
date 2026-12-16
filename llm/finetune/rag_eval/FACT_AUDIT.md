# Fact audit: RAG_EVAL run (Qwen3-4B, with and without the FULL adapter, with and without facts)

**Date:** 2026-12-15.

**What was judged:**
- all 95 test answers of each of the four variants: `base`, `base_facts`, `tuned` and `tuned_facts`;
- plus 15 tuned answers from the FULL run, already judged in the first audit (`../full/FACT_AUDIT.md`), mixed in for calibration;
- 395 answers in all.

**How:**
- The audit files were made with `fact_audit.py prepare … --calibrate`.
- Six read-only auditing agents did the judging, two per area (exams; family features; accounts, videos, chat and lessons).
- **Blind:** each answer had an opaque key, and the readers saw no system prompt and no facts.
- The results were merged with `fact_audit.py merge`.
- Inputs, briefs, key and outputs are in `audit/`. There is one line per answer in `fact_audit.jsonl`.

**Generation settings:** all four variants used greedy decoding, repetition penalty 1.1 and no_repeat_ngram 24.

**Caveats:**
- These are model judgments, with only 3–8 questions per category.
- Readers differed on one borderline rule: one counted "mostly right but one made-up button" as `invented`, others as `minor`. Because the answers were blind and mixed, this affects all variants alike.

## 1. Headline

| Variant | correct | minor | wrong_core | invented | no_answer | **usable** | language clean/light/bad |
|---|---|---|---|---|---|---|---|
| base | 2 | 3 | 10 | 44 | 36 | **5 (5%)** | 1 / 35 / 59 |
| base_facts | 21 | 30 | 15 | 14 | 15 | **51 (54%)** | 1 / 57 / 37 |
| tuned | 13 | 23 | 19 | 38 | 2 | **36 (38%)** | 54 / 41 / 0 |
| tuned_facts | 45 | 27 | 14 | 7 | 2 | **76 (76%)** | 43 / 51 / 1 |

- **Facts in the prompt doubled the tuned model's usable answers: 38% → 76%.**
  - Invented features fell from 38 to 7.
  - Fully correct answers rose from 13 to 45.
- **tuned vs tuned_facts, per question:**
  - 40 answers became usable;
  - 32 stayed usable;
  - 19 stayed unusable;
  - 4 got worse: exam_results-00030, exam_times-00073, exam_types-00042, leagues_rewards-00043. All four are retrieval misses or the model misreading a distractor section.
- **The base model with facts gets the facts right too (54%)**, but its language is unusable. 37 of its answers are rated bad (Cyrillic, loops), and the automatic checks passed only 34/95. Fine-tuning is still what makes the language work.
- **Language:** tuned_facts reads slightly less cleanly than tuned (43 vs 54 clean). Typical slips are Turkish forms and longer sentences that lean on the English facts. Only one answer is rated bad.
- **Calibration against the first audit:** the same verdict in 11/15 and the same usable/not-usable call in 13/15. The 2 changed calls both moved to `minor`, so this round's readers are slightly more lenient (about 2 in 15).
- **The tuned score matches the first audit:** `tuned` is at 38% here and was 39% in the FULL run's audit.

### By category (usable / questions)

| Category | tuned | tuned_facts | | Category | tuned | tuned_facts |
|---|---|---|---|---|---|---|
| videos_focus | 1/8 | **8/8** | | exam_times | 4/6 | 5/6 |
| parent_dashboard | 0/6 | **6/6** | | exam_results | 5/6 | 5/6 |
| games | 3/7 | **7/7** | | leagues_rewards | 5/6 | 5/6 |
| messages | 1/5 | 4/5 | | classes | 2/4 | 3/4 |
| social | 0/4 | 3/4 | | quiz | 2/4 | 3/4 |
| login_pin | 5/8 | 7/8 | | lessons | 2/4 | 2/4 |
| wallet_vouchers | 0/4 | 2/4 | | exam_types | 1/5 | **2/5** |
| habits_xp | 0/7 | **2/7** | | unknown_feature | 0/4 | **1/4** |
| profile | 2/3 | 3/3 | | exam_panel | 3/4 | 4/4 |

### By audience (usable)

| Audience | tuned | tuned_facts |
|---|---|---|
| child_6_8 | 8/19 | 12/19 |
| child_9_11 | 10/18 | 14/18 |
| child_12_14 | 6/13 | 12/13 |
| parent | 12/45 | **34/45** |

Parents gained the most (27% → 76%): their longer, detailed questions retrieve better and need more facts.

## 2. Why the 23 remaining tuned_facts answers fail

I checked each of the 23 against `retrieval.jsonl` and the retrieved section texts.

| Cause | Count | Questions |
|---|---|---|
| **The right section was not retrieved** | **15** | (listed below) |
| The facts were there, but the model misread them or followed a distractor section | 7 | (listed below) |
| A sheet or exclusion gap | 1 | (listed below) |

**Retrieval misses (15):**
- classes-00037: the effects of leaving a class;
- exam_results-00030: §11 result release;
- exam_types-00057: §8 scoring;
- habits_xp-00012: how a parent creates a habit;
- habits_xp-00092: the XP ledger;
- habits_xp-00106: streak bonus numbers;
- habits_xp-00119: "does NOT do: delete";
- leagues_rewards-00043: "xal" pulled in exam scoring;
- login_pin-00086: switching mode at the family gate;
- social-00067: "lider **lövhəsi**" matched the whiteboard ("lövhə" is mapped to board/whiteboard in the word list);
- unknown_feature-00045: chat "does NOT do";
- unknown_feature-00084: screen-time "does NOT do";
- unknown_feature-00087: chat rule and Sosial;
- wallet_vouchers-00055: a vague donation question that matched games through "vaxt";
- wallet_vouchers-00088: "Using the code at a partner" was not retrieved.

**Model misread or followed a distractor (7):**
- exam_times-00073: lumped "Vaxtı keçənlər" into "Gələcək";
- exam_types-00021: invented a family "Viktorinalar" section;
- habits_xp-00094: took the game-stats section over the habit streak;
- lessons-00000: invented a "Microfon" panel;
- lessons-00035: the exact message and its fix were in the facts;
- messages-00068: told the child to search a classmate, though chat §2 was given;
- quiz-00019: quoted the class-code error from the distractor class card.

**Sheet or exclusion gap (1):**
- exam_types-00042, "what kinds of questions?": the question types are listed only in exam.md §2 "Question data shape", which retrieval excludes as code.

**Related to the "What the app does NOT do" sections:** 4 of the 15 misses (habits_xp-00119 and unknown_feature-00045, -00084, -00087). In each, the answer says "yes" and invents a feature.

**Leaks:**
- **English:** no answer contains English words.
- **Technical words:** one tuned_facts answer says "serverdə saxlanılır" (exam_types-00063). None says "backend", "[MOCK]", "token" or "fakt(lar)" (base_facts has 2).

**"I don't know":**
- **No tuned_facts answer says that the facts don't cover the question.** When retrieval misses, it makes something up, for example "Bəli, … 'Ekran Vaxtı Məhdudiyyəti'" or "XP sabitdir".
- The instruction line is not followed on this point. The tuned model was never trained with facts in the prompt, nor with an "I don't know" answer for uncovered cases.
- "Valideyninə de 😊" is often tacked on as a habit, including after a wrong answer.

**Reference answers:** readers flagged 44 problems in the reviewed references. Examples:
- "family habits can't be deleted" is answered as "no info";
- a donation can make the AZN balance negative;
- quiz reconnect is automatic;
- only open answers are graded by hand.

They are worth fixing in `reviewed.jsonl` before the next training round.

## 3. Recommendation for the next round, ranked by expected gain per effort

1. **Retrieval fixes (small effort, about +5–8 points).** Most remaining errors are retrieval misses.
   - Fix the word list: "lövhə" maps to whiteboard *and* leaderboard; drop "xal → points" or weight it down for non-exam context; add "azal" (decrease), "sil" (delete), "dost" (friend), "uşaq ilə" (with a child) and "limit".
   - Index the "What the app does NOT do" lists so they come up for "is there / can I" questions. For example, add a fourth slot reserved for the best "does NOT do" section when the question asks "varmı / mümkündürmü / bilərəm?".
   - Add the question types (single / multiple / open) to the kept text. Keep exam.md §2.2's plain list and drop its code fields.
   - Measure each change with `retrieve.py recall` (train), and against these 15 named misses.
2. **Per-audience instruction line (tiny effort, small gain, mostly wording).**
   - For children: "valideyninə de"; for parents: «Əlaqə».
   - Add one sentence: "Faktlarda olmayan düymə və ya bölmə adı yazma" ("Don't write button or section names that aren't in the facts").
   - Prompt-only, so it can be tried in the same RAG_EVAL run.
3. **Train with facts in the prompt (medium effort, the biggest likely gain on misreads and on "I don't know").**
   - Next data round: retrieve facts for every reviewed train conversation at build time (same `retrieve.py`), so the model learns to read the block.
   - Add reviewed examples where the facts don't cover the question, with a short "I don't know, ask a parent / «Əlaqə»" answer. These must be drafted by Qwen and human-reviewed like the rest; agents don't write them.
   - This needs no new review of existing answers, only re-rendering prompts and retraining (one FULL run, about 1.5 h).
4. **Fix the reference answers the readers flagged (medium, a person's time).**
   - The 44 `ref_issue` notes, mostly in habits_xp, wallet and exams.
   - Wrong references teach wrong facts, and habits_xp is still the weakest category (2/7).
5. **Qwen3-8B (larger effort, uncertain).**
   - Only after 1–3. The remaining misreads (7) are where a larger model helps.
   - It costs about 2× time on Kaggle, needs a new FULL run, and needs a heavier model to serve later.

Not recommended now: dropping fine-tuning for base+facts. The base model gets facts right but its Azerbaijani is broken (37 bad).
