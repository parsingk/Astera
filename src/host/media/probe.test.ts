// Remote render and outputs design §7.6: ffprobe found on the remote's own PATH and run on one project file at a time,
// with the reader named from the extension so a file cannot make it open another (A5)
import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MEDIA_EXTENSIONS, mediaKindOf } from '../../core/files/media'
import {
  FFPROBE_AT_ONCE,
  FFPROBE_FIND_AGAIN_MS,
  FFPROBE_OUTPUT_MAX,
  FFPROBE_TIMEOUT_MS,
  createMediaProbe,
  execProbeRun,
  factsOfProbe,
  ffprobeArgs,
  findFfprobe,
  type ProbeRun
} from './probe'

const head = ['-v', 'error', '-protocol_whitelist', 'file']
const tail = (p: string): string[] => ['-print_format', 'json', '-show_format', '-show_streams', '-i', `file:${p}`]
const mov = ['-f', 'mov', '-enable_drefs', '0']

describe('ffprobeArgs', () => {
  it.each([
    ['/p/a.mp4', mov],
    ['/p/a.MOV', mov],
    ['/p/a.m4v', mov],
    ['/p/a.avif', mov],
    ['/p/a.webm', ['-f', 'matroska']],
    ['/p/a.png', ['-f', 'png_pipe']],
    ['/p/a.jpg', ['-f', 'jpeg_pipe']],
    ['/p/a.jpeg', ['-f', 'jpeg_pipe']],
    ['/p/a.webp', ['-f', 'webp_pipe']],
    ['/p/a.gif', ['-f', 'gif']],
    ['/p/a.bmp', ['-f', 'bmp_pipe']],
    ['/p/a.ico', ['-f', 'ico']]
  ])('names the reader for %s', (p, fmt) => expect(ffprobeArgs(p)).toEqual([...head, ...fmt, ...tail(p)]))

  // The two tables must not drift: a kind the viewer opens with no reader named would be probed by guessing
  it('names a reader for every extension the viewer opens, and for no other', () => {
    expect(MEDIA_EXTENSIONS.length).toBeGreaterThanOrEqual(12)
    for (const ext of MEDIA_EXTENSIONS) expect(ffprobeArgs(`/p/a.${ext}`), ext).not.toBeNull()
    expect(mediaKindOf('/p/a.svg')).toBeNull()
  })

  it('has no arguments for an extension outside the table', () => {
    for (const p of ['/p/a.txt', '/p/a.svg', '/p/a.m3u8', '/p/a.ffconcat', '/p/mp4', '/p/a.mp4.txt']) expect(ffprobeArgs(p), p).toBeNull()
  })

  it('keeps a path with spaces, % and a leading dash in its name as one argument behind file:', () => {
    const p = '/home/u/my proj/-out %03d.jpg'
    const args = ffprobeArgs(p)!
    expect(args.at(-1)).toBe(`file:${p}`)
    expect(args.at(-2)).toBe('-i')
    expect(args.filter((a) => a.includes('%03d'))).toHaveLength(1)
  })

  it('reads a Windows path the same way', () => {
    expect(ffprobeArgs('C:\\work\\out\\a.mp4')!.at(-1)).toBe('file:C:\\work\\out\\a.mp4')
  })
})

describe('factsOfProbe', () => {
  it('reads the first video and audio streams and the length', () => {
    const json = {
      format: { duration: '42.48' },
      streams: [
        { codec_type: 'audio', codec_name: 'aac' },
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30000/1001' },
        { codec_type: 'video', codec_name: 'mjpeg', width: 1, height: 1 }
      ]
    }
    expect(factsOfProbe(json)).toEqual({ durationMs: 42_480, width: 1920, height: 1080, videoCodec: 'h264', audioCodec: 'aac', fps: 29.97 })
  })

  it('reads a whole frame rate and a still image', () => {
    expect(factsOfProbe({ streams: [{ codec_type: 'video', codec_name: 'png', width: 800, height: 600, avg_frame_rate: '25/1' }] })).toEqual({
      width: 800,
      height: 600,
      videoCodec: 'png',
      fps: 25
    })
  })

  it('leaves out whatever is missing or not a number', () => {
    expect(factsOfProbe({ format: { duration: 'N/A' }, streams: [{ codec_type: 'video', width: '1920', height: -1, avg_frame_rate: '0/0', codec_name: 7 }] })).toEqual({})
    expect(factsOfProbe({ format: { duration: '-3' }, streams: 'x' })).toEqual({})
    expect(factsOfProbe({})).toEqual({})
    expect(factsOfProbe(null)).toEqual({})
    expect(factsOfProbe('x')).toEqual({})
  })
})

describe('createMediaProbe', () => {
  it('bounds a run at five seconds and 256 KiB, two at a time, and looks for ffprobe again after a minute', () => {
    expect([FFPROBE_TIMEOUT_MS, FFPROBE_OUTPUT_MAX, FFPROBE_AT_ONCE, FFPROBE_FIND_AGAIN_MS]).toEqual([5_000, 262_144, 2, 60_000])
  })

  it('says there is no ffprobe, and looks again only after a minute', async () => {
    let now = 0
    const find = vi.fn(async () => null)
    const log = vi.fn()
    const p = createMediaProbe({ find, now: () => now, log })
    expect(await p.probe('/p/a.mp4')).toBe('no-ffprobe')
    expect(await p.probe('/p/a.mp4')).toBe('no-ffprobe')
    expect(find).toHaveBeenCalledTimes(1)
    now = 59_999
    await p.probe('/p/a.mp4')
    expect(find).toHaveBeenCalledTimes(1)
    now = 60_000
    await p.probe('/p/a.mp4')
    expect(find).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('finds ffprobe once, logs where, and runs it with the limits', async () => {
    const run = vi.fn<ProbeRun>(async () => JSON.stringify({ format: { duration: '1' }, streams: [] }))
    const log = vi.fn()
    const find = vi.fn(async () => '/usr/bin/ffprobe')
    const p = createMediaProbe({ find, run, log })
    expect(await p.probe('/p/a.mp4')).toEqual({ durationMs: 1000 })
    await p.probe('/p/b.mp4')
    expect(find).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toContain('/usr/bin/ffprobe')
    expect(run).toHaveBeenCalledWith('/usr/bin/ffprobe', ffprobeArgs('/p/a.mp4'), { timeoutMs: 5_000, maxBytes: 262_144 })
  })

  it('an ffprobe found after a miss is used from then on', async () => {
    let now = 0
    let at: string | null = null
    const run = vi.fn<ProbeRun>(async () => '{}')
    const p = createMediaProbe({ find: async () => at, run, now: () => now, log: () => {} })
    expect(await p.probe('/p/a.mp4')).toBe('no-ffprobe')
    at = '/opt/ffprobe'
    now = 60_000
    expect(await p.probe('/p/a.mp4')).toEqual({})
    expect(run.mock.calls[0][0]).toBe('/opt/ffprobe')
  })

  it('a run that fails, times out, overflows or prints no JSON is a failure', async () => {
    for (const out of [null, 'not json', '']) {
      expect(await createMediaProbe({ find: async () => '/b', run: async () => out, log: () => {} }).probe('/p/a.mp4')).toBe('failed')
    }
    const thrown: ProbeRun = async () => {
      throw new Error('spawn failed')
    }
    expect(await createMediaProbe({ find: async () => '/b', run: thrown, log: () => {} }).probe('/p/a.mp4')).toBe('failed')
  })

  it('never runs ffprobe for an extension outside the table', async () => {
    const run = vi.fn<ProbeRun>(async () => '{}')
    const find = vi.fn(async () => '/b')
    expect(await createMediaProbe({ find, run, log: () => {} }).probe('/p/a.txt')).toBe('failed')
    expect(run).not.toHaveBeenCalled()
    expect(find).not.toHaveBeenCalled()
  })

  it('runs two at a time and makes a third wait', async () => {
    const done: Array<(out: string) => void> = []
    const run = vi.fn<ProbeRun>(() => new Promise<string>((r) => done.push(r)))
    const p = createMediaProbe({ find: async () => '/b', run, log: () => {} })
    const all = [p.probe('/p/1.mp4'), p.probe('/p/2.mp4'), p.probe('/p/3.mp4')]
    await new Promise((r) => setTimeout(r, 10))
    expect(run).toHaveBeenCalledTimes(2)
    done[0]('{}')
    await new Promise((r) => setTimeout(r, 10))
    expect(run).toHaveBeenCalledTimes(3)
    done[1]('{}')
    done[2]('{}')
    expect(await Promise.all(all)).toEqual([{}, {}, {}])
  })

  it('a failed run gives its turn to the next', async () => {
    let n = 0
    const run: ProbeRun = async () => {
      n += 1
      if (n <= 2) throw new Error('x')
      return '{}'
    }
    const p = createMediaProbe({ find: async () => '/b', run, log: () => {} })
    expect(await Promise.all([p.probe('/p/1.mp4'), p.probe('/p/2.mp4'), p.probe('/p/3.mp4'), p.probe('/p/4.mp4')])).toEqual(['failed', 'failed', {}, {}])
  })
})

// The real runner, with node standing in for ffprobe: what it prints is the answer, and either limit ends it
describe('execProbeRun', () => {
  const limits = { timeoutMs: 5_000, maxBytes: 4096 }
  it('answers what the program printed', async () => {
    expect(await execProbeRun(process.execPath, ['-e', 'process.stdout.write("{}")'], limits)).toBe('{}')
  })
  it('answers null for a program that fails or is not there', async () => {
    expect(await execProbeRun(process.execPath, ['-e', 'process.stdout.write("{}"); process.exit(3)'], limits)).toBeNull()
    expect(await execProbeRun(path.join(os.tmpdir(), 'astera-no-such-ffprobe'), [], limits)).toBeNull()
  })
  it('answers null for output past the limit', async () => {
    expect(await execProbeRun(process.execPath, ['-e', 'process.stdout.write("x".repeat(100000))'], limits)).toBeNull()
  })
  it('ends a program that runs past the time limit', async () => {
    const started = Date.now()
    expect(await execProbeRun(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 300, maxBytes: 4096 })).toBeNull()
    expect(Date.now() - started).toBeLessThan(10_000)
  })
  it('hands an argument over as it is, with no shell in between', async () => {
    const odd = 'file:/p/$(echo x) `y` %03d "q".mp4'
    expect(await execProbeRun(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', odd], limits)).toBe(odd)
  })
})

describe('findFfprobe', () => {
  let dirs: string[] = []
  afterEach(async () => {
    for (const d of dirs) await fs.rm(d, { recursive: true, force: true })
    dirs = []
  })
  const mk = async (): Promise<string> => {
    const d = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-ffprobe-'))
    dirs.push(d)
    return d
  }
  const name = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'

  it('finds ffprobe on the login PATH before the service PATH', async () => {
    const [login, service, empty] = [await mk(), await mk(), await mk()]
    await fs.writeFile(path.join(login, name), '', { mode: 0o755 })
    await fs.writeFile(path.join(service, name), '', { mode: 0o755 })
    const at = await findFfprobe({ loginPath: { fresh: async () => login }, env: { PATH: [empty, service].join(path.delimiter) }, platform: process.platform })
    expect(at).toBe(path.join(login, name))
  })

  it('falls back to the service PATH when the login PATH has none or could not be read', async () => {
    const [service, empty] = [await mk(), await mk()]
    await fs.writeFile(path.join(service, name), '', { mode: 0o755 })
    const env = { PATH: [empty, service].join(path.delimiter) }
    expect(await findFfprobe({ loginPath: { fresh: async () => empty }, env, platform: process.platform })).toBe(path.join(service, name))
    expect(await findFfprobe({ loginPath: { fresh: async () => null }, env, platform: process.platform })).toBe(path.join(service, name))
  })

  it('answers null when there is none, and never a folder of that name', async () => {
    const [a, b] = [await mk(), await mk()]
    await fs.mkdir(path.join(a, name))
    expect(await findFfprobe({ loginPath: { fresh: async () => null }, env: { PATH: [a, b].join(path.delimiter) }, platform: process.platform })).toBeNull()
    expect(await findFfprobe({ loginPath: { fresh: async () => null }, env: {}, platform: process.platform })).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('passes over a file that may not be run', async () => {
    const [a, b] = [await mk(), await mk()]
    await fs.writeFile(path.join(a, name), '', { mode: 0o644 })
    await fs.writeFile(path.join(b, name), '', { mode: 0o755 })
    expect(await findFfprobe({ loginPath: { fresh: async () => null }, env: { PATH: [a, b].join(path.delimiter) }, platform: process.platform })).toBe(path.join(b, name))
  })

  // Final review, set aside: an entry such as `.` or `bin` is read against whatever folder the Host runs in, so a
  // project that ships a file called ffprobe could be the one that is run. Only an absolute entry names a place
  it('passes over a PATH entry that is not absolute', async () => {
    const [here, real] = [await mk(), await mk()]
    await fs.writeFile(path.join(here, name), '', { mode: 0o755 })
    await fs.writeFile(path.join(real, name), '', { mode: 0o755 })
    const rel = path.relative(process.cwd(), here)
    // another drive: there is no relative path to it, and nothing to check
    if (path.isAbsolute(rel)) return
    expect(await findFfprobe({ loginPath: { fresh: async () => null }, env: { PATH: [rel, '.', real].join(path.delimiter) }, platform: process.platform })).toBe(path.join(real, name))
    expect(await findFfprobe({ loginPath: { fresh: async () => rel }, env: { PATH: rel }, platform: process.platform })).toBeNull()
  })
})
