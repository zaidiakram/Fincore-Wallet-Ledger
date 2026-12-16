# A09: Containerized Financial Stack

## Run

~~~
docker compose up -d --build                                   # full stack
docker compose ps                                              # health of every service
powershell -ExecutionPolicy Bypass -File scripts\docker-smoke.ps1   # automated checks
docker compose logs -f api worker                              # structured JSON logs
docker compose down                                            # stop (data is kept; add -v only to wipe it)
~~~

`docker-compose.dev.yml` is still used for day-to-day development (only PostgreSQL and Redis in Docker, the code runs on the host with hot reload).

## Services

| Service | Image | Network | Published port | Health check |
|---|---|---|---|---|
| postgres | `pgvector/pgvector:pg17` | data | none | `pg_isready` |
| redis | `redis:7-alpine` (password, AOF) | data | none | `PING` |
| migrate | `fincore-backend:local` | data | none | runs once; API waits for it to finish |
| api | `fincore-backend:local` | data + edge | `127.0.0.1:4000` | `GET /health` |
| worker | `fincore-backend:local` | data + edge | none | restart policy (no HTTP port) |
| analytics | `fincore-analytics:local` | data | none | `GET /health` |

## How each requirement is met

| Requirement | How |
|---|---|
| Non-root | API, worker and migrate run as `node`; analytics as `app` (uid 10001). `cap_drop: ALL`, `no-new-privileges`. |
| Private networking | `data` network is `internal: true`: no route to or from the internet. PostgreSQL, Redis and analytics live only there. Only the API publishes a port, bound to `127.0.0.1`. The worker joins `edge` only to reach the email sandbox. |
| Health checks | Every long-running service except the worker. `depends_on` waits for healthy PostgreSQL and Redis and a finished migration. |
| Persistent storage | Named volumes `pgdata` and `redisdata` survive `docker compose down`. |
| Secret injection | No secret is in an image (`.dockerignore` excludes `.env`; the smoke test searches the image). Secrets are passed as environment variables at run time from `.env`. Required ones fail fast (`${VAR:?...}`). |
| One build, many environments | The same image runs locally, in staging and in production; only the environment variables change. |
| Resource limits | CPU and memory limits on api, worker and analytics. |

## Design decisions

- **One backend image for API, worker and migrations**: same code and version everywhere; only the command differs.
- **TypeScript runs through `tsx`** in the container instead of a compile step. Simpler and identical to local runs; the cost is a slightly larger image and startup.
- **Database URL is built inside compose** from `POSTGRES_*` with the service name (`postgres:5432`), because `localhost` inside a container means the container itself.

## Evidence

- `a09-smoke-output.txt`: all smoke checks pass.
- Persistence: `SELECT count(*) FROM pgmigrations` returned 8 before and after `docker compose down` + `up`.

## Limitations

- **Frontend is not containerized yet**: it has not been built (A01). Its Dockerfile will be added with it.
- On the first `up`, Compose prints "pull access denied for fincore-backend" for api and worker before building the image locally. It is harmless: the image is then built and used.
- Staging and production environment files are not created yet; they come with deployment (A14).