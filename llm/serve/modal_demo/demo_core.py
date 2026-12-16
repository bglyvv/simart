"""The request path now lives in llm/serve/shared/serve_core.py, shared with the Hugging Face Space.
This shim keeps `import demo_core` working for modal_app.py, export_feedback.py and the tests: it is the
same module object, not a copy."""
import pathlib
import sys

_SHARED = pathlib.Path(__file__).resolve().parent.parent / "shared"
if str(_SHARED) not in sys.path:
    sys.path.insert(0, str(_SHARED))

import serve_core  # noqa: E402

sys.modules[__name__] = serve_core
