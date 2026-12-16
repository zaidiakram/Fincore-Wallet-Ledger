# A01: Financial Customer Frontend

Next.js (App Router) + TypeScript + Tailwind + TanStack Query, in `frontend/` with its own `package.json`.

## Run

~~~
npm run dev -w backend          # API on :4000
npm install --prefix frontend
npm run dev --prefix frontend   # UI on http://localhost:3000
npm test --prefix frontend      # 8 tests
npm run build --prefix frontend
~~~

Demo users come from `npm run seed -w backend` (`customer@fincore.test`, `support@fincore.test`, ...; password = `SEED_PASSWORD` in `.env`). In test mode the MFA code is shown on screen.

## Pages

| Page | Who | What it does |
|---|---|---|
| `/login` | Everyone | Password, then the 6-digit MFA code (simulated) |
| `/dashboard` | Customer | Available / posted / held balance labelled **Simulated balance**; transaction history with states and "Load older"; **statement CSV download** for a date range; open a **dispute** on any transaction; my disputes with their answers |
| `/transfer` | Customer | Add a recipient by account number; send money confirmed with the password (step-up); result shown with its state |
| `/operations` | Staff | Dispute queue filtered by status; resolve or reject with a note |

Every page has loading, empty and error states. A banner on every page says **SIMULATED - TEST MODE**.

## Demonstrated (screenshots in this folder)

- Dashboard with simulated balance, history and empty states (`a01-dashboard.png`).
- Unknown account number refused by the API: "No active wallet with this account number".
- Transfer of INR 500 to a second customer: `completed`; sender 1,000 -> 500, recipient 0 -> 500; `npm run ledger:check` balanced (`a01-transfer.png`).

## Design decisions

- **The backend enforces every rule.** The UI checks input only to help the user. Balance, roles, step-up, idempotency and ownership are checked again by the API; the UI shows the API's safe error.
- **No CORS.** The browser only talks to the Next.js site; `/api/v1/*` is forwarded to the Express API (`next.config.ts`, `API_URL`).
- **No floating point for money.** Paise strings and `BigInt`; typed rupees ("500.50") become paise ("50050"); display uses Indian grouping (`₹1,00,000.50`).
- **Retry-safe transfers.** One `Idempotency-Key` per transfer attempt; pressing Send again after a network error reuses it, so money cannot move twice. A new key is made only after success.
- **Step-up on every transfer**: the password is exchanged for a 5-minute step-up token right before sending.
- **Accessible states**: status shown as text, labelled fields, errors with `role="alert"`.
- **Session storage trade-off**: tokens in `sessionStorage` (cleared when the tab closes). An httpOnly cookie would resist XSS better; not done for time.

## Tests

`npm test --prefix frontend`: **8 passed**. Output: `a01-test-output.txt`. CI runs the tests and the production build on every pull request.

| Test | Shows |
|---|---|
| `money.test.ts` | Indian formatting; rupees to paise without floats; invalid amounts rejected |
| `login.test.tsx` | Wrong password shows the API's safe error; MFA step shows the test-mode code; unreachable backend gives a clear message; status shown as text |

## Limitations

- Minimal scope: no charts or reports beyond the statement CSV, no beneficiary removal, no top-up (Razorpay) screen, no refund or reversal screens (finance admins use the API / Swagger).
- The demo balance was added as a test-data deposit directly in the ledger, because the Razorpay webhook cannot reach a local machine.
- No end-to-end (Playwright) tests; the 15-minute access token is not refreshed automatically; no frontend Docker image yet; no AI assistant.