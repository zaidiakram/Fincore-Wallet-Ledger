# A11: Secure Financial CI/CD

Two GitHub Actions workflows: `.github/workflows/ci.yml` and `.github/workflows/release.yml`.

## CI (every pull request and every push to main)

| Job | What it checks |
|---|---|
| Backend tests (Node + PostgreSQL) | Real PostgreSQL service: migrations on both databases, typecheck, all backend tests, and a migration rollback check (latest migration down, then up) |
| Analytics tests (Python) | pytest for the Decimal calculations and risk service |
| Secret and dependency scanning | gitleaks over the **whole git history**; `npm audit` (production dependencies, high and above); `pip-audit` |
| Images, image scan and staging validation | Builds both images, scans them with Trivy (fails on critical fixable vulnerabilities), starts the full Docker stack with throwaway random secrets, runs `scripts/docker-smoke.ps1` |

`main` is protected: these four checks must pass before a pull request can merge.

## Release (version tag `vX.Y.Z`)

1. **Build, push and sign images**: backend and analytics images pushed to GitHub Container Registry with two tags each, the version (`v0.10.0`) and the commit (`sha-...`). Build provenance attestations are created where GitHub supports them.
2. **Deploy to staging**: automatic.
3. **Deploy to production**: waits in the `production` environment until a required reviewer approves.

## Rollback

Run the Release workflow by hand (**Actions -> Release -> Run workflow**) with an older tag, for example `v0.9.1`. Publishing is skipped and the already-built images for that tag go through staging and the production approval again. Nothing is rebuilt, so the rolled-back version is byte-for-byte the one that was tested.

## Secrets

- No real secret is used in CI. The database password in the test job is a CI-only value for a throwaway database. The Docker job creates random secrets with `openssl rand` for each run; they are never stored or printed.
- Images are pushed with the built-in `GITHUB_TOKEN` (scoped to `packages: write` for that job only). Every workflow starts with `contents: read`.

## Supply-chain incident found during setup

The first CI run failed because the `aquasecurity/trivy-action` tag it used no longer existed. In March 2026 that action's version tags were hijacked to run credential-stealing code, and the old tags were deleted during cleanup (GHSA-69fq-xp46-6x23). The pipeline now runs Trivy from its official image **pinned to 0.69.3**, a version that was not affected, instead of the action. Lesson: pin third-party CI tools to known-safe versions (ideally by digest) and treat CI as part of the attack surface.

## Evidence

- CI: pull request #14, all four checks green.
- Release `v0.10.0`: images built and pushed, staging deployed, production waited for approval and deployed after it was approved.

## Limitations

- **Deploy steps are simulated** (they print what would be deployed): no server exists yet. The approval, versioning and rollback flow is real; the server comes with A14.
- Attestation (signing) is marked `continue-on-error`, because GitHub only offers it on public repositories or Enterprise plans.
- Solo project: code review approvals are not required in branch protection, because GitHub does not let an author approve their own pull request. The status checks and the production approval are enforced.