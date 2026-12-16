"""One bundle JSON value → the Python value its column takes (the other half of `encode`). The COLUMN's type says how to read a string: a uuid column holds a uuid, a
timestamp column an ISO time, a bytea column base64. A value that does not fit its column is an error that names the column — never a silent guess."""
from __future__ import annotations

import base64
import datetime as dt
import decimal
import uuid
from typing import Any

from sqlalchemy import ARRAY, Boolean, Date, DateTime, Float, Integer, Interval, LargeBinary, Numeric, Time, Uuid
from sqlalchemy.types import JSON, TypeEngine


class UndecodableValueError(ValueError):
    pass


def decode_value(type_: TypeEngine, value: Any) -> Any:
    if value is None:
        return None
    try:
        if isinstance(type_, ARRAY):
            if not isinstance(value, list):
                raise TypeError("expected a list")
            return [decode_value(type_.item_type, v) for v in value]
        if isinstance(type_, JSON):
            return value
        if isinstance(type_, Uuid):
            return uuid.UUID(value)
        if isinstance(type_, DateTime):
            return dt.datetime.fromisoformat(value)
        if isinstance(type_, Date):
            return dt.date.fromisoformat(value)
        if isinstance(type_, Time):
            return dt.time.fromisoformat(value)
        if isinstance(type_, Interval):
            return dt.timedelta(seconds=value)
        if isinstance(type_, Numeric) and not isinstance(type_, Float):
            return decimal.Decimal(value)
        if isinstance(type_, LargeBinary):
            return base64.b64decode(value, validate=True)
        if isinstance(type_, Float):
            return float(value)
        if isinstance(type_, Boolean):
            if not isinstance(value, bool):
                raise TypeError("expected true/false")
            return value
        if isinstance(type_, Integer):
            if isinstance(value, bool) or not isinstance(value, int):
                raise TypeError("expected an integer")
            return value
        return value
    except (ValueError, TypeError, decimal.InvalidOperation) as e:
        raise UndecodableValueError(f"{type_!r}: {e}") from e
