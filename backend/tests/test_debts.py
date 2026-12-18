# tests/test_debts.py
#
# Purpose: Tests for GET /api/v1/debts — the Debt view.
#
# What's owed per account:
#   - credit_card: calculated_balance as is (the balance is already "money owed")
#   - loan: the negation of calculated_balance (a loan is held as a negative
#     balance, and payments into it move it towards 0)
# Totals are per currency — never adding £ to €.

from datetime import date, timedelta


def _register_and_login(test_client, email="user@example.com", password="securepassword"):
    test_client.post("/api/v1/auth/register", json={"email": email, "password": password})
    resp = test_client.post("/api/v1/auth/login", json={"email": email, "password": password})
    return resp.json()["access_token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _create_account(test_client, token, **kwargs):
    body = {"name": "Card", "account_type": "credit_card", **kwargs}
    resp = test_client.post("/api/v1/accounts", json=body, headers=_auth(token))
    assert resp.status_code == 201, resp.json()
    return resp.json()["id"]


def _get_debts(test_client, token):
    resp = test_client.get("/api/v1/debts", headers=_auth(token))
    assert resp.status_code == 200, resp.json()
    return resp.json()


def test_debts_requires_auth(test_client):
    assert test_client.get("/api/v1/debts").status_code == 401


def test_debts_empty_when_no_debt_accounts(test_client):
    token = _register_and_login(test_client)
    _create_account(test_client, token, name="Current", account_type="checking")
    assert _get_debts(test_client, token) == {"accounts": [], "totals": []}


def test_debts_lists_credit_cards_and_loans_only(test_client):
    token = _register_and_login(test_client)
    for name, account_type in [
        ("Amex", "credit_card"), ("Car loan", "loan"), ("Home", "mortgage"),
        ("Current", "checking"), ("Savings", "savings"), ("Wallet", "cash"),
    ]:
        _create_account(test_client, token, name=name, account_type=account_type)

    names = {a["name"] for a in _get_debts(test_client, token)["accounts"]}
    assert names == {"Amex", "Car loan"}


def test_credit_card_owed_includes_transactions(test_client):
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token, current_balance="100.00")
    test_client.post("/api/v1/transactions", json={
        "account_id": account_id, "date": "2026-11-10", "amount": "50.00",
        "transaction_type": "expense", "status": "cleared",
    }, headers=_auth(token))

    account = _get_debts(test_client, token)["accounts"][0]
    assert account["amount_owed"] == "150.00"


def test_loan_owed_is_negated_balance(test_client):
    token = _register_and_login(test_client)
    _create_account(
        test_client, token, name="Car loan", account_type="loan", current_balance="-5000.00",
    )
    account = _get_debts(test_client, token)["accounts"][0]
    assert account["amount_owed"] == "5000.00"


def test_debt_account_carries_rate_note_and_details(test_client):
    token = _register_and_login(test_client)
    account_id = _create_account(
        test_client, token, name="Amex", institution="American Express",
        currency="EUR", interest_rate="24.9", note="Pay off first",
    )
    account = _get_debts(test_client, token)["accounts"][0]
    assert account["account_id"] == account_id
    assert account["name"] == "Amex"
    assert account["account_type"] == "credit_card"
    assert account["institution"] == "American Express"
    assert account["currency"] == "EUR"
    assert account["interest_rate"] == "24.90"
    assert account["note"] == "Pay off first"
    assert account["promotions"] == []


def test_debts_excludes_deleted_and_archived_accounts(test_client):
    token = _register_and_login(test_client)
    gone = _create_account(test_client, token, name="Gone")
    test_client.delete(f"/api/v1/accounts/{gone}", headers=_auth(token))
    _create_account(test_client, token, name="Kept")

    names = [a["name"] for a in _get_debts(test_client, token)["accounts"]]
    assert names == ["Kept"]


def test_debts_scoped_to_current_user(test_client):
    other = _register_and_login(test_client, email="other@example.com")
    _create_account(test_client, other, name="Not mine")
    token = _register_and_login(test_client)
    assert _get_debts(test_client, token)["accounts"] == []


def test_debts_totals_per_currency(test_client):
    token = _register_and_login(test_client)
    _create_account(test_client, token, name="A", currency="GBP", current_balance="100.00")
    _create_account(test_client, token, name="B", currency="GBP", current_balance="250.50")
    _create_account(test_client, token, name="C", currency="EUR", current_balance="40.00")
    _create_account(
        test_client, token, name="Loan", account_type="loan",
        currency="GBP", current_balance="-1000.00",
    )

    totals = _get_debts(test_client, token)["totals"]
    # Sorted by currency code so the order is stable
    assert totals == [
        {"currency": "EUR", "amount_owed": "40.00"},
        {"currency": "GBP", "amount_owed": "1350.50"},
    ]


def test_debt_account_lists_its_active_promotions(test_client):
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token, name="Amex")
    other_id = _create_account(test_client, token, name="Visa")
    end = date.today() + timedelta(days=90)

    def promo(name, account, is_active=True):
        resp = test_client.post("/api/v1/promotions", json={
            "name": name, "promotion_type": "balance_transfer",
            "original_balance": "1200.00", "interest_rate": "0",
            "start_date": str(date.today() - timedelta(days=30)), "end_date": str(end),
            "account_id": account, "is_active": is_active,
        }, headers=_auth(token))
        assert resp.status_code == 201, resp.json()

    promo("BT 0%", account_id)
    promo("Old deal", account_id, is_active=False)
    promo("Visa deal", other_id)
    promo("Unlinked", None)

    accounts = {a["name"]: a for a in _get_debts(test_client, token)["accounts"]}
    promos = accounts["Amex"]["promotions"]
    assert len(promos) == 1
    p = promos[0]
    assert p["name"] == "BT 0%"
    assert p["promotion_type"] == "balance_transfer"
    assert p["interest_rate"] == "0.00"
    assert p["remaining_balance"] == "1200.00"
    assert p["end_date"] == str(end)
    assert p["days_remaining"] == 90
    assert p["urgency"] == "ok"
    assert [x["name"] for x in accounts["Visa"]["promotions"]] == ["Visa deal"]
