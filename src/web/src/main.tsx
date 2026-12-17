import { initializeIdentity } from './identity'
import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

class ErrorBoundary extends Component<{ children: ReactNode }> {
    state = { failed: false }

    static getDerivedStateFromError() {
        return { failed: true }
    }

    render() {
        if (!this.state.failed) return this.props.children
        const fr = document.documentElement.lang !== 'en'
        return (
            <main role="alert">
                <h1>{fr ? 'Impossible d’afficher cet écran.' : 'Unable to display this page.'}</h1>
                <button onClick={() => location.reload()}>{fr ? 'Recharger' : 'Reload'}</button>
            </main>
        )
    }
}

await initializeIdentity().catch(() => {
    location.hash = 'm1'
})
createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <ErrorBoundary>
            <App />
        </ErrorBoundary>
    </StrictMode>,
)
