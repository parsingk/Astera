import type { ExpoConfig } from 'expo/config'

const config: ExpoConfig = {
  name: 'Astera',
  slug: 'astera',
  version: '0.1.0',
  scheme: 'astera',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  platforms: ['android', 'ios'],
  android: {
    package: 'run.astera.app',
    adaptiveIcon: { foregroundImage: './assets/icon-android.png', backgroundColor: '#0f1523' },
    // Names, states and the paired computers are of this phone alone, and its keys cannot go with them
    allowBackup: false,
    // Expo's defaults ask for more than the app does
    blockedPermissions: ['android.permission.RECORD_AUDIO', 'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE', 'android.permission.VIBRATE']
  },
  ios: { bundleIdentifier: 'run.astera.app', supportsTablet: false },
  plugins: [
    'expo-router',
    ['expo-camera', { cameraPermission: 'Astera scans the QR code your computer shows.', recordAudioAndroid: false }],
    [
      'expo-font',
      {
        android: {
          fonts: [
            {
              fontFamily: 'IBM Plex Mono',
              fontDefinitions: [
                { path: './assets/fonts/IBMPlexMono-Regular.ttf', weight: 400 },
                { path: './assets/fonts/IBMPlexMono-Medium.ttf', weight: 500 }
              ]
            }
          ]
        },
        ios: { fonts: ['./assets/fonts/IBMPlexMono-Regular.ttf', './assets/fonts/IBMPlexMono-Medium.ttf'] }
      }
    ],
    // The theme's own (src/ui/theme.ts), which cannot be read from here
    ['./plugins/withAndroid', { ground: { light: '#f3f3f6', dark: '#17171a' } }]
  ],
  experiments: { typedRoutes: true }
}
export default config
