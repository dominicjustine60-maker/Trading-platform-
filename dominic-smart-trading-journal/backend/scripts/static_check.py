"""Static checks for the backend, using only the Python standard library.

Finds, without running the app or needing any package installed:
  1. names that are used but never defined (typos, forgotten imports)         -> ERROR
  2. `from x import name` where x is a file of this project and has no `name` -> ERROR
  3. imports that are never used                                              -> warning

Run from the backend folder:   python scripts/static_check.py
Exit code is 1 when there is at least one ERROR.
"""
import ast
import builtins
import symtable
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FOLDERS = ("app", "tests", "alembic", "scripts")
BUILTINS = set(dir(builtins)) | {
    "__file__", "__path__", "__builtins__", "__name__", "__package__", "__doc__", "__spec__", "__loader__"
}


def py_files() -> list[Path]:
    out: list[Path] = []
    for folder in FOLDERS:
        base = ROOT / folder
        if base.exists():
            for p in sorted(base.rglob("*.py")):
                if "__pycache__" not in p.parts:
                    out.append(p)
    return out


def _target_names(target: ast.AST) -> set[str]:
    names: set[str] = set()
    if isinstance(target, ast.Name):
        names.add(target.id)
    elif isinstance(target, (ast.Tuple, ast.List)):
        for elt in target.elts:
            names.update(_target_names(elt))
    elif isinstance(target, ast.Starred):
        names.update(_target_names(target.value))
    return names


def _exports_of(path: Path, cache: dict[Path, set[str]]) -> set[str]:
    if path in cache:
        return cache[path]
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    exported: set[str] = set()
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            exported.add(node.name)
        elif isinstance(node, ast.Assign):
            for t in node.targets:
                exported.update(_target_names(t))
        elif isinstance(node, ast.AnnAssign):
            exported.update(_target_names(node.target))
        elif isinstance(node, ast.Import):
            for alias in node.names:
                exported.add(alias.asname or alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom):
            for alias in node.names:
                if alias.name != "*":
                    exported.add(alias.asname or alias.name)
    if path.name == "__init__.py":
        for child in path.parent.iterdir():
            if child.name == "__pycache__":
                continue
            if child.is_file() and child.suffix == ".py" and child.stem != "__init__":
                exported.add(child.stem)
            elif child.is_dir() and (child / "__init__.py").exists():
                exported.add(child.name)
    cache[path] = exported
    return exported


def _resolve_import_target(current_file: Path, level: int, module: str | None) -> Path | None:
    if level > 0:
        base = current_file.parent
        for _ in range(level - 1):
            base = base.parent
        parts = module.split(".") if module else []
        candidate_dir = base.joinpath(*parts)
    else:
        if not module:
            return None
        parts = module.split(".")
        if parts[0] not in FOLDERS:
            return None
        candidate_dir = ROOT.joinpath(*parts)

    py_file = candidate_dir.with_suffix(".py")
    if py_file.is_file():
        return py_file
    init_file = candidate_dir / "__init__.py"
    if init_file.is_file():
        return init_file
    return None


def _check_file(path: Path, export_cache: dict[Path, set[str]]) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    rel = path.relative_to(ROOT).as_posix()
    src = path.read_text(encoding="utf-8")
    lines = src.splitlines()

    try:
        tree = ast.parse(src, filename=str(path))
        st = symtable.symtable(src, str(path), "exec")
    except SyntaxError as exc:
        errors.append(f"{rel}:{exc.lineno}: SyntaxError: {exc.msg}")
        return errors, warnings

    # 1. Undefined global names via symtable
    mod_symbols = {sym.get_name(): sym for sym in st.get_symbols()}

    def walk_st(table: symtable.SymbolTable) -> None:
        for sym in table.get_symbols():
            name = sym.get_name()
            if name in BUILTINS:
                continue
            if sym.is_referenced() and sym.is_global():
                msym = mod_symbols.get(name)
                if msym is None or not (
                    msym.is_assigned() or msym.is_imported() or msym.is_local() or msym.is_parameter()
                ):
                    errors.append(f"{rel}: undefined name '{name}'")
        for child in table.get_children():
            walk_st(child)

    walk_st(st)

    # 2. Project imports exist & 3. Unused imports
    imported: list[tuple[int, str]] = []
    used_names = {
        node.id
        for node in ast.walk(tree)
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load)
    }

    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            if node.module == "__future__":
                continue
            target = _resolve_import_target(path, node.level, node.module)
            if target is not None:
                exports = _exports_of(target, export_cache)
                target_rel = target.relative_to(ROOT).as_posix()
                for alias in node.names:
                    if alias.name == "*":
                        continue
                    if alias.name not in exports:
                        # Might also be a submodule of a package
                        sub_mod = target.parent / f"{alias.name}.py"
                        sub_pkg = target.parent / alias.name / "__init__.py"
                        if not (target.name == "__init__.py" and (sub_mod.is_file() or sub_pkg.is_dir())):
                            errors.append(
                                f"{rel}:{node.lineno}: '{target_rel}' has no '{alias.name}'"
                            )
            for alias in node.names:
                if alias.name != "*":
                    imported.append((node.lineno, alias.asname or alias.name))
        elif isinstance(node, ast.Import):
            for alias in node.names:
                imported.append((node.lineno, alias.asname or alias.name.split(".")[0]))

    if path.name != "__init__.py":
        for lineno, name in imported:
            line_text = lines[lineno - 1] if 0 < lineno <= len(lines) else ""
            if "# noqa" in line_text:
                continue
            if name not in used_names:
                warnings.append(f"{rel}:{lineno}: unused import '{name}'")

    # Deduplicate while preserving order
    return list(dict.fromkeys(errors)), list(dict.fromkeys(warnings))


def run_checks() -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    export_cache: dict[Path, set[str]] = {}
    for p in py_files():
        e, w = _check_file(p, export_cache)
        errors.extend(e)
        warnings.extend(w)
    return errors, warnings


def main() -> int:
    errors, warnings = run_checks()
    for w in warnings:
        print(f"WARNING: {w}")
    for e in errors:
        print(f"ERROR: {e}")
    print(f"Static check: {len(errors)} error(s), {len(warnings)} warning(s).")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
