# A05 - Python Financial Calculations

## What is built
A separate FastAPI service (`analytics-service/`) with four calculations in
`app/calculations.py`, exposed through `app/api.py`.

| Calculation | Rule | Rounding |
|---|---|---|
| Transfer fee | `amount x rate + fixed`, kept between min and max (default 0.5%, min INR 1.00, max INR 50.00) | ROUND_HALF_UP |
| Interest | Simple daily interest, ACT/365 Fixed. Each day's exact interest is summed; the total is rounded **once** | ROUND_HALF_EVEN |
| Statement summary | `closing = opening + credits - debits`, compared with the ledger closing balance | none (integers) |
| Reconciliation | Ledger vs provider by reference: matched, amount mismatches, missing on each side, duplicates, totals | none (integers) |

## Why Decimal and not float
- Money is always an integer number of paise. Rates are `Decimal` created from **strings**.
- The API rejects JSON numbers for money and rates (`0.04` would become a binary float); they must be strings like `"0.04"`.
- Proof from `benchmark.py` (see `a05-benchmark-output.txt`):

| Test | float | Decimal |
|---|---|---|
| Add 0.10 one million times | 100000.00000133288 | 100000.0 |
| Round 2.675 to 2 places (half-up) | 2.67 | 2.68 |

## Rounding decisions
- **Fees: HALF_UP.** Simple and what customers expect (0.5 paise -> 1 paisa).
- **Interest: HALF_EVEN** (banker's rounding). Across many accounts it does not push totals up or down.
- **Interest is rounded once per period, not daily.** Tested example: INR 10 at 4% for 30 days earns 0.11 paise per day. Daily rounding gives 0; rounding once gives 3 paise.

## API (base URL `http://localhost:8000`)
All `/v1/calculations/*` endpoints need header `X-Internal-Token` (service-to-service; only the backend has it).

| Method | Path |
|---|---|
| GET | /health, /ready (no token) |
| POST | /v1/calculations/fees/quote |
| POST | /v1/calculations/interest |
| POST | /v1/calculations/statements/summary |
| POST | /v1/calculations/reconciliation |

Interactive docs (Swagger): `http://localhost:8000/docs`

### Sample input / output
`POST /v1/calculations/fees/quote` with body `{ "amount_minor": "250000" }` returns:

    { "data": { "amount_minor": "250000", "fee_minor": "1250", "total_debit_minor": "251250",
                "fee_display": "12.50", "rule": "0.5% rounded half-up, min 1.00, max 50.00" },
      "requestId": "..." }

`POST /v1/calculations/interest` with 30 daily balances of `"100000"` and `"annual_rate": "0.04"` returns `"interest_minor": "329"`.

### Errors (same format as the Express backend)
| HTTP | Code | When |
|---|---|---|
| 400 | VALIDATION_ERROR | wrong type (number instead of string), unknown field, too many items, bad JSON |
| 401 | UNAUTHENTICATED | missing or wrong `X-Internal-Token` |
| 422 | CALCULATION_ERROR | valid shape but breaks a rule (e.g. rate above 1) |
| 500 | INTERNAL_ERROR | unexpected; no stack trace is ever returned |

## Run
    python -m venv analytics-service\.venv
    analytics-service\.venv\Scripts\python -m pip install -r analytics-service\requirements-dev.txt
    analytics-service\.venv\Scripts\python -m pytest analytics-service -q
    analytics-service\.venv\Scripts\python analytics-service\benchmark.py
    analytics-service\.venv\Scripts\python -m uvicorn app.main:app --app-dir analytics-service --env-file .env --port 8000

## Tests (60 passing)
- `tests/test_calculations.py` (41): rounding boundaries, min/max caps, 366-day limit, half-even cases, invalid inputs, every reconciliation case
- `tests/test_api.py` (19): token required, strict string validation, 400 vs 422, error format, request id

Output: `docs/assessments/a05-test-output.txt`

## Performance (from benchmark.py, laptop)
| Work | Time |
|---|---|
| 100,000 fee quotes | ~180 ms |
| Interest, 1,000 accounts x 365 days | ~230 ms |
| Statement with 100,000 entries | ~10 ms |
| Reconciliation, 100,000 vs 100,000 records | ~150 ms |

## Known limitations
- The backend does not call this service yet, so transfers have no fee. Wiring happens with A06/A08.
- Swagger shows FastAPI's default 422 validation schema; the real response is our 400 format. Fixed in A13.
- Starlette shows a deprecation warning for its httpx-based TestClient; tests are unaffected.