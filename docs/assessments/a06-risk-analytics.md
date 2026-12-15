# A06 - FastAPI Risk Analytics

> **Risk scores are decision support, not proof of fraud.**
> A score only tells trained operations staff which customers to review first.
> The system never blocks or penalises a customer automatically; a person decides.
> Every API response includes this disclaimer, and every flag explains itself.

## What is built
- `analytics-service/app/risk.py`: five explainable rules, scoring and an operations report
- `analytics-service/app/synthetic.py`: deterministic synthetic transactions (no real data)
- `analytics-service/app/risk_api.py`: `POST /v1/risk/assess` and `POST /v1/risk/report`

## Rules
| Code | Detects | Fires when (defaults in `RiskRules`) | Weight |
|---|---|---|---|
| HIGH_VELOCITY | Many transfers very fast | more than 5 outgoing transfers within 10 minutes | 30 |
| AMOUNT_SPIKE | Unusually large for this customer | at least 5x the customer's median transfer **and** at least INR 10,000 (needs 5 earlier transfers) | 25 |
| NEW_COUNTERPARTY_LARGE | Big payment to an unknown party | first-ever transfer to a counterparty, INR 50,000 or more | 20 |
| REPEATED_FAILURES | Balance probing | 3 or more failed transfers within 1 hour | 15 |
| RAPID_PASS_THROUGH | Possible money mule | INR 10,000+ received and at least 80% sent out within 30 minutes | 35 |

**Score** = sum of fired weights, capped at 100. **Level**: 0-19 low, 20-49 medium, 50+ high.
Each flag returns a plain-English `reason` and the `transaction_ids` that caused it.
All amount comparisons use integers (paise); no floats.

## Design decisions
- **Explainable rules, not a black-box model.** Staff can see exactly why a customer was flagged, and thresholds are reviewed like code.
- **Stateless service.** The backend sends transactions; the service returns scores and stores nothing. The ledger stays the single source of truth (no duplicated data).
- **Customer's own baseline** for spikes (median of their own history), so a big spender is not flagged for normal behaviour.
- **Synthetic data with a fixed seed**: 50 normal customers + 5 with one injected pattern each, identical on every run.

## API (needs `X-Internal-Token`)
`POST /v1/risk/assess` and `POST /v1/risk/report`, body:

    { "transactions": [
        { "id": "t1", "customer_id": "c1", "type": "transfer_out", "amount_minor": "1500000",
          "occurred_at": "2026-12-01T10:05:00+05:30", "status": "completed", "counterparty_id": "p9" } ] }

`type`: transfer_out | transfer_in | deposit | withdrawal. `occurred_at` must include a timezone. Max 50,000 transactions.

Sample `assess` result for the injected money-mule customer:

    { "customer_id": "cust_mule", "score": 60, "level": "high", "transaction_count": 63,
      "flags": [
        { "code": "AMOUNT_SPIKE", "reason": "1 transfer(s) at least 5x the customer's usual amount", ... },
        { "code": "RAPID_PASS_THROUGH", "reason": "4500000 of 5000000 paise received left again within 30 minutes", ... } ] }

`report` returns: transaction count, completed volume, failed-transfer rate (Decimal, 2 places), customers per level, flag counts, top 10 customers.

## Results on synthetic data
| Customer | Flags | Score | Level |
|---|---|---|---|
| cust_mule | RAPID_PASS_THROUGH, AMOUNT_SPIKE | 60 | high |
| cust_newpayee | NEW_COUNTERPARTY_LARGE, AMOUNT_SPIKE | 45 | medium |
| cust_velocity | HIGH_VELOCITY | 30 | medium |
| cust_spike | AMOUNT_SPIKE | 25 | medium |
| cust_failures | REPEATED_FAILURES | 15 | low |
| 50 normal customers | none | 0 | low |

**No false positives:** with 1,000 normal customers (benchmark) still exactly 5 are flagged.

## Tests (94 passing in the service)
- `tests/test_risk.py`: every rule at, just below and just above its threshold; level boundaries; invalid input; injected patterns found; zero false positives; deterministic data; input order does not matter; report numbers
- `tests/test_risk_api.py`: token required, disclaimer present, every flag has a reason and evidence, strict validation (timezone, string amounts, unknown fields)

Output: `docs/assessments/a06-test-output.txt`

## Performance
65,484 synthetic transactions for 1,005 customers assessed in about 145 ms (`a06-benchmark-output.txt`).

## Known limitations
- The backend does not send real transactions to this service yet; the operations dashboard (A01) will call it.
- Thresholds are fixed defaults; tuning them on real data would need a review process.
- Rules look at one customer at a time; links between customers (networks) are not analysed.