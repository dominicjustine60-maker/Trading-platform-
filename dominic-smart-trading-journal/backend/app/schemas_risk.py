from pydantic import BaseModel, Field


class RiskIn(BaseModel):
    """Every field is optional. null (or missing) means 'no limit'."""
    daily_profit_target: float | None = Field(default=None, gt=0, le=1e12)
    daily_max_loss: float | None = Field(default=None, gt=0, le=1e12)
    max_drawdown_pct: float | None = Field(default=None, gt=0, le=100)
    risk_per_trade_pct: float | None = Field(default=None, gt=0, le=100)
    max_trades_per_day: int | None = Field(default=None, ge=1, le=10000)


class RiskOut(RiskIn):
    pass
