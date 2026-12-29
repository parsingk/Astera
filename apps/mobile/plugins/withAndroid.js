// What the made Android project has that Expo has no setting for.
const { withAppBuildGradle, withGradleProperties } = require('expo/config-plugins')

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

module.exports = (config) => withShortNames(withFloor(config))
