import type { ScheduleConfig } from '../../../core/types'
import type { MessageKey } from '../../../core/i18n'

/** The step after an Antigravity or OpenCode session was created from the start form (release step 5): the schedule the
 *  person ticked is registered under the id the create call returned. Only when the box is ticked with a valid schedule.
 *  A registration main refuses (`false`) or a call that throws leaves the session open but without its schedule, so the
 *  person is told through `warn`; the tab opens either way. */
export async function registerAgentScheduleAfterStart(a: {
  id: string
  kind: 'terminal' | 'chat'
  schedOn: boolean
  schedule: ScheduleConfig | null
  register: (id: string, schedule: ScheduleConfig, kind: 'terminal' | 'chat') => Promise<boolean>
  warn: (key: MessageKey) => void
}): Promise<void> {
  if (!a.schedOn || !a.schedule) return
  let ok = false
  try {
    ok = (await a.register(a.id, a.schedule, a.kind)) === true
  } catch {
    ok = false
  }
  if (!ok) a.warn('session.new.schedRegisterFailed')
}
