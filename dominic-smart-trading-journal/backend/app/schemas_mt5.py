import uuid
from datetime import datetime

from pydantic import BaseModel, Field


class BrokerOut(BaseModel):
    id: int
    name: str
    model_config = {"from_attributes": True}


class AccountIn(BaseModel):
    """No broker password is ever asked for or stored. Only the account number and server name."""
    display_name: str = Field(min_length=1, max_length=120)
    broker_id: int
    login: int = Field(gt=0)
    server: str = Field(min_length=1, max_length=120)


class AccountPatch(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=120)
    broker_id: int | None = None
    server: str | None = Field(default=None, min_length=1, max_length=120)


class AccountOut(BaseModel):
    id: uuid.UUID
    display_name: str
    broker_id: int
    broker_name: str
    login: int
    server: str
    currency: str | None
    leverage: int | None
    is_enabled: bool
    status: str                      # connected | stale | disconnected (computed from the last heartbeat)
    last_heartbeat_at: datetime | None
    terminal_id: str | None
    balance: float
    equity: float
    api_key_prefix: str
    created_at: datetime | None


class AccountCreated(AccountOut):
    api_key: str                     # shown once, never again


class ConnectionEventOut(BaseModel):
    state: str
    reason: str | None
    terminal_id: str | None
    occurred_at: datetime
    model_config = {"from_attributes": True}


class HeartbeatIn(BaseModel):
    login: int
    server: str = ""
    terminal_id: str | None = Field(default=None, max_length=64)
    currency: str | None = Field(default=None, max_length=8)
    leverage: int | None = Field(default=None, ge=0, le=100000)
    balance: float
    equity: float
    terminal_connected: bool = True   # is the MT5 terminal connected to the broker's trade server?


class HeartbeatOut(BaseModel):
    ok: bool = True
    server_time: datetime
