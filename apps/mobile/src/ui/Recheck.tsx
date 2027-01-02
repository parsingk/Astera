// At the foot of a result: the checks of the work run again, as it is now.
import type { ReactNode } from 'react'
import type { ComputerView } from '../../../../packages/mobile-client/src'
import { toast } from '../client'
import { COMMANDS, moreSaid } from '../lib/more'
import { useAct } from './act'
import { Button } from './Button'
import { useLook } from './Look'
import { Underway } from './Underway'

export function Recheck({ computer, id, main }: { computer: ComputerView; id: string; main: boolean }): ReactNode {
  const { t } = useLook()
  const { going, checking, off, go } = useAct(computer, COMMANDS.recheck, id)
  const press = async (): Promise<void> => {
    const said = moreSaid(await go(() => computer.run(COMMANDS.recheck, { task: id }).end), 'recheck', t)
    if (said) toast.say(said)
  }
  return (
    <>
      <Button kind={main ? 'primary' : 'plain'} label={t('recheck')} disabled={off} onPress={() => void press()} />
      {going && <Underway checking={checking} />}
    </>
  )
}
