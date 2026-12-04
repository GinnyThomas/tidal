"""
Convert to transfer by MATCHING an existing transaction.

When both sides of a transfer between the user's own accounts were imported
(two CSVs, or two bank feeds), each arrives as a plain expense/income row.
Plain convert-to-transfer would create a third row for the other leg, so the
user needs to pair the two rows they already have instead:

  GET  /api/v1/transactions/{id}/transfer-candidates?other_account_id=…
       → rows on the other account that could be the other leg
  POST /api/v1/transactions/{id}/convert-to-transfer
       {other_account_id, other_transaction_id}
       → both existing rows become the two legs; no row is created

A candidate is: on other_account_id, not deleted, the opposite type
(expense ↔ income), same amount and currency, dated within
TRANSFER_MATCH_WINDOW_DAYS of the source, not split and not linked to
another transaction either way.
"""

from tests.test_transactions import _auth_headers, _create_account, _setup


def _add(test_client, token: str, account_id: str, **fields) -> dict:
    payload = {
        "account_id": account_id,
        "date": "2026-01-15",
        "amount": "50.00",
        "transaction_type": "expense",
        # Imports and bank feeds arrive cleared (and only cleared rows move balances)
        "status": "cleared",
        **fields,
    }
    response = test_client.post(
        "/api/v1/transactions", json=payload, headers=_auth_headers(token)
    )
    assert response.status_code == 201, response.text
    return response.json()


def _candidates(test_client, token: str, tx_id: str, other_account_id: str):
    return test_client.get(
        f"/api/v1/transactions/{tx_id}/transfer-candidates",
        params={"other_account_id": other_account_id},
        headers=_auth_headers(token),
    )


def _match(test_client, token: str, tx_id: str, other_account_id: str, other_tx_id: str):
    return test_client.post(
        f"/api/v1/transactions/{tx_id}/convert-to-transfer",
        json={"other_account_id": other_account_id, "other_transaction_id": other_tx_id},
        headers=_auth_headers(token),
    )


def _all_transactions(test_client, token: str) -> list[dict]:
    return test_client.get(
        "/api/v1/transactions?page_size=500", headers=_auth_headers(token)
    ).json()["items"]


# =============================================================================
# Candidates
# =============================================================================


def test_candidates_lists_opposite_rows_on_other_account_closest_date_first(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")

    source = _add(test_client, token, account_id, date="2026-01-15")
    later = _add(test_client, token, savings, transaction_type="income", date="2026-01-18")
    same_day = _add(test_client, token, savings, transaction_type="income", date="2026-01-15")
    earlier = _add(test_client, token, savings, transaction_type="income", date="2026-01-13")

    response = _candidates(test_client, token, source["id"], savings)

    assert response.status_code == 200
    assert [t["id"] for t in response.json()] == [same_day["id"], earlier["id"], later["id"]]


def test_candidates_for_income_are_expenses(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    current = _create_account(test_client, token, name="Current")

    source = _add(test_client, token, account_id, transaction_type="income")
    expense = _add(test_client, token, current, transaction_type="expense")
    _add(test_client, token, current, transaction_type="income")

    response = _candidates(test_client, token, source["id"], current)

    assert [t["id"] for t in response.json()] == [expense["id"]]


def test_candidates_exclude_rows_that_cannot_be_the_other_leg(test_client) -> None:
    token, account_id, category_id = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    elsewhere = _create_account(test_client, token, name="Elsewhere")
    source = _add(test_client, token, account_id, date="2026-01-15")

    # Wrong amount, same type, outside the window (either side), wrong account
    _add(test_client, token, savings, transaction_type="income", amount="50.01")
    _add(test_client, token, savings, transaction_type="expense")
    _add(test_client, token, savings, transaction_type="income", date="2026-01-07")
    _add(test_client, token, savings, transaction_type="income", date="2026-01-23")
    _add(test_client, token, elsewhere, transaction_type="income")
    # Different currency
    _add(test_client, token, savings, transaction_type="income", currency="EUR")
    # Already a transfer
    test_client.post(
        "/api/v1/transactions/transfer",
        json={"from_account_id": elsewhere, "to_account_id": savings,
              "date": "2026-01-15", "amount": "50.00"},
        headers=_auth_headers(token),
    )
    # Split
    _add(test_client, token, savings, transaction_type="income", category_id=None,
         splits=[{"category_id": category_id, "amount": "50.00"}])
    # Deleted
    deleted = _add(test_client, token, savings, transaction_type="income")
    test_client.delete(f"/api/v1/transactions/{deleted['id']}", headers=_auth_headers(token))
    # Has a refund pointing at it
    refunded = _add(test_client, token, savings, transaction_type="income")
    _add(test_client, token, savings, transaction_type="refund", amount="5.00",
         parent_transaction_id=refunded["id"])

    # The one that does qualify, on the edge of the window
    edge = _add(test_client, token, savings, transaction_type="income", date="2026-01-22")

    response = _candidates(test_client, token, source["id"], savings)

    assert [t["id"] for t in response.json()] == [edge["id"]]


def test_candidates_rejects_ineligible_source(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    legs = test_client.post(
        "/api/v1/transactions/transfer",
        json={"from_account_id": account_id, "to_account_id": savings,
              "date": "2026-01-15", "amount": "50.00"},
        headers=_auth_headers(token),
    ).json()

    response = _candidates(test_client, token, legs[0]["id"], savings)

    assert response.status_code == 422


def test_candidates_rejects_same_account(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    source = _add(test_client, token, account_id)

    assert _candidates(test_client, token, source["id"], account_id).status_code == 422


def test_candidates_returns_404_for_other_users_account(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    other_token, other_account, _ = _setup(test_client, email="other@example.com")
    source = _add(test_client, token, account_id)

    assert _candidates(test_client, token, source["id"], other_account).status_code == 404


# =============================================================================
# Match
# =============================================================================


def test_match_expense_with_income_makes_both_rows_the_transfer_legs(test_client) -> None:
    token, account_id, category_id = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    expense = _add(test_client, token, account_id, category_id=category_id, date="2026-01-15")
    income = _add(test_client, token, savings, transaction_type="income",
                  category_id=category_id, date="2026-01-16")
    count_before = len(_all_transactions(test_client, token))

    response = _match(test_client, token, expense["id"], savings, income["id"])

    assert response.status_code == 200, response.text
    body = response.json()
    assert {t["id"] for t in body} == {expense["id"], income["id"]}
    debit = next(t for t in body if t["id"] == expense["id"])
    credit = next(t for t in body if t["id"] == income["id"])
    assert debit["transaction_type"] == credit["transaction_type"] == "transfer"
    assert debit["category_id"] is None and credit["category_id"] is None
    assert debit["parent_transaction_id"] is None
    assert credit["parent_transaction_id"] == expense["id"]
    # Each leg keeps its own date — banks often book the two sides days apart
    assert debit["date"] == "2026-01-15"
    assert credit["date"] == "2026-01-16"
    # Nothing new was created
    assert len(_all_transactions(test_client, token)) == count_before


def test_match_income_with_expense_points_income_at_expense(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    current = _create_account(test_client, token, name="Current")
    income = _add(test_client, token, account_id, transaction_type="income")
    expense = _add(test_client, token, current, transaction_type="expense")

    response = _match(test_client, token, income["id"], current, expense["id"])

    assert response.status_code == 200, response.text
    credit = next(t for t in response.json() if t["id"] == income["id"])
    debit = next(t for t in response.json() if t["id"] == expense["id"])
    assert credit["parent_transaction_id"] == expense["id"]
    assert debit["parent_transaction_id"] is None


def test_match_keeps_account_balances_unchanged(test_client) -> None:
    """The money already moved: pairing only changes how the rows are labelled."""
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    expense = _add(test_client, token, account_id)
    income = _add(test_client, token, savings, transaction_type="income")

    def balances() -> dict[str, str]:
        accounts = test_client.get("/api/v1/accounts", headers=_auth_headers(token)).json()
        return {a["id"]: a["calculated_balance"] for a in accounts}

    before = balances()
    _match(test_client, token, expense["id"], savings, income["id"])

    assert balances() == before


def test_match_keeps_reimports_deduplicated(test_client) -> None:
    """Both rows keep their dedup history, so importing either CSV again adds nothing."""
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    current_csv = {"account_id": account_id, "transactions": [
        {"date": "2026-01-15", "amount": "-30.00", "payee": "To savings", "external_id": "tx_out"}]}
    savings_csv = {"account_id": savings, "transactions": [
        {"date": "2026-01-15", "amount": "30.00", "payee": "From current"}]}
    for csv in (current_csv, savings_csv):
        test_client.post("/api/v1/transactions/import", json=csv, headers=_auth_headers(token))
    rows = _all_transactions(test_client, token)
    out_row = next(t for t in rows if t["account_id"] == account_id)
    in_row = next(t for t in rows if t["account_id"] == savings)

    assert _match(test_client, token, out_row["id"], savings, in_row["id"]).status_code == 200

    for csv in (current_csv, savings_csv):
        result = test_client.post(
            "/api/v1/transactions/import", json=csv, headers=_auth_headers(token)
        ).json()
        assert result["created"] == 0
    assert len(_all_transactions(test_client, token)) == 2


def test_match_rejects_row_that_is_not_a_candidate(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    expense = _add(test_client, token, account_id)
    wrong_amount = _add(test_client, token, savings, transaction_type="income", amount="49.00")

    response = _match(test_client, token, expense["id"], savings, wrong_amount["id"])

    assert response.status_code == 422
    unchanged = _all_transactions(test_client, token)
    assert {t["transaction_type"] for t in unchanged} == {"expense", "income"}


def test_match_rejects_row_on_a_different_account(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    elsewhere = _create_account(test_client, token, name="Elsewhere")
    expense = _add(test_client, token, account_id)
    income = _add(test_client, token, elsewhere, transaction_type="income")

    assert _match(test_client, token, expense["id"], savings, income["id"]).status_code == 422


def test_match_returns_404_for_other_users_transaction(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    other_token, other_account, _ = _setup(test_client, email="other@example.com")
    expense = _add(test_client, token, account_id)
    theirs = _add(test_client, other_token, other_account, transaction_type="income")

    assert _match(test_client, token, expense["id"], savings, theirs["id"]).status_code == 404


def test_match_keeps_a_pending_other_side_pending(test_client) -> None:
    """Pairing only relabels: a row the bank hasn't booked yet stays pending."""
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    expense = _add(test_client, token, account_id)
    income = _add(test_client, token, savings, transaction_type="income", status="pending")

    def balances() -> dict[str, str]:
        accounts = test_client.get("/api/v1/accounts", headers=_auth_headers(token)).json()
        return {a["id"]: a["calculated_balance"] for a in accounts}

    before = balances()
    response = _match(test_client, token, expense["id"], savings, income["id"])

    assert response.status_code == 200, response.text
    credit = next(t for t in response.json() if t["id"] == income["id"])
    assert credit["status"] == "pending"
    assert balances() == before


def test_candidates_on_the_same_day_come_in_the_order_they_were_added(test_client) -> None:
    """Same distance, same date: the default pick must not change between loads."""
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    source = _add(test_client, token, account_id)
    first = _add(test_client, token, savings, transaction_type="income", payee="First")
    second = _add(test_client, token, savings, transaction_type="income", payee="Second")
    third = _add(test_client, token, savings, transaction_type="income", payee="Third")

    response = _candidates(test_client, token, source["id"], savings)

    assert [t["id"] for t in response.json()] == [first["id"], second["id"], third["id"]]


# =============================================================================
# A source with something linked to it (e.g. a refund) can't become a leg:
# transfer legs find each other through parent_transaction_id, so a refund
# pointing at a leg would look like a second other side.
# =============================================================================


def _refunded_expense(test_client, token: str, account_id: str) -> dict:
    expense = _add(test_client, token, account_id)
    _add(test_client, token, account_id, transaction_type="refund", amount="5.00",
         parent_transaction_id=expense["id"])
    return expense


def test_convert_rejects_source_with_a_refund(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    expense = _refunded_expense(test_client, token, account_id)

    response = test_client.post(
        f"/api/v1/transactions/{expense['id']}/convert-to-transfer",
        json={"other_account_id": savings},
        headers=_auth_headers(token),
    )

    assert response.status_code == 422
    assert "linked to it" in response.json()["detail"]


def test_match_rejects_source_with_a_refund(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    expense = _refunded_expense(test_client, token, account_id)
    income = _add(test_client, token, savings, transaction_type="income")

    assert _match(test_client, token, expense["id"], savings, income["id"]).status_code == 422
    assert _candidates(test_client, token, expense["id"], savings).status_code == 422


def test_convert_allows_source_whose_refund_was_deleted(test_client) -> None:
    token, account_id, _ = _setup(test_client)
    savings = _create_account(test_client, token, name="Savings")
    expense = _add(test_client, token, account_id)
    refund = _add(test_client, token, account_id, transaction_type="refund", amount="5.00",
                  parent_transaction_id=expense["id"])
    test_client.delete(f"/api/v1/transactions/{refund['id']}", headers=_auth_headers(token))

    response = test_client.post(
        f"/api/v1/transactions/{expense['id']}/convert-to-transfer",
        json={"other_account_id": savings},
        headers=_auth_headers(token),
    )

    assert response.status_code == 200, response.text
