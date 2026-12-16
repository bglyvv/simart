# Fact audit: facts_run3 (Qwen3-4B, facts in the prompt, app_help_v4, 2 epochs)

## The run

- **Model:** Qwen3-4B QLoRA, split `app_help_v4` (v3 plus the reviewed gaps2 records).
- **Data:** 1,187 train examples from 1,007 records, 59 validation examples, 118 test questions.
- **Training:** 2 epochs, 15,211 s. The best checkpoint was kept: step 150, end of epoch 2.
- **Validation loss:** 0.843 at step 75, then 0.797 at step 150.
- **Not comparable with facts_run2's 0.714:** the validation set changed. v4 added the gaps2 records and the split was rebuilt with the new lookup, so the sets are 59 vs 64 examples with different contents.
- **Automatic checks:** 115/118 pass for both tuned and tuned_facts.
- **No base answers:** FACTS_BASE was False, so there are no `base_facts` answers.

## How the audit was done

- **Command:**
  ```
  fact_audit.py prepare facts_run3/run/eval.jsonl --out facts_run3/audit --models tuned,tuned_facts \
    --calibrate facts_run2_merged/eval.jsonl --calib-from facts_run2_merged/fact_audit.jsonl --calib-n 15
  ```
- **Readers:** four blind auditing agents, one per area, gave 251 verdicts (236 for this run plus 15 calibration answers):
  - A: exams, quiz and classes;
  - B: family features;
  - C: accounts, videos, chat and lessons;
  - D: gaps and gaps2. These notes start `says_no=…; route=…;`.

  They judged against `llm/knowledge/*.md` and never saw which variant wrote an answer.
- **Usable** = `correct` + `minor`.
- **Calibration:** 15 run2 answers were judged again. Same verdict 12/15, same usable-or-not call 13/15. That matches the readers in the last audit (11/15).
- **Files:** `audit/` (inputs, briefs, outputs, key) and `fact_audit.jsonl`.

## Verdicts (118 test questions)

| variant | correct | minor | wrong_core | invented | no_answer | usable |
|---|---|---|---|---|---|---|
| tuned (no facts) | 9 | 9 | 25 | 62 | 13 | 18 (15%) |
| **tuned_facts** | 58 | 35 | 15 | 7 | 3 | **93 (79%)** |

**By audience** (tuned_facts): parent 47/59, child 6-8 15/22, child 9-11 19/21, child 12-14 12/16.

## Compared with facts_run2_merged

The 109 v3 test questions are in both runs, with the same ids and the same question text. The 9 gaps2 items are new.

| tuned_facts, 109 shared questions | run2 | run3 |
|---|---|---|
| usable | 86 (79%) | 87 (80%) |
| correct / minor | 55 / 31 | 56 / 31 |
| wrong_core | 9 | 15 |
| invented | 12 | 5 |
| no_answer | 2 | 2 |

Across all 118 questions, run3 has 15 wrong_core, 7 invented and 3 no_answer; all 15 wrong_core are on shared questions.

- **Overall:** run2 had 86/109 (79%), run3 has 93/118 (79%).
- **13 answers became usable**, among them the 6 lookup misses fixed last round: exam_panel-00069, exam_times-00064, gaps_not_do-00075, parent_dashboard-00015 / -00073, gaps_unknown-00023.
- **12 answers became unusable.** Several say "no" to something the app does:
  - unknown_feature-00061 says there is no group play (the live quiz is one);
  - unknown_feature-00087 says children can't exchange views (Sosial comments and class groups allow it);
  - classes-00037 says chats are deleted.
  - The others are single wrong details: social-00073 gets the handle warning backwards; habits_xp-00092 says XP doesn't drop on a redeem; wallet_vouchers-00055 invents an amount picker.
- **tuned (no facts) got worse:** 24 to 15 usable on the shared questions. That variant isn't the one to serve.

### Gaps and gaps2 (tuned_facts)

| | run2 | run3 |
|---|---|---|
| gaps (14 shared) usable | 7/14 | **11/14** (8 correct, 1 invented) |
| gaps2 (9, new) usable | – | 6/9 |
| parents sent to «Əlaqə» (gaps) | 1/8 | 4/8 |
| parents sent to «Əlaqə» (gaps + gaps2) | – | 6/14 |
| children sent to a parent (gaps + gaps2) | 4/6 | 7/9 |

The "no, then route" behaviour is clearly better. Still, 8 of 14 parent answers to these questions end without a route.

## Over-refusal

The gaps2 review made 47 of 85 training answers one of two fixed sentences: «Bu barədə dəqiq məlumatım yoxdur» and «Bu barədə əmin deyiləm». The check is whether the model now says this to questions the facts answer.

- **tuned_facts: 7 "don't know" answers (run2: 1).** All 7 are gaps or gaps2 questions, and none is in a normal app-help category. 2 use one of the two fixed sentences word for word.
- **Only 1 of the 7 was judged `no_answer`: gaps2_unknown-00009,** a question about how long a live lesson lasts.
  - lesson.md §6 does answer it: no set length, the teacher ends the lesson.
  - The retrieved sections didn't include that part, so the model had no fact to use. That makes it a retrieval miss, not over-refusal.
  - The reviewed reference also says "don't know".
- **The other 6 are honest "don't know" answers** to questions the sheets really don't answer: devices, price, partner opening hours, release dates, next teacher.
- **No answer said "don't know" when the retrieved facts held the answer.**
- **The other two tuned_facts `no_answer` cases are vague, not refusals:**
  - exam_types-00042 names no question type;
  - lessons-00000 only says "ask a parent" when the sheets list checks to try.

  run2 also had 2 `no_answer` cases.
- **Without facts, "don't know" also grew a little:** tuned has 7 such answers (run2: 4). 3 of them were judged `no_answer`: habits_xp-00094, social-00067, gaps_not_do-00079.
- **A different kind of over-caution:** 2 to 3 answers in normal categories now deny a feature that exists (unknown_feature-00061 and -00087, classes-00037). Run2 got all three right. It fits a model trained on more "no" answers. It's worth watching, but it is small.

## The 3 failing automatic checks (tuned_facts)

- **exam_panel-00069:** too few Azerbaijani letters. Judged `minor`: it says a parent's PIN where it should be the child's own.
- **gaps2_unknown-00044:** a repetition loop. The model listed made-up countries ("ABŞ, Kanada, İspaniya…") until the 400-token limit. Judged `invented`.
- **messages-00026:** calls a child «basın» (the formal "siz" form). Judged `minor`: it also skips «Yeni söhbət».

tuned's 3 failures: games-00090 (letters), habits_xp-00106 and social-00073 ("siz" to a child).

## Recommendation

Serve the run3 adapter with retrieval, not run2's.

- On the shared questions it is level with run2 on facts: 87 vs 86 usable, with fewer invented answers but more wrong_core.
- It is clearly better on questions the app can't answer: gaps 11/14 vs 7/14, and parents routed to «Əlaqə» 4/8 vs 1/8.
- It handles the new gaps2 questions at 6/9.
- It doesn't over-refuse.

Before it goes in front of families:

1. **Stop loops at serving time.** The country-list answer shows that a looping answer has to be cut and replaced, for example by checking for repetition and falling back to the plain "don't know, ask «Əlaqə»" text.
2. **Watch the denial of existing features** (group play, sharing views) in the next audit.
3. **Fix the lesson-length lookup.** That question should retrieve lesson.md §6.
4. **Fix the reference answers** listed in `ref_issue`. Two of them say "don't know" or name screens that don't exist (see `audit/out_*.jsonl`).

About 1 answer in 5 is still not usable. This adapter is better than run2's, but it is not yet safe to run without a human checking answers.
