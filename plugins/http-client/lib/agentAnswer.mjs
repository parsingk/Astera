// @ts-check
// What an agent gets back from a request (HTTP Client agent tools design §4): the request as sent and the answer, with
// credentials masked by the panel's rules (lib/mask.js: by name, in headers, query values and any body) on top of the
// secrets Astera's broker already took out; a text body cut at TEXT_MAX characters and further until the whole answer as
// JSON fits DATA_MAX (the Host cuts at 48,000 and wraps it); a binary body as its size and type. A 4xx or 5xx is an
// answer, as in the panel.

export const TEXT_MAX = 40_000
export const DATA_MAX = 46_000
const SUMMARY_URL_MAX = 160

/** @typedef {{ method: string, url: string, headers: Record<string, string>, body?: string }} SentRequest */
/** @typedef {Awaited<ReturnType<import('@astera-app/plugin-sdk').PluginNet['request']>>} Response */

/** @param {number} n */
const sizeOf = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/**
 * @param {SentRequest} req the request as composed, its secret references as written
 * @param {Response} res the broker's answer
 * @param {any} mask the panel's lib/mask.js
 * @returns {{ summary: string, data: { request: Record<string, unknown>, response: Record<string, unknown> } }}
 */
export function agentAnswer(req, res, mask) {
  const binary = res.bodyEncoding === 'base64'
  const bytes = binary ? Buffer.from(res.body, 'base64').length : Buffer.byteLength(res.body)
  /** @type {Record<string, unknown>} */
  const response = { status: res.status, ms: res.ms, headers: { ...mask.maskHeaderObject(res.headers) } }
  if (binary) response.binary = { bytes, type: res.headers['content-type'] ?? null }
  else {
    let body = String(mask.maskText(res.body))
    if (body.length > TEXT_MAX) {
      body = body.slice(0, TEXT_MAX)
      response.bodyCut = true
    }
    response.body = body
  }
  if (res.truncated) response.truncated = true
  if (res.redirectedTo !== undefined) response.redirectedTo = res.redirectedTo
  const url = String(mask.maskUrl(req.url))
  const data = { request: { method: req.method, url, headers: { ...mask.maskHeaderObject(req.headers) } }, response }
  // JSON writes a quote or a control character as two or more: cut further until the whole answer fits
  for (let over = JSON.stringify(data).length - DATA_MAX; over > 0 && typeof response.body === 'string' && response.body.length > 0; over = JSON.stringify(data).length - DATA_MAX) {
    response.body = response.body.slice(0, Math.max(0, response.body.length - Math.ceil(over / 2) - 16))
    response.bodyCut = true
  }
  const shown = url.length > SUMMARY_URL_MAX ? `${url.slice(0, SUMMARY_URL_MAX)}…` : url
  return { summary: `${req.method} ${shown}: ${res.status}, ${sizeOf(bytes)}, ${res.ms} ms`, data }
}
