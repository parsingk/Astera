// What withIos.js adds to the made AppDelegate.swift. It needs no package, so the repository's tests can read it without the app's.
const START = 'startWithoutWindow'
/** React Native is started by the window's scene, and iOS may start the app with none, to look for what is new
 *  (ios/Wake.swift). A window that comes later takes the one that runs. */
const withStart = (source) => {
  if (source.includes(START)) return source
  if (!/class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider \{/.test(source)) throw new Error('AppDelegate.swift is not as it was: it has no factory of React Native to start')
  return `${source.trimEnd()}

extension AppDelegate {
  @objc func ${START}() {
    guard let factory = reactNativeFactory else { return }
    factory.rootViewFactory.initializeReactHost(withLaunchOptions: nil, bundleConfiguration: factory.bundleConfiguration, devMenuConfiguration: RCTDevMenuConfiguration.default())
  }
}
`
}

module.exports = { START, withStart }
