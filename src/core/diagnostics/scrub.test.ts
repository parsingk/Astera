import { describe, expect, it } from 'vitest'
import { LINES_A_TURN, createScrubber, scrubLines } from './scrub'

const linux = createScrubber({
  home: '/home/leejh',
  user: 'leejh',
  computers: ['build-box.corp.example', 'build-box'],
  accounts: [
    { dir: '/home/leejh/.claude', label: 'work' },
    { dir: '/home/leejh/.claude-accounts/lee-example-com', label: 'lee@example.com' },
    { dir: '/home/leejh/.codex-accounts/side', label: 'side' }
  ],
  windows: false
})
const win = createScrubber({ home: 'C:\\Users\\Leejh', user: 'Leejh', computers: ['DESKTOP-AB12CD3'], accounts: [{ dir: 'D:\\acc\\team-one', label: '회사' }], windows: true })

describe('createScrubber (remote logs and diagnosis design §5.5)', () => {
  it('the home folder becomes ~ in any path', () => {
    expect(linux('server runs: dev started in /home/leejh/work/promo')).toBe('server runs: dev started in ~/work/promo')
    expect(linux('listening at unix:/home/leejh')).toBe('listening at unix:~')
    expect(linux('/home/leejhx/work')).toBe('/home/leejhx/work')
    expect(win('at c:\\users\\leejh\\AppData and "C:\\\\Users\\\\Leejh\\\\x" and C:/Users/Leejh/y')).toBe('at ~\\AppData and "~\\\\x" and ~/y')
  })
  it('the login name goes as a word, in any case, and stays inside another word', () => {
    expect(linux('LeeJH ran -home-leejh-work for leejh.')).toBe('<user> ran -home-<user>-work for <user>.')
    expect(linux('leejhs and xleejh')).toBe('leejhs and xleejh')
    expect(win('/mnt/c/Users/leejh/x')).toBe('/mnt/c/Users/<user>/x')
    const dev = createScrubber({ home: '/home/dev', user: 'dev', computers: [], accounts: [], windows: false })
    expect(dev('run dev of develop, devices')).toBe('run <user> of develop, devices')
  })
  it('a name every machine has names nobody and stays', () => {
    for (const user of ['root', 'ubuntu', 'admin', 'user', 'debian', 'ec2-user']) {
      const s = createScrubber({ home: user === 'root' ? '/root' : `/home/${user}`, user, computers: ['localhost', 'ubuntu'], accounts: [], windows: false })
      expect(s(`${user} on Ubuntu at localhost`)).toBe(`${user} on Ubuntu at localhost`)
    }
    expect(createScrubber({ home: '/', user: 'svc-x', computers: [], accounts: [], windows: false })('/etc/x by svc-x')).toBe('/etc/x by <user>')
  })
  it("the computer's name goes, whole or its first label", () => {
    expect(linux('build-box.corp.example and BUILD-BOX: ready, build-boxes')).toBe('<computer> and <computer>: ready, build-boxes')
    expect(win('desktop-ab12cd3')).toBe('<computer>')
  })
  // Final review I8: a paired computer has the name a person gave it
  it('a name that says no more than what the thing is stays, since it is a word of every path', () => {
    const s = createScrubber({ home: '/home/leejh', user: 'leejh', computers: ['Office', 'home', 'laptop', "Minsu's Air"], accounts: [], windows: false })
    expect(s("/home/x on laptop in office by Minsu's Air")).toBe('/home/x on laptop in office by <computer>')
  })
  it("an account's folder goes as a path but the provider's own, and its name where it tells who", () => {
    expect(linux('synced /home/leejh/.claude-accounts/lee-example-com/skills, /home/leejh/.codex-accounts/side and /home/leejh/.claude/x')).toBe('synced <account 2>/skills, <account 3> and ~/.claude/x')
    expect(linux('account lee@example.com in lee-example-com')).toBe('account <account 2> in <account 2>')
    expect(linux('no work left on side')).toBe('no work left on side')
    expect(win('D:/acc/TEAM-ONE/x for 회사')).toBe('<account 1>/x for 회사')
  })
  it('an e-mail address goes', () => {
    expect(linux('mail kim.x+y@mail.example.co.kr, then git@github.com:o/r.git')).toBe('mail <email>, then git@github.com:o/r.git')
  })
  it('an address goes, and the loopback, the wildcards, versions and times stay', () => {
    expect(linux('10.0.0.4:22, [fe80::1]:47831, fe80::1%eth0, ::ffff:10.0.0.4 and 2001:db8:0:0:0:0:2:1.')).toBe('<ip>:22, [<ip>]:47831, <ip>, <ip> and <ip>.')
    const stay = '2026-12-26T05:03:21.000Z 127.0.0.1:47831 127.0.1.1 0.0.0.0 :: ::1 1.5.12 v1.5.12.0 6.8.0-51 5.15.167.4-microsoft-standard-WSL2 300.1.1.1 05:03:21 a::b::c'
    expect(linux(stay)).toBe(stay)
  })
  // Final review, minor 6: the letter in front is an escape's, or a colour's, not the name's
  it('a name, a folder and an address go after an escape too', () => {
    expect(linux('{"out":"\\nleejh\\tleejh\\n/home/leejh/x\\nbuild-box\\n10.0.0.4\\nfe80::1\\nkim@example.com"}')).toBe('{"out":"\\n<user>\\t<user>\\n~/x\\n<computer>\\n<ip>\\n<ip>\\<email>"}')
    expect(linux('file:%2Fhome%2Fleejh%2Fwork')).toBe('file:%2Fhome%2F<user>%2Fwork')
    expect(linux('\u001b[32mleejh\u001b[0m \u001b[1;32m10.0.0.4')).toBe('\u001b[32m<user>\u001b[0m \u001b[1;32m<ip>')
  })
  it('text of megabytes is no trouble', () => {
    const started = Date.now()
    for (const unit of ['1.', 'ab:', 'a@', 'leejh/', '/home/leejh ']) linux(unit.repeat(300_000))
    expect(Date.now() - started).toBeLessThan(6_000)
  })
})

describe('scrubLines', () => {
  it('gives way between its parts, and gives back every line in its place', async () => {
    const lines = Array.from({ length: LINES_A_TURN * 2 + 5 }, (_, i) => `leejh ${i}`)
    let turns = 0
    const seen: Array<{ lines: number; turns: number }> = []
    let over = false
    const tick = (): void =>
      void setImmediate(() => {
        turns++
        if (!over) tick()
      })
    tick()
    const out = await scrubLines(lines, (text) => {
      seen.push({ lines: text.split('\n').length, turns })
      return linux(text)
    })
    over = true
    expect(seen.map((s) => s.lines)).toEqual([LINES_A_TURN, LINES_A_TURN, 5])
    expect(seen[1].turns).toBeGreaterThan(seen[0].turns)
    expect(seen[2].turns).toBeGreaterThan(seen[1].turns)
    expect(out).toHaveLength(lines.length)
    expect(out[LINES_A_TURN + 1]).toBe(`<user> ${LINES_A_TURN + 1}`)
  })
  it('none is none, and an empty line stays one', async () => {
    expect(await scrubLines([], linux)).toEqual([])
    expect(await scrubLines(['', 'x', ''], linux)).toEqual(['', 'x', ''])
  })
})
