# tests/test_category_suggestions.py
#
# Tests for categorising imported transactions from the user's own history:
#   - services/category_suggestions.py (normalise_payee, suggest_categories:
#     schedule, then same amount, then a payee the user always files the same way)
#   - POST /api/v1/transactions/category-suggestions   (CSV review pre-fill)
#   - bank sync filling categories in (import_rows(suggest_categories_from_history=True))
#   - GET  /api/v1/transactions/{id}/similar-uncategorised
#   - POST /api/v1/transactions/{id}/apply-category-to-similar
#   - GET  /api/v1/transactions?uncategorised=true

import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy.orm import Session

from app.database import get_session_factory
from app.main import app
from app.models.account import Account
from app.models.schedule import Schedule
from app.models.transaction import Transaction
from app.services.bank_feed_sync import sync_account
from app.services.category_suggestions import CONSISTENT_CHOICES, normalise_payee
from tests.bank_feed_fakes import FakeProvider, _feed_tx, seed_link, seed_user


# =============================================================================
# Helpers
# =============================================================================


def _register_and_login(test_client, email: str = "user@example.com") -> str:
    password = "securepassword"
    test_client.post("/api/v1/auth/register", json={"email": email, "password": password})
    response = test_client.post("/api/v1/auth/login", json={"email": email, "password": password})
    return response.json()["access_token"]


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _create_account(test_client, token: str, currency: str = "GBP") -> str:
    response = test_client.post(
        "/api/v1/accounts",
        json={"name": "Current", "account_type": "checking", "currency": currency},
        headers=_auth(token),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _category_ids(test_client, token: str) -> list[str]:
    return [c["id"] for c in test_client.get("/api/v1/categories", headers=_auth(token)).json()]


def _create_tx(
    test_client,
    token: str,
    account_id: str,
    payee: str,
    category_id: str | None,
    date: str = "2026-01-10",
    transaction_type: str = "expense",
    amount: str = "10.00",
) -> str:
    response = test_client.post(
        "/api/v1/transactions",
        json={
            "account_id": account_id,
            "category_id": category_id,
            "date": date,
            "payee": payee,
            "amount": amount,
            "currency": "GBP",
            "transaction_type": transaction_type,
            "status": "cleared",
        },
        headers=_auth(token),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _suggest(test_client, token: str, items: list[dict]) -> list[str | None]:
    response = test_client.post(
        "/api/v1/transactions/category-suggestions",
        json={"items": items},
        headers=_auth(token),
    )
    assert response.status_code == 200, response.text
    return response.json()["suggestions"]


def _suggest_for(
    test_client, token: str, account_id: str, payee: str, amount: str,
    date: str = "2026-03-28", transaction_type: str = "expense",
) -> tuple[str | None, str | None]:
    """(category_id, source) for one payment, with everything the CSV review sends."""
    response = test_client.post(
        "/api/v1/transactions/category-suggestions",
        json={"account_id": account_id, "items": [
            {"payee": payee, "amount": amount, "date": date, "transaction_type": transaction_type},
        ]},
        headers=_auth(token),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    return body["suggestions"][0], body["sources"][0]


def _new_category(test_client, token: str, **fields) -> str:
    response = test_client.post("/api/v1/categories", json=fields, headers=_auth(token))
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _expense_category(test_client, token: str) -> str:
    return _new_category(test_client, token, name="Allowance")


def _create_schedule(test_client, token: str, account_id: str, category_id: str, **overrides) -> str:
    """Monthly, £150 to Grace Thomas on the 28th, since January 2026."""
    response = test_client.post(
        "/api/v1/schedules",
        json={
            "account_id": account_id, "category_id": category_id, "name": "Monthly allowance",
            "payee": "Grace Thomas", "amount": "150.00", "currency": "GBP", "frequency": "monthly",
            "start_date": "2026-01-28", "auto_generate": False, **overrides,
        },
        headers=_auth(token),
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


@pytest.fixture
def db(test_client) -> Session:
    session = app.dependency_overrides[get_session_factory]()()
    yield session
    session.close()


# =============================================================================
# normalise_payee
# =============================================================================


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("TESCO STORES 1234", "tesco stores"),
        ("  Tesco   Stores 5678 ", "tesco stores"),
        ("Amazon.co.uk*AB12CD", "amazon co uk ab cd"),
        ("Café Nero", "café nero"),
        ("1234", ""),
        (None, ""),
    ],
)
def test_normalise_payee(raw, expected) -> None:
    assert normalise_payee(raw) == expected


# =============================================================================
# POST /transactions/category-suggestions
# =============================================================================


def test_suggests_category_used_for_same_payee(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    groceries = _category_ids(test_client, token)[0]
    _create_tx(test_client, token, account_id, "TESCO STORES 1234", groceries)

    assert _suggest(test_client, token, [
        {"payee": "Tesco Stores 9999", "transaction_type": "expense"},
        {"payee": "Unknown Shop", "transaction_type": "expense"},
    ]) == [groceries, None]


def test_mixed_payee_without_an_amount_match_gets_no_suggestion(test_client) -> None:
    """Two different categories for one payee: guessing the latest is how
    payments to a person ended up in the wrong budget."""
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    travel, allowance = _category_ids(test_client, token)[:2]
    _create_tx(test_client, token, account_id, "Grace Thomas", allowance, date="2026-01-01", amount="100.00")
    _create_tx(test_client, token, account_id, "Grace Thomas", travel, date="2026-03-01", amount="150.00")

    assert _suggest_for(test_client, token, account_id, "Grace Thomas", "42.00") == (None, None)


def test_same_amount_beats_the_payees_latest_category(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    travel, allowance = _category_ids(test_client, token)[:2]
    _create_tx(test_client, token, account_id, "Grace Thomas", travel, date="2026-01-01", amount="100.00")
    _create_tx(test_client, token, account_id, "Grace Thomas", allowance, date="2026-02-01", amount="100.00")
    _create_tx(test_client, token, account_id, "Grace Thomas", travel, date="2026-03-01", amount="150.00")

    # The latest payment of that amount, not the latest payment
    assert _suggest_for(test_client, token, account_id, "Grace Thomas", "-100.00") == (allowance, "history")


def test_same_amount_in_another_currency_is_not_a_match(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    euros = _create_account(test_client, token, "EUR")
    travel, allowance = _category_ids(test_client, token)[:2]
    _create_tx(test_client, token, account_id, "Grace Thomas", allowance, amount="100.00")
    _create_tx(test_client, token, account_id, "Grace Thomas", travel, amount="150.00")

    assert _suggest_for(test_client, token, euros, "Grace Thomas", "100.00") == (None, None)


def test_consistent_payee_is_suggested_whatever_the_amount(test_client) -> None:
    """Only the last CONSISTENT_CHOICES count, so one old slip doesn't block it."""
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    utilities, old = _category_ids(test_client, token)[:2]
    _create_tx(test_client, token, account_id, "Octopus Energy", old, date="2025-01-01", amount="1.00")
    for month in range(1, CONSISTENT_CHOICES + 1):
        _create_tx(
            test_client, token, account_id, "Octopus Energy", utilities,
            date=f"2026-0{month}-01", amount=f"{100 + month}.00",
        )

    assert _suggest_for(test_client, token, account_id, "Octopus Energy", "467.11") == (utilities, "history")


# --- Schedules ---


def test_schedule_beats_history(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    travel, allowance = _category_ids(test_client, token)[:2]
    _create_tx(test_client, token, account_id, "Grace Thomas", travel, amount="150.00")
    _create_schedule(test_client, token, account_id, allowance)

    assert _suggest_for(test_client, token, account_id, "Grace Thomas", "150.00") == (allowance, "schedule")


@pytest.mark.parametrize(
    ("schedule", "payment", "matches"),
    [
        ({}, {"date": "2026-03-23"}, True),                                  # 5 days early
        ({}, {"date": "2026-04-02"}, True),                                  # 5 days late, next month
        ({}, {"date": "2026-04-03"}, False),                                 # 6 days late
        ({}, {"amount": "149.99"}, False),
        ({}, {"payee": "Someone Else"}, False),
        ({}, {"payee": "G Thomas"}, False),
        ({"payee": "Grace"}, {}, True),                                      # whole words of the bank's text
        ({"payee": "Grac"}, {}, False),                                      # not part of a word
        ({"payee": None, "name": "Grace Thomas"}, {}, True),                 # name stands in for no payee
        ({"payee": "Landlord", "name": "Grace Thomas"}, {}, False),
        ({"end_date": "2026-02-01"}, {}, False),                             # ended
        ({"start_date": "2026-06-28"}, {}, False),                           # not started
        ({"currency": "EUR"}, {}, False),
        ({}, {"transaction_type": "income"}, False),                         # expense category
    ],
)
def test_schedule_matching_rules(test_client, schedule, payment, matches) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    category = _expense_category(test_client, token)
    _create_schedule(test_client, token, account_id, category, **schedule)

    item = {"payee": "Grace Thomas", "amount": "150.00", **payment}
    result = _suggest_for(test_client, token, account_id, **item)
    assert result == ((category, "schedule") if matches else (None, None))


def test_schedule_on_another_account_is_not_a_match(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    other_account = _create_account(test_client, token)
    _create_schedule(test_client, token, other_account, _category_ids(test_client, token)[0])

    assert _suggest_for(test_client, token, account_id, "Grace Thomas", "150.00") == (None, None)


def test_schedules_that_disagree_fall_through_to_history(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    first, second = _category_ids(test_client, token)[:2]
    _create_schedule(test_client, token, account_id, first)
    _create_schedule(test_client, token, account_id, second)
    _create_tx(test_client, token, account_id, "Grace Thomas", second, amount="150.00")

    assert _suggest_for(test_client, token, account_id, "Grace Thomas", "150.00") == (second, "history")


def test_income_schedule_matches_money_in(test_client) -> None:
    """is_income is inherited: a child of an income category is income too."""
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    parent = _new_category(test_client, token, name="Lettings", is_income=True)
    child = _new_category(test_client, token, name="Flat rent", parent_category_id=parent)
    _create_schedule(test_client, token, account_id, child)

    assert _suggest_for(
        test_client, token, account_id, "Grace Thomas", "150.00", transaction_type="income",
    ) == (child, "schedule")
    assert _suggest_for(test_client, token, account_id, "Grace Thomas", "150.00") == (None, None)


def test_suggestions_for_another_users_account_404(test_client) -> None:
    other = _register_and_login(test_client, "other@example.com")
    other_account = _create_account(test_client, other)
    token = _register_and_login(test_client)
    response = test_client.post(
        "/api/v1/transactions/category-suggestions",
        json={"account_id": other_account, "items": []}, headers=_auth(token),
    )
    assert response.status_code == 404


def test_suggestion_does_not_cross_expense_and_income(test_client) -> None:
    """A refund from Tesco (imported as income) must not get the expense category."""
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    groceries = _category_ids(test_client, token)[0]
    _create_tx(test_client, token, account_id, "Tesco", groceries)

    assert _suggest(test_client, token, [{"payee": "Tesco", "transaction_type": "income"}]) == [None]


def test_suggestion_ignores_deleted_categories(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    response = test_client.post(
        "/api/v1/categories", json={"name": "Temporary"}, headers=_auth(token),
    )
    assert response.status_code == 201, response.text
    temp = response.json()["id"]
    _create_tx(test_client, token, account_id, "Tesco", temp)
    assert test_client.delete(f"/api/v1/categories/{temp}", headers=_auth(token)).status_code in (200, 204)

    assert _suggest(test_client, token, [{"payee": "Tesco", "transaction_type": "expense"}]) == [None]


def test_suggestion_ignores_hidden_categories(test_client) -> None:
    """Hidden categories aren't in the review dropdown, so suggesting one would
    show the row as uncategorised while importing a category the user can't see."""
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    response = test_client.post(
        "/api/v1/categories", json={"name": "Old Groceries"}, headers=_auth(token),
    )
    assert response.status_code == 201, response.text
    hidden = response.json()["id"]
    _create_tx(test_client, token, account_id, "Tesco", hidden)
    response = test_client.patch(f"/api/v1/categories/{hidden}/toggle-visibility", headers=_auth(token))
    assert response.status_code == 200, response.text
    assert response.json()["is_hidden"] is True

    assert _suggest(test_client, token, [{"payee": "Tesco", "transaction_type": "expense"}]) == [None]


def test_suggestion_never_uses_another_users_history(test_client) -> None:
    other = _register_and_login(test_client, "other@example.com")
    other_account = _create_account(test_client, other)
    _create_tx(test_client, other, other_account, "Tesco", _category_ids(test_client, other)[0])

    token = _register_and_login(test_client)
    assert _suggest(test_client, token, [{"payee": "Tesco", "transaction_type": "expense"}]) == [None]


def test_suggestions_require_auth(test_client) -> None:
    response = test_client.post("/api/v1/transactions/category-suggestions", json={"items": []})
    assert response.status_code in (401, 403)


# =============================================================================
# Bank sync fills categories in; CSV import leaves the user's choice alone
# =============================================================================


def test_bank_sync_categorises_from_history(test_client, db) -> None:
    user = seed_user(test_client, db)
    link = seed_link(db, user)
    account = db.get(Account, link.account_id)
    groceries = _category_ids(test_client, test_client.post(
        "/api/v1/auth/login", json={"email": user.email, "password": "securepassword"},
    ).json()["access_token"])[0]
    db.add(Transaction(
        user_id=user.id, account_id=account.id, category_id=uuid.UUID(groceries), date=_feed_tx("x").date,
        amount=5, currency=account.currency, transaction_type="expense", status="cleared",
        payee="Tesco",
    ))
    db.commit()

    fake = FakeProvider()
    fake.transactions = [_feed_tx("e1", "-3.00", "TESCO 1234"), _feed_tx("e2", "-3.00", "Co-op")]
    sync_account(db, link, {"fake": fake})

    imported = {
        t.external_id: t.category_id
        for t in db.query(Transaction).filter(Transaction.external_id.in_(["e1", "e2"])).all()
    }
    assert str(imported["e1"]) == groceries
    assert imported["e2"] is None


def _sync(db, link, feed_txs) -> dict[str, Transaction]:
    fake = FakeProvider()
    fake.transactions = feed_txs
    sync_account(db, link, {"fake": fake})
    ids = [t.external_id for t in feed_txs]
    return {t.external_id: t for t in db.query(Transaction).filter(Transaction.external_id.in_(ids))}


def _login_seeded(test_client, user) -> str:
    return test_client.post(
        "/api/v1/auth/login", json={"email": user.email, "password": "securepassword"},
    ).json()["access_token"]


def test_bank_sync_uses_schedule_then_amount_and_records_the_source(test_client, db) -> None:
    """Two payments to one person on one day, each filed where it belongs."""
    user = seed_user(test_client, db)
    link = seed_link(db, user)
    account = db.get(Account, link.account_id)
    allowance, travel = (uuid.UUID(c) for c in _category_ids(test_client, _login_seeded(test_client, user))[:2])
    paid_on = _feed_tx("x").date
    db.add(Schedule(
        user_id=user.id, account_id=account.id, category_id=allowance, name="Allowance",
        payee="Grace Thomas", amount=Decimal("150.00"), currency=account.currency, frequency="monthly",
        start_date=paid_on - timedelta(days=1),
    ))
    db.add(Transaction(
        user_id=user.id, account_id=account.id, category_id=travel, date=paid_on - timedelta(days=30),
        amount=100, currency=account.currency, transaction_type="expense", status="cleared",
        payee="Grace Thomas",
    ))
    db.commit()

    imported = _sync(db, link, [
        _feed_tx("g150", "-150.00", "Grace Thomas"),
        _feed_tx("g100", "-100.00", "Grace Thomas"),
        _feed_tx("other", "-5.00", "Co-op"),
    ])
    assert (imported["g150"].category_id, imported["g150"].category_source) == (allowance, "schedule")
    assert (imported["g100"].category_id, imported["g100"].category_source) == (travel, "history")
    assert (imported["other"].category_id, imported["other"].category_source) == (None, None)


def test_unconfirmed_guess_is_not_evidence_until_confirmed(test_client, db) -> None:
    """A guess must not teach the next guess; saving it makes it the user's choice."""
    user = seed_user(test_client, db)
    link = seed_link(db, user)
    token = _login_seeded(test_client, user)
    category = _category_ids(test_client, token)[0]
    account = db.get(Account, link.account_id)
    guess = Transaction(
        user_id=user.id, account_id=account.id, category_id=uuid.UUID(category), category_source="history",
        date=date(2026, 1, 5), amount=20, currency=account.currency, transaction_type="expense",
        status="pending", payee="Grace Thomas",
    )
    db.add(guess)
    db.commit()
    url = f"/api/v1/transactions/{guess.id}"

    def suggested() -> str | None:
        return _suggest(test_client, token, [{"payee": "Grace Thomas", "transaction_type": "expense"}])[0]

    assert suggested() is None

    # Changing something else (the status toggle) confirms nothing
    body = test_client.put(url, json={"status": "cleared"}, headers=_auth(token)).json()
    assert body["category_source"] == "history"
    assert suggested() is None

    body = test_client.put(url, json={"category_id": category}, headers=_auth(token)).json()
    assert body["category_source"] is None
    assert suggested() == category


def test_csv_import_records_an_untouched_suggestion(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    category = _category_ids(test_client, token)[0]
    response = test_client.post(
        "/api/v1/transactions/import",
        json={"account_id": account_id, "transactions": [
            {"date": "2026-02-01", "amount": "-4.00", "payee": "Kept", "category_id": category,
             "category_source": "history"},
            {"date": "2026-02-01", "amount": "-4.00", "payee": "Picked", "category_id": category},
            {"date": "2026-02-01", "amount": "-4.00", "payee": "Cleared", "category_source": "history"},
        ]},
        headers=_auth(token),
    )
    assert response.status_code == 201, response.text
    items = test_client.get("/api/v1/transactions", headers=_auth(token)).json()["items"]
    assert {t["payee"]: t["category_source"] for t in items} == {
        "Kept": "history", "Picked": None, "Cleared": None,
    }


def test_converting_a_guess_to_a_transfer_clears_the_source(test_client, db) -> None:
    user = seed_user(test_client, db)
    link = seed_link(db, user)
    token = _login_seeded(test_client, user)
    other_account = _create_account(test_client, token, db.get(Account, link.account_id).currency)
    guess = Transaction(
        user_id=user.id, account_id=link.account_id, category_id=uuid.UUID(_category_ids(test_client, token)[0]),
        category_source="history", date=date(2026, 1, 5), amount=20, currency="GBP",
        transaction_type="expense", status="cleared", payee="Savings",
    )
    db.add(guess)
    db.commit()
    response = test_client.post(
        f"/api/v1/transactions/{guess.id}/convert-to-transfer",
        json={"other_account_id": other_account}, headers=_auth(token),
    )
    assert response.status_code == 200, response.text
    assert [t["category_source"] for t in response.json()] == [None, None]


def test_csv_import_does_not_override_uncategorised_rows(test_client) -> None:
    """The review step pre-fills suggestions; a row sent without one stays uncategorised."""
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    _create_tx(test_client, token, account_id, "Tesco", _category_ids(test_client, token)[0])

    response = test_client.post(
        "/api/v1/transactions/import",
        json={"account_id": account_id, "transactions": [
            {"date": "2026-02-01", "amount": "-4.00", "payee": "Tesco"},
        ]},
        headers=_auth(token),
    )
    assert response.status_code == 201, response.text
    items = test_client.get(
        "/api/v1/transactions", params={"date_from": "2026-02-01"}, headers=_auth(token),
    ).json()["items"]
    assert items[0]["category_id"] is None


# =============================================================================
# Apply a category to similar uncategorised transactions
# =============================================================================


def _similar_count(test_client, token: str, tx_id: str) -> int:
    response = test_client.get(
        f"/api/v1/transactions/{tx_id}/similar-uncategorised", headers=_auth(token),
    )
    assert response.status_code == 200, response.text
    return response.json()["count"]


def test_similar_uncategorised_counts_matching_payee_and_type(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    groceries, other = _category_ids(test_client, token)[:2]
    source = _create_tx(test_client, token, account_id, "TESCO 1111", groceries)
    _create_tx(test_client, token, account_id, "Tesco 2222", None)               # counts
    _create_tx(test_client, token, account_id, "tesco", None)                    # counts
    _create_tx(test_client, token, account_id, "Tesco", other)                   # already categorised
    _create_tx(test_client, token, account_id, "Tesco", None, transaction_type="income")  # other type
    _create_tx(test_client, token, account_id, "Sainsbury's", None)              # other payee

    assert _similar_count(test_client, token, source) == 2


def test_similar_uncategorised_names_the_category_it_would_give(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    categories = test_client.get("/api/v1/categories", headers=_auth(token)).json()
    source = _create_tx(test_client, token, account_id, "Tesco", categories[0]["id"])
    _create_tx(test_client, token, account_id, "Tesco", None)

    response = test_client.get(f"/api/v1/transactions/{source}/similar-uncategorised", headers=_auth(token))
    assert response.json()["category_name"] == categories[0]["name"]


def test_apply_category_to_similar_updates_only_uncategorised_matches(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    groceries, other = _category_ids(test_client, token)[:2]
    source = _create_tx(test_client, token, account_id, "Tesco", groceries)
    match = _create_tx(test_client, token, account_id, "TESCO 99", None)
    keep = _create_tx(test_client, token, account_id, "Tesco", other)
    different = _create_tx(test_client, token, account_id, "Aldi", None)

    response = test_client.post(
        f"/api/v1/transactions/{source}/apply-category-to-similar", headers=_auth(token),
    )
    assert response.status_code == 200, response.text
    assert response.json() == {"updated": 1}

    def category_of(tx_id: str) -> str | None:
        return test_client.get(f"/api/v1/transactions/{tx_id}", headers=_auth(token)).json()["category_id"]

    assert category_of(match) == groceries
    assert category_of(keep) == other
    assert category_of(different) is None


def test_similar_is_limited_to_the_same_amount_for_a_mixed_payee(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    allowance, travel = _category_ids(test_client, token)[:2]
    source = _create_tx(test_client, token, account_id, "Grace Thomas", allowance, amount="150.00")
    same = _create_tx(test_client, token, account_id, "Grace Thomas", None, amount="150.00")
    different = _create_tx(test_client, token, account_id, "Grace Thomas", None, amount="100.00")
    url = f"/api/v1/transactions/{source}"

    # Only ever one category so far: both are offered
    body = test_client.get(f"{url}/similar-uncategorised", headers=_auth(token)).json()
    assert (body["count"], body["same_amount_only"]) == (2, False)

    _create_tx(test_client, token, account_id, "Grace Thomas", travel, amount="30.00")
    body = test_client.get(f"{url}/similar-uncategorised", headers=_auth(token)).json()
    assert (body["count"], body["same_amount_only"]) == (1, True)

    response = test_client.post(f"{url}/apply-category-to-similar", headers=_auth(token))
    assert response.json() == {"updated": 1}

    def category_of(tx_id: str) -> str | None:
        return test_client.get(f"/api/v1/transactions/{tx_id}", headers=_auth(token)).json()["category_id"]

    assert category_of(same) == allowance
    assert category_of(different) is None


def test_apply_from_uncategorised_source_changes_nothing(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    source = _create_tx(test_client, token, account_id, "Tesco", None)
    _create_tx(test_client, token, account_id, "Tesco", None)

    assert _similar_count(test_client, token, source) == 0
    response = test_client.post(
        f"/api/v1/transactions/{source}/apply-category-to-similar", headers=_auth(token),
    )
    assert response.json() == {"updated": 0}


def test_apply_from_source_with_deleted_category_changes_nothing(test_client) -> None:
    """A transaction can still point at a soft-deleted category; that category
    must not be spread to others."""
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    response = test_client.post(
        "/api/v1/categories", json={"name": "Temporary"}, headers=_auth(token),
    )
    assert response.status_code == 201, response.text
    temp = response.json()["id"]
    source = _create_tx(test_client, token, account_id, "Tesco", temp)
    other = _create_tx(test_client, token, account_id, "Tesco", None)
    assert test_client.delete(f"/api/v1/categories/{temp}", headers=_auth(token)).status_code in (200, 204)

    assert _similar_count(test_client, token, source) == 0
    response = test_client.post(
        f"/api/v1/transactions/{source}/apply-category-to-similar", headers=_auth(token),
    )
    assert response.json() == {"updated": 0}
    category = test_client.get(f"/api/v1/transactions/{other}", headers=_auth(token)).json()["category_id"]
    assert category is None


def test_apply_category_to_similar_is_scoped_to_owner(test_client) -> None:
    other = _register_and_login(test_client, "other@example.com")
    other_account = _create_account(test_client, other)
    other_tx = _create_tx(test_client, other, other_account, "Tesco", _category_ids(test_client, other)[0])

    token = _register_and_login(test_client)
    response = test_client.post(
        f"/api/v1/transactions/{other_tx}/apply-category-to-similar", headers=_auth(token),
    )
    assert response.status_code == 404


# =============================================================================
# GET /transactions?uncategorised=true
# =============================================================================


def test_list_uncategorised_filter(test_client) -> None:
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)
    other_account = test_client.post(
        "/api/v1/accounts",
        json={"name": "Savings", "account_type": "savings", "currency": "GBP"},
        headers=_auth(token),
    ).json()["id"]
    groceries = _category_ids(test_client, token)[0]
    _create_tx(test_client, token, account_id, "Tesco", groceries)
    uncategorised = _create_tx(test_client, token, account_id, "Aldi", None)
    transfer = test_client.post(
        "/api/v1/transactions/transfer",
        json={
            "from_account_id": account_id, "to_account_id": other_account,
            "amount": "50.00", "date": "2026-01-10", "currency": "GBP", "status": "cleared",
        },
        headers=_auth(token),
    )
    assert transfer.status_code == 201, transfer.text

    items = test_client.get(
        "/api/v1/transactions", params={"uncategorised": "true"}, headers=_auth(token),
    ).json()["items"]
    assert [t["id"] for t in items] == [uncategorised]
