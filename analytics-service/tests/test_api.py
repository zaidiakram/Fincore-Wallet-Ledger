import os

import pytest
from fastapi.testclient import TestClient

from app.main import create_app

client = TestClient(create_app())
AUTH = {"X-Internal-Token": os.environ["INTERNAL_API_TOKEN"]}
BASE = "/v1/calculations"


def post(path, payload, headers=AUTH):
    return client.post(f"{BASE}{path}", json=payload, headers=headers)


# ---------------------------------------------------------------- service basics
def test_health_needs_no_token_and_returns_a_request_id():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["data"]["status"] == "ok"
    assert r.headers["x-request-id"] == r.json()["requestId"]


def test_reuses_a_valid_incoming_request_id():
    r = client.get("/health", headers={"X-Request-Id": "trace-12345678"})
    assert r.headers["x-request-id"] == "trace-12345678"


@pytest.mark.parametrize("headers", [{}, {"X-Internal-Token": "wrong-token"}])
def test_calculations_require_the_internal_token(headers):
    r = post("/fees/quote", {"amount_minor": "1000"}, headers=headers)
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "UNAUTHENTICATED"
    assert r.json()["requestId"]


def test_malformed_json_is_a_safe_400():
    r = client.post(f"{BASE}/fees/quote", content="{bad json",
                    headers={**AUTH, "Content-Type": "application/json"})
    assert r.status_code == 400
    assert "Traceback" not in r.text


# ---------------------------------------------------------------- fees
def test_fee_quote():
    r = post("/fees/quote", {"amount_minor": "250000"})
    assert r.status_code == 200
    d = r.json()["data"]
    assert (d["fee_minor"], d["total_debit_minor"], d["fee_display"]) == ("1250", "251250", "12.50")


@pytest.mark.parametrize(
    "payload",
    [
        {"amount_minor": 2500},          # number instead of string
        {"amount_minor": 2500.5},        # float
        {"amount_minor": "25.00"},       # decimal text
        {"amount_minor": "-1"},
        {"amount_minor": "0"},
        {},
        {"amount_minor": "100", "extra": 1},  # unknown field
    ],
)
def test_fee_quote_rejects_bad_input(payload):
    r = post("/fees/quote", payload)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"


# ---------------------------------------------------------------- interest
def test_interest():
    d = post("/interest", {"daily_balances_minor": ["100000"] * 30, "annual_rate": "0.04"}).json()["data"]
    assert d["interest_minor"] == "329"
    assert d["days"] == 30


def test_interest_rejects_a_float_rate_and_too_many_days():
    assert post("/interest", {"daily_balances_minor": ["1"], "annual_rate": 0.04}).status_code == 400
    assert post("/interest", {"daily_balances_minor": ["1"] * 367, "annual_rate": "0.04"}).status_code == 400


def test_business_rule_errors_are_422():
    r = post("/interest", {"daily_balances_minor": ["1"], "annual_rate": "1.5"})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "CALCULATION_ERROR"


# ---------------------------------------------------------------- statements
def test_statement_summary_detects_a_ledger_mismatch():
    d = post("/statements/summary", {
        "opening_balance_minor": "10000",
        "entries": [
            {"direction": "credit", "amount_minor": "5000"},
            {"direction": "debit", "amount_minor": "2500"},
        ],
        "ledger_closing_minor": "12000",
    }).json()["data"]
    assert d["closing_balance_minor"] == "12500"
    assert d["matches_ledger"] is False


def test_statement_rejects_unknown_direction_and_too_many_entries():
    bad = {"opening_balance_minor": "0", "entries": [{"direction": "refund", "amount_minor": "1"}]}
    assert post("/statements/summary", bad).status_code == 400
    many = {"opening_balance_minor": "0", "entries": [{"direction": "credit", "amount_minor": "1"}] * 10_001}
    assert post("/statements/summary", many).status_code == 400


# ---------------------------------------------------------------- reconciliation
def test_reconciliation():
    d = post("/reconciliation", {
        "ledger": [{"reference": "A", "amount_minor": "100"}, {"reference": "B", "amount_minor": "200"}],
        "provider": [
            {"reference": "A", "amount_minor": "100"},
            {"reference": "B", "amount_minor": "250"},
            {"reference": "B", "amount_minor": "250"},
        ],
    }).json()["data"]
    assert d["is_clean"] is False
    assert d["matched_count"] == 1
    assert d["amount_mismatches"] == [
        {"reference": "B", "ledger_minor": "200", "provider_minor": "250", "difference_minor": "50"}
    ]
    assert d["duplicate_references"] == ["B"]