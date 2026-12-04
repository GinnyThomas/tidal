# app/services/category_suggestions.py
#
# Purpose: Guess a category for a transaction from the user's own history:
# the category they most recently gave a transaction with the same payee and
# the same type (expense / income).
#
# Used by:
#   - bank sync (import_rows(suggest_categories_from_history=True)) — fills categories in
#   - POST /transactions/category-suggestions — pre-fills the CSV review step,
#     where the user can still change or clear each one
#   - "Apply to similar" on the Transactions page (same payee matching)
#
# Payees are compared after normalise_payee(), so card terminal numbers and
# references ("TESCO STORES 1234" vs "Tesco Stores 5678") don't stop a match.
#
# Expense and income are kept apart on purpose: banks give no refund signal,
# so a refund from Tesco imports as income (see TODO(refunds) in importer.py)
# and must not land in the Groceries expense category.

import re
import uuid
from collections.abc import Iterable

from sqlalchemy.orm import Session

from app.models.category import Category
from app.models.transaction import Transaction

# Types a suggestion can apply to. Transfers never have a category; refunds
# are entered by hand against a parent transaction.
SUGGESTABLE_TYPES = ("expense", "income")

# Anything that isn't a letter: digits, punctuation, underscores. \W keeps
# Unicode letters (é, ñ), which matter for Spanish payees.
_NOT_LETTERS = re.compile(r"[\W\d_]+", re.UNICODE)

SuggestionKey = tuple[str, str]  # (normalised payee, transaction_type)


def normalise_payee(payee: str | None) -> str:
    """Lowercase letters only, single-spaced: 'TESCO STORES 1234' -> 'tesco stores'."""
    if not payee:
        return ""
    return " ".join(_NOT_LETTERS.sub(" ", payee.lower()).split())


def suggest_categories(
    db: Session,
    user_id: uuid.UUID,
    keys: Iterable[SuggestionKey],
) -> dict[SuggestionKey, uuid.UUID]:
    """
    Returns {(normalised payee, type): category_id} for each wanted key the
    user's history has an answer for. Keys with no history are left out.

    Deleted and hidden categories are never suggested: the CSV review dropdown
    doesn't list hidden ones, so a hidden suggestion would show as "no
    category" yet still be imported.

    Reads every categorised, non-split transaction of the user in Python,
    newest first, because the normalisation can't be done portably in SQL.
    Fine for one person's data; revisit with a stored normalised column if
    it ever gets slow.
    """
    wanted = {key for key in keys if key[0] and key[1] in SUGGESTABLE_TYPES}
    if not wanted:
        return {}

    history = (
        db.query(Transaction.payee, Transaction.transaction_type, Transaction.category_id)
        .join(Category, Category.id == Transaction.category_id)
        .filter(
            Transaction.user_id == user_id,
            Transaction.deleted_at.is_(None),
            Transaction.category_id.isnot(None),
            Transaction.is_split.is_(False),
            Transaction.payee.isnot(None),
            Transaction.transaction_type.in_(SUGGESTABLE_TYPES),
            Category.deleted_at.is_(None),
            Category.is_hidden.is_(False),
        )
        .order_by(Transaction.date.desc(), Transaction.created_at.desc())
    )

    found: dict[SuggestionKey, uuid.UUID] = {}
    for payee, tx_type, category_id in history:
        key = (normalise_payee(payee), tx_type)
        # Newest first, so the first hit for a key is the most recent one.
        if key in wanted and key not in found:
            found[key] = category_id
            if len(found) == len(wanted):
                break
    return found


def find_similar_uncategorised(db: Session, source: Transaction) -> list[Transaction]:
    """
    The user's other uncategorised transactions with the same normalised payee
    and type as `source`. Empty unless `source` itself has a category to share:
    one that still exists (a transaction can point at a soft-deleted category,
    which must not be spread to others). A hidden one is fine — the user picked it.
    """
    payee = normalise_payee(source.payee)
    if (
        source.category_id is None
        or source.is_split
        or source.transaction_type not in SUGGESTABLE_TYPES
        or not payee
    ):
        return []
    category = db.get(Category, source.category_id)
    if category is None or category.deleted_at is not None:
        return []

    candidates = db.query(Transaction).filter(
        Transaction.user_id == source.user_id,
        Transaction.id != source.id,
        Transaction.deleted_at.is_(None),
        Transaction.category_id.is_(None),
        Transaction.is_split.is_(False),
        Transaction.transaction_type == source.transaction_type,
        Transaction.payee.isnot(None),
    )
    return [tx for tx in candidates if normalise_payee(tx.payee) == payee]
