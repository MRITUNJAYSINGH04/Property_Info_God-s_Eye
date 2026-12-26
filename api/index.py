"""Vercel Python Serverless ASGI entry point."""

import os
import sys
from pathlib import Path

os.environ.setdefault("VERCEL", "1")
ROOT = str(Path(__file__).resolve().parent.parent)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from backend import app  # noqa: E402, F401
