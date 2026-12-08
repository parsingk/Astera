import { describe, it, expect } from 'vitest'
import { splitPath } from './fileRow'

describe('splitPath', () => {
  it('splits a file into its name and folder', () => {
    expect(splitPath('a.ts')).toEqual({ name: 'a.ts', dir: '' })
    expect(splitPath('src/x/a.ts')).toEqual({ name: 'a.ts', dir: 'src/x/' })
  })
  it('names a folder git lists with a trailing slash (a repository inside the work tree) by its own name', () => {
    expect(splitPath('nested/')).toEqual({ name: 'nested/', dir: '' })
    expect(splitPath('libs/nested/')).toEqual({ name: 'nested/', dir: 'libs/' })
  })
})
