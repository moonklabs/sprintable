"""story 5154 piece 4b — `python -m app.services.org_transfer export|import` (run it from the backend folder of the server whose database and storage it should use).

    export ORG --out FILE [--as-user USER_ID] [--force] [--json]
    import FILE [--dry-run] [--dangling refuse|empty] [--json]

ORG is an organization's id or slug. Exit code 0: done · 2: the request or the bundle is not taken (nothing written) · 1: something went wrong. `--json` prints the result as JSON.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import uuid
from pathlib import Path
from typing import TextIO

from sqlalchemy.ext.asyncio import AsyncEngine

from app.services.org_transfer.commands import CommandResult, export_command, import_command


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m app.services.org_transfer", description="Carry one organization to another server: export it to a bundle file, import a bundle file here.")
    sub = p.add_subparsers(dest="command", required=True)
    e = sub.add_parser("export", help="write the bundle of an organization to a file")
    e.add_argument("org", help="the organization's id or slug")
    e.add_argument("--out", required=True, type=Path, help="the bundle file to write")
    e.add_argument("--as-user", type=uuid.UUID, default=None, help="only an owner may export: the user asking (leave out when you are this server's operator)")
    e.add_argument("--force", action="store_true", help="replace the file if it exists")
    e.add_argument("--json", action="store_true", help="print the result as JSON")
    i = sub.add_parser("import", help="take a bundle file into this server")
    i.add_argument("bundle", type=Path, help="the bundle file")
    i.add_argument("--dry-run", action="store_true", help="check and plan everything, write nothing")
    i.add_argument("--map-user", action="append", default=[], metavar="BUNDLE_ID=THIS_SERVER_ID", help="a person of the bundle who IS an account of this server (repeatable): their row is not written and every id of theirs is rewritten to this server's account. Chosen by you, never guessed from an e-mail. Give the same map again whenever you take the same bundle in again")
    i.add_argument("--dangling", choices=("refuse", "empty"), default="refuse", help="what to do with a row that points outside the bundle: refuse (default) or empty the column when it may be empty")
    i.add_argument("--json", action="store_true", help="print the result as JSON")
    return p


def _split_pair(text: str) -> tuple[str, str]:
    left, sep, right = text.partition("=")
    if not sep or not left.strip() or not right.strip():
        raise ValueError(f"{text!r} is not BUNDLE_ID=THIS_SERVER_ID")
    return left.strip(), right.strip()


async def run(argv: list[str], engine: AsyncEngine, out: TextIO = sys.stdout, **kw) -> int:
    """run one command against `engine` (`kw`: storage / roles, for a server whose setup is not the environment's); returns the exit code"""
    args = build_parser().parse_args(argv)
    if args.command == "export":
        result: CommandResult = await export_command(engine, org=args.org, out=args.out, as_user=args.as_user, force=args.force, **kw)
    else:
        try:
            user_map = dict(_split_pair(p) for p in args.map_user)
        except ValueError as e:
            bad = CommandResult("import", False, f"--map-user: {e}")
            bad._code = 2
            out.write(json.dumps(bad.as_dict(), ensure_ascii=False, indent=2) + "\n" if args.json else f"--map-user: {e}\n")
            return 2
        result = await import_command(engine, bundle=args.bundle, dry_run=args.dry_run, dangling=args.dangling, user_map=user_map, **kw)
    out.write(json.dumps(result.as_dict(), ensure_ascii=False, indent=2) + "\n" if args.json else result.text())
    return result.exit_code


def main(argv: list[str] | None = None) -> int:
    from app.core.database import engine

    async def go() -> int:
        try:
            return await run(sys.argv[1:] if argv is None else argv, engine)
        finally:
            await engine.dispose()

    return asyncio.run(go())


if __name__ == "__main__":
    sys.exit(main())
