# FinCore - Digital Wallet, Ledger & Payment Platform

> Educational simulation only. No real funds, banking credentials or personal data.

## Project structure
| Folder | Purpose |
|---|---|
| `frontend/` | Next.js customer and operations UI |
| `backend/` | Express REST API + PostgreSQL migrations |
| `analytics-service/` | FastAPI: calculations, risk analytics, AI |
| `docs/` | Architecture doc and assessment evidence |

Architecture, data ownership, tech stack and ER diagram: `docs/architecture.md`

## Prerequisites
Node.js 20.9+, Python 3.11+, Docker Desktop, Git.

## Local setup
    Copy-Item .env.example .env        # set your own local passwords and secrets
    npm install
    npm run infra:up                   # PostgreSQL (pgvector) + Redis
    npm run infra:ps                   # both should show (healthy)
    docker exec -it fincore-postgres createdb -U fincore fincore_test
    python -m venv analytics-service\.venv
    analytics-service\.venv\Scripts\python -m pip install -r analytics-service\requirements-dev.txt

If port 5432 is busy, set POSTGRES_PORT=5433 in .env and use 5433 in both database URLs.

## Database
    npm run migrate:up -w backend      # dev database
    npm run migrate:test -w backend    # test database
    npm run migrate:down -w backend    # roll back last migration
    npm run seed -w backend            # demo users, one per role (local only)

## Run
    npm run dev -w backend             # API on http://localhost:4000 (/health, /ready, /api/v1)
    analytics-service\.venv\Scripts\python -m uvicorn app.main:app --app-dir analytics-service --env-file .env --port 8000
                                       # analytics on http://localhost:8000 (Swagger: /docs)

## Tests
    npm run test -w backend
    npm run typecheck -w backend
    analytics-service\.venv\Scripts\python -m pytest analytics-service -q

## Assessments
| Assessment | Status | Docs |
|---|---|---|
| A02 REST APIs | Done (AI extension pending) | docs/assessments/a02-rest-apis.md |
| A03 Ledger database | Done | docs/assessments/a03-ledger-database.md |
| A04 Identity and authorization | Done | docs/assessments/a04-auth.md |
| A05 Python calculations | Done | docs/assessments/a05-python-calculations.md |
| A06 Risk analytics | Done | docs/assessments/a06-risk-analytics.md |
| A07 Transfer engine | Done | docs/assessments/a07-transfer-engine.md |
| A08 Payments, webhooks and jobs | Done | docs/assessments/a08-payments.md |
| A12 Ledger and payment testing | Done (settlement flow not built) | docs/assessments/a12-ledger-payment-testing.md |
| A10 Git and change governance | Done | docs/assessments/a10-git-governance.md |
| A09 Containerized stack | Done (frontend pending) | docs/assessments/a09-docker.md |
| A11 Secure CI/CD | Done (deploy simulated until A14) | docs/assessments/a11-ci-cd.md |
| A15 Incident simulation | Done (failed settlement not built) | docs/assessments/a15-incident-simulation.md |
| A13 API contracts | Done (Swagger at /api/docs, Postman in docs/api) | docs/assessments/a13-api-contracts.md |

## Git workflow
- `main` is protected. All changes go through Pull Requests.
- Branch names: feat/, fix/, chore/, docs/, test/, ci/, hotfix/
- Commit messages follow Conventional Commits, e.g. feat(analytics): add interest calculation
- Releases are tagged vMAJOR.MINOR.PATCH.