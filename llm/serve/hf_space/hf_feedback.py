"""Feedback for both Hugging Face Space variants (ZeroGPU: zerogpu_app.py, CPU: space_app.py).

Records are written by serve_core.FeedbackStore into a local folder (Spaces have no persistent disk), and a
huggingface_hub.CommitScheduler pushes that folder to a private dataset repo every few minutes. The store
writes under the scheduler's lock, so an upload never sees a half-written file; only <date>/<id>.json and
<date>/<id>.rating.json are pushed (allow_patterns). No IPs, session ids or tokens are in the records.

Environment: FEEDBACK_REPO (e.g. bglyv/simart-tester-feedback; unset = keep feedback in the container only),
HF_TOKEN (needs write access to that dataset), FEEDBACK_PUSH_MINUTES (default 5).
"""
import os
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "shared"))

import serve_core  # noqa: E402


def feedback_store(folder, log=print):
    """-> (FeedbackStore, scheduler or None)."""
    folder = pathlib.Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    repo = os.environ.get("FEEDBACK_REPO")
    if not repo:
        log("FEEDBACK_REPO not set: feedback is kept only in the container")
        return serve_core.FeedbackStore(folder), None
    from huggingface_hub import CommitScheduler
    sched = CommitScheduler(repo_id=repo, repo_type="dataset", folder_path=folder, path_in_repo="feedback",
                            every=float(os.environ.get("FEEDBACK_PUSH_MINUTES", 5)), private=True,
                            token=os.environ.get("HF_TOKEN"), allow_patterns=["*/*.json"])
    return serve_core.FeedbackStore(folder, lock=sched.lock), sched
