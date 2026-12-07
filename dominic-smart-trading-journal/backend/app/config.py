from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/dstj"
    jwt_secret: str
    jwt_expire_minutes: int = 720
    cors_origins: str = "http://localhost:5173"
    frontend_url: str = "http://localhost:5173"
    reset_token_minutes: int = 30
    default_timezone: str = "Africa/Dar_es_Salaam"

    # MT5 heartbeat monitoring
    heartbeat_stale_seconds: int = 60       # no heartbeat for this long -> "stale"
    heartbeat_timeout_seconds: int = 180    # no heartbeat for this long -> "disconnected"
    monitor_interval_seconds: int = 15      # how often the background monitor checks
    run_monitor: bool = True                # set false when running several workers (run the monitor once)

    @field_validator("jwt_secret")
    @classmethod
    def _strong_secret(cls, v: str) -> str:
        if len(v) < 32:
            raise ValueError("JWT_SECRET must be at least 32 characters")
        return v


settings = Settings()
