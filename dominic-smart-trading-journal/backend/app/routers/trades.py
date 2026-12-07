import uuid
from datetime import date
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user
from ..models import Broker, MT5Account, Position, SyncLog, Trade, User
from ..schemas_sync import PositionOut, PositionsOut, SyncLogOut, TradeOut, TradePage
from ..services.trade_query import trade_conditions

router = APIRouter(tags=["trades"])

SORTS = {
    "close_time": func.coalesce(Trade.close_time, Trade.open_time),
    "open_time": Trade.open_time,
    "net_profit": Trade.net_profit,
    "gross_profit": Trade.gross_profit,
    "volume": Trade.volume,
    "duration": Trade.duration_seconds,
}


def _f(x):
    return float(x) if x is not None else None


def owned_account(db: Session, user: User, account_id: uuid.UUID | None) -> None:
    if account_id is None:
        return
    ok = db.scalar(select(MT5Account.id).where(MT5Account.id == account_id, MT5Account.user_id == user.id))
    if ok is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Account not found")


@router.get("/trades", response_model=TradePage)
def list_trades(
    account_id: uuid.UUID | None = None,
    status_filter: str | None = Query(default=None, alias="status", pattern="^(open|closed)$"),
    symbol: str | None = Query(default=None, max_length=32),
    side: str | None = Query(default=None, pattern="^(buy|sell)$"),
    result: str | None = Query(default=None, pattern="^(win|loss|breakeven)$"),
    date_from: date | None = None,
    date_to: date | None = None,
    sort: str = Query(default="close_time", pattern="^(close_time|open_time|net_profit|gross_profit|volume|duration)$"),
    order: str = Query(default="desc", pattern="^(asc|desc)$"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    owned_account(db, user, account_id)
    conds = trade_conditions(user, ZoneInfo(user.timezone), account_id=account_id, status_filter=status_filter,
                             symbol=symbol, side=side, result=result, date_from=date_from, date_to=date_to)
    total, net_total = db.execute(
        select(func.count(), func.coalesce(func.sum(Trade.net_profit), 0))
        .select_from(Trade).join(MT5Account, Trade.account_id == MT5Account.id).where(*conds)).one()

    expr = SORTS[sort]
    primary = expr.desc().nulls_last() if order == "desc" else expr.asc().nulls_last()
    rows = db.execute(
        select(Trade, MT5Account.display_name, Broker.name)
        .join(MT5Account, Trade.account_id == MT5Account.id)
        .join(Broker, MT5Account.broker_id == Broker.id)
        .where(*conds).order_by(primary, Trade.ticket.desc())
        .limit(page_size).offset((page - 1) * page_size)).all()

    items = [TradeOut(
        id=t.id, account_id=t.account_id, account_name=name, broker_name=broker, ticket=t.ticket,
        symbol=t.symbol, side=t.side, volume=float(t.volume), open_price=float(t.open_price),
        close_price=_f(t.close_price), sl=_f(t.sl), tp=_f(t.tp), open_time=t.open_time,
        close_time=t.close_time, duration_seconds=t.duration_seconds, gross_profit=float(t.gross_profit),
        commission=float(t.commission), swap=float(t.swap), net_profit=float(t.net_profit),
        magic=t.magic, comment=t.comment, status=t.status) for t, name, broker in rows]
    return TradePage(items=items, total=total, page=page, page_size=page_size, net_profit_total=float(net_total))


@router.get("/positions", response_model=PositionsOut)
def live_positions(account_id: uuid.UUID | None = None, user: User = Depends(current_user),
                   db: Session = Depends(get_db)):
    """Open positions and pending orders as last reported by the terminals."""
    owned_account(db, user, account_id)
    conds = [MT5Account.user_id == user.id]
    if account_id:
        conds.append(Position.account_id == account_id)
    rows = db.execute(select(Position, MT5Account.display_name)
                      .join(MT5Account, Position.account_id == MT5Account.id).where(*conds)
                      .order_by(MT5Account.display_name, Position.open_time.desc())).all()
    items = [PositionOut(
        id=p.id, account_id=p.account_id, account_name=name, ticket=p.ticket, kind=p.kind,
        order_type=p.order_type, symbol=p.symbol, side=p.side, volume=float(p.volume),
        open_price=float(p.open_price), current_price=_f(p.current_price), sl=_f(p.sl), tp=_f(p.tp),
        profit=float(p.profit), swap=float(p.swap), magic=p.magic, comment=p.comment,
        open_time=p.open_time) for p, name in rows]
    live = [i for i in items if i.kind == "position"]
    return PositionsOut(items=items, position_count=len(live), pending_count=len(items) - len(live),
                        floating_profit=round(sum(i.profit + i.swap for i in live), 2))


@router.get("/sync-logs", response_model=list[SyncLogOut])
def sync_logs(account_id: uuid.UUID | None = None, user: User = Depends(current_user),
              db: Session = Depends(get_db)):
    owned_account(db, user, account_id)
    conds = [MT5Account.user_id == user.id]
    if account_id:
        conds.append(SyncLog.account_id == account_id)
    return db.scalars(select(SyncLog).join(MT5Account, SyncLog.account_id == MT5Account.id)
                      .where(*conds).order_by(SyncLog.started_at.desc()).limit(20)).all()
