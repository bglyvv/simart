# Fine-tuning split `app_help_v1`

Made by `python3 -I llm/finetune/prep.py split` (deterministic: same source and seed, same split).
**The test set is never trained on**: `train_job.py` refuses to start if any test id is in its
training data, and `prep.py check` looks for shared ids and near-duplicates.

- Source: `llm/data/drafts/full_v2/reviewed.jsonl`, sha256 `1ec481c2fbc7b7b91ce952d0d38dff20ab4cb26ac1d24906b03335c6dfd3fe46`
- Source review status: approved 236, edited 726, needs_edit 209, rejected 112
- Used: approved + edited only (never needs_edit, rejected, pending, gold.jsonl or example.jsonl)
- Seed `20261215`, test fraction 0.1, at least 3 test records per category, stratified by category and audience
- Train **867**, test **95**; 0 train record(s) dropped as near-duplicates of test records
- System prompts are the canonical ones from `llm/data/system_prompts.json`.

| Category | Train | Test |
|---|---|---|
| classes | 35 | 4 |
| exam_panel | 41 | 4 |
| exam_results | 55 | 6 |
| exam_times | 50 | 6 |
| exam_types | 44 | 5 |
| games | 62 | 7 |
| habits_xp | 63 | 7 |
| leagues_rewards | 52 | 6 |
| lessons | 39 | 4 |
| login_pin | 73 | 8 |
| messages | 46 | 5 |
| parent_dashboard | 50 | 6 |
| profile | 29 | 3 |
| quiz | 41 | 4 |
| social | 37 | 4 |
| unknown_feature | 36 | 4 |
| videos_focus | 76 | 8 |
| wallet_vouchers | 38 | 4 |

| Audience | Train | Test |
|---|---|---|
| child_12_14 | 134 | 13 |
| child_6_8 | 175 | 19 |
| child_9_11 | 153 | 18 |
| parent | 405 | 45 |
