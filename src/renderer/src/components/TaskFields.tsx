// Who works a Task and what checks its result: the two fields of the new-Task window, and of the one that starts a Task over on
// another computer (several-remotes design §17). `on` names the computer whose accounts or run configurations they are.
import type { Account } from '../../../core/types'
import { providerOf } from '../../../core/providers/meta'
import { useI18n } from '../i18n/I18nProvider'
import { AccountSelect } from './AccountSelect'
import { X } from 'lucide-react'

/** 계정 슬롯 최대 개수. 새 세션 대화상자의 MAX_ROLL_ACCOUNTS 와 같은 값이지만 **상수를 공유하지
 *  않는다** — 저쪽은 탭 세션의 롤링이고 이쪽은 Task 의 체인이다. 한쪽을 늘릴 때 다른 쪽이 따라
 *  움직이면 안 된다. core·CLI 에는 상한이 없다(롤링 코디네이터에 상한이 없다) — 이것은 레이아웃
 *  사정이고, 이 폼은 만들기 전용이라 CLI 로 넷 이상 지정한 Task 를 여기서 보여 줄 일이 없다. */
const MAX_TASK_ACCOUNTS = 3

/** 이 Task 를 띄울 계정들, 순서대로. 첫 계정이 provider 를 정하고 나머지는 한도에 걸렸을 때 갈아탈 순서다. */
export function TaskAccountsField({
  accounts,
  value,
  onChange,
  on,
  elsewhere = on !== undefined
}: {
  accounts: Account[]
  value: readonly string[]
  onChange(ids: string[]): void
  on?: string
  /** Whether they are added on another computer than this one. */
  elsewhere?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  /** 뒤에 빈 칸을 하나 더 세울지 — **그 칸에서 고를 것이 남았을 때만 세운다.** 이미 고른 계정은 다른
   *  칸의 항목에서 빠지므로(아래 filter), 계정이 하나뿐인 사람이 그것을 고르면 둘째 칸의 목록이 비고
   *  '추가 안 함' 한 줄만 있는 죽은 드롭다운이 남는다 — 계정이 하나인 사람이 가장 흔한 경우다.
   *  새 세션 대화상자가 '계정 추가' 버튼에 같은 판단을 쓴다(NewSessionDialog.tsx 의 canAdd).
   *  상한도 여기서 본다: 이것이 칸을 늘리는 유일한 길이므로 value 는 상한을 넘을 수 없다. */
  /** 첫 계정이 정한 provider. 아직 아무것도 안 골랐거나 그 id 가 목록에 없으면 null — 그때는
   *  좁힐 기준이 없으므로 모든 칸이 전부 보여 준다. */
  const head = accounts.find((a) => a.id === value[0])
  const headProvider = head ? providerOf(head) : null

  /** 그 칸에서 고를 수 있는 계정. **둘째 칸부터는 첫 계정과 같은 provider 만 낸다** — 섞이면 첫
   *  계정으로 띄운 CLI 가 한도에 걸렸을 때 다른 CLI 의 계정으로 갈아타려 하고, 그것은 갈아타기가
   *  아니라 다른 프로그램을 띄우는 일이다. task-create 도 섞인 목록을 거절하지만(server.ts), 고를
   *  수 없게 두는 것이 거절보다 낫다 — 사람이 고른 뒤에 안 된다고 말할 일이 없다. */
  const choicesFor = (index: number, slot: string): Account[] =>
    accounts.filter(
      (a) =>
        (a.id === slot || !value.includes(a.id)) &&
        (index === 0 || headProvider === null || providerOf(a) === headProvider)
    )

  const canAddSlot = value.length < MAX_TASK_ACCOUNTS && choicesFor(value.length, '').length > 0

  return (
    <div className="field">
      <label>{on !== undefined ? t('jobs.task.accountOn', { name: on }) : t('jobs.task.account')}</label>
      {/* 슬롯 하나씩. 첫 칸은 '지정 안 함'(빈 값)을 가질 수 있고, 뒤 칸은 고른 것만 남는다 —
          빈 뒤 칸은 뜻이 없으므로 값을 비우면 그 칸이 사라진다. 이미 고른 계정은 다른 칸의
          항목에서 빠진다(같은 계정을 두 칸에 넣으면 롤링이 두 계정인 줄 알고 같은 계정으로
          "갈아탄다" — task-create 도 그 조합을 거절한다). 맨 뒤의 빈 칸은 고를 것이 남았을
          때만 붙는다(canAddSlot). */}
      {(canAddSlot ? [...value, ''] : value).map((slot, i) => (
        <AccountSelect
          key={i}
          className="stack-item"
          accounts={choicesFor(i, slot)}
          value={slot}
          onChange={(id) => {
            const next = [...value]
            if (id === '') next.splice(i) // 이 칸부터 뒤를 버린다 — 위 주석
            else next[i] = id
            onChange(next.filter((x) => x !== ''))
          }}
          // 첫 칸의 빈 값은 더 이상 "기본 계정" 이 아니라 **아직 안 골랐다**는 뜻이다 —
          // 계정이 provider 를 정하므로 지정 없이 띄울 수 있는 길이 없다.
          allLabel={i === 0 ? t('jobs.task.accountPick') : t('jobs.task.accountNone')}
        />
      ))}
      <p className="modal-hint">{t('jobs.task.accountHint')}</p>
      {/* 계정이 하나도 등록되지 않았으면 고를 것이 없어 이 Task 를 만들 수 없다 — 칸을
          감추면 왜 만들기 버튼이 죽어 있는지 화면이 말하지 않는다. */}
      {accounts.length === 0 && (
        <p className="warn-text">{elsewhere ? t('jobs.runtime.noAccounts') : t('jobs.task.accountEmpty')}</p>
      )}
      {value.length > 0 && <p className="warn-text">{t('jobs.task.accountTrust')}</p>}
    </div>
  )
}

/** 완료 검사. 고른 순서가 실행 순서라 번호를 세우고 ↑↓ 로 바꾼다 — 첫 실패에서 멈추므로 순서가 비용을
 *  좌우한다. 드래그가 아닌 이유: 이 모달에 드래그 선례가 없고 셋 안팎의 목록에는 버튼이 더 빠르다. 아이콘만
 *  있는 버튼이라 aria-label 을 단다; 첫 항목의 ↑ 와 마지막의 ↓ 는 갈 곳이 없어 disabled. */
export function TaskChecksField({
  configs,
  value,
  onChange,
  on,
  children
}: {
  configs: readonly { id: string; name: string }[]
  value: readonly string[]
  onChange(ids: string[]): void
  on?: string
  /** What the window has to say of them, under the ones picked. */
  children?: React.ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  const checkNameOf = (id: string): string => configs.find((c) => c.id === id)?.name ?? id
  const unpicked = configs.filter((c) => !value.includes(c.id))
  /** 이웃과 자리를 바꾼다. 끝에서는 버튼이 disabled 라 범위 밖으로 가지 않는다 */
  const moveCheck = (i: number, dir: -1 | 1): void => {
    const next = [...value]
    ;[next[i], next[i + dir]] = [next[i + dir], next[i]]
    onChange(next)
  }
  return (
    <div className="field">
      <label>{on !== undefined ? t('jobs.task.validateOn', { name: on }) : t('jobs.task.validate')}</label>
      {value.length > 0 && (
        <ol className="detail-check-list">
          {value.map((id, i) => (
            <li key={id} className="detail-check-row">
              <span className="detail-check-no">{i + 1}</span>
              <span className="detail-check-name">{checkNameOf(id)}</span>
              <button
                type="button"
                title={t('jobs.task.checkUp')}
                aria-label={`${t('jobs.task.checkUp')}: ${checkNameOf(id)}`}
                disabled={i === 0}
                onClick={() => moveCheck(i, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                title={t('jobs.task.checkDown')}
                aria-label={`${t('jobs.task.checkDown')}: ${checkNameOf(id)}`}
                disabled={i === value.length - 1}
                onClick={() => moveCheck(i, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                title={t('jobs.task.checkRemove')}
                aria-label={`${t('jobs.task.checkRemove')}: ${checkNameOf(id)}`}
                onClick={() => onChange(value.filter((x) => x !== id))}
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ol>
      )}
      {children}
      {configs.length === 0 ? (
        <p className="modal-hint">{t('jobs.task.checksNone')}</p>
      ) : (
        <>
          <p className="modal-hint">{t('jobs.task.checksHint')}</p>
          {/* 다 골랐으면 이 줄이 빠진다 — 빈 "고르지 않은 것" 은 죽은 칸이다(의존 셀렉트와 같은 판단) */}
          {unpicked.length > 0 && (
            <div className="detail-check-pick">
              <span className="modal-hint">{t('jobs.task.checksUnpicked')}</span>
              {unpicked.map((c) => (
                <button key={c.id} type="button" className="detail-check-add" onClick={() => onChange([...value, c.id])}>
                  + {c.name}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
