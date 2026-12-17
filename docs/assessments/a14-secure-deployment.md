# A14 - Secure deployment and recovery

FinCore runs live in **simulated test mode** on free-tier cloud services (no card, no charges).

| Part | Where | URL |
|---|---|---|
| Frontend (Next.js) | Render web service (Node), Singapore | https://fincore-web-jhoz.onrender.com |
| API (Express) | Render web service (Docker, `backend/Dockerfile`), Singapore | https://fincore-api-0a78.onrender.com |
| PostgreSQL 17 | Neon, project `fincore`, branch `production` | private |
| Redis (Valkey 8) | Render Key Value `fincore-redis`, Singapore | private |

## Security controls

| Requirement | How it is met |
|---|---|
| HTTPS | Render issues and renews TLS certificates; both services are served only over HTTPS. |
| Restricted database access | Neon accepts only TLS connections (`sslmode=require`). The connection string lives only in Render environment variables, never in Git. The database has no public app of its own; only the API talks to it. |
| Restricted Redis access | Only the API uses it, through the connection URL stored in Render environment variables. |
| Secrets | `.env` is git-ignored. Production secrets are set in the Render dashboard. Razorpay keys are test-mode only (`rzp_test_`). |
| Separate configuration | Local development uses `.env`; CI uses its own throwaway values; the live services use Render environment variables with `NODE_ENV=production`. The GitHub release workflow keeps separate `staging` and `production` environments, with a required reviewer for production. |
| Least exposure | Containers run as non-root (A09). Swagger docs are public but every money endpoint needs a JWT. |
## Backups and restore drill

Neon keeps point-in-time restore history for the database, and the provider encrypts stored data at rest.

**Drill on 2026-12-17:**

1. 15:19 IST: demo deposit of Rs 1,000 to wallet FC6530656137.
2. 15:33 IST: live transfer of Rs 500 to wallet FC1359293763 through the web app.
3. 15:43 IST: created Neon branch `restore-drill` from `production` **as of 15:30 IST**, i.e. before the transfer.
4. Ran the same checks on both branches:

| Check | restore-drill (15:30) | production (now) |
|---|---|---|
| Total debits / credits (paise) | 100000 / 100000 | 150000 / 150000 |
| Wallet FC6530656137 | 100000 (Rs 1,000) | 50000 (Rs 500) |
| Wallet FC1359293763 | no entries yet | 50000 (Rs 500) |

**Result:** the restored copy matches the state at the chosen time exactly, and the ledger is balanced on both. The drill branch auto-deletes after one day.

## Monitoring

- Render health check on `GET /health` (returns `{"data":{"status":"ok"}}`); Render restarts the service if it fails.
- Render application logs, request logs and service metrics for both services.
- Neon monitoring page for database load and connections.
- `npm run ledger:check` can be pointed at any branch to confirm debits equal credits.

## Known limitations

- Free Render services sleep after 15 idle minutes; the first request takes about a minute.
- No background worker on the free plan, so queued email/SMS jobs are not processed live.
- The live demo shows the simulated MFA code on screen so reviewers can sign in. A real deployment would send it by SMS or an authenticator app.
- Neon IP allow-listing is a paid feature, so the database relies on TLS and secret credentials only.
- Demo balances were added with a balanced ledger entry (settlement debit, wallet credit), not through Razorpay.