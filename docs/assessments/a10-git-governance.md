# A10: Git and Change Governance

## Branches

| Branch | Use |
|---|---|
| `main` | Always releasable. **Protected**: no direct push, changes only through pull requests. |
| `feat/...`, `test/...`, `docs/...`, `chore/...` | One branch per assessment or change, deleted after merge |
| `hotfix/...` | Created **from the release tag** that has the bug, merged back to `main`, then a patch tag |

## Commits

Semantic commits: `type(scope): summary`, for example `feat(transfers): ...`, `fix(http): ...`, `test(a12): ...`, `docs(a08): ...`. History: `git log --oneline`.

## Review rules

- Every change goes through a pull request using `.github/pull_request_template.md`.
- `.github/CODEOWNERS` marks money logic, migrations and calculations (ledger check, transfers, payments, disputes, statements, `calculations.py`, `risk.py`) as owned paths that need the code owner's review.
- The template has two extra checklists:
  - **Money and ledger changes**: ledger stays balanced (`npm run ledger:check`), retries cannot debit or credit twice, Decimal / integer paise only.
  - **Migration review**: new file only (never edit an old migration), working `Down Migration`, safe for existing rows, rules enforced in the database, run on both databases.
- Solo project note: GitHub does not let an author approve their own PR, so "Require review from Code Owners" is documented but not switched on. In a team it is switched on and the owner entries name a second reviewer.

## Releases

Annotated tags with semantic versions: `vMAJOR.MINOR.PATCH`. A patch number is used only for hotfixes.

~~~
git tag -a v0.9.0 -m "Release v0.9.0: ..."
git push origin v0.9.0
~~~

## Hotfix workflow

1. Reproduce the bug with a **failing test** on the released code.
2. `git checkout -b hotfix/<name> v0.9.0` (start from the release tag, not from unfinished work).
3. Smallest possible fix; the failing test now passes; the full suite passes.
4. Pull request to `main` with the `fix` type, review, merge.
5. Tag the patch release `v0.9.1` and push the tag.

### Demonstrated hotfix: oversized request body returned 500

| | |
|---|---|
| Found in | `v0.9.0` |
| Symptom | A JSON body over the 100 KB limit returned `500 INTERNAL_ERROR` and logged "unhandled error" |
| Root cause | The error handler knew `entity.parse.failed` (bad JSON) but not `entity.too.large` |
| Impact | Client mistakes looked like server failures; anyone could fill the error log with fake errors |
| Fix | Return `413 PAYLOAD_TOO_LARGE`; regression test `backend/test/bad-json.test.ts` |
| Released in | `v0.9.1` |