// A server project's test results in its Problems list (server runs design §5.11): one row per failed case, built as this
// computer's are (core/tests/problems.ts) without the file-changed marks, beside the language servers' rows.
import type { Diagnostic } from '../../../core/problems/diagnostic'
import type { TestRunResult } from '../../../core/tests/model'
import { testFailureRows } from '../../../core/tests/problems'

/** The rows of a server project's results: their paths are the server's, absolute, under each run's folder. */
export function serverTestRows(results: readonly TestRunResult[] | undefined): Diagnostic[] {
  return results === undefined ? [] : testFailureRows(results).map((r) => r.d)
}

/** The language servers' rows (undefined while their first answer comes, null when the server cannot be reached) with
 *  the test rows: the test rows stand alone while the language servers have nothing to show. */
export function withTestRows(lsp: Diagnostic[] | null | undefined, tests: Diagnostic[]): Diagnostic[] | null | undefined {
  if (tests.length === 0) return lsp
  return lsp == null ? tests : [...lsp, ...tests]
}
