// The page of the app check: its heading is changed in place when text.js is saved, and only a new load would lose what
// the check has left in the window.
import { text } from './text.js'

const say = (t) => (document.querySelector('h1').textContent = t)
say(text)
if (import.meta.hot) import.meta.hot.accept('./text.js', (m) => say(m.text))
