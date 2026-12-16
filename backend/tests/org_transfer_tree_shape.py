"""story 5154 piece 2 — what a database made from `main` lacks, COMPUTED (a helper module, not a test file).

develop's models (this tree, read in a clean child process — other tests put throw-away tables on the shared metadata) against `tests/fixtures/main_model_shape.json`, the models
of main (made by scripts/dump_model_shape.py; the file names the main commit it came from). Measured 12-16: three tables and twelve columns (in six tables), every one of them in a table the
registry does not carry. On `main` itself the two are equal and the answer is empty — the same tests run on both trees.
"""
from __future__ import annotations

import json
import os
import pathlib
import subprocess
import sys

BACKEND = pathlib.Path(__file__).resolve().parents[1]


def shapes() -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """(this tree's tables → columns, main's)"""
    here = json.loads(subprocess.run(
        [sys.executable, "scripts/dump_model_shape.py"], cwd=BACKEND, env={**os.environ, "PYTHONPATH": "."}, capture_output=True, text=True, check=True,
    ).stdout)["tables"]
    main = json.loads((BACKEND / "tests" / "fixtures" / "main_model_shape.json").read_text())["tables"]
    return here, main


def develop_vs_main() -> tuple[list[str], dict[str, list[str]]]:
    """(tables this tree has and main lacks, columns this tree has and main lacks — per table that both have)"""
    here, main = shapes()
    only_main = sorted(set(main) - set(here)) + sorted(f"{t}.{c}" for t in main if t in here for c in set(main[t]) - set(here[t]))
    assert not only_main, f"main has tables or columns this tree lacks ({only_main}): a database made from main is not a subset of this one — refresh tests/fixtures/main_model_shape.json or handle the case"
    tables = sorted(set(here) - set(main))
    columns = {t: sorted(set(here[t]) - set(main[t])) for t in here if t in main and set(here[t]) - set(main[t])}
    return tables, columns
