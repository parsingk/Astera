import type { ExpoConfig } from 'expo/config'

/** What an iPhone asks the person with, in their language. Android asks in words of its own. */
const ASKS = {
  en: { NSCameraUsageDescription: 'Astera scans the QR code on your PC.', NSLocalNetworkUsageDescription: 'Astera connects to your PC on the same network.', NSFaceIDUsageDescription: 'Astera uses Face ID to unlock the app.', NSPhotoLibraryAddUsageDescription: 'Astera saves videos and images from your PC to Photos.' },
  ko: { NSCameraUsageDescription: 'PC에 나온 QR 코드를 읽습니다.', NSLocalNetworkUsageDescription: '같은 네트워크에 있는 PC와 연결합니다.', NSFaceIDUsageDescription: '앱 잠금을 해제할 때 Face ID를 사용합니다.', NSPhotoLibraryAddUsageDescription: 'PC의 영상과 이미지를 사진 앱에 저장합니다.' },
  ja: { NSCameraUsageDescription: 'PCに表示されたQRコードを読み取ります。', NSLocalNetworkUsageDescription: '同じネットワークにあるPCに接続します。', NSFaceIDUsageDescription: 'アプリのロックを解除するときにFace IDを使用します。', NSPhotoLibraryAddUsageDescription: 'PCの動画や画像を「写真」に保存します。' },
  es: { NSCameraUsageDescription: 'Astera escanea el código QR de tu PC.', NSLocalNetworkUsageDescription: 'Astera se conecta a tu PC en la misma red.', NSFaceIDUsageDescription: 'Astera usa Face ID para desbloquear la app.', NSPhotoLibraryAddUsageDescription: 'Astera guarda en Fotos los vídeos e imágenes de tu PC.' }
}
/** The theme's own (src/ui/theme.ts), which cannot be read from here. */
const ground = { light: '#f3f3f6', dark: '#17171a' }

/** Goes up by one with each upload to a store, which takes no number twice. */
const BUILD = 3

const config: ExpoConfig = {
  name: 'Astera',
  slug: 'astera',
  version: '1.0.0',
  scheme: 'astera',
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  platforms: ['android', 'ios'],
  android: {
    package: 'run.astera.app',
    versionCode: BUILD,
    adaptiveIcon: { foregroundImage: './assets/icon-android.png', backgroundImage: './assets/icon-android-back.png' },
    // Names, states and the paired computers are of this phone alone, and its keys cannot go with them
    allowBackup: false,
    // Expo's defaults ask for more than the app does
    blockedPermissions: ['android.permission.RECORD_AUDIO', 'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE', 'android.permission.VIBRATE']
  },
  ios: {
    bundleIdentifier: 'run.astera.app',
    buildNumber: String(BUILD),
    supportsTablet: false,
    // TLS, and signatures with keys of the phone: what Apple asks no papers for
    config: { usesNonExemptEncryption: false },
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyCollectedDataTypes: [],
      // Whether there is room for a video (modules/astera-link/ios/AsteraLinkModule.swift)
      NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] }]
    },
    // `fetch`: iOS starts the app now and then to look for what is new (modules/astera-link/ios/Wake.swift)
    infoPlist: { CFBundleAllowMixedLocalizations: true, UIBackgroundModes: ['fetch'], BGTaskSchedulerPermittedIdentifiers: ['run.astera.app.look'], NSLocalNetworkUsageDescription: ASKS.en.NSLocalNetworkUsageDescription, NSFaceIDUsageDescription: ASKS.en.NSFaceIDUsageDescription, NSPhotoLibraryAddUsageDescription: ASKS.en.NSPhotoLibraryAddUsageDescription }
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
    ['./plugins/withIos', { ground, mark: './assets/logo.png' }]
  ],
  experiments: { typedRoutes: true }
}
export default config
