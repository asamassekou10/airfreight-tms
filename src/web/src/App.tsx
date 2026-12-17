import { pilot } from './identity'
import { useEffect, useState } from 'react'
import './App.css'
import M1Workspace from './M1Workspace'
import Landing from './Landing'
import { translate } from './locale'
import type { Language } from './locale'

export default function App() {
    const [language, setLanguage] = useState<Language>(() =>
        localStorage.getItem('tms.language') === 'en' ? 'en' : 'fr',
    )
    const t = (message: string) => translate(language, message)
    useEffect(() => {
        document.documentElement.lang = language
        localStorage.setItem('tms.language', language)
    }, [language])

    const review = !pilot && new URLSearchParams(window.location.search).get('review') === '1'
    const [section, setSection] = useState(() => window.location.hash)
    useEffect(() => {
        const updateSection = () => setSection(window.location.hash)
        window.addEventListener('hashchange', updateSection)
        return () => window.removeEventListener('hashchange', updateSection)
    }, [])

    useEffect(() => {
        if (
            section === '#m1' ||
            !section ||
            ((review || pilot) && !['#workflow', '#product'].includes(section))
        )
            window.scrollTo(0, 0)
        else if (section.length > 1) document.getElementById(section.slice(1))?.scrollIntoView()
    }, [section, review])

    const languageControl = (
        <label>
            <span>{t('Language')}</span>
            <select
                aria-label={t('Language')}
                value={language}
                onChange={(event) => setLanguage(event.target.value === 'en' ? 'en' : 'fr')}
            >
                <option value="fr" lang="fr">
                    Français
                </option>
                <option value="en" lang="en">
                    English
                </option>
            </select>
        </label>
    )
    const workspace = [
        '#m1',
        '#team',
        '#customers',
        '#consignee-requests',
        '#shipments',
        '#audit-history',
    ].includes(section)
    if (!workspace) {
        return (
            <Landing
                language={language}
                languageControl={<div className="operations-controls">{languageControl}</div>}
            />
        )
    }

    return (
        <div className="operations-shell landing">
            <header className="operations-header landing-boundary">
                <a href="#" className="landing-brand">
                    <span className="landing-mark" aria-hidden="true" />
                    <span>
                        Airfreight<span className="landing-brand-suffix"> TMS</span>
                    </span>
                </a>
                <div className="operations-controls">
                    {review && <span className="operations-environment">{t('Demo data')}</span>}
                    {languageControl}
                </div>
            </header>
            <main className="landing-boundary">
                <M1Workspace section={section} review={review} language={language} />
            </main>
        </div>
    )
}
