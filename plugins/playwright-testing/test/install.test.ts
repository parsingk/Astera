// The browser install (PE-06): what `playwright install --dry-run chromium` says it would download and where, shown
// before the person approves; then the install itself, Chromium only.
import { describe, it, expect } from 'vitest'

const { readDryRun, installArgs } = await import('../lib/install.mjs')

/** Playwright 1.65.2's `install --dry-run chromium` on Windows with PLAYWRIGHT_BROWSERS_PATH=C:\pw (2026-12-06). */
const DRY_RUN = [
  'Chrome for Testing 159.0.8154.6 (playwright chromium v1255)',
  '  Install location:    C:\\pw\\chromium-1255',
  '  Download url:        https://cdn.playwright.dev/builds/cft/159.0.8154.6/win64/chrome-win64.zip',
  '',
  'FFmpeg (playwright ffmpeg v1013)',
  '  Install location:    C:\\pw\\ffmpeg-1013',
  '  Download url:        https://cdn.playwright.dev/dbazure/download/playwright/builds/ffmpeg/1013/ffmpeg-win64.zip',
  '  Download fallback 1: https://playwright.download.prss.microsoft.com/dbazure/download/playwright/builds/ffmpeg/1013/ffmpeg-win64.zip',
  '  Download fallback 2: https://cdn.playwright.dev/builds/ffmpeg/1013/ffmpeg-win64.zip',
  '',
  'Chrome Headless Shell 159.0.8154.6 (playwright chromium-headless-shell v1255)',
  '  Install location:    C:\\pw\\chromium_headless_shell-1255',
  '  Download url:        https://cdn.playwright.dev/builds/cft/159.0.8154.6/win64/chrome-headless-shell-win64.zip',
  '',
  'Winldd (playwright winldd v1007)',
  '  Install location:    C:\\pw\\winldd-1007',
  '  Download url:        https://cdn.playwright.dev/dbazure/download/playwright/builds/winldd/1007/winldd-win64.zip',
  ''
].join('\r\n')

describe('the browser install', () => {
  it('reads what the dry run would download and where', () => {
    expect(readDryRun(DRY_RUN)).toEqual([
      { title: 'Chrome for Testing 159.0.8154.6 (playwright chromium v1255)', folder: 'C:\\pw\\chromium-1255' },
      { title: 'FFmpeg (playwright ffmpeg v1013)', folder: 'C:\\pw\\ffmpeg-1013' },
      { title: 'Chrome Headless Shell 159.0.8154.6 (playwright chromium-headless-shell v1255)', folder: 'C:\\pw\\chromium_headless_shell-1255' },
      { title: 'Winldd (playwright winldd v1007)', folder: 'C:\\pw\\winldd-1007' }
    ])
  })

  it('reads nothing from nothing, and skips a block with no install location', () => {
    expect(readDryRun('')).toEqual([])
    expect(readDryRun('Something else\n  Download url: https://x\n')).toEqual([])
    expect(readDryRun('\u001b[1mChrome\u001b[22m\n  Install location:    /home/me/.cache/ms-playwright/chromium-1255\n')).toEqual([{ title: 'Chrome', folder: '/home/me/.cache/ms-playwright/chromium-1255' }])
  })

  it('installs Chromium only, the dry run first', () => {
    expect(installArgs('C:\\work\\shop\\node_modules\\@playwright\\test\\cli.js', true)).toEqual(['C:\\work\\shop\\node_modules\\@playwright\\test\\cli.js', 'install', '--dry-run', 'chromium'])
    expect(installArgs('/x/cli.js', false)).toEqual(['/x/cli.js', 'install', 'chromium'])
  })
})
