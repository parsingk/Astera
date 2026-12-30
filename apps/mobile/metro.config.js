// The app takes the phone's client, and the few core files both sides share, from the repository around it. It takes no
// package from there: the desktop app's are of other versions, React's among them, so every package is looked for from here.
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const root = path.resolve(__dirname, '..', '..')
const config = getDefaultConfig(__dirname)

config.watchFolders = ['packages/mobile-client/src', 'src/core/remote', 'src/core/host', 'src/core/agents', 'src/core/prompts'].map((f) => path.join(root, f))

const own = __dirname + path.sep
config.resolver.resolveRequest = (context, name, platform) => {
  const outside = !context.originModulePath.startsWith(own)
  const file = name.startsWith('.') || path.isAbsolute(name)
  return context.resolveRequest(outside && !file ? { ...context, originModulePath: path.join(__dirname, 'index.ts') } : context, name, platform)
}

module.exports = config
