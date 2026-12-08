// The Hello panel's page. It runs in the panel's own sandboxed guest, not in Astera's window: no Node, no network, no
// inline script, and one bridge, window.astera, whose context() says which plugin and panel this page is and, with the
// workspace.read permission, which project the panel was opened in. Text goes in with textContent, never as HTML.
const show = (id, text) => {
  document.getElementById(id).textContent = text
}

let context = null
const read = () =>
  window.astera.context().then(
    (ctx) => {
      context = ctx
      // Copy waits for the context: before it comes there is nothing to copy
      document.getElementById('copy').disabled = false
      show('plugin', ctx.plugin)
      show('panel', ctx.panel)
      show('project', ctx.project ? ctx.project.name : 'No project was open when this panel opened')
    },
    (err) => show('note', `Astera did not answer: ${err.message}`)
  )
read()

// The clipboard takes text right after the person's click, from inside the click handler; nothing reads it back
document.getElementById('copy').addEventListener('click', () => {
  window.astera.clipboard.writeText(JSON.stringify(context, null, 2)).then(
    () => show('note', 'Copied.'),
    (err) => show('note', `Not copied: ${err.message}`)
  )
})
document.getElementById('reload').addEventListener('click', () => void read())
document.getElementById('clear').addEventListener('click', () => show('note', ''))
