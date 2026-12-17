# FinCore - Digital Wallet, Ledger & Payment Platform

Educational simulation only. **No real funds, banking credentials or personal data.** Payments use Razorpay test mode, email uses the Ethereal sandbox, SMS and MFA are simulated.

## Project structure

| Folder | Purpose |
|---|---|
| `frontend/` | Next.js customer and operations UI (own package.json) |
| `backend/` | Express REST API, worker, PostgreSQL migrations, OpenAPI contract (`openapi.yaml`) |
| `analytics-service/` | FastAPI: Decimal financial calculations and risk analytics |
| `docs/` | Architecture, ER diagram, assessment write-ups and test evidence, Postman collection |
| `scripts/` | Docker stack smoke test |
| `.github/` | CI and release workflows, CODEOWNERS, pull request template |

Architecture, data ownership, tech stack and ER diagram: [docs/architecture.md](docs/architecture.md).
The Next.js frontend is in `frontend/`: `npm run dev --prefix frontend`, then http://localhost:3000.

## Prerequisites

Node.js 20.9+, Python 3.11+, Docker Desktop, Git.

## Live demo

- App: https://fincore-web-jhoz.onrender.com
- API health: https://fincore-api-0a78.onrender.com/health
- API docs: https://fincore-api-0a78.onrender.com/api/docs

Simulated test mode only: no real money. Demo login details are shared with reviewers separately.

## Option A: full stack in Docker

~~~
Copy-Item .env.example .env        # set your own local passwords and secrets
docker compose up -d --build       # Postgres, Redis, migrations, API, worker, analytics
docker compose ps                  # everything healthy
powershell -ExecutionPolicy Bypass -File scripts\docker-smoke.ps1
~~~

API: http://localhost:4000 (only the API is published; database, Redis and analytics stay on a private network).

## Option B: local development

~~~
Copy-Item .env.example .env
npm install
npm run infra:up                   # PostgreSQL (pgvector) + Redis only
npm run infra:ps                   # both should show (healthy)
docker exec -it fincore-postgres createdb -U fincore fincore_test
python -m venv analytics-service\.venv
analytics-service\.venv\Scripts\python -m pip install -r analytics-service\requirements-dev.txt
~~~

If port 5432 is busy, set `POSTGRES_PORT=5433` in `.env` and use 5433 in both database URLs.

### Database

~~~
npm run migrate:up -w backend      # dev database
npm run migrate:test -w backend    # test database
npm run migrate:down -w backend    # roll back the last migration
npm run seed -w backend            # demo users, one per role (local only)
~~~

### Run

~~~
npm run dev -w backend             # API on http://localhost:4000 (/health, /ready, /api/v1)
npm run worker -w backend          # background jobs: webhooks and notifications
analytics-service\.venv\Scripts\python -m uvicorn app.main:app --app-dir analytics-service --env-file .env --port 8000
~~~

## API documentation

| | |
|---|---|
| Swagger UI | http://localhost:4000/api/docs |
| OpenAPI 3.1 contract | `backend/openapi.yaml` (also at `/api/openapi.json`) |
| Postman collection | `docs/api/fincore.postman_collection.json` |
| Endpoint reference | [docs/assessments/a02-rest-apis.md](docs/assessments/a02-rest-apis.md) |

## Tests and operations

~~~
npm run typecheck -w backend
npm run test -w backend                                   # 173 tests on a real PostgreSQL test database
analytics-service\.venv\Scripts\python -m pytest analytics-service -q
npm run ledger:check -w backend                           # whole ledger balanced? (exit code 1 if not)
npm run jobs:recover -w backend                           # stuck webhooks / failed notifications (add -- --retry)
~~~

CI runs all of this on every pull request, plus secret, dependency and image scans (`.github/workflows/ci.yml`).

## Assessments

| # | Assessment | Status | Write-up |
|---|---|---|---|
| A01 | Financial customer frontend | Done (minimal, see limitations) | [a01-frontend.md](docs/assessments/a01-frontend.md) |
| A02 | Financial REST APIs | Done | [a02-rest-apis.md](docs/assessments/a02-rest-apis.md) |
| A03 | Double-entry ledger database | Done | [a03-ledger-database.md](docs/assessments/a03-ledger-database.md) |
| A04 | Identity and authorization | Done | [a04-auth.md](docs/assessments/a04-auth.md) |
| A05 | Python financial calculations | Done | [a05-python-calculations.md](docs/assessments/a05-python-calculations.md) |
| A06 | FastAPI risk analytics | Done | [a06-risk-analytics.md](docs/assessments/a06-risk-analytics.md) |
| A07 | Transfer consistency engine | Done | [a07-transfer-engine.md](docs/assessments/a07-transfer-engine.md) |
| A08 | Payment and notification integrations | Done | [a08-payments.md](docs/assessments/a08-payments.md) |
| A09 | Containerized financial stack | Done (no frontend image yet) | [a09-docker.md](docs/assessments/a09-docker.md) |
| A10 | Git and change governance | Done | [a10-git-governance.md](docs/assessments/a10-git-governance.md) |
| A11 | Secure financial CI/CD | Done (deploy step simulated) | [a11-ci-cd.md](docs/assessments/a11-ci-cd.md) |
| A12 | Ledger and payment testing | Done (no settlement flow) | [a12-ledger-payment-testing.md](docs/assessments/a12-ledger-payment-testing.md) |
| A13 | Financial API contracts | Done | [a13-api-contracts.md](docs/assessments/a13-api-contracts.md) |
| A14 | Secure deployment and recovery | **Done** (live on Render + Neon) | [a14](docs/assessments/a14-secure-deployment.md) |
| A15 | Financial incident simulation | Done (no failed-settlement scenario) | [a15-incident-simulation.md](docs/assessments/a15-incident-simulation.md) |

## Known limitations

Stated plainly so nothing mocked is presented as finished:

- **A01 frontend is minimal**: login, dashboard, send money, disputes and an operations queue. No end-to-end (Playwright) tests and no frontend Docker image yet.
- **Free-tier hosting**: Render free services sleep after 15 idle minutes (first request takes about a minute). No background worker on the free plan, so queued email/SMS jobs are not processed live.
- **Demo MFA code**: the live demo shows the simulated MFA code on screen so reviewers can log in. A real deployment would send it by SMS or an authenticator app.
- **AI & Agentic Engineering extensions: not implemented** for any assessment.
- **Settlement**: the `settlements` table exists, but no provider settlement / reconciliation flow, so "failed settlement" (A12, A15, capstone) is not demonstrated.
- **Live Razorpay webhook** was not demonstrated end to end (needs a public tunnel); the webhook path is covered by tests with correctly signed events.
- Refunds are full refunds only; partial payments are not supported.

## Git workflow

- `main` is protected: changes only through pull requests, and the five CI checks must pass.
- Branches: `feat/`, `fix/`, `test/`, `docs/`, `chore/`, `ci/`, `hotfix/`. Commits: `type(scope): summary`.
- Releases are annotated tags `vMAJOR.MINOR.PATCH`; production deploy needs approval. See [a10-git-governance.md](docs/assessments/a10-git-governance.md).
