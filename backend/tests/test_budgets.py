# tests/test_budgets.py
#
# Purpose: Tests for the Budgets endpoints and plan integration.
#
# Test coverage:
#   - Create: budget returns 201 with correct fields
#   - Duplicate: same category + year returns 409
#   - List: filtered by year query param
#   - Get: single budget includes overrides
#   - Update: default_amount changes
#   - Delete: hard delete (budget gone, not soft-deleted)
#   - Override: upsert a month override
#   - Plan integration: budget amounts appear in planned totals
#   - Plan integration: override amount used instead of default when set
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


def _create_budget(test_client, token: str, category_id: str, **kwargs) -> dict:
    """Create a budget and return the response body."""
    defaults = {
        "category_id": category_id,
        "year": 2026,
        "default_amount": "150.00",
    }
    response = test_client.post(
        "/api/v1/budgets",
        json={**defaults, **kwargs},
        headers=_auth_headers(token),
    )
    assert response.status_code == 201, f"Budget create failed: {response.json()}"
    return response.json()


# =============================================================================
# CRUD tests
# =============================================================================


def test_create_budget_returns_201(test_client) -> None:
    """
    Creating a valid budget should return 201 with the expected fields.
    Default currency is GBP.
    """
    token, _, category_id = _setup(test_client)

    budget = _create_budget(test_client, token, category_id)

    assert budget["default_amount"] == "150.00"
    assert budget["currency"] == "GBP"
    assert budget["year"] == 2026
    assert budget["category_id"] == category_id
    assert "id" in budget
    assert "user_id" in budget
    assert "created_at" in budget
    assert budget["overrides"] == []


def test_create_duplicate_budget_returns_409(test_client) -> None:
    """
    Attempting to create a second budget for the same category and year
    should return 409 Conflict — enforced by the unique constraint.
    """
    token, _, category_id = _setup(test_client)

    _create_budget(test_client, token, category_id)

    # Second create for the same category + year → 409
    response = test_client.post(
        "/api/v1/budgets",
        json={"category_id": category_id, "year": 2026, "default_amount": "200.00"},
        headers=_auth_headers(token),
    )
    assert response.status_code == 409


def test_list_budgets_filtered_by_year(test_client) -> None:
    """
    GET /api/v1/budgets?year=2026 should return only budgets for that year.
    Budgets for other years should be excluded.
    """
    token, _, category_id = _setup(test_client)

    # Get a second category for the second budget (unique constraint: user+category+year)
    categories = test_client.get(
        "/api/v1/categories",
        headers=_auth_headers(token),
    ).json()
    category_id_2 = categories[1]["id"]

    _create_budget(test_client, token, category_id, year=2026)
    _create_budget(test_client, token, category_id_2, year=2027)

    response = test_client.get(
        "/api/v1/budgets?year=2026",
        headers=_auth_headers(token),
    )

    assert response.status_code == 200
    body = response.json()
    assert len(body) == 1
    assert body[0]["year"] == 2026


def test_get_budget_includes_overrides(test_client) -> None:
    """
    GET /api/v1/budgets/{id} should include the budget's monthly overrides.
    """
    token, _, category_id = _setup(test_client)
    budget = _create_budget(test_client, token, category_id)

    # Add an override for March
    test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides",
        json={"month": 3, "amount": "250.00"},
        headers=_auth_headers(token),
    )

    response = test_client.get(
        f"/api/v1/budgets/{budget['id']}",
        headers=_auth_headers(token),
    )

    assert response.status_code == 200
    body = response.json()
    assert len(body["overrides"]) == 1
    assert body["overrides"][0]["month"] == 3
    assert body["overrides"][0]["amount"] == "250.00"


def test_update_budget_default_amount(test_client) -> None:
    """
    PUT /api/v1/budgets/{id} should update the default_amount.
    """
    token, _, category_id = _setup(test_client)
    budget = _create_budget(test_client, token, category_id, default_amount="100.00")

    response = test_client.put(
        f"/api/v1/budgets/{budget['id']}",
        json={"default_amount": "200.00"},
        headers=_auth_headers(token),
    )

    assert response.status_code == 200
    assert response.json()["default_amount"] == "200.00"


def test_delete_budget(test_client) -> None:
    """
    DELETE /api/v1/budgets/{id} should hard-delete the budget.
    A subsequent GET should return 404.
    """
    token, _, category_id = _setup(test_client)
    budget = _create_budget(test_client, token, category_id)

    delete_response = test_client.delete(
        f"/api/v1/budgets/{budget['id']}",
        headers=_auth_headers(token),
    )
    assert delete_response.status_code == 204

    get_response = test_client.get(
        f"/api/v1/budgets/{budget['id']}",
        headers=_auth_headers(token),
    )
    assert get_response.status_code == 404


def test_set_month_override(test_client) -> None:
    """
    POST /api/v1/budgets/{id}/overrides should upsert a month override.
    Calling it twice for the same month should update the existing override
    (not create a duplicate).
    """
    token, _, category_id = _setup(test_client)
    budget = _create_budget(test_client, token, category_id, default_amount="100.00")

    # First override for January
    response1 = test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides",
        json={"month": 1, "amount": "200.00"},
        headers=_auth_headers(token),
    )
    assert response1.status_code == 201
    overrides = response1.json()["overrides"]
    assert len(overrides) == 1
    assert overrides[0]["amount"] == "200.00"

    # Upsert the same month — should update, not create a second
    response2 = test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides",
        json={"month": 1, "amount": "300.00"},
        headers=_auth_headers(token),
    )
    assert response2.status_code == 201
    overrides = response2.json()["overrides"]
    assert len(overrides) == 1
    assert overrides[0]["amount"] == "300.00"


# =============================================================================
# Plan integration tests
# =============================================================================


def test_plan_includes_budget_amounts(test_client) -> None:
    """
    A budget's default_amount should appear in the plan view's planned total
    for the corresponding category. Budget amounts and schedule amounts are
    additive — both contribute to planned.
    """
    token, _, category_id = _setup(test_client)

    _create_budget(
        test_client, token, category_id,
        year=2026,
        default_amount="250.00",
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    assert row["planned"] == "250.00"


def test_plan_uses_override_amount_when_set(test_client) -> None:
    """
    When a BudgetOverride exists for the target month, the plan view should
    use the override amount instead of the budget's default_amount.
    """
    token, _, category_id = _setup(test_client)

    budget = _create_budget(
        test_client, token, category_id,
        year=2026,
        default_amount="100.00",
    )

    # Override January to 400.00
    test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides",
        json={"month": 1, "amount": "400.00"},
        headers=_auth_headers(token),
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    # Should use the override (400), not the default (100)
    assert row["planned"] == "400.00"


def test_plan_row_includes_budget_group(test_client) -> None:
    """
    PlanRow should include the budget's group field so the frontend can
    display group section headers (e.g. "UK", "España", "General").
    """
    token, _, category_id = _setup(test_client)

    _create_budget(test_client, token, category_id, group="UK")

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    assert row["group"] == "UK"


def test_plan_row_budgeted_is_the_budget_part_of_planned(test_client) -> None:
    """
    PlanRow.budgeted is the budget's share of planned (override or default),
    without schedules or reallocations, so the Annual view can tell a client
    where each part of a planned figure comes from.
    """
    token, account_id, category_id = _setup(test_client)
    other_id = _second_category_id(test_client, token)

    budget = _create_budget(test_client, token, category_id, default_amount="250.00")
    test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides",
        json={"month": 1, "amount": "200.00"},
        headers=_auth_headers(token),
    )
    test_client.post(
        "/api/v1/schedules",
        json={
            "name": "Gym", "amount": "100.00", "frequency": "monthly",
            "start_date": "2026-01-01", "account_id": account_id, "category_id": category_id,
        },
        headers=_auth_headers(token),
    )
    test_client.post(
        "/api/v1/reallocations",
        json={
            "from_category_id": category_id, "to_category_id": other_id,
            "amount": "30.00", "reason": "Birthday", "month": 1, "year": 2026,
        },
        headers=_auth_headers(token),
    )

    rows = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token)).json()["rows"]
    row = next(r for r in rows if r["category_id"] == category_id)
    other = next(r for r in rows if r["category_id"] == other_id)

    assert row["planned"] == "270.00"     # 200 override + 100 schedule − 30 moved away
    assert row["budgeted"] == "200.00"
    assert other["planned"] == "30.00"    # reallocation only
    assert other["budgeted"] == "0.00"


def test_plan_row_budgeted_follows_the_group_filter(test_client) -> None:
    """A budget filtered out by ?group= is not counted in budgeted either."""
    token, account_id, category_id = _setup(test_client)
    _create_budget(test_client, token, category_id, default_amount="250.00", group="UK")
    # A schedule keeps the row in the plan (schedules aren't group-filtered)
    test_client.post(
        "/api/v1/schedules",
        json={
            "name": "Gym", "amount": "100.00", "frequency": "monthly",
            "start_date": "2026-01-01", "account_id": account_id, "category_id": category_id,
        },
        headers=_auth_headers(token),
    )

    rows = test_client.get(
        "/api/v1/plan/2026/1", params={"group": "España"}, headers=_auth_headers(token),
    ).json()["rows"]
    row = next(r for r in rows if r["category_id"] == category_id)

    assert row["planned"] == "100.00"
    assert row["budgeted"] == "0.00"


def test_plan_row_group_is_null_without_budget(test_client) -> None:
    """
    Categories that only have transactions (no budget) should have group=null
    in the PlanRow.
    """
    token, account_id, category_id = _setup(test_client)

    # Create a transaction but no budget
    test_client.post(
        "/api/v1/transactions",
        json={
            "account_id": account_id,
            "category_id": category_id,
            "date": "2026-01-15",
            "amount": "50.00",
            "transaction_type": "expense",
            "status": "cleared",
        },
        headers=_auth_headers(token),
    )

    response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))

    assert response.status_code == 200
    row = next(r for r in response.json()["rows"] if r["category_id"] == category_id)
    assert row["group"] is None


def test_plan_filtered_by_budget_group(test_client) -> None:
    """
    GET /api/v1/plan/2026/1?group=UK should include planned amounts only from
    budgets with group="UK". Budgets with a different group or no group should
    not contribute to planned totals.
    """
    token, _, _ = _setup(test_client)

    categories = test_client.get(
        "/api/v1/categories",
        headers=_auth_headers(token),
    ).json()
    cat_a = categories[0]["id"]
    cat_b = categories[1]["id"]

    # Budget A: group="UK"
    _create_budget(test_client, token, cat_a, default_amount="200.00", group="UK")
    # Budget B: group="España"
    _create_budget(test_client, token, cat_b, default_amount="300.00", group="España")

    # Without group filter — both appear
    all_response = test_client.get("/api/v1/plan/2026/1", headers=_auth_headers(token))
    all_rows = all_response.json()["rows"]
    assert any(r["category_id"] == cat_a for r in all_rows)
    assert any(r["category_id"] == cat_b for r in all_rows)

    # With group=UK — only budget A contributes planned amounts
    uk_response = test_client.get("/api/v1/plan/2026/1?group=UK", headers=_auth_headers(token))
    uk_rows = uk_response.json()["rows"]
    uk_a = next((r for r in uk_rows if r["category_id"] == cat_a), None)
    uk_b = next((r for r in uk_rows if r["category_id"] == cat_b), None)
    assert uk_a is not None
    assert uk_a["planned"] == "200.00"
    # cat_b has no schedule or transaction, so with group=UK filtering out
    # its budget, it should not appear in rows at all
    assert uk_b is None


def test_list_budgets_filtered_by_group(test_client) -> None:
    """
    GET /api/v1/budgets?group=UK should return only budgets with group="UK".
    """
    token, _, _ = _setup(test_client)

    categories = test_client.get(
        "/api/v1/categories",
        headers=_auth_headers(token),
    ).json()
    cat_a = categories[0]["id"]
    cat_b = categories[1]["id"]

    _create_budget(test_client, token, cat_a, group="UK")
    _create_budget(test_client, token, cat_b, group="España")

    response = test_client.get(
        "/api/v1/budgets?group=UK",
        headers=_auth_headers(token),
    )

    assert response.status_code == 200
    body = response.json()
    assert len(body) == 1
    assert body[0]["group"] == "UK"


def test_budget_response_includes_parent_category_id(test_client) -> None:
    """
    BudgetResponse should include parent_category_id, denormalised from the
    related Category. This lets the frontend render the parent/child
    hierarchy without a second API round-trip.

    - Top-level categories: parent_category_id is null.
    - Child categories: parent_category_id matches the parent.
    """
    token, _, _ = _setup(test_client)

    # Create a user-defined parent category — name avoids system-seed collision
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
        json={"name": "Test Child Cat", "parent_category_id": parent_id},
        headers=_auth_headers(token),
    )
    assert child_resp.status_code == 201, child_resp.json()
    child_id = child_resp.json()["id"]

    # Budget on the parent — parent_category_id should be null
    parent_budget = _create_budget(test_client, token, parent_id, default_amount="100.00")
    assert parent_budget["parent_category_id"] is None

    # Budget on the child — parent_category_id should match the parent
    child_budget = _create_budget(test_client, token, child_id, default_amount="50.00")
    assert child_budget["parent_category_id"] == parent_id

    # List endpoint must also populate parent_category_id
    list_resp = test_client.get(
        "/api/v1/budgets?year=2026",
        headers=_auth_headers(token),
    )
    assert list_resp.status_code == 200
    by_cat = {b["category_id"]: b for b in list_resp.json()}
    assert by_cat[parent_id]["parent_category_id"] is None
    assert by_cat[child_id]["parent_category_id"] == parent_id


def test_budget_with_notes(test_client) -> None:
    """Budgets should support an optional notes field."""
    token, _, category_id = _setup(test_client)
    budget = _create_budget(
        test_client, token, category_id,
        notes="Variable spending for groceries",
    )
    assert budget["notes"] == "Variable spending for groceries"

    # Update notes
    resp = test_client.put(
        f"/api/v1/budgets/{budget['id']}",
        json={"notes": "Updated note"},
        headers=_auth_headers(token),
    )
    assert resp.json()["notes"] == "Updated note"


def test_batch_override_upsert(test_client) -> None:
    """
    POST /api/v1/budgets/{id}/overrides/batch should upsert and delete
    overrides in a single transaction.

    - Create an override for month 1 via the single-month endpoint.
    - Batch: delete month 1, create months 2 and 3.
    - Assert month 1 gone, months 2 and 3 present.
    """
    token, _, category_id = _setup(test_client)
    budget = _create_budget(test_client, token, category_id)

    # Seed: set an override for January via the single endpoint
    test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides",
        json={"month": 1, "amount": "100.00"},
        headers=_auth_headers(token),
    )

    # Batch: delete January, upsert February and March
    response = test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides/batch",
        json={
            "overrides": [
                {"month": 1, "amount": None},
                {"month": 2, "amount": "200.00"},
                {"month": 3, "amount": "300.00"},
            ]
        },
        headers=_auth_headers(token),
    )

    assert response.status_code == 200
    overrides = response.json()["overrides"]
    months = {o["month"]: o["amount"] for o in overrides}
    assert 1 not in months
    assert months[2] == "200.00"
    assert months[3] == "300.00"


# =============================================================================
# Copy year (rollover) tests
# =============================================================================


def _copy_year(test_client, token: str, **kwargs):
    """POST /api/v1/budgets/copy-year with 2026 → 2027 defaults."""
    defaults = {"from_year": 2026, "to_year": 2027}
    return test_client.post(
        "/api/v1/budgets/copy-year",
        json={**defaults, **kwargs},
        headers=_auth_headers(token),
    )


def _second_category_id(test_client, token: str) -> str:
    """Return the second seeded system category id."""
    categories = test_client.get(
        "/api/v1/categories",
        headers=_auth_headers(token),
    ).json()
    return categories[1]["id"]


def test_copy_year_copies_budget_fields(test_client) -> None:
    """
    Copying 2026 → 2027 should create a 2027 budget with the same category,
    default_amount, currency, group and notes, and report the count.
    """
    token, _, category_id = _setup(test_client)
    _create_budget(
        test_client, token, category_id,
        default_amount="320.00", currency="EUR", group="España", notes="Mercadona",
    )

    response = _copy_year(test_client, token)

    assert response.status_code == 200
    assert response.json() == {"created": 1, "skipped": 0}

    budgets_2027 = test_client.get(
        "/api/v1/budgets?year=2027", headers=_auth_headers(token),
    ).json()
    assert len(budgets_2027) == 1
    copied = budgets_2027[0]
    assert copied["category_id"] == category_id
    assert copied["default_amount"] == "320.00"
    assert copied["currency"] == "EUR"
    assert copied["group"] == "España"
    assert copied["notes"] == "Mercadona"


def test_copy_year_leaves_source_year_untouched(test_client) -> None:
    """The 2026 budgets should still exist after copying them forward."""
    token, _, category_id = _setup(test_client)
    _create_budget(test_client, token, category_id)

    _copy_year(test_client, token)

    budgets_2026 = test_client.get(
        "/api/v1/budgets?year=2026", headers=_auth_headers(token),
    ).json()
    assert len(budgets_2026) == 1


def test_copy_year_excludes_overrides_by_default(test_client) -> None:
    """
    Overrides are usually one-offs (a big December), so by default the copy
    takes only default_amount and the new budget starts with no overrides.
    """
    token, _, category_id = _setup(test_client)
    budget = _create_budget(test_client, token, category_id)
    test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides",
        json={"month": 12, "amount": "500.00"},
        headers=_auth_headers(token),
    )

    _copy_year(test_client, token)

    copied = test_client.get(
        "/api/v1/budgets?year=2027", headers=_auth_headers(token),
    ).json()[0]
    assert copied["overrides"] == []


def test_copy_year_includes_overrides_when_requested(test_client) -> None:
    """include_overrides=true copies every month override onto the new budget."""
    token, _, category_id = _setup(test_client)
    budget = _create_budget(test_client, token, category_id)
    test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides/batch",
        json={"overrides": [
            {"month": 3, "amount": "450.00"},
            {"month": 12, "amount": "500.00"},
        ]},
        headers=_auth_headers(token),
    )

    _copy_year(test_client, token, include_overrides=True)

    copied = test_client.get(
        "/api/v1/budgets?year=2027", headers=_auth_headers(token),
    ).json()[0]
    months = {o["month"]: o["amount"] for o in copied["overrides"]}
    assert months == {3: "450.00", 12: "500.00"}


def test_copy_year_skips_categories_already_budgeted(test_client) -> None:
    """
    A category that already has a budget in the target year is left alone —
    its existing amount wins, and it's counted as skipped (no 409).
    """
    token, _, category_id = _setup(test_client)
    other_category_id = _second_category_id(test_client, token)
    _create_budget(test_client, token, category_id, default_amount="150.00")
    _create_budget(test_client, token, other_category_id, default_amount="80.00")
    _create_budget(test_client, token, category_id, year=2027, default_amount="999.00")

    response = _copy_year(test_client, token)

    assert response.json() == {"created": 1, "skipped": 1}
    budgets_2027 = {
        b["category_id"]: b["default_amount"]
        for b in test_client.get(
            "/api/v1/budgets?year=2027", headers=_auth_headers(token),
        ).json()
    }
    assert budgets_2027 == {category_id: "999.00", other_category_id: "80.00"}


def test_copy_year_is_idempotent(test_client) -> None:
    """Running the copy twice creates nothing the second time."""
    token, _, category_id = _setup(test_client)
    _create_budget(test_client, token, category_id)

    _copy_year(test_client, token)
    response = _copy_year(test_client, token)

    assert response.json() == {"created": 0, "skipped": 1}


def test_copy_year_skips_deleted_categories(test_client) -> None:
    """
    A budget whose category has since been soft-deleted isn't carried into
    the new year — it would be invisible and unreachable there.
    """
    token, _, _ = _setup(test_client)
    category = test_client.post(
        "/api/v1/categories",
        json={"name": "Old Gym"},
        headers=_auth_headers(token),
    ).json()
    _create_budget(test_client, token, category["id"])
    test_client.delete(
        f"/api/v1/categories/{category['id']}", headers=_auth_headers(token),
    )

    response = _copy_year(test_client, token)

    assert response.json() == {"created": 0, "skipped": 1}
    assert test_client.get(
        "/api/v1/budgets?year=2027", headers=_auth_headers(token),
    ).json() == []


def test_copy_year_only_copies_current_users_budgets(test_client) -> None:
    """Another user's 2026 budgets must never be copied into my 2027."""
    token_a, _, category_a = _setup(test_client, "a@example.com")
    token_b, _, _ = _setup(test_client, "b@example.com")
    _create_budget(test_client, token_a, category_a)

    response = _copy_year(test_client, token_b)

    assert response.json() == {"created": 0, "skipped": 0}
    assert test_client.get(
        "/api/v1/budgets?year=2027", headers=_auth_headers(token_a),
    ).json() == []


def test_copy_year_rejects_same_source_and_target(test_client) -> None:
    """Copying a year onto itself is meaningless — 422."""
    token, _, _ = _setup(test_client)

    response = _copy_year(test_client, token, to_year=2026)

    assert response.status_code == 422


def test_copy_year_requires_auth(test_client) -> None:
    response = test_client.post(
        "/api/v1/budgets/copy-year", json={"from_year": 2026, "to_year": 2027},
    )
    assert response.status_code in (401, 403)


def test_copy_year_returns_409_when_a_concurrent_copy_wins_the_race(test_client, monkeypatch) -> None:
    """
    Two copies at once (two tabs) both see the target year as empty; the
    second hits the unique constraint on commit. That must be a clean 409,
    not a 500. Simulated by inserting the conflicting row just before commit.
    """
    import uuid as uuid_

    from sqlalchemy.orm import Session

    from app.models.budget import Budget

    token, _, category_id = _setup(test_client)
    source = _create_budget(test_client, token, category_id)

    original_commit = Session.commit
    raced = False

    def racing_commit(self) -> None:
        nonlocal raced
        if not raced:
            raced = True
            self.add(Budget(
                user_id=uuid_.UUID(source["user_id"]),
                category_id=uuid_.UUID(category_id),
                year=2027,
                default_amount=1,
            ))
        original_commit(self)

    monkeypatch.setattr(Session, "commit", racing_commit)

    response = _copy_year(test_client, token)

    assert response.status_code == 409
    assert "try again" in response.json()["detail"]
