import { useEffect, useState } from 'react'
import './App.css'
import M1Workspace from './M1Workspace'
import { translate } from './locale'
import type { Language } from './locale'

export default function App() {
  const [language, setLanguage] = useState<Language>(() => localStorage.getItem('tms.language') === 'en' ? 'en' : 'fr')
  const t = (message: string) => translate(language, message)
  useEffect(() => {
    document.documentElement.lang = language
    localStorage.setItem('tms.language', language)
  }, [language])

  const review = new URLSearchParams(window.location.search).get('review') === '1'

  return (
    <div className="operations-shell">
      <aside className="operations-sidebar">
        <a href="#m1" className="operations-brand">
          <span className="operations-mark" aria-hidden="true">AF</span>
          <span>Airfreight TMS<small>{t('Forwarding operations')}</small></span>
        </a>
        <nav aria-label={t('Operations')}>
          <a href="#m1">{t('Workspace')}</a>
          <a href="#consignee-requests">{t('Consignee requests')}</a>
          <a href="#shipments">{t('Shipments')}</a>
          <a href="#audit-history">{t('Audit history')}</a>
        </nav>
      </aside>
      <main className="operations-main">
        <header className="operations-header">
          <span>{t('Operations')} <span aria-hidden="true">/</span> {t('Air freight')}</span>
          <div className="operations-controls">
            {review && <span className="operations-environment">{t('Demo data')}</span>}
            <label>{t('Language')}
              <select value={language} onChange={event => setLanguage(event.target.value === 'en' ? 'en' : 'fr')}>
                <option value="fr" lang="fr">Français</option>
                <option value="en" lang="en">English</option>
              </select>
            </label>
          </div>
        </header>
        <div className="operations-content">
          <M1Workspace review={review} language={language} />
        </div>
      </main>
    </div>
  )
}
