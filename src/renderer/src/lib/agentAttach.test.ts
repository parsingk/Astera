import { describe, it, expect } from 'vitest'
import { ACP_IMAGES_TOTAL_MAX_BYTES, ACP_IMAGE_MAX_BYTES } from '../../../core/acp/attachmentLimits'
import { agentAttachmentOf, attachmentsForSend, composerPathText } from './agentAttach'

const MIB = 1024 * 1024

describe('what an agent chat makes of a dropped, pasted or picked file', () => {
  it('a dropped file is a link', () => {
    expect(agentAttachmentOf({ path: 'C:\\p\\a.png', size: 10, type: 'image/png' }, null, true)).toEqual({ kind: 'link', path: 'C:\\p\\a.png' })
  })

  it('a pasted 1 MiB png to an agent that takes images is an image', () => {
    expect(agentAttachmentOf({ path: null, size: MIB, type: 'image/png' }, '/ud/attachments/x.png', true)).toEqual({ kind: 'image', path: '/ud/attachments/x.png', mime: 'image/png', bytes: MIB })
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

describe('the images of one send stay within the total budget', () => {
  const pasted = (i: number, size: number) => agentAttachmentOf({ path: null, size, type: 'image/png' }, `/ud/attachments/${i}.png`, true)
  const remembered = (list: ReturnType<typeof pasted>[]) => new Map(list.map((a) => [a.path, a]))
  const textOf = (list: ReturnType<typeof pasted>[]) => list.map((a) => composerPathText(a.path)).join('')

  it('four 5.5 MiB images give three images and one link to its saved copy, in order', () => {
    const four = [0, 1, 2, 3].map((i) => pasted(i, ACP_IMAGE_MAX_BYTES))
    const out = attachmentsForSend(textOf(four), remembered(four))
    expect(out.map((a) => a.kind)).toEqual(['image', 'image', 'image', 'link'])
    expect(out.map((a) => a.path)).toEqual(four.map((a) => a.path))
    expect(out[3]).toEqual({ kind: 'link', path: '/ud/attachments/3.png' })
  })

  it('small images stay images, and the budget is 20 MiB', () => {
    expect(ACP_IMAGES_TOTAL_MAX_BYTES).toBe(20 * MIB)
    const many = Array.from({ length: 10 }, (_, i) => pasted(i, MIB))
    expect(attachmentsForSend(textOf(many), remembered(many)).every((a) => a.kind === 'image')).toBe(true)
  })

  it('a link and an over-budget image keep their place among the others', () => {
    const big = [0, 1, 2, 3].map((i) => pasted(i, ACP_IMAGE_MAX_BYTES))
    const small = pasted(9, 10)
    const out = attachmentsForSend(textOf([...big, small]), remembered([...big, small]), [{ kind: 'link', path: '/p/a.ts' }])
    expect(out.map((a) => [a.kind, a.path])).toEqual([
      ['link', '/p/a.ts'],
      ['image', '/ud/attachments/0.png'],
      ['image', '/ud/attachments/1.png'],
      ['image', '/ud/attachments/2.png'],
      ['link', '/ud/attachments/3.png'],
      ['image', '/ud/attachments/9.png']
    ])
  })
})
