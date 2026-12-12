import { describe, it, expect } from 'vitest'
import { ACP_IMAGE_MAX_BYTES } from '../../../core/acp/attachmentLimits'
import { agentAttachmentOf, attachmentsForSend, composerPathText } from './agentAttach'

const MIB = 1024 * 1024

describe('what an agent chat makes of a dropped, pasted or picked file', () => {
  it('a dropped file is a link', () => {
    expect(agentAttachmentOf({ path: 'C:\\p\\a.png', size: 10, type: 'image/png' }, null, true)).toEqual({ kind: 'link', path: 'C:\\p\\a.png' })
  })

  it('a pasted 1 MiB png to an agent that takes images is an image', () => {
    expect(agentAttachmentOf({ path: null, size: MIB, type: 'image/png' }, '/ud/attachments/x.png', true)).toEqual({ kind: 'image', path: '/ud/attachments/x.png', mime: 'image/png' })
  })

  it('a pasted png at exactly the cap is an image, one byte over is a link', () => {
    expect(agentAttachmentOf({ path: null, size: ACP_IMAGE_MAX_BYTES, type: 'image/png' }, '/ud/attachments/x.png', true).kind).toBe('image')
    expect(agentAttachmentOf({ path: null, size: ACP_IMAGE_MAX_BYTES + 1, type: 'image/png' }, '/ud/attachments/x.png', true).kind).toBe('link')
  })

  it('an image at the cap, as base64 in its line, stays well under the incoming line limit', () => {
    expect(Math.ceil(ACP_IMAGE_MAX_BYTES / 3) * 4 + 64 * 1024).toBeLessThan(8 * MIB) // JSONRPC_LINE_MAX_CHARS (core/acp/jsonRpc.ts)
  })

  it('a pasted 7 MiB png is a link', () => {
    expect(agentAttachmentOf({ path: null, size: 7 * MIB, type: 'image/png' }, '/ud/attachments/x.png', true)).toEqual({ kind: 'link', path: '/ud/attachments/x.png' })
  })

  it('a pasted png to an agent without image support is a link', () => {
    expect(agentAttachmentOf({ path: null, size: MIB, type: 'image/png' }, '/ud/attachments/x.png', false)).toEqual({ kind: 'link', path: '/ud/attachments/x.png' })
  })

  it('a pasted bmp is a link', () => {
    expect(agentAttachmentOf({ path: null, size: MIB, type: 'image/bmp' }, '/ud/attachments/x.bmp', true)).toEqual({ kind: 'link', path: '/ud/attachments/x.bmp' })
  })
})

describe('what goes with a send', () => {
  it('the composer text is the path with forward slashes and a trailing space', () => {
    expect(composerPathText('C:\\p\\a b.png')).toBe('C:/p/a b.png ')
  })

  it('a remembered file goes only while its path text is still in the composer', () => {
    const kept = new Map([['C:/p/a.png', { kind: 'link' as const, path: 'C:\\p\\a.png' }]])
    expect(attachmentsForSend('see C:/p/a.png now', kept)).toEqual([{ kind: 'link', path: 'C:\\p\\a.png' }])
    expect(attachmentsForSend('see it', kept)).toEqual([])
    expect(attachmentsForSend('see C:/p/a.pngx', kept)).toEqual([])
  })

  it('a path with a space is found whole, and one file goes once', () => {
    const kept = new Map([['/p/a b.png', { kind: 'image' as const, path: '/p/a b.png', mime: 'image/png' }]])
    expect(attachmentsForSend('/p/a b.png /p/a b.png ', kept)).toHaveLength(1)
  })

  it('joins what is already going, without repeating a path', () => {
    const kept = new Map([['/p/a.ts', { kind: 'link' as const, path: '/p/a.ts' }]])
    expect(attachmentsForSend('/p/a.ts', kept, [{ kind: 'link', path: '/p/a.ts' }, { kind: 'link', path: '/p/b.ts' }])).toEqual([
      { kind: 'link', path: '/p/a.ts' },
      { kind: 'link', path: '/p/b.ts' }
    ])
  })
})
