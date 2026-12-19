// The key of an agent a plugin declares: the plugin's npm name, a colon, the agent's id (provider plugin SDK design §5).
// Imports nothing, so the registrations' own module reads it without the cycle declared.ts would bring.

/** `<npm name>:<contribution id>`, each held to the manifest's own pattern (declared.test.ts holds the two together). */
export const DECLARED_AGENT_KEY = /^(?:@[a-z0-9-][a-z0-9-._]*\/)?[a-z0-9-][a-z0-9-._]*:[a-z0-9][a-z0-9._-]{0,63}$/
