// What a plugin panel asks the person (Plugin Ecosystem PE-B part 1), as the window shows it: a new origin and a secret
// in the app's own confirm modal, and the pickers' lists over the project. Pure, so each rule is tested; the host that
// shows them is components/PanelAsks.tsx.
import type { ConfirmAnswer, ConfirmRequest } from './confirm'
import type { MessageKey } from '../../../core/i18n'
import type { PanelAnswer, PanelAsk } from '../../../core/plugins/broker'

type T = (key: MessageKey, vars?: Record<string, string | number>) => string

/** A plugin panel's first request to an origin: allow (with sending as a choice) or refuse, Cancel holding the focus. */
export function originConfirm(ask: Extract<PanelAsk, { kind: 'origin' }>, t: T): ConfirmRequest {
  const lines = [
    ask.origin,
    ...(ask.place === 'loopback' ? [t('plugins.ask.origin.computer')] : ask.place === 'private' ? [t('plugins.ask.origin.network')] : []),
    t(ask.need === 'send' ? 'plugins.ask.origin.send' : 'plugins.ask.origin.read'),
    t('plugins.ask.origin.remember')
  ]
  return {
    title: t('plugins.ask.origin.title', { plugin: ask.pluginName }),
    body: lines.join('\n\n'),
    choices: [{ id: 'send', label: t('plugins.ask.origin.allowSend'), defaultChecked: ask.need === 'send' }],
    confirmLabel: t('plugins.ask.origin.allow'),
    cancelLabel: t('plugins.ask.origin.refuse'),
    focusNone: true
  }
}

/** Allow (with sending when checked), a click on Refuse, or closed with no answer (Escape, outside it), which is not held. */
export const originAnswer = (a: ConfirmAnswer): PanelAnswer => ({ origin: a.ok ? (a.checked.includes('send') ? 'send' : 'read') : a.dismissed ? 'later' : 'refuse' })

/** A secret the panel asks for: a password field, and the origins it may go to, each checked. */
export function secretConfirm(ask: Extract<PanelAsk, { kind: 'secret' }>, t: T): ConfirmRequest {
  return {
    title: t('plugins.ask.secret.title', { plugin: ask.pluginName }),
    body: [t('plugins.ask.secret.label', { label: ask.label }), t('plugins.ask.secret.body')].join('\n\n'),
    input: { label: t('plugins.ask.secret.input', { name: ask.name }), maxLength: 64 * 1024, secret: true },
    choices: ask.origins.map((o) => ({ id: o, label: o, defaultChecked: true, group: t('plugins.ask.secret.origins') })),
    confirmLabel: t('plugins.ask.secret.save'),
    focusNone: true
  }
}

export const secretAnswer = (a: ConfirmAnswer): PanelAnswer =>
  a.ok && typeof a.text === 'string' && a.text !== '' ? { secret: { value: a.text, origins: a.checked } } : { secret: null }

const extOf = (file: string): string => {
  const name = file.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** The files a pick offers: those of the panel's types, any when it names none. */
export const pickable = (files: readonly string[], extensions: readonly string[]): string[] =>
  extensions.length === 0 ? [...files] : files.filter((f) => extensions.includes(extOf(f)))

const sepOf = (root: string): string => (root.includes('\\') && !root.includes('/') ? '\\' : '/')

/** A file's path below the project, with `/` between its parts. */
export function relativeOf(root: string, file: string): string {
  const r = root.replace(/[\\/]+$/, '')
  return file.startsWith(r) ? file.slice(r.length).replace(/^[\\/]+/, '').split(/[\\/]/).join('/') : file
}

/** The folders a new file may go in: the project itself (''), and every folder that holds a listed file. */
export function foldersOf(files: readonly string[], root: string): string[] {
  const out = new Set<string>([''])
  for (const f of files) {
    const parts = relativeOf(root, f).split('/')
    for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join('/'))
  }
  return [...out].sort()
}

/** The new file's absolute path, or null when the name is not one plain file name of an allowed type. */
export function createdPath(root: string, folder: string, name: string, extensions: readonly string[]): string | null {
  const n = name.trim()
  if (n === '' || n === '.' || n === '..' || /[\\/]/.test(n) || /[\x00-\x1f\x7f]/.test(n)) return null
  if (extensions.length > 0 && !extensions.includes(extOf(n))) return null
  const sep = sepOf(root)
  const parts = [root.replace(/[\\/]+$/, ''), ...folder.split('/').filter((p) => p !== ''), n]
  return parts.join(sep)
}
