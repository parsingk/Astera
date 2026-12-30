import type { ExpoConfig } from 'expo/config'

/** What an iPhone asks the person with, in their language. Android asks in words of its own. */
const ASKS = {
  en: { NSCameraUsageDescription: 'Astera scans the QR code on your PC.', NSLocalNetworkUsageDescription: 'Astera connects to your PC on the same network.' },
  ko: { NSCameraUsageDescription: 'PC에 나온 QR 코드를 읽습니다.', NSLocalNetworkUsageDescription: '같은 네트워크에 있는 PC와 연결합니다.' },
  ja: { NSCameraUsageDescription: 'PCに表示されたQRコードを読み取ります。', NSLocalNetworkUsageDescription: '同じネットワークにあるPCに接続します。' },
  es: { NSCameraUsageDescription: 'Astera escanea el código QR de tu PC.', NSLocalNetworkUsageDescription: 'Astera se conecta a tu PC en la misma red.' }
}
/** The theme's own (src/ui/theme.ts), which cannot be read from here. */
const ground = { light: '#f3f3f6', dark: '#17171a' }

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
  ios: {
    bundleIdentifier: 'run.astera.app',
    supportsTablet: false,
    infoPlist: { CFBundleAllowMixedLocalizations: true, NSLocalNetworkUsageDescription: ASKS.en.NSLocalNetworkUsageDescription }
  },
  locales: { en: { ios: ASKS.en }, ko: { ios: ASKS.ko }, ja: { ios: ASKS.ja }, es: { ios: ASKS.es } },
  plugins: [
    'expo-router',
    ['expo-camera', { cameraPermission: ASKS.en.NSCameraUsageDescription, microphonePermission: false, recordAudioAndroid: false }],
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
    ['./plugins/withAndroid', { ground }],
    ['./plugins/withIos', { ground }]
  ],
  experiments: { typedRoutes: true }
}
export default config
