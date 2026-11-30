# tests/test_tracking_start.py
#
# Purpose: Tests for the user's "tracking start" date — the day they started
# recording every transaction. The Annual view treats months before it as
# planned (there are no real actuals to show), so the date travels with the
# annual plan response.
#
#   PUT /api/v1/plan/tracking-start  {tracking_start_date: date | null} → 200
#   GET /api/v1/plan/{year}          → includes tracking_start_date

import pytest


def _token(test_client, email: str = "user@example.com") -> str:
    test_client.post("/api/v1/auth/register", json={"email": email, "password": "securepassword"})
    response = test_client.post("/api/v1/auth/login", json={"email": email, "password": "securepassword"})
    return response.json()["access_token"]


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_annual_plan_tracking_start_defaults_to_null(test_client) -> None:
    token = _token(test_client)

    response = test_client.get("/api/v1/plan/2026", headers=_headers(token))

    assert response.status_code == 200
    assert response.json()["tracking_start_date"] is None


def test_set_tracking_start_returns_it_and_annual_plan_includes_it(test_client) -> None:
    token = _token(test_client)

    put = test_client.put(
        "/api/v1/plan/tracking-start",
        json={"tracking_start_date": "2026-11-01"},
        headers=_headers(token),
    )

    assert put.status_code == 200
    assert put.json() == {"tracking_start_date": "2026-11-01"}
    plan = test_client.get("/api/v1/plan/2026", headers=_headers(token)).json()
    assert plan["tracking_start_date"] == "2026-11-01"


def test_clear_tracking_start_with_null(test_client) -> None:
    token = _token(test_client)
    test_client.put("/api/v1/plan/tracking-start", json={"tracking_start_date": "2026-11-01"}, headers=_headers(token))

    put = test_client.put("/api/v1/plan/tracking-start", json={"tracking_start_date": None}, headers=_headers(token))

    assert put.status_code == 200
    assert test_client.get("/api/v1/plan/2026", headers=_headers(token)).json()["tracking_start_date"] is None


def test_tracking_start_is_per_user(test_client) -> None:
    alice = _token(test_client, "alice@example.com")
    bob = _token(test_client, "bob@example.com")
    test_client.put("/api/v1/plan/tracking-start", json={"tracking_start_date": "2026-11-01"}, headers=_headers(alice))

    assert test_client.get("/api/v1/plan/2026", headers=_headers(bob)).json()["tracking_start_date"] is None


def test_set_tracking_start_rejects_invalid_date(test_client) -> None:
    token = _token(test_client)

    response = test_client.put(
        "/api/v1/plan/tracking-start", json={"tracking_start_date": "not-a-date"}, headers=_headers(token),
    )

    assert response.status_code == 422


@pytest.mark.parametrize("bad_date", ["0020-02-01", "1999-12-31", "2101-01-01"])
def test_set_tracking_start_rejects_implausible_year(test_client, bad_date: str) -> None:
    # A half-typed year in a date input ("0020-…") is still a valid date
    token = _token(test_client)

    response = test_client.put(
        "/api/v1/plan/tracking-start", json={"tracking_start_date": bad_date}, headers=_headers(token),
    )

    assert response.status_code == 422


def test_set_tracking_start_requires_auth(test_client) -> None:
    response = test_client.put("/api/v1/plan/tracking-start", json={"tracking_start_date": "2026-11-01"})

    assert response.status_code in (401, 403)
