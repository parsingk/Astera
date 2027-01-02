// 롤링과 오케스트레이션의 이음매.
//
// **문제.** 롤은 세션을 죽이고 새 id 로 다시 띄운다. 그 kill 이 만든 exit 는 ipc.ts 의
// core.sessions.onExit 로 흘러 오케스트레이션의 handleExit 에도 도달하는데, 그 함수는 sessionId 로
// Dispatch 를 찾아 닫는다(closeDispatch). 그러면 **Dispatch 는 닫혔는데 워커는 살아서 일하는** 상태가
// 되고, 그 워커의 worker_done 은 받아 줄 열린 Dispatch 를 찾지 못한다. 게다가 닫는 과정에서
// consecutiveFailures 가 올라가 세 번이면 회로가 끊긴다.
//
// **해법.** exit 를 잠깐 미뤄 두고, 그 창 안에 롤 통지가 오면 미뤄 둔 것을 취소한 뒤 Dispatch 의
// 키를 새 세션으로 옮긴다(rekeyDispatch). 미룬 뒤에 도착한 exit 는 옛 id 로 열린 Dispatch 를 찾지
// 못하므로 저절로 no-op 이 된다(closeDispatch 가 ok(state, null) 을 낸다).
//
// **두 번째 책임: 정지 시점 스냅샷.** 이것도 같은 이음매의 일이다 — 정지 스냅샷은 "한 번의 정지에
// 한 번" 이어야 하는데, 한 번의 정지는 롤 상태를 여러 번 게시하므로 세션별 기억이 필요하다. 그
// 기억을 가질 수 있는 자리가 여기다(onRollState 의 주석에 자세히). ipc.ts 에 있던 동안은 이벤트마다
// 새로 시작하는 클로저였고, 그래서 마지막 게시가 정지 시점의 기준점을 덮어썼다.
//
// **이 구조는 Slack 에서 빌려 왔다.** core/slack/notifier.ts 가 같은 사건에 같은 방법을 쓴다 — EXIT_DELAY_MS
// 만큼 종료 알림을 미루고 onRolled 에서 그 타이머를 취소한다. 공통 층은 세우지 않는다:
// core/rolling/retry.ts 머리말이 "타이머 수명을 공통 부모로 올리는 것은 이 앱에서 버그를 가장 많이
// 낸 축" 이라고 적어 두었고, 두 구독자가 각자 자기 타이머를 갖는 것이 그 경고를 지키는 모양이다.
import {
  clearCoordinatorStop,
  recordCoordinatorStop,
  recordResume,
  recordStopHead,
  recordStopSnapshot,
  rekeyCoordinator,
  rekeyDispatch,
  rekeyExternalCoordinator,
  updateStopReset
} from '../state'
import type { Dispatch } from '../types'
import type { RollStateEvent } from '../../types'
import { git } from '../../worktrees/git'
import { handleExit, type OrchServerDeps } from '../command'
import { EXIT_DEFER_MS } from './exitOwner'

/** exit 처리를 미뤄 두는 창.
 *
 *  **Slack 의 EXIT_DELAY_MS 와 같은 값이고 같은 목적이다.** 원리상으로는 훨씬 짧아도 된다 — 롤은
 *  kill → spawn → 재키잉 → send('session:rolled') 를 한 동기 블록에서 하고 PTY exit 는 그 뒤 tick 에
 *  오기 때문이다. 3초를 쓰는 이유는 여유가 아니라 **일치**다: 같은 사건을 같은 창으로 보는 두
 *  구독자가 다른 값을 쓰면 한쪽만 취소된 상태가 존재할 수 있고, 그것을 재현하는 사람은 두 값을
 *  나란히 놓기 전에는 원인을 찾지 못한다.
 *
 *  코디네이터에게 이 지연은 보이지 않는다 — check --wait 의 기본 창은 300초다
 *  (DEFAULT_CHECK_TIMEOUT_MS).
 *
 *  **The value lives in core** (exitOwner.ts): the Host defers the exits of the sessions it owns by
 *  the same window, so the third subscriber to the same event reads the same number. */
export { EXIT_DEFER_MS }

export interface OrchRollTapDeps {
  /** git 실행 어댑터. gitSummary.ts 의 `GitSummaryDeps.git` 과 같은 관례 — 테스트 주입용이고,
   *  넘기지 않으면 실제 git(core/worktrees/git.ts)을 쓴다. */
  git?: typeof git
}

export class OrchRollTap {
  /** 미뤄 둔 exit. 키는 **옛** 세션 id 다 */
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 지금 정지 에피소드 안에 있는 세션들. 정지 스냅샷을 **에피소드에 들어갈 때 한 번만** 남기기
   *  위한 기억이고, 이 클래스가 그것을 가질 수 있는 유일한 자리다(ipc.ts 의 탭은 이벤트마다 새로
   *  시작하는 클로저였다).
   *
   *  키가 롤과 함께 옮겨 다닌다 — onRolled 에서 옛 id 의 표시를 새 id 로 이관한다. 한 에피소드는
   *  옛 세션에서 시작해 새 세션에서 끝나기 때문이다(정지→kill→respawn→재개).
   *
   *  **정확히는, 기록이 남을 수 있는 자리라면 에피소드보다 오래 살 수 없다.** 지우는 자리가 넷이다:
   *  'none'·'stalled' 게시, 'nudged' 로 오는 제자리 재개, 그리고 재키잉이 확정된 onRolled. 뒤의 둘 —
   *  재개가 실제로 기록되는 자리 — 이 필요한 이유는 onRollState 의 주석에 적었다(건너뛰어지는
   *  'none' 하나가 이 표시를 영구히 남게 만들었고, 그러면 그 세션의 다음 정지가 전부 기록되지
   *  않는다).
   *
   *  onRolled 안에는 표시를 새 id 로 옮긴(122행) 뒤에도 지우지 않고 돌아가는 이른 return 이 셋
   *  있다 — rekeyDispatch 거절(~129행), 워커 세션이 아니었던 경우(~133행), setState 커밋 실패
   *  (~146행). 그 셋 다 Dispatch 는 새 id 로 재키잉되지 않은 채 남으므로, 새 id 로 오는 다음 정지는
   *  거기 붙일 Dispatch 를 아예 찾지 못해(recordStop 이 조용히 넘어간다) 표시가 새 id 에 남아도
   *  잃는 기록이 없다. 사용자 탭 세션(~133행)의 표시도 같은 이유로 dispose() 까지 그저 남아 있을
   *  뿐이다. A coordinator's mark is not among them: its stops are recorded on the Run slot now
   *  (S6 limits D1), so onRolled deletes its mark once the slot rekey is committed.
   *
   *  **`'nudged'` 를 재개로 볼지 가르는 판별자도 겸한다** — onRollState 의 'nudged' 처리를 보라.
   *  이 세션에 정지가 기록돼 있을 때만 재개도 기록한다. */
  private stopped = new Set<string>()
  private readonly git: typeof git

  constructor(
    private deps: OrchServerDeps,
    tapDeps: OrchRollTapDeps = {}
  ) {
    this.git = tapDeps.git ?? git
  }

  /** 세션 종료. 곧바로 처리하지 않고 EXIT_DEFER_MS 뒤에 handleExit 을 부른다. */
  onExit(e: { sessionId: string; exitCode: number }): void {
    // 같은 세션의 두 번째 exit 는 무시한다 — 창을 다시 늘리면 첫 exit 가 그만큼 늦어진다.
    // slack.ts 의 `if (record.exitTimer) return` 과 같은 검사다.
    if (this.timers.has(e.sessionId)) return
    this.timers.set(
      e.sessionId,
      setTimeout(() => {
        this.timers.delete(e.sessionId)
        // No roll took the session on within the window, so it is over, and its stop mark with it (audit OR-7).
        this.stopped.delete(e.sessionId)
        // handleExit 은 비동기이고(probeLimit 의 파일 읽기 + setState 의 디스크 쓰기) 타이머 콜백은
        // 그것을 기다려 줄 자리가 없다. 잡히지 않은 rejection 은 프로세스를 죽이므로 ipc.ts 의 기존
        // 호출과 같은 .catch 관례를 따른다.
        void handleExit(this.deps, e).catch((err) =>
          this.deps.log?.(`handleExit failed session=${e.sessionId}: ${String(err)}`)
        )
      }, EXIT_DEFER_MS)
    )
  }

  /** 롤링 전환. 열린 Dispatch 를 새 세션·계정으로 옮기고, **그것이 실제로 성공했을 때만** 미뤄 둔
   *  exit 를 취소한다. 반환값은 재키잉된 Dispatch — 옮길 것이 없었거나 실패했으면 null 이다.
   *
   *  **취소를 rekeyDispatch 성공 뒤로 미루는 이유.** 거절 경로(다른 열린 Dispatch 가 이미 그
   *  세션 id 를 쓰고 있는 경우)에서 먼저 취소해 버리면 Dispatch 는 죽은 옛 세션 id 에 묶인 채
   *  남고, 그것을 닫을 유일한 길(미뤄 둔 exit)까지 함께 버려진다 — 열려 있는데 아무도 닫지 않는
   *  Dispatch 가 영원히 남는다. 거절 경로와 "옮길 Dispatch 가 없었다" 경로 모두 이 함수는 타이머를
   *  건드리지 않고 그대로 반환한다: 옛 세션은 어차피 죽었으므로, 미뤄 둔 exit 가 창 끝에 도착해
   *  (열려 있던 경우) Dispatch 를 정상적으로 닫아 준다.
   *
   *  **취소는 rekeyDispatch 가 ok 를 낸 뒤, setState 커밋 *전*에 한다.** 커밋이 실패해도 타이머를
   *  되살리지 않는다 — 되살려도 다시 올 exit 가 없다(옛 세션은 이미 죽었고, 그 죽음이 만든 exit는
   *  이 함수를 부르기 전에 이미 소비됐다). setState 실패는 로그로만 남고, 그 Dispatch 는 열린
   *  채(옛 세션 id 로) 남아 다음 앱 재시작의 outcome_unknown 정리(store.load)가 맡는다 — dispose()
   *  가 미뤄 둔 exit 를 버릴 때와 같은 결말이다.
   *
   *  **던지지 않는다** — 부르는 쪽은 롤링의 send 탭이고, 거기서 예외가 새면 롤 자체가 막힌다. */
  async onRolled(
    oldSessionId: string,
    newInfo: { id: string; accountId: string }
  ): Promise<Dispatch | null> {
    // 정지 에피소드 표시를 새 세션 id 로 옮긴다. **재키잉 성공 여부와 무관하다** — 이 표시는
    // Dispatch 가 아니라 *이벤트 흐름*을 따라가는 것이고, 롤 뒤의 'switching'(reattach)·'none' 은
    // 재키잉이 어떻게 됐든 새 id 로 온다. 옮기지 않으면 옛 id 의 표시가 그것을 지울 'none' 을
    // 영원히 못 만나고, 새 id 는 표시가 없어 respawn 직후의 게시를 새 정지로 오인한다.
    if (this.stopped.delete(oldSessionId)) this.stopped.add(newInfo.id)
    // A coordinator's slot follows the roll too (S6 R14). Before the Dispatch branch, whose "not a
    // worker" return every coordinator takes, and committed on its own: nothing below depends on it.
    //
    // **The roll ends the coordinator's stop, in the same commit** (S6 limits D1): the session runs
    // again on its new id, which is what the Dispatch branch below says of a worker by closing its
    // `resumes` entry. The rekey carries the stop over and this clears it, so no state ever has the
    // new session stopped. The episode mark goes too, once the commit holds, for the reason the
    // Dispatch branch deletes it: a coordinator's stops are recorded now, and a mark left on the new
    // id would drop its next stop.
    const slot = rekeyCoordinator(this.deps.getState(), { oldSessionId, newSessionId: newInfo.id })
    if (slot.ok && slot.value) {
      const cleared = clearCoordinatorStop(slot.state, { sessionId: newInfo.id })
      try {
        await this.deps.setState(cleared.ok ? cleared.state : slot.state)
        this.stopped.delete(newInfo.id)
        this.deps.log?.(`coordinator slot run=${slot.value.id} rekeyed ${oldSessionId} -> ${newInfo.id}`)
      } catch (err) {
        this.deps.log?.(`coordinator slot rekey commit failed run=${slot.value.id}: ${String(err)}`)
      }
    }
    // A session that drives Runs from outside follows the roll too (2026-10-13, spec E3). Its Runs are judged by
    // whether that session is alive, and the old id is gone after a roll, so left there the net would answer its
    // workers again. Committed on its own, like the slot above: nothing below depends on it.
    const external = rekeyExternalCoordinator(this.deps.getState(), { oldSessionId, newSessionId: newInfo.id })
    if (external.ok && external.value > 0) {
      try {
        await this.deps.setState(external.state)
        this.deps.log?.(`external coordinator of ${external.value} run(s) rekeyed ${oldSessionId} -> ${newInfo.id}`)
      } catch (err) {
        this.deps.log?.(`external coordinator rekey commit failed ${oldSessionId} -> ${newInfo.id}: ${String(err)}`)
      }
    }
    const now = this.deps.now?.() ?? new Date().toISOString()
    const r = rekeyDispatch(
      this.deps.getState(),
      { oldSessionId, newSessionId: newInfo.id, accountId: newInfo.accountId },
      now
    )
    if (!r.ok) {
      this.deps.log?.(`dispatch rekey rejected ${oldSessionId} -> ${newInfo.id}: ${r.error}`)
      return null
    }
    if (r.value === null) return null // 워커 세션이 아니었다 — 사용자 탭 세션의 롤이 그렇다
    // 여기서부터는 재키잉이 확정이다 — 미뤄 둔 exit 를 지금 취소한다. setState 가 실패해도(아래
    // catch) 되돌리지 않는다: 커밋이 안 됐다고 다시 무장하면, 그 사이에 도착한 exit 가 옛 id 로
    // Dispatch 를 찾아 닫아 버려 재키잉 재시도와 경합한다.
    const timer = this.timers.get(oldSessionId)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(oldSessionId)
    }
    try {
      await this.deps.setState(r.state)
    } catch (err) {
      this.deps.log?.(`dispatch rekey commit failed dispatch=${r.value.id}: ${String(err)}`)
      return null
    }
    this.deps.log?.(
      `dispatch ${r.value.id} rekeyed ${oldSessionId} -> ${newInfo.id} account=${newInfo.accountId}`
    )
    // 위에서 옮겨 온 정지 표시를 **여기서 지운다.** `session:rolled` 는 워커가 새 id 로 다시 돌기
    // 시작했다는 뜻이고, 그 표시가 말하던 정지 에피소드는 그것으로 끝난다. 표시를 지우는 다른 유일한
    // 사건인 'none' 에만 맡길 수 없다: 롤 뒤 auto-prompt 의 150ms Enter 창 안에 다른 게시가 끼면 그
    // 'none' 은 건너뛰어지고(claudeCoordinator.ts 의 scheduleAutoPrompt), 그러면 표시가 새 세션에 영구히 남아
    // **그 뒤의 모든 정지가 기록되지 않는다** — 몇 시간짜리 한도조차.
    //
    // **다시 걸려 붙을 수 없다.** 표시를 만드는 것은 'waiting'/'switching' 게시뿐이고, 그 게시는
    // 새 정지를 뜻한다. 롤 직후에 정말로 'waiting' 이 게시되면 그 체인은 실제로 기다리는 중이다
    // (claudeCoordinator.ts 가 그 자리에 적어 둔 판단이다) — 새 항목으로 기록하는 것이 옳다.
    this.stopped.delete(newInfo.id)
    // 계정이 바뀌는 재개다 — 세션 id 도 새것으로 옮겨졌으므로 이력은 새 세션 id·새 계정으로 닫는다.
    // recordResume 안에 넣지 않은 이유는 이 함수의 머리말과 같다: 그 함수는 순수 core 이고 시각을
    // 모른다. 정지가 기록돼 있지 않으면(사용자 탭 세션이거나, 정지 없이 롤된 경우) recordResume 이
    // 조용히 no-op 한다 — rekeyDispatch 자신과 같은 관례라 여기서 따로 가를 필요가 없다.
    const resumed = recordResume(
      this.deps.getState(),
      { sessionId: newInfo.id, accountId: newInfo.accountId },
      now
    )
    if (resumed.ok && resumed.value !== null) {
      try {
        await this.deps.setState(resumed.state)
      } catch (err) {
        this.deps.log?.(`resume record commit failed dispatch=${r.value.id}: ${String(err)}`)
      }
    }
    return r.value
  }

  /** 롤 상태 게시. **정지 에피소드에 들어갈 때 한 번만** 정지 스냅샷을 남긴다.
   *
   *  **왜 필터가 이렇게 촘촘한가.** 한 번의 정지는 롤 상태를 여러 번 게시한다. 계정을 바꾸는 롤은
   *  'switching' 을 **두 번** 낸다 — kill 앞에서 한 번(옛 세션 id), respawn 뒤에 배너를 새 세션에
   *  다시 붙이며 한 번(`reattach: true`). 리셋을 기다리는 정지는 'waiting' 을 먼저 내고, 그
   *  대기가 끝나 계정을 바꾸게 되면 그 뒤에 'switching' 을 또 낸다. 이 게시마다 스냅샷을 남기면
   *  기준점이 **정지 시점에서 재개 직전으로 밀린다** — 그러면 `worktreeMoved` 는 "respawn 몇 초
   *  전의 HEAD" 를 "지금의 HEAD" 와 비교하고, 그 둘은 당연히 같아서 브리핑이 "네가 멈춘 뒤로
   *  워크트리는 바뀌지 않았다" 를 **확인하지 않은 채 사실로 단정한다**. 몇 시간을 기다리는 동안
   *  사람이 같은 디렉터리에서 편집하는 것이 흔한, 바로 그 경우에.
   *
   *  `reattach` 만 걸러서는 부족하다 — kill 앞의 'switching' 은 reattach 가 아니면서 앞선
   *  'waiting' 을 덮어쓴다. 그래서 세션별 기억(`stopped`)이 필요하다.
   *
   *  **에피소드는 'none' 또는 'stalled' 로 끝난다.**
   *   - 'none' — 두 코디네이터 모두 재개가 실제로 이뤄진 뒤에 게시한다(in-place 재개는 Enter 뒤,
   *     claude 롤은 auto-prompt 뒤, codex 롤은 롤 끝에서). 포기하는 갈래에서도
   *     게시한다(롤 중단·롤 실패·체인 dispose).
   *   - 'stalled' — 재개가 듣지 않았다는 **판정**이다. 그 회복 시도는 그것으로 끝나고 **뒤에 'none'
   *     이 오지 않는다** — claudeCoordinator.ts 의 게시 자리(scheduleAutoPrompt 의 auto-prompt 타임아웃)가
   *     'stalled' 를 게시하고 곧바로 return 한다. (codexCoordinator.ts 의 judgedByPriorBlock 도 파일이
   *     뒷받침하지 않는 문구 한 줄에 'stalled' 로 사람을 부르는데, 그것은 정지를 연 적이 없다.) 앞의 것은
   *     **롤 경로**다: kill·respawn 까지 갔는데 ready 신호가 끝내 오지 않은 경우다. 이것을 끝으로
   *     세지 않으면 그 세션의 표시가 영구히 남아, **다음 정지가
   *     전부 건너뛰어진다** — 그러면 Checkpoint 는 몇 시간 전 에피소드의 기준점과 리셋 시각을 계속
   *     재사용한다.
   *
   *  나머지는 전부 에피소드 *안*에서 일어난다: 'trust' 는 respawn 뒤 신뢰 프롬프트를 받는 중이고,
   *  'nudged' 는 재개 프롬프트를 보내기 직전이다.
   *
   *  **표시를 지우는 것은 'none'/'stalled' 만이 아니다.** 재개 경로의 'none' 은 조건부이고
   *  (`chain.stateSeq === stateSeq`) Enter 를 기다리는 사이에 다른 상태가 게시되면 건너뛰어진다
   *  — 롤 뒤 전사 재생이 옛 한도 문구를 되울려 'waiting' 이 게시되는 것이 그 갈래다. 그것만 믿었을
   *  때는 표시가 새 세션에 **영구히 남아 그 뒤의 모든 정지가 건너뛰어졌고**, 화면은 몇 시간을
   *  한도에 걸려 있는 워커에 경과 시간만 계속 세어 주었다. 그래서 **재개가 실제로 기록되는 자리에서도
   *  지운다** — 'nudged' 는 아래에서, 계정이 바뀌는 재개는 onRolled 에서(재키잉까지 확정지었을
   *  때만 — 이른 return 으로 빠지는 예외와 그것이 무해한 이유는 `stopped` 필드 주석에 적었다).
   *  그 둘이 "이 정지는 이미 기록했다" 라는 조건을 끝내는 사건이고, 건너뛰어질 수 있는 'none' 은
   *  모두 그 뒤에 온다.
   *
   *  **던지지 않는다** — 부르는 쪽은 롤링의 send 탭이고, 거기서 예외가 새면 롤 자체가 막힌다.
   *  스냅샷 기록은 비동기라 던져 놓고 간다(그 자리에서 기다릴 수 없다). 실패해도 로그만 남긴다:
   *  스냅샷이 없으면 `worktreeMoved` 가 null(모른다)이 되고, 그것이 정확히 옳은 결과다. */
  onRollState(e: RollStateEvent): void {
    if (e.state === 'none' || e.state === 'stalled') {
      this.stopped.delete(e.sessionId)
      // A coordinator's stop ends with the episode (S6 limits D1). A worker's `resumes` entry is left
      // for its resume to close, since it is history; the coordinator's is only "stopped now", and
      // after 'none' or 'stalled' that is no longer known to be true.
      void this.clearCoordinator(e.sessionId).catch((err) =>
        this.deps.log?.(`coordinator stop clear failed session=${e.sessionId}: ${String(err)}`)
      )
      return
    }
    // 'nudged' = 같은 계정에서 제자리 재개했다(claude 의 resumeInPlace, codex 의 resumeInPlace).
    // 세션 id 가 바뀌지 않아 `session:rolled` 가 오지 않으므로, 계정을 유지하는 재개에서는 **이
    // 이벤트가 유일한 신호다.** 여기서 버리면 계정 하나짜리 워커는 몇 번 이어졌는지가 영원히
    // 기록되지 않는다.
    //
    // **`stopped` 로 가른다.** 정지를 남기지 않은 'nudged' 가 있다 — 이미 닫힌 정지의 복원된 대기
    // (아래 reattach 갈래가 표식을 넣지 않는다). (2026-10-19 까지는 idle stall nudge 와 reset anchor 도
    // 정지 없이 'nudged' 를 게시했다.) 표식이 없으면 이력을 지어내지 않고 조용히 넘긴다.
    // `Set.delete` 는 지우면서 있었는지도 함께 알려 주므로 그 반환값을 판별자로 쓴다.
    if (e.state === 'nudged') {
      if (!this.stopped.delete(e.sessionId)) return
      void this.recordResumed(e.sessionId).catch((err) =>
        this.deps.log?.(`resume record failed session=${e.sessionId}: ${String(err)}`)
      )
      return
    }
    if (e.state !== 'waiting' && e.state !== 'switching') return
    // A limit judged from usage alone (manual, claudeCoordinator.ts's showLimit) resumes nothing, so it is
    // no stop: nothing would ever close the entry, and `runs wait` (limitedUntil) would end `limited`
    // after the worker carried on.
    if (e.manual) return
    if (e.reattach) {
      // A restored wait (S6 final review I1). `restore` on the Host's takeover, or in a new app
      // instance, republishes 'waiting' with reattach to a tap whose `stopped` is empty: the stop
      // was recorded by the previous owner. Record nothing new, but enter the episode when that stop
      // is still open, so the in-place resume's 'nudged' closes it. Without the mark the resume is
      // dropped, the entry keeps its resetsAt with no resumedAt, and `runs wait` (limitedUntil)
      // ends `limited` again and again while the worker works. A reattach 'switching' comes after a
      // roll, whose onRolled already moved or closed the episode, so it stays dropped.
      if (e.state !== 'waiting') return
      if (this.lastStopOpen(e.sessionId)) {
        this.stopped.add(e.sessionId)
        return
      }
      // **One exception, for a coordinator only** (Task 1 fix round 1). An app from before coordinator
      // stops were recorded owned this waiting coordinator, and the Host took it over: nobody recorded
      // the stop, and every post from here on is a reattach, so the rule above would leave `runs wait`
      // blind to it for the whole wait. A restored wait with a reset is a stop, so record it and enter
      // the episode. A worker keeps the rule above exactly: its stop is history (`resumes`), and an
      // entry made here would count a stop its first owner may already have closed.
      if (e.nextRetryAt !== undefined && this.coordinatorWithoutStop(e.sessionId)) {
        this.stopped.add(e.sessionId)
        void this.recordCoordinator(e.sessionId, e.nextRetryAt).catch((err) =>
          this.deps.log?.(`coordinator stop record failed session=${e.sessionId}: ${String(err)}`)
        )
      }
      return
    }
    if (this.stopped.has(e.sessionId)) {
      // Still the same episode. A repeat 'switching' carries nothing new (no reset time) and stays
      // dropped, same as before. A repeat 'waiting' can carry a fresher nextRetryAt — the aborted-roll
      // retry loop (claudeCoordinator.ts/codexCoordinator.ts) republishes 'waiting' every round — so patch the reset
      // time already on record instead of losing it; the episode is still one stop, not a second one.
      if (e.state === 'waiting' && e.nextRetryAt !== undefined) {
        void this.recordStopReset(e.sessionId, e.nextRetryAt, e.retryOnly).catch((err) =>
          this.deps.log?.(`stop reset update failed session=${e.sessionId}: ${String(err)}`)
        )
      }
      return
    }
    this.stopped.add(e.sessionId)
    void this.recordStop(e.sessionId, e.state, e.nextRetryAt, e.retryOnly).catch((err) =>
      this.deps.log?.(`stop snapshot failed session=${e.sessionId}: ${String(err)}`)
    )
  }

  /** 정지 시점의 HEAD 를 읽어 열린 Dispatch 에 남긴다. HEAD 하나만 읽는 이유는 SPEC §8 에 있다 —
   *  나머지 Checkpoint 재료는 대기가 몇 시간이어도 디스크에 그대로 있고 재개 직전에 읽는 것이 더
   *  정확하다. 정지 사유와 리셋 시각은 읽는 것이 아니라 이 이벤트가 들고 온 것이다.
   *
   *  **두 걸음이다: 항목과 스냅샷을 먼저 커밋하고, git 이 답하면 headCommit 만 메운다.** 한 걸음으로
   *  쓰던 동안 계정 전환에서는 아무것도 기록되지 않았다. 그 경합은 이렇다 — `rev-parse HEAD` 는
   *  프로세스를 띄우는 일이라 Windows 에서 20~60ms 가 걸리는데, 롤이 'switching' 게시와
   *  `session:rolled` 사이에 갖는 유일한 await 는 전사 복사이고 **원본과 목적지가 같은 경로면 그것은
   *  곧바로 no-op 으로 돌아온다**(같은 계정으로 다시 띄우는 respawn 이 그 갈래다: codex 의
   *  settleInPlace, claude 의 선택지 대기 폴백). 그래서 재키잉이 먼저 커밋되고, git 을 기다린 뒤에
   *  옛 세션 id 로 Dispatch 를 찾으면 아무것도 찾지 못한다 — 이력도 스냅샷도 남지 않고, 이미 지나간
   *  `onRolled` 의 recordResume 은 닫을 항목을 못 찾아 함께 no-op 이 된다.
   *
   *  **id 로 다시 찾는 것만으로는 부족하다.** Dispatch id 는 재키잉을 지나도 같아서 스냅샷은 되살릴
   *  수 있지만, 그렇게 늦게 쌓은 항목은 **닫아 줄 재개가 이미 지나가 버렸다** — 그 항목은 영원히 열린
   *  채 남아 화면이 도는 워커를 "기다리는 중" 으로 그린다. 그러니 순서를 바꾼다: 게시가 온 그 자리에서
   *  (아직 await 를 하나도 지나지 않은 채) 항목과 스냅샷을 커밋한다. store.save 는 메모리를 동기로
   *  갱신하므로(main/orchestration/store.ts), 뒤이어 오는 재키잉과 recordResume 은 이 항목을 본다.
   *  게시 시점의 계정이 `fromAccountId` 로 들어가는 것도 이 순서라야 한다.
   *
   *  headCommit 만 뒤로 미루는 이유: 그 값이 없다는 것은 이미 뜻이 정해져 있다(null = 모른다 →
   *  worktreeMoved 가 null). git 이 느리거나 실패해도 나머지 — 정지 사유와 리셋 시각, 그리고 화면이
   *  읽는 이력 항목 — 는 제 시각에 남는다. */
  private async recordStop(
    sessionId: string,
    reason: 'waiting' | 'switching',
    nextRetryAt: string | undefined,
    retryOnly: true | undefined
  ): Promise<void> {
    const state = this.deps.getState()
    const dispatch = state.dispatches.find((d) => d.sessionId === sessionId && !d.endedAt)
    // No Dispatch: a Run's coordinator, or a user tab session. The coordinator's stop goes on its Run
    // slot (S6 limits D1), with no HEAD: nothing briefs a coordinator from a Checkpoint. A user tab
    // session is no Run's coordinator either, so nothing is recorded for it.
    if (!dispatch) return this.recordCoordinator(sessionId, nextRetryAt)
    const r = recordStopSnapshot(
      state,
      {
        sessionId,
        headCommit: null, // 아래 git 이 답하면 메운다
        reason,
        ...(nextRetryAt !== undefined ? { resetsAt: nextRetryAt } : {}),
        ...(retryOnly ? { retryOnly } : {})
      },
      this.deps.now?.() ?? new Date().toISOString()
    )
    if (!r.ok || r.value === null) return
    await this.deps.setState(r.state)
    const head = await this.git(['rev-parse', 'HEAD'], { cwd: dispatch.cwd })
    if (!head.ok || head.stdout === '') return // 모르는 채로 둔다 — headCommit=null 이 그 뜻이다
    // 위 await 사이에 롤이 세션 id 를 바꿨을 수 있다. Dispatch id 는 그대로이므로 그것으로 찾고,
    // 반영할 상태는 다시 읽는다(onRolled 와 같은 관례).
    const patched = recordStopHead(this.deps.getState(), {
      dispatchId: r.value.id,
      headCommit: head.stdout
    })
    if (!patched.ok || patched.value === null) return
    await this.deps.setState(patched.state)
  }

  /** Whether a stop some owner recorded for this session is still open: the open Dispatch's last
   *  `resumes` entry has no resumedAt, or, for a coordinator, its Run slot has a `coordinatorStop`
   *  (S6 limits D1). A restored wait then enters the episode, so the resume that follows closes it. */
  private lastStopOpen(sessionId: string): boolean {
    const state = this.deps.getState()
    const dispatch = state.dispatches.find((d) => d.sessionId === sessionId && !d.endedAt)
    if (!dispatch) return this.lastCoordinatorStop(sessionId)
    const last = dispatch.resumes?.[dispatch.resumes.length - 1]
    return last !== undefined && last.resumedAt === undefined
  }

  /** A coordinator's stop, set on its Run slot, or its reset patched when the slot already has one. */
  private async recordCoordinator(sessionId: string, resetsAt: string | undefined): Promise<void> {
    const r = recordCoordinatorStop(
      this.deps.getState(),
      { sessionId, ...(resetsAt !== undefined ? { resetsAt } : {}) },
      this.deps.now?.() ?? new Date().toISOString()
    )
    if (!r.ok || r.value === null) return
    await this.deps.setState(r.state)
  }

  /** The coordinator on this session is no longer stopped. Commits nothing when it had no stop. */
  private async clearCoordinator(sessionId: string): Promise<void> {
    const r = clearCoordinatorStop(this.deps.getState(), { sessionId })
    if (!r.ok || r.value === null) return
    await this.deps.setState(r.state)
  }

  /** Whether this session is a Run's coordinator (no Dispatch) with no stop on record. */
  private coordinatorWithoutStop(sessionId: string): boolean {
    const state = this.deps.getState()
    if (state.dispatches.some((d) => d.sessionId === sessionId && !d.endedAt)) return false
    return state.runs.some((r) => r.coordinatorSessionId === sessionId && r.coordinatorStop === undefined)
  }

  /** Whether this session is a Run's coordinator (no Dispatch) with a stop on record. */
  private lastCoordinatorStop(sessionId: string): boolean {
    const state = this.deps.getState()
    if (state.dispatches.some((d) => d.sessionId === sessionId && !d.endedAt)) return false
    return state.runs.some((r) => r.coordinatorSessionId === sessionId && r.coordinatorStop !== undefined)
  }

  /** 같은 에피소드 안에서 갱신된 리셋 시각을 이미 있는 항목에 적어 넣는다 — 새 항목을 쌓지 않는다.
   *  updateStopReset(core/orchestration/state.ts) 의 머리말에 이유가 있다. */
  private async recordStopReset(sessionId: string, resetsAt: string, retryOnly: true | undefined): Promise<void> {
    // A coordinator's stop is patched the same way, and only when one is on record: this is a patch
    // of the episode's stop, never a new one (S6 limits D1).
    if (this.lastCoordinatorStop(sessionId)) return this.recordCoordinator(sessionId, resetsAt)
    const r = updateStopReset(this.deps.getState(), { sessionId, resetsAt, ...(retryOnly ? { retryOnly } : {}) })
    if (!r.ok || r.value === null) return
    await this.deps.setState(r.state)
  }

  /** `'nudged'` 재개를 이력의 마지막 항목에 닫는다. 계정은 바뀌지 않았으므로 지금 Dispatch 가
   *  들고 있는 계정을 그대로 쓴다 — recordStop 이 Dispatch 를 찾는 것과 같은 관례다. */
  private async recordResumed(sessionId: string): Promise<void> {
    const state = this.deps.getState()
    const dispatch = state.dispatches.find((d) => d.sessionId === sessionId && !d.endedAt)
    // No Dispatch: a coordinator resumed in place, so its stop ends (S6 limits D1). A user tab session
    // has none, and nothing is committed.
    if (!dispatch) return this.clearCoordinator(sessionId)
    const r = recordResume(
      state,
      { sessionId, accountId: dispatch.accountId },
      this.deps.now?.() ?? new Date().toISOString()
    )
    if (!r.ok || r.value === null) return
    await this.deps.setState(r.state)
  }

  /** 오케스트레이션/앱 종료. 미뤄 둔 exit 는 **버린다** — 열린 채 남은 Dispatch 는 다음 실행에서
   *  store.load 가 outcome_unknown 으로 정리한다. 그것이 이미 정해진 정책이므로 여기서 서둘러
   *  닫으려 하지 않는다(닫으려 해도 setState 가 끝날 보장이 없다 — will-quit 는 동기다). */
  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    this.stopped.clear()
  }
}

/** How many exits wait for the tap. The startup sweep adopts every live session at once, so this is
 *  a few dozen at most in practice; the bound is there for an orchestration boot that never finishes. */
export const EXITS_BEFORE_TAP_MAX = 256

/**
 * The exits of the app's own sessions that arrive before the tap exists, replayed into it once.
 *
 * **Why there is such a gap** (review of Task 12, I2). The startup sweep (`takeSessionsBack('at
 * startup')`) sends `pty-attach` for every session it adopts, and from that message on the Host leaves
 * those exits to this app (host/exits.ts). `bootOrch` then still awaits the sweep, a `state-get` round
 * trip, the spec sweep and `writeShuttle` before it builds the tap. An exit in between reached neither
 * side: the Host skipped it as held, and `onSessionExit` found no tap. A worker the Host spawned while
 * no app was open, adopted at startup and dying in that window, left its Dispatch open with a dead
 * session.
 *
 * **Only before the first tap.** Every exit `onSessionExit` hears is of a session this app holds, so
 * nothing else can arrive here. After the drain the queue is closed: a tap that is null again means
 * `stop()` ran, which is a quit, and those exits are dropped on purpose (`OrchRollTap.dispose`).
 */
export class ExitsBeforeTap {
  private queue: Array<{ sessionId: string; exitCode: number }> | null = []

  /** Queues an exit while no tap has existed yet. `full` past the bound, `closed` after the drain. */
  hold(e: { sessionId: string; exitCode: number }): 'queued' | 'full' | 'closed' {
    if (!this.queue) return 'closed'
    if (this.queue.length >= EXITS_BEFORE_TAP_MAX) return 'full'
    this.queue.push(e)
    return 'queued'
  }

  /** Replays the queue into the tap, in arrival order, and closes it. Returns how many it replayed. */
  drainInto(tap: Pick<OrchRollTap, 'onExit'>): number {
    const queued = this.queue ?? []
    this.queue = null
    for (const e of queued) tap.onExit(e)
    return queued.length
  }
}
