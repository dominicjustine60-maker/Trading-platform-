import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class DealIn(BaseModel):
    """One MT5 deal. `time` is epoch seconds in UTC (the bridge converts from broker server time)."""
    ticket: int
    order: int | None = None
    position_id: int | None = None
    kind: str = Field(max_length=16)          # buy, sell, balance, credit, charge, correction, bonus, other
    entry: str | None = Field(default=None, max_length=8)   # in, out, inout, out_by
    symbol: str | None = Field(default=None, max_length=32)
    volume: float = 0
    price: float = 0
    profit: float = 0
    commission: float = 0
    swap: float = 0
    sl: float = 0
    tp: float = 0
    magic: int = 0
    comment: str | None = Field(default=None, max_length=255)
    time: int


class PositionIn(BaseModel):
    ticket: int                                # MT5 position identifier (matches deal.position_id)
    kind: Literal["position", "pending"] = "position"
    order_type: str | None = Field(default=None, max_length=16)
    symbol: str = Field(max_length=32)
    side: Literal["buy", "sell"]
    volume: float
    open_price: float
    current_price: float | None = None
    sl: float = 0
    tp: float = 0
    profit: float = 0
    swap: float = 0
    magic: int = 0
    comment: str | None = Field(default=None, max_length=255)
    time: int


class SyncIn(BaseModel):
    deals: list[DealIn] = Field(default_factory=list, max_length=500)
    positions: list[PositionIn] | None = Field(default=None, max_length=1000)  # None = leave the live snapshot alone
    backfill: bool = False                     # True while loading old history: no notifications


class SyncOut(BaseModel):
    ok: bool = True
    deals_received: int
    deals_inserted: int
    trades_updated: int


class SyncStateOut(BaseModel):
    last_deal_time: int                        # epoch seconds UTC, 0 = nothing stored yet
    deal_count: int


class TradeOut(BaseModel):
    id: uuid.UUID
    account_id: uuid.UUID
    account_name: str
    broker_name: str
    ticket: int
    symbol: str
    side: str
    volume: float
    open_price: float
    close_price: float | None
    sl: float | None
    tp: float | None
    open_time: datetime
    close_time: datetime | None
    duration_seconds: int | None
    gross_profit: float
    commission: float
    swap: float
    net_profit: float
    magic: int
    comment: str | None
    status: str


class TradePage(BaseModel):
    items: list[TradeOut]
    total: int
    page: int
    page_size: int
    net_profit_total: float


class PositionOut(BaseModel):
    id: uuid.UUID
    account_id: uuid.UUID
    account_name: str
    ticket: int
    kind: str
    order_type: str | None
    symbol: str
    side: str
    volume: float
    open_price: float
    current_price: float | None
    sl: float | None
    tp: float | None
    profit: float
    swap: float
    magic: int
    comment: str | None
    open_time: datetime


class PositionsOut(BaseModel):
    items: list[PositionOut]
    position_count: int
    pending_count: int
    floating_profit: float


class SyncLogOut(BaseModel):
    account_id: uuid.UUID
    started_at: datetime
    finished_at: datetime | None
    status: str
    deals_received: int
    deals_inserted: int
    error: str | None
