# tests/test_snapshots.py
#
# Purpose: Tests for /api/v1/snapshots — a dated, read-only copy of a year's
# plan and every account balance.
#
# The point of a snapshot is that later edits can't change it, so most tests
# take one, change the live data, then read the snapshot back.

from datetime import date


def _register_and_login(test_client, email="user@example.com", password="securepassword"):
    test_client.post("/api/v1/auth/register", json={"email": email, "password": password})
    resp = test_client.post("/api/v1/auth/login", json={"email": email, "password": password})
    return resp.json()["access_token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _post(test_client, token, path, body):
    resp = test_client.post(f"/api/v1/{path}", json=body, headers=_auth(token))
    assert resp.status_code == 201, resp.json()
    return resp.json()


def _category(test_client, token, name, **kwargs):
    return _post(test_client, token, "categories", {"name": name, **kwargs})["id"]


def _budget(test_client, token, category_id, amount="100.00", year=2027, **kwargs):
    return _post(test_client, token, "budgets", {
        "category_id": category_id, "default_amount": amount, "year": year, **kwargs,
    })


def _take(test_client, token, year=2027, **kwargs):
    return _post(test_client, token, "snapshots", {"year": year, **kwargs})


def _get(test_client, token, snapshot_id):
    resp = test_client.get(f"/api/v1/snapshots/{snapshot_id}", headers=_auth(token))
    assert resp.status_code == 200, resp.json()
    return resp.json()


def _only_category(snapshot):
    assert len(snapshot["data"]["categories"]) == 1, snapshot["data"]["categories"]
    return snapshot["data"]["categories"][0]


# --- Auth and ownership ---


def test_snapshots_require_auth(test_client):
    assert test_client.get("/api/v1/snapshots").status_code == 401
    assert test_client.post("/api/v1/snapshots", json={"year": 2027}).status_code == 401


def test_other_users_snapshots_are_not_found(test_client):
    owner = _register_and_login(test_client)
    other = _register_and_login(test_client, email="other@example.com")
    url = f"/api/v1/snapshots/{_take(test_client, owner)['id']}"

    assert test_client.get("/api/v1/snapshots", headers=_auth(other)).json() == []
    assert test_client.get(url, headers=_auth(other)).status_code == 404
    assert test_client.delete(url, headers=_auth(other)).status_code == 404
    assert test_client.get(url, headers=_auth(owner)).status_code == 200


def test_snapshot_only_holds_own_data(test_client):
    other = _register_and_login(test_client, email="other@example.com")
    _budget(test_client, other, _category(test_client, other, "Theirs"))
    _post(test_client, other, "accounts", {"name": "Theirs", "account_type": "checking"})

    data = _take(test_client, _register_and_login(test_client))["data"]
    assert data["categories"] == []
    assert data["accounts"] == []


# --- Label and year ---


def test_label_is_trimmed_and_blank_is_none(test_client):
    token = _register_and_login(test_client)
    assert _take(test_client, token, label="  Start of 2027 ")["label"] == "Start of 2027"
    assert _take(test_client, token, label="   ")["label"] is None
    assert _take(test_client, token)["label"] is None


def test_rejects_long_label_and_implausible_year(test_client):
    token = _register_and_login(test_client)
    for body in ({"year": 2027, "label": "x" * 101}, {"year": 1999}, {"year": 2101}, {}):
        resp = test_client.post("/api/v1/snapshots", json=body, headers=_auth(token))
        assert resp.status_code == 422, body


# --- Plan ---


def test_plan_holds_twelve_months_with_overrides(test_client):
    token = _register_and_login(test_client)
    budget = _budget(test_client, token, _category(test_client, token, "Food shop"))
    resp = test_client.post(
        f"/api/v1/budgets/{budget['id']}/overrides",
        json={"month": 12, "amount": "250.00"}, headers=_auth(token),
    )
    assert resp.status_code in (200, 201), resp.json()

    category = _only_category(_take(test_client, token))
    assert category["planned"] == ["100.00"] * 11 + ["250.00"]


def test_plan_includes_schedules(test_client):
    token = _register_and_login(test_client)
    account = _post(test_client, token, "accounts", {"name": "Main", "account_type": "checking"})
    category_id = _category(test_client, token, "Gym")
    _post(test_client, token, "schedules", {
        "name": "Gym", "amount": "30.00", "account_id": account["id"],
        "category_id": category_id, "frequency": "monthly", "start_date": "2027-03-05",
    })
    assert _only_category(_take(test_client, token))["planned"] == ["0.00"] * 2 + ["30.00"] * 10


def test_plan_only_covers_the_chosen_year(test_client):
    token = _register_and_login(test_client)
    _budget(test_client, token, _category(test_client, token, "Food shop"), year=2026)
    assert _take(test_client, token, year=2027)["data"]["categories"] == []


def test_categories_with_nothing_planned_are_left_out(test_client):
    token = _register_and_login(test_client)
    account = _post(test_client, token, "accounts", {"name": "Main", "account_type": "checking"})
    _post(test_client, token, "transactions", {
        "account_id": account["id"], "category_id": _category(test_client, token, "Surprise"),
        "date": "2027-01-01", "amount": "9.00", "transaction_type": "expense", "status": "cleared",
    })
    assert _take(test_client, token)["data"]["categories"] == []


def test_category_carries_parent_name_group_and_inherited_income(test_client):
    token = _register_and_login(test_client)
    parent_id = _category(test_client, token, "Money in", is_income=True)
    child_id = _category(test_client, token, "Consulting", parent_category_id=parent_id)
    _budget(test_client, token, child_id, group="España")

    assert _only_category(_take(test_client, token)) == {
        "category_id": child_id,
        "name": "Consulting",
        "parent_name": "Money in",
        "group": "España",
        "is_income": True,
        "planned": ["100.00"] * 12,
    }


def test_holds_opening_balances(test_client):
    token = _register_and_login(test_client)
    resp = test_client.post("/api/v1/opening-balances", json={
        "group": "España", "year": 2027, "opening_balance": "500.00", "currency": "EUR",
    }, headers=_auth(token))
    assert resp.status_code in (200, 201), resp.json()
    assert _take(test_client, token)["data"]["opening_balances"] == [
        {"group": "España", "opening_balance": "500.00", "currency": "EUR"},
    ]


# --- Balances ---


def test_balances_match_the_accounts_page(test_client):
    token = _register_and_login(test_client)
    for name, account_type in [("Main", "checking"), ("Amex", "credit_card")]:
        account = _post(test_client, token, "accounts", {
            "name": name, "account_type": account_type, "current_balance": "100.00",
        })
        for amount, status in [("30.00", "cleared"), ("5.00", "pending")]:
            _post(test_client, token, "transactions", {
                "account_id": account["id"], "date": date.today().isoformat(),
                "amount": amount, "transaction_type": "expense", "status": status,
            })

    snapshot = {a["name"]: a["balance"] for a in _take(test_client, token)["data"]["accounts"]}
    live = test_client.get("/api/v1/accounts", headers=_auth(token)).json()
    assert snapshot == {"Main": "70.00", "Amex": "130.00"}
    assert snapshot == {a["name"]: a["calculated_balance"] for a in live}


# --- Later edits don't change it ---


def test_later_edits_do_not_change_a_snapshot(test_client):
    token = _register_and_login(test_client)
    category_id = _category(test_client, token, "Food shop")
    budget = _budget(test_client, token, category_id)
    account = _post(test_client, token, "accounts", {
        "name": "Main", "account_type": "checking", "current_balance": "100.00",
    })
    before = _take(test_client, token)

    for method, path, body in [
        ("PUT", f"budgets/{budget['id']}", {"default_amount": "999.00"}),
        ("PUT", f"categories/{category_id}", {"name": "Renamed"}),
        ("PUT", f"accounts/{account['id']}", {"name": "Renamed", "current_balance": "1.00"}),
        ("DELETE", f"budgets/{budget['id']}", None),
        ("DELETE", f"categories/{category_id}", None),
        ("DELETE", f"accounts/{account['id']}", None),
    ]:
        resp = test_client.request(method, f"/api/v1/{path}", json=body, headers=_auth(token))
        assert resp.status_code in (200, 204), (method, path, resp.text)

    after = _get(test_client, token, before["id"])
    assert after["data"] == before["data"]
    assert after["data"]["version"] == 1


def test_snapshots_cannot_be_edited(test_client):
    token = _register_and_login(test_client)
    url = f"/api/v1/snapshots/{_take(test_client, token)['id']}"
    for method in ("PUT", "PATCH"):
        assert test_client.request(method, url, json={}, headers=_auth(token)).status_code == 405


# --- List and delete ---


def test_list_is_newest_first_without_the_data(test_client):
    token = _register_and_login(test_client)
    first = _take(test_client, token, label="First")
    _take(test_client, token, label="Second", year=2028)

    listed = test_client.get("/api/v1/snapshots", headers=_auth(token)).json()
    assert [(s["label"], s["year"]) for s in listed] == [("Second", 2028), ("First", 2027)]
    assert set(listed[0]) == {"id", "label", "year", "taken_at"}
    assert listed[1]["id"] == first["id"]


def test_delete(test_client):
    token = _register_and_login(test_client)
    url = f"/api/v1/snapshots/{_take(test_client, token)['id']}"
    assert test_client.delete(url, headers=_auth(token)).status_code == 204
    assert test_client.get(url, headers=_auth(token)).status_code == 404
    assert test_client.delete(url, headers=_auth(token)).status_code == 404
