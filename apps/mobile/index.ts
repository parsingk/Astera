// The app, or the cases its native half is held to (proof/), as it was bundled.
if (process.env.EXPO_PUBLIC_PROOF === '1') require('./proof')
else require('expo-router/entry')
