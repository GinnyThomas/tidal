# app/services/category_suggestions.py
#
# Purpose: Guess a category for a transaction. The first check with an answer wins:
#   1. Schedule    — a schedule on the same account for the same amount and
#                    payee, due within SCHEDULE_WINDOW_DAYS of the payment
#   2. Same amount — the category the user most recently gave this payee for
#                    exactly this amount (and currency)
#   3. Payee       — only if the user's last CONSISTENT_CHOICES categories for
#                    this payee all agree
#   4. No guess    — a blank shows up in the "Uncategorised" filter; a wrong
#                    guess quietly skews the budget
#
# Used by:
#   - bank sync (import_rows(suggest_categories_from_history=True)) — fills categories in
#   - POST /transactions/category-suggestions — pre-fills the CSV review step,
#     where the user can still change or clear each one
#   - "Apply to similar" on the Transactions page (same payee matching)
#
# A guess is stored with transactions.category_source set, until the user
# saves the transaction. Only the user's own choices (category_source NULL)
# count as history, so a wrong guess never becomes evidence for the next one.
#
# Payees are compared after normalise_payee(), so card terminal numbers and
# references ("TESCO STORES 1234" vs "Tesco Stores 5678") don't stop a match.
#
# Expense and income are kept apart on purpose: banks give no refund signal,
# so a refund from Tesco imports as income (see TODO(refunds) in importer.py)
# and must not land in the Groceries expense category.

import re
import uuid
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date as date_, timedelta
from decimal import Decimal
from enum import Enum

from sqlalchemy.orm import Session, aliased

from app.models.category import Category
from app.models.schedule import Schedule
from app.models.transaction import Transaction
from app.services.plan import get_next_occurrence

# Types a suggestion can apply to. Transfers never have a category; refunds
# are entered by hand against a parent transaction.
SUGGESTABLE_TYPES = ("expense", "income")

# Anything that isn't a letter: digits, punctuation, underscores. \W keeps
# Unicode letters (é, ñ), which matter for Spanish payees.
_NOT_LETTERS = re.compile(r"[\W\d_]+", re.UNICODE)

# How far a payment may land from its schedule's due date. Covers a weekend
# plus a bank holiday; the payee, account and amount must match as well.
SCHEDULE_WINDOW_DAYS = 5

# How many of the user's latest choices for a payee must agree before the
# payee alone decides the category.
CONSISTENT_CHOICES = 5


class CategorySource(str, Enum):
    """Where a guessed category came from. The user's own choice has none (NULL)."""

    schedule = "schedule"
    history = "history"


@dataclass(frozen=True)
class PaymentToCategorise:
    """
    What is known about one payment. amount is a positive magnitude. With
    account_id, amount, currency or date missing, the checks that need them
    are skipped.
    """

    payee: str | None
    transaction_type: str
    account_id: uuid.UUID | None = None
    amount: Decimal | None = None
    currency: str | None = None
    date: date_ | None = None


@dataclass(frozen=True)
class Suggestion:
    category_id: uuid.UUID
    source: CategorySource


@dataclass(frozen=True)
class _PastChoice:
    category_id: uuid.UUID
    amount: Decimal
    currency: str


PayeeKey = tuple[str, str]  # (normalised payee, transaction_type)


def normalise_payee(payee: str | None) -> str:
    """Lowercase letters only, single-spaced: 'TESCO STORES 1234' -> 'tesco stores'."""
    if not payee:
        return ""
    return " ".join(_NOT_LETTERS.sub(" ", payee.lower()).split())


def _past_choices(
    db: Session, user_id: uuid.UUID, wanted: set[PayeeKey],
) -> dict[PayeeKey, list[_PastChoice]]:
    """
    The user's own category choices per wanted payee and type, newest first.

    Leaves out unconfirmed guesses, and deleted and hidden categories: the CSV
    review dropdown doesn't list hidden ones, so a hidden suggestion would show
    as "no category" yet still be imported.

    Reads every categorised, non-split transaction of the user in Python,
    because the normalisation can't be done portably in SQL. Fine for one
    person's data; revisit with a stored normalised column if it gets slow.
    """
    if not wanted:
        return {}
    history = (
        db.query(
            Transaction.payee, Transaction.transaction_type, Transaction.category_id,
            Transaction.amount, Transaction.currency,
        )
        .join(Category, Category.id == Transaction.category_id)
        .filter(
            Transaction.user_id == user_id,
            Transaction.deleted_at.is_(None),
            Transaction.category_source.is_(None),
            Transaction.is_split.is_(False),
            Transaction.payee.isnot(None),
            Transaction.transaction_type.in_(SUGGESTABLE_TYPES),
            Category.deleted_at.is_(None),
            Category.is_hidden.is_(False),
        )
        .order_by(Transaction.date.desc(), Transaction.created_at.desc())
    )
    choices: dict[PayeeKey, list[_PastChoice]] = defaultdict(list)
    for payee, tx_type, category_id, amount, currency in history:
        key = (normalise_payee(payee), tx_type)
        if key in wanted:
            choices[key].append(_PastChoice(category_id, amount, currency))
    return choices


def _recent_categories(choices: list[_PastChoice]) -> set[uuid.UUID]:
    """The categories among the latest choices: one = consistent, more = mixed."""
    return {choice.category_id for choice in choices[:CONSISTENT_CHOICES]}


def _from_history(payment: PaymentToCategorise, choices: list[_PastChoice]) -> uuid.UUID | None:
    if payment.amount is not None and payment.currency is not None:
        for choice in choices:  # newest first
            if (choice.amount, choice.currency) == (payment.amount, payment.currency):
                return choice.category_id
    recent = _recent_categories(choices)
    return next(iter(recent)) if len(recent) == 1 else None


def _schedules_with_type(db: Session, user_id: uuid.UUID) -> list[tuple[Schedule, str]]:
    """
    The user's schedules that have a usable category, each with the
    transaction type its payments have. A category is income if it or its
    parent is, as in the Annual view. Ended and paused schedules are included:
    get_next_occurrence() stops at their last date, and an old CSV may hold
    payments from before it.
    """
    parent = aliased(Category)
    rows = (
        db.query(Schedule, Category.is_income, parent.is_income)
        .join(Category, Category.id == Schedule.category_id)
        .outerjoin(parent, parent.id == Category.parent_category_id)
        .filter(
            Schedule.user_id == user_id,
            Schedule.deleted_at.is_(None),
            Schedule.schedule_type == "regular",
            Category.deleted_at.is_(None),
            Category.is_hidden.is_(False),
        )
    )
    return [(schedule, "income" if own or inherited else "expense") for schedule, own, inherited in rows]


def _same_payee(schedule_payee: str, bank_payee: str) -> bool:
    """
    Whether a schedule's (normalised) payee appears in the bank's as whole
    words: "octopus energy" in "octopus energy a a dd e ddr". Looser than
    history matching because account, amount and date have to match too.
    """
    return bool(schedule_payee) and f" {schedule_payee} " in f" {bank_payee} "


def _is_due(schedule: Schedule, paid_on: date_) -> bool:
    """Whether the schedule fires within SCHEDULE_WINDOW_DAYS of paid_on."""
    window = timedelta(days=SCHEDULE_WINDOW_DAYS)
    due = get_next_occurrence(schedule, reference_date=paid_on - window)
    return due is not None and due <= paid_on + window


def _from_schedules(
    payment: PaymentToCategorise, schedules: list[tuple[Schedule, str]],
) -> uuid.UUID | None:
    """The matching schedule's category. None if several match but disagree."""
    if payment.date is None:
        return None
    payee = normalise_payee(payment.payee)
    categories = {
        schedule.category_id
        for schedule, tx_type in schedules
        if tx_type == payment.transaction_type
        and schedule.account_id == payment.account_id
        and schedule.amount == payment.amount
        and schedule.currency == payment.currency
        # The name stands in for a payee the user left empty
        and _same_payee(normalise_payee(schedule.payee or schedule.name), payee)
        and _is_due(schedule, payment.date)
    }
    return next(iter(categories)) if len(categories) == 1 else None


def suggest_categories(
    db: Session,
    user_id: uuid.UUID,
    payments: Sequence[PaymentToCategorise],
) -> list[Suggestion | None]:
    """One suggestion per payment, in the same order; None = no good guess."""
    keys: list[PayeeKey] = [(normalise_payee(p.payee), p.transaction_type) for p in payments]
    wanted = {key for key in keys if key[0] and key[1] in SUGGESTABLE_TYPES}
    if not wanted:
        return [None] * len(payments)

    schedules = _schedules_with_type(db, user_id)
    choices = _past_choices(db, user_id, wanted)

    suggestions: list[Suggestion | None] = []
    for payment, key in zip(payments, keys):
        suggestion = None
        if key in wanted:
            if category_id := _from_schedules(payment, schedules):
                suggestion = Suggestion(category_id, CategorySource.schedule)
            elif category_id := _from_history(payment, choices.get(key, [])):
                suggestion = Suggestion(category_id, CategorySource.history)
        suggestions.append(suggestion)
    return suggestions


@dataclass(frozen=True)
class SimilarTransactions:
    transactions: list[Transaction]
    # True when the payee has more than one category, so only payments of the
    # source's amount are included.
    same_amount_only: bool = False


def find_similar_uncategorised(db: Session, source: Transaction) -> SimilarTransactions:
    """
    The user's other uncategorised transactions with the same normalised payee
    and type as `source` — and the same amount, if the user files this payee
    under more than one category. Empty unless `source` itself has a category to share:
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
        return SimilarTransactions([])
    category = db.get(Category, source.category_id)
    if category is None or category.deleted_at is not None:
        return SimilarTransactions([])

    key = (payee, source.transaction_type)
    choices = _past_choices(db, source.user_id, {key}).get(key, [])
    mixed = len(_recent_categories(choices) | {source.category_id}) > 1

    candidates = db.query(Transaction).filter(
        Transaction.user_id == source.user_id,
        Transaction.id != source.id,
        Transaction.deleted_at.is_(None),
        Transaction.category_id.is_(None),
        Transaction.is_split.is_(False),
        Transaction.transaction_type == source.transaction_type,
        Transaction.payee.isnot(None),
    )
    if mixed:
        candidates = candidates.filter(
            Transaction.amount == source.amount,
            Transaction.currency == source.currency,
        )
    return SimilarTransactions(
        [tx for tx in candidates if normalise_payee(tx.payee) == payee],
        same_amount_only=mixed,
    )
