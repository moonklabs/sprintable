"""story 5154 piece 2 — print the shape of the tables THIS tree's models declare: {"tables": {table: [column, …]}} as sorted JSON.

Used to keep `tests/fixtures/main_model_shape.json` (the shape of `main`) — the org import tests compare develop's models with it to find, by computation, what a database made
from main lacks. Refresh: check out main, run `PYTHONPATH=. python scripts/dump_model_shape.py > <path>/tests/fixtures/main_model_shape.json` there, then set `source` by hand (the sha).
"""
from __future__ import annotations

import json
import sys

import app.models  # noqa: F401  (puts every table on Base.metadata)
from app.core.database import Base


def model_shape() -> dict[str, list[str]]:
    return {n: sorted(c.name for c in t.c) for n, t in sorted(Base.metadata.tables.items())}


if __name__ == "__main__":
    json.dump({"tables": model_shape()}, sys.stdout, indent=0, sort_keys=True, separators=(",", ":"))
    sys.stdout.write("\n")
