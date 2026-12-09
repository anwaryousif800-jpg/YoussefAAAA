## Pull Request Review Checklist (Stage 2: Review)

### Code & Architecture
- [ ] All changes pass `npm run lint` (`tsc --noEmit`) and `npm run build`
- [ ] Automated unit tests pass (`npm test`)
- [ ] No new unverified or obscure npm packages added to `package.json`

### Security & Firebase Rules
- [ ] `firebase-blueprint.json` updated to match any schema changes
- [ ] `firestore.rules` updated and passes `npx eslint firestore.rules` with 0 errors
- [ ] No secrets (`sk_`, `service_role`, `.env`, `*.keystore`) committed
- [ ] User-facing errors pass through `sanitizeUserError` (no stack traces or paths leaked)
- [ ] Rate limiter & idempotency guard applied to sensitive user actions

### Operations & Rollback
- [ ] Schema changes are backwards-compatible or documented in `docs/ROLLBACK.md`
- [ ] Backup & restore compatibility verified for current `BACKUP_SCHEMA_VERSION`
