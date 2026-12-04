# tests/test_transfer_matching_postgres.py
#
# Purpose: Prove the convert-to-transfer row lock really works on PostgreSQL.
#
# Pairing with an existing row locks both rows (SELECT … FOR UPDATE NOWAIT),
# so two conversions can't both claim the same other side. SQLite ignores
# FOR UPDATE, so this holds a real lock in one session and converts from another.
#
# Opt-in like test_bank_feed_sync_postgres.py: runs only when POSTGRES_TEST_URL
# points at a local database with "test" in its name (CI always sets it). The
# tables are created in their own schema, which is dropped afterwards.

import os
import uuid
from collections.abc import Generator
from datetime import date
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import Engine, create_engine, make_url, text
from sqlalchemy.orm import Session, sessionmaker

import app.models  # noqa: F401  (registers every table with Base.metadata)
from app.database import Base
from app.models.account import Account
from app.models.transaction import Transaction
from app.models.user import User
from app.routers.transactions import convert_to_transfer
from app.schemas.transaction import ConvertToTransferRequest

POSTGRES_TEST_URL = os.environ.get("POSTGRES_TEST_URL")
LOCAL_HOSTS = (None, "", "localhost", "127.0.0.1", "::1")
SCHEMA = "transfer_match_lock_test"

pytestmark = pytest.mark.skipif(
    not POSTGRES_TEST_URL, reason="set POSTGRES_TEST_URL to run PostgreSQL tests"
)


@pytest.fixture
def engine() -> Generator[Engine, None, None]:
    parsed = make_url(POSTGRES_TEST_URL or "")
    if parsed.host not in LOCAL_HOSTS or "test" not in (parsed.database or ""):
        pytest.fail("POSTGRES_TEST_URL must be a local database with 'test' in its name")
    admin = create_engine(POSTGRES_TEST_URL or "")
    with admin.begin() as conn:
        conn.execute(text(f"DROP SCHEMA IF EXISTS {SCHEMA} CASCADE"))
        conn.execute(text(f"CREATE SCHEMA {SCHEMA}"))
    # Every connection of this engine resolves table names in the test schema.
    engine = create_engine(POSTGRES_TEST_URL or "", connect_args={"options": f"-csearch_path={SCHEMA}"})
    Base.metadata.create_all(engine)
    yield engine
    engine.dispose()
    with admin.begin() as conn:
        conn.execute(text(f"DROP SCHEMA {SCHEMA} CASCADE"))
    admin.dispose()


def _two_sides(db: Session) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID, uuid.UUID]:
    """A user, an expense on Current and the matching income on Savings."""
    user = User(email="owner@example.com", password_hash="x")
    db.add(user)
    db.flush()
    current = Account(user_id=user.id, name="Current", account_type="checking", currency="GBP")
    savings = Account(user_id=user.id, name="Savings", account_type="savings", currency="GBP")
    db.add_all([current, savings])
    db.flush()
    common = dict(user_id=user.id, date=date(2026, 1, 15), amount=Decimal("50.00"),
                  currency="GBP", status="cleared")
    expense = Transaction(account_id=current.id, transaction_type="expense", **common)
    income = Transaction(account_id=savings.id, transaction_type="income", **common)
    db.add_all([expense, income])
    db.commit()
    return user.id, savings.id, expense.id, income.id


def test_pairing_with_a_row_another_conversion_holds_is_refused(engine) -> None:
    factory = sessionmaker(bind=engine, autoflush=False)
    with factory() as setup:
        user_id, savings_id, expense_id, income_id = _two_sides(setup)
    request = ConvertToTransferRequest(other_account_id=savings_id, other_transaction_id=income_id)

    with factory() as running, factory() as second:
        # Another conversion is pairing with the income row right now
        running.query(Transaction).filter(Transaction.id == income_id).with_for_update().one()
        user = second.get(User, user_id)

        with pytest.raises(HTTPException) as exc_info:
            convert_to_transfer(expense_id, request, db=second, current_user=user)

        assert exc_info.value.status_code == 409
        running.rollback()  # it finishes; the lock is released

        legs = convert_to_transfer(expense_id, request, db=second, current_user=second.get(User, user_id))

    assert {leg["id"] for leg in legs} == {expense_id, income_id}
