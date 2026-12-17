import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEEP_LINK_FILTER = `            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="glassdesk" android:host="auth" />
            </intent-filter>`;

const REQUIRED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.WAKE_LOCK',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.REQUEST_INSTALL_PACKAGES',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
];

const UPDATER_COMPONENTS = `        <service
            android:name=".ScreenCaptureService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="mediaProjection" />
        <service
            android:name=".GlassDeskNotificationService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
        <activity
            android:name=".UpdateInstallerActivity"
            android:exported="false"
            android:launchMode="singleTop"
            android:configChanges="orientation|screenSize|keyboardHidden|screenLayout"
            android:theme="@android:style/Theme.DeviceDefault.NoActionBar" />
        <receiver
            android:name=".UpdateAlarmReceiver"
            android:exported="false">
            <intent-filter>
                <action android:name="com.glassdesk.remote.ACTION_CHECK_UPDATES_ALARM" />
            </intent-filter>
        </receiver>
        <receiver
            android:name=".BootReceiver"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.LOCKED_BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="android.intent.action.QUICKBOOT_POWERON" />
            </intent-filter>
        </receiver>
        <receiver
            android:name=".UpdateActionReceiver"
            android:exported="false">
            <intent-filter>
                <action android:name="com.glassdesk.remote.ACTION_DOWNLOAD_UPDATE" />
            </intent-filter>
        </receiver>
        <service
            android:name=".GlassDeskAccessibilityService"
            android:enabled="true"
            android:exported="true"
            android:label="GlassDesk التحكم الكامل عن بُعد"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data
                android:name="android.accessibilityservice"
                android:resource="@xml/glassdesk_accessibility_service" />
        </service>
        <receiver
            android:name=".DownloadCompleteReceiver"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.DOWNLOAD_COMPLETE" />
            </intent-filter>
        </receiver>`;

const GRADLE_DEPS = [
  '    implementation "androidx.work:work-runtime:2.9.1"',
  '    implementation "com.google.android.gms:play-services-auth:21.2.0"',
];
const APK_FILE_PATH_ENTRIES = [
  '    <external-files-path name="apk_updates" path="Download/" />',
  '    <external-files-path name="all_external_files" path="." />',
];

/**
 * Idempotently configures AndroidManifest.xml with:
 * 1) `android:allowBackup="false"` to prevent ADB backup extraction of local auth/state.
 * 2) `glassdesk://auth` deep-link intent-filter on MainActivity for fallback Google OAuth return.
 * 3) Required runtime permissions (notifications, install packages, boot, wake lock, foreground mediaProjection).
 * 4) ScreenCaptureService, UpdateInstallerActivity, UpdateAlarmReceiver, BootReceiver, UpdateActionReceiver & DownloadCompleteReceiver.
 */
export function patchAndroidManifestXml(xml) {
  let updated = xml;

  // Harden android:allowBackup="false" on <application>
  if (updated.includes('android:allowBackup="true"')) {
    updated = updated.replace('android:allowBackup="true"', 'android:allowBackup="false"');
  } else if (!updated.includes('android:allowBackup=')) {
    updated = updated.replace(/<application\b/, '<application android:allowBackup="false"');
  }

  for (const perm of REQUIRED_PERMISSIONS) {
    if (!updated.includes(perm)) {
      updated = updated.replace(
        /<\/manifest>/,
        `    <uses-permission android:name="${perm}" />\n</manifest>`,
      );
    }
  }

  if (!updated.includes('android:scheme="glassdesk"')) {
    const activityCloseIdx = updated.indexOf('</activity>');
    if (activityCloseIdx === -1) {
      throw new Error('Could not find closing </activity> tag in AndroidManifest.xml');
    }
    updated =
      updated.slice(0, activityCloseIdx) +
      `${DEEP_LINK_FILTER}\n        ` +
      updated.slice(activityCloseIdx);
  }

  if (!updated.includes('android:name=".ScreenCaptureService"')) {
    const appCloseIdx = updated.lastIndexOf('</application>');
    if (appCloseIdx === -1) {
      throw new Error('Could not find closing </application> tag in AndroidManifest.xml');
    }
    updated =
      updated.slice(0, appCloseIdx) +
      `${UPDATER_COMPONENTS}\n    ` +
      updated.slice(appCloseIdx);
  } else if (!updated.includes('android:name=".GlassDeskAccessibilityService"')) {
    const appCloseIdx = updated.lastIndexOf('</application>');
    if (appCloseIdx !== -1) {
      const accService = `        <service\n            android:name=".GlassDeskAccessibilityService"\n            android:enabled="true"\n            android:exported="true"\n            android:label="GlassDesk التحكم الكامل عن بُعد"\n            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">\n            <intent-filter>\n                <action android:name="android.accessibilityservice.AccessibilityService" />\n            </intent-filter>\n            <meta-data\n                android:name="android.accessibilityservice"\n                android:resource="@xml/glassdesk_accessibility_service" />\n        </service>\n    `;
      updated = updated.slice(0, appCloseIdx) + accService + updated.slice(appCloseIdx);
    }
  }

  return updated;
}

/**
 * Idempotently adds Jetpack WorkManager & Google Play Services Auth dependencies to android/app/build.gradle.
 */
export function patchAppBuildGradle(gradle) {
  let updated = gradle;
  const depsMatch = /dependencies\s*\{/.exec(updated);
  if (!depsMatch) {
    throw new Error('Could not find dependencies block in android/app/build.gradle');
  }
  const missing = GRADLE_DEPS.filter((dep) => {
    const artifact = dep.split('"')[1].split(':').slice(0, 2).join(':');
    return !updated.includes(artifact);
  });
  if (missing.length === 0) return updated;
  const insertAt = depsMatch.index + depsMatch[0].length;
  return `${updated.slice(0, insertAt)}\n${missing.join('\n')}${updated.slice(insertAt)}`;
}

/**
 * Idempotently ensures FileProvider exposes ExternalFilesDir(DIRECTORY_DOWNLOADS) for APK installs.
 */
export function patchFilePathsXml(xml) {
  let updated = xml;
  if (!updated.includes('</paths>')) {
    return `<?xml version="1.0" encoding="utf-8"?>\n<paths>\n${APK_FILE_PATH_ENTRIES.join('\n')}\n</paths>\n`;
  }
  for (const entry of APK_FILE_PATH_ENTRIES) {
    const nameMatch = /name="([^"]+)"/.exec(entry);
    if (nameMatch && !updated.includes(`name="${nameMatch[1]}"`)) {
      updated = updated.replace(/<\/paths>/, `${entry}\n</paths>`);
    }
  }
  return updated;
}

/**
 * Generates the self-contained apk-auth.html page by embedding the public Firebase client config.
 */
export function buildApkAuthHtml(templateHtml, firebaseConfigObj) {
  const safeClientConfig = {
    apiKey: firebaseConfigObj.apiKey || '',
    authDomain: firebaseConfigObj.authDomain || '',
    projectId: firebaseConfigObj.projectId || '',
    appId: firebaseConfigObj.appId || '',
    messagingSenderId: firebaseConfigObj.messagingSenderId || '',
  };
  return templateHtml.replace(
    '__GLASSDESK_FIREBASE_CONFIG__',
    JSON.stringify(safeClientConfig),
  );
}

/**
 * Generates Android XML string resource containing the public Google OAuth Web Client ID
 * used by native in-app Google Sign-In (`GoogleSignInOptions.requestIdToken`).
 */
export function buildGoogleAuthStringsXml(
  firebaseConfigObj,
  githubRepo = process.env.GITHUB_REPOSITORY || 'anwaryousif800-jpg/YoussefAAAA',
) {
  const clean = (val) =>
    String(val || '')
      .trim()
      .replace(/[<>&"']/g, '');
  const clientId = clean(firebaseConfigObj.oAuthClientId);
  const apiKey = clean(firebaseConfigObj.apiKey);
  const projectId = clean(firebaseConfigObj.projectId);
  const databaseId = clean(firebaseConfigObj.firestoreDatabaseId || '(default)');
  const safeRepo = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(clean(githubRepo))
    ? clean(githubRepo)
    : 'anwaryousif800-jpg/YoussefAAAA';
  return `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="glassdesk_google_web_client_id" translatable="false">${clientId}</string>\n    <string name="glassdesk_firebase_api_key" translatable="false">${apiKey}</string>\n    <string name="glassdesk_firebase_project_id" translatable="false">${projectId}</string>\n    <string name="glassdesk_firebase_database_id" translatable="false">${databaseId}</string>\n    <string name="glassdesk_github_repo" translatable="false">${safeRepo}</string>\n    <string name="glassdesk_accessibility_description" translatable="false">يسمح لتطبيق GlassDesk بتنفيذ نقرات اللمس والتمرير والكتابة وأزرار النظام عند التحكم عن بُعد في جهازك.</string>\n</resources>\n`;
}

function generateApkAuthAssets(rootDir) {
  const configPath = path.resolve(rootDir, 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) return;
  const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

  const templatePath = path.resolve(rootDir, 'native/android/apk-auth.template.html');
  if (fs.existsSync(templatePath)) {
    const template = fs.readFileSync(templatePath, 'utf8');
    const rendered = buildApkAuthHtml(template, firebaseConfig);
    const outPath = path.resolve(rootDir, 'android/app/src/main/assets/apk-auth.html');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, rendered, 'utf8');
  }

  const valuesOutPath = path.resolve(rootDir, 'android/app/src/main/res/values/glassdesk_auth.xml');
  fs.mkdirSync(path.dirname(valuesOutPath), { recursive: true });
  fs.writeFileSync(valuesOutPath, buildGoogleAuthStringsXml(firebaseConfig), 'utf8');
}

function copyNativeJavaSources(rootDir) {
  const srcDir = path.resolve(rootDir, 'native/android/java/com/glassdesk/remote');
  const destDir = path.resolve(rootDir, 'android/app/src/main/java/com/glassdesk/remote');
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of fs.readdirSync(srcDir)) {
    if (file.endsWith('.java')) {
      fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
    }
  }
}

function copyNativeDrawables(rootDir) {
  const srcDir = path.resolve(rootDir, 'native/android/res/drawable');
  const destDir = path.resolve(rootDir, 'android/app/src/main/res/drawable');
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of fs.readdirSync(srcDir)) {
    if (file.endsWith('.xml') || file.endsWith('.png')) {
      fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
    }
  }
}

function copyNativeXmlConfigs(rootDir) {
  const srcDir = path.resolve(rootDir, 'native/android/res/xml');
  const destDir = path.resolve(rootDir, 'android/app/src/main/res/xml');
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of fs.readdirSync(srcDir)) {
    if (file.endsWith('.xml')) {
      fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
    }
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const rootDir = process.cwd();
  const manifestPath = path.resolve(
    rootDir,
    process.argv[2] || 'android/app/src/main/AndroidManifest.xml',
  );
  if (!fs.existsSync(manifestPath)) {
    console.error(`AndroidManifest.xml not found at: ${manifestPath}`);
    process.exit(1);
  }
  const patchedManifest = patchAndroidManifestXml(fs.readFileSync(manifestPath, 'utf8'));
  fs.writeFileSync(manifestPath, patchedManifest, 'utf8');

  const gradlePath = path.resolve(rootDir, 'android/app/build.gradle');
  if (fs.existsSync(gradlePath)) {
    const patchedGradle = patchAppBuildGradle(fs.readFileSync(gradlePath, 'utf8'));
    fs.writeFileSync(gradlePath, patchedGradle, 'utf8');
  }

  const filePathsPath = path.resolve(rootDir, 'android/app/src/main/res/xml/file_paths.xml');
  fs.mkdirSync(path.dirname(filePathsPath), { recursive: true });
  const existingPathsXml = fs.existsSync(filePathsPath)
    ? fs.readFileSync(filePathsPath, 'utf8')
    : '<?xml version="1.0" encoding="utf-8"?>\n<paths>\n    <external-path name="my_images" path="." />\n    <cache-path name="my_cache_images" path="." />\n</paths>\n';
  fs.writeFileSync(filePathsPath, patchFilePathsXml(existingPathsXml), 'utf8');

  copyNativeJavaSources(rootDir);
  copyNativeDrawables(rootDir);
  copyNativeXmlConfigs(rootDir);
  generateApkAuthAssets(rootDir);

  console.log('Configured AndroidManifest, WorkManager & Play Services Auth deps, MediaProjection, AccessibilityService, FileProvider paths, drawables, and native Java classes.');
}
