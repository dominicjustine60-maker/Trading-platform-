"""Periodic balance/equity snapshots captured from connected heartbeats (at most once every 10 minutes)."""
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import AccountSnapshot, MT5Account
from .connection import aware

SNAPSHOT_INTERVAL = timedelta(minutes=10)


def maybe_snapshot(db: Session, acc: MT5Account, now: datetime | None = None) -> bool:
    now = now or datetime.now(timezone.utc)
    last = db.scalar(select(func.max(AccountSnapshot.taken_at)).where(AccountSnapshot.account_id == acc.id))
    if last is not None and (now - aware(last)) < SNAPSHOT_INTERVAL:
        return False
    db.add(AccountSnapshot(account_id=acc.id, taken_at=now, balance=acc.balance, equity=acc.equity))
    return True
