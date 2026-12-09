#!/usr/bin/env bash
set -euo pipefail

# GlassDesk 1-Minute Emergency Rollback Helper (Stage 5: Rollback)
# Usage: ./scripts/rollback.sh <git-commit-or-tag>

TARGET_REF="${1:-HEAD~1}"

echo "==> Verifying target ref: ${TARGET_REF}"
git rev-parse --verify "${TARGET_REF}" >/dev/null

echo "==> Creating safety rollback branch from ${TARGET_REF}"
ROLLBACK_BRANCH="rollback/$(date +%Y%m%d-%H%M%S)"
git checkout -b "${ROLLBACK_BRANCH}" "${TARGET_REF}"

echo "==> Running Firestore rules security check"
npx eslint firestore.rules

echo "==> Running automated verification tests & production build"
npm run lint
npx tsx --test tests/glassdesk.test.ts
npm run build

echo "==> Rollback branch '${ROLLBACK_BRANCH}' is verified and ready to deploy."
echo "Next step: push branch or deploy dist/ & firestore.rules to your hosting target."
