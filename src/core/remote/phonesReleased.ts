// Whether this Astera names phones at all (Mobile M1 design §5). The computer's side is in a release before the phone app is:
// until then Settings has no page for it, and the command line neither lists its commands nor runs them.

/** Turned to true with the phone app's release. The help, `agent-context` and docs/cli.md then name the commands; the test
 *  that holds docs/cli.md to the help says so. */
export const PHONES_RELEASED: boolean = false

/** `packaged`: an Astera somebody installed, not one built from the source to work on. */
export const phonesShown = (o: { env: Readonly<Record<string, string | undefined>>; packaged: boolean }): boolean => PHONES_RELEASED || !o.packaged || o.env.ASTERA_PHONES === '1'
