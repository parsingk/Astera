// JSON read one way only (PE-C). JSON.parse takes a key named twice in one object as its last value, so two readers
// (the app, the CLI, the website build) could disagree about one signed text. A signed catalog index and key list are
// read through this, which refuses such a text instead.

/** The value `text` holds, or why it is refused: not JSON, or a key named twice in one object. */
export function parseStrictJson(text: string): { ok: true; value: unknown } | { ok: false; problem: string } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, problem: 'not JSON' }
  }
  const twice = duplicateKey(text)
  return twice === null ? { ok: true, value } : { ok: false, problem: `the key "${twice}" appears twice in one object` }
}

/** The first key named twice in one object of `text`, which JSON.parse has already read. One pass: a stack holds, for
 *  each open object, the keys seen and whether the next string is a key; a string is read from its quote to the
 *  closing unescaped quote and normalised with JSON.parse, so `"a"` and `"a"` are one key. */
function duplicateKey(text: string): string | null {
  const stack: ({ keys: Set<string>; expectKey: boolean } | null)[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      let j = i + 1
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      const top = stack[stack.length - 1]
      if (top && top.expectKey) {
        const key = JSON.parse(text.slice(i, j + 1)) as string
        if (top.keys.has(key)) return key
        top.keys.add(key)
        top.expectKey = false
      }
      i = j
    } else if (ch === '{') stack.push({ keys: new Set(), expectKey: true })
    else if (ch === '[') stack.push(null)
    else if (ch === '}' || ch === ']') stack.pop()
    else if (ch === ',') {
      const top = stack[stack.length - 1]
      if (top) top.expectKey = true
    }
  }
  return null
}
