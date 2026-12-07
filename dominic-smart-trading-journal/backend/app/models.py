"""All tables. Timestamps are timezone-aware (UTC). Reporting dates use the user's timezone."""
import uuid
from datetime import date, datetime
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base

TS = sa.DateTime(timezone=True)
M = sa.Numeric(18, 2)   # money
P = sa.Numeric(18, 5)   # prices
V = sa.Numeric(12, 2)   # lots
NOW = sa.func.now()


def _id():
    return mapped_column(sa.Uuid, primary_key=True, default=uuid.uuid4)


class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = _id()
    email: Mapped[str] = mapped_column(sa.String(320), unique=True, index=True)
    name: Mapped[str] = mapped_column(sa.String(120))
    password_hash: Mapped[str] = mapped_column(sa.String(100))
    role: Mapped[str] = mapped_column(sa.String(16), default="user", server_default="user")
    timezone: Mapped[str] = mapped_column(sa.String(64), default="Africa/Dar_es_Salaam")
    is_active: Mapped[bool] = mapped_column(default=True, server_default=sa.true())
    token_version: Mapped[int] = mapped_column(default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    __table_args__ = (sa.CheckConstraint("role in ('user','admin')", name="ck_users_role"),)


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"
    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(sa.String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(TS)
    used_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)


class Broker(Base):
    __tablename__ = "brokers"
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(sa.String(80), unique=True)


class MT5Account(Base):
    __tablename__ = "mt5_accounts"
    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("users.id", ondelete="CASCADE"), index=True)
    broker_id: Mapped[int] = mapped_column(sa.ForeignKey("brokers.id"))
    display_name: Mapped[str] = mapped_column(sa.String(120))
    login: Mapped[int] = mapped_column(sa.BigInteger)          # MT5 account number (not a secret)
    server: Mapped[str] = mapped_column(sa.String(120))
    currency: Mapped[str | None] = mapped_column(sa.String(8))
    leverage: Mapped[int | None]
    api_key_hash: Mapped[str] = mapped_column(sa.String(64))   # sha256 of the bridge key; the key is shown once
    api_key_prefix: Mapped[str] = mapped_column(sa.String(12))
    is_enabled: Mapped[bool] = mapped_column(default=True, server_default=sa.true())
    status: Mapped[str] = mapped_column(sa.String(16), default="disconnected", server_default="disconnected")
    terminal_id: Mapped[str | None] = mapped_column(sa.String(64))
    last_heartbeat_at: Mapped[datetime | None] = mapped_column(TS)
    balance: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    equity: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    broker: Mapped[Broker] = relationship()
    __table_args__ = (
        sa.UniqueConstraint("user_id", "login", "server", name="uq_mt5_accounts_user_login_server"),
        sa.CheckConstraint("status in ('connected','stale','disconnected')", name="ck_mt5_accounts_status"),
    )


class AccountConnection(Base):
    """History of connect/disconnect events (heartbeat monitor writes here)."""
    __tablename__ = "account_connections"
    id: Mapped[uuid.UUID] = _id()
    account_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("mt5_accounts.id", ondelete="CASCADE"), index=True)
    state: Mapped[str] = mapped_column(sa.String(16))
    reason: Mapped[str | None] = mapped_column(sa.String(200))
    terminal_id: Mapped[str | None] = mapped_column(sa.String(64))
    occurred_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    __table_args__ = (sa.CheckConstraint("state in ('connected','disconnected')", name="ck_account_connections_state"),)


class Trade(Base):
    """One row per position (open or closed). Built from deals."""
    __tablename__ = "trades"
    id: Mapped[uuid.UUID] = _id()
    account_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("mt5_accounts.id", ondelete="CASCADE"))
    ticket: Mapped[int] = mapped_column(sa.BigInteger)          # MT5 position id
    symbol: Mapped[str] = mapped_column(sa.String(32))
    side: Mapped[str] = mapped_column(sa.String(4))
    volume: Mapped[Decimal] = mapped_column(V)
    open_price: Mapped[Decimal] = mapped_column(P)
    close_price: Mapped[Decimal | None] = mapped_column(P)
    sl: Mapped[Decimal | None] = mapped_column(P)
    tp: Mapped[Decimal | None] = mapped_column(P)
    open_time: Mapped[datetime] = mapped_column(TS)
    close_time: Mapped[datetime | None] = mapped_column(TS)
    commission: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    swap: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    gross_profit: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    net_profit: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")  # gross + commission + swap
    magic: Mapped[int] = mapped_column(sa.BigInteger, default=0, server_default="0")
    comment: Mapped[str | None] = mapped_column(sa.String(255))
    status: Mapped[str] = mapped_column(sa.String(8), default="open", server_default="open")
    duration_seconds: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    __table_args__ = (
        sa.UniqueConstraint("account_id", "ticket", name="uq_trades_account_ticket"),
        sa.CheckConstraint("side in ('buy','sell')", name="ck_trades_side"),
        sa.CheckConstraint("status in ('open','closed')", name="ck_trades_status"),
        sa.Index("ix_trades_account_close_time", "account_id", "close_time"),
        sa.Index("ix_trades_account_symbol", "account_id", "symbol"),
    )


class Deal(Base):
    """Raw MT5 deals. Unique on (account, deal ticket) = the de-duplication key.
    Deposits, withdrawals and balance adjustments are deals with a non-trade kind,
    so they never count as trading profit."""
    __tablename__ = "deals"
    id: Mapped[uuid.UUID] = _id()
    account_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("mt5_accounts.id", ondelete="CASCADE"))
    deal_ticket: Mapped[int] = mapped_column(sa.BigInteger)
    order_ticket: Mapped[int | None] = mapped_column(sa.BigInteger)
    position_id: Mapped[int | None] = mapped_column(sa.BigInteger)
    kind: Mapped[str] = mapped_column(sa.String(16))       # buy, sell, balance, credit, charge, correction, bonus, other
    entry: Mapped[str | None] = mapped_column(sa.String(8))  # in, out, inout, out_by
    symbol: Mapped[str | None] = mapped_column(sa.String(32))
    volume: Mapped[Decimal] = mapped_column(V, default=0, server_default="0")
    price: Mapped[Decimal] = mapped_column(P, default=0, server_default="0")
    profit: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    commission: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    swap: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    magic: Mapped[int] = mapped_column(sa.BigInteger, default=0, server_default="0")
    comment: Mapped[str | None] = mapped_column(sa.String(255))
    sl: Mapped[Decimal] = mapped_column(P, default=0, server_default="0")
    tp: Mapped[Decimal] = mapped_column(P, default=0, server_default="0")
    time: Mapped[datetime] = mapped_column(TS)
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    __table_args__ = (
        sa.UniqueConstraint("account_id", "deal_ticket", name="uq_deals_account_deal_ticket"),
        sa.Index("ix_deals_account_time", "account_id", "time"),
        sa.Index("ix_deals_account_position", "account_id", "position_id"),
    )


class Position(Base):
    """Currently open positions and pending orders (live view)."""
    __tablename__ = "positions"
    id: Mapped[uuid.UUID] = _id()
    account_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("mt5_accounts.id", ondelete="CASCADE"))
    ticket: Mapped[int] = mapped_column(sa.BigInteger)
    kind: Mapped[str] = mapped_column(sa.String(16), default="position", server_default="position")
    order_type: Mapped[str | None] = mapped_column(sa.String(16))   # buy, sell, buy_limit, sell_stop, ...
    symbol: Mapped[str] = mapped_column(sa.String(32))
    side: Mapped[str] = mapped_column(sa.String(4))
    volume: Mapped[Decimal] = mapped_column(V)
    open_price: Mapped[Decimal] = mapped_column(P)
    current_price: Mapped[Decimal | None] = mapped_column(P)
    sl: Mapped[Decimal | None] = mapped_column(P)
    tp: Mapped[Decimal | None] = mapped_column(P)
    profit: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    swap: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    magic: Mapped[int] = mapped_column(sa.BigInteger, default=0, server_default="0")
    comment: Mapped[str | None] = mapped_column(sa.String(255))
    open_time: Mapped[datetime] = mapped_column(TS)
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    __table_args__ = (
        sa.UniqueConstraint("account_id", "ticket", "kind", name="uq_positions_account_ticket_kind"),
        sa.CheckConstraint("kind in ('position','pending')", name="ck_positions_kind"),
        sa.CheckConstraint("side in ('buy','sell')", name="ck_positions_side"),
    )


class DailyStat(Base):
    __tablename__ = "daily_stats"
    id: Mapped[uuid.UUID] = _id()
    account_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("mt5_accounts.id", ondelete="CASCADE"))
    stat_date: Mapped[date]                                   # local date in the user's timezone
    gross_profit: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    gross_loss: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    net_profit: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    commission: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    swap: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    trades: Mapped[int] = mapped_column(default=0, server_default="0")
    wins: Mapped[int] = mapped_column(default=0, server_default="0")
    losses: Mapped[int] = mapped_column(default=0, server_default="0")
    deposits: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    withdrawals: Mapped[Decimal] = mapped_column(M, default=0, server_default="0")
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    __table_args__ = (sa.UniqueConstraint("account_id", "stat_date", name="uq_daily_stats_account_date"),)


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("users.id", ondelete="CASCADE"))
    account_id: Mapped[uuid.UUID | None] = mapped_column(sa.ForeignKey("mt5_accounts.id", ondelete="SET NULL"))
    kind: Mapped[str] = mapped_column(sa.String(32))
    title: Mapped[str] = mapped_column(sa.String(160))
    body: Mapped[str] = mapped_column(sa.Text, default="", server_default="")
    read_at: Mapped[datetime | None] = mapped_column(TS)
    created_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    __table_args__ = (sa.Index("ix_notifications_user_created", "user_id", "created_at"),)


class RiskSettings(Base):
    __tablename__ = "risk_settings"
    id: Mapped[uuid.UUID] = _id()
    user_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("users.id", ondelete="CASCADE"), unique=True)
    daily_profit_target: Mapped[Decimal | None] = mapped_column(M)
    daily_max_loss: Mapped[Decimal | None] = mapped_column(M)
    max_drawdown_pct: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 2))
    risk_per_trade_pct: Mapped[Decimal | None] = mapped_column(sa.Numeric(5, 2))
    max_trades_per_day: Mapped[int | None]
    updated_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)


class SyncLog(Base):
    __tablename__ = "sync_logs"
    id: Mapped[uuid.UUID] = _id()
    account_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("mt5_accounts.id", ondelete="CASCADE"))
    started_at: Mapped[datetime] = mapped_column(TS, server_default=NOW)
    finished_at: Mapped[datetime | None] = mapped_column(TS)
    status: Mapped[str] = mapped_column(sa.String(12), default="running", server_default="running")
    deals_received: Mapped[int] = mapped_column(default=0, server_default="0")
    deals_inserted: Mapped[int] = mapped_column(default=0, server_default="0")
    error: Mapped[str | None] = mapped_column(sa.Text)
    __table_args__ = (
        sa.CheckConstraint("status in ('running','ok','error')", name="ck_sync_logs_status"),
        sa.Index("ix_sync_logs_account_started", "account_id", "started_at"),
    )


class AccountSnapshot(Base):
    __tablename__ = "account_snapshots"
    id: Mapped[uuid.UUID] = _id()
    account_id: Mapped[uuid.UUID] = mapped_column(sa.ForeignKey("mt5_accounts.id", ondelete="CASCADE"))
    taken_at: Mapped[datetime] = mapped_column(TS)
    balance: Mapped[Decimal] = mapped_column(M)
    equity: Mapped[Decimal] = mapped_column(M)
    __table_args__ = (sa.Index("ix_account_snapshots_account_taken", "account_id", "taken_at"),)

