import { ExternalLink } from 'lucide-react'
import { useI18n } from '../i18n/I18nProvider'

/** The title row over a plugin's sidebar view: its title, and a button that opens the whole panel as a workbench tab
 *  (plugin results in tabs), the same tab the plugin's command opens. */
export function SidebarPluginHead({ title, pluginName, onOpenTab }: { title: string; pluginName: string; onOpenTab: () => void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="sidebar-plugin-head">
      <span className="sidebar-plugin-title" title={pluginName}>
        {title}
      </span>
      <button type="button" className="icon-btn" title={t('plugin.panel.openInTab')} aria-label={t('plugin.panel.openInTab')} onClick={onOpenTab}>
        <ExternalLink size={14} />
      </button>
    </div>
  )
}
