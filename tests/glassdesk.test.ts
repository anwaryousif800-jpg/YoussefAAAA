import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { IdempotencyGuard, SlidingWindowRateLimiter } from '../src/lib/rateLimiter.ts';
import { sanitizeUserError } from '../src/lib/errorSanitizer.ts';
import {
  BACKUP_SCHEMA_VERSION,
  computePayloadChecksum,
  verifyBackupJson,
  type GlassDeskBackupPayload,
} from '../src/lib/backupRestore.ts';
import { DIRTY_DOZEN_PAYLOADS } from '../firestore.rules.test.ts';
import { compareSemver, isNewerRelease } from '../src/lib/appVersion.ts';
import { isValidHttpsUrl } from '../src/lib/updateManager.ts';

test('Rate limiter blocks brute-force session join attempts after 5 tries in 60s', () => {
  const limiter = new SlidingWindowRateLimiter();
  const baseTime = 1_700_000_000_000;

  for (let i = 0; i < 5; i++) {
    const res = limiter.check('session_join', baseTime + i * 1000);
    assert.equal(res.allowed, true);
  }

  const blocked = limiter.check('session_join', baseTime + 6000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);

  // Allowed again after window expires
  const afterWindow = limiter.check('session_join', baseTime + 65_000);
  assert.equal(afterWindow.allowed, true);
});

test('IdempotencyGuard executes duplicate concurrent calls only once', async () => {
  const guard = new IdempotencyGuard();
  let executions = 0;

  const work = async () => {
    executions += 1;
    await new Promise((r) => setTimeout(r, 20));
    return 'ok';
  };

  const [first, second] = await Promise.all([
    guard.run('join:GD-1234-5678', work, 2000),
    guard.run('join:GD-1234-5678', work, 2000),
  ]);

  assert.equal(executions, 1);
  assert.equal(first.executed, true);
  assert.equal(second.executed, false);
});

test('Error sanitizer hides raw Firestore paths, SQL, and stack traces from users', () => {
  const rawLeak = new Error(
    'FirebaseError: Missing or insufficient permissions at /databases/ai-studio/documents/users/abc123\n    at eval (src/lib/firebase.ts:44:9)',
  );
  const sanitized = sanitizeUserError(rawLeak);

  assert.match(sanitized.refCode, /^ERR-[A-F0-9]{6}$/);
  assert.equal(sanitized.category, 'permission');
  assert.equal(sanitized.userMessage.includes('databases'), false);
  assert.equal(sanitized.userMessage.includes('firebase.ts'), false);
  assert.equal(sanitized.userMessage.includes('abc123'), false);
});

test('Database backup checksum detects tampering and validates intact backups', async () => {
  const payload: GlassDeskBackupPayload = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: '1.0.0',
    exportedAt: '2026-12-09T00:00:00.000Z',
    ownerUid: 'user_test_1',
    profile: { displayName: 'Test User' },
    devices: [
      {
        deviceId: 'dev_android_1',
        name: 'Galaxy S24',
        platform: 'android',
        pairingCode: '123-456-789',
        screenResolution: '1080x2340',
      },
    ],
    transfers: [],
  };

  const checksumSha256 = await computePayloadChecksum(payload);
  const validJson = JSON.stringify({ payload, checksumSha256 });
  const verified = await verifyBackupJson(validJson);
  assert.equal(verified.valid, true);

  // Tamper with payload after signing
  const tamperedJson = JSON.stringify({
    payload: { ...payload, ownerUid: 'attacker_uid' },
    checksumSha256,
  });
  const tamperedResult = await verifyBackupJson(tamperedJson);
  assert.equal(tamperedResult.valid, false);
});

test('Security spec covers all 12 Dirty Dozen cases and firestore.rules has default-deny', () => {
  assert.equal(DIRTY_DOZEN_PAYLOADS.length, 12);

  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rulesText = fs.readFileSync(rulesPath, 'utf8');

  assert.ok(rulesText.includes('allow read, write: if false;'), 'Default deny must exist');
  assert.equal(/allow\s+(read|write|get|list|create|update|delete):\s*if\s+true\s*;/.test(rulesText), false);
  assert.ok(rulesText.includes('match /errorLogs/{logId}'), 'errorLogs rules must exist');
  assert.ok(rulesText.includes('match /appReleases/{releaseId}'), 'appReleases rules must exist');
  assert.ok(rulesText.includes('isReleaseAdmin()'), 'appReleases writes must require release admin');
  assert.ok(
    rulesText.includes('allow list: if isSignedIn();'),
    'appReleases list rule must allow signed-in release archive inspection',
  );
});

test('Emergency Rollback workflow and GitHub Releases publisher are properly configured', () => {
  const rollbackYml = fs.readFileSync(
    path.resolve(process.cwd(), '.github/workflows/rollback.yml'),
    'utf8',
  );
  assert.ok(rollbackYml.includes('workflow_dispatch:'));
  assert.ok(rollbackYml.includes('target_ref:'));
  assert.ok(rollbackYml.includes('gh release create'));

  const ciCdYml = fs.readFileSync(
    path.resolve(process.cwd(), '.github/workflows/ci-cd.yml'),
    'utf8',
  );
  assert.ok(ciCdYml.includes('publish-github-release:'));
  assert.ok(ciCdYml.includes('--target "$COMMIT_SHA"'));
  assert.ok(ciCdYml.includes('CSC_IDENTITY_AUTO_DISCOVERY: "false"'));
});

test('Release version comparator detects newer APK versionCode and semver accurately', () => {
  assert.equal(compareSemver('1.0.5', '1.0.4'), 1);
  assert.equal(compareSemver('1.0.4', '1.0.4'), 0);
  assert.equal(compareSemver('1.0.3', '1.1.0'), -1);

  assert.equal(isNewerRelease(105, '1.0.5', 100, '1.0.0'), true);
  assert.equal(isNewerRelease(100, '1.0.0', 100, '1.0.0'), false);
  assert.equal(isNewerRelease(100, '1.0.2', 100, '1.0.0'), true);
  assert.equal(isNewerRelease(99, '1.0.0', 100, '1.0.0'), false);
});

test('Update download URL validator enforces HTTPS and rejects unsafe schemes', () => {
  assert.equal(isValidHttpsUrl('https://github.com/anwaryousif800-jpg/hausefAAAA/releases/latest'), true);
  assert.equal(isValidHttpsUrl(''), true);
  assert.equal(isValidHttpsUrl('http://insecure.example.com/app.apk'), false);
  assert.equal(isValidHttpsUrl('javascript:alert(1)'), false);
});

test('.gitignore blocks .env files, keystores, and exported database backups', () => {
  const gitignore = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
  assert.ok(gitignore.includes('.env*'));
  assert.ok(gitignore.includes('*.keystore'));
  assert.ok(gitignore.includes('glassdesk-backup-*.json'));
});
