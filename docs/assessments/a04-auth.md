# A04 - Financial Identity and Authorization

## What is built
| Requirement | Implementation |
|---|---|
| Never store plaintext credentials | scrypt password hashing (Node built-in, random salt). DB CHECK rejects anything not starting with `scrypt$`. Refresh tokens and MFA codes are stored only as SHA-256 hashes. |
| Secure sessions | 15-minute JWT access token + 7-day refresh token. Every request checks that the session is still active, so logout takes effect immediately. |
| Refresh / revocation | Refresh tokens rotate on every use. Reusing an old token is treated as theft and ends all of the user's sessions. |
| MFA simulation | After the password, a 6-digit code is required. Expires in 5 minutes, max 5 attempts, single use. **Simulated:** outside production the code is returned as `devCode`; real delivery is via the SMS/email sandbox (A08). |
| Role-based operations access | 5 roles. `requireRole(...)` middleware. Denied attempts are audited. Example: `GET /api/v1/audit-events` is staff-only. |
| Resource-level authorization | `assertCanAccessCustomer()` lets a customer see only their own record (returns 404, not 403, so other customers' existence is not revealed). |
| Sensitive-action re-authentication / transaction confirmation | `POST /auth/reauth` returns a 5-minute step-up token bound to the same user and session. `requireStepUp` middleware will protect transfer confirmation (A07). |
| Audit trails | register, login success/failure, MFA failure, refresh, reuse detection, logout, reauth, access denied. No passwords or tokens are logged. |

## API (base `/api/v1`)
| Method | Path | Auth |
|---|---|---|
| POST | /auth/register | public (customers only) |
| POST | /auth/login | public |
| POST | /auth/mfa/verify | public |
| POST | /auth/refresh | refresh token |
| POST | /auth/logout | refresh token |
| POST | /auth/reauth | access token |
| GET | /auth/me | access token |
| GET | /audit-events | staff roles only (cursor pagination, filters) |

## Login flow
1. `POST /auth/login` with email + password -> `challengeId` (+ `devCode` in dev)
2. `POST /auth/mfa/verify` with `challengeId` + code -> `accessToken`, `refreshToken`
3. Call APIs with `Authorization: Bearer <accessToken>`
4. Sensitive action: `POST /auth/reauth` -> send `X-Step-Up-Token` header

## Security decisions
- Same error for unknown email and wrong password; a dummy hash check keeps response time similar.
- MFA failures are committed even though the request fails, so attempts cannot be reset.
- Refresh and MFA steps run in DB transactions with row locks (`FOR UPDATE`) to prevent double use.

## Demo users (local only)
Run `npm run seed -w backend`. Password is `SEED_PASSWORD` from `.env`.
support@fincore.test (support_agent), analyst@fincore.test (operations_analyst),
finance@fincore.test (finance_admin), admin@fincore.test (platform_admin),
customer@fincore.test (customer).

## Tests (59 passing)
`backend/test/auth.test.ts`, `backend/test/auth-api.test.ts`. Output: `docs/assessments/a04-test-output.txt`

## Known limitations
- No login rate limiting per IP yet (MFA attempts are limited); planned with Redis.
- Refresh token is sent in the JSON body; the frontend (A01) will keep it in an httpOnly cookie.
- Disabling a user does not end existing sessions automatically; an admin must revoke them.