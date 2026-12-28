import { describe, it, expect } from 'vitest'
import { applyRegistrationEnv, cleanEnv, envListProblem, envNameProblem, plainEnvOf, secretNamesOf, secretValueProblem } from './registrationEnv'

describe('registration env rules', () => {
  it('accepts a plain name and refuses bad and reserved ones, ignoring case', () => {
    expect(envNameProblem('MY_API_KEY')).toBeNull()
    expect(envNameProblem('1KEY')).toBe('name')
    expect(envNameProblem('A'.repeat(65))).toBe('name')
    for (const n of ['ASTERA_X', 'astera_x', 'NO_BROWSER', 'nodefaultcurrentdirectoryinexepath', 'OPENCODE_CONFIG_CONTENT', 'ELECTRON_RUN_AS_NODE', 'ASTERA_HOST_PIPE', 'CLAUDECODE', 'ASTERA_HOOK_OUT', 'COPILOT_ALLOW_ALL', 'copilot_assisted_approval'])
      expect(envNameProblem(n)).toBe('reserved')
  })
  it('finds the first problem in a list', () => {
    expect(envListProblem([{ name: 'A', secret: false, value: 'x' }, { name: 'a', secret: true }])).toEqual({ index: 1, problem: 'duplicate' })
    expect(envListProblem(Array.from({ length: 21 }, (_, i) => ({ name: `V${i}`, secret: true as const })))).toEqual({ index: 20, problem: 'too-many' })
    expect(envListProblem([{ name: 'A', secret: false, value: 'a\nb' }])).toEqual({ index: 0, problem: 'value' })
    expect(envListProblem([{ name: 'A', secret: false, value: 'a\u0000b' }])).toEqual({ index: 0, problem: 'value' })
    expect(envListProblem([{ name: 'A', secret: false, value: 'x'.repeat(4097) }])).toEqual({ index: 0, problem: 'value' })
    expect(envListProblem([{ name: 'A', secret: false, value: 'x'.repeat(4096) }, { name: 'B', secret: true }])).toBeNull()
  })
  it('measures a secret in UTF-8 bytes', () => {
    expect(secretValueProblem('가'.repeat(2730))).toBeNull()
    expect(secretValueProblem('가'.repeat(2731))).toBe('too-long')
    expect(secretValueProblem('')).toBe('empty')
    expect(secretValueProblem('a\u0000b')).toBe('invalid')
  })
  it('drops each bad item of a hand-edited list and keeps the rest', () => {
    expect(cleanEnv([{ name: 'OK', secret: false, value: 'v' }, { name: 'ASTERA_HOST_X', secret: false, value: 'v' }, { name: 'ok', secret: true }, { name: 'S', secret: true, value: 'leaked' }, 'junk']))
      .toEqual([{ name: 'OK', secret: false, value: 'v' }, { name: 'S', secret: true }])
    expect(cleanEnv(Array.from({ length: 25 }, (_, i) => ({ name: `V${i}`, secret: true })))).toHaveLength(20)
    expect(cleanEnv([{ name: 'N', secret: false, value: 'a\u0000b' }])).toEqual([])
    expect(cleanEnv('x')).toEqual([])
  })
  it('splits plain values and secret names', () => {
    const r = { env: [{ name: 'A', secret: false as const, value: '1' }, { name: 'B', secret: true as const }] }
    expect(plainEnvOf(r)).toEqual({ A: '1' })
    expect(secretNamesOf(r)).toEqual(['B'])
    expect(plainEnvOf({})).toEqual({})
    expect(secretNamesOf({})).toEqual([])
  })
  it('sets a registration value over a same name of any case on Windows', () => {
    const env = applyRegistrationEnv({ Path: 'C:\\base', OTHER: '1' }, { PATH: 'D:\\mine' }, 'win32')
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'path')).toEqual(['PATH'])
    expect(env.PATH).toBe('D:\\mine')
    expect(applyRegistrationEnv({ Path: 'a' }, { PATH: 'b' }, 'linux')).toEqual({ Path: 'a', PATH: 'b' })
  })
  // Kimi reads a model named by these before its folder's settings, sign-in included (measured, 2.10.1)
  it('a Kimi account of its own starts without the PC\'s model variables, its own aside', () => {
    const pc = { KIMI_MODEL_NAME: 'a', Kimi_Model_Api_Key: 'b', KIMI_SHELL_PATH: 'c' }
    expect(applyRegistrationEnv({ ...pc }, { KIMI_CODE_HOME: 'C:\\x' }, 'win32')).toEqual({ KIMI_SHELL_PATH: 'c', KIMI_CODE_HOME: 'C:\\x' })
    expect(applyRegistrationEnv({ KIMI_MODEL_NAME: 'a' }, { KIMI_CODE_HOME: '/x', KIMI_MODEL_NAME: 'mine' }, 'linux')).toEqual({ KIMI_CODE_HOME: '/x', KIMI_MODEL_NAME: 'mine' })
    expect(applyRegistrationEnv({ ...pc }, { OTHER: '1' }, 'win32')).toEqual({ ...pc, OTHER: '1' })
  })

  // The PC's place for conversations, which these take before the account's folder: its history would not be found
  it.each([['QWEN_RUNTIME_DIR', 'QWEN_HOME'], ['PI_CODING_AGENT_SESSION_DIR', 'PI_CODING_AGENT_DIR']])('an account of its own starts without the PC\'s %s', (pc, own) => {
    expect(applyRegistrationEnv({ [pc]: 'D:\\runs' }, { [own]: 'C:\\x' }, 'win32')).toEqual({ [own]: 'C:\\x' })
    expect(applyRegistrationEnv({ [pc]: 'D:\\runs' }, { OTHER: '1' }, 'win32')).toEqual({ [pc]: 'D:\\runs', OTHER: '1' })
  })

  // A stored key outranks the environment, and without one dsh runs on DEEPSEEK_API_KEY (dsh-credentials README); dsh-tui
  // takes its backend, conversation and folder for conversations from these before anything of the account's
  it('a DeepSeek account of its own starts without the PC\'s API key and dsh-tui variables, its own aside', () => {
    const pc = { DEEPSEEK_API_KEY: 'k', Dsh_Permission_Mode: 'danger-full-access', DSH_TUI_BACKEND: 'claude', DSH_TUI_RESUME_SESSION: 's', DSH_TUI_SESSION_ROOT: 'r', OTHER: '1' }
    expect(applyRegistrationEnv({ ...pc }, { DSH_HOME: 'C:\\x' }, 'win32')).toEqual({ OTHER: '1', DSH_HOME: 'C:\\x' })
    expect(applyRegistrationEnv({ DEEPSEEK_API_KEY: 'k' }, { DSH_HOME: '/x', DEEPSEEK_API_KEY: 'mine' }, 'linux')).toEqual({ DSH_HOME: '/x', DEEPSEEK_API_KEY: 'mine' })
    expect(applyRegistrationEnv({ ...pc }, { X: '1' }, 'win32')).toEqual({ ...pc, X: '1' })
  })

  // Copilot reads these before the sign-in a folder keeps (measured, 1.0.128), so the account would run as their user
  it('a Copilot account of its own starts without the PC\'s GitHub tokens, its own aside', () => {
    const pc = { COPILOT_GITHUB_TOKEN: 'a', Gh_Token: 'b', GITHUB_TOKEN: 'c', OTHER: '1' }
    expect(applyRegistrationEnv({ ...pc }, { COPILOT_HOME: 'C:\\x' }, 'win32')).toEqual({ OTHER: '1', COPILOT_HOME: 'C:\\x' })
    expect(applyRegistrationEnv({ GH_TOKEN: 'b' }, { COPILOT_HOME: '/x', GH_TOKEN: 'mine' }, 'linux')).toEqual({ COPILOT_HOME: '/x', GH_TOKEN: 'mine' })
    expect(applyRegistrationEnv({ ...pc }, { X: '1' }, 'win32')).toEqual({ ...pc, X: '1' })
  })
})
