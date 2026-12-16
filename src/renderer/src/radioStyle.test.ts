// Radio buttons are drawn from the theme, as check boxes are (the person, 2026-12-16: "라디오 버튼이 좀 구리다. 테마에 맞게
// 이쁘게"): the native one is the browser's own blue and white in every theme.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')
const rule = (selector: string): string => {
  const at = css.indexOf(`${selector} {`)
  expect(at, selector).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('a radio button', () => {
  it('is the app’s own, round, in the check box’s colours', () => {
    const rest = rule('input[type="radio"]')
    expect(rest).toContain('appearance: none')
    expect(rest).toContain('border-radius: 50%')
    expect(rest).toContain('border: 1px solid var(--text-faint)')
    expect(rest).toContain('background: var(--bg)')
    expect(rule('input[type="radio"]:checked')).toContain('var(--accent)')
    expect(rule('input[type="radio"]:focus-visible')).toContain('var(--ring)')
    expect(rule('input[type="radio"]:disabled')).toContain('not-allowed')
    expect(css).toContain("[data-theme='sirius'] input[type='radio']:not(:checked)")
  })
  it('of a kind card is the card: marked by its border, and by a ring when the keyboard is on it', () => {
    expect(rule('label.account-kind:has(input:checked)')).toContain('border-color: var(--accent)')
    expect(rule('label.account-kind:has(input:focus-visible)')).toContain('var(--ring)')
  })

  it('a dialog’s text field is ringed in the theme’s accent while typed in, not in the browser’s orange', () => {
    const focus = rule('.field input[type="text"]:focus, .field textarea:focus, .confirm-input:focus')
    expect(focus).toContain('outline: none')
    expect(focus).toContain('border-color: var(--accent)')
    expect(focus).toContain('var(--ring)')
  })
})
