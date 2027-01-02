// What an iPhone needs said in two places: the project Expo makes, and the module's Swift.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import config from '../app.config'

const swift = (name: string): string => readFileSync(new URL(`../modules/astera-link/ios/${name}.swift`, import.meta.url), 'utf8')
const { withStart, START } = createRequire(import.meta.url)('../plugins/start') as { withStart(source: string): string; START: string }
const plist = config.ios!.infoPlist!

it('lets iOS start the app to look, by the name the module asks with', () => {
  expect(plist.UIBackgroundModes).toEqual(['fetch'])
  expect(plist.BGTaskSchedulerPermittedIdentifiers).toEqual([/static let id = "(.+)"/.exec(swift('Wake'))![1]])
})
it('is started without a window by the name the module calls', () => {
  expect(swift('Wake')).toContain(`NSSelectorFromString("${START}")`)
  const made = withStart('@main\nclass AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {\n  var reactNativeFactory: RCTReactNativeFactory?\n}\n')
  expect(made).toContain(`@objc func ${START}()`)
  // Swift takes the `with` off a first argument that is options and may be nil, and builds nothing that has it
  expect(made).toContain('.initializeReactHost(launchOptions: nil, bundleConfiguration:')
  // Made twice is made once
  expect(withStart(made)).toBe(made)
  expect(() => withStart('class AppDelegate: UIResponder {}')).toThrow('AppDelegate.swift')
})
it('registers both before the launch ends', () => {
  const { apple } = JSON.parse(readFileSync(new URL('../modules/astera-link/expo-module.config.json', import.meta.url), 'utf8')) as { apple: { appDelegateSubscribers?: string[] } }
  expect(apple.appDelegateSubscribers).toEqual(['AsteraLinkDelegate'])
  expect(swift('AsteraLinkDelegate')).toContain('public class AsteraLinkDelegate: ExpoAppDelegateSubscriber')
})
