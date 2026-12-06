// The Hello tools panel. An agent's set_greeting waits here until the person approves or declines it; the plugin's Host
// code posts each change of the waiting list, and the panel asks for it once when it opens. Agent activity is the list
// Astera keeps of what agents asked of this plugin in this project. Text goes in with textContent, never as HTML.
const $ = (id) => document.getElementById(id)
const note = (text) => {
  $('note').textContent = text
}

const showGreeting = () =>
  window.astera.host.send({ type: 'greeting' }).then(
    (r) => ($('greeting').textContent = r.greeting),
    (err) => note(`The plugin did not answer: ${err.message}`)
  )

const showRequests = (requests) => {
  const list = $('asks')
  list.replaceChildren()
  for (const r of requests) {
    const item = document.createElement('li')
    const text = document.createElement('span')
    text.textContent = `${r.by} asks to set the greeting to “${r.greeting}”`
    const decline = document.createElement('button')
    decline.type = 'button'
    decline.textContent = 'Decline'
    const approve = document.createElement('button')
    approve.type = 'button'
    approve.className = 'primary'
    approve.textContent = 'Approve'
    const decide = (yes) =>
      window.astera.host.send({ type: 'decide', id: r.id, approve: yes }).then(
        () => {
          void showGreeting()
          void showCalls()
        },
        (err) => note(`Not sent: ${err.message}`)
      )
    decline.addEventListener('click', () => void decide(false))
    approve.addEventListener('click', () => void decide(true))
    item.append(text, decline, approve)
    list.append(item)
  }
  $('none').hidden = requests.length > 0
  // The focus starts on Decline: a stray Enter does not approve
  list.querySelector('button')?.focus()
}

const showCalls = () =>
  window.astera.agentCalls().then(
    ({ calls }) => {
      const list = $('calls')
      list.replaceChildren()
      for (const c of calls.slice(0, 20)) {
        const item = document.createElement('li')
        const when = new Date(c.at).toLocaleTimeString()
        item.textContent = `${when}  ${c.agent ?? 'your own terminal'}  ${c.tool}  ${c.summary}  (${c.outcome})`
        list.append(item)
      }
    },
    (err) => note(`Astera did not answer: ${err.message}`)
  )

window.astera.host.onMessage((m) => {
  if (m && m.type === 'pending') {
    showRequests(m.requests)
    void showCalls()
  }
})
window.astera.host.send({ type: 'pending' }).then(
  (r) => showRequests(r.requests),
  (err) => note(`The plugin did not answer: ${err.message}`)
)
void showGreeting()
void showCalls()
