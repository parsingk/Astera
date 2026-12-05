'use strict'
// A stub (PE-G Task 2): proves a panel reaches its plugin's Host code and back before anything is built on it. Task 7
// replaces this file with the panel.
;(() => {
  const out = document.getElementById('out')
  const say = (label, value) => {
    out.textContent += `${label} ${JSON.stringify(value)}\n`
  }
  window.astera.host.onMessage((message) => say('posted', message))
  document.getElementById('hello').addEventListener('click', () => {
    window.astera.host.send({ v: 1, type: 'hello' }).then(
      (answer) => say('answer', answer),
      (err) => say('refused', String(err && err.message))
    )
  })
})()
