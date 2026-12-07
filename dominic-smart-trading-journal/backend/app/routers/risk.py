import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user
from ..models import User
from ..schemas_risk import RiskIn, RiskOut
from ..services.risk import FIELDS, get_settings, limits_dict, raise_alerts, risk_status
from .trades import owned_account

router = APIRouter(prefix="/risk", tags=["risk"])


@router.get("/settings", response_model=RiskOut)
def read_settings(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return limits_dict(get_settings(db, user))


@router.put("/settings", response_model=RiskOut)
def save_settings(body: RiskIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Replaces all five limits. null clears a limit. Limits only create warnings; they never trade."""
    row = get_settings(db, user)
    for k in FIELDS:
        setattr(row, k, getattr(body, k))
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    try:
        raise_alerts(db, user)        # if a limit is already exceeded today, tell the user right away
    except Exception:
        db.rollback()
    return limits_dict(row)


@router.get("/status")
def status_now(account_id: uuid.UUID | None = None, user: User = Depends(current_user), db: Session = Depends(get_db)):
    owned_account(db, user, account_id)
    return risk_status(db, user, account_id)
