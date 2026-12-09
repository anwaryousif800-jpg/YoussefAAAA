/**
 * Capacitor Configuration for building a real Android APK from GlassDesk.
 * Usage:
 *   npm install @capacitor/core @capacitor/cli @capacitor/android
 *   npm run build
 *   npx cap add android
 *   npx cap sync android
 *   npx cap open android  -> Build > Build Bundle(s) / APK(s) > Build APK(s)
 */
const config = {
  appId: 'com.glassdesk.remote',
  appName: 'GlassDesk',
  webDir: 'dist',
  bundledWebRuntime: false,
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1200,
      backgroundColor: '#090d16',
      showSpinner: false,
    },
  },
};

export default config;
