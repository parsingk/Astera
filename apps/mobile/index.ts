// The app, or the cases its native half is held to (proof/), as it was bundled.
if (process.env.EXPO_PUBLIC_PROOF === '1') require('./proof')
else {
  // First, for Android may start the app with no screen, and the router loads nothing before it draws one
  require('./src/notices')
  require('expo-router/entry')
}
