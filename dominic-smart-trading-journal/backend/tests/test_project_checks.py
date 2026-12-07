from scripts.check_contracts import check_contracts
from scripts.check_schema import check_schema
from scripts.static_check import run_checks


def test_static_check_clean():
    errors, warnings = run_checks()
    assert errors == [], f"Static errors: {errors}"
    assert warnings == [], f"Static warnings: {warnings}"


def test_schema_matches_migrations():
    errors = check_schema()
    assert errors == [], f"Schema errors: {errors}"


def test_contracts_match():
    errors = check_contracts()
    assert errors == [], f"Contract errors: {errors}"
