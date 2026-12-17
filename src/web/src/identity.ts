import type { PublicClientApplication } from '@azure/msal-browser'

export const pilot = import.meta.env.VITE_PILOT === 'true'
let app: PublicClientApplication | undefined
let scopes: string[] = []
export let localPilot = false
let temporaryToken = ''
export async function signInLocal(code: string) {
    if (!localPilot) return false
    const result = await fetch('/api/local-session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({code}),
    })
    if (!result.ok) return false
    temporaryToken = (await result.json()).token
    return !!temporaryToken
}
export async function initializeIdentity() {
    if (!pilot) return
    const settings = await fetch('/api/client-settings', { cache: 'no-store' })
    if (!settings.ok) throw new Error('Missing pilot configuration')
    const config = await settings.json()
    if (config.localPilot === true) {
        localPilot = true
        return
    }
    const { clientId, authority, scope } = config
    if (!clientId || !scope || new URL(authority).protocol !== 'https:')
        throw new Error('Invalid configuration')
    scopes = [scope]
    const { PublicClientApplication } = await import('@azure/msal-browser')
    app = new PublicClientApplication({
        auth: {
            clientId,
            authority,
            knownAuthorities: [new URL(authority).hostname],
            redirectUri: location.origin + '/',
            postLogoutRedirectUri: location.origin + '/',
        },
    })
    await app.initialize()
    const result = await app.handleRedirectPromise({ navigateToLoginRequestUrl: false })
    if (result?.account) {
        app.setActiveAccount(result.account)
        location.hash = 'm1'
    }
}
export function configured() {
    return localPilot || !!app
}
export function authenticated() {
    return !!temporaryToken || !!app?.getActiveAccount()
}
export function login(language: string) {
    return app?.loginRedirect({ scopes, extraQueryParameters: { ui_locales: language } })
}
export function logout() {
    if (localPilot) {
        temporaryToken = ''
        location.reload()
        return
    }
    return app?.logoutRedirect({ account: app.getActiveAccount() })
}
export async function accessToken() {
    if (localPilot && temporaryToken) return temporaryToken
    const account = app?.getActiveAccount()
    if (!app || !account) throw new Error('Sign in required')
    return (await app.acquireTokenSilent({ account, scopes })).accessToken
}
export async function account<T>(operation: string, payload: object = {}): Promise<T> {
    const response = await fetch('/api/account/' + operation, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + (await accessToken()),
        },
        body: JSON.stringify(payload),
    })
    if (!response.ok) throw new Error('Account request failed')
    return response.json()
}
