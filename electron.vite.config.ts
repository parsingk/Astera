import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { isNoise } from './electron.vite.warnings'
import { enforceHookPlugin } from './electron.vite.enforceHook'
import { bundledPackagesPlugin } from './electron.vite.bundled'
import { xtermPatchPlugin } from './electron.vite.xtermPatch'
import { cspPlugin } from './electron.vite.csp'

// CLI 는 Electron 없이 도는 번들이라(ELECTRON_RUN_AS_NODE) `app.getVersion()` 을 부를 수 없다.
// 앱과 CLI 는 한 프로그램이므로 버전도 하나여야 하고, 그 하나를 빌드가 박아 넣는다 — 두 곳에서
// 읽으면 갈라진다.
const version = (createRequire(import.meta.url)('./package.json') as { version: string }).version
// The plugin SDK this build ships beside: `astera plugins init` pins a new plugin's devDependency to it (PE-B part 3).
// Read from its own package.json here and in vitest.config.ts, so the pin moves with the SDK and is never typed twice.
const pluginSdkVersion = (createRequire(import.meta.url)('./packages/plugin-sdk/package.json') as { version: string }).version

export default defineConfig({
  main: {
    define: { __ASTERA_VERSION__: JSON.stringify(version), __PLUGIN_SDK_VERSION__: JSON.stringify(pluginSdkVersion) },
    // Enforce's hook, bundled into one file the sessions' settings point at (electron.vite.enforceHook.ts), and the list
    // of what is compiled into each file, for the Host package's SBOM (electron.vite.bundled.ts)
    plugins: [externalizeDepsPlugin(), enforceHookPlugin(), bundledPackagesPlugin()],
    build: {
      rollupOptions: {
        // zod's prose about @__PURE__ reads to Rollup as a misplaced annotation on every build: see electron.vite.warnings.ts
        onwarn(warning, warn) {
          if (!isNoise(warning)) warn(warning)
        },
        input: {
          index: 'src/main/index.ts',
          cli: 'src/cli/index.ts',
          host: 'src/host/index.ts',
          'plugin-host': 'src/pluginHost/index.ts',
          // Astera's check runner (Task K), run by the app's or the Host's own executable as node: a sandboxed Claude Task's
          // check under srt on macOS and Linux (core/sandbox/srtCheck.ts), and a sandboxed Codex Task's check on Windows
          // (core/sandbox/checkRunner.ts), which the Windows Host runs from its runtime's copy (scripts/host-runtime.mjs)
          'sandbox-check': 'src/sandboxCheck/index.ts',
          // What a chat with Pi runs (core/acp/piAdapter.ts), run the same way: pi-acp, in one file with all it needs
          'pi-acp': 'src/piAcp/index.ts'
        }
      }
    }
  },
  // The app's preload, and the bridge a plugin panel guest gets instead (preload/pluginBridge.ts, ADR-008)
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: { index: 'src/preload/index.ts', pluginBridge: 'src/preload/pluginBridge.ts' } } }
  },
  renderer: {
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src/renderer/src', import.meta.url))
      }
    },
    // Refuses a node_modules whose xterm.js is not patched (electron.vite.xtermPatch.ts); puts the content security policy
    // into the built page (electron.vite.csp.ts)
    plugins: [xtermPatchPlugin(), react(), tailwindcss(), cspPlugin()]
  }
})
