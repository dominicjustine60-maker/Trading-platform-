# Dominic Smart Trading Journal

Multi-account MT5 trading journal, built in stages.

- Stage 1 (done): frontend shell, dark theme, navigation, dashboard on DEMO DATA
- Stage 2 (done): FastAPI backend, PostgreSQL schema + Alembic migration, real registration/login/reset/profile
- Stages 3-8: MT5 connections + bridge, sync, analytics, risk/notifications/reports, testing, deployment

## Run it locally
    # 1. Database
    docker compose up -d db

    # 2. Backend
    cd backend
    python -m venv .venv && source .venv/bin/activate
    pip install -r requirements.txt
    cp .env.example .env        # then set JWT_SECRET
    alembic upgrade head
    uvicorn app.main:app --reload     # http://localhost:8000/docs
    pytest                            # auth tests (use SQLite, no database needed)

    # 3. Frontend
    cd ../frontend
    cp .env.example .env
    npm install && npm run dev        # http://localhost:5173

Password reset emails are not sent yet. In development the reset link is printed in the backend log.
