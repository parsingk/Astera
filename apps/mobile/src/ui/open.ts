// A file of a computer that is open while a screen shows it, and the first picture of one that is not.
import { useCallback, useEffect, useState } from 'react'
import { outputPiece, type ComputerView } from '../../../../packages/mobile-client/src'
import Link from '../../modules/astera-link'
import { after, client } from '../client'
import { openFilm, type OpenFilm } from '../film'
import type { FilmState } from '../lib/film'
import { whatFailed } from '../lib/outputs'

/** A file of a computer, and the command that reads a piece of it. */
export interface Source {
  name: string
  size: number
  cmd: string
  args: Record<string, unknown>
}

type Wants = Parameters<typeof openFilm>[0]
export const readerOf = (runtimeId: string, { cmd, args }: Source): Wants['read'] => (a) =>
  client.computers().find((c) => c.runtimeId === runtimeId)?.read(cmd, { ...args, ...a }, outputPiece) ?? Promise.resolve({ problem: { say: 'not-reached' } })

const open = (runtimeId: string, of: Source, more: Pick<Wants, 'ahead' | 'onState'>): Promise<OpenFilm> =>
  openFilm({ name: of.name, size: of.size, after, ...more, read: readerOf(runtimeId, of) })

export interface Opened {
  film: OpenFilm | null
  /** Null until something of it came, or did not. */
  state: FilmState | null
  /** From its beginning again. */
  again(): void
}
/** A file that is open while a screen shows it. `whole`: all of it is read, not what a player stands before. */
export function useFilm(c: ComputerView, of: Source | null, whole = false): Opened {
  const [turn, setTurn] = useState(0)
  const [now, setNow] = useState<{ film: OpenFilm | null; state: FilmState | null }>({ film: null, state: null })
  const { runtimeId } = c
  const what = of && JSON.stringify([runtimeId, of])
  useEffect(() => {
    if (!of) return
    let gone = false
    let mine: OpenFilm | null = null
    open(runtimeId, of, { onState: (state) => gone || setNow((n) => ({ ...n, state })) }).then(
      (film) => {
        if (gone) return void film.close()
        mine = film
        setNow((n) => ({ ...n, film }))
        if (whole) film.need(0, of.size)
      },
      (e) => gone || setNow({ film: null, state: { at: 'ended', why: whatFailed(e) } })
    )
    return () => {
      gone = true
      void mine?.close()
      setNow({ film: null, state: null })
    }
  }, [what, whole, turn])
  // Once nothing plays it any more: a phone that is out of room gets back what it holds
  const over = now.state?.at === 'ended'
  useEffect(() => {
    if (over) void now.film?.close()
  }, [over, now.film])
  const live = c.state.at === 'live'
  useEffect(() => {
    if (live) now.film?.retry()
  }, [live, now.film])
  return { ...now, again: useCallback(() => setTurn((n) => n + 1), []) }
}

/** A picture of a film's beginning. It is made while the computer is there, of the little that takes. */
export function useFirst(c: ComputerView, of: Source): string | null {
  const [picture, setPicture] = useState<string | null>(null)
  const { runtimeId } = c
  const what = JSON.stringify([runtimeId, of])
  const wanted = c.state.at === 'live' && picture === null
  useEffect(() => {
    if (!wanted) return
    let mine: OpenFilm | null = null
    let gone = false
    const close = (): void => {
      gone = true
      void mine?.close()
    }
    // Without one the film is shown with none
    open(runtimeId, of, { ahead: 0, onState: (s) => void (s.at === 'ended' && close()) }).then(async (film) => {
      mine = film
      if (gone) return close()
      const made = await Link.filmFirst(film.id)
      if (!gone) setPicture(made)
      close()
    }, () => {})
    return close
  }, [what, wanted])
  return picture
}
