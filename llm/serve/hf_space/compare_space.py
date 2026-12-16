#!/usr/bin/env python3
"""Answers ~20 app_help_v4 test questions through the live ZeroGPU Space and compares them with facts_run3's
audited answers (stdlib only; run on the Mac after the Space is up).

  export PATH=/opt/homebrew/bin:$PATH
  python3 -I llm/serve/hf_space/compare_space.py --space bglyv/simart-tester            # 20 questions
  python3 -I llm/serve/hf_space/compare_space.py --space bglyv/simart-tester --n 5      # a quick look

It asks for the Space's ADMIN_CODE (hidden input; or set SIMART_ADMIN_CODE). The Hugging Face token from
`hf auth login` (~/.cache/huggingface/token, or HF_TOKEN) is sent the way gradio_client sends it
(x-hf-authorization), so the GPU time is charged to that account's PRO quota rather than the anonymous
2 minutes. Neither the code nor the token is printed or written anywhere.

Each question goes through the Space's own path (retrieval, prompt, model, guard) via its hidden "compare"
endpoint, which stores nothing. The questions are the same fixed spread as hf_convert.ipynb
(items[::len // N][:N]). Reported per answer and in total:
  - same_as_run3: identical text to the audited facts_run3 answer (the audit ran 4-bit nf4 in batches on a
    T4, so a few differences are expected even with MODEL_PRECISION=nf4; more with bf16);
  - the automatic checks (simart_ft.evalcheck.check_answer) for the Space answer and for the run3 answer;
  - guard firings, finish reasons, prompt/answer tokens, seconds and tokens per second.
Output: llm/serve/hf_space/_compare/compare.jsonl and summary.json (git-ignored). At most 40 questions.
API calls cost GPU quota only (no money unless the PRO quota is used up and credits exist).
"""
import argparse
import getpass
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
LLM = HERE.parent.parent
sys.path.insert(0, str(HERE.parent / "shared"))

import serve_core  # noqa: E402
from simart_ft import evalcheck, retrieve  # noqa: E402
from simart_ft.chat import eval_items  # noqa: E402
from simart_ft.split import read_jsonl  # noqa: E402

TEST = LLM / "data" / "splits" / serve_core.FACTS_SPLIT / "test.jsonl"
RUN3 = LLM / "finetune" / "facts_run3" / "run" / "answers.jsonl"
MAX_N = 40


def space_url(space):
    if space.startswith("http"):
        return space.rstrip("/")
    owner, name = space.split("/")
    return f"https://{owner}-{name}.hf.space".lower().replace("_", "-")


def hf_token():
    tok = os.environ.get("HF_TOKEN")
    if tok:
        return tok.strip()
    home = pathlib.Path(os.environ.get("HF_HOME", pathlib.Path.home() / ".cache" / "huggingface"))
    p = home / "token"
    return p.read_text().strip() if p.exists() else None


def pick_items(n):
    items = sorted(eval_items(read_jsonl(TEST)), key=lambda x: x["id"])
    return items[::max(1, len(items) // n)][:n]


def call(url, token, admin_code, payload, opener=urllib.request.urlopen, timeout=300):
    """One call to the Space's compare endpoint through Gradio's REST API -> dict."""
    headers = {"Content-Type": "application/json"}
    if token:
        headers["x-hf-authorization"] = f"Bearer {token}"
    body = json.dumps({"data": [admin_code, json.dumps(payload, ensure_ascii=False)]}).encode()
    req = urllib.request.Request(f"{url}/gradio_api/call/compare", data=body, headers=headers, method="POST")
    with opener(req, timeout=60) as r:
        event_id = json.loads(r.read().decode())["event_id"]
    req = urllib.request.Request(f"{url}/gradio_api/call/compare/{event_id}", headers=headers)
    event = None
    with opener(req, timeout=timeout) as r:
        for raw in r:
            line = raw.decode("utf-8").rstrip("\n")
            if line.startswith("event:"):
                event = line.split(":", 1)[1].strip()
            elif line.startswith("data:") and event in ("complete", "error"):
                data = line.split(":", 1)[1].strip()
                if event == "error":
                    return {"error": "space_error", "detail": data[:300]}
                return json.loads(json.loads(data)[0])
    return {"error": "no_result"}


def compare(url, token, admin_code, n, out_dir, opener=urllib.request.urlopen, log=print):
    n = min(int(n), MAX_N)
    items = pick_items(n)
    run3 = {r["id"]: r for r in read_jsonl(RUN3) if r["model"] == "tuned_facts"}
    index = retrieve.Index()
    out_dir = pathlib.Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    for k, it in enumerate(items):
        ctx = it["context"]
        payload = {"audience": it["audience"], "question": ctx[-1]["content"], "history": ctx[1:-1]}
        _, msgs = serve_core.build_messages(index, it["audience"], ctx[-1]["content"], ctx[1:-1])
        t = time.time()
        res = call(url, token, admin_code, payload, opener=opener)
        wall = time.time() - t
        if "error" in res:
            log(f"{k + 1}/{len(items)} {it['id']}: {res['error']} {res.get('detail', '')}")
            rows.append({"id": it["id"], "error": res["error"]})
            if res["error"] in ("bad_code", "gpu_quota"):
                break
            continue
        r3 = run3.get(it["id"], {})
        errs, _ = evalcheck.check_answer(it, res["answer"], msgs[0]["content"], res["finish_reason"])
        errs3, _ = evalcheck.check_answer(it, r3.get("text", ""), msgs[0]["content"], r3.get("finish_reason"))
        tps = (res["answer_tokens"] / res["seconds"]) if res.get("seconds") else None
        row = {"id": it["id"], "audience": it["audience"], "adapter": res["adapter"],
               "same_as_run3": res["answer"] == r3.get("text"), "checks_ok": not errs, "errors": errs,
               "run3_checks_ok": not errs3, "guard": res["guard"], "finish_reason": res["finish_reason"],
               "prompt_tokens": res.get("prompt_tokens"), "answer_tokens": res.get("answer_tokens"),
               "gpu_seconds": res["seconds"], "tokens_per_s": round(tps, 1) if tps else None,
               "wall_seconds": round(wall, 1), "answer": res["answer"], "run3_answer": r3.get("text")}
        rows.append(row)
        log(f"{k + 1}/{len(items)} {it['id']}: {'same' if row['same_as_run3'] else 'differs'}, "
            f"checks {'ok' if not errs else errs[0][:50]}, {row['gpu_seconds']} s on the GPU, "
            f"{row['wall_seconds']} s wall")
    with open(out_dir / "compare.jsonl", "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    ok = [r for r in rows if "error" not in r]

    def mean(key):
        v = [r[key] for r in ok if r.get(key) is not None]
        return round(sum(v) / len(v), 1) if v else None
    summary = {"space": url, "asked": len(items), "answered": len(ok), "errors": len(rows) - len(ok),
               "adapter": ok[0]["adapter"] if ok else None,
               "same_as_run3": sum(r["same_as_run3"] for r in ok),
               "checks_ok": sum(r["checks_ok"] for r in ok), "run3_checks_ok": sum(r["run3_checks_ok"] for r in ok),
               "guard_fired": sum(bool(r["guard"]) for r in ok),
               "gpu_seconds_mean": mean("gpu_seconds"), "gpu_seconds_max": max((r["gpu_seconds"] for r in ok), default=None),
               "wall_seconds_mean": mean("wall_seconds"), "tokens_per_s_mean": mean("tokens_per_s"),
               "answer_tokens_mean": mean("answer_tokens"), "prompt_tokens_mean": mean("prompt_tokens")}
    (out_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    log(json.dumps(summary, ensure_ascii=False, indent=1))
    return summary, rows


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--space", required=True, help="owner/name, e.g. bglyv/simart-tester, or the full URL")
    ap.add_argument("--n", type=int, default=20)
    ap.add_argument("--out", default=str(HERE / "_compare"))
    a = ap.parse_args(argv)
    code = os.environ.get("SIMART_ADMIN_CODE") or getpass.getpass("ADMIN_CODE of the Space (not shown): ")
    token = hf_token()
    if not token:
        print("no Hugging Face token found (hf auth login): the anonymous 2-minute quota will be used")
    try:
        compare(space_url(a.space), token, code, a.n, a.out)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"the Space answered HTTP {e.code}: is it running, and is the Space name right?")


if __name__ == "__main__":
    main()
