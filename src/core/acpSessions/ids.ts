export const ACP_SESSION_ID = /^acp_[0-9a-f]{12}$/
export const isAcpSessionId = (id: unknown): id is string => typeof id === 'string' && ACP_SESSION_ID.test(id)
