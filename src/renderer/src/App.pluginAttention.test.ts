import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App.tsx cannot run without a full React + Electron harness, so its wiring is pinned by its text, as
// App.kubeTabClose.test.ts does. Plugin agent tools design §3: while an agent's change waits for the person, the window
// shows one action toast for the call (Open shows the plugin's panel) and a dot on the plugin's sidebar entry; both go
// when the call ends. Mutation: drop the dismiss on the end, or the dot, and this fails.
const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'App.tsx'), 'utf8')

describe('App.tsx draws the person to a plugin whose agent call waits', () => {
  const start = src.indexOf("window.api.on('plugins:attention'")
  const body = src.slice(src.lastIndexOf('useEffect(() => {', start), src.indexOf('}, [])', start))

  it('shows one action toast per waiting call, opening the plugin’s panel, and dismisses it at its end', () => {
    expect(start).toBeGreaterThan(-1)
    expect(body).toContain("toast.info(tRef.current('plugins.attention.waiting', { plugin: m.displayName })")
    expect(body).toMatch(/action: \{ label: tRef\.current\('plugins\.attention\.open'\), onClick: \(\) => openAttention\(m\) \}/)
    expect(body).toMatch(/dismiss\(id\)/)
    // Final review I3: a call its Host stopped saying (a Host that went away) is let go
    expect(body).toMatch(/now - at > ATTENTION_STALE_MS\) forget\(callId\)/)
    // Screen check: the panel opens in the call's project, whose connections and requests it shows
    expect(src).toMatch(/openPluginPanelRef\.current\(\{[^}]*projectRoot: m\.project \?\? undefined/)
  })

  it('marks the plugin’s sidebar entry while any of its calls wait', () => {
    expect(src).toMatch(/waitingPlugins\.has\(v\.pluginId\) && <span className="rail-dot" aria-hidden="true" \/>/)
    // Screen check: the dot is placed against its button, so every rail button is positioned (only Settings was, and the
    // plugin's dot landed outside the window)
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')
    expect(css).toMatch(/\.rail-btn \{[^}]*position: relative;/)
  })
})
