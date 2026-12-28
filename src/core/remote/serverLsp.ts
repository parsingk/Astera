// Server language servers (design §5.2): the capability a Host's hello names when a paired computer may open its files
// to the Host's language servers, and the commands that need it. The app's Runtime client asks none of them of a Host
// whose hello lacks it.
export const SERVER_LSP_CAPABILITY = 'remote.lsp'

export const SERVER_LSP_READS = ['lsp-open', 'lsp-problems', 'lsp-status', 'lsp-log', 'lsp-settings'] as const
export const SERVER_LSP_CONTROLS = ['lsp-install', 'lsp-remove', 'lsp-restart', 'lsp-settings-set'] as const
