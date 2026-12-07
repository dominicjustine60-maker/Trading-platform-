# Dominic Smart Trading Journal - Code, Part 1 of 2 (Root + Backend)

Create the folder `dominic-smart-trading-journal`. Inside it make `backend` and `frontend`. For each file below: create it at the path shown, then paste the code.

**Also create these EMPTY files (no content):**

- `backend/app/__init__.py`
- `backend/app/routers/__init__.py`
- `backend/tests/__init__.py`

---

## `README.md`

````md
# Dominic Smart Trading Journal

Multi-account MT5 trading journal, built in stages.

- Stage 1 (done): frontend shell, dark theme, navigation, dashboard on DEMO DATA
- Stage 2 (done): FastAPI backend, PostgreSQL schema + Alembic migration, real registration/login/reset/profile
- Stages 3-8: MT5 connections + bridge, sync, analytics, risk/notifications/reports, testing, deployment

## Run it locally
    # 1. Database
    docker compose up -d db

    # 2. Backend
    cd backend
    python -m venv .venv && source .venv/bin/activate
    pip install -r requirements.txt
    cp .env.example .env        # then set JWT_SECRET
    alembic upgrade head
    uvicorn app.main:app --reload     # http://localhost:8000/docs
    pytest                            # auth tests (use SQLite, no database needed)

    # 3. Frontend
    cd ../frontend
    cp .env.example .env
    npm install && npm run dev        # http://localhost:5173

Password reset emails are not sent yet. In development the reset link is printed in the backend log.
````

## `docker-compose.yml`

````yaml
# Local PostgreSQL only. Run: docker compose up -d db
services:
  db:
    image: postgres:16
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: dstj
    ports: ["5432:5432"]
    volumes: ["dstj_data:/var/lib/postgresql/data"]
volumes:
  dstj_data:
````

## `backend/.env.example`

````text
# Copy to .env and fill in. Never commit .env.
DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/dstj
# Generate with: python -c "import secrets; print(secrets.token_urlsafe(48))"
JWT_SECRET=change-me-to-a-long-random-string-at-least-32-chars
JWT_EXPIRE_MINUTES=720
CORS_ORIGINS=http://localhost:5173
FRONTEND_URL=http://localhost:5173
RESET_TOKEN_MINUTES=30
DEFAULT_TIMEZONE=Africa/Dar_es_Salaam
````

## `backend/alembic/env.py`

````python
from alembic import context
from sqlalchemy import create_engine

from app import models  # noqa: F401  (registers tables)
from app.config import settings
from app.db import Base

target_metadata = Base.metadata


def run_migrations_online():
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        context.configure(connection=conn, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


run_migrations_online()
````

## `backend/alembic/script.py.mako`

````text
"""${message}

Revision ID: ${up_revision}
Revises: ${down_revision | comma,n}
"""
from alembic import op
import sqlalchemy as sa

revision = ${repr(up_revision)}
down_revision = ${repr(down_revision)}
branch_labels = None
depends_on = None


def upgrade() -> None:
    ${upgrades if upgrades else "pass"}


def downgrade() -> None:
    ${downgrades if downgrades else "pass"}
````

## `backend/alembic/versions/0001_initial_schema.py`

````python
"""initial schema (all 11 tables + password reset tokens)

Revision ID: 0001
Revises:
"""
import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

TS = sa.DateTime(timezone=True)
M = sa.Numeric(18, 2)
P = sa.Numeric(18, 5)
V = sa.Numeric(12, 2)
NOW = sa.text("now()")
ZERO = sa.text("0")


def pk():
    return sa.Column("id", sa.Uuid, primary_key=True, server_default=sa.text("gen_random_uuid()"))


def fk(name, target, ondelete="CASCADE", nullable=False):
    return sa.Column(name, sa.Uuid, sa.ForeignKey(target, ondelete=ondelete), nullable=nullable)


def created():
    return sa.Column("created_at", TS, nullable=False, server_default=NOW)


def money(name):
    return sa.Column(name, M, nullable=False, server_default=ZERO)


def upgrade() -> None:
    op.create_table("users", pk(),
        sa.Column("email", sa.String(320), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("password_hash", sa.String(100), nullable=False),
        sa.Column("role", sa.String(16), nullable=False, server_default="user"),
        sa.Column("timezone", sa.String(64), nullable=False, server_default="Africa/Dar_es_Salaam"),
        sa.Column("is_active", sa.Boolean, nullable=False, server_default=sa.true()),
        created(),
        sa.CheckConstraint("role in ('user','admin')", name="ck_users_role"))
    op.create_index("ix_users_email", "users", ["email"], unique=True)

    op.create_table("password_reset_tokens", pk(), fk("user_id", "users.id"),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", TS, nullable=False), sa.Column("used_at", TS), created())
    op.create_index("ix_password_reset_tokens_user_id", "password_reset_tokens", ["user_id"])

    brokers = op.create_table("brokers",
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("name", sa.String(80), nullable=False, unique=True))
    op.bulk_insert(brokers, [{"name": n} for n in ("Exness", "HFM", "Deriv", "JustMarkets", "Other MT5 broker")])

    op.create_table("mt5_accounts", pk(), fk("user_id", "users.id"),
        sa.Column("broker_id", sa.Integer, sa.ForeignKey("brokers.id"), nullable=False),
        sa.Column("display_name", sa.String(120), nullable=False),
        sa.Column("login", sa.BigInteger, nullable=False),
        sa.Column("server", sa.String(120), nullable=False),
        sa.Column("currency", sa.String(8)), sa.Column("leverage", sa.Integer),
        sa.Column("api_key_hash", sa.String(64), nullable=False),
        sa.Column("api_key_prefix", sa.String(12), nullable=False),
        sa.Column("is_enabled", sa.Boolean, nullable=False, server_default=sa.true()),
        sa.Column("status", sa.String(16), nullable=False, server_default="disconnected"),
        sa.Column("terminal_id", sa.String(64)), sa.Column("last_heartbeat_at", TS),
        money("balance"), money("equity"), created(),
        sa.UniqueConstraint("user_id", "login", "server", name="uq_mt5_accounts_user_login_server"),
        sa.CheckConstraint("status in ('connected','stale','disconnected')", name="ck_mt5_accounts_status"))
    op.create_index("ix_mt5_accounts_user_id", "mt5_accounts", ["user_id"])

    op.create_table("account_connections", pk(), fk("account_id", "mt5_accounts.id"),
        sa.Column("state", sa.String(16), nullable=False), sa.Column("reason", sa.String(200)),
        sa.Column("terminal_id", sa.String(64)),
        sa.Column("occurred_at", TS, nullable=False, server_default=NOW),
        sa.CheckConstraint("state in ('connected','disconnected')", name="ck_account_connections_state"))
    op.create_index("ix_account_connections_account_id", "account_connections", ["account_id"])

    op.create_table("trades", pk(), fk("account_id", "mt5_accounts.id"),
        sa.Column("ticket", sa.BigInteger, nullable=False),
        sa.Column("symbol", sa.String(32), nullable=False), sa.Column("side", sa.String(4), nullable=False),
        sa.Column("volume", V, nullable=False), sa.Column("open_price", P, nullable=False),
        sa.Column("close_price", P), sa.Column("sl", P), sa.Column("tp", P),
        sa.Column("open_time", TS, nullable=False), sa.Column("close_time", TS),
        money("commission"), money("swap"), money("gross_profit"), money("net_profit"),
        sa.Column("magic", sa.BigInteger, nullable=False, server_default=ZERO),
        sa.Column("comment", sa.String(255)),
        sa.Column("status", sa.String(8), nullable=False, server_default="open"),
        created(), sa.Column("updated_at", TS, nullable=False, server_default=NOW),
        sa.UniqueConstraint("account_id", "ticket", name="uq_trades_account_ticket"),
        sa.CheckConstraint("side in ('buy','sell')", name="ck_trades_side"),
        sa.CheckConstraint("status in ('open','closed')", name="ck_trades_status"))
    op.create_index("ix_trades_account_close_time", "trades", ["account_id", "close_time"])
    op.create_index("ix_trades_account_symbol", "trades", ["account_id", "symbol"])

    op.create_table("deals", pk(), fk("account_id", "mt5_accounts.id"),
        sa.Column("deal_ticket", sa.BigInteger, nullable=False),
        sa.Column("order_ticket", sa.BigInteger), sa.Column("position_id", sa.BigInteger),
        sa.Column("kind", sa.String(16), nullable=False), sa.Column("entry", sa.String(8)),
        sa.Column("symbol", sa.String(32)),
        sa.Column("volume", V, nullable=False, server_default=ZERO),
        sa.Column("price", P, nullable=False, server_default=ZERO),
        money("profit"), money("commission"), money("swap"),
        sa.Column("magic", sa.BigInteger, nullable=False, server_default=ZERO),
        sa.Column("comment", sa.String(255)), sa.Column("time", TS, nullable=False), created(),
        sa.UniqueConstraint("account_id", "deal_ticket", name="uq_deals_account_deal_ticket"))
    op.create_index("ix_deals_account_time", "deals", ["account_id", "time"])
    op.create_index("ix_deals_account_position", "deals", ["account_id", "position_id"])

    op.create_table("positions", pk(), fk("account_id", "mt5_accounts.id"),
        sa.Column("ticket", sa.BigInteger, nullable=False),
        sa.Column("kind", sa.String(16), nullable=False, server_default="position"),
        sa.Column("order_type", sa.String(16)),
        sa.Column("symbol", sa.String(32), nullable=False), sa.Column("side", sa.String(4), nullable=False),
        sa.Column("volume", V, nullable=False), sa.Column("open_price", P, nullable=False),
        sa.Column("current_price", P), sa.Column("sl", P), sa.Column("tp", P),
        money("profit"), money("swap"),
        sa.Column("magic", sa.BigInteger, nullable=False, server_default=ZERO),
        sa.Column("comment", sa.String(255)), sa.Column("open_time", TS, nullable=False),
        sa.Column("updated_at", TS, nullable=False, server_default=NOW),
        sa.UniqueConstraint("account_id", "ticket", "kind", name="uq_positions_account_ticket_kind"),
        sa.CheckConstraint("kind in ('position','pending')", name="ck_positions_kind"),
        sa.CheckConstraint("side in ('buy','sell')", name="ck_positions_side"))

    op.create_table("daily_stats", pk(), fk("account_id", "mt5_accounts.id"),
        sa.Column("stat_date", sa.Date, nullable=False),
        money("gross_profit"), money("gross_loss"), money("net_profit"), money("commission"), money("swap"),
        sa.Column("trades", sa.Integer, nullable=False, server_default=ZERO),
        sa.Column("wins", sa.Integer, nullable=False, server_default=ZERO),
        sa.Column("losses", sa.Integer, nullable=False, server_default=ZERO),
        money("deposits"), money("withdrawals"),
        sa.Column("updated_at", TS, nullable=False, server_default=NOW),
        sa.UniqueConstraint("account_id", "stat_date", name="uq_daily_stats_account_date"))

    op.create_table("notifications", pk(), fk("user_id", "users.id"),
        fk("account_id", "mt5_accounts.id", ondelete="SET NULL", nullable=True),
        sa.Column("kind", sa.String(32), nullable=False), sa.Column("title", sa.String(160), nullable=False),
        sa.Column("body", sa.Text, nullable=False, server_default=""),
        sa.Column("read_at", TS), created())
    op.create_index("ix_notifications_user_created", "notifications", ["user_id", "created_at"])

    op.create_table("risk_settings", pk(), fk("user_id", "users.id"),
        sa.Column("daily_profit_target", M), sa.Column("daily_max_loss", M),
        sa.Column("max_drawdown_pct", sa.Numeric(5, 2)), sa.Column("risk_per_trade_pct", sa.Numeric(5, 2)),
        sa.Column("max_trades_per_day", sa.Integer),
        sa.Column("updated_at", TS, nullable=False, server_default=NOW),
        sa.UniqueConstraint("user_id", name="uq_risk_settings_user_id"))

    op.create_table("sync_logs", pk(), fk("account_id", "mt5_accounts.id"),
        sa.Column("started_at", TS, nullable=False, server_default=NOW), sa.Column("finished_at", TS),
        sa.Column("status", sa.String(12), nullable=False, server_default="running"),
        sa.Column("deals_received", sa.Integer, nullable=False, server_default=ZERO),
        sa.Column("deals_inserted", sa.Integer, nullable=False, server_default=ZERO),
        sa.Column("error", sa.Text),
        sa.CheckConstraint("status in ('running','ok','error')", name="ck_sync_logs_status"))
    op.create_index("ix_sync_logs_account_started", "sync_logs", ["account_id", "started_at"])


def downgrade() -> None:
    for t in ("sync_logs", "risk_settings", "notifications", "daily_stats", "positions", "deals", "trades",
              "account_connections", "mt5_accounts", "brokers", "password_reset_tokens", "users"):
        op.drop_table(t)
````

## `backend/alembic.ini`

````ini
[alembic]
script_location = alembic
prepend_sys_path = .

[loggers]
keys = root
[handlers]
keys = console
[formatters]
keys = generic
[logger_root]
level = WARN
handlers = console
[handler_console]
class = StreamHandler
args = (sys.stderr,)
formatter = generic
[formatter_generic]
format = %(levelname)-5.5s [%(name)s] %(message)s
````

## `backend/app/config.py`

````python
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/dstj"
    jwt_secret: str
    jwt_expire_minutes: int = 720
    cors_origins: str = "http://localhost:5173"
    frontend_url: str = "http://localhost:5173"
    reset_token_minutes: int = 30
    default_timezone: str = "Africa/Dar_es_Salaam"

    @field_validator("jwt_secret")
    @classmethod
    def _strong_secret(cls, v: str) -> str:
        if len(v) < 32:
            raise ValueError("JWT_SECRET must be at least 32 characters")
        return v


settings = Settings()
````

## `backend/app/db.py`

````python
from sqlalchemy import MetaData, create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from .config import settings

engine = create_engine(settings.database_url, pool_pre_ping=True)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    metadata = MetaData()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
````

## `backend/app/deps.py`

````python
import uuid

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from .db import get_db
from .models import User
from .security import decode_access_token

bearer = HTTPBearer(auto_error=False)


def current_user(creds: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)) -> User:
    err = HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})
    if creds is None:
        raise err
    try:
        data = decode_access_token(creds.credentials)
        user = db.get(User, uuid.UUID(data["sub"]))
    except (jwt.PyJWTError, ValueError, KeyError):
        raise err
    if user is None or not user.is_active:
        raise err
    return user


def require_role(*roles: str):
    def check(user: User = Depends(current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Not allowed")
        return user
    return check
````

## `backend/app/mailer.py`

````python
import logging

log = logging.getLogger("dstj.mail")


def send_reset_link(email: str, link: str) -> None:
    """No email provider is wired up yet. In development the link is written to the server log.
    Replace this body with SMTP or a provider API (Resend, SES, Mailgun) before going live."""
    log.warning("Password reset link for %s: %s", email, link)
````

## `backend/app/main.py`

````python
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .routers import auth

app = FastAPI(title="Dominic Smart Trading Journal API", version="0.2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(auth.router)


@app.get("/health")
def health():
    return {"status": "ok"}
````

## `backend/app/models.py`

````python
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
````

## `backend/app/routers/auth.py`

````python
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import mailer
from ..config import settings
from ..db import get_db
from ..deps import current_user
from ..models import PasswordResetToken, RiskSettings, User
from ..schemas import (ChangePasswordIn, ForgotIn, LoginIn, Message, ProfileIn, RegisterIn,
                       ResetIn, TokenOut, UserOut)
from ..security import (create_access_token, hash_password, hash_token, new_secret_token,
                        verify_password)

router = APIRouter(prefix="/auth", tags=["auth"])

# Simple in-memory brake on repeated failed logins (per process). Use Redis if you run several workers.
_FAILS: dict[str, list[float]] = {}
_MAX_FAILS, _WINDOW = 5, 15 * 60


def _blocked(key: str) -> bool:
    now = time.time()
    _FAILS[key] = [t for t in _FAILS.get(key, []) if now - t < _WINDOW]
    return len(_FAILS[key]) >= _MAX_FAILS


def _token_out(user: User) -> TokenOut:
    return TokenOut(access_token=create_access_token(str(user.id), user.role), user=UserOut.model_validate(user))


@router.post("/register", response_model=TokenOut, status_code=201)
def register(body: RegisterIn, db: Session = Depends(get_db)):
    email = body.email.lower()
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(status.HTTP_409_CONFLICT, "An account with this email already exists")
    user = User(email=email, name=body.name.strip(), password_hash=hash_password(body.password),
                timezone=settings.default_timezone)
    db.add(user)
    db.flush()
    db.add(RiskSettings(user_id=user.id))
    db.commit()
    return _token_out(user)


@router.post("/login", response_model=TokenOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    email = body.email.lower()
    key = f"{request.client.host if request.client else '-'}|{email}"
    if _blocked(key):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many failed attempts. Try again in 15 minutes.")
    user = db.scalar(select(User).where(User.email == email))
    if not verify_password(body.password, user.password_hash if user else None) or not user.is_active:
        _FAILS.setdefault(key, []).append(time.time())
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong email or password")
    _FAILS.pop(key, None)
    return _token_out(user)


@router.post("/logout", response_model=Message)
def logout(_: User = Depends(current_user)):
    # Tokens are stateless; the client deletes its copy. Tokens expire on their own.
    return Message(message="Logged out")


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(current_user)):
    return user


@router.patch("/me", response_model=UserOut)
def update_me(body: ProfileIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if body.name is not None:
        user.name = body.name.strip()
    if body.timezone is not None:
        user.timezone = body.timezone
    db.commit()
    return user


@router.post("/change-password", response_model=Message)
def change_password(body: ChangePasswordIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Current password is wrong")
    user.password_hash = hash_password(body.new_password)
    db.commit()
    return Message(message="Password changed")


@router.post("/forgot-password", response_model=Message)
def forgot_password(body: ForgotIn, db: Session = Depends(get_db)):
    reply = Message(message="If that email is registered, a reset link has been sent.")
    user = db.scalar(select(User).where(User.email == body.email.lower()))
    if user and user.is_active:
        raw, hashed = new_secret_token()
        db.add(PasswordResetToken(user_id=user.id, token_hash=hashed,
                                  expires_at=datetime.now(timezone.utc) + timedelta(minutes=settings.reset_token_minutes)))
        db.commit()
        mailer.send_reset_link(user.email, f"{settings.frontend_url}/login?reset_token={raw}")
    return reply  # same answer whether or not the email exists


@router.post("/reset-password", response_model=Message)
def reset_password(body: ResetIn, db: Session = Depends(get_db)):
    row = db.scalar(select(PasswordResetToken).where(PasswordResetToken.token_hash == hash_token(body.token)))
    now = datetime.now(timezone.utc)
    expires = row.expires_at if row else None
    if expires is not None and expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if row is None or row.used_at is not None or expires < now:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This reset link is invalid or has expired")
    user = db.get(User, row.user_id)
    user.password_hash = hash_password(body.password)
    row.used_at = now
    db.commit()
    return Message(message="Password updated. You can log in now.")
````

## `backend/app/schemas.py`

````python
import uuid
from zoneinfo import ZoneInfo, available_timezones

from pydantic import BaseModel, EmailStr, Field, field_validator


def _check_password(v: str) -> str:
    if len(v) < 8:
        raise ValueError("Password must be at least 8 characters")
    if len(v.encode()) > 72:
        raise ValueError("Password must be at most 72 bytes")
    return v


class RegisterIn(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=120)
    password: str

    _pw = field_validator("password")(_check_password)


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class ForgotIn(BaseModel):
    email: EmailStr


class ResetIn(BaseModel):
    token: str
    password: str
    _pw = field_validator("password")(_check_password)


class ChangePasswordIn(BaseModel):
    current_password: str
    new_password: str
    _pw = field_validator("new_password")(_check_password)


class ProfileIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    timezone: str | None = None

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v):
        if v is not None and v not in available_timezones():
            raise ValueError("Unknown timezone")
        return v


class UserOut(BaseModel):
    id: uuid.UUID
    email: EmailStr
    name: str
    role: str
    timezone: str
    model_config = {"from_attributes": True}


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class Message(BaseModel):
    message: str
````

## `backend/app/security.py`

````python
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt

from .config import settings

_DUMMY_HASH = bcrypt.hashpw(b"dummy-password", bcrypt.gensalt(12)).decode()


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(12)).decode()


def verify_password(password: str, hashed: str | None) -> bool:
    """Always does one bcrypt check, so unknown emails take as long as wrong passwords."""
    try:
        ok = bcrypt.checkpw(password.encode(), (hashed or _DUMMY_HASH).encode())
    except ValueError:
        return False
    return ok and hashed is not None


def create_access_token(user_id: str, role: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {"sub": user_id, "role": role, "iat": now,
               "exp": now + timedelta(minutes=settings.jwt_expire_minutes)}
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def decode_access_token(token: str) -> dict:
    return jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])


def new_secret_token() -> tuple[str, str]:
    """Returns (raw token for the user, sha256 hash to store)."""
    raw = secrets.token_urlsafe(32)
    return raw, hash_token(raw)


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()
````

## `backend/pytest.ini`

````ini
[pytest]
testpaths = tests
````

## `backend/requirements.txt`

````text
fastapi==0.115.0
uvicorn[standard]==0.30.6
SQLAlchemy==2.0.34
psycopg[binary]==3.2.1
alembic==1.13.2
pydantic[email]==2.9.2
pydantic-settings==2.5.2
bcrypt==4.2.0
PyJWT==2.9.0
pytest==8.3.3
httpx==0.27.2
````

## `backend/tests/conftest.py`

````python
import os

os.environ.setdefault("JWT_SECRET", "test-secret-test-secret-test-secret-123456")
os.environ["DATABASE_URL"] = "sqlite://"

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import models  # noqa: F401
from app.db import Base, get_db
from app.main import app


@pytest.fixture()
def client():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(engine, expire_on_commit=False)

    def override():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    yield TestClient(app)
    app.dependency_overrides.clear()
````

## `backend/tests/test_auth.py`

````python
from app.routers import auth as auth_router

U = {"email": "Dom@Example.com", "name": "Dom", "password": "correct-horse-1"}


def register(c):
    return c.post("/auth/register", json=U)


def test_register_login_me(client):
    r = register(client)
    assert r.status_code == 201 and r.json()["user"]["email"] == "dom@example.com"
    r = client.post("/auth/login", json={"email": "dom@example.com", "password": U["password"]})
    token = r.json()["access_token"]
    me = client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200 and me.json()["timezone"] == "Africa/Dar_es_Salaam"


def test_duplicate_email_rejected(client):
    register(client)
    assert register(client).status_code == 409


def test_wrong_password_and_unknown_email_same_error(client):
    register(client)
    a = client.post("/auth/login", json={"email": "dom@example.com", "password": "nope-nope-nope"})
    b = client.post("/auth/login", json={"email": "who@example.com", "password": "nope-nope-nope"})
    assert a.status_code == b.status_code == 401 and a.json() == b.json()


def test_protected_route_needs_token(client):
    assert client.get("/auth/me").status_code == 401
    assert client.get("/auth/me", headers={"Authorization": "Bearer garbage"}).status_code == 401


def test_short_password_rejected(client):
    r = client.post("/auth/register", json={**U, "password": "short"})
    assert r.status_code == 422


def test_change_password(client):
    token = register(client).json()["access_token"]
    h = {"Authorization": f"Bearer {token}"}
    bad = client.post("/auth/change-password", headers=h, json={"current_password": "x" * 9, "new_password": "brand-new-pass"})
    assert bad.status_code == 400
    ok = client.post("/auth/change-password", headers=h, json={"current_password": U["password"], "new_password": "brand-new-pass"})
    assert ok.status_code == 200
    assert client.post("/auth/login", json={"email": "dom@example.com", "password": "brand-new-pass"}).status_code == 200


def test_reset_flow_single_use(client, monkeypatch):
    register(client)
    sent = {}
    monkeypatch.setattr(auth_router.mailer, "send_reset_link", lambda email, link: sent.update(link=link))
    r = client.post("/auth/forgot-password", json={"email": "dom@example.com"})
    assert r.status_code == 200
    token = sent["link"].split("reset_token=")[1]
    ok = client.post("/auth/reset-password", json={"token": token, "password": "after-reset-1"})
    assert ok.status_code == 200
    again = client.post("/auth/reset-password", json={"token": token, "password": "after-reset-2"})
    assert again.status_code == 400
    assert client.post("/auth/login", json={"email": "dom@example.com", "password": "after-reset-1"}).status_code == 200


def test_forgot_password_does_not_reveal_unknown_email(client):
    r = client.post("/auth/forgot-password", json={"email": "ghost@example.com"})
    assert r.status_code == 200
````

