// When a language server's problems for a file are older than the file (Phase 3 Part 3, shared by main's Problems list
// and a server Host's answers to a paired computer): the file changed after the server spoke.
/** Whether a file changed after a finding about it was made: what marks a row `changed`. */
export const changedAfter = (st: { mtimeMs: number }, producedAt: string | undefined): boolean => producedAt !== undefined && st.mtimeMs > Date.parse(producedAt)
