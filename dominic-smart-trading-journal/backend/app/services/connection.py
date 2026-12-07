"""Connection state. Rule: an account is only 'connected' while heartbeats keep arriving.
The status shown to users is computed from the last heartbeat time, so it can never claim
a connection that is not there, even if the background monitor is down."""
from datetime import datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..config import settings
from ..models import AccountConnection, MT5Account, Notification


def aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def effective_status(acc, now: datetime | None = None) -> str:
    now = now or datetime.now(timezone.utc)
    if not acc.is_enabled:
        return "disconnected"
    hb = aware(acc.last_heartbeat_at)
    if hb is None:
        return "disconnected"
    age = (now - hb).total_seconds()
    if age > settings.heartbeat_timeout_seconds:
        return "disconnected"
    if age > settings.heartbeat_stale_seconds:
        return "stale"
    return "connected" if acc.status == "connected" else "disconnected"


def _notify(db: Session, acc: MT5Account, kind: str, title: str, body: str) -> None:
    db.add(Notification(user_id=acc.user_id, account_id=acc.id, kind=kind, title=title, body=body))


def set_status(db: Session, acc: MT5Account, new: str, reason: str | None = None, notify: bool = True) -> bool:
    """Atomic status change. Returns True only for the caller that really changed it,
    so two workers can never send the same notification twice."""
    res = db.execute(update(MT5Account).where(MT5Account.id == acc.id, MT5Account.status != new).values(status=new))
    if res.rowcount == 0:
        return False
    previous_event = db.scalar(select(AccountConnection).where(AccountConnection.account_id == acc.id)
                               .order_by(AccountConnection.occurred_at.desc()).limit(1))
    acc.status = new
    if new in ("connected", "disconnected"):
        db.add(AccountConnection(account_id=acc.id, state=new, reason=reason, terminal_id=acc.terminal_id,
                                 occurred_at=datetime.now(timezone.utc)))
    if notify:
        if new == "disconnected":
            _notify(db, acc, "connection_lost", f"MT5 connection lost: {acc.display_name}",
                    reason or "No heartbeat from the MT5 terminal.")
        elif new == "connected" and previous_event is not None and previous_event.state == "disconnected":
            _notify(db, acc, "connection_restored", f"MT5 connection restored: {acc.display_name}",
                    "The terminal is sending heartbeats again.")
    return True


def check_heartbeats(db: Session, now: datetime | None = None) -> int:
    """Called by the background monitor. Returns how many accounts changed state."""
    now = now or datetime.now(timezone.utc)
    changed = 0
    accounts = db.scalars(select(MT5Account).where(MT5Account.is_enabled.is_(True),
                                                   MT5Account.status.in_(("connected", "stale")))).all()
    for acc in accounts:
        eff = effective_status(acc, now)
        if eff == "stale" and acc.status != "stale":
            changed += set_status(db, acc, "stale", notify=False)
        elif eff == "disconnected":
            changed += set_status(db, acc, "disconnected", "No heartbeat from the MT5 terminal.")
    db.commit()
    return changed
