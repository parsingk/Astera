// @ts-check
// Whether a Docker endpoint is this computer (PE-04): a named pipe, a Unix socket, or TCP to a loopback address. An
// action against any other endpoint is asked about a second time, naming it.

/**
 * @param {string} endpoint `DockerEndpoint` as `docker context ls` prints it
 * @returns {boolean}
 */
export function isLocalEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint === '') return false
  if (/^npipe:\/\//i.test(endpoint) || /^unix:\/\//i.test(endpoint)) return true
  /** @type {URL} */
  let url
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'tcp:') return false
  const host = url.hostname.toLowerCase()
  return host === 'localhost' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}
