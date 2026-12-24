import { useI18n } from '../i18n/I18nProvider'
import { remoteChip, remoteChipTitle } from '../lib/remotePreview'
import type { RemoteTabPart } from './WorkbenchTabs'

/** The chip at the left of a remote preview tab's address field (remote preview design §7.5): the Runtime's name in
 *  the look a remote file tab's chip has, so the address beside it, which is this computer's, is never read as a
 *  program of this computer. Its tooltip names the remote address, or says the port moved. */
export function RemotePreviewChip({ remote }: { remote: RemoteTabPart }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <span className="tab-server bp-remote-chip" title={remoteChipTitle(remote, t)}>
      {remoteChip(remote).label}
    </span>
  )
}
