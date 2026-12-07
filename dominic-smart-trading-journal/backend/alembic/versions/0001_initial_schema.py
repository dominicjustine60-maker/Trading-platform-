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
