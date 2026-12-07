"""Verify that SQLAlchemy models in app/models.py match Alembic migrations 0001..N.

Uses only the Python standard library (ast), so it works without SQLAlchemy or Postgres.
Run from the backend folder:   python scripts/check_schema.py
"""
import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS_PATH = ROOT / "app" / "models.py"
VERSIONS_DIR = ROOT / "alembic" / "versions"


def _str_val(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def model_tables() -> dict[str, set[str]]:
    tree = ast.parse(MODELS_PATH.read_text(encoding="utf-8"), filename=str(MODELS_PATH))
    tables: dict[str, set[str]] = {}
    for cls in tree.body:
        if not isinstance(cls, ast.ClassDef):
            continue
        table_name: str | None = None
        cols: set[str] = set()
        for stmt in cls.body:
            if isinstance(stmt, ast.Assign):
                for t in stmt.targets:
                    if isinstance(t, ast.Name) and t.id == "__tablename__":
                        table_name = _str_val(stmt.value)
            elif isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
                attr = stmt.target.id
                if attr.startswith("__"):
                    continue
                if isinstance(stmt.value, ast.Call):
                    fn = stmt.value.func
                    fname = fn.id if isinstance(fn, ast.Name) else (fn.attr if isinstance(fn, ast.Attribute) else "")
                    if fname == "relationship":
                        continue
                cols.add(attr)
        if table_name:
            tables[table_name] = cols
    return tables


def _col_name_from_expr(node: ast.AST) -> str | None:
    if not isinstance(node, ast.Call):
        return None
    fn = node.func
    fname = fn.attr if isinstance(fn, ast.Attribute) else (fn.id if isinstance(fn, ast.Name) else "")
    if fname == "pk":
        return "id"
    if fname == "created":
        return "created_at"
    if fname in ("Column", "fk", "money") and node.args:
        return _str_val(node.args[0])
    return None


def migrated_tables() -> tuple[dict[str, set[str]], list[str]]:
    errors: list[str] = []
    tables: dict[str, set[str]] = {}
    files = sorted(VERSIONS_DIR.glob("*.py"))
    if not files:
        return tables, ["No Alembic migration files found."]

    revs: list[tuple[str, str | None, str]] = []
    for f in files:
        tree = ast.parse(f.read_text(encoding="utf-8"), filename=str(f))
        rev: str | None = None
        down: str | None = None
        upgrade_fn: ast.FunctionDef | None = None
        for node in tree.body:
            if isinstance(node, ast.Assign):
                for t in node.targets:
                    if isinstance(t, ast.Name) and t.id == "revision":
                        rev = _str_val(node.value)
                    elif isinstance(t, ast.Name) and t.id == "down_revision":
                        down = _str_val(node.value)
            elif isinstance(node, ast.FunctionDef) and node.name == "upgrade":
                upgrade_fn = node

        if rev is None:
            errors.append(f"{f.name}: missing revision id")
        else:
            revs.append((rev, down, f.name))

        if upgrade_fn is None:
            errors.append(f"{f.name}: missing upgrade()")
            continue

        for call in ast.walk(upgrade_fn):
            if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Attribute):
                continue
            attr = call.func.attr
            if attr == "create_table" and call.args:
                tname = _str_val(call.args[0])
                if tname:
                    cols = tables.setdefault(tname, set())
                    for arg in call.args[1:]:
                        cname = _col_name_from_expr(arg)
                        if cname:
                            cols.add(cname)
            elif attr == "add_column" and len(call.args) >= 2:
                tname = _str_val(call.args[0])
                cname = _col_name_from_expr(call.args[1])
                if tname and cname:
                    tables.setdefault(tname, set()).add(cname)
            elif attr == "drop_column" and len(call.args) >= 2:
                tname = _str_val(call.args[0])
                cname = _str_val(call.args[1])
                if tname and cname and tname in tables:
                    tables[tname].discard(cname)
            elif attr == "drop_table" and call.args:
                tname = _str_val(call.args[0])
                if tname:
                    tables.pop(tname, None)

    by_down = {down: rev for rev, down, _ in revs}
    if None not in by_down:
        errors.append("Migration chain has no root (down_revision = None)")
    else:
        seen = 0
        cur: str | None = None
        while cur in by_down:
            cur = by_down[cur]
            seen += 1
            if seen > len(revs) + 1:
                errors.append("Cycle detected in Alembic down_revision chain")
                break
        if seen != len(revs):
            errors.append(f"Alembic revision chain links {seen} of {len(revs)} files")

    return tables, errors


def check_schema() -> list[str]:
    models = model_tables()
    migrated, errors = migrated_tables()

    for tname in sorted(set(models) - set(migrated)):
        errors.append(f"Table '{tname}' in models.py is missing from migrations")
    for tname in sorted(set(migrated) - set(models)):
        errors.append(f"Table '{tname}' in migrations is missing from models.py")
    for tname in sorted(set(models) & set(migrated)):
        missing = sorted(models[tname] - migrated[tname])
        extra = sorted(migrated[tname] - models[tname])
        if missing:
            errors.append(f"Table '{tname}' missing columns in migrations: {', '.join(missing)}")
        if extra:
            errors.append(f"Table '{tname}' has extra columns in migrations not in models.py: {', '.join(extra)}")

    return errors


def main() -> int:
    errors = check_schema()
    for e in errors:
        print(f"ERROR: {e}")
    print(f"Schema check: {len(errors)} error(s).")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
