// What the made Android project has that Expo has no setting for.
const { AndroidConfig, withAndroidColors, withAndroidColorsNight, withAndroidManifest, withAndroidStyles, withAppBuildGradle, withGradleProperties } = require('expo/config-plugins')
const { withUpload } = require('./upload')

/** Android 10 and later: the first with TLS 1.3 of its own (Mobile M3a design §11). A property instead of a package that
 *  sets it. */
const withFloor = (config) =>
  withGradleProperties(config, (c) => {
    const key = 'android.minSdkVersion'
    c.modResults = [...c.modResults.filter((p) => p.type !== 'property' || p.key !== key), { type: 'property', key, value: '29' }]
    return c
  })

/** CMake writes a source's whole path into the name of what it makes of it, and shortens one over this length. For Android it
 *  has no such length of its own, and on Windows ninja opens no path over 260 letters. */
const withShortNames = (config) =>
  withAppBuildGradle(config, (c) => {
    const at = 'defaultConfig {'
    if (!c.modResults.contents.includes(at)) throw new Error('app/build.gradle has no defaultConfig to add to')
    c.modResults.contents = c.modResults.contents.replace(at, `${at}\n        externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=240" } }`)
    return c
  })

const withUnsigned = (config) =>
  withAppBuildGradle(config, (c) => {
    c.modResults.contents = withUpload(c.modResults.contents)
    return c
  })

/** What reads the QR code (ML Kit) writes down how it is used and sends that to Google, by way of these. Without them it has
 *  nowhere to send it and keeps nothing: this app reports to nobody. */
const REPORTS = {
  service: ['com.google.android.datatransport.runtime.backends.TransportBackendDiscovery', 'com.google.android.datatransport.runtime.scheduling.jobscheduling.JobInfoSchedulerService'],
  receiver: ['com.google.android.datatransport.runtime.scheduling.jobscheduling.AlarmManagerSchedulerBroadcastReceiver']
}
const withNoReports = (config) =>
  withAndroidManifest(config, (c) => {
    c.modResults = AndroidConfig.Manifest.ensureToolsAvailable(c.modResults)
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults)
    for (const [kind, names] of Object.entries(REPORTS)) {
      const others = (app[kind] ?? []).filter((x) => !names.includes(x.$['android:name']))
      app[kind] = [...others, ...names.map((name) => ({ $: { 'android:name': name, 'tools:node': 'remove' } }))]
    }
    return c
  })

/** The colour the app is on while it starts, light or dark: Android's own is white for both. */
const withGround = (config, ground) => {
  const name = 'splashscreen_background'
  const put = (value) => (c) => ({ ...c, modResults: AndroidConfig.Colors.assignColorValue(c.modResults, { name, value }) })
  const value = `@color/${name}`
  return withAndroidStyles(withAndroidColorsNight(withAndroidColors(config, put(ground.light)), put(ground.dark)), (c) => {
    const say = (xml, style, item, targetApi) => AndroidConfig.Styles.assignStylesValue(xml, { add: true, parent: { name: style }, name: item, value, targetApi })
    // Before the app runs (one of Android 12's own, and the window itself before that), and until it has drawn
    const start = say(c.modResults, 'Theme.App.SplashScreen', 'android:windowBackground')
    const app = say(say(start, 'Theme.App.SplashScreen', 'android:windowSplashScreenBackground', '31'), 'AppTheme', 'android:windowBackground')
    // And where the system draws the app in place of a picture of it, which the lock keeps from it
    c.modResults = say(app, 'AppTheme', 'android:colorBackground')
    return c
  })
}

/** What a person may change in the phone's settings and come back from. Android makes the whole screen again for what is not
 *  named here, and the app would be back at its first one. */
const LIVED = ['fontScale', 'fontWeightAdjustment', 'density', 'locale', 'layoutDirection']
const withNoRestart = (config) =>
  withAndroidManifest(config, (c) => {
    const main = AndroidConfig.Manifest.getMainActivityOrThrow(c.modResults)
    main.$['android:configChanges'] = [...new Set([...(main.$['android:configChanges'] ?? '').split('|').filter(Boolean), ...LIVED])].join('|')
    return c
  })

module.exports = (config, { ground }) => withGround(withNoRestart(withNoReports(withUnsigned(withShortNames(withFloor(config))))), ground)
