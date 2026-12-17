import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { IdempotencyGuard, SlidingWindowRateLimiter } from '../src/lib/rateLimiter.ts';
import { sanitizeUserError } from '../src/lib/errorSanitizer.ts';
import {
  classifyPeerConnectionState,
  LocalIceCandidateBuffer,
  MultiControllerCoordinator,
  normalizeSdp,
} from '../src/lib/webrtcSession.ts';
import {
  BACKUP_SCHEMA_VERSION,
  computePayloadChecksum,
  verifyBackupJson,
  type GlassDeskBackupPayload,
} from '../src/lib/backupRestore.ts';
import { DIRTY_DOZEN_PAYLOADS } from '../firestore.rules.test.ts';
import { compareSemver, isNewerRelease } from '../src/lib/appVersion.ts';
import { isValidHttpsUrl } from '../src/lib/updateManager.ts';
import {
  buildApkDeepLink,
  decodeManualAuthCode,
  encodeManualAuthCode,
  parseApkDeepLink,
} from '../src/lib/apkAuthBridge.ts';
import {
  buildApkAuthHtml,
  buildGoogleAuthStringsXml,
  patchAndroidManifestXml,
  patchAppBuildGradle,
  patchFilePathsXml,
} from '../scripts/configure-android-manifest.mjs';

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

  const chromeEdgeMsg = sanitizeUserError(
    new Error('مشاركة الشاشة تتطلب متصفح Chrome/Edge حديث على الكمبيوتر.'),
  );
  assert.equal(chromeEdgeMsg.userMessage.includes('Chrome/Edge'), true);
});

test('LocalIceCandidateBuffer queues early ICE candidates until Firestore session doc is ready and flushes in order', () => {
  const buffer = new LocalIceCandidateBuffer();
  const delivered: string[] = [];

  buffer.enqueueOrDeliver({ candidate: 'cand-1' }, (c) => delivered.push(c.candidate || ''));
  buffer.enqueueOrDeliver({ candidate: 'cand-2' }, (c) => delivered.push(c.candidate || ''));
  assert.equal(delivered.length, 0, 'Early candidates must wait until session doc is written');
  assert.equal(buffer.isReady(), false);

  const flushedCount = buffer.markReadyAndFlush((c) => delivered.push(c.candidate || ''));
  assert.equal(flushedCount, 2);
  assert.equal(buffer.isReady(), true);
  assert.deepEqual(delivered, ['cand-1', 'cand-2']);

  buffer.enqueueOrDeliver({ candidate: 'cand-3' }, (c) => delivered.push(c.candidate || ''));
  assert.deepEqual(delivered, ['cand-1', 'cand-2', 'cand-3']);

  buffer.reset();
  assert.equal(buffer.isReady(), false);
});

test('classifyPeerConnectionState treats transient disconnected state as recoverable instead of immediately ending session', () => {
  assert.equal(classifyPeerConnectionState('connected'), 'connected');
  assert.equal(classifyPeerConnectionState('disconnected'), 'recover');
  assert.equal(classifyPeerConnectionState('failed'), 'failed');
  assert.equal(classifyPeerConnectionState('closed'), 'closed');
  assert.equal(classifyPeerConnectionState('connecting'), 'ignore');
});

test('normalizeSdp preserves CRLF endings and repairs trimmed SDPs from Firestore', () => {
  const trimmedSdp = 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=rtcp-mux';
  const repaired = normalizeSdp(trimmedSdp);
  assert.equal(repaired.endsWith('\r\n'), true);
  assert.equal(repaired, 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=rtcp-mux\r\n');
  assert.equal(normalizeSdp(repaired), repaired);
  assert.equal(normalizeSdp('   '), '');
});

test('MultiControllerCoordinator isolates per-controller cursors, permissions, and keyboard focus anchors', () => {
  const coord = new MultiControllerCoordinator();
  const c1 = coord.registerController({
    peerId: 'peer_one_123',
    deviceId: 'dev_phone_1',
    deviceName: 'Phone 1',
    platform: 'android',
  });
  const c2 = coord.registerController({
    peerId: 'peer_two_456',
    deviceId: 'dev_pc_2',
    deviceName: 'Laptop 2',
    platform: 'windows',
  });

  assert.notEqual(c1.color, c2.color, 'Each simultaneous controller gets a distinct cursor color');

  // Hovering in multi-controller mode updates virtual pointer ONLY (does not fight over OS pointer)
  const hover1 = coord.processIncomingControl('peer_one_123', { type: 'move', x: 0.25, y: 0.3 }, true);
  assert.equal(hover1.pointer?.controllerColor, c1.color);
  assert.equal(hover1.nativeEvents.length, 0);

  // Controller 1 clicks top-left window -> establishes focus anchor (0.2, 0.2)
  const click1 = coord.processIncomingControl(
    'peer_one_123',
    { type: 'click', x: 0.2, y: 0.2, button: 'left' },
    true,
  );
  assert.equal(click1.nativeEvents.length, 1);

  // Controller 2 clicks bottom-right window -> establishes focus anchor (0.8, 0.85)
  const click2 = coord.processIncomingControl(
    'peer_two_456',
    { type: 'click', x: 0.8, y: 0.85, button: 'left' },
    true,
  );
  assert.equal(click2.nativeEvents.length, 1);
  assert.equal(coord.getLastKeyboardControllerId(), 'peer_two_456');

  // When Controller 1 types now, coordinator injects focus click back to (0.2, 0.2) before typing
  const type1 = coord.processIncomingControl('peer_one_123', { type: 'text', text: 'مرحبا' }, true);
  assert.equal(type1.nativeEvents.length, 2);
  assert.deepEqual(type1.nativeEvents[0], {
    type: 'click',
    x: 0.2,
    y: 0.2,
    button: 'left',
    controllerId: 'peer_one_123',
  });
  assert.deepEqual(type1.nativeEvents[1], {
    type: 'text',
    text: 'مرحبا',
    controllerId: 'peer_one_123',
  });

  // Revoking keyboard from Controller 2 blocks keyboard events while allowing mouse
  coord.updatePermissions('peer_two_456', { allowKeyboard: false });
  const blockedKey = coord.processIncomingControl('peer_two_456', { type: 'text', text: 'hi' }, true);
  assert.equal(blockedKey.nativeEvents.length, 0);
  const allowedClick = coord.processIncomingControl(
    'peer_two_456',
    { type: 'click', x: 0.6, y: 0.6, button: 'left' },
    true,
  );
  assert.equal(allowedClick.nativeEvents.length, 1);

  assert.equal(coord.getPointerVisuals().length, 2);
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
  assert.ok(rulesText.includes('match /peers/{peerId}'), 'multi-controller peers rules must exist');
  assert.ok(rulesText.includes('isValidSessionPeer'), 'SessionPeer validator must exist');
  assert.ok(rulesText.includes('match /appReleases/{releaseId}'), 'appReleases rules must exist');
  assert.ok(rulesText.includes('match /broadcasts/{broadcastId}'), 'broadcasts rules must exist');
  assert.ok(rulesText.includes('isValidBroadcastNotification'), 'broadcasts validator must exist');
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
  assert.ok(rollbackYml.includes('latest-release.json'));
  assert.ok(rollbackYml.includes('android-debug.p12'));

  const ciCdYml = fs.readFileSync(
    path.resolve(process.cwd(), '.github/workflows/ci-cd.yml'),
    'utf8',
  );
  assert.ok(ciCdYml.includes('publish-github-release:'));
  assert.ok(ciCdYml.includes('--target "$COMMIT_SHA"'));
  assert.ok(ciCdYml.includes('CSC_IDENTITY_AUTO_DISCOVERY: "false"'));
  assert.ok(ciCdYml.includes('latest-release.json'));
  assert.ok(ciCdYml.includes('android-debug.p12'));
  assert.ok(
    fs.existsSync(path.resolve(process.cwd(), 'native/android/android-debug.p12')),
    'Persistent CI signing keystore must exist so updates never fail with App Not Installed',
  );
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

test('Update download URL validator enforces trusted GitHub HTTPS hosts and rejects unsafe schemes', () => {
  assert.equal(isValidHttpsUrl('https://github.com/anwaryousif800-jpg/YoussefAAAA/releases/latest'), true);
  assert.equal(isValidHttpsUrl('https://objects.githubusercontent.com/github-production-release-asset/app.apk'), true);
  assert.equal(isValidHttpsUrl('https://release-assets-cdn.githubusercontent.com/app-release.apk'), true);
  assert.equal(isValidHttpsUrl(''), true);
  assert.equal(isValidHttpsUrl('https://evil.example.com/fake-update.apk'), false);
  assert.equal(isValidHttpsUrl('http://insecure.example.com/app.apk'), false);
  assert.equal(isValidHttpsUrl('javascript:alert(1)'), false);
});

test('Android APK Google Auth deep-link bridge passes tokens in fragment and round-trips cleanly', () => {
  const link = buildApkDeepLink({
    idToken: 'eyJhbGciOiJSUzI1NiJ9.payload.sig',
    accessToken: 'ya29.test_access_token',
    state: 'a1b2c3d4e5f60718',
  });
  assert.ok(link.startsWith('glassdesk://auth#'));
  assert.equal(link.includes('?'), false, 'Tokens must stay in fragment, never query params');

  const parsed = parseApkDeepLink(link);
  assert.ok(parsed);
  assert.equal(parsed.idToken, 'eyJhbGciOiJSUzI1NiJ9.payload.sig');
  assert.equal(parsed.accessToken, 'ya29.test_access_token');
  assert.equal(parsed.state, 'a1b2c3d4e5f60718');

  const manualCode = encodeManualAuthCode(parsed);
  assert.ok(manualCode.startsWith('GD-'));
  const decoded = decodeManualAuthCode(manualCode);
  assert.deepEqual(decoded, parsed);
  assert.equal(decodeManualAuthCode('invalid-code'), null);
});

test('Android project configurator patches Manifest, Gradle WorkManager & Play Auth, MediaProjection, allowBackup=false, and native Java files idempotently', () => {
  const sampleManifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:allowBackup="true">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>`;

  const once = patchAndroidManifestXml(sampleManifest);
  assert.ok(once.includes('android:allowBackup="false"'));
  assert.equal(once.includes('android:allowBackup="true"'), false);
  assert.ok(once.includes('android:scheme="glassdesk"'));
  assert.ok(once.includes('android:host="auth"'));
  assert.ok(once.includes('android.permission.POST_NOTIFICATIONS'));
  assert.ok(once.includes('android.permission.REQUEST_INSTALL_PACKAGES'));
  assert.ok(once.includes('android.permission.RECEIVE_BOOT_COMPLETED'));
  assert.ok(once.includes('android.permission.WAKE_LOCK'));
  assert.ok(once.includes('android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION'));
  assert.ok(once.includes('android.permission.FOREGROUND_SERVICE_DATA_SYNC'));
  assert.ok(once.includes('android:name=".ScreenCaptureService"'));
  assert.ok(once.includes('android:foregroundServiceType="mediaProjection"'));
  assert.ok(once.includes('android:name=".GlassDeskAccessibilityService"'));
  assert.ok(once.includes('android.permission.BIND_ACCESSIBILITY_SERVICE'));
  assert.ok(once.includes('android:name=".GlassDeskNotificationService"'));
  assert.ok(once.includes('android:foregroundServiceType="dataSync"'));
  assert.ok(once.includes('android:name=".UpdateInstallerActivity"'));
  assert.ok(once.includes('android:configChanges="orientation|screenSize|keyboardHidden|screenLayout"'));
  assert.ok(once.includes('android:name=".UpdateAlarmReceiver"'));
  assert.ok(once.includes('android:name=".BootReceiver"'));
  assert.ok(once.includes('android:name=".UpdateActionReceiver"'));
  assert.ok(once.includes('android:name=".DownloadCompleteReceiver"'));
  assert.equal(patchAndroidManifestXml(once), once, 'Manifest patching must be strictly idempotent');

  const sampleGradle = `dependencies {\n    implementation project(':capacitor-android')\n}\n`;
  const patchedGradle = patchAppBuildGradle(sampleGradle);
  assert.ok(patchedGradle.includes('androidx.work:work-runtime:2.9.1'));
  assert.ok(patchedGradle.includes('com.google.android.gms:play-services-auth:21.2.0'));
  assert.equal(patchAppBuildGradle(patchedGradle), patchedGradle, 'Gradle patching must be idempotent');

  const samplePaths = `<?xml version="1.0" encoding="utf-8"?>\n<paths>\n    <cache-path name="c" path="." />\n</paths>\n`;
  const patchedPaths = patchFilePathsXml(samplePaths);
  assert.ok(patchedPaths.includes('name="apk_updates"'));
  assert.ok(patchedPaths.includes('name="all_external_files"'));
  assert.equal(patchFilePathsXml(patchedPaths), patchedPaths, 'FileProvider patching must be idempotent');

  const javaDir = path.resolve(process.cwd(), 'native/android/java/com/glassdesk/remote');
  for (const file of [
    'MainActivity.java',
    'GlassDeskUpdaterPlugin.java',
    'GlassDeskNotificationService.java',
    'GlassDeskRemotePlugin.java',
    'GlassDeskAccessibilityService.java',
    'ScreenCaptureService.java',
    'LocalAuthBridgeServer.java',
    'UpdateCheckWorker.java',
    'UpdateAlarmReceiver.java',
    'BootReceiver.java',
    'UpdateInstallerActivity.java',
    'UpdateActionReceiver.java',
    'DownloadCompleteReceiver.java',
  ]) {
    assert.ok(fs.existsSync(path.join(javaDir, file)), `Missing native updater/remote file: ${file}`);
  }
  assert.ok(
    fs.existsSync(
      path.resolve(process.cwd(), 'native/android/res/xml/glassdesk_accessibility_service.xml'),
    ),
    'Missing AccessibilityService XML config',
  );

  assert.ok(
    fs.existsSync(
      path.resolve(process.cwd(), 'native/android/res/drawable/ic_stat_glassdesk_update.xml'),
    ),
    'Missing monochrome notification drawable',
  );

  const templateHtml = fs.readFileSync(
    path.resolve(process.cwd(), 'native/android/apk-auth.template.html'),
    'utf8',
  );
  const firebaseCfg = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8'),
  );
  const renderedHtml = buildApkAuthHtml(templateHtml, firebaseCfg);
  assert.equal(renderedHtml.includes('__GLASSDESK_FIREBASE_CONFIG__'), false);
  assert.ok(renderedHtml.includes(firebaseCfg.authDomain));
  assert.ok(renderedHtml.includes("fetch('/callback'"));
  assert.ok(renderedHtml.includes('glassdesk://auth#'));

  const authStringsXml = buildGoogleAuthStringsXml(firebaseCfg);
  assert.ok(authStringsXml.includes('glassdesk_google_web_client_id'));
  assert.ok(authStringsXml.includes('glassdesk_firebase_api_key'));
  assert.ok(authStringsXml.includes('glassdesk_firebase_project_id'));
  assert.ok(authStringsXml.includes('glassdesk_firebase_database_id'));
  assert.ok(authStringsXml.includes('glassdesk_github_repo'));
  assert.ok(authStringsXml.includes('anwaryousif800-jpg/YoussefAAAA'));

  const viteCfg = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
  assert.ok(viteCfg.includes("'aistudio'"), 'Production build must strip chat media from dist/');

  const electronMain = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.cjs'), 'utf8');
  assert.ok(electronMain.includes('sandbox: true'));
  assert.ok(electronMain.includes('contextIsolation: true'));
  assert.ok(electronMain.includes('nodeIntegration: false'));
  assert.ok(electronMain.includes("mainWindow.webContents.on('will-navigate'"));
  assert.ok(electronMain.includes("server.listen(port, '127.0.0.1'"), 'Electron static server must bind loopback-only');
  assert.ok(electronMain.includes('http://localhost:${port}'), 'Electron must load bundled app over http://localhost for Vite assets and Firebase Auth');
  assert.ok(electronMain.includes('rootDir + path.sep'), 'Electron static server must enforce path traversal boundary');
  assert.ok(electronMain.includes('setDisplayMediaRequestHandler'), 'Electron must support getDisplayMedia screen sharing');
  assert.ok(electronMain.includes("require('koffi')"), 'Electron must load koffi for system-wide Win32 SendInput control');
  assert.ok(electronMain.includes('SendInput'), 'Electron must support Win32 SendInput system-wide control');
  assert.ok(electronMain.includes('KEYEVENTF_UNICODE'), 'Electron must support Unicode typing via SendInput');
  assert.equal(electronMain.includes('mainWindow.loadFile('), false, 'Must not load Vite root-relative build via file:// (causes blank screen)');
  assert.equal(electronMain.includes('powershell.exe'), false, 'Must not spawn powershell.exe (Windows Defender AV trigger)');
  assert.equal(electronMain.includes('mouse_event'), false, 'Must not embed Win32 mouse_event P/Invoke string');

  const electronBuilder = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'electron-builder.json'), 'utf8'),
  );
  assert.equal(electronBuilder.win.requestedExecutionLevel, 'asInvoker');
  assert.equal(electronBuilder.win.icon, 'electron/icon.ico');
  assert.equal(electronBuilder.nsis.perMachine, false);
  assert.equal(electronBuilder.nsis.allowElevation, false);
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'electron/icon.ico')));
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'electron-builder-store.json')));
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'LICENSE')));
  for (const storeImg of [
    'electron/appx/StoreLogo.png',
    'electron/appx/Square44x44Logo.png',
    'electron/appx/Square150x150Logo.png',
    'electron/appx/Wide310x150Logo.png',
  ]) {
    assert.ok(fs.existsSync(path.resolve(process.cwd(), storeImg)), `Missing Store tile: ${storeImg}`);
  }

  const ciCdYml = fs.readFileSync(
    path.resolve(process.cwd(), '.github/workflows/ci-cd.yml'),
    'utf8',
  );
  assert.ok(ciCdYml.includes('AZURE_CODE_SIGNING_ACCOUNT_NAME'));
  assert.ok(ciCdYml.includes('SIGNPATH_API_TOKEN'));
  assert.ok(ciCdYml.includes('electron-builder-store.json'));
  assert.ok(ciCdYml.includes('build-github-pages:'));
  assert.ok(ciCdYml.includes('deploy-github-pages:'));
  assert.ok(ciCdYml.includes('actions/configure-pages@v6'));
  assert.ok(ciCdYml.includes('actions/upload-pages-artifact@v5'));
  assert.ok(ciCdYml.includes('actions/deploy-pages@v5'));
  assert.ok(ciCdYml.includes('VITE_BASE_PATH: /${{ github.event.repository.name }}/'));

  const manifest = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'public/manifest.webmanifest'), 'utf8'),
  );
  assert.equal(manifest.id, './');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.ok(
    manifest.icons.some((i: { sizes: string; purpose: string }) => i.sizes === '192x192' && i.purpose === 'any'),
  );
  assert.ok(
    manifest.icons.some((i: { sizes: string; purpose: string }) => i.sizes === '512x512' && i.purpose === 'maskable'),
  );
  for (const asset of [
    'public/sw.js',
    'public/pwa-192x192.png',
    'public/pwa-512x512.png',
    'public/pwa-maskable-512x512.png',
    'public/apple-touch-icon.png',
  ]) {
    assert.ok(fs.existsSync(path.resolve(process.cwd(), asset)), `Missing PWA asset: ${asset}`);
  }
});

test('.gitignore blocks .env files, keystores, and exported database backups', () => {
  const gitignore = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
  assert.ok(gitignore.includes('.env*'));
  assert.ok(gitignore.includes('*.keystore'));
  assert.ok(gitignore.includes('glassdesk-backup-*.json'));
});
