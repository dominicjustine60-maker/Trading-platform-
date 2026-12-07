from app.services.reports_core import fmt_duration, safe_cell, to_csv, trades_csv


def test_safe_cell_neutralizes_formulas():
    assert safe_cell("=SUM(A1:A2)") == "'=SUM(A1:A2)"
    assert safe_cell("+123") == "'+123"
    assert safe_cell("-cmd") == "'-cmd"
    assert safe_cell("@mention") == "'@mention"
    assert safe_cell("\tfoo") == "'\tfoo"
    assert safe_cell("EURUSD") == "EURUSD"
    assert safe_cell(-42.5) == -42.5


def test_fmt_duration():
    assert fmt_duration(None) == ""
    assert fmt_duration(0) == "0:00:00"
    assert fmt_duration(3661) == "1:01:01"


def test_to_csv_bom_and_formula_safety():
    raw = to_csv(["Col A", "Col B"], [["=1+1", None], ["ok", 42]])
    assert raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    assert "'=1+1," in text
    assert "ok,42" in text


def test_trades_csv():
    raw = trades_csv([
        {
            "account_name": "Main",
            "broker_name": "Exness",
            "ticket": 100,
            "symbol": "XAUUSD",
            "side": "Buy",
            "volume": 0.1,
            "open_price": 2000.0,
            "close_price": 2010.0,
            "sl": None,
            "tp": None,
            "open_time": "2026-12-01 10:00:00",
            "close_time": "2026-12-01 11:00:00",
            "duration": "1:00:00",
            "gross_profit": 100.0,
            "commission": -1.0,
            "swap": 0.0,
            "net_profit": 99.0,
            "magic": 0,
            "comment": "=evil",
            "status": "closed",
        }
    ])
    text = raw.decode("utf-8-sig")
    assert "XAUUSD" in text
    assert "'=evil" in text
