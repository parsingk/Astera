// The Git panel toolbar's commit search (git panel design §10, board G5b 1): one box that finds commits by message,
// author or the start of the hash, a clear button once something is typed, and 내용 포함, a toggle that adds the
// commits that added or removed the text (slower). Escape clears the text.
import { Search, X } from 'lucide-react'
import { useI18n } from '../../i18n/I18nProvider'

export function GitSearchBox({
  text,
  content,
  disabled,
  onText,
  onContent
}: {
  text: string
  content: boolean
  /** No repository, or no commit yet. */
  disabled: boolean
  onText: (text: string) => void
  onContent: (on: boolean) => void
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="git-search">
      <Search size={13} className="git-search-icon" aria-hidden="true" />
      <input
        type="text"
        className="git-search-input"
        value={text}
        placeholder={t('git.search.placeholder')}
        aria-label={t('git.search.label')}
        disabled={disabled}
        maxLength={200}
        spellCheck={false}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && text !== '') {
            e.preventDefault()
            e.stopPropagation()
            onText('')
          }
        }}
      />
      {text !== '' && (
        <button type="button" className="git-search-clear" title={t('git.search.clearBox')} aria-label={t('git.search.clearBox')} onClick={() => onText('')}>
          <X size={12} />
        </button>
      )}
      <button
        type="button"
        className={content ? 'git-search-content on' : 'git-search-content'}
        aria-pressed={content}
        title={t('git.search.contentHint')}
        disabled={disabled}
        onClick={() => onContent(!content)}
      >
        {t('git.search.content')}
      </button>
    </div>
  )
}
