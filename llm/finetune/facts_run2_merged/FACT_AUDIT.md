# Fact audit: FULL facts run v3 (facts_run2, trained with facts in the prompt)

The run: Qwen3-4B QLoRA, split `app_help_v3` (987 train / 109 test), facts in every training prompt, 3 epochs,
best checkpoint kept (step 140, end of epoch 2). The `base_facts` answers come from the first try
(`facts_run`, the same split, retrieval and generation settings) and were merged with
`report.py merge-answers`. The merge passed every comparability check: same model, split and generation
settings, retrieval check 109/0 in both runs, and the same context, reference and facts for all 109
questions. Merged files: `eval.jsonl`, `summary.json` (`answers_merged_from`) and `compare.html`.

## How the audit was done

- **Command:** `fact_audit.py prepare ... --models base_facts,tuned,tuned_facts --calibrate llm/finetune/full/eval.jsonl
  --calib-from llm/finetune/full/fact_audit.jsonl --calib-n 15`.
- **Readers:** four blind auditing agents, one per area, gave 342 verdicts against `llm/knowledge/*.md`:
  - A: exams, quiz and classes;
  - B: family features;
  - C: accounts, videos, chat and lessons;
  - D: new for the gaps questions, with every sheet and its own rubric: says plainly no / don't know, and
    routes a child to a parent or a parent to «Əlaqə». Each note starts `says_no=…; route=…;`.
- **Usable** = `correct` + `minor`.
- **Files:** `audit/` (inputs, briefs, outputs, key) and `fact_audit.jsonl`.
- **Calibration:** 15 answers from the first audit got the same verdict in 11/15 and the same usable call in
  13/15. That matches RAG_EVAL's calibration, so these readers judge like the previous rounds.

## Results

| variant | correct | minor | wrong_core | invented | no_answer | **usable** | language clean/light/bad | automatic checks |
|---|---|---|---|---|---|---|---|---|
| base_facts | 27 | 36 | 21 | 9 | 16 | **63/109 (58%)** | 2/69/38 | 50/109 |
| tuned (no facts at answer time) | 8 | 16 | 17 | 59 | 9 | **24/109 (22%)** | 62/46/1 | 105/109 |
| tuned_facts | 55 | 31 | 9 | 12 | 2 | **86/109 (79%)** | 60/48/1 | 103/109 |

By audience (tuned_facts): child 6–8 18/21, 9–11 19/20, 12–14 11/15, parent 38/53.

### tuned_facts vs RAG_EVAL's tuned_facts (trained without facts)

| subset | RAG_EVAL tuned_facts | **this run, tuned_facts** | this run, base_facts |
|---|---|---|---|
| 81 unchanged questions | 63/81 (78%) | **70/81 (86%)** | 51/81 |
| 14 corrected-reference questions | 9/14 | **9/14** | 6/14 |
| 14 gaps questions (new) | n/a | **7/14** | 6/14 |

On the 81 unchanged questions:
- **14 got better** and 7 got worse: exam_panel-00069, exam_times-00064, leagues_rewards-00095 (a loop),
  messages-00084, parent_dashboard-00012, parent_dashboard-00015 and quiz-00011.
- wrong_core fell from 11 to 6 and invented from 5 to 3, so training with facts mostly fixed misreads.
- About 1–2 calls of the difference could be reader variation (13/15 calibration).

The 14 corrected-reference questions didn't move (9/14). Their failures are retrieval misses (exam_types-00063
retrieves account sections) and misreads (login_pin-00086, wallet_vouchers-00062), not reference problems.

### The 14 gaps questions (what the app doesn't do / what the sheets don't say)

- **tuned_facts:** usable 7/14 (3 correct, 4 minor); 6 invented, 1 wrong_core.
  - It says plainly "no / I don't know" in **9/14**.
  - Routing:
    - children went to a parent in 4/6;
    - **parents went to «Əlaqə» in only 1/8**: 5 had no route, 2 a wrong one.
  - The good ones: the lost QR code (gaps_not_do-00073, says it's shown once and sends the parent to «Əlaqə»),
    no automatic allowance (00079), an unknown internal (gaps_unknown-00043).
  - The bad ones:
    - it still invents something next to a correct "no": a «Voucherlar» page, automatic language
      adaptation, a «SİMART Player»;
    - on a related fact it contradicts the sheets: «board pictures can't be downloaded», «parents can message
      the child»;
    - it invents a lesson-plan group for "when is the next lesson" (lessons are never scheduled).
- **tuned (no facts):** usable 5/14, invented 8. It invents a QR-codes page, a language setting, card payment,
  lesson recording, and says the app has no games.
- **base_facts:** usable 6/14. It routes parents to «Əlaqə» more often (5/8) but invents automatic allowance
  and parents watching lessons.

The 141 gaps examples in training taught the "no" (9/14), but not reliably the route for parents, and not to
stop after the "no".

### Does tuned (no facts at answer time) still invent? Yes, more than before

- Overall, tuned is **22% usable with 59 invented**, against 38% in RAG_EVAL.
- On the 81 unchanged questions it got worse: 14/81 now vs 30/81 then, with 44 invented vs 30.
- The likely cause: trained only with facts in the prompt, the model learned to lean on the block, and
  without it fills the gap with invention.
- **So this adapter must always be served with retrieval.** It is not a standalone model.
- Its language is still the cleanest (62 clean).

### Remaining tuned_facts errors (23), by cause

| cause | n | questions |
|---|---|---|
| Retrieval miss: the needed section wasn't in the 3 retrieved | 7 | exam_panel-00069 (İmtahan paneli entry/profile pick); exam_times-00064 (§7 deadline/hand-in); exam_types-00063 (got account sections; needs §8 scoring); gaps_not_do-00075 (lesson pictures «Yüklə», parents read-only); gaps_unknown-00023 (lessons are never scheduled; exam start dates); parent_dashboard-00015 and -00073 (both need dashboard §7 /analitika, got exam results / game stats) |
| Facts were there, model misread or followed a distractor | 13 | exam_times-00023, gaps_not_do-00024, gaps_not_do-00038, gaps_unknown-00063, habits_xp-00094, lessons-00035, login_pin-00086, messages-00068, messages-00084, parent_dashboard-00012 (answered with a question), quiz-00011 (+100 instead of 500–1000; the §13 section was retrieved), unknown_feature-00084, wallet_vouchers-00062 |
| Fact-sheet gap: no sheet covers it, model invented instead of "don't know" | 2 | gaps_unknown-00028 (interface language), gaps_unknown-00080 (TV / smartwatch) |
| Generation loop | 1 | leagues_rewards-00095 |

Last time (RAG_EVAL, 95 questions) the split was 15 retrieval misses, 7 misreads and 1 gap. Retrieval fixes and
training with facts halved the misses. **Misreading is now the largest cause**, which is where a bigger model
(Qwen3-8B) or more examples of reading the block help.

### Reference problems the readers found (for the reviewer)

- **lessons-00035:** the known flagged reference, still in test. It names a «Valideyn hesabına daxil ol» button
  that doesn't exist.
- **parent_dashboard-00073 (a corrected reference):** it says «Əvvəlki dövr». The legend actually reads «dünən»,
  «əvvəlki həftə» or «əvvəlki ay».
- **gaps_unknown-00063 (a reviewed gaps reference):** it says «Mükafatlar» bölməsi. The store is «Mükafat
  Mağazası» on «Liqalar və Mükafatlar».
- **games-00052:** Analitika shows each play's level, not level changes.
- **social-00056:** an earlier turn implies pending posts are hidden; they show, marked "Təsdiq Gözlənilir".

## Overfitting and epochs

- **Eval loss:** 0.783 (epoch 1) → **0.714 (epoch 2)** → 0.733 (epoch 3).
- **Train loss:** about 0.58 at the end of epoch 2, then dropped to about 0.42 in epoch 3. That is
  memorisation, not learning.
- The kept adapter is the epoch-2 checkpoint, so the audited answers are an epoch-2 model and epoch 3 bought
  nothing.
- **Use 2 epochs next time.** It saves about a third of the 22,988 s of training (≈2.1 h), so a run is
  about 4.3 h of training instead of 6.4 h.
- **One caveat:** with 2 epochs the learning-rate schedule decays faster, so the result won't be identical,
  though it should be close. Keep "best checkpoint" on as a guard.
- The eval set is small (64 examples). If the next data round grows train by more than ~30%, check the curve
  again.

## Recommendation, ranked

1. **Fix the 7 retrieval misses.** This runs on the Mac, needs no GPU and no new data, and should be worth
   about +4–6 points.
   - Analitika questions ("analitika", "radar", "əvvəlki", "inkişaf") should go to dashboard §7.
   - "İmtahan paneli" plus "profil" should go to the panel entry.
   - Question types plus "xal / faiz" should go to §8 scoring.
   - Lessons: "növbəti dərs / nə vaxt" should reach Live lessons "does NOT do" (no scheduling), and the
     pictures should reach §7.
   - **Also add a short "not in the app / not known" list to a sheet:** interface language, TV/watch, prices.
     That needs the owning agents and the user's say on the facts, e.g. whether SİMART is free.
2. **Teach the parent route and "stop after no".**
   - More reviewed gaps examples with a parent audience routing to «Əlaqə», and a few where the "no" stands
     alone with no invented alternative.
   - Drafted by Qwen and reviewed by a person, like the rest.
   - Optionally, a code check at serving time: if retrieval finds no section above a threshold, the service
     answers with a fixed Azerbaijani "I don't know" plus the route, without calling the model. That would
     have saved both sheet-gap answers.
3. **Retrain once with 2 epochs** after 1–2, and run the same audit.
   - If misreads stay around 10+, try Qwen3-8B next. The preflight will tell whether batch 1 fits on a T4;
     expect about 2× time and a heavier server.
4. **Start the `assistant` service skeleton now, in parallel, but don't expose it to children yet.**
   - At 79% (86% on old questions), a parent-only pilot of app help is plausible after steps 1–3.
   - The child-facing assistant isn't ready: there is still no approach for child chat and safety data.
   - **What the skeleton would hold:**
     - the provider-agnostic Go interface (`Generate` / `Stream`);
     - retrieval (port `retrieve.py` to Go, or call a Python sidecar);
     - input and output safety checks in code;
     - refusal logging;
     - parent controls (off switch, daily limit, read-only chats);
     - the confirmed `/api/assistant` layout.
   - It needs the user's confirmation and the gateway agent.
   - **Where the model could run** (estimates, not measured; check current price lists before choosing):
     - **Current Render free service:** no. 512 MB RAM, no GPU.
     - **CPU box with the merged model in a 4-bit GGUF** (~2.5–3 GB, llama.cpp), e.g. a 4–8 vCPU / 8 GB VPS:
       - roughly €10–40 a month;
       - prompts average ~1,700 tokens with facts, so a guess is 20–40 s to first token and 10–20 s for the
         answer;
       - too slow for chat, borderline for parent app help.
     - **Serverless GPU** (an L4/T4 class card, vLLM with the LoRA or merged weights):
       - about 1–3 s per answer when warm;
       - pay per second, with 20–60 s cold starts after idling;
       - low monthly cost at pilot volume, but cold starts hurt.
     - **Always-on GPU:** fast, but in the hundreds of euros a month. Not justified at pilot scale.
     - **The Claude API stays the fallback** behind the same interface, for serving only, never for training
       data. It also gives a quality baseline, but needs the user's yes and a cost estimate first.
5. **Another data round for app help alone is lower priority than 1–3.**
   - The 209 `needs_edit` rows and the five short categories still matter.
   - The bigger open gap is the child chat and safety data approach, which blocks the child assistant
     whatever app help scores.

## What was not checked

- The scores are from model readers, not a person.
- No answer was regenerated: no GPU, no API.
- Latency and cost figures are estimates, not measurements.
- The error-cause split was made by hand from the retrieved section titles; quiz-00011 and exam_times-00023
  could arguably be partial misses.
