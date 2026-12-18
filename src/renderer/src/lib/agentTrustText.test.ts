// The confirm a person gives before a registered agent's program may run (custom agents design 4.3, ruling R10): the name,
// the command line and the variables (plain values shown, secrets by name only), the warning last, and Cancel holding
// the focus so a stray Enter allows nothing.
import { describe, it, expect } from 'vitest'
import { trustPromptOf } from './agentTrustText'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'

const t = (key: MessageKey, params?: MessageParams): string => translate('ko', key, params)
const R: ExternalReviewer = {
  id: 'ext_0000beef',
  name: 'My Agent',
  command: 'D:\\tools\\myagent.exe',
  args: ['--acp'],
  env: [
    { name: 'MY_API_KEY', secret: true },
    { name: 'MY_REGION', secret: false, value: 'ap-northeast-2' }
  ]
}

describe('trustPromptOf', () => {
  it('the confirm shows plain values and hides secrets', () => {
    const p = trustPromptOf(R, t)
    expect(p.body).toContain('MY_REGION=ap-northeast-2')
    expect(p.body).toContain('MY_API_KEY(비밀)')
    expect(p.confirmLabel).toBe('실행 허용')
  })

  it('is the name, the command line and the variables in that order, the warning last, with Cancel focused', () => {
    expect(trustPromptOf(R, t)).toEqual({
      title: '이 에이전트를 실행해도 될까요?',
      body: 'My Agent\n실행: D:\\tools\\myagent.exe --acp\n환경 변수: MY_API_KEY(비밀), MY_REGION=ap-northeast-2',
      footer: '이 명령은 이 PC 에서 내 권한으로 실행됩니다. 직접 등록했거나 믿을 수 있는 프로그램인지 확인하세요.',
      confirmLabel: '실행 허용',
      cancelFocus: true
    })
  })

  // DeepSeek's dsh-tui is another program than its dsh, so the confirm names it too (the approved mockup)
  it('names the terminal program a DeepSeek account runs, after the command line', () => {
    const p = trustPromptOf({ id: R.id, name: 'DeepSeek 개인', command: 'dsh', args: ['--profile', 'acp'], preset: 'deepseek-harness', terminal: 'C:\\Users\\me\\AppData\\Roaming\\npm\\dsh-tui.cmd' }, t)
    expect(p.body).toBe('DeepSeek 개인\n실행: dsh --profile acp\n터미널 프로그램: C:\\Users\\me\\AppData\\Roaming\\npm\\dsh-tui.cmd')
  })

  it('has no variables line for a registration without variables, and quotes an argument with a space', () => {
    const p = trustPromptOf({ id: R.id, name: 'Mine', command: 'C:\\Program Files\\mine.exe', args: ['acp'] }, t)
    expect(p.body).toBe('Mine\n실행: "C:\\Program Files\\mine.exe" acp')
    expect(p).not.toHaveProperty('code')
  })
})
