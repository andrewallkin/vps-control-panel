"""Shared datetime helpers.

The panel stores its own timestamps in SQLite, where ``DateTime(timezone=True)``
is a no-op: values written from ``datetime.now(UTC)`` come back naive (UTC wall
time). Serializing such values with ``isoformat()`` produces a string with no
UTC offset, and browsers then parse it as local time — so a deploy that just
started shows as "2h ago". Always serialize panel timestamps through
:func:`as_utc` so the API emits explicit ``+00:00`` offsets.
"""

from __future__ import annotations

from datetime import UTC, datetime


def as_utc(value: datetime) -> datetime:
    """Return an aware UTC datetime, treating naive values as UTC."""
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)
