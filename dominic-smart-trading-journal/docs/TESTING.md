# Testing Dominic Smart Trading Journal

## 1. Zero-dependency project checks (Python standard library only)

From `backend/`:

```bash
python scripts/static_check.py
python scripts/check_schema.py
python scripts/check_contracts.py
```

These checks verify undefined names, internal imports, model-to-Alembic schema parity, and API contracts between the backend routers, React frontend, and `DominicJournalEA.mq5`.

## 2. Full backend test suite

From `backend/`:

```bash
pip install -r requirements.txt
alembic upgrade head
pytest
```

The pure unit tests (`test_analytics_core.py`, `test_risk_core.py`, `test_reports_core.py`, `test_sync_core.py`, `test_simulator.py`, `test_project_checks.py`) run with Python alone; endpoint tests use FastAPI's `TestClient` with an isolated in-memory SQLite session per test.

## 3. Simulating an MT5 terminal without MetaTrader 5

1. Create an account in **MT5 Connections** and copy its `dstj_...` bridge key.
2. Run the simulator against your backend:

```bash
python mt5-bridge/simulate.py --api-url http://localhost:8000 --api-key dstj_YOUR_KEY --login YOUR_LOGIN
```

Pass `--loop 30` to keep sending periodic heartbeats and live equity updates every 30 seconds.
