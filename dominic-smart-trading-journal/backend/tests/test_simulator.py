import importlib.util
from datetime import datetime, timezone
from pathlib import Path

SIM_PATH = Path(__file__).resolve().parents[2] / "mt5-bridge" / "simulate.py"
SPEC = importlib.util.spec_from_file_location("mt5_simulator", SIM_PATH)
SIM = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(SIM)


def test_simulator_generates_valid_deals_and_positions():
    now = datetime(2026, 11, 20, 12, 0, tzinfo=timezone.utc)
    deals, positions, balance, equity = SIM.generate_history(days=7, trades_per_day=3, seed=7, now=now)

    assert len(deals) >= 3
    assert deals[0]["kind"] == "balance" and deals[0]["profit"] == 10_000.0
    tickets = [d["ticket"] for d in deals]
    assert len(tickets) == len(set(tickets))

    trade_deals = [d for d in deals if d["kind"] in ("buy", "sell")]
    assert len(trade_deals) > 0
    for d in trade_deals:
        assert d["entry"] in ("in", "out")
        assert d["volume"] > 0 and d["price"] > 0

    assert len(positions) == 1
    assert positions[0]["kind"] == "position"
    assert isinstance(balance, float) and isinstance(equity, float)
