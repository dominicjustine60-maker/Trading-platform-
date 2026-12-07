"""Verify API contracts between backend routers, React frontend calls, and MQL5 EA payloads.

Uses only the Python standard library.
Run from the backend folder:   python scripts/check_contracts.py
"""
import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
FRONTEND_SRC = REPO / "frontend" / "src"
EA_PATH = REPO / "mt5-bridge" / "DominicJournalEA.mq5"
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}


def _norm_backend_path(path: str) -> str:
    path = re.sub(r"\{[^}]+\}", "{param}", path)
    return path.rstrip("/") or "/"


def _norm_frontend_path(raw: str) -> str:
    # Collapse nested ${ ... } expressions with a brace counter
    out: list[str] = []
    i = 0
    n = len(raw)
    while i < n:
        if raw[i] == "$" and i + 1 < n and raw[i + 1] == "{":
            depth = 1
            j = i + 2
            while j < n and depth > 0:
                if raw[j] == "{":
                    depth += 1
                elif raw[j] == "}":
                    depth -= 1
                j += 1
            # Non-slash-prefixed interpolation at end of path is a query suffix (e.g. /positions${qs})
            if out and out[-1] != "/" and j == n:
                pass
            else:
                out.append("{var}")
            i = j
        else:
            out.append(raw[i])
            i += 1
    cleaned = "".join(out).split("?")[0]
    cleaned = re.sub(r"\{var\}$", "", cleaned) if cleaned.endswith("{var}") and not cleaned.endswith("/{var}") else cleaned
    return cleaned.rstrip("/") or "/"


def _route_matches(method: str, front_path: str, routes: set[tuple[str, str]]) -> bool:
    if (method, front_path) in routes:
        return True
    fparts = front_path.strip("/").split("/")
    for rmethod, rpath in routes:
        if rmethod != method:
            continue
        rparts = rpath.strip("/").split("/")
        if len(fparts) != len(rparts):
            continue
        if all(fp == rp or rp == "{param}" or fp == "{var}" for fp, rp in zip(fparts, rparts)):
            return True
    return False


def _str_val(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def backend_routes() -> set[tuple[str, str]]:
    routes: set[tuple[str, str]] = set()
    main_tree = ast.parse((ROOT / "app" / "main.py").read_text(encoding="utf-8"))
    for node in ast.walk(main_tree):
        if isinstance(node, ast.FunctionDef):
            for dec in node.decorator_list:
                if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute) and dec.func.attr in HTTP_METHODS:
                    p = _str_val(dec.args[0]) if dec.args else None
                    if p:
                        routes.add((dec.func.attr.upper(), _norm_backend_path(p)))

    for rfile in sorted((ROOT / "app" / "routers").glob("*.py")):
        if rfile.name == "__init__.py":
            continue
        tree = ast.parse(rfile.read_text(encoding="utf-8"), filename=str(rfile))
        prefix = ""
        for node in tree.body:
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
                fn = node.value.func
                if isinstance(fn, ast.Name) and fn.id == "APIRouter":
                    for kw in node.value.keywords:
                        if kw.arg == "prefix":
                            prefix = _str_val(kw.value) or ""
            elif isinstance(node, ast.FunctionDef):
                for dec in node.decorator_list:
                    if (
                        isinstance(dec, ast.Call)
                        and isinstance(dec.func, ast.Attribute)
                        and dec.func.attr in HTTP_METHODS
                    ):
                        p = _str_val(dec.args[0]) if dec.args else ""
                        full = f"{prefix}{p or ''}"
                        routes.add((dec.func.attr.upper(), _norm_backend_path(full)))
    return routes


def _extract_balanced(text: str, start_idx: int) -> tuple[str, int]:
    """Reads a template/quoted string argument starting at quote index start_idx."""
    quote = text[start_idx]
    i = start_idx + 1
    buf: list[str] = []
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n:
            buf.append(text[i:i + 2])
            i += 2
            continue
        if quote == "`" and ch == "$" and i + 1 < n and text[i + 1] == "{":
            depth = 1
            j = i + 2
            while j < n and depth > 0:
                if text[j] == "{":
                    depth += 1
                elif text[j] == "}":
                    depth -= 1
                j += 1
            buf.append(text[i:j])
            i = j
            continue
        if ch == quote:
            return "".join(buf), i + 1
        buf.append(ch)
        i += 1
    return "".join(buf), n


def frontend_calls() -> list[tuple[str, str, str]]:
    calls: list[tuple[str, str, str]] = []
    call_re = re.compile(r"""\b(api|download)\s*(?:<[^>]+>)?\s*\(\s*([`'"])""")
    method_re = re.compile(r"""\bmethod\s*:\s*['"]([A-Z]+)['"]""")

    for p in sorted(FRONTEND_SRC.rglob("*.ts*")):
        if p.name == "api.ts":
            continue
        text = p.read_text(encoding="utf-8")
        rel = p.relative_to(REPO).as_posix()
        for m in call_re.finditer(text):
            kind = m.group(1)
            raw_path, end_pos = _extract_balanced(text, m.end() - 1)
            method = "GET"
            if kind == "api":
                tail = text[end_pos:end_pos + 160]
                mm = method_re.search(tail)
                if mm:
                    method = mm.group(1)
            calls.append((rel, method, _norm_frontend_path(raw_path)))
    return calls


def _schema_fields(path: Path, class_name: str) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    fields: set[str] = set()
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name == class_name:
            for stmt in node.body:
                if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
                    fields.add(stmt.target.id)
    return fields


def _ea_json_keys(section: str) -> set[str]:
    return set(re.findall(r'\\"([a-z_]+)\\"\s*:', section))


def check_contracts() -> list[str]:
    errors: list[str] = []
    routes = backend_routes()

    for rel, method, path in frontend_calls():
        if not _route_matches(method, path, routes):
            errors.append(f"{rel}: frontend calls {method} {path}, which has no matching backend route")

    if not EA_PATH.exists():
        errors.append("Missing mt5-bridge/DominicJournalEA.mq5")
        return errors

    ea_text = EA_PATH.read_text(encoding="utf-8")
    for method, path in re.findall(r'Call\(\s*"([A-Z]+)"\s*,\s*"([^"]+)"', ea_text):
        if not _route_matches(method, _norm_backend_path(path), routes):
            errors.append(f"EA calls {method} {path}, which has no matching backend route")

    hb_fields = _schema_fields(ROOT / "app" / "schemas_mt5.py", "HeartbeatIn")
    deal_fields = _schema_fields(ROOT / "app" / "schemas_sync.py", "DealIn")
    pos_fields = _schema_fields(ROOT / "app" / "schemas_sync.py", "PositionIn")
    sync_fields = _schema_fields(ROOT / "app" / "schemas_sync.py", "SyncIn")

    def section(start_marker: str, end_marker: str) -> str:
        s = ea_text.split(start_marker, 1)[1]
        return s.split(end_marker, 1)[0]

    hb_keys = _ea_json_keys(section("void SendHeartbeat()", "string DealKind"))
    deal_keys = _ea_json_keys(section("string DealJson(", "string PositionsJson("))
    pos_keys = _ea_json_keys(section("string PositionsJson(", "bool PostSync("))
    sync_keys = _ea_json_keys(section("bool PostSync(", "void SyncNow()"))

    for label, got, allowed in (
        ("SendHeartbeat", hb_keys, hb_fields),
        ("DealJson", deal_keys, deal_fields),
        ("PositionsJson", pos_keys, pos_fields),
        ("PostSync", sync_keys, sync_fields),
    ):
        extra = sorted(got - allowed)
        if extra:
            errors.append(f"EA {label} sends unknown keys: {', '.join(extra)}")
        if not got:
            errors.append(f"EA {label} parsed 0 JSON keys")

    return errors


def main() -> int:
    errors = check_contracts()
    for e in errors:
        print(f"ERROR: {e}")
    print(f"Contract check: {len(errors)} error(s).")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
