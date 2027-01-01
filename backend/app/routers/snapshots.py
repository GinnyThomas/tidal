# app/routers/snapshots.py
#
# Purpose: HTTP endpoints for snapshots (see app/models/snapshot.py).
#
#   POST   /api/v1/snapshots       → take one: {year, label?}
#   GET    /api/v1/snapshots       → list, newest first, without the data
#   GET    /api/v1/snapshots/{id}  → one, with the data
#   DELETE /api/v1/snapshots/{id}
#
# No PUT or PATCH on purpose: a snapshot that can be edited proves nothing.
# Comparing one with the live figures happens in the frontend
# (lib/snapshotComparison.ts), using the Annual view's own rules.

import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, defer

from app.database import get_db
from app.models.snapshot import Snapshot
from app.models.user import User
from app.schemas.snapshot import SnapshotCreate, SnapshotResponse, SnapshotSummary
from app.services.auth import get_current_user
from app.services.snapshots import build_snapshot_data

router = APIRouter(prefix="/api/v1/snapshots", tags=["snapshots"])


def _get_owned(snapshot_id: uuid.UUID, user: User, db: Session) -> Snapshot:
    snapshot = (
        db.query(Snapshot)
        .filter(Snapshot.id == snapshot_id, Snapshot.user_id == user.id)
        .first()
    )
    if snapshot is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Snapshot not found.")
    return snapshot


@router.post("", status_code=status.HTTP_201_CREATED, response_model=SnapshotResponse)
def take_snapshot(
    body: SnapshotCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Snapshot:
    """Copies the year's plan, and every account balance as of now."""
    snapshot = Snapshot(
        user_id=current_user.id,
        label=body.label,
        year=body.year,
        # mode="json": amounts and ids as strings, ready for a JSON column
        data=build_snapshot_data(current_user.id, body.year, db).model_dump(mode="json"),
    )
    db.add(snapshot)
    db.commit()
    db.refresh(snapshot)
    return snapshot


@router.get("", response_model=list[SnapshotSummary])
def list_snapshots(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[Snapshot]:
    return (
        db.query(Snapshot)
        .options(defer(Snapshot.data))
        .filter(Snapshot.user_id == current_user.id)
        .order_by(Snapshot.taken_at.desc())
        .all()
    )


@router.get("/{snapshot_id}", response_model=SnapshotResponse)
def get_snapshot(
    snapshot_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Snapshot:
    return _get_owned(snapshot_id, current_user, db)


@router.delete("/{snapshot_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_snapshot(
    snapshot_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    db.delete(_get_owned(snapshot_id, current_user, db))
    db.commit()
