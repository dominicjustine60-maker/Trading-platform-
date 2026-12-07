import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user
from ..models import Notification, User
from ..schemas import Message
from ..schemas_notify import NotificationOut, NotificationPage, UnreadCount

router = APIRouter(prefix="/notifications", tags=["notifications"])


def _mine(db: Session, user: User, nid: uuid.UUID) -> Notification:
    n = db.scalar(select(Notification).where(Notification.id == nid, Notification.user_id == user.id))
    if n is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Notification not found")
    return n


@router.get("", response_model=NotificationPage)
def list_notifications(unread_only: bool = False, kind: str | None = Query(default=None, max_length=32),
                       page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100),
                       user: User = Depends(current_user), db: Session = Depends(get_db)):
    conds = [Notification.user_id == user.id]
    if unread_only:
        conds.append(Notification.read_at.is_(None))
    if kind:
        conds.append(Notification.kind == kind)
    total = db.scalar(select(func.count()).select_from(Notification).where(*conds)) or 0
    unread = db.scalar(select(func.count()).select_from(Notification)
                       .where(Notification.user_id == user.id, Notification.read_at.is_(None))) or 0
    rows = db.scalars(select(Notification).where(*conds).order_by(Notification.created_at.desc(), Notification.id)
                      .limit(page_size).offset((page - 1) * page_size)).all()
    return NotificationPage(items=list(rows), total=total, unread=unread, page=page, page_size=page_size)


@router.get("/unread-count", response_model=UnreadCount)
def unread_count(user: User = Depends(current_user), db: Session = Depends(get_db)):
    n = db.scalar(select(func.count()).select_from(Notification)
                  .where(Notification.user_id == user.id, Notification.read_at.is_(None))) or 0
    return UnreadCount(count=n)


@router.post("/read-all", response_model=Message)
def read_all(user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.execute(update(Notification).where(Notification.user_id == user.id, Notification.read_at.is_(None))
               .values(read_at=datetime.now(timezone.utc)))
    db.commit()
    return Message(message="All notifications marked as read")


@router.post("/{notification_id}/read", response_model=NotificationOut)
def mark_read(notification_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    n = _mine(db, user, notification_id)
    if n.read_at is None:
        n.read_at = datetime.now(timezone.utc)
        db.commit()
    return n


@router.delete("/{notification_id}", response_model=Message)
def delete_notification(notification_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    db.delete(_mine(db, user, notification_id))
    db.commit()
    return Message(message="Notification deleted")
