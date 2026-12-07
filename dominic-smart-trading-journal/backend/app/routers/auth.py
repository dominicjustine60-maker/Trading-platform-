import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import mailer
from ..config import settings
from ..db import get_db
from ..deps import current_user
from ..models import PasswordResetToken, RiskSettings, User
from ..schemas import (ChangePasswordIn, ForgotIn, LoginIn, Message, ProfileIn, RegisterIn,
                       ResetIn, TokenOut, UserOut)
from ..security import (create_access_token, hash_password, hash_token, new_secret_token,
                        verify_password)

router = APIRouter(prefix="/auth", tags=["auth"])

# Simple in-memory brake on repeated failed logins (per process). Use Redis if you run several workers.
_FAILS: dict[str, list[float]] = {}
_MAX_FAILS, _WINDOW = 5, 15 * 60


def _blocked(key: str) -> bool:
    now = time.time()
    _FAILS[key] = [t for t in _FAILS.get(key, []) if now - t < _WINDOW]
    return len(_FAILS[key]) >= _MAX_FAILS


def _token_out(user: User) -> TokenOut:
    return TokenOut(
        access_token=create_access_token(str(user.id), user.role, user.token_version),
        user=UserOut.model_validate(user),
    )


@router.post("/register", response_model=TokenOut, status_code=201)
def register(body: RegisterIn, db: Session = Depends(get_db)):
    email = body.email.lower()
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(status.HTTP_409_CONFLICT, "An account with this email already exists")
    user = User(email=email, name=body.name.strip(), password_hash=hash_password(body.password),
                timezone=settings.default_timezone)
    db.add(user)
    db.flush()
    db.add(RiskSettings(user_id=user.id))
    db.commit()
    return _token_out(user)


@router.post("/login", response_model=TokenOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    email = body.email.lower()
    key = f"{request.client.host if request.client else '-'}|{email}"
    if _blocked(key):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many failed attempts. Try again in 15 minutes.")
    user = db.scalar(select(User).where(User.email == email))
    if not verify_password(body.password, user.password_hash if user else None) or not user.is_active:
        _FAILS.setdefault(key, []).append(time.time())
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong email or password")
    _FAILS.pop(key, None)
    return _token_out(user)


@router.post("/logout", response_model=Message)
def logout(_: User = Depends(current_user)):
    # Tokens are stateless; the client deletes its copy. Tokens expire on their own.
    return Message(message="Logged out")


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(current_user)):
    return user


@router.patch("/me", response_model=UserOut)
def update_me(body: ProfileIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if body.name is not None:
        user.name = body.name.strip()
    if body.timezone is not None:
        user.timezone = body.timezone
    db.commit()
    return user


@router.post("/change-password", response_model=TokenOut)
def change_password(body: ChangePasswordIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Current password is wrong")
    user.password_hash = hash_password(body.new_password)
    user.token_version += 1
    db.commit()
    return _token_out(user)


@router.post("/forgot-password", response_model=Message)
def forgot_password(body: ForgotIn, db: Session = Depends(get_db)):
    reply = Message(message="If that email is registered, a reset link has been sent.")
    user = db.scalar(select(User).where(User.email == body.email.lower()))
    if user and user.is_active:
        raw, hashed = new_secret_token()
        db.add(PasswordResetToken(user_id=user.id, token_hash=hashed,
                                  expires_at=datetime.now(timezone.utc) + timedelta(minutes=settings.reset_token_minutes)))
        db.commit()
        mailer.send_reset_link(user.email, f"{settings.frontend_url}/login?reset_token={raw}")
    return reply  # same answer whether or not the email exists


@router.post("/reset-password", response_model=Message)
def reset_password(body: ResetIn, db: Session = Depends(get_db)):
    row = db.scalar(select(PasswordResetToken).where(PasswordResetToken.token_hash == hash_token(body.token)))
    now = datetime.now(timezone.utc)
    expires = row.expires_at if row else None
    if expires is not None and expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if row is None or row.used_at is not None or expires < now:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This reset link is invalid or has expired")
    user = db.get(User, row.user_id)
    user.password_hash = hash_password(body.password)
    user.token_version += 1
    row.used_at = now
    db.commit()
    return Message(message="Password updated. You can log in now.")
