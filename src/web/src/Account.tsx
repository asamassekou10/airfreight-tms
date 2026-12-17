import { useEffect, useState } from 'react'
import { localPilot, signInLocal, account, authenticated, login, logout, configured } from './identity'

export type Office = {
    tenant: string
    branch: string
    company: string
    agency: string
    airport: string
    owner: boolean
    manager: boolean
    name: string
}
type Member = { id: string; name: string; role: string }

export default function Account({ fr, enter }: { fr: boolean; enter: (office: Office) => void }) {
    const [offices, setOffices] = useState<Office[]>()
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)
    const [join, setJoin] = useState(false)
    useEffect(() => {
        if (authenticated())
            account<Office[]>('list')
                .then(setOffices)
                .catch(() => setFailed(true))
    }, [])
    if (!configured())
        return (
            <p>
                {fr
                    ? 'Connexion indisponible. La configuration Microsoft Entra est manquante.'
                    : 'Sign-in unavailable. Microsoft Entra configuration is missing.'}
            </p>
        )
    if (localPilot && !authenticated()) return (
        <form onSubmit={async event => {
            event.preventDefault()
            const code = String(new FormData(event.currentTarget).get('key')).trim()
            setBusy(true)
            setFailed(false)
            try {
                if (!await signInLocal(code)) throw new Error()
                setOffices(await account<Office[]>('list'))
            } catch { setFailed(true) } finally { setBusy(false) }
        }}>
            <h2>{fr ? 'Accès au pilote privé' : 'Private pilot access'}</h2>
            <p>{fr ? 'Utilisez uniquement des données fictives. Les dossiers sont conservés après la déconnexion.' : 'Use fictional data only. Records persist after sign-out.'}</p>
            <label>{fr ? 'Clé d’accès personnelle' : 'Personal access key'}
                <input type="password" autoComplete="current-password" name="key" required />
            </label>
            {failed && <p role="alert">{fr ? 'Connexion impossible. Vérifiez votre clé.' : 'Sign-in failed. Check your key.'}</p>}
            <button disabled={busy}>{fr ? 'Connexion' : 'Sign in'} →</button>
        </form>
    )
    if (!authenticated())
        return (
            <button onClick={() => login(fr ? 'fr' : 'en')}>
                {fr ? 'Se connecter ou créer un compte' : 'Sign in or register'} →
            </button>
        )
    return (
        <>
            <button onClick={() => logout()}>{fr ? 'Déconnexion' : 'Sign out'}</button>
            {failed && (
                <p role="alert">
                    {fr
                        ? 'Accès impossible. Vérifiez votre code ou reconnectez-vous.'
                        : 'Access failed. Check your code or sign in again.'}
                </p>
            )}
            {offices?.map((o) => (
                <button key={o.branch} onClick={() => enter(o)}>
                    {o.company} · {o.agency} →
                </button>
            ))}
            {offices && (
                <fieldset disabled={busy}>
                    <legend>
                        {join
                            ? fr
                                ? 'Rejoindre une agence'
                                : 'Join a branch'
                            : fr
                              ? 'Créer une entreprise'
                              : 'Create company'}
                    </legend>
                    <form
                        key={String(join)}
                        onSubmit={async (e) => {
                            e.preventDefault()
                            const fields = Object.fromEntries(new FormData(e.currentTarget))
                            setBusy(true)
                            setFailed(false)
                            try {
                                if (join) {
                                    setOffices(await account<Office[]>('join', fields))
                                    setJoin(false)
                                } else {
                                    const result = await account<{ branch: string }>('register', fields)
                                    const list = await account<Office[]>('list')
                                    setOffices(list)
                                    const created = list.find((o) => o.branch === result.branch)
                                    if (created) enter(created)
                                }
                            } catch {
                                setFailed(true)
                            } finally {
                                setBusy(false)
                            }
                        }}
                    >
                        <label>
                            {fr ? 'Votre nom' : 'Your name'}
                            <input required name="name" maxLength={100} />
                        </label>
                        {join ? (
                            <label>
                                {fr ? 'Code d’invitation' : 'Invitation code'}
                                <input
                                    required
                                    name="code"
                                    minLength={64}
                                    maxLength={64}
                                    autoComplete="off"
                                />
                            </label>
                        ) : (
                            <OfficeFields fr={fr} />
                        )}
                        <div className="m1-actions">
                            <button>{fr ? 'Continuer' : 'Continue'} →</button>
                            <button type="button" onClick={() => setJoin(!join)}>
                                {join
                                    ? fr
                                        ? 'Créer une entreprise'
                                        : 'Create company'
                                    : fr
                                      ? 'J’ai un code d’invitation'
                                      : 'I have an invite code'}
                            </button>
                        </div>
                    </form>
                </fieldset>
            )}
        </>
    )
}

function OfficeFields({ fr, office, branchOnly }: { fr: boolean; office?: Office; branchOnly?: boolean }) {
    return (
        <div className="m1-fields">
            {!branchOnly && (
                <label>
                    {fr ? 'Raison sociale' : 'Company'}
                    <input name="company" defaultValue={office?.company} required maxLength={120} />
                </label>
            )}
            <label>
                {fr ? 'Agence' : 'Branch'}
                <input name="agency" defaultValue={office?.agency} required maxLength={100} />
            </label>
            <label>
                {fr ? 'Aéroport' : 'Airport'}
                <select name="airport" defaultValue={office?.airport}>
                    <option value="CDG">Paris CDG</option>
                    <option value="LYS">Lyon LYS</option>
                </select>
            </label>
        </div>
    )
}

export function Team({ fr, office, enter }: { fr: boolean; office: Office; enter: (o: Office) => void }) {
    const [members, setMembers] = useState<Member[]>([])
    const [code, setCode] = useState('')
    const [message, setMessage] = useState('')
    const [busy, setBusy] = useState(false)
    useEffect(() => {
        account<Member[]>('team', office)
            .then(setMembers)
            .catch(() => setMessage(fr ? 'Accès refusé' : 'Access denied'))
    }, [office, fr])
    async function submit(op: string, fields: object) {
        setBusy(true)
        setMessage('')
        setCode('')
        try {
            const result = await account<{ code?: string; branch?: string }>(op, {
                tenant: office.tenant,
                branch: office.branch,
                ...fields,
            })
            if (result.code) setCode(result.code)
            if (result.branch) {
                const updated = (await account<Office[]>('list')).find((o) => o.branch === result.branch)
                if (updated) enter(updated)
            } else setMembers(await account<Member[]>('team', office))
            setMessage(fr ? 'Enregistré' : 'Saved')
        } catch {
            setMessage(fr ? 'Échec de la demande.' : 'Request failed.')
        } finally {
            setBusy(false)
        }
    }
    const roles = (
        <>
            <option value="operator">{fr ? 'Opérateur' : 'Operator'}</option>
            <option value="manager">{fr ? 'Responsable' : 'Manager'}</option>
        </>
    )
    return (
        <fieldset disabled={busy}>
            <legend>
                {office.company} · {office.agency}
            </legend>
            <form
                onSubmit={(e) => {
                    e.preventDefault()
                    void submit('invite', Object.fromEntries(new FormData(e.currentTarget)))
                }}
            >
                <label>
                    {fr ? 'Rôle du collaborateur' : 'Employee role'}
                    <select name="role">{roles}</select>
                </label>
                <button>{fr ? 'Créer un code d’invitation' : 'Generate invitation code'}</button>
            </form>
            {code && (
                <p>
                    {fr
                        ? 'À transmettre en privé · usage unique · 48 h'
                        : 'Share privately · single use · 48 hours'}
                    <input aria-label="Code" readOnly value={code} onFocus={(e) => e.target.select()} />
                </p>
            )}
            <p role="status">{message}</p>
            <ul>
                {members.map((m) => (
                    <li className="session-bar" key={m.id}>
                        {m.name}
                        <label>
                            {fr ? 'Rôle' : 'Role'}
                            <select
                                value={m.role}
                                onChange={(e) => submit('role', { member: m.id, role: e.target.value })}
                            >
                                {roles}
                            </select>
                        </label>
                        <button
                            onClick={() => {
                                if (confirm(fr ? 'Retirer cet accès ?' : 'Remove access?'))
                                    void submit('remove', { member: m.id })
                            }}
                        >
                            {fr ? 'Retirer' : 'Remove'}
                        </button>
                    </li>
                ))}
            </ul>
            {['settings', 'branch'].map((op) => (
                <form
                    key={op}
                    onSubmit={(e) => {
                        e.preventDefault()
                        void submit(op, Object.fromEntries(new FormData(e.currentTarget)))
                    }}
                >
                    <h3>
                        {op === 'settings'
                            ? fr
                                ? 'Entreprise et agence'
                                : 'Company and branch'
                            : fr
                              ? 'Nouvelle agence'
                              : 'New branch'}
                    </h3>
                    <OfficeFields
                        fr={fr}
                        branchOnly={op === 'branch'}
                        office={op === 'settings' ? office : undefined}
                    />
                    <button>{fr ? 'Enregistrer' : 'Save'}</button>
                </form>
            ))}
        </fieldset>
    )
}
