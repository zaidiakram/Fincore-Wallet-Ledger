# FinCore Architecture

> Educational simulation. No real funds or personal data.

## 1. Services

| Folder | Technology | Responsibility |
|---|---|---|
| `frontend/` | Next.js | User interface only. Owns no data. Calls the backend API. |
| `backend/` | Express | Main business API. Owns all core financial data. |
| `analytics-service/` | FastAPI | Decimal calculations, risk analytics, AI. Reads core data read-only. |
| PostgreSQL | - | Single source of truth. |
| Redis | - | Cache and background jobs only. Never the source of truth. |

If the Python service is down, wallets and transfers keep working.

## 2. Data ownership

| Data | Written by | Read by |
|---|---|---|
| Users, roles, sessions, customers, wallets, beneficiaries | backend | - |
| Ledger, holds, settlements, transfers, idempotency keys | backend | analytics-service (read-only) |
| Payment intents, refunds, reversals, webhooks, disputes, statements | backend | analytics-service (read-only) |
| Audit log (append-only) | backend | ops roles |
| Risk scores and reconciliation results (computed on request, not stored) | analytics-service | backend |
| AI embeddings (planned) | analytics-service | - |

## 3. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Frontend | Next.js App Router, TypeScript, Tailwind | Required; Tailwind over MUI for quick responsive UI |
| Data & forms | TanStack Query, Zod | Server data caching; same Zod schemas on backend |
| Backend | Node.js, Express, REST | Required |
| Python | FastAPI, Pydantic, pytest | Required |
| Database | PostgreSQL + `node-pg-migrate` + `pg` (no ORM) | Ledger rules need SQL triggers, constraints and row locks; an ORM would add a layer but still need raw SQL |
| Jobs | Redis + BullMQ | Background jobs run in the backend |
| Payments | Razorpay (test mode only, `rzp_test_` keys enforced) | Stripe accounts are invite-only in India; Razorpay test mode gives payment links, refunds and signed webhooks |
| Email / SMS | Ethereal email sandbox, simulated SMS | Messages never reach real people; SMS is clearly labelled simulated |
| Auth | JWT access token + revocable refresh token, roles | Required |
| Testing | Vitest, React Testing Library, Supertest, pytest, HTTPX, Playwright | Vitest over Jest: one test runner for frontend and backend |
| DevOps | Git, GitHub, Docker Compose, GitHub Actions | Required |
| Hosting | Cloud VM + Nginx + HTTPS + backups + monitoring | Covers all hosting requirements in one place |

## 4. Key decisions

- **Money** is stored as whole numbers in paise (`BIGINT`), never as floating point.
- **Idempotency keys** live in PostgreSQL, not Redis, because they protect money movement.
- **Concurrency** details are added in the transfer engine (A07).
## 5. Database (ER diagram)

```mermaid
erDiagram
  customers ||--o{ ledger_accounts : owns
  ledger_accounts ||--o{ ledger_entries : "posted to"
  ledger_transactions ||--|{ ledger_entries : contains
  ledger_transactions |o--o| ledger_transactions : reverses
  ledger_accounts ||--o{ holds : "reserves funds on"
  ledger_transactions |o--o{ holds : captures
  ledger_transactions |o--o| settlements : records
```

Full rules: `docs/assessments/a03-ledger-database.md`