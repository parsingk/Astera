// The order of two semver versions: plugin catalogs and the versions of Astera itself (remote update design §5.1).

/** -1, 0 or 1 by release, then a prerelease before its release, its dot parts compared as semver does: numbers by
 *  value and below words, words by text, a shorter run of equal parts first (final review m6). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): [number[], string[]] => {
    const [core, pre = ''] = v.split('+')[0].split(/-(.*)/s)
    return [core.split('.').map(Number), pre === '' ? [] : pre.split('.')]
  }
  const [ca, pa] = parse(a)
  const [cb, pb] = parse(b)
  for (let i = 0; i < 3; i++) if (ca[i] !== cb[i]) return ca[i] < cb[i] ? -1 : 1
  if (pa.length === 0 || pb.length === 0) return pa.length === pb.length ? 0 : pa.length === 0 ? 1 : -1
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i]
    const y = pb[i]
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1
    if (nx !== ny) return nx ? -1 : 1
    return x < y ? -1 : 1
  }
  return pa.length === pb.length ? 0 : pa.length < pb.length ? -1 : 1
}
