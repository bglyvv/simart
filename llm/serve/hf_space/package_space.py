#!/usr/bin/env python3
"""Writes the Hugging Face Space's files, and the Kaggle bundle for hf_convert.ipynb (stdlib only).

  python3 -I llm/serve/hf_space/package_space.py                 # ZeroGPU Space -> llm/serve/hf_space/_build/space/
  python3 -I llm/serve/hf_space/package_space.py --target cpu    # CPU option    -> llm/serve/hf_space/_build/space_cpu/
  python3 -I llm/serve/hf_space/package_space.py --target cpu --kaggle-bundle
                                       # also llm/generation/dist/simart-hfconvert-bundle.zip (CPU option only)

No model weights are ever packaged: the ZeroGPU Space downloads the adapter from the private model repo at start.

Only the files in SPACE_FILES (plus the fact sheets) are copied, at their repo paths, so the shared code
imports the same way as in the repo. Before anything is written, the retrieval is checked against the
adapter's split (serve_core.build_knowledge: it refuses if retrieve.py or the sheets changed since
app_help_v4). Every output file is then checked: no archives, model weights, .env files, tokens or files over
2 MB. The fact sheets are the bundle copies (staff-only, internal and sample-answer sections removed).

The Kaggle bundle adds what the notebook's comparison needs: app_help_v4's test.jsonl and split.json, and
facts_run3's test answers (answers.jsonl).
"""
import argparse
import pathlib
import re
import shutil
import sys
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
LLM = HERE.parent.parent
REPO = LLM.parent
sys.path.insert(0, str(HERE.parent / "shared"))

import serve_core  # noqa: E402

COMMON_FILES = [
    "llm/serve/shared/serve_core.py",
    "llm/serve/shared/page.html",
    "llm/serve/hf_space/hf_feedback.py",
    "llm/finetune/simart_ft/__init__.py",
    "llm/finetune/simart_ft/chat.py",
    "llm/finetune/simart_ft/evalcheck.py",
    "llm/finetune/simart_ft/fake.py",
    "llm/finetune/simart_ft/retrieve.py",
    "llm/finetune/simart_ft/split.py",
    "llm/scripts/validate_data.py",
    "llm/data/system_prompts.json",
]
TARGETS = {
    # the default: Gradio SDK on ZeroGPU, transformers + peft with the adapter downloaded at start (no weights here)
    "zerogpu": {"files": ["llm/serve/shared/hf_backend.py", "llm/serve/hf_space/zerogpu_app.py"],
                "templates_dir": "space_files_zerogpu", "templates": ["README.md", "requirements.txt"],
                "out": "space"},
    # kept as an option: Docker SDK on CPU, a GGUF from hf_convert.ipynb through llama.cpp
    "cpu": {"files": ["llm/serve/shared/hf_decoding.py", "llm/serve/shared/llama_backend.py",
                      "llm/serve/hf_space/space_app.py"],
            "templates_dir": "space_files_cpu", "templates": ["Dockerfile", "requirements.txt", "README.md",
                                                               ".dockerignore"],
            "out": "space_cpu"},
}
SPACE_FILES = COMMON_FILES + TARGETS["cpu"]["files"]     # the CPU Space / Kaggle bundle (hf_convert.ipynb)
TEMPLATES = TARGETS["cpu"]["templates"]
KAGGLE_EXTRA = [
    "llm/data/splits/app_help_v4/test.jsonl",
    "llm/data/splits/app_help_v4/split.json",
    "llm/finetune/facts_run3/run/answers.jsonl",
    "llm/finetune/simart_ft/facts_split.py",
]
MARKER = ".simart-space-build"
BANNED_NAME = re.compile(r"\.(zip|gguf|safetensors|bin|pt|pth|ckpt|xlsx)$|(^|/)\.env|secret|token", re.I)
TOKEN_RE = re.compile(r"\bhf_[A-Za-z0-9]{30,}\b|sk-ant-[A-Za-z0-9-]{20,}")
MAX_BYTES = 2 * 1024 * 1024


def space_files(target):
    return COMMON_FILES + TARGETS[target]["files"]


def write_tree(out, extra=(), target="cpu"):
    """-> list of written paths (relative). Refuses to clean a folder it didn't make."""
    out = pathlib.Path(out)
    if out.exists():
        if any(out.iterdir()) and not (out / MARKER).exists():
            raise SystemExit(f"{out} is not empty and wasn't made by this script; use another --out")
        shutil.rmtree(out)
    out.mkdir(parents=True)
    (out / MARKER).write_text("made by llm/serve/hf_space/package_space.py\n", encoding="utf-8")
    sha = serve_core.build_knowledge(out / "llm" / "knowledge")   # checks the retrieval first
    for rel in space_files(target) + list(extra):
        dst = out / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(REPO / rel, dst)
    t = TARGETS[target]
    for name in t["templates"]:
        shutil.copyfile(HERE / t["templates_dir"] / name, out / name)
    files = sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file())
    check_files(out, files)
    return files, sha


def check_files(out, files):
    bad = []
    for rel in files:
        p = pathlib.Path(out) / rel
        if BANNED_NAME.search(rel) and not rel.endswith("README.md"):
            bad.append(f"{rel}: file type or name not allowed")
        if p.stat().st_size > MAX_BYTES:
            bad.append(f"{rel}: larger than 2 MB")
        if TOKEN_RE.search(p.read_text(encoding="utf-8", errors="ignore")):
            bad.append(f"{rel}: looks like it holds a token")
    if bad:
        raise SystemExit("refusing to package:\n  " + "\n  ".join(bad))


def kaggle_bundle(zip_path):
    tmp = HERE / "_build" / "kaggle_tree"
    files, sha = write_tree(tmp, KAGGLE_EXTRA, target="cpu")
    zip_path = pathlib.Path(zip_path)
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        for rel in files:
            if rel in TEMPLATES or rel == MARKER:
                continue
            z.write(tmp / rel, f"simart-hfconvert-bundle/{rel}")
    shutil.rmtree(tmp)
    return zip_path, sha


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--target", choices=sorted(TARGETS), default="zerogpu")
    ap.add_argument("--out", default=None, help="default: _build/space (zerogpu) or _build/space_cpu (cpu)")
    ap.add_argument("--kaggle-bundle", nargs="?", const=str(LLM / "generation" / "dist" / "simart-hfconvert-bundle.zip"))
    a = ap.parse_args(argv)
    out = a.out or str(HERE / "_build" / TARGETS[a.target]["out"])
    files, sha = write_tree(out, target=a.target)
    print(f"{a.target} Space files: {len(files)} in {out} (retrieval {sha[:12]}, matches {serve_core.FACTS_SPLIT})")
    if a.kaggle_bundle:
        z, _ = kaggle_bundle(a.kaggle_bundle)
        print(f"Kaggle bundle: {z} ({z.stat().st_size / 1024:.0f} KB)")
    return files


if __name__ == "__main__":
    main()
