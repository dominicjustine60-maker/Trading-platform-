import asyncio
import logging
import time

from sqlalchemy import select

from ..config import settings
from ..db import SessionLocal
from ..models import MT5Account, User
from .connection import check_heartbeats
from .risk import raise_alerts, raise_daily_report

log = logging.getLogger("dstj.monitor")
RISK_EVERY_SECONDS = 60


def _tick() -> None:
    with SessionLocal() as db:
        check_heartbeats(db)


def _risk_tick() -> None:
    """Limit alerts and the daily report, for every user that has an enabled account."""
    with SessionLocal() as db:
        user_ids = list(db.scalars(select(MT5Account.user_id).where(MT5Account.is_enabled.is_(True)).distinct()))
        for uid in user_ids:
            user = db.get(User, uid)
            if user is None:
                continue
            try:
                raise_alerts(db, user)
                raise_daily_report(db, user)
            except Exception:
                db.rollback()
                log.exception("risk check failed for one user")


async def monitor_loop() -> None:
    last_risk = 0.0
    while True:
        try:
            await asyncio.to_thread(_tick)
        except Exception:  # keep the monitor alive whatever happens
            log.exception("heartbeat check failed")
        if time.monotonic() - last_risk >= RISK_EVERY_SECONDS:
            last_risk = time.monotonic()
            try:
                await asyncio.to_thread(_risk_tick)
            except Exception:
                log.exception("risk check failed")
        await asyncio.sleep(settings.monitor_interval_seconds)
