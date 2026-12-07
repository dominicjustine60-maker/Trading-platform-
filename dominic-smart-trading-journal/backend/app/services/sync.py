"""Trade synchronisation: raw deals in; trades, live positions, daily stats and notifications out.

Rules
- Deals are the source of truth. They are de-duplicated on (account, deal ticket), so the same batch can be
  sent any number of times with no effect.
- A trade = all buy/sell deals of one MT5 position. Partial closes keep the trade 'open' until the closed
  volume reaches the opened volume. Net P/L = profit + commission + swap.
- Deposits, withdrawals, credits and bonuses are 'balance' style deals. They never enter trade P/L.
  Deposits and withdrawals are only counted in daily_stats.deposits / withdrawals.
- Daily stats are grouped by the user's timezone (timestamps stay UTC in the database).
- Known limit: on a NETTING account a reversal deal (entry 'inout') is treated as a plain close.
  Hedging accounts (most retail forex accounts) are fully supported.
"""
import logging
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models import DailyStat, Deal, MT5Account, Notification, Position, SyncLog, Trade, User
from ..schemas_sync import DealIn, PositionIn, SyncIn
from .sync_core import (
    D0,
    RECENT,
    TRADE_KINDS,
    aware,
    build_trade,
    day_bounds,
    from_ts,
    local_date,
    q2,
    q5,
)

log = logging.getLogger("dstj.sync")


def _store_deals(db: Session, acc: MT5Account, deals: list[DealIn], tz: ZoneInfo):
    tickets = [d.ticket for d in deals]
    existing = set(db.scalars(select(Deal.deal_ticket).where(Deal.account_id == acc.id,
                                                              Deal.deal_ticket.in_(tickets)))) if tickets else set()
    seen, new, touched, dates = set(), [], set(), set()
    for d in deals:
        if d.ticket in existing or d.ticket in seen:
            continue
        seen.add(d.ticket)
        kind = d.kind.strip().lower()
        entry = (d.entry or "").strip().lower() or None
        when = from_ts(d.time)
        new.append(Deal(account_id=acc.id, deal_ticket=d.ticket, order_ticket=d.order or None,
                        position_id=d.position_id or None, kind=kind, entry=entry, symbol=d.symbol or None,
                        volume=q2(d.volume), price=q5(d.price), profit=q2(d.profit),
                        commission=q2(d.commission), swap=q2(d.swap), sl=q5(d.sl), tp=q5(d.tp),
                        magic=d.magic, comment=d.comment, time=when))
        if kind in TRADE_KINDS and d.position_id:
            touched.add(d.position_id)
        if kind == "balance":
            dates.add(local_date(when, tz))
    db.add_all(new)
    db.flush()
    return len(new), touched, dates


def _rebuild_trades(db: Session, acc: MT5Account, touched: set[int], dates: set[date], tz: ZoneInfo):
    events = []
    now = datetime.now(timezone.utc)
    for pid in touched:
        rows = db.scalars(select(Deal).where(Deal.account_id == acc.id, Deal.position_id == pid,
                                             Deal.kind.in_(TRADE_KINDS))).all()
        built = build_trade(rows)
        if built is None:
            continue
        trade = db.scalar(select(Trade).where(Trade.account_id == acc.id, Trade.ticket == pid))
        old_status = trade.status if trade else None
        old_close = aware(trade.close_time) if trade and trade.close_time else None
        if trade is None:
            trade = Trade(account_id=acc.id, ticket=pid)
            db.add(trade)
        for key, value in built.items():
            setattr(trade, key, value)
        trade.updated_at = now
        if built["status"] == "closed" and old_status != "closed":
            events.append(("closed", trade))
        elif old_status is None:
            events.append(("opened", trade))
        if old_close:
            dates.add(local_date(old_close, tz))
        if built["close_time"]:
            dates.add(local_date(built["close_time"], tz))
    db.flush()
    return events


def _replace_positions(db: Session, acc: MT5Account, positions: list[PositionIn]) -> None:
    snapshot = {(p.kind, p.ticket): p for p in positions}
    for row in db.scalars(select(Position).where(Position.account_id == acc.id)).all():
        p = snapshot.pop((row.kind, row.ticket), None)
        if p is None:
            db.delete(row)
        else:
            _fill_position(row, p)
    for p in snapshot.values():
        row = Position(account_id=acc.id, ticket=p.ticket, kind=p.kind)
        _fill_position(row, p)
        db.add(row)
    # keep SL/TP of still-open trades current
    open_tickets = [p.ticket for p in positions if p.kind == "position"]
    if open_tickets:
        by_ticket = {p.ticket: p for p in positions if p.kind == "position"}
        for t in db.scalars(select(Trade).where(Trade.account_id == acc.id, Trade.status == "open",
                                                Trade.ticket.in_(open_tickets))).all():
            t.sl = q5(by_ticket[t.ticket].sl) if by_ticket[t.ticket].sl else None
            t.tp = q5(by_ticket[t.ticket].tp) if by_ticket[t.ticket].tp else None
    db.flush()


def _fill_position(row: Position, p: PositionIn) -> None:
    row.order_type, row.symbol, row.side = p.order_type, p.symbol, p.side
    row.volume, row.open_price = q2(p.volume), q5(p.open_price)
    row.current_price = q5(p.current_price) if p.current_price is not None else None
    row.sl = q5(p.sl) if p.sl else None
    row.tp = q5(p.tp) if p.tp else None
    row.profit, row.swap = q2(p.profit), q2(p.swap)
    row.magic, row.comment, row.open_time = p.magic, p.comment, from_ts(p.time)
    row.updated_at = datetime.now(timezone.utc)


def recompute_day(db: Session, acc: MT5Account, tz: ZoneInfo, d: date) -> None:
    start, end = day_bounds(d, tz)
    trades = db.scalars(select(Trade).where(Trade.account_id == acc.id, Trade.status == "closed",
                                            Trade.close_time >= start, Trade.close_time < end)).all()
    balance = db.scalars(select(Deal).where(Deal.account_id == acc.id, Deal.kind == "balance",
                                            Deal.time >= start, Deal.time < end)).all()
    row = db.scalar(select(DailyStat).where(DailyStat.account_id == acc.id, DailyStat.stat_date == d))
    if not trades and not balance and row is None:
        return
    if row is None:
        row = DailyStat(account_id=acc.id, stat_date=d)
        db.add(row)
    nets = [t.net_profit for t in trades]
    row.gross_profit = sum((n for n in nets if n > 0), D0)
    row.gross_loss = sum((n for n in nets if n < 0), D0)       # negative number
    row.net_profit = sum(nets, D0)
    row.commission = sum((t.commission for t in trades), D0)
    row.swap = sum((t.swap for t in trades), D0)
    row.trades = len(trades)
    row.wins = sum(1 for n in nets if n > 0)
    row.losses = sum(1 for n in nets if n < 0)
    row.deposits = sum((b.profit for b in balance if b.profit > 0), D0)
    row.withdrawals = -sum((b.profit for b in balance if b.profit < 0), D0)
    row.updated_at = datetime.now(timezone.utc)


def _notify(db: Session, acc: MT5Account, events) -> None:
    now = datetime.now(timezone.utc)
    cur = f" {acc.currency}" if acc.currency else ""
    for kind, t in events:
        if kind == "opened" and now - aware(t.open_time) <= RECENT:
            db.add(Notification(user_id=acc.user_id, account_id=acc.id, kind="trade_opened",
                                title=f"Trade opened: {t.side.upper()} {t.volume} {t.symbol}",
                                body=f"{acc.display_name} at {t.open_price}"))
        elif kind == "closed" and t.close_time and now - aware(t.close_time) <= RECENT:
            db.add(Notification(user_id=acc.user_id, account_id=acc.id, kind="trade_closed",
                                title=f"Trade closed: {t.symbol} {t.net_profit:+.2f}",
                                body=f"{acc.display_name}: {t.side.upper()} {t.volume} lots, net P/L {t.net_profit:+.2f}{cur}"))


def _ingest_once(db: Session, acc: MT5Account, payload: SyncIn) -> dict:
    user = db.get(User, acc.user_id)
    tz = ZoneInfo(user.timezone)
    sync_log = SyncLog(account_id=acc.id, status="running", deals_received=len(payload.deals))
    db.add(sync_log)
    db.flush()
    inserted, touched, dates = _store_deals(db, acc, payload.deals, tz)
    events = _rebuild_trades(db, acc, touched, dates, tz)
    if payload.positions is not None:
        _replace_positions(db, acc, payload.positions)
    for d in sorted(dates):
        recompute_day(db, acc, tz, d)
    if not payload.backfill:
        _notify(db, acc, events)
    sync_log.status, sync_log.deals_inserted = "ok", inserted
    sync_log.finished_at = datetime.now(timezone.utc)
    db.commit()
    return dict(deals_received=len(payload.deals), deals_inserted=inserted, trades_updated=len(touched))


def _log_error(db: Session, account_id, received: int, message: str) -> None:
    db.add(SyncLog(account_id=account_id, status="error", deals_received=received, error=message[:1000],
                   finished_at=datetime.now(timezone.utc)))
    db.commit()


def ingest(db: Session, acc: MT5Account, payload: SyncIn) -> dict:
    account_id = acc.id
    for attempt in (1, 2):
        try:
            return _ingest_once(db, acc, payload)
        except IntegrityError:
            # two requests inserted the same deal at once; the retry sees it and skips it
            db.rollback()
            if attempt == 2:
                _log_error(db, account_id, len(payload.deals), "Duplicate conflict")
                raise
        except Exception as e:
            db.rollback()
            log.exception("sync failed")
            _log_error(db, account_id, len(payload.deals), repr(e))
            raise
