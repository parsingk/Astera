// 앱을 끌 때 저장하지 않은 파일을 묻는다(main/quitGuard.ts). 묻는 것은 main 이고, 몇 개인지는 화면만 안다: 이 컴퓨터의 파일 탭과
// 서버 파일 탭의 저장하지 않은 개수를 더해 바뀔 때마다 보낸다. App 은 DOM 없이 돌 수 없어서 그 연결은 글로 지킨다.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const app = readFileSync(join(__dirname, 'App.tsx'), 'utf8')
const preload = readFileSync(join(__dirname, '..', '..', 'preload', 'index.ts'), 'utf8')

describe('the unsaved count the quit guard asks about', () => {
  it('counts this computer’s files and the server’s, and sends the sum whenever it changes', () => {
    expect(app).toMatch(
      /const unsavedCount =\s*dirtyIds\.size \+ serverFileTabs\.filter\(\(f\) => serverBuffers\[f\.id\] !== undefined && isServerDirty\(serverBuffers\[f\.id\]\)\)\.length/
    )
    expect(app).toMatch(/useEffect\(\(\) => \{\s*window\.api\.app\.setUnsaved\(unsavedCount\)\s*\}, \[unsavedCount\]\)/)
  })
  it('the preload sends it to main on its own channel', () => {
    expect(preload).toContain("setUnsaved: (n: number) => ipcRenderer.send('app.unsaved', n)")
  })
})
