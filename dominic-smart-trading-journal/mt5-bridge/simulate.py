"""Trading history & live position simulator for testing without an MT5 terminal.

Uses only the Python standard library.
Example:
  python mt5-bridge/simulate.py --api-url http://localhost:8000 --api-key dstj_... --login 123456
"""
import argparse
import json
import random
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

SYMBOLS = [
    ("EURUSD", 1.08500, 0.0025),
    ("GBPUSD", 1.27000, 0.0030),
    ("XAUUSD", 2340.00, 12.00),
    ("USDJPY", 152.500, 0.45),
]


def generate_history(
    days: int = 14,
    trades_per_day: int = 4,
    seed: int = 42,
    now: datetime | None = None,
) -> tuple[list[dict], list[dict], float, float]:
    """Builds realistic MT5 deals, open positions, balance and equity."""
    rng = random.Random(seed)
    now = (now or datetime.now(timezone.utc)).replace(microsecond=0)
    start_day = now - timedelta(days=days)
    start_ts = int(start_day.timestamp())

    ticket = 100_000
    pos_id = 50_000
    order_id = 200_000

    balance = 10_000.0
    deals: list[dict] = [
        {
            "ticket": ticket,
            "order": order_id,
            "position_id": 0,
            "kind": "balance",
            "entry": "",
            "symbol": "",
            "volume": 0.0,
            "price": 0.0,
            "profit": balance,
            "commission": 0.0,
            "swap": 0.0,
            "sl": 0.0,
            "tp": 0.0,
            "magic": 0,
            "comment": "Simulated initial deposit",
            "time": start_ts,
        }
    ]
    ticket += 1
    order_id += 1

    for day_offset in range(days):
        base_day = start_day + timedelta(days=day_offset)
        if base_day.weekday() >= 5:
            continue
        for _ in range(trades_per_day):
            sym, base_px, step = rng.choice(SYMBOLS)
            side = rng.choice(("buy", "sell"))
            out_kind = "sell" if side == "buy" else "buy"
            lots = rng.choice((0.05, 0.10, 0.20, 0.50))
            open_dt = base_day.replace(hour=rng.randint(6, 19), minute=rng.randint(0, 59), second=0)
            dur_min = rng.randint(15, 240)
            close_dt = min(open_dt + timedelta(minutes=dur_min), now - timedelta(minutes=5))
            if close_dt <= open_dt:
                continue

            entry_px = round(base_px + rng.uniform(-step, step), 5)
            win = rng.random() < 0.58
            move = rng.uniform(0.3 * step, 1.4 * step) * (1 if win else -0.8)
            signed_move = move if side == "buy" else -move
            exit_px = round(entry_px + signed_move, 5)
            sl = round(entry_px - step if side == "buy" else entry_px + step, 5)
            tp = round(entry_px + 1.5 * step if side == "buy" else entry_px - 1.5 * step, 5)

            gross = round((rng.uniform(25, 160) if win else -rng.uniform(20, 110)) * (lots / 0.1), 2)
            comm = round(-0.7 * lots * 10, 2)
            swap = round(rng.uniform(-0.8, 0.2), 2)
            balance = round(balance + gross + comm + swap, 2)

            deals.append({
                "ticket": ticket,
                "order": order_id,
                "position_id": pos_id,
                "kind": side,
                "entry": "in",
                "symbol": sym,
                "volume": lots,
                "price": entry_px,
                "profit": 0.0,
                "commission": comm,
                "swap": 0.0,
                "sl": sl,
                "tp": tp,
                "magic": 0,
                "comment": "sim",
                "time": int(open_dt.timestamp()),
            })
            ticket += 1
            order_id += 1

            deals.append({
                "ticket": ticket,
                "order": order_id,
                "position_id": pos_id,
                "kind": out_kind,
                "entry": "out",
                "symbol": sym,
                "volume": lots,
                "price": exit_px,
                "profit": gross,
                "commission": comm,
                "swap": swap,
                "sl": sl,
                "tp": tp,
                "magic": 0,
                "comment": "sim",
                "time": int(close_dt.timestamp()),
            })
            ticket += 1
            order_id += 1
            pos_id += 1

    # One open position for live-monitoring preview
    open_ts = int((now - timedelta(minutes=20)).timestamp())
    open_pos_id = pos_id
    deals.append({
        "ticket": ticket,
        "order": order_id,
        "position_id": open_pos_id,
        "kind": "buy",
        "entry": "in",
        "symbol": "XAUUSD",
        "volume": 0.10,
        "price": 2342.50,
        "profit": 0.0,
        "commission": -0.70,
        "swap": 0.0,
        "sl": 2330.00,
        "tp": 2365.00,
        "magic": 0,
        "comment": "sim-live",
        "time": open_ts,
    })
    floating = round(rng.uniform(-18.0, 35.0), 2)
    balance = round(balance - 0.70, 2)
    equity = round(balance + floating, 2)
    positions = [
        {
            "ticket": open_pos_id,
            "kind": "position",
            "order_type": "buy",
            "symbol": "XAUUSD",
            "side": "buy",
            "volume": 0.10,
            "open_price": 2342.50,
            "current_price": round(2342.50 + floating / 10, 2),
            "sl": 2330.00,
            "tp": 2365.00,
            "profit": floating,
            "swap": 0.0,
            "magic": 0,
            "comment": "sim-live",
            "time": open_ts,
        }
    ]
    return deals, positions, balance, equity


def _request(method: str, url: str, api_key: str, payload: dict | None = None) -> dict:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Content-Type": "application/json",
            "X-API-Key": api_key,
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def run_once(
    api_url: str,
    api_key: str,
    login: int,
    server: str = "Exness-MT5Trial",
    days: int = 14,
    seed: int = 42,
) -> dict:
    base = api_url.rstrip("/")
    deals, positions, balance, equity = generate_history(days=days, seed=seed)
    hb = _request(
        "POST",
        f"{base}/bridge/heartbeat",
        api_key,
        {
            "login": login,
            "server": server,
            "terminal_id": "sim-terminal-1",
            "currency": "USD",
            "leverage": 500,
            "balance": balance,
            "equity": equity,
            "terminal_connected": True,
        },
    )
    state = _request("GET", f"{base}/bridge/sync-state", api_key)
    backfill = state.get("last_deal_time", 0) == 0
    sync_res = {}
    for i in range(0, len(deals), 200):
        chunk = deals[i:i + 200]
        is_last = i + 200 >= len(deals)
        body: dict = {"deals": chunk, "backfill": backfill}
        if is_last:
            body["positions"] = positions
        sync_res = _request("POST", f"{base}/bridge/sync", api_key, body)
    return {"heartbeat": hb, "sync": sync_res, "deals": len(deals)}


def main() -> None:
    p = argparse.ArgumentParser(description="Simulate MT5 bridge heartbeats and deals.")
    p.add_argument("--api-url", default="http://localhost:8000")
    p.add_argument("--api-key", required=True)
    p.add_argument("--login", type=int, required=True)
    p.add_argument("--server", default="Exness-MT5Trial")
    p.add_argument("--days", type=int, default=14)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--loop", type=int, default=0, help="Repeat every N seconds (0 = run once)")
    args = p.parse_args()

    while True:
        res = run_once(args.api_url, args.api_key, args.login, args.server, args.days, args.seed)
        print(json.dumps(res))
        if args.loop <= 0:
            break
        time.sleep(max(5, args.loop))


if __name__ == "__main__":
    main()
