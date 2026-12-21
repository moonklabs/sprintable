"""One database value → one JSON value, and back (the back half is used by the import piece). The JSON is plain and readable; the column's own type says how to read a
string back (a uuid column holds a uuid string, a timestamp column an ISO string, a bytea column base64) — so nothing here has to be tagged, and a value of a type this
module does not know is an error, never a silent `str()`."""
from __future__ import annotations

import base64
import datetime as dt
import decimal
import uuid
from typing import Any


class UnencodableValueError(TypeError):
    pass


def encode_value(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise UnencodableValueError(f"not a JSON number: {value!r}")
        return value
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, dt.datetime):  # before date: a datetime is a date
        return value.isoformat()
    if isinstance(value, (dt.date, dt.time)):
        return value.isoformat()
    if isinstance(value, dt.timedelta):
        return value.total_seconds()
    if isinstance(value, decimal.Decimal):
        return str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return base64.b64encode(bytes(value)).decode("ascii")
    if isinstance(value, (list, tuple)):
        return [encode_value(v) for v in value]
    if isinstance(value, dict):
        return {str(k): encode_value(v) for k, v in value.items()}
    raise UnencodableValueError(f"cannot write a {type(value).__name__} into a bundle")
