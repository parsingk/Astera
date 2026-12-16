import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'
import { ko } from './messages/ko'

const placeholders = (s: string): string[] =>
  [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

/** Product and command names a translation must not localise: they name things the user sees
 *  elsewhere in the app, in the CLIs, or on disk. */
const LITERALS = [
  'Claude', 'Codex', 'Astera', 'Slack', 'GitHub', 'git', 'npm', 'PATH', 'Gradle', 'Maven', 'cargo', 'go',
  'Python', 'pytest', 'Docker', 'Compose', '.NET', 'Jobs', 'DevTools', 'Design Mode',
  'Kubernetes', 'Kustomize', 'kubectl', 'kubeconfig', 'Helm'
]

describe('카탈로그 불변식', () => {
  it('자리표시자가 한국어 원문과 정확히 일치한다', () => {
    for (const lang of LANGS) {
      for (const [key, value] of Object.entries(CATALOGS[lang].messages)) {
        const source = ko[key as keyof typeof ko]
        if (source === undefined) continue
        expect(placeholders(value as string), `${lang}:${key}`).toEqual(placeholders(source))
      }
    }
  })

  it('제품명과 명령어는 번역되지 않고 그대로 남는다', () => {
    for (const lang of LANGS) {
      for (const [key, value] of Object.entries(CATALOGS[lang].messages)) {
        const source = ko[key as keyof typeof ko]
        if (source === undefined) continue
        for (const literal of LITERALS) {
          if (!source.toLowerCase().includes(literal.toLowerCase())) continue
          expect((value as string).toLowerCase(), `${lang}:${key} 에 ${literal} 가 없다`).toContain(literal.toLowerCase())
        }
      }
    }
  })

  it('빈 문구가 없다', () => {
    for (const lang of LANGS) {
      for (const [key, value] of Object.entries(CATALOGS[lang].messages)) {
        expect((value as string).trim(), `${lang}:${key}`).not.toBe('')
      }
    }
  })

  // A person reads every one of these: a dash holding a clause open is written as two sentences, a colon, a comma or a
  // parenthesis instead (the person's rule for the text they read)
  it('문구에 문장 부호로 쓴 대시가 없다', () => {
    for (const lang of LANGS) {
      for (const [key, value] of Object.entries(CATALOGS[lang].messages)) {
        expect(value as string, `${lang}:${key}`).not.toMatch(/[—–]/)
      }
    }
  })

  it('부분 카탈로그가 존재하지 않는 키를 들고 있지 않다', () => {
    for (const lang of LANGS) {
      for (const key of Object.keys(CATALOGS[lang].messages)) {
        expect(Object.prototype.hasOwnProperty.call(ko, key), `${lang}:${key}`).toBe(true)
      }
    }
  })

  // 실행 구성의 **종류 이름은 번역하지 않는다** — Shell·npm·Gradle·Docker Compose·.NET 처럼 도구가
  // 부르는 이름 그대로 쓴다. LITERALS 검사로는 못 잡는다: 그쪽은 ko 원문에 그 낱말이 있을 때만 다른
  // 언어에도 있는지 보는데, ko 자체를 번역해 버리면 검사할 낱말이 사라진다. 실제로 compound 가
  // ko '묶음' / ja '複合' / es 'Compuesta' 로 셋 다 다르게 번역돼 있었고, 사용자가 목록에서 보고
  // "이게 뭐지" 라고 물어서야 발견됐다.
  it('실행 구성 종류 이름은 모든 카탈로그에서 같다', () => {
    const typeKeys = Object.keys(ko).filter((k) => k.startsWith('run.type.'))
    expect(typeKeys.length).toBeGreaterThan(0)
    for (const key of typeKeys) {
      for (const lang of LANGS) {
        const value = CATALOGS[lang].messages[key as keyof typeof ko]
        if (value === undefined) continue // 부분 카탈로그는 빠진 키를 ko 로 대체한다
        expect(value, `${lang}:${key}`).toBe(ko[key as keyof typeof ko])
      }
    }
  })
})

describe('the Kubernetes words', () => {
  it('are in the same order in ko and en', () => {
    const kube = (lang: 'ko' | 'en'): string[] => Object.keys(CATALOGS[lang].messages).filter((k) => k.startsWith('kube.'))
    expect(kube('en')).toEqual(kube('ko'))
  })
})

// Plugin Phase 5c (final review M8, M9): the new-Task window's words for completion check plugins
describe('the completion check plugin words', () => {
  it('sit beside the words they belong with, in every catalog', () => {
    for (const lang of LANGS) {
      const keys = Object.keys(CATALOGS[lang].messages)
      expect(keys.indexOf('jobs.convergence.node.unavailable'), lang).toBe(keys.indexOf('jobs.convergence.node.failed') + 1)
    }
  })

  it('a Runtime’s hint gives a tasks add that runs as written: this Runtime, this run and the work', () => {
    for (const lang of LANGS) {
      const hint = CATALOGS[lang].messages['jobs.task.checksRuntimePlugins'] as string
      for (const part of ['astera --runtime {runtime} tasks add', '--run {run}', '--spec', '--validate plugin:']) expect(hint, lang).toContain(part)
    }
  })
})

describe('the first-turn warning', () => {
  it('says it in the existing screen word 코디네이터', () => {
    expect(CATALOGS.ko.messages['jobs.run.coordinatorNoTools']).toBe('코디네이터가 Astera 도구를 쓰지 않았습니다')
  })
})
