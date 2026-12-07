import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .routers import accounts, analytics, auth, bridge, notifications, reports, risk, trades
from .services.monitor import monitor_loop


@asynccontextmanager
async def lifespan(_: FastAPI):
    task = asyncio.create_task(monitor_loop()) if settings.run_monitor else None
    yield
    if task:
        task.cancel()


app = FastAPI(title="Dominic Smart Trading Journal API", version="0.6.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(auth.router)
app.include_router(accounts.router)
app.include_router(bridge.router)
app.include_router(trades.router)
app.include_router(analytics.router)
app.include_router(risk.router)
app.include_router(notifications.router)
app.include_router(reports.router)


@app.get("/health")
def health():
    return {"status": "ok"}
