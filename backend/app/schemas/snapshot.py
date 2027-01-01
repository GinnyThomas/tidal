# app/schemas/snapshot.py
#
# Purpose: Request/response shapes for /api/v1/snapshots, and the shape of the
# JSON stored in snapshots.data (SnapshotData).
#
# Stored snapshots are never rewritten, so SnapshotData must always be able to
# read old ones: give any new field a default. If a field's meaning changes,
# bump SNAPSHOT_VERSION and handle the old version when reading.

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, field_validator

SNAPSHOT_VERSION = 1

# Money as a string with 2 decimal places, like every other amount in the API
Money = Annotated[
    Decimal, PlainSerializer(lambda value: str(value.quantize(Decimal("0.01"))), return_type=str)
]


class SnapshotCategory(BaseModel):
    """One category's planned amounts, January to December."""

    # Only used to match the live category when comparing. It may be gone.
    category_id: uuid.UUID
    name: str
    parent_name: str | None
    group: str | None
    # Its own flag or its parent's, like the plan
    is_income: bool
    planned: list[Money] = Field(min_length=12, max_length=12)


class SnapshotOpeningBalance(BaseModel):
    """A budget group's opening balance. Also records the group's currency."""

    group: str
    opening_balance: Money
    currency: str


class SnapshotAccount(BaseModel):
    """An account's calculated balance (a credit card's is what's owed)."""

    account_id: uuid.UUID
    name: str
    account_type: str
    currency: str
    balance: Money


class SnapshotData(BaseModel):
    version: int = SNAPSHOT_VERSION
    categories: list[SnapshotCategory]
    opening_balances: list[SnapshotOpeningBalance]
    accounts: list[SnapshotAccount]


class SnapshotCreate(BaseModel):
    year: int = Field(ge=2000, le=2100)
    label: str | None = Field(default=None, max_length=100)

    @field_validator("label")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class SnapshotSummary(BaseModel):
    """A snapshot in the list, without its data."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    label: str | None
    year: int
    taken_at: datetime


class SnapshotResponse(SnapshotSummary):
    data: SnapshotData
