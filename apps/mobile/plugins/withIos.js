// What the made iPhone project has that Expo has no setting for.
const { withAppDelegate, withDangerousMod } = require('expo/config-plugins')
const fs = require('node:fs')
const path = require('node:path')

const NAME = 'Ground'
const parts = (hex) => Object.fromEntries(['red', 'green', 'blue'].map((k, i) => [k, (parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255).toFixed(3)]))

/** The colour the app is on while it starts, light or dark: the system's own is white or black. */
const withGround = (config, ground) =>
  withDangerousMod(config, ['ios', (c) => {
    const at = path.join(c.modRequest.platformProjectRoot, c.modRequest.projectName)
    const colour = (hex) => ({ 'color-space': 'srgb', components: { ...parts(hex), alpha: '1.000' } })
    const set = path.join(at, 'Images.xcassets', `${NAME}.colorset`)
    fs.mkdirSync(set, { recursive: true })
    fs.writeFileSync(path.join(set, 'Contents.json'), JSON.stringify({
      colors: [
        { idiom: 'universal', color: colour(ground.light) },
        { idiom: 'universal', appearances: [{ appearance: 'luminosity', value: 'dark' }], color: colour(ground.dark) }
      ],
      info: { author: 'expo', version: 1 }
    }, null, 2))

    const file = path.join(at, 'SplashScreen.storyboard')
    let xml = fs.readFileSync(file, 'utf8')
    const put = (from, to) => {
      if (xml.includes(to)) return
      if (!xml.includes(from)) throw new Error(`SplashScreen.storyboard has no ${from}`)
      xml = xml.replace(from, to)
    }
    const { red, green, blue } = parts(ground.light)
    put('<color key="backgroundColor" systemColor="systemBackgroundColor"/>', `<color key="backgroundColor" name="${NAME}"/>`)
    put('<resources>', `<resources>\n        <namedColor name="${NAME}">\n            <color red="${red}" green="${green}" blue="${blue}" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>\n        </namedColor>`)
    fs.writeFileSync(file, xml)
    return c
  }])

/** The app's mark where the module can find it: over the app while it is not in use (ios/Cover.swift). */
const withMark = (config, mark) =>
  withDangerousMod(config, ['ios', (c) => {
    const { platformProjectRoot, projectName, projectRoot } = c.modRequest
    const set = path.join(platformProjectRoot, projectName, 'Images.xcassets', 'Mark.imageset')
    fs.mkdirSync(set, { recursive: true })
    fs.copyFileSync(path.join(projectRoot, mark), path.join(set, 'mark.png'))
    fs.writeFileSync(path.join(set, 'Contents.json'), JSON.stringify({ images: [{ idiom: 'universal', filename: 'mark.png' }], info: { author: 'expo', version: 1 } }, null, 2))
    return c
  }])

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
const withLook = (config) =>
  withAppDelegate(config, (c) => {
    c.modResults.contents = withStart(c.modResults.contents)
    return c
  })

module.exports = (config, { ground, mark }) => withLook(withMark(withGround(config, ground), mark))
module.exports.withStart = withStart
module.exports.START = START
