"""Builds CSV, Excel and PDF reports. Excel and PDF libraries are imported only when needed."""
import io
from datetime import date
from xml.sax.saxutils import escape

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import Broker, MT5Account, Trade, User
from .analytics_core import aware
from .reports_core import TRADE_COLUMNS, fmt_duration, safe_cell, to_csv

CSV_XLSX_LIMIT = 50_000
PDF_LIMIT = 2_000
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MEDIA = {"csv": "text/csv; charset=utf-8", "xlsx": XLSX_TYPE, "pdf": "application/pdf"}


class MissingLibrary(Exception):
    pass


def _stamp(dt, tz) -> str:
    return aware(dt).astimezone(tz).strftime("%Y-%m-%d %H:%M:%S") if dt else ""


def trade_rows(db: Session, tz, conds: list, limit: int) -> tuple[list[dict], bool]:
    q = (select(Trade, MT5Account.display_name, Broker.name)
         .join(MT5Account, Trade.account_id == MT5Account.id).join(Broker, MT5Account.broker_id == Broker.id)
         .where(*conds).order_by(func.coalesce(Trade.close_time, Trade.open_time).desc(), Trade.ticket.desc())
         .limit(limit + 1))
    raw = db.execute(q).all()
    truncated = len(raw) > limit
    out = []
    for t, account, broker in raw[:limit]:
        out.append({
            "account_name": account, "broker_name": broker, "ticket": t.ticket, "symbol": t.symbol,
            "side": t.side.title(), "volume": float(t.volume), "open_price": float(t.open_price),
            "close_price": float(t.close_price) if t.close_price is not None else None,
            "sl": float(t.sl) if t.sl else None, "tp": float(t.tp) if t.tp else None,
            "open_time": _stamp(t.open_time, tz), "close_time": _stamp(t.close_time, tz),
            "duration": fmt_duration(t.duration_seconds), "gross_profit": float(t.gross_profit),
            "commission": float(t.commission), "swap": float(t.swap), "net_profit": float(t.net_profit),
            "magic": t.magic, "comment": t.comment or "", "status": t.status})
    return out, truncated


# ---------- Excel ----------
def _xlsx_sheet(ws, header: list, rows: list[list], money_cols=(), price_cols=(), color_cols=()):
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    ws.append(header)
    for row in rows:
        ws.append([safe_cell(v) for v in row])
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="0B1220")
        c.alignment = Alignment(horizontal="center", vertical="center")
    ws.freeze_panes = "A2"
    for i, h in enumerate(header, start=1):
        longest = max([len(str(h))] + [len(str(r[i - 1])) for r in rows[:200] if r[i - 1] is not None])
        ws.column_dimensions[get_column_letter(i)].width = min(max(10, longest + 2), 40)
    for r in range(2, len(rows) + 2):
        for i in money_cols:
            ws.cell(r, i + 1).number_format = "#,##0.00"
        for i in price_cols:
            ws.cell(r, i + 1).number_format = "0.00000"
        for i in color_cols:
            cell = ws.cell(r, i + 1)
            if isinstance(cell.value, (int, float)) and cell.value != 0:
                cell.font = Font(color="15803D" if cell.value > 0 else "B91C1C", bold=True)


def trades_xlsx(rows: list[dict]) -> bytes:
    try:
        from openpyxl import Workbook
    except ImportError as e:
        raise MissingLibrary("Excel export needs the openpyxl package on the server.") from e
    wb = Workbook()
    ws = wb.active
    ws.title = "Trades"
    keys = [k for _, k in TRADE_COLUMNS]
    _xlsx_sheet(ws, [c for c, _ in TRADE_COLUMNS], [[r[k] for k in keys] for r in rows],
                money_cols=[keys.index(k) for k in ("gross_profit", "commission", "swap", "net_profit")],
                price_cols=[keys.index(k) for k in ("open_price", "close_price", "sl", "tp")],
                color_cols=[keys.index("net_profit")])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _summary_rows(s: dict) -> list[list]:
    def day(d):
        return f"{d['key']}  ({d['net']:+.2f})" if d else "-"

    def sym(x):
        return f"{x['symbol']}  ({x['net']:+.2f})" if x else "-"
    pf = s["profit_factor"]
    rr = "-" if s["avg_rr"] is None else f"1 : {s['avg_rr']:.2f} ({s['rr_basis']})"
    return [["Trades", s["trades"]], ["Winning trades", s["wins"]], ["Losing trades", s["losses"]],
            ["Break-even trades", s["breakeven"]], ["Win rate %", s["win_rate"]],
            ["Total profit", s["total_profit"]], ["Total loss", s["total_loss"]], ["Net profit", s["net_profit"]],
            ["Commissions", s["commission"]], ["Swaps", s["swap"]],
            ["Profit factor", "-" if pf is None else pf], ["Average win", s["avg_win"]], ["Average loss", s["avg_loss"]],
            ["Best trade", s["best_trade"] if s["best_trade"] is not None else "-"],
            ["Worst trade", s["worst_trade"] if s["worst_trade"] is not None else "-"],
            ["Average risk-to-reward", rr],
            ["Maximum drawdown %", "-" if s["max_drawdown_pct"] is None else s["max_drawdown_pct"]],
            ["Trading days", s["trading_days"]], ["Best day", day(s["best_day"])], ["Worst day", day(s["worst_day"])],
            ["Most profitable instrument", sym(s["most_profitable"])],
            ["Least profitable instrument", sym(s["least_profitable"])]]


def _period_rows(buckets: list[dict]) -> list[list]:
    return [[b["key"], b["trades"], b["wins"], b["losses"], b["win_rate"], b["profit"], b["loss"], b["net"]] for b in buckets]


PERIOD_HEAD = ["Period", "Trades", "Wins", "Losses", "Win rate %", "Profit", "Loss", "Net"]


def performance_csv(data: dict) -> bytes:
    return to_csv(["Date", "Trades", "Wins", "Losses", "Win rate %", "Profit", "Loss", "Net P/L"], _period_rows(data["daily"]))


def performance_xlsx(data: dict) -> bytes:
    try:
        from openpyxl import Workbook
    except ImportError as e:
        raise MissingLibrary("Excel export needs the openpyxl package on the server.") from e
    wb = Workbook()
    _xlsx_sheet(wb.active, ["Metric", "Value"], _summary_rows(data["summary"]))
    wb.active.title = "Summary"
    for name, key in (("Daily", "daily"), ("Weekly", "weekly"), ("Monthly", "monthly"), ("Yearly", "yearly")):
        _xlsx_sheet(wb.create_sheet(name), PERIOD_HEAD, _period_rows(data[key]), money_cols=(5, 6, 7), color_cols=(7,))
    _xlsx_sheet(wb.create_sheet("Instruments"), ["Instrument", "Trades", "Net P/L", "Win rate %", "Profit factor"],
                [[x["symbol"], x["trades"], x["net"], x["win_rate"], "-" if x["profit_factor"] is None else x["profit_factor"]]
                 for x in data["by_symbol"]], money_cols=(2,), color_cols=(2,))
    _xlsx_sheet(wb.create_sheet("Sessions"), ["Session", "UTC hours", "Trades", "Net P/L", "Win rate %"],
                [[x["session"], x["hours_utc"], x["trades"], x["net"], x["win_rate"]] for x in data["by_session"]],
                money_cols=(3,), color_cols=(3,))
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ---------- PDF ----------
def _pdf(title: str, subtitle: str, blocks: list[dict], wide: bool) -> bytes:
    try:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4, landscape
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    except ImportError as e:
        raise MissingLibrary("PDF export needs the reportlab package on the server.") from e
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4) if wide else A4, leftMargin=28, rightMargin=28,
                            topMargin=28, bottomMargin=28, title=title)
    styles = getSampleStyleSheet()
    story = [Paragraph(escape(title), styles["Title"]), Paragraph(escape(subtitle), styles["Normal"]), Spacer(1, 10)]
    for b in blocks:
        if b["type"] == "heading":
            story += [Spacer(1, 8), Paragraph(escape(b["text"]), styles["Heading3"])]
        elif b["type"] == "text":
            story.append(Paragraph(escape(b["text"]), styles["Italic"]))
        else:
            data = [b["header"]] + [[("" if v is None else str(v)) for v in row] for row in b["rows"]]
            t = Table(data, colWidths=b["widths"], repeatRows=1)
            style = [("FONTSIZE", (0, 0), (-1, -1), 7.5), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0B1220")),
                     ("TEXTCOLOR", (0, 0), (-1, 0), colors.white), ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#CBD5E1")),
                     ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F1F5F9")]),
                     ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]
            for c in b.get("right", ()):
                style.append(("ALIGN", (c, 0), (c, -1), "RIGHT"))
            for c in b.get("color", ()):
                for r, row in enumerate(b["rows"], start=1):
                    v = row[c]
                    if isinstance(v, (int, float)) and v != 0:
                        style.append(("TEXTCOLOR", (c, r), (c, r), colors.HexColor("#15803D" if v > 0 else "#B91C1C")))
            t.setStyle(TableStyle(style))
            story.append(t)
    doc.build(story)
    return buf.getvalue()


def trades_pdf(rows: list[dict], subtitle: str, truncated: bool) -> bytes:
    head = ["Account", "Ticket", "Symbol", "Type", "Lots", "Opened", "Closed", "Entry", "Exit", "Duration", "Net P/L"]
    body = [[r["account_name"], r["ticket"], r["symbol"], r["side"], r["volume"], r["open_time"], r["close_time"] or "open",
             r["open_price"], "" if r["close_price"] is None else r["close_price"], r["duration"], r["net_profit"]] for r in rows]
    blocks = [{"type": "table", "header": head, "rows": body, "widths": [95, 58, 52, 34, 36, 88, 88, 60, 60, 52, 62],
               "right": (4, 7, 8, 10), "color": (10,)}]
    if truncated:
        blocks.append({"type": "text", "text": f"Only the newest {PDF_LIMIT:,} trades are shown. Use CSV or Excel for the full list."})
    return _pdf("Trade history", subtitle, blocks, wide=True)


def performance_pdf(data: dict, subtitle: str) -> bytes:
    blocks = [{"type": "heading", "text": "Summary"},
              {"type": "table", "header": ["Metric", "Value"], "rows": _summary_rows(data["summary"]), "widths": [200, 200]}]
    if data["monthly"]:
        blocks += [{"type": "heading", "text": "By month"},
                   {"type": "table", "header": PERIOD_HEAD, "rows": _period_rows(data["monthly"]),
                    "widths": [70, 50, 45, 50, 60, 70, 70, 70], "right": (1, 2, 3, 4, 5, 6, 7), "color": (7,)}]
    blocks += [{"type": "heading", "text": "By instrument"},
               {"type": "table", "header": ["Instrument", "Trades", "Net P/L", "Win rate %", "Profit factor"],
                "rows": [[x["symbol"], x["trades"], x["net"], x["win_rate"], "-" if x["profit_factor"] is None else x["profit_factor"]]
                         for x in data["by_symbol"]], "widths": [110, 60, 80, 80, 80], "right": (1, 2, 3, 4), "color": (2,)},
               {"type": "heading", "text": "By trading session (UTC hour of opening)"},
               {"type": "table", "header": ["Session", "UTC hours", "Trades", "Net P/L", "Win rate %"],
                "rows": [[x["session"], x["hours_utc"], x["trades"], x["net"], x["win_rate"]] for x in data["by_session"]],
                "widths": [130, 70, 60, 80, 80], "right": (2, 3, 4), "color": (3,)}]
    daily = data["daily"][-120:]
    if daily:
        blocks += [{"type": "heading", "text": "Daily results"},
                   {"type": "table", "header": PERIOD_HEAD, "rows": _period_rows(daily),
                    "widths": [70, 50, 45, 50, 60, 70, 70, 70], "right": (1, 2, 3, 4, 5, 6, 7), "color": (7,)}]
        if len(data["daily"]) > 120:
            blocks.append({"type": "text", "text": "Only the latest 120 days are listed. Use Excel for every day."})
    return _pdf("Performance report", subtitle, blocks, wide=False)


def make_subtitle(user: User, start: date | None, end: date | None, accounts: str, extra: str = "") -> str:
    period = f"{start or 'start'} to {end or 'today'}"
    return f"{user.name} - {accounts} - {period} - times in {user.timezone}{extra}"
