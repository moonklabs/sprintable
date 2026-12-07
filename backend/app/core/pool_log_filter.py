"""story 5138 (follow-up) — say «already closed» on the one line SQLAlchemy writes after our own synchronous close.

When a request is cancelled while the pool pings or uses a connection, SQLAlchemy invalidates the connection and terminates it. `database.abort_connection_on_invalidate` closes it first, synchronously
(`terminate()`, nothing can cancel it). SQLAlchemy then tries its own graceful close, is cancelled again (the request's cancel scope), force-closes (a no-op: already closed) and RE-RAISES the
`CancelledError` on purpose (`connectors/asyncio.py: terminate`), and `pool/base.py: _close_connection` logs that as **ERROR «Exception terminating connection»** with the traceback. Measured 12-06
(real PG · the 5138 storm): 36 such lines, every one a `CancelledError`, every connection `is_closed()` at that moment — no session left open on the server. The line is a record that the request's cancel
passed through the pool, not a leak; as an ERROR it hides the real failures it shares a name with.

This filter turns EXACTLY that case into one WARNING line (no traceback). A line whose connection is NOT closed (the close really failed), whose exception is anything but a cancellation, or whose
connection state cannot be read is left alone — still an error, with its traceback.
"""
from __future__ import annotations

import asyncio
import logging

_PREFIX = "Exception terminating connection"
_SAID = "Terminating connection %r was cancelled together with its request; the connection was already closed (story 5138: it is closed first, synchronously) — not a failure"


def _is_closed(conn: object) -> bool | None:
    """True / False when the asyncpg connection under SQLAlchemy's adapter says so; None when it cannot be asked"""
    raw = getattr(conn, "_connection", None)
    ask = getattr(raw, "is_closed", None)
    if not callable(ask):
        return None
    try:
        return bool(ask())
    except (Exception, asyncio.CancelledError):  # noqa: BLE001 — a connection that cannot answer is not «closed» (and a filter never lets anything out of logging)
        return None


class ClosedTerminateLogFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            if record.levelno != logging.ERROR or not (isinstance(record.msg, str) and record.msg.startswith(_PREFIX)):
                return True
            exc = record.exc_info[1] if record.exc_info else None
            if not isinstance(exc, asyncio.CancelledError):
                return True
            args = record.args
            conn = args[0] if isinstance(args, tuple) and args else None
            if _is_closed(conn) is not True:
                return True
            record.levelno = logging.WARNING
            record.levelname = "WARNING"
            record.msg = _SAID
            record.exc_info = None
            record.exc_text = None
        except (Exception, asyncio.CancelledError):  # noqa: BLE001 — a filter never breaks logging
            pass
        return True


def install_closed_terminate_log_filter(target_engine) -> None:  # noqa: ANN001
    """put the filter on the logger of this engine's pool class (once)"""
    try:
        lg = getattr(target_engine.sync_engine.pool, "logger", None)
        lg = getattr(lg, "logger", lg)  # (an echo-enabled pool wraps its logger)
        if isinstance(lg, logging.Logger) and not any(isinstance(f, ClosedTerminateLogFilter) for f in lg.filters):
            lg.addFilter(ClosedTerminateLogFilter())
    except Exception:  # noqa: BLE001
        logging.getLogger(__name__).debug("install_closed_terminate_log_filter: not installed", exc_info=True)
