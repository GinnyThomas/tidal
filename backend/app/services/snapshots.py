# app/services/snapshots.py
#
# Purpose: Builds the contents of a snapshot from the live data.
#
# It reuses the plan service and the Accounts page's balance calculation, so a
# snapshot holds exactly the figures the app was showing when it was taken.

import uuid

from sqlalchemy.orm import Session

from app.models.account import Account
from app.models.category import Category
from app.models.opening_balance import GroupOpeningBalance
from app.routers.accounts import _calculate_balance
from app.schemas.plan import PlanRow
from app.schemas.snapshot import (
    SnapshotAccount,
    SnapshotCategory,
    SnapshotData,
    SnapshotOpeningBalance,
)
from app.services.categories import income_category_ids
from app.services.plan import get_monthly_plan


def build_snapshot_data(user_id: uuid.UUID, year: int, db: Session) -> SnapshotData:
    """The year's planned amounts, its opening balances, and balances as of now."""
    return SnapshotData(
        categories=_planned_categories(user_id, year, db),
        opening_balances=_opening_balances(user_id, year, db),
        accounts=_account_balances(user_id, db),
    )


def _planned_categories(user_id: uuid.UUID, year: int, db: Session) -> list[SnapshotCategory]:
    # One dict per month (index 0 = January): category id → its plan row
    months: list[dict[uuid.UUID, PlanRow]] = [
        {row.category_id: row for row in get_monthly_plan(year, month, user_id, db).rows}
        for month in range(1, 13)
    ]
    income_ids = income_category_ids(user_id, db)
    names = dict(
        db.query(Category.id, Category.name)
        .filter(Category.user_id == user_id, Category.deleted_at.is_(None))
        .all()
    )

    categories = []
    for category_id in {category_id for month in months for category_id in month}:
        rows = [month.get(category_id) for month in months]
        present = [row for row in rows if row is not None]
        # Header-only parents and unplanned spending aren't part of the plan
        if not any(row.planned for row in present):
            continue
        categories.append(SnapshotCategory(
            category_id=category_id,
            name=present[0].category_name,
            parent_name=names.get(present[0].parent_category_id),
            # First group in any month, like aggregateByCategory() in lib/cashFlow.ts
            group=next((row.group for row in present if row.group), None),
            is_income=category_id in income_ids,
            planned=[row.planned if row else 0 for row in rows],
        ))
    return sorted(categories, key=lambda c: c.name)


def _opening_balances(
    user_id: uuid.UUID, year: int, db: Session
) -> list[SnapshotOpeningBalance]:
    balances = (
        db.query(GroupOpeningBalance)
        .filter(GroupOpeningBalance.user_id == user_id, GroupOpeningBalance.year == year)
        .order_by(GroupOpeningBalance.group)
        .all()
    )
    return [
        SnapshotOpeningBalance(
            group=b.group, opening_balance=b.opening_balance, currency=b.currency,
        )
        for b in balances
    ]


def _account_balances(user_id: uuid.UUID, db: Session) -> list[SnapshotAccount]:
    # The same accounts the Accounts page lists
    accounts = (
        db.query(Account)
        .filter(
            Account.user_id == user_id,
            Account.is_active.is_(True),
            Account.deleted_at.is_(None),
        )
        .order_by(Account.name)
        .all()
    )
    return [
        SnapshotAccount(
            account_id=a.id,
            name=a.name,
            account_type=a.account_type,
            currency=a.currency,
            balance=a.current_balance + _calculate_balance(a.id, user_id, db, a.account_type),
        )
        for a in accounts
    ]
