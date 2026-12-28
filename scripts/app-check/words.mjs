// The app's words, by the key they have in it: the check finds a button by what the button says, and a sentence that is
// written anew does not break the check, while one that is taken away does.
import { en } from '../../src/core/i18n/messages/en.ts'

export function word(key, params = {}) {
  if (!Object.hasOwn(en, key)) throw new Error(`the app has no text "${key}"`)
  const text = en[key].replace(/\{(\w+)\}/g, (hole, name) => (name in params ? String(params[name]) : hole))
  const left = /\{\w+\}/.exec(text)
  if (left) throw new Error(`the text "${key}" needs ${left[0]}: ${text}`)
  return text
}
