# app/models/snapshot.py
#
# Purpose: SQLAlchemy model for snapshots — a dated copy of a year's plan and
# every account balance.
#
# Why store a copy, when Tidal calculates everything else live?
#   Editing a budget or schedule changes past months too, so "what did I plan
#   in January?" can't be answered later unless it was written down then.
#
# Key design decisions:
#
#   JSON, with names instead of foreign keys:
#     A snapshot is a record of what was true. Pointing at live rows would let
#     a rename or a delete change it. Its shape is SnapshotData in
#     app/schemas/snapshot.py, which carries a version number.
#
#   Immutable (no updated_at): there is no update endpoint. It can be deleted
#     (really deleted, not soft-deleted): nothing else refers to it.

import uuid
from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class Snapshot(Base):
    """A read-only copy of one year's plan and the account balances at taken_at."""

    __tablename__ = "snapshots"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    label: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # The plan year copied. Balances are always as of taken_at.
    year: Mapped[int] = mapped_column(Integer, nullable=False)
    data: Mapped[dict] = mapped_column(JSON, nullable=False)
    taken_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    def __repr__(self) -> str:
        return f"<Snapshot id={self.id} year={self.year} taken_at={self.taken_at}>"
