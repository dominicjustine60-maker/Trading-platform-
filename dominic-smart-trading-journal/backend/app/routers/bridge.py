"""Endpoints used by the MT5 bridge (Expert Advisor or Python script). Authenticated by the
per-account API key in the X-API-Key header, not by a user login."""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Deal, MT5Account, User
from ..schemas_mt5 import HeartbeatIn, HeartbeatOut
from ..schemas_sync import SyncIn, SyncOut, SyncStateOut
from ..security import hash_token
from ..services.connection import aware, set_status
from ..services.risk import raise_alerts
from ..services.snapshots import maybe_snapshot
from ..services.sync import ingest

router = APIRouter(prefix="/bridge", tags=["bridge"])


def bridge_account(x_api_key: str | None = Header(default=None), db: Session = Depends(get_db)) -> MT5Account:
    if not x_api_key:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing API key")
    acc = db.scalar(select(MT5Account).where(MT5Account.api_key_hash == hash_token(x_api_key)))
    if acc is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid API key")
    return acc


def require_enabled(acc: MT5Account) -> None:
    if not acc.is_enabled:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This account is disconnected in the journal")


@router.post("/heartbeat", response_model=HeartbeatOut)
def heartbeat(body: HeartbeatIn, acc: MT5Account = Depends(bridge_account), db: Session = Depends(get_db)):
    if body.login != acc.login:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This key belongs to a different MT5 account number")
    require_enabled(acc)
    now = datetime.now(timezone.utc)
    acc.last_heartbeat_at = now
    acc.terminal_id = body.terminal_id or acc.terminal_id
    acc.balance, acc.equity = body.balance, body.equity
    if body.currency:
        acc.currency = body.currency
    if body.leverage:
        acc.leverage = body.leverage
    if body.terminal_connected:
        set_status(db, acc, "connected")
        maybe_snapshot(db, acc, now)
    else:
        # The bridge is alive, but the terminal has lost its broker connection: do not show "connected".
        set_status(db, acc, "disconnected", "The MT5 terminal is not connected to the broker.")
    db.commit()
    return HeartbeatOut(server_time=now)


@router.get("/sync-state", response_model=SyncStateOut)
def sync_state(acc: MT5Account = Depends(bridge_account), db: Session = Depends(get_db)):
    """Tells the bridge where to continue from (time of the newest stored deal)."""
    require_enabled(acc)
    last = db.scalar(select(func.max(Deal.time)).where(Deal.account_id == acc.id))
    count = db.scalar(select(func.count()).select_from(Deal).where(Deal.account_id == acc.id)) or 0
    return SyncStateOut(last_deal_time=int(aware(last).timestamp()) if last else 0, deal_count=count)


@router.post("/sync", response_model=SyncOut)
def sync(body: SyncIn, acc: MT5Account = Depends(bridge_account), db: Session = Depends(get_db)):
    require_enabled(acc)
    try:
        result = SyncOut(**ingest(db, acc, body))
    except Exception:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Sync failed. The error was logged on the server.")
    try:
        raise_alerts(db, db.get(User, acc.user_id))     # limit alerts; must never make a sync fail
    except Exception:
        db.rollback()
    return result
