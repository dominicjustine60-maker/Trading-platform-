"""Report helpers using only the standard library."""
import csv
import io

FORMULA_START = ("=", "+", "-", "@", "\t", "\r")

TRADE_COLUMNS = [
    ("Account", "account_name"), ("Broker", "broker_name"), ("Ticket", "ticket"), ("Symbol", "symbol"),
    ("Type", "side"), ("Lots", "volume"), ("Entry price", "open_price"), ("Exit price", "close_price"),
    ("Stop loss", "sl"), ("Take profit", "tp"), ("Opened", "open_time"), ("Closed", "close_time"),
    ("Duration", "duration"), ("Gross P/L", "gross_profit"), ("Commission", "commission"), ("Swap", "swap"),
    ("Net P/L", "net_profit"), ("Magic", "magic"), ("Comment", "comment"), ("Status", "status"),
]


def safe_cell(v):
    """Stops spreadsheet formula injection: text that starts with = + - @ gets a leading apostrophe."""
    if isinstance(v, str) and v.startswith(FORMULA_START):
        return "'" + v
    return v


def fmt_duration(sec) -> str:
    if sec is None:
        return ""
    sec = int(sec)
    return f"{sec // 3600}:{(sec % 3600) // 60:02d}:{sec % 60:02d}"


def to_csv(header: list, rows: list[list]) -> bytes:
    """UTF-8 with a BOM, so Excel opens it with the right characters."""
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(header)
    for row in rows:
        w.writerow(["" if v is None else safe_cell(v) for v in row])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def trades_csv(rows: list[dict]) -> bytes:
    return to_csv([c for c, _ in TRADE_COLUMNS], [[r.get(k) for _, k in TRADE_COLUMNS] for r in rows])
