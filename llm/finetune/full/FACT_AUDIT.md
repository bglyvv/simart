# Fact audit: first fine-tune (Qwen3-4B QLoRA, app_help_v1, FULL run)

**Date:** 2026-12-15.

**What was judged:**
- all 95 tuned test answers, plus the base model's answers to 20 of the same questions (one per category, plus 2 more);
- each one against `llm/knowledge/*.md`, the source of truth. The reviewed reference answer was used only as a guide.

**Who judged it:** three read-only auditing agents, one per area (exams; family features; accounts, videos, chat and lessons). I spot-checked four of their key claims against the fact sheets, and all four held.

**Where the details are:** one line per answer in `fact_audit.jsonl`, with the verdict, the exact wrong phrase, the sheet's fact, the language rating, and any error in the reference.

**Caveats:**
- These are model judgments. Per category there are only 3–8 questions, so read the category numbers as signals, not measurements.
- This run used no repetition penalty (the setting came later).

## 1. Headline

| | Tuned (95) | Base (20 sampled) | Tuned on the same 20 |
|---|---|---|---|
| Correct (every fact right) | **20 (21%)** | 1 | 6 |
| Minor error only | 17 (18%) | 0 | 5 |
| Wrong core fact | 28 (29%) | 1 | 5 |
| Invented feature | 26 (27%) | 13 | 4 |
| Doesn't answer | 4 (4%) | 5 | 0 |
| **Usable (correct + minor)** | **37 (39%)** | **1 (5%)** | **11 (55%)** |
| Language clean / light / bad | 34 / 48 / 13 | 0 / 5 / 15 | |

**What fine-tuning fixed:** language, register and length. Base answers are mostly broken Azerbaijani, with Turkish forms, loops and other-script characters. Tuned answers average 31 words, and 82/95 read cleanly or almost cleanly. The bad ones are mostly loops.

**What it didn't fix:** the facts. **61% of tuned answers have a wrong core fact, an invented feature, or no answer.** The automatic checks passed 87/95, so they say almost nothing about correctness.

### By category (tuned; usable = correct + minor)

| Usable | Categories |
|---|---|
| Strong | leagues_rewards 5/6, messages 4/5, quiz 3/4, classes 3/4 |
| Middling | login_pin 4/8, games 3/7, exam_panel 2/4, lessons 2/4, unknown_feature 2/4, exam_times 2/6, exam_results 2/6 |
| Weak | **habits_xp 0/7, wallet_vouchers 0/4, exam_types 0/5**, social 1/4, parent_dashboard 1/6, profile 1/3, videos_focus 2/8 |

### By audience (usable)

| Audience | Usable | Share |
|---|---|---|
| child_6_8 | 9/19 | 47% |
| child_9_11 | 7/18 | 39% |
| child_12_14 | 6/13 | 46% |
| parent | 15/45 | 33% |

Parent questions are longer and more detailed, and they invent more.

## 2. Recurring wrong facts (targets for the next data round)

1. **Invented screens and buttons (about 15 answers)**, the largest group:
   - a separate leaderboard page; it is really "🏆 TOP 10 Lider Lövhəsi" on Sosial, parent mode only;
   - a notes page or "Yeni Qeyd" button; notes are typed under the player, saved with "Yadda Saxla", and can't be edited;
   - "Davam et ▶" for upcoming exams and the focus lock;
   - "Paylaşım Təsdiqləri", "Dərhal Başla";
   - extra cards on the parent dashboard;
   - a partner "Təsdiq et" card;
   - "Bitmə vaxtı".
2. **Wrong place for a screen (about 8):**
   - "Ailə paneli" instead of «Tənzimləmələr»;
   - classes are under «Tənzimləmələr» → "Siniflər və imtahanlar";
   - grading is "Qiymətləndirmə", not under Vərdişlər;
   - teacher exams are in `/imtahanlar`, admin exams in the İmtahan paneli.
3. **Exam results (3, and one reference teaches it).** "Only after the teacher releases them" is wrong: showing the result right after hand-in is on by default.
4. **Habits and XP rules (5):**
   - the weekly streak counts days with *any* habit, not the same task;
   - no multipliers: +1 XP per day, capped at +5;
   - tapping the row again undoes it and removes its XP;
   - XP is spent on rewards and donations.
5. **Who does what with PINs and profiles (5):**
   - the child *can* request a name change;
   - no current PIN is needed;
   - parent mode exists;
   - approvals are in «Tənzimləmələr».
6. **The focus lock (3).** It starts after every 2nd finished video in a day, not when a video starts. The button is "Animasiyaya Qayıt".
7. **Quiz and exam mixed up (2):** quiz points are 500–1000 by speed, and the exam countdown is not the quiz's.
8. **Single cases:**
   - league tiers: the real ones are Bürünc 1,000 / Gümüş 2,000 / Qızıl 4,000 / Almaz 8,000; the answer invented "TSL/XSL/ML";
   - the QR holds only the code, and the partner scans it;
   - the "3rd exit hands the exam in" rule;
   - an invented weekly screen-time limit (unknown_feature).

## 3. Did the training data teach the errors?

10 of the 95 test references (about 11%) contain a wrong fact. Most are small: a button's position or a label. Two are real lessons in error:
- **exam_results-00030:** "results only after release". The model repeats this error in 3 answers.
- **wallet_vouchers-00062:** "a negative balance is not expected". In fact donations don't check the AZN balance, so it can go negative.

If train has a similar rate, about 90 of the 867 training conversations carry a wrong fact. Most of the model's errors don't come from the references, though: they are invented. A 4B model trained on 867 short conversations learns the style but can't reliably memorise about 240 KB of fact sheets.

## 4. Training numbers

- Validation loss: 1.03 → 0.845 → 0.829 per epoch, with the best at epoch 3. Train loss fell to about 0.5.
- The validation curve has nearly flattened: epoch 3 gained 0.016. More epochs would mostly widen the train/validation gap, and loss doesn't measure facts anyway.
- Run time:
  - training: 77 min;
  - answers: 16 min (base) and 14 min (tuned).

## 5. Recommendation, ranked by expected gain per effort

1. **Fact-sheet retrieval in the prompt (RAG). Do this first.** Most errors are invented or misplaced facts, which is exactly what putting the right fact-sheet sections in front of the model fixes. It needs **no new human-written text**:
   - every reviewed record already lists the fact sections it was drafted from (`facts`);
   - training: add those sections (plus one or two unrelated ones as distractors) to the system prompt;
   - answering: retrieve sections with a simple keyword search (BM25) over the `## / ###` sections.

   Cheap first signal, before retraining: one Kaggle eval run of base + retrieval and tuned + retrieval on the same 95 questions, then audit the facts again. If that helps, retrain with retrieval in the prompts. Costs: Mac-side code, about 1 Kaggle hour per run, and reviewer time is unaffected. **Open question for the user:** this puts the fact sheets on the answering path, so they must be kept up to date with the app.
2. **Repetition penalty 1.1 and `no_repeat_ngram_size` 24.** Already in the code for the next run. Expected to fix most of the 13 "bad language" answers, which are loops. Free.
3. **Fix the training references' wrong facts with a targeted check.** Add rules to `validate_data.py`'s fact checks for the recurring claims in §2, e.g. "nəticə yalnız elan…", "Ailə paneli" as a settings place, "eyni tapşırıq" for the weekly streak. Use them to flag the 962 records, and send only the flagged rows to the reviewer. Moderate reviewer time; removes errors the model is being taught.
4. **The 209 `needs_full_text` rows.** This is +22% data, mostly in categories that are already short. Worth doing, but on its own it adds coverage rather than correct facts. It does more good after (1).
5. **Top up the weak categories** (habits_xp, wallet_vouchers, exam_types, parent_dashboard, social). This needs new drafts and review: the highest cost. Decide after (1), since retrieval may fix them without more data.
6. **Qwen3-8B.** About 2× the time. More capacity helps with memorising and with reading retrieved context. Try one run once (1) is in place, not before.
7. **More epochs or a lower learning rate.** Low priority: validation loss has flattened, and loss doesn't track facts.

**What I'd do first:** (1) with (2) in the same run. Measure it by auditing the 95 answers again, against today's baseline of 39% usable and 61% wrong, invented or no answer.
