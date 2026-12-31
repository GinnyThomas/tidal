# tests/test_plan.py
#
# Purpose: Tests for the Monthly Plan View endpoint.
#
# Test coverage:
#   - Scheduled amounts appear as "planned" in the plan view
#   - Actual only includes cleared and reconciled transactions (not pending)
#   - Pending transactions shown separately — not counted in actual
#   - Schedules that start after the target month are excluded
#   - Remaining = 0.00 when actual equals planned
#   - Categories with transactions but no schedules still appear in plan rows
#
# All tests target January 2026 (GET /api/v1/plan/2026/1). This month is
# unambiguous and avoids any "is the schedule in the future?" edge cases
# related to test execution time.
#
# Pattern: same helpers as other test files. Fresh SQLite per test.


# =============================================================================
# Helpers
# =============================================================================


def _register_and_login(
    test_client,
    email: str = "user@example.com",
    password: str = "securepassword",
) -> str:
    """Register a user and return a valid JWT access token."""
    test_client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password},
    )
    response = test_client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": password},
    )
    return response.json()["access_token"]


def _auth_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _create_account(test_client, token: str) -> str:
    """Create a checking account and return its id."""
    response = test_client.post(
        "/api/v1/accounts",
        json={"name": "Test Account", "account_type": "checking"},
        headers=_auth_headers(token),
    )
    return response.json()["id"]


def _get_category_id(test_client, token: str) -> str:
    """Return the first seeded system category id."""
    categories = test_client.get(
        "/api/v1/categories",
        headers=_auth_headers(token),
    ).json()
    return categories[0]["id"]


def _setup(test_client, email: str = "user@example.com"):
    """Register, create account, return (token, account_id, category_id)."""
    token = _register_and_login(test_client, email)
    account_id = _create_account(test_client, token)
    category_id = _get_category_id(test_client, token)
    return token, account_id, category_id


def _create_schedule(test_client, token: str, account_id: str, category_id: str, **kwargs) -> dict:
    """Create a schedule and return the response body."""
    defaults = {
        "name": "Test Schedule",
        "amount": "100.00",
        "frequency": "monthly",
        "start_date": "2026-01-01",
        "account_id": account_id,
        "category_id": category_id,
    }
    response = test_client.post(
        "/api/v1/schedules",
        json={**defaults, **kwargs},
        headers=_auth_headers(token),
    )
    assert response.status_code == 201, f"Schedule create failed: {response.json()}"
    return response.json()


def _create_transaction(test_client, token: str, account_id: str, category_id: str, **kwargs) -> dict:
    """Create a transaction and return the response body."""
    defaults = {
        "date": "2026-01-15",
        "amount": "100.00",
        "transaction_type": "expense",
        "status": "cleared",
        "account_id": account_id,
        "category_id": category_id,
    }
    response = test_client.post(
        "/api/v1/transactions",
        json={**defaults, **kwargs},
        headers=_auth_headers(token),
    )
    assert response.status_code == 201, f"Transaction create failed: {response.json()}"
    return response.json()


# =============================================================================
# Plan tests
# =============================================================================


def test_plan_includes_scheduled_amount_as_planned(test_client) -> None:
    """
    A monthly schedule that falls within the target month should appear as
    the 'planned' amount in the corresponding category row.
    """
    token, account_id, category_id = _setup(test_client)

    _create_schedule(
        test_client, token, account_id, category_id,
        amount="500.00",
        frequency="monthly",
        start_date="2026-01-01",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    body = response.json()
    assert len(body["rows"]) >= 1

    row = next(r for r in body["rows"] if r["category_id"] == category_id)
    assert row["planned"] == "500.00"


def test_plan_actual_includes_only_cleared_and_reconciled(test_client) -> None:
    """
    The 'actual' amount should sum only cleared and reconciled transactions.
    A pending transaction in the same month must NOT be counted in actual.
    """
    token, account_id, category_id = _setup(test_client)

    # Cleared: counts
    _create_transaction(test_client, token, account_id, category_id, amount="100.00", status="cleared")
    # Reconciled: also counts
    _create_transaction(test_client, token, account_id, category_id, amount="50.00", status="reconciled")
    # Pending: must NOT count toward actual
    _create_transaction(test_client, token, account_id, category_id, amount="200.00", status="pending")

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    assert row["actual"] == "150.00"   # 100 + 50, not 350


def test_plan_pending_shown_separately(test_client) -> None:
    """
    Pending transactions must appear in the 'pending' field of the plan row —
    not in 'actual'. This is the core invariant: pending transactions
    must never corrupt the view of what has actually been spent.
    """
    token, account_id, category_id = _setup(test_client)

    _create_transaction(
        test_client, token, account_id, category_id,
        amount="75.00",
        status="pending",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    assert row["pending"] == "75.00"
    assert row["actual"] == "0.00"


def test_plan_excludes_schedules_starting_after_month_end(test_client) -> None:
    """
    A schedule whose start_date is after the last day of the target month
    should not contribute any planned amount to that month's plan.

    In this test the schedule starts in March 2026 and we query January 2026.
    With no transactions either, the category should not appear in the rows.
    """
    token, account_id, category_id = _setup(test_client)

    _create_schedule(
        test_client, token, account_id, category_id,
        amount="999.00",
        frequency="monthly",
        start_date="2026-03-01",  # Starts in March — must not fire in January
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    # No row should exist for this category — no planned, no actual, no pending
    category_row = next(
        (r for r in response.json()["rows"] if r["category_id"] == category_id),
        None,
    )
    assert category_row is None


def test_plan_returns_zero_remaining_when_actual_equals_planned(test_client) -> None:
    """
    When the actual spend exactly equals the planned amount, remaining should
    be 0.00. This confirms the remaining = planned - actual calculation.
    """
    token, account_id, category_id = _setup(test_client)

    _create_schedule(
        test_client, token, account_id, category_id,
        amount="200.00",
        frequency="monthly",
        start_date="2026-01-01",
    )
    _create_transaction(
        test_client, token, account_id, category_id,
        amount="200.00",
        status="cleared",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    assert row["planned"] == "200.00"
    assert row["actual"] == "200.00"
    assert row["remaining"] == "0.00"


def test_plan_shows_categories_with_transactions_even_without_schedules(test_client) -> None:
    """
    A category that has transactions but no schedule should still appear in
    the plan rows. Actual spend exists even if nothing was planned for it.

    This covers unplanned expenses — the plan view must surface them so the
    user can see where unbudgeted money went.
    """
    token, account_id, category_id = _setup(test_client)

    # No schedule — just a transaction
    _create_transaction(
        test_client, token, account_id, category_id,
        amount="42.00",
        status="cleared",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(
        (r for r in response.json()["rows"] if r["category_id"] == category_id),
        None,
    )
    assert row is not None
    assert row["actual"] == "42.00"
    assert row["planned"] == "0.00"


# =============================================================================
# Recurrence engine tests
# =============================================================================


def test_plan_weekly_schedule_counted_correctly(test_client) -> None:
    """
    A weekly schedule should be counted once per occurrence in the month.

    January 2026 has 5 Mondays (5th, 12th, 19th, 26th) — wait, let's check:
    Jan 1 = Thursday. So Thursdays in January 2026: 1, 8, 15, 22, 29 — five of them.
    A weekly schedule starting 2026-01-01 (Thursday) with interval=1 fires on
    1st, 8th, 15th, 22nd, 29th → 5 occurrences.
    planned = 5 × 50.00 = 250.00
    """
    token, account_id, category_id = _setup(test_client)

    _create_schedule(
        test_client, token, account_id, category_id,
        amount="50.00",
        frequency="weekly",
        interval=1,
        start_date="2026-01-01",  # Thursday — recurs every Thursday
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    # Jan 1 is a Thursday. Thursdays in Jan 2026: 1, 8, 15, 22, 29 = 5 occurrences
    assert row["planned"] == "250.00"


def test_plan_annually_schedule_only_in_correct_month(test_client) -> None:
    """
    An annual schedule fires only in the calendar month matching start_date.month.
    A schedule starting in March should NOT appear in a January plan.
    """
    token, account_id, category_id = _setup(test_client)

    # Annual schedule in March — must not fire in January
    _create_schedule(
        test_client, token, account_id, category_id,
        amount="1200.00",
        frequency="annually",
        start_date="2026-03-15",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    category_row = next(
        (r for r in response.json()["rows"] if r["category_id"] == category_id),
        None,
    )
    # No activity in January — row should be absent
    assert category_row is None

    # But it SHOULD appear in March
    march_response = test_client.get("/api/v1/plan/2026/3", headers=_auth_headers(token))
    march_row = next(r for r in march_response.json()["rows"] if r["category_id"] == category_id)
    assert march_row["planned"] == "1200.00"


def test_annual_plan_returns_12_months(test_client) -> None:
    """
    GET /api/v1/plan/{year} should return an AnnualPlan with exactly 12
    MonthlyPlan objects — one per calendar month, in order January through
    December. Each month object must carry the correct year and month number.
    """
    token, _, _ = _setup(test_client)

    response = test_client.get("/api/v1/plan/2026", headers=_auth_headers(token))

    assert response.status_code == 200
    body = response.json()
    assert body["year"] == 2026
    assert len(body["months"]) == 12
    for i, month_plan in enumerate(body["months"]):
        assert month_plan["year"] == 2026
        assert month_plan["month"] == i + 1


def test_plan_row_includes_schedule_names(test_client) -> None:
    """
    Each PlanRow should include a 'schedules' list containing the individual
    schedules that contribute to the planned amount. Each entry has the
    schedule's id, name, and its planned contribution for the month.

    This powers the frontend expand/collapse feature that shows users which
    schedules make up a category's planned total.
    """
    token, account_id, category_id = _setup(test_client)

    schedule = _create_schedule(
        test_client, token, account_id, category_id,
        name="Rent",
        amount="950.00",
        frequency="monthly",
        start_date="2026-01-01",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)

    assert len(row["schedules"]) == 1
    sched = row["schedules"][0]
    assert sched["schedule_id"] == schedule["id"]
    assert sched["schedule_name"] == "Rent"
    assert sched["planned"] == "950.00"


def test_schedule_group_appears_in_plan_row(test_client) -> None:
    """
    When a schedule has a group field and no budget exists for that category,
    the PlanRow should use the schedule's group as a fallback.
    """
    token, account_id, category_id = _setup(test_client)

    _create_schedule(
        test_client, token, account_id, category_id,
        name="UK Rent", amount="950.00", frequency="monthly",
        start_date="2026-01-01", group="UK",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    assert row["group"] == "UK"


def test_income_category_appears_in_plan_with_is_income(test_client) -> None:
    """
    Categories marked as is_income should have is_income=True in the PlanRow.
    The Salary category (seeded as is_income=True) should reflect this.
    """
    token, account_id, _ = _setup(test_client)

    # Get the Salary category (seeded as income)
    categories = test_client.get(
        "/api/v1/categories", headers=_auth_headers(token),
    ).json()
    salary_cat = next((c for c in categories if c["name"] == "Salary"), None)
    assert salary_cat is not None
    assert salary_cat["is_income"] is True

    # Create a schedule for the salary category
    _create_schedule(
        test_client, token, account_id, salary_cat["id"],
        name="Monthly Salary", amount="3000.00",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))
    row = next(r for r in response.json()["rows"] if r["category_id"] == salary_cat["id"])
    assert row["is_income"] is True


def test_plan_includes_parent_category_when_only_child_is_active(test_client) -> None:
    """
    When a child category has activity (a transaction or budget) but its
    parent category has none of its own, the parent must still appear in
    the plan rows as a synthetic zero-amount row.

    Without this, the frontend can't render the parent/child hierarchy —
    the child would appear as an orphan top-level row instead of nesting
    under the parent header.

    This covers the Step 7b parent-inclusion logic in plan.py.
    """
    token = _register_and_login(test_client)
    account_id = _create_account(test_client, token)

    # Create a user-defined parent category — name chosen to avoid colliding
    # with any seeded system category.
    parent_resp = test_client.post(
        "/api/v1/categories",
        json={"name": "Test Parent Group"},
        headers=_auth_headers(token),
    )
    assert parent_resp.status_code == 201, parent_resp.json()
    parent_id = parent_resp.json()["id"]

    # Create a child category under the parent
    child_resp = test_client.post(
        "/api/v1/categories",
        json={"name": "Test Child Category", "parent_category_id": parent_id},
        headers=_auth_headers(token),
    )
    assert child_resp.status_code == 201, child_resp.json()
    child_id = child_resp.json()["id"]

    # Activity on the child only — nothing on the parent
    _create_transaction(
        test_client, token, account_id, child_id,
        amount="25.00",
        status="cleared",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))
    assert response.status_code == 200
    rows = response.json()["rows"]

    # Child row present with its actual spend
    child_row = next((r for r in rows if r["category_id"] == child_id), None)
    assert child_row is not None
    assert child_row["actual"] == "25.00"
    assert child_row["parent_category_id"] == parent_id

    # Parent row also present, with all-zero amounts (synthetic row for hierarchy)
    parent_row = next((r for r in rows if r["category_id"] == parent_id), None)
    assert parent_row is not None, "Parent category row missing from plan response"
    assert parent_row["planned"] == "0.00"
    assert parent_row["actual"] == "0.00"
    assert parent_row["pending"] == "0.00"
    assert parent_row["parent_category_id"] is None


def test_plan_schedule_excluded_after_end_date(test_client) -> None:
    """
    A schedule whose end_date falls before the first day of the target month
    should not contribute any planned amount.

    The schedule here runs January–February 2026 (end_date=2026-02-28).
    Querying March 2026 should return no planned amount for this category.
    """
    token, account_id, category_id = _setup(test_client)

    _create_schedule(
        test_client, token, account_id, category_id,
        amount="300.00",
        frequency="monthly",
        start_date="2026-01-01",
        end_date="2026-02-28",  # Ends before March — must not fire in March
    )

    # January: should fire (within range)
    jan_response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))
    jan_row = next(r for r in jan_response.json()["rows"] if r["category_id"] == category_id)
    assert jan_row["planned"] == "300.00"

    # March: end_date < 2026-03-01, so must not fire
    march_response = test_client.get("/api/v1/plan/2026/3", headers=_auth_headers(token))
    march_row = next(
        (r for r in march_response.json()["rows"] if r["category_id"] == category_id),
        None,
    )
    assert march_row is None


def test_category_group_appears_in_plan_row(test_client) -> None:
    """
    When a category has a group set and there is no budget or schedule group
    to override it, the category's group should be used as a fallback in the
    PlanRow. This is the lowest-priority group source:
    budget group → schedule group → category group → None.
    """
    token, account_id, _ = _setup(test_client)

    # Create a category with group="UK"
    cat_resp = test_client.post(
        "/api/v1/categories",
        json={"name": "Test Grouped Cat", "group": "UK"},
        headers=_auth_headers(token),
    )
    assert cat_resp.status_code == 201
    cat_id = cat_resp.json()["id"]

    # Create a transaction (no budget, no schedule) so the category appears
    _create_transaction(
        test_client, token, account_id, cat_id,
        amount="50.00", status="cleared",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))
    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == cat_id)
    assert row["group"] == "UK"


def test_inactive_schedule_still_contributes_to_plan_within_date_range(test_client) -> None:
    """
    An inactive schedule should still contribute to planned amounts as long
    as it falls within the month's date range. The active flag controls UI
    visibility on the Schedules page, not plan calculations.

    Schedule: Jan 2026 – May 2026, active=False, monthly £200.
    - March 2026 (within range): planned should include £200.
    - June 2026 (past end_date): planned should NOT include it.
    """
    token, account_id, category_id = _setup(test_client)

    _create_schedule(
        test_client, token, account_id, category_id,
        amount="200.00",
        frequency="monthly",
        start_date="2026-01-01",
        end_date="2026-05-31",
        active=False,
    )

    # March: within date range — should still appear in planned totals
    march_resp = test_client.get("/api/v1/plan/2026/3", headers=_auth_headers(token))
    assert march_resp.status_code == 200
    march_row = next(
        (r for r in march_resp.json()["rows"] if r["category_id"] == category_id),
        None,
    )
    assert march_row is not None, "Inactive schedule should still contribute to plan"
    assert march_row["planned"] == "200.00"

    # June: past end_date — should NOT appear
    june_resp = test_client.get("/api/v1/plan/2026/6", headers=_auth_headers(token))
    assert june_resp.status_code == 200
    june_row = next(
        (r for r in june_resp.json()["rows"] if r["category_id"] == category_id),
        None,
    )
    assert june_row is None


# =============================================================================
# Direction: money in vs money out within a category
# =============================================================================


def _create_category(test_client, token: str, name: str, **kwargs) -> str:
    """Create a category and return its id."""
    response = test_client.post(
        "/api/v1/categories",
        json={"name": name, **kwargs},
        headers=_auth_headers(token),
    )
    assert response.status_code == 201, response.json()
    return response.json()["id"]


def _january_row(test_client, token: str, category_id: str) -> dict:
    """The category's row in the January 2026 plan."""
    body = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token)).json()
    return next(r for r in body["rows"] if r["category_id"] == category_id)


def test_plan_income_reduces_actual_in_expense_category(test_client) -> None:
    """
    Money back in an expense category (e.g. a friend paying their share of
    tickets, or a refund the bank sends as income) lowers what was spent.
    """
    token, account_id, _ = _setup(test_client)
    category_id = _create_category(test_client, token, "Shows")
    _create_schedule(test_client, token, account_id, category_id, amount="280.00")
    _create_transaction(test_client, token, account_id, category_id, amount="1395.01")
    _create_transaction(
        test_client, token, account_id, category_id,
        amount="385.00", transaction_type="income",
    )

    row = _january_row(test_client, token, category_id)

    assert row["actual"] == "1010.01"
    assert row["remaining"] == "-730.01"


def test_plan_refund_reduces_actual_in_expense_category(test_client) -> None:
    """A refund (linked to its purchase) lowers what was spent."""
    token, account_id, _ = _setup(test_client)
    category_id = _create_category(test_client, token, "Clothes")
    purchase = _create_transaction(test_client, token, account_id, category_id, amount="80.00")
    _create_transaction(
        test_client, token, account_id, category_id,
        amount="30.00", transaction_type="refund", parent_transaction_id=purchase["id"],
    )

    assert _january_row(test_client, token, category_id)["actual"] == "50.00"


def test_plan_income_reduces_pending_in_expense_category(test_client) -> None:
    """Pending follows the same rule, so a row doesn't jump when it clears."""
    token, account_id, _ = _setup(test_client)
    category_id = _create_category(test_client, token, "Shows")
    _create_transaction(test_client, token, account_id, category_id, amount="100.00", status="pending")
    _create_transaction(
        test_client, token, account_id, category_id,
        amount="40.00", transaction_type="income", status="pending",
    )

    assert _january_row(test_client, token, category_id)["pending"] == "60.00"


def test_plan_split_income_reduces_actual_in_expense_category(test_client) -> None:
    """Each split follows its parent transaction's direction."""
    token, account_id, _ = _setup(test_client)
    shows = _create_category(test_client, token, "Shows")
    meals = _create_category(test_client, token, "Meals")
    _create_transaction(test_client, token, account_id, shows, amount="100.00")
    _create_transaction(test_client, token, account_id, meals, amount="50.00")
    response = test_client.post(
        "/api/v1/transactions",
        json={
            "date": "2026-01-20",
            "amount": "35.00",
            "transaction_type": "income",
            "status": "cleared",
            "account_id": account_id,
            "is_split": True,
            "splits": [
                {"category_id": shows, "amount": "25.00"},
                {"category_id": meals, "amount": "10.00"},
            ],
        },
        headers=_auth_headers(token),
    )
    assert response.status_code == 201, response.json()

    assert _january_row(test_client, token, shows)["actual"] == "75.00"
    assert _january_row(test_client, token, meals)["actual"] == "40.00"


def test_plan_income_category_actual_is_money_in_less_money_out(test_client) -> None:
    """
    Income categories count the other way: money in is positive, and money
    out (e.g. a salary overpayment paid back) lowers it.
    """
    token, account_id, _ = _setup(test_client)
    category_id = _create_category(test_client, token, "Wages", is_income=True)
    _create_transaction(
        test_client, token, account_id, category_id,
        amount="2000.00", transaction_type="income",
    )
    _create_transaction(test_client, token, account_id, category_id, amount="150.00")

    assert _january_row(test_client, token, category_id)["actual"] == "1850.00"


def test_plan_child_of_income_parent_counts_money_in_as_positive(test_client) -> None:
    """
    A child inherits income from its parent, the same rule the frontend uses
    (incomeCategoryIds in lib/cashFlow.ts), even without its own flag.
    """
    token, account_id, _ = _setup(test_client)
    parent_id = _create_category(test_client, token, "Earnings", is_income=True)
    child_id = _create_category(test_client, token, "Tips", parent_category_id=parent_id)
    _create_transaction(
        test_client, token, account_id, child_id,
        amount="60.00", transaction_type="income",
    )

    assert _january_row(test_client, token, child_id)["actual"] == "60.00"
