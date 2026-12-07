"""Optional Python bridge for a VPS that runs several MT5 terminals (Windows only).
Use this OR the Expert Advisor, not both for the same account.

For each account in config.json it attaches to that terminal, reads balance and equity,
and posts a heartbeat. If a terminal cannot be reached, no heartbeat is sent, and the
backend then shows the account as disconnected. It never trades and never needs a password.
"""
import json
import logging
import sys
import time

import MetaTrader5 as mt5
import requests

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("bridge")


def read_terminal(path: str) -> dict | None:
    if not mt5.initialize(path=path):
        log.error("cannot attach to terminal %s: %s", path, mt5.last_error())
        return None
    try:
        info, term = mt5.account_info(), mt5.terminal_info()
        if info is None or term is None:
            log.error("terminal %s returned no account info", path)
            return None
        return {"login": info.login, "server": info.server, "currency": info.currency,
                "leverage": info.leverage, "balance": info.balance, "equity": info.equity,
                "terminal_connected": bool(term.connected)}
    finally:
        mt5.shutdown()


def main(config_path: str) -> None:
    cfg = json.load(open(config_path))
    api = cfg["api_url"].rstrip("/")
    interval = max(5, int(cfg.get("interval_seconds", 30)))
    while True:
        for acc in cfg["accounts"]:
            data = read_terminal(acc["terminal_path"])
            if data is None:
                continue  # no heartbeat -> the journal will mark this account disconnected
            data["terminal_id"] = acc["name"]
            try:
                r = requests.post(f"{api}/bridge/heartbeat", json=data,
                                  headers={"X-API-Key": acc["api_key"]}, timeout=10)
                if r.status_code != 200:
                    log.error("%s: server said %s %s", acc["name"], r.status_code, r.text)
            except requests.RequestException as e:
                log.error("%s: cannot reach server: %s", acc["name"], e)
        time.sleep(interval)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "config.json")
