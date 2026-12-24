// The media viewer with its two sources (remote render and outputs design §7.2): a file of this computer keeps its bar;
// a remote one shows its Runtime, its facts and one button, and says when its link is down without losing the picture.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'
import { localMediaSource, remoteMediaSource } from '../lib/mediaSource'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))

const { MediaViewer } = await import('./MediaViewer')
type Props = Parameters<typeof MediaViewer>[0]
const ko = (key: string): string => translate('ko', key as never)
const render = (props: Props): string => renderToStaticMarkup(React.createElement(MediaViewer, props))
const target = { runtimeId: 'rt', projectId: 'p1', path: 'out/a.mp4' }
const remote = (over: Partial<NonNullable<Props['remote']>> = {}): NonNullable<Props['remote']> => ({
  chip: { label: 'build-box', title: 'build-box' },
  linkDown: false,
  facts: { durationMs: 42_000, width: 1920, height: 1080, videoCodec: 'h264' },
  onDownload: () => {},
  ...over
})

describe('MediaViewer', () => {
  it('a local tab keeps its two buttons and has no chip, facts or band', () => {
    const html = render({ source: localMediaSource('/clips/out/a.mp4'), active: true, nonce: 0 })
    expect(html).toContain(ko('media.action.openExternal'))
    expect(html).toContain(ko('media.action.reveal'))
    expect(html).toMatch(/media-viewer-title[^>]*>a\.mp4</)
    expect(html).toMatch(/media-viewer-folder[^>]*>\/clips\/out</)
    for (const cls of ['media-viewer-chip', 'media-viewer-facts', 'media-viewer-band']) expect(html, cls).not.toContain(cls)
    expect(html).not.toContain(ko('workspace.server.download.start'))
  })

  it('a remote tab has the chip, the facts and Download, and neither local button', () => {
    const html = render({ source: remoteMediaSource(target), active: true, nonce: 0, remote: remote() })
    expect(html).toMatch(/media-viewer-chip[^>]*title="build-box"[^>]*>build-box</)
    expect(html).toMatch(/media-viewer-facts[^>]*>0:42 · 1920×1080 · H\.264</)
    expect(html).toContain(ko('workspace.server.download.start'))
    expect(html).not.toContain(ko('media.action.openExternal'))
    expect(html).not.toContain(ko('media.action.reveal'))
    expect(html).toMatch(/media-viewer-title[^>]*>a\.mp4</)
    expect(html).toMatch(/media-viewer-folder[^>]*>out</)
    expect(html).not.toContain('media-viewer-band')
    expect(html).not.toMatch(/media-viewer-stage dim/)
  })

  it('the bar reads chip, name, folder, facts, button, in that order', () => {
    const html = render({ source: remoteMediaSource(target), active: true, nonce: 0, remote: remote() })
    const at = ['media-viewer-chip', 'media-viewer-title', 'media-viewer-folder', 'media-viewer-facts', 'media-viewer-btn'].map((c) => html.indexOf(c))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('a remote tab with nothing known yet has no facts text', () => {
    const html = render({ source: remoteMediaSource(target), active: true, nonce: 0, remote: remote({ facts: null }) })
    expect(html).toMatch(/media-viewer-facts[^>]*><\/span>/)
  })

  it('says the link dropped, and dims the stage, while it is down', () => {
    const html = render({ source: remoteMediaSource(target), active: true, nonce: 0, remote: remote({ linkDown: true }) })
    expect(html).toContain(ko('preview.remote.dropped'))
    expect(html).toMatch(/media-viewer-band[^>]*role="status"/)
    expect(html).toMatch(/media-viewer-stage dim/)
    // the band is above the stage, under the bar
    expect(html.indexOf('media-viewer-band')).toBeGreaterThan(html.indexOf('media-viewer-bar'))
    expect(html.indexOf('media-viewer-band')).toBeLessThan(html.indexOf('media-viewer-stage'))
  })

  it('a file whose kind the viewer does not show says it cannot be opened', () => {
    expect(render({ source: remoteMediaSource({ ...target, path: 'notes.txt' }), active: true, nonce: 0, remote: remote() })).toContain(ko('media.error.cannotOpen'))
  })
})

// What cannot be drawn without a browser is held by the text: effects do not run in a static render
describe('MediaViewer source', () => {
  const src = readFileSync(path.join(__dirname, 'MediaViewer.tsx'), 'utf8')
  it('gives every look to lookStep, so one that could not be made changes nothing', () => {
    expect(src).toMatch(/const r = lookStep\(reloadRef\.current, seq, look\)/)
    expect(src).not.toMatch(/reloadStep\(/)
    expect(src).not.toMatch(/window\.api\.media\.stat/)
  })
  // Review focus 1: a file rendered again ends the stream and the element errors; the reload must clear that
  it('clears a failed element on every reload, and forgets its error', () => {
    expect(src).toMatch(/outageRef\.current = outageStep\(outageRef\.current, 'loaded'\)\.state\s*\n\s*setBroken\(false\)\s*\n\s*setStat\(look\)/)
  })
  it('shows an element error only when outageStep says so, and keeps where the element was', () => {
    expect(src).toMatch(/const onMediaError = [\s\S]{0,500}outageStep\(outageRef\.current, 'error'\)[\s\S]{0,300}if \(r\.broken\) setBroken\(true\)/)
    expect(src).toMatch(/const onMediaError = [\s\S]{0,300}resumeRef\.current = \{ time: /)
    // the video and the image both
    expect(src.match(/onError=\{\(e\) => onMediaError\(e\.currentTarget\)\}/g)).toHaveLength(2)
  })
  it('on the link coming back, looks once and loads an errored element again under a retry number', () => {
    expect(src).toMatch(/outageStep\(outageRef\.current, linkDown \? 'down' : 'up'\)[\s\S]{0,400}if \(r\.retry\) \{\s*setBroken\(false\)\s*setRetry\(\(n\) => n \+ 1\)\s*\}[\s\S]{0,200}checkRef\.current\(\)/)
    expect(src).toMatch(/source\.url\(mediaVersion\(stat\), retry\)/)
  })
  // Final review Minor 1: an error shown before anything said the link was down is the outage's, and the band says it
  it('hides a shown error when the link is said to be down', () => {
    expect(src).toMatch(/outageStep\(outageRef\.current, linkDown \? 'down' : 'up'\)[\s\S]{0,200}if \(linkDown\) \{[\s\S]{0,200}setBroken\(false\)\s*return\s*\}/)
  })
  // Final review Minor 6: at mount the link effect asked for a second look beside the mount's own
  it('looks from the link effect only when outageStep asks, which is never at mount', () => {
    expect(src).toMatch(/if \(r\.look && activeRef\.current\) checkRef\.current\(\)/)
    expect(src).not.toMatch(/\n\s*if \(activeRef\.current\) checkRef\.current\(\)/)
  })
  // Final review Minor 1: a second open of a file whose element gave up loads the same version again
  it('a second open is given to outageStep, and its retry loads the element again', () => {
    expect(src).toMatch(/if \(nonceRef\.current !== nonce\) \{\s*nonceRef\.current = nonce\s*const r = outageStep\(outageRef\.current, 'reopen'\)\s*outageRef\.current = r\.state\s*if \(r\.retry\) \{\s*setBroken\(false\)\s*setRetry\(\(n\) => n \+ 1\)\s*\}\s*\}\s*if \(active\) checkRef\.current\(\)/)
  })
  it('follows the source by its key, not by the object, which is new on every draw', () => {
    expect(src).toMatch(/\}, \[source\.key, nonce, active\]\)/)
  })
})

// A remote file's viewer: the source, the Runtime's link and its ffprobe put around the one viewer
describe('RemoteMediaViewer', () => {
  it('draws the viewer with its Runtime\'s chip and a download, and no band while the link is up', async () => {
    const { RemoteMediaViewer } = await import('./RemoteMediaViewer')
    const html = renderToStaticMarkup(React.createElement(RemoteMediaViewer, { target, runtimeName: 'build-box', canProbe: true, active: true, nonce: 0 }))
    expect(html).toMatch(/media-viewer-chip[^>]*>build-box</)
    expect(html).toMatch(/media-viewer-title[^>]*>a\.mp4</)
    expect(html).toContain(ko('workspace.server.download.start'))
    expect(html).not.toContain('media-viewer-band')
  })
  it('says the link dropped when the link store says so', async () => {
    const { noteServerAnswer } = await import('../lib/serverLinks')
    const { RemoteMediaViewer } = await import('./RemoteMediaViewer')
    noteServerAnswer('rt', true)
    const html = renderToStaticMarkup(React.createElement(RemoteMediaViewer, { target, runtimeName: 'build-box', canProbe: true, active: true, nonce: 0 }))
    expect(html).toContain(ko('preview.remote.dropped'))
    noteServerAnswer('rt', false)
  })
  const src = readFileSync(path.join(__dirname, 'RemoteMediaViewer.tsx'), 'utf8')
  // Final review Minor 5: when to ask is probeDue's (lib/mediaSource.ts), and the effect follows the three things it reads
  it('asks for the facts when probeDue says so, of the version loaded, and drops a late answer', () => {
    expect(src).toMatch(/const onLoaded = useCallback\(\(\): void => \{\s*setFacts\(null\)\s*setVersion\(\(n\) => n \+ 1\)\s*\}, \[\]\)/)
    expect(src).toMatch(/if \(!probeDue\(askRef\.current, \{ version, canProbe, linkDown: link\.down \}\)\) return/)
    expect(src).toMatch(/'media-probe', \{ root: target\.projectId, path: target\.path \}/)
    expect(src).toMatch(/if \(askRef\.current !== ask\) return/)
    expect(src).toMatch(/if \(probeDropped\(r\)\) \{\s*ask\.state = 'failed'\s*return\s*\}\s*ask\.state = 'answered'\s*setFacts\(probeFactsOf\(r\)\)/)
    expect(src).toMatch(/\}, \[version, canProbe, link\.down, target\.runtimeId, target\.projectId, target\.path\]\)/)
  })
  it('downloads through the remote explorer\'s download', () => {
    expect(src).toMatch(/startServerDownload\(target, target\.path, t\('workspace\.server\.download\.failed'\)\)/)
  })
})
