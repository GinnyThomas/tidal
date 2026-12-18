# app/routers/debts.py
#
# Purpose: GET /api/v1/debts — every credit card and loan in one view, with
# what's owed, the interest rate (APR), the account's note, and any active
# promotions (0% deals) linked to it. Read-only: the Debt page edits the
# rate and note through PUT /api/v1/accounts/{id}.
#
# What's owed:
#   - credit_card: calculated_balance as is. Card balances are already held
#     as "money owed" (expenses increase it, payments decrease it).
#   - loan: -calculated_balance. Loans use the normal sign convention, so
#     a £5,000 loan is a balance of -5,000 and payments move it towards 0.
# Mortgages are left out on purpose (they would dwarf everything else).

from collections import defaultdict
from decimal import Decimal

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.account import Account
from app.models.promotion import Promotion
from app.models.user import User
from app.routers.accounts import _calculate_balance
from app.routers.promotions import _compute_fields
from app.schemas.debt import DebtsResponse
from app.services.auth import get_current_user

router = APIRouter(prefix="/api/v1/debts", tags=["debts"])

DEBT_ACCOUNT_TYPES = ("credit_card", "loan")


def _amount_owed(account: Account, db: Session) -> Decimal:
    balance = account.current_balance + _calculate_balance(
        account.id, account.user_id, db, account.account_type,
    )
    return balance if account.account_type == "credit_card" else -balance


@router.get("", response_model=DebtsResponse)
def list_debts(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    accounts = (
        db.query(Account)
        .filter(
            Account.user_id == current_user.id,
            Account.account_type.in_(DEBT_ACCOUNT_TYPES),
            Account.is_active.is_(True),
            Account.deleted_at.is_(None),
        )
        .order_by(Account.name)
        .all()
    )

    # One query for all linked promotions, grouped by account
    promotions_by_account: dict = defaultdict(list)
    if accounts:
        promotions = (
            db.query(Promotion)
            .filter(
                Promotion.user_id == current_user.id,
                Promotion.is_active.is_(True),
                Promotion.account_id.in_([a.id for a in accounts]),
            )
            .order_by(Promotion.end_date)
            .all()
        )
        for promotion in promotions:
            computed = _compute_fields(promotion, db)
            promotions_by_account[promotion.account_id].append({
                "id": promotion.id,
                "name": promotion.name,
                "promotion_type": promotion.promotion_type,
                "interest_rate": promotion.interest_rate,
                "remaining_balance": computed["remaining_balance"],
                "end_date": promotion.end_date,
                "days_remaining": computed["days_remaining"],
                "urgency": computed["urgency"],
            })

    debt_accounts = []
    totals: dict[str, Decimal] = defaultdict(Decimal)
    for account in accounts:
        owed = _amount_owed(account, db)
        totals[account.currency] += owed
        debt_accounts.append({
            "account_id": account.id,
            "name": account.name,
            "account_type": account.account_type,
            "institution": account.institution,
            "currency": account.currency,
            "amount_owed": owed,
            "interest_rate": account.interest_rate,
            "note": account.note,
            "promotions": promotions_by_account[account.id],
        })

    return {
        "accounts": debt_accounts,
        "totals": [
            {"currency": currency, "amount_owed": totals[currency]}
            for currency in sorted(totals)
        ],
    }
