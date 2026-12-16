## What and why

<!-- What changes, and why it is needed -->

## Type
- [ ] feat  - [ ] fix / hotfix  - [ ] test  - [ ] docs  - [ ] chore

## Checklist
- [ ] Commit messages follow `type(scope): summary`
- [ ] Tests added or updated, and `npm run test -w backend` passes
- [ ] No secrets, `.env` or real personal data in the diff
- [ ] Docs updated if behaviour or setup changed

## Money and ledger changes (fill in if ledger, transfers, payments or calculations change)
- [ ] Ledger stays balanced (`npm run ledger:check -w backend`)
- [ ] Retries cannot debit or credit twice (idempotency covered by a test)
- [ ] Rounding uses Decimal / integer paise only

## Migration review (fill in if `backend/migrations/` changes)
- [ ] New migration file only; old migrations are never edited
- [ ] `Down Migration` section works (tested with `migrate:down` then `migrate:up` on the test database)
- [ ] Safe for existing rows (new columns nullable or with a default; constraints valid for current data)
- [ ] Constraints or triggers keep money rules in the database, not only in code
- [ ] Ran on both databases: `migrate:up` and `migrate:test`