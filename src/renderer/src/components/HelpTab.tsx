import { useState } from 'react'

import { useT } from '../i18n/context'
import { useAppInfo } from '../hooks/useAppInfo'
import { PERSIST_VIEW_PREFS } from '../../../shared/persisted-ui'
import { preserveFiltersLabelKeys } from '../view-prefs'
import { SHORTCUT_GROUPS } from '../shortcuts'
import { settingsHelpReference } from './settings/settings-layout'
import { ShortcutKeys } from './ShortcutSheet'
import { ThirdPartyNoticesDialog } from './ThirdPartyNoticesDialog'
import { helpInline } from '../utils/help-inline'

interface Props {
  onOpenSettings?: () => void
}

/** Generated from the settings table and the Settings layout (sections, order, help keys, applies). */
const SETTINGS_HELP = settingsHelpReference()
const preserveFilterKeys = preserveFiltersLabelKeys(PERSIST_VIEW_PREFS)

/**
 * The repository, a plain https link. A click asks the main process for a new window, which the navigation guard
 * turns into its confirm (full URL shown) before the browser opens; no IPC call.
 */
const REPOSITORY_URL = 'https://github.com/pastuh/Night-Harvest'

function HelpLi({ text }: { text: string }) {
  return <li>{helpInline(text)}</li>
}

export function HelpTab({ onOpenSettings }: Props) {
  const t = useT()
  const appInfo = useAppInfo()
  const [noticesOpen, setNoticesOpen] = useState(false)

  return (
    <div className="panel help-panel help-panel-sectioned">
      <section className="help-section help-callout help-callout-warn">
        <h3>
          <span className="help-section-icon" aria-hidden>
            ⚠️
          </span>
          {t('help.sections.testing')}
        </h3>
        <p>{helpInline(t('help.testingBody'))}</p>
      </section>

      <section className="help-section help-callout help-callout-warn">
        <h3>
          <span className="help-section-icon" aria-hidden>
            🔐
          </span>
          {t('help.sections.nsfw')}
        </h3>
        <p>{helpInline(t('help.nsfwBody'))}</p>
      </section>

      <section className="help-section help-callout help-callout-start">
        <h3>
          <span className="help-section-icon" aria-hidden>
            🚀
          </span>
          {t('help.sections.quickStart')}
        </h3>
        <ol className="help-steps">
          <HelpLi text={t('help.quickStart1')} />
          <HelpLi text={t('help.quickStart2')} />
          <HelpLi text={t('help.quickStart3')} />
        </ol>
      </section>

      <div className="help-section-grid">
        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              🌙
            </span>
            {t('help.sections.header')}
          </h3>
          <ul>
            <HelpLi text={t('help.headerHarvest')} />
            <HelpLi text={t('help.headerDownloads')} />
            <HelpLi text={t('help.headerEye')} />
            <HelpLi text={t('help.headerBlur')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              🔍
            </span>
            {t('help.sections.browse')}
          </h3>
          <ul>
            <HelpLi text={t('help.browseRules')} />
            <HelpLi text={t('help.unsavedDrafts')} />
            <HelpLi text={t('help.browseResults')} />
            <HelpLi text={t('help.browseDetails')} />
            <HelpLi text={t('help.browseVideoBadges')} />
            <HelpLi text={t('help.browseQualityPairs')} />
            <HelpLi text={t('help.browsePreviews')} />
            <HelpLi text={t('help.browseTags')} />
            <HelpLi text={t('help.browsePausedBanned')} />
            <HelpLi text={t('help.browseSearchHidden')} />
            <HelpLi text={t('help.browseManualQueue')} />
            <HelpLi text={t('help.browseSettled')} />
            <HelpLi text={t('help.browseBan')} />
            <HelpLi text={t('help.browseContextSkipTag')} />
          </ul>
          <p className="muted" style={{ marginTop: 10 }}>
            {helpInline(t('help.progressBar.owned'))} · {helpInline(t('help.progressBar.yield'))} ·{' '}
            {helpInline(t('help.progressBar.updates'))} · {helpInline(t('help.progressBar.awaiting'))} ·{' '}
            {helpInline(t('help.progressBar.blocked'))} · {helpInline(t('help.progressBar.banned'))}
          </p>
          <p className="muted">{helpInline(t('help.progressBar.yieldNote'))}</p>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              🎨
            </span>
            {t('help.sections.edges')}
          </h3>
          <ul className="help-legend-list">
            <li>
              <span className="help-swatch help-swatch-owned" aria-hidden />{' '}
              {helpInline(t('help.edgeOwned'))}
            </li>
            <li>
              <span className="help-swatch help-swatch-queued" aria-hidden />{' '}
              {helpInline(t('help.edgeQueued'))}
            </li>
            <li>
              <span className="help-swatch help-swatch-downloading" aria-hidden />{' '}
              {helpInline(t('help.edgeDownloading'))}
            </li>
            <li>
              <span className="help-swatch help-swatch-new" aria-hidden />{' '}
              {helpInline(t('help.edgeNew'))}
            </li>
            <li>
              <span className="help-swatch help-swatch-awaiting" aria-hidden />{' '}
              {helpInline(t('help.edgeAwaiting'))}
            </li>
            <li>
              <span className="help-swatch help-swatch-awaiting-confirm" aria-hidden />{' '}
              {helpInline(t('help.edgeAwaitingConfirm'))}
            </li>
            <li>
              <span className="help-swatch help-swatch-blocked" aria-hidden />{' '}
              {helpInline(t('help.edgeBlocked'))}
            </li>
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              📚
            </span>
            {t('help.sections.library')}
          </h3>
          <ul>
            <HelpLi text={t('help.libraryBadge')} />
            <HelpLi text={t('help.librarySession')} />
            <HelpLi text={t('help.libraryAlwaysUpdate')} />
            <HelpLi text={t('help.libraryByDate')} />
            <HelpLi text={t('help.libraryTypeFilter')} />
            <HelpLi text={t('help.libraryUnrecognized')} />
            <HelpLi text={t('help.libraryUnavailable')} />
            <HelpLi text={t('help.libraryDeleteSafety')} />
            <HelpLi text={t('help.libraryDetails')} />
            <HelpLi text={t('help.librarySort')} />
            <HelpLi text={t('help.libraryContent')} />
            <HelpLi text={t('help.libraryTags')} />
            <HelpLi text={t('help.libraryFastTag')} />
            <HelpLi text={t('help.libraryExcluded')} />
            <HelpLi text={t('help.libraryManual')} />
            <HelpLi text={t('help.libraryPreserve')} />
            <HelpLi text={t('help.libraryDiskSync')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              🗂️
            </span>
            {t('help.sections.tagFolders')}
          </h3>
          <ul>
            <HelpLi text={t('help.libraryFolders')} />
            <HelpLi text={t('help.libraryCustomAssignments')} />
            <HelpLi text={t('help.libraryPriority')} />
            <HelpLi text={t('help.libraryTagBan')} />
            <HelpLi text={t('help.libraryConfirmMoves')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              🔄
            </span>
            {t('help.sections.updates')}
          </h3>
          <ul>
            <HelpLi text={t('help.dlNewVersions')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              ⏳
            </span>
            {t('help.sections.awaiting')}
          </h3>
          <ul>
            <HelpLi text={t('help.dlAwaiting')} />
            <HelpLi text={t('help.dlAwaitingMarkSeen')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              📭
            </span>
            {t('help.sections.missing')}
          </h3>
          <ul>
            <HelpLi text={t('help.missingOverview')} />
            <HelpLi text={t('help.missingKinds')} />
            <HelpLi text={t('help.missingFilters')} />
            <HelpLi text={t('help.missingMarkSeen')} />
            <HelpLi text={t('help.missingAllow')} />
            <HelpLi text={t('help.missingForget')} />
            <HelpLi text={t('help.missingContextMenu')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              🧩
            </span>
            {t('help.sections.incomplete')}
          </h3>
          <ul>
            <HelpLi text={t('help.dlIncomplete')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              ⬇️
            </span>
            {t('help.sections.downloadStrip')}
          </h3>
          <ul>
            <HelpLi text={t('help.dlStrip')} />
            <HelpLi text={t('help.dlStripLayouts')} />
            <HelpLi text={t('help.dlStripProgress')} />
            <HelpLi text={t('help.dlStripColors')} />
            <HelpLi text={t('help.dlStripPriority')} />
            <HelpLi text={t('help.dlStatusBar')} />
            <HelpLi text={t('help.dlTabBadges')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              📋
            </span>
            {t('help.sections.activity')}
          </h3>
          <ul>
            <HelpLi text={t('help.dlActivity')} />
          </ul>
        </section>
      </div>

      {/* Generated from the one shortcut table (shortcuts.ts), like the shortcut sheet. */}
      <section className="help-section help-shortcuts">
        <h3>
          <span className="help-section-icon" aria-hidden>
            ⌨️
          </span>
          {t('shortcuts.title')}
        </h3>
        {SHORTCUT_GROUPS.map((group) => (
          <div key={group.id} className="help-shortcut-group">
            <h4>{t(group.title)}</h4>
            <dl className="help-settings-ref">
              {group.rows.map((row) => (
                <div key={row.id} className="help-settings-ref-row">
                  <dt>
                    <ShortcutKeys row={row} />
                  </dt>
                  <dd className="muted">{t(row.label)}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
        <p className="muted help-shortcut-note">{t('shortcuts.note')}</p>
      </section>

      <div className="help-section-grid">
        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              🔓
            </span>
            {t('help.sections.eaUnlock')}
          </h3>
          <p>{helpInline(t('help.eaUnlock.intro'))}</p>
          <ol className="help-steps">
            <HelpLi text={t('help.eaUnlock.s1')} />
            <HelpLi text={t('help.eaUnlock.s2')} />
            <HelpLi text={t('help.eaUnlock.s3')} />
            <HelpLi text={t('help.eaUnlock.s4')} />
            <HelpLi text={t('help.eaUnlock.s5')} />
            <HelpLi text={t('help.eaUnlock.s6')} />
            <HelpLi text={t('help.eaUnlock.s7')} />
            <HelpLi text={t('help.eaUnlock.s8')} />
            <HelpLi text={t('help.eaUnlock.s9')} />
          </ol>
          <p className="muted">{helpInline(t('help.eaUnlock.account'))}</p>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              🔔
            </span>
            {t('help.sections.tray')}
          </h3>
          <ul>
            <HelpLi text={t('help.trayClose')} />
            <HelpLi text={t('help.trayHint')} />
            <HelpLi text={t('help.trayNotices')} />
            <HelpLi text={t('help.trayOff')} />
          </ul>
        </section>

        <section className="help-section">
          <h3>
            <span className="help-section-icon" aria-hidden>
              👋
            </span>
            {t('help.sections.firstRun')}
          </h3>
          <ul>
            <HelpLi text={t('help.firstRunDialog')} />
            <HelpLi text={t('help.privacyKey')} />
            <HelpLi text={t('help.privacyNetwork')} />
            <HelpLi text={t('help.privacyLinks')} />
          </ul>
        </section>
      </div>

      <section className="help-section">
        <h3>
          <span className="help-section-icon" aria-hidden>
            ⚙️
          </span>
          {t('help.sections.settingsRef')}
        </h3>
        <div className="help-settings-ref-sections">
          {SETTINGS_HELP.map((section) => (
            <div key={section.id} className="help-settings-ref-section">
              <h4>{t(section.titleKey)}</h4>
              <dl className="help-settings-ref">
                {section.rows.map((row) => (
                  <div key={row.id} className="help-settings-ref-row" data-help-row={row.id}>
                    <dt>
                      {t(row.id === 'preserveFilters' ? preserveFilterKeys.label : row.labelKey)}
                      {row.appliesKey ? <span className="help-settings-applies muted"> · {t(row.appliesKey)}</span> : null}
                    </dt>
                    <dd className="muted">{helpInline(t(row.helpKey))}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </section>

      {onOpenSettings && (
        <p className="help-footer">
          <button type="button" className="btn btn-ghost" onClick={onOpenSettings}>
            {t('help.openSettings')}
          </button>
        </p>
      )}

      <section className="help-section help-disclaimer" aria-labelledby="help-disclaimer-title">
        <h3 id="help-disclaimer-title">
          <span className="help-section-icon" aria-hidden>
            ⚖
          </span>
          {t('help.sections.disclaimer')}
        </h3>
        <p className="muted">
          {t('help.disclaimerApi')} {t('help.disclaimerUser')} {t('help.disclaimerLiability')}
        </p>
      </section>

      {/* About, the last section. */}
      <section className="help-section help-about" aria-labelledby="help-about-title">
        <h3 id="help-about-title">
          <span className="help-section-icon" aria-hidden>
            ℹ️
          </span>
          {t('help.sections.about')}
        </h3>
        {appInfo && (
          <>
            <p className="muted help-app-version">{t('help.appVersion', { version: appInfo.version })}</p>
            <p className="muted">
              {t('help.about.runtime', { electron: appInfo.electron, chrome: appInfo.chrome, node: appInfo.node })}
            </p>
          </>
        )}
        <p>{t('help.about.licence')}</p>
        <p className="muted">{t('help.about.trademark')}</p>
        <p>
          {t('help.about.repository')}{' '}
          <a href={REPOSITORY_URL} target="_blank" rel="noreferrer">
            {REPOSITORY_URL}
          </a>
        </p>
        <p className="muted">{t('help.about.repositoryHint')}</p>
        <p className="muted">{t('help.about.chromium')}</p>
        <p className="help-footer">
          <button type="button" className="btn btn-ghost" onClick={() => setNoticesOpen(true)}>
            {t('help.about.thirdParty')}
          </button>
        </p>
      </section>
      {noticesOpen && <ThirdPartyNoticesDialog onClose={() => setNoticesOpen(false)} />}
    </div>
  )
}
