import type { ExpoConfig } from 'expo/config'

const config: ExpoConfig = {
  name: 'Astera',
  slug: 'astera',
  version: '0.1.0',
  scheme: 'astera',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  platforms: ['android', 'ios'],
  android: {
    package: 'run.astera.app',
    // Names, states and the paired computers are of this phone alone, and its keys cannot go with them
    allowBackup: false,
    // Expo's defaults ask for more than the app does
    blockedPermissions: ['android.permission.RECORD_AUDIO', 'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE', 'android.permission.VIBRATE']
  },
  ios: { bundleIdentifier: 'run.astera.app', supportsTablet: false },
  plugins: [
    'expo-router',
    ['expo-camera', { cameraPermission: 'Astera scans the QR code your computer shows.', recordAudioAndroid: false }],
    './plugins/withAndroid'
  ],
  experiments: { typedRoutes: true }
}
export default config
