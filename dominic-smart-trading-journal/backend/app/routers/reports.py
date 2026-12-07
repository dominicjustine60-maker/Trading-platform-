import uuid
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user
from ..models import MT5Account, User
from ..services import reports as rp
from ..services.analytics import build_overview, load_context
from ..services.reports_core import trades_csv
from ..services.trade_query import trade_conditions
from .trades import owned_account

router = APIRouter(prefix="/reports", tags=["reports"])
FORMAT = Query(alias="format", pattern="^(csv|xlsx|pdf)$")


def _file(content: bytes, fmt: str, name: str) -> Response:
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return Response(content=content, media_type=rp.MEDIA[fmt], headers={
        "Content-Disposition": f'attachment; filename="dominic-journal-{name}-{stamp}.{fmt}"',
        "Cache-Control": "no-store"})


def _account_label(db: Session, user: User, account_id) -> str:
    if account_id:
        return db.scalar(select(MT5Account.display_name).where(MT5Account.id == account_id)) or "account"
    return "all accounts"


@router.get("/trades")
def trades_report(fmt: str = FORMAT, account_id: uuid.UUID | None = None,
                  status_filter: str | None = Query(default=None, alias="status", pattern="^(open|closed)$"),
                  symbol: str | None = Query(default=None, max_length=32),
                  side: str | None = Query(default=None, pattern="^(buy|sell)$"),
                  result: str | None = Query(default=None, pattern="^(win|loss|breakeven)$"),
                  date_from: date | None = None, date_to: date | None = None,
                  user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Every trade that matches the filters (no paging)."""
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "date_from must not be after date_to")
    owned_account(db, user, account_id)
    tz = ZoneInfo(user.timezone)
    conds = trade_conditions(user, tz, account_id=account_id, status_filter=status_filter, symbol=symbol, side=side,
                             result=result, date_from=date_from, date_to=date_to)
    rows, truncated = rp.trade_rows(db, tz, conds, rp.PDF_LIMIT if fmt == "pdf" else rp.CSV_XLSX_LIMIT)
    try:
        if fmt == "csv":
            content = trades_csv(rows)
        elif fmt == "xlsx":
            content = rp.trades_xlsx(rows)
        else:
            content = rp.trades_pdf(rows, rp.make_subtitle(user, date_from, date_to, _account_label(db, user, account_id)), truncated)
    except rp.MissingLibrary as e:
        raise HTTPException(status.HTTP_501_NOT_IMPLEMENTED, str(e))
    return _file(content, fmt, "trades")


@router.get("/performance")
def performance_report(fmt: str = FORMAT, account_id: uuid.UUID | None = None,
                       symbol: str | None = Query(default=None, max_length=32),
                       date_from: date | None = None, date_to: date | None = None,
                       user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Summary, period tables, instruments and sessions. CSV contains the daily table."""
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "date_from must not be after date_to")
    owned_account(db, user, account_id)
    ctx = load_context(db, user, account_id, date_from, date_to)
    data = build_overview(ctx, symbol or None, date_from, date_to)
    try:
        if fmt == "csv":
            content = rp.performance_csv(data)
        elif fmt == "xlsx":
            content = rp.performance_xlsx(data)
        else:
            extra = f" - {symbol}" if symbol else ""
            content = rp.performance_pdf(data, rp.make_subtitle(user, date_from, date_to, _account_label(db, user, account_id), extra))
    except rp.MissingLibrary as e:
        raise HTTPException(status.HTTP_501_NOT_IMPLEMENTED, str(e))
    return _file(content, fmt, "performance")
