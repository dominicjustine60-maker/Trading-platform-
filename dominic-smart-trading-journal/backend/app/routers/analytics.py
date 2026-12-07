import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user
from ..models import User
from ..services.analytics import calendar_month, compare_accounts, overview

router = APIRouter(prefix="/analytics", tags=["analytics"])


@router.get("/overview")
def analytics_overview(
    account_id: uuid.UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    granularity: str = Query(default="daily", pattern="^(daily|weekly|monthly)$"),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return overview(db, user, account_id, date_from, date_to, granularity)


@router.get("/accounts")
def analytics_accounts(
    date_from: date | None = None,
    date_to: date | None = None,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return compare_accounts(db, user, date_from, date_to)


@router.get("/calendar")
def analytics_calendar(
    month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
    account_id: uuid.UUID | None = None,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    return calendar_month(db, user, month, account_id)
