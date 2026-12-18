# app/schemas/debt.py
#
# Purpose: Response shapes for GET /api/v1/debts (the Debt view).
#
# Amounts are strings with 2 decimal places, like every other money field.

import uuid
from datetime import date as date_
from decimal import Decimal
from typing import Optional

from pydantic import BaseModel, field_serializer


def _money(value: Decimal) -> str:
    return str(value.quantize(Decimal("0.01")))


class DebtPromotion(BaseModel):
    """An active promotion linked to a debt account (e.g. a 0% balance transfer)."""

    id: uuid.UUID
    name: str
    promotion_type: str
    interest_rate: Decimal
    remaining_balance: Decimal
    end_date: date_
    days_remaining: int
    urgency: str

    @field_serializer("interest_rate", "remaining_balance")
    def serialize_money(self, value: Decimal) -> str:
        return _money(value)


class DebtAccount(BaseModel):
    """One credit card or loan, with what's owed on it."""

    account_id: uuid.UUID
    name: str
    account_type: str
    institution: Optional[str]
    currency: str
    # Positive = owed. Negative = in credit (e.g. overpaid card).
    amount_owed: Decimal
    interest_rate: Optional[Decimal]
    note: Optional[str]
    promotions: list[DebtPromotion]

    @field_serializer("amount_owed")
    def serialize_owed(self, value: Decimal) -> str:
        return _money(value)

    @field_serializer("interest_rate")
    def serialize_rate(self, value: Optional[Decimal]) -> Optional[str]:
        return None if value is None else _money(value)


class DebtTotal(BaseModel):
    """Total owed in one currency. £ and € are never added together."""

    currency: str
    amount_owed: Decimal

    @field_serializer("amount_owed")
    def serialize_owed(self, value: Decimal) -> str:
        return _money(value)


class DebtsResponse(BaseModel):
    accounts: list[DebtAccount]
    totals: list[DebtTotal]
