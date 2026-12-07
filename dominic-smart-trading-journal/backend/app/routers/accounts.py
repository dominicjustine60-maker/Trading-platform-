import secrets
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user
from ..models import AccountConnection, Broker, MT5Account, User
from ..schemas import Message
from ..schemas_mt5 import (AccountCreated, AccountIn, AccountOut, AccountPatch, BrokerOut,
                           ConnectionEventOut)
from ..security import hash_token
from ..services.connection import effective_status, set_status

router = APIRouter(tags=["accounts"])


def new_api_key() -> tuple[str, str, str]:
    key = "dstj_" + secrets.token_urlsafe(32)
    return key, key[:12], hash_token(key)


def to_out(a: MT5Account) -> dict:
    return dict(id=a.id, display_name=a.display_name, broker_id=a.broker_id, broker_name=a.broker.name,
                login=a.login, server=a.server, currency=a.currency, leverage=a.leverage,
                is_enabled=a.is_enabled, status=effective_status(a), last_heartbeat_at=a.last_heartbeat_at,
                terminal_id=a.terminal_id, balance=float(a.balance or 0), equity=float(a.equity or 0),
                api_key_prefix=a.api_key_prefix, created_at=a.created_at)


def owned(db: Session, user: User, account_id: uuid.UUID) -> MT5Account:
    """Every lookup is filtered by the logged-in user, so nobody can reach another user's account."""
    acc = db.scalar(select(MT5Account).where(MT5Account.id == account_id, MT5Account.user_id == user.id))
    if acc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Account not found")
    return acc


def check_broker(db: Session, broker_id: int) -> None:
    if db.get(Broker, broker_id) is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unknown broker")


@router.get("/brokers", response_model=list[BrokerOut])
def brokers(_: User = Depends(current_user), db: Session = Depends(get_db)):
    return db.scalars(select(Broker).order_by(Broker.id)).all()


@router.get("/accounts", response_model=list[AccountOut])
def list_accounts(user: User = Depends(current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(MT5Account).where(MT5Account.user_id == user.id).order_by(MT5Account.created_at)).all()
    return [to_out(a) for a in rows]


@router.post("/accounts", response_model=AccountCreated, status_code=201)
def create_account(body: AccountIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    check_broker(db, body.broker_id)
    key, prefix, hashed = new_api_key()
    acc = MT5Account(user_id=user.id, broker_id=body.broker_id, display_name=body.display_name.strip(),
                     login=body.login, server=body.server.strip(), api_key_hash=hashed, api_key_prefix=prefix)
    db.add(acc)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "This account number and server are already added")
    db.refresh(acc)
    return {**to_out(acc), "api_key": key}


@router.get("/accounts/{account_id}", response_model=AccountOut)
def get_account(account_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return to_out(owned(db, user, account_id))


@router.patch("/accounts/{account_id}", response_model=AccountOut)
def edit_account(account_id: uuid.UUID, body: AccountPatch, user: User = Depends(current_user),
                 db: Session = Depends(get_db)):
    acc = owned(db, user, account_id)
    if body.display_name is not None:
        acc.display_name = body.display_name.strip()
    if body.broker_id is not None:
        check_broker(db, body.broker_id)
        acc.broker_id = body.broker_id
    if body.server is not None:
        acc.server = body.server.strip()
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "This account number and server are already added")
    db.refresh(acc)
    return to_out(acc)


@router.post("/accounts/{account_id}/connect", response_model=AccountOut)
def connect(account_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Allows the bridge to report for this account. It shows 'connected' only after a real heartbeat."""
    acc = owned(db, user, account_id)
    acc.is_enabled = True
    db.commit()
    db.refresh(acc)
    return to_out(acc)


@router.post("/accounts/{account_id}/disconnect", response_model=AccountOut)
def disconnect(account_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    acc = owned(db, user, account_id)
    acc.is_enabled = False
    set_status(db, acc, "disconnected", "Disconnected by user", notify=False)
    db.commit()
    db.refresh(acc)
    return to_out(acc)


@router.post("/accounts/{account_id}/rotate-key", response_model=AccountCreated)
def rotate_key(account_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Creates a new bridge key. The old key stops working immediately."""
    acc = owned(db, user, account_id)
    key, prefix, hashed = new_api_key()
    acc.api_key_hash, acc.api_key_prefix = hashed, prefix
    db.commit()
    db.refresh(acc)
    return {**to_out(acc), "api_key": key}


@router.get("/accounts/{account_id}/connections", response_model=list[ConnectionEventOut])
def connection_history(account_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    acc = owned(db, user, account_id)
    return db.scalars(select(AccountConnection).where(AccountConnection.account_id == acc.id)
                      .order_by(AccountConnection.occurred_at.desc()).limit(50)).all()


@router.delete("/accounts/{account_id}", response_model=Message)
def remove_account(account_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    acc = owned(db, user, account_id)
    db.delete(acc)
    db.commit()
    return Message(message="Account removed")
