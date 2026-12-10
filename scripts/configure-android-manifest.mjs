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
];

const UPDATER_COMPONENTS = `        <activity
            android:name=".UpdateInstallerActivity"
            android:exported="false"
            android:launchMode="singleTop"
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
        <receiver
            android:name=".DownloadCompleteReceiver"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.DOWNLOAD_COMPLETE" />
            </intent-filter>
        </receiver>`;

const WORK_MANAGER_DEP = '    implementation "androidx.work:work-runtime:2.9.1"';
const APK_FILE_PATH_ENTRY = '    <external-files-path name="apk_updates" path="Download/" />';

/**
 * Idempotently configures AndroidManifest.xml with:
 * 1) `glassdesk://auth` deep-link intent-filter on MainActivity for native Google OAuth return.
 * 2) Required runtime permissions (POST_NOTIFICATIONS, REQUEST_INSTALL_PACKAGES, BOOT_COMPLETED, BATTERY_OPTIMIZATIONS, WAKE_LOCK).
 * 3) UpdateInstallerActivity, UpdateAlarmReceiver, BootReceiver, UpdateActionReceiver & DownloadCompleteReceiver.
 */
export function patchAndroidManifestXml(xml) {
  let updated = xml;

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

  if (!updated.includes('android:name=".UpdateInstallerActivity"')) {
    const appCloseIdx = updated.lastIndexOf('</application>');
    if (appCloseIdx === -1) {
      throw new Error('Could not find closing </application> tag in AndroidManifest.xml');
    }
    updated =
      updated.slice(0, appCloseIdx) +
      `${UPDATER_COMPONENTS}\n    ` +
      updated.slice(appCloseIdx);
  }

  return updated;
}

/**
 * Idempotently adds Jetpack WorkManager dependency to android/app/build.gradle.
 */
export function patchAppBuildGradle(gradle) {
  if (gradle.includes('androidx.work:work-runtime')) {
    return gradle;
  }
  const depsMatch = /dependencies\s*\{/.exec(gradle);
  if (!depsMatch) {
    throw new Error('Could not find dependencies block in android/app/build.gradle');
  }
  const insertAt = depsMatch.index + depsMatch[0].length;
  return `${gradle.slice(0, insertAt)}\n${WORK_MANAGER_DEP}${gradle.slice(insertAt)}`;
}

/**
 * Idempotently ensures FileProvider exposes ExternalFilesDir(DIRECTORY_DOWNLOADS) for APK installs.
 */
export function patchFilePathsXml(xml) {
  if (xml.includes('name="apk_updates"')) {
    return xml;
  }
  if (!xml.includes('</paths>')) {
    return `<?xml version="1.0" encoding="utf-8"?>\n<paths>\n${APK_FILE_PATH_ENTRY}\n</paths>\n`;
  }
  return xml.replace(/<\/paths>/, `${APK_FILE_PATH_ENTRY}\n</paths>`);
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

function generateApkAuthAsset(rootDir) {
  const templatePath = path.resolve(rootDir, 'native/android/apk-auth.template.html');
  const configPath = path.resolve(rootDir, 'firebase-applet-config.json');
  if (!fs.existsSync(templatePath) || !fs.existsSync(configPath)) return;

  const template = fs.readFileSync(templatePath, 'utf8');
  const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const rendered = buildApkAuthHtml(template, firebaseConfig);

  const outPath = path.resolve(rootDir, 'android/app/src/main/assets/apk-auth.html');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, rendered, 'utf8');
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
  generateApkAuthAsset(rootDir);

  console.log('Configured AndroidManifest, WorkManager Gradle dep, FileProvider paths, drawables, apk-auth.html, and native Java updater classes.');
}
