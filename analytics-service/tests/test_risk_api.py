import os

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.synthetic import generate

client = TestClient(create_app())
AUTH = {"X-Internal-Token": os.environ["INTERNAL_API_TOKEN"]}


def payload(txs):
    return {"transactions": [
        {
            "id": t.id,
            "customer_id": t.customer_id,
            "type": t.type,
            "amount_minor": str(t.amount_minor),
            "occurred_at": t.occurred_at.isoformat(),
            "status": t.status,
            "counterparty_id": t.counterparty_id,
        }
        for t in txs
    ]}


def test_risk_endpoints_require_the_internal_token():
    assert client.post("/v1/risk/assess", json={"transactions": []}).status_code == 401
    assert client.post("/v1/risk/report", json={"transactions": []}).status_code == 401


def test_assess_synthetic_data_explains_every_flag():
    r = client.post("/v1/risk/assess", json=payload(generate()), headers=AUTH)
    assert r.status_code == 200
    d = r.json()["data"]
    assert "not proof of fraud" in d["disclaimer"]

    top = d["customers"][0]
    assert (top["customer_id"], top["level"]) == ("cust_mule", "high")
    assert {f["code"] for f in top["flags"]} == {"RAPID_PASS_THROUGH", "AMOUNT_SPIKE"}
    assert all(f["reason"] and f["transaction_ids"] for f in top["flags"])


def test_operations_report():
    d = client.post("/v1/risk/report", json=payload(generate()), headers=AUTH).json()["data"]
    assert d["customers_by_level"] == {"low": 51, "medium": 3, "high": 1}
    assert d["top_customers"][0]["customer_id"] == "cust_mule"
    assert "not proof of fraud" in d["disclaimer"]


def test_empty_input_is_allowed():
    d = client.post("/v1/risk/assess", json={"transactions": []}, headers=AUTH).json()["data"]
    assert d["customers"] == []


@pytest.mark.parametrize(
    "change",
    [
        {"occurred_at": "2026-12-01T10:00:00"},  # no timezone
        {"amount_minor": 100},  # number instead of string
        {"amount_minor": "0"},
        {"type": "loan"},
        {"status": "pending"},
        {"extra": 1},
    ],
)
def test_invalid_transactions_are_rejected(change):
    base = {"id": "t1", "customer_id": "c1", "type": "deposit",
            "amount_minor": "100", "occurred_at": "2026-12-01T10:00:00+05:30"}
    r = client.post("/v1/risk/assess", json={"transactions": [{**base, **change}]}, headers=AUTH)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"