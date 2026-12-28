/** A wide action of a remote's detail: its button, and beside it the line that says what it does or ends. */
export function RemoteNowAction(p: { label: string; line: string; disabled: boolean; danger?: boolean; onClick(): void }): React.JSX.Element {
  return (
    <div className="remote-now-action">
      <button className={p.danger ? 'remote-now-act is-danger' : 'remote-now-act'} disabled={p.disabled} onClick={p.onClick}>
        {p.label}
      </button>
      <span className="remote-now-line">{p.line}</span>
    </div>
  )
}
