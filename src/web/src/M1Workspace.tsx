import Account, { Team, type Office } from './Account'
import { accessToken, logout, pilot } from './identity'
import { Directory, ShipmentTools, type ReviewData } from './ReviewTools'
import DemoSetup, { type Profile } from './DemoSetup'
import { useState } from 'react'
import type { FormEvent } from 'react'
import './M1Workspace.css'
import { translate } from './locale'
import type { Language } from './locale'

function readProfile(): Profile {
    const airport = sessionStorage.getItem('demo.airport')
    return {
        company: sessionStorage.getItem('demo.company') || 'Horizon Transit',
        branch: sessionStorage.getItem('demo.branch') || 'Roissy',
        airport: airport === 'LYS' ? airport : 'CDG',
    }
}

const emptyReview: ReviewData = { clients: [], records: {} }

type Party = { id: string; name: string; status: string; visibilityScope?: 'branch' | 'tenant' | null }
type Draft = {
    id: string
    version: number
    status: string
    customer: string | null
    shipper: string | null
    consigneeId: string | null
    origin: string | null
    destination: string | null
    pieceCount: number | null
    grossWeightKg: number | null
    goodsDescription: string | null
    incotermEdition: number | null
    incotermCode: string | null
    incotermNamedPlace: string | null
    notifyParty: string | null
}
type Audit = {
    id: string
    actorId: string
    action: string
    entityId: string
    reason: string | null
    visibilityScope: 'branch' | 'tenant' | null
    occurredAt: string
}
type Connection = { path: string; token: string; label?: string }

class ApiError extends Error {
    readonly status: number

    readonly messages: string[]

    constructor(status: number, messages: string[]) {
        super(messages.join(' '))
        this.status = status
        this.messages = messages
    }
}

export default function M1Workspace({
    review = false,
    language,
    section,
}: {
    section: string
    review?: boolean
    language: Language
}) {
    const t = (message: string) => translate(language, message)
    const fr = language === 'fr'
    const [office, setOffice] = useState<Office>()
    const interactive = review || pilot
    const [profile, setProfile] = useState(readProfile)
    const [dirty, setDirty] = useState(false)
    const [connection, setConnection] = useState<Connection>()
    const [requests, setRequests] = useState<Party[]>([])
    const [consignees, setConsignees] = useState<Party[]>([])
    const [drafts, setDrafts] = useState<Draft[]>([])
    const [canUseShipments, setCanUseShipments] = useState(false)
    const [selected, setSelected] = useState<Draft>()
    const [audit, setAudit] = useState<Audit[]>([])
    const [showAudit, setShowAudit] = useState(false)
    const [busy, setBusy] = useState(false)
    const [errors, setErrors] = useState<string[]>([])
    const [notice, setNotice] = useState('')
    const [editorKey, setEditorKey] = useState(0)

    const [spaces, setSpaces] = useState<Record<string, ReviewData>>({})
    const [customer, setCustomer] = useState('')
    const scope = JSON.stringify([connection?.path, profile.company, profile.branch])
    const data = spaces[scope] ?? emptyReview
    function update(value: ReviewData) {
        if (review && connection?.path) setSpaces((previous) => ({ ...previous, [scope]: value }))
    }
    const show = (hash: string) => !interactive || section === hash
    const dashboard = fr ? 'Tableau de bord' : 'Dashboard'
    const customers = fr ? 'Clients' : 'Customers'
    const tabs = [
        ['#m1', dashboard],
        ...(canUseShipments ? [['#customers', customers]] : []),
        ['#consignee-requests', t('Consignee requests')],
        ...(canUseShipments ? [['#shipments', t('Shipments')]] : []),
        ...(!pilot || office?.manager ? [['#audit-history', t('Audit history')]] : []),
        ...(office?.owner ? [['#team', fr ? 'Équipe et agences' : 'Team and branches']] : []),
    ]
    const active = tabs.find(([hash]) => section === hash) ?? tabs[0]
    function openDraft(draft?: Draft, name = '') {
        if (dirty && !window.confirm(fr ? 'Abandonner les modifications ?' : 'Discard changes?')) return
        setCustomer(name)
        select(draft)
        if (interactive) window.location.assign('#shipments')
    }
    const pending = requests.filter((r) => r.status === 'pending').length
    const departures = drafts
        .filter((d) => data.records[d.id]?.departure && data.records[d.id].milestones.length < 2)
        .sort((a, b) => data.records[a.id].departure.localeCompare(data.records[b.id].departure))

    async function api<T>(session: Connection, path: string, method = 'GET', body?: object): Promise<T> {
        const response = await fetch(session.path + path, {
            method,
            headers: {
                Authorization: `Bearer ${pilot ? await accessToken() : session.token}`,
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        })
        if (!response.ok) {
            const problem = (await response.json().catch(() => ({}))) as {
                errors?: Record<string, string[]>
                error?: string
            }
            const fields = Object.values(problem.errors ?? {}).flat()
            const messages: Record<number, string> = {
                401: 'Your access token is missing or expired.',
                403: 'Your role does not allow this action.',
                404: 'This record or branch is unavailable.',
                409: 'This record has changed or the action conflicts with an existing record. Refresh and try again.',
            }
            throw new ApiError(
                response.status,
                fields.length
                    ? fields
                    : [
                          problem.error ||
                              messages[response.status] ||
                              (response.status === 400
                                  ? 'Check the entered values and try again.'
                                  : 'The request failed.'),
                      ],
            )
        }
        return (response.status === 204 ? undefined : await response.json()) as T
    }

    async function run(action: () => Promise<void>) {
        setBusy(true)
        setErrors([])
        setNotice('')
        try {
            await action()
        } catch (failure) {
            setErrors(
                failure instanceof ApiError
                    ? failure.messages
                    : [failure instanceof Error ? failure.message : 'The request failed.'],
            )
        } finally {
            setBusy(false)
        }
    }

    function enter(next: Office) {
        const session = { path: '/api/tenants/' + next.tenant + '/branches/' + next.branch, token: '' }
        void run(async () => {
            await refresh(session, next)
            setOffice(next)
            setProfile({ company: next.company, branch: next.agency, airport: next.airport })
            setConnection(session)
            setCustomer('')
            setAudit([])
            setShowAudit(false)
            select()
            window.location.assign('#m1')
        })
    }

    async function persist(path: string, method: string, body?: object) {
        if (!connection || !pilot || busy) return false
        let ok = false
        await run(async () => {
            const uri = '/operations' + path
            if (method === 'GET' || body instanceof File) {
                const response = await fetch(connection.path + uri, {
                    method,
                    headers: { Authorization: 'Bearer ' + (await accessToken()) },
                    body: body instanceof File ? body : undefined,
                })
                if (!response.ok) throw new Error('The request failed.')
                if (method === 'GET') {
                    const a = document.createElement('a')
                    a.href = URL.createObjectURL(await response.blob())
                    a.download = String((body as { name: string }).name)
                    a.click()
                    setTimeout(() => URL.revokeObjectURL(a.href), 30000)
                    return
                }
            } else await api(connection, uri, method, body)
            const value = await api<ReviewData>(connection, '/operations')
            setSpaces({ [scope]: value })
            ok = true
        })
        return ok
    }
    const remote = pilot ? persist : undefined

    async function refresh(session: Connection, target = office) {
        // An approval-only Admin can use the queue even when shipment data is forbidden.
        async function optionalPanel<T>(path: string) {
            try {
                return await api<T>(session, path)
            } catch (failure) {
                if (failure instanceof ApiError && failure.status === 403) return undefined
                throw failure
            }
        }

        const [partyRequests, approved, shipments] = await Promise.all([
            api<Party[]>(session, '/party-requests'),
            optionalPanel<Party[]>('/consignees'),
            optionalPanel<Draft[]>('/shipments'),
        ])
        if (pilot && target) {
            const value = await api<ReviewData>(session, '/operations')
            setSpaces({ [JSON.stringify([session.path, target.company, target.agency])]: value })
        }
        setRequests(partyRequests)
        setConsignees(approved ?? [])
        setDrafts(shipments ?? [])
        setCanUseShipments(approved !== undefined && shipments !== undefined)
        return shipments ?? []
    }

    function select(draft?: Draft) {
        setDirty(false)
        setSelected(draft)
        setEditorKey((key) => key + 1)
    }

    function connect(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const form = event.currentTarget
        const values = new FormData(form)
        const token = String(values.get('token') ?? '').trim()
        const tenant = String(values.get('tenant') ?? '').trim()
        const branch = String(values.get('branch') ?? '').trim()
        const session = {
            token,
            path: `/api/tenants/${encodeURIComponent(tenant)}/branches/${encodeURIComponent(branch)}`,
        }
        form.reset()
        void run(async () => {
            await refresh(session)
            setCustomer('')
            setConnection(session)
            setAudit([])
            setShowAudit(false)
            select()
        })
    }

    function connectReview(role: string, label: string) {
        void run(async () => {
            const response = await fetch(`/review-session?role=${encodeURIComponent(role)}`, {
                method: 'POST',
                headers: { 'X-Tms-Review': 'local' },
            })
            if (!response.ok) throw new Error('Start the local review launcher to use demo sessions.')
            const session = { ...((await response.json()) as Connection), label }
            await refresh(session)
            setCustomer('')
            setConnection(session)
            setAudit([])
            setShowAudit(false)
            select()
        })
    }

    function submitParty(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (!connection) return
        const form = event.currentTarget
        const name = String(new FormData(form).get('name') ?? '').trim()
        void run(async () => {
            await api(connection, '/party-requests', 'POST', { name })
            form.reset()
            setNotice('Consignee request submitted.')
            await refresh(connection)
        })
    }

    function decide(event: FormEvent<HTMLFormElement>, id: string) {
        event.preventDefault()
        if (!connection) return
        const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
        const decision = button?.value
        if (decision !== 'approve' && decision !== 'reject') return
        const values = new FormData(event.currentTarget)
        const reason = String(values.get('reason') ?? '').trim()
        const visibilityScope = String(values.get('visibilityScope') ?? '')
        void run(async () => {
            if (decision === 'approve' && !visibilityScope) {
                throw new Error('Choose a visibility scope before approving.')
            }
            // Rejection has no visibility because it never creates an approved party.
            const body = decision === 'approve' ? { reason, visibilityScope } : { reason }
            await api(connection, `/party-requests/${id}/${decision}`, 'POST', body)
            setNotice(decision === 'approve' ? 'Consignee approved.' : 'Request rejected.')
            await refresh(connection)
        })
    }

    function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (!connection) return
        const values = new FormData(event.currentTarget)
        const weight = String(values.get('weight') ?? '')
            .trim()
            .replace(',', '.')
        const weightValue = weight ? Number(weight) : null
        void run(async () => {
            if (weightValue !== null && (!Number.isFinite(weightValue) || weightValue <= 0)) {
                throw new Error(
                    'When supplied, piece count and gross weight must be positive; edits also require the current version.',
                )
            }
            const draft = await api<Draft>(
                connection,
                selected ? `/shipments/${selected.id}` : '/shipments',
                selected ? 'PUT' : 'POST',
                {
                    version: selected?.version,
                    customer: String(values.get('customer') ?? '').trim() || null,
                    shipper: String(values.get('shipper') ?? '').trim() || null,
                    consigneeId: values.get('consignee') || null,
                    origin:
                        String(values.get('origin') ?? '')
                            .trim()
                            .toUpperCase() || null,
                    destination:
                        String(values.get('destination') ?? '')
                            .trim()
                            .toUpperCase() || null,
                    pieceCount: values.get('pieceCount') ? Number(values.get('pieceCount')) : null,
                    grossWeightKg: weightValue,
                    goodsDescription: String(values.get('goodsDescription') ?? '').trim() || null,
                    incotermEdition: values.get('incotermCode') ? 2020 : null,
                    incotermCode: values.get('incotermCode') || null,
                    incotermNamedPlace: String(values.get('incotermNamedPlace') ?? '').trim() || null,
                    notifyParty: String(values.get('notifyParty') ?? '').trim() || null,
                },
            )
            select(draft)
            setNotice('Draft saved.')
            await refresh(connection)
        })
    }

    return (
        <section className="m1-workspace" id="m1">
            {!connection && review ? (
                <DemoSetup
                    language={language}
                    initial={profile}
                    busy={busy}
                    onStart={(value) => {
                        setProfile(value)
                        for (const [key, field] of Object.entries(value))
                            sessionStorage.setItem('demo.' + key, field)
                        window.location.assign('#m1')
                        connectReview('operator', 'Operator')
                    }}
                />
            ) : (
                <h1>{interactive ? active[1] : t('Shipment workspace')}</h1>
            )}
            {!connection ? (
                review ? null : pilot || !import.meta.env.DEV ? (
                    <Account fr={fr} enter={enter} />
                ) : (
                    <form onSubmit={connect}>
                        <label>
                            {t('Tenant ID')}
                            <input name="tenant" required />
                        </label>
                        <label>
                            {t('Branch ID')}
                            <input name="branch" required />
                        </label>
                        <label>
                            {t('Development API access token')}
                            <input name="token" type="password" autoComplete="off" required />
                        </label>
                        <button disabled={busy}>{t('Connect')}</button>
                    </form>
                )
            ) : (
                <>
                    <div className="session-bar">
                        {interactive && (
                            <p>
                                <strong>{profile.company}</strong> ·{' '}
                                {connection.label === 'Other branch'
                                    ? fr
                                        ? 'Autre agence'
                                        : 'Other branch'
                                    : profile.branch}{' '}
                                · {profile.airport}
                            </p>
                        )}
                        <div className="m1-actions">
                            <button
                                disabled={busy || dirty}
                                onClick={() =>
                                    void run(async () => {
                                        const fresh = await refresh(connection)
                                        if (selected) {
                                            select(fresh.find((draft) => draft.id === selected.id))
                                        }
                                        if (showAudit)
                                            setAudit(await api<Audit[]>(connection, '/audit-events'))
                                    })
                                }
                            >
                                {t('Refresh')}
                            </button>
                            <button
                                disabled={busy}
                                onClick={() => {
                                    if (
                                        dirty &&
                                        !window.confirm(
                                            fr ? 'Abandonner les modifications ?' : 'Discard changes?',
                                        )
                                    )
                                        return
                                    setOffice(undefined)
                                    if (pilot) setSpaces({})
                                    setConnection(undefined)
                                    setRequests([])
                                    setConsignees([])
                                    setDrafts([])
                                    setCanUseShipments(false)
                                    setAudit([])
                                    setShowAudit(false)
                                    setErrors([])
                                    setNotice('')
                                    select()
                                }}
                            >
                                {review
                                    ? fr
                                        ? 'Modifier mon espace'
                                        : 'Edit workspace'
                                    : t('Switch session')}
                            </button>
                            {pilot && (
                                <button disabled={busy} onClick={() => logout()}>
                                    {fr ? 'Déconnexion' : 'Sign out'}
                                </button>
                            )}
                        </div>
                    </div>
                    {interactive && (
                        <nav aria-label={t('Operations')}>
                            {tabs.map(([hash, title]) => (
                                <a
                                    key={hash}
                                    href={hash}
                                    aria-current={hash === active[0] ? 'page' : undefined}
                                >
                                    {title}
                                </a>
                            ))}
                        </nav>
                    )}
                    {office?.owner && section === '#team' && (
                        <Team key={office.branch} office={office} enter={enter} fr={fr} />
                    )}
                    {interactive && active[0] === '#m1' && (
                        <>
                            {office?.owner && (
                                <div className="demo-guide">
                                    <p>
                                        {fr
                                            ? 'Invitez un collègue pour séparer la saisie et l’approbation des destinataires.'
                                            : 'Invite a colleague to separate consignee requests and approvals.'}
                                    </p>
                                    <a href="#team">{fr ? 'Gérer mon équipe' : 'Manage team'} →</a>
                                </div>
                            )}
                            <div className="metrics">
                                {canUseShipments && (
                                    <a href="#customers">
                                        {customers}
                                        <strong>{data.clients.length}</strong>
                                    </a>
                                )}
                                <a href="#consignee-requests">
                                    {fr ? 'Demandes en attente' : 'Pending requests'}
                                    <strong>{pending}</strong>
                                </a>
                                {canUseShipments && (
                                    <>
                                        <a href="#shipments">
                                            {fr ? 'Dossiers actifs' : 'Active shipments'}
                                            <strong>
                                                {
                                                    drafts.filter(
                                                        (d) => data.records[d.id]?.milestones.length !== 4,
                                                    ).length
                                                }
                                            </strong>
                                        </a>
                                        <a href="#shipments">
                                            {fr ? 'Sans document' : 'Without files'}
                                            <strong>
                                                {
                                                    drafts.filter((d) => !data.records[d.id]?.files.length)
                                                        .length
                                                }
                                            </strong>
                                        </a>
                                    </>
                                )}
                            </div>
                            {canUseShipments && (
                                <fieldset>
                                    <legend>
                                        {fr ? 'Export aérien' : 'Air export'} · {profile.airport} → JFK
                                    </legend>
                                    <div className="journey">
                                        <a href="#customers">
                                            01 · {fr ? 'Enregistrer un client' : 'Register a customer'}
                                        </a>
                                        <a href="#consignee-requests">
                                            02 ·{' '}
                                            {fr ? 'Faire approuver un destinataire' : 'Approve a consignee'}
                                        </a>
                                        <button onClick={() => openDraft(undefined, data.clients[0]?.name)}>
                                            03 · {fr ? 'Créer un dossier' : 'Create shipment'} →
                                        </button>
                                    </div>
                                    <h3>
                                        {fr
                                            ? 'Départs prévus · heure de Paris'
                                            : 'Scheduled departures · Paris time'}
                                    </h3>
                                    {!departures.length && (
                                        <p>
                                            {fr
                                                ? 'Planifiez un départ depuis un dossier enregistré.'
                                                : 'Schedule a departure from a saved shipment.'}
                                        </p>
                                    )}
                                    {departures.map((d) => (
                                        <button key={d.id} onClick={() => openDraft(d)}>
                                            {d.origin} → {d.destination} ·{' '}
                                            {data.records[d.id].departure.replace('T', ' ')}
                                        </button>
                                    ))}
                                </fieldset>
                            )}
                        </>
                    )}
                    {interactive && canUseShipments && (
                        <div hidden={!show('#customers')} id="customers">
                            <Directory
                                remote={remote}
                                key={scope}
                                fr={fr}
                                data={data}
                                update={update}
                                start={(name) => openDraft(undefined, name)}
                            />
                        </div>
                    )}
                    {review && (
                        <div className="demo-guide">
                            <p>
                                {dirty ? (
                                    <a href="#shipments">
                                        {fr
                                            ? 'Enregistrez votre brouillon avant de changer d’accès.'
                                            : 'Save your draft before switching access.'}
                                    </a>
                                ) : section === '#shipments' ? (
                                    fr ? (
                                        'Enregistrez le brouillon pour joindre des documents. Après validation, simulez le suivi en bas du dossier.'
                                    ) : (
                                        'Save a draft to attach documents. After validation, simulate tracking below the shipment.'
                                    )
                                ) : section === '#customers' ? (
                                    <a href="#consignee-requests">
                                        {fr
                                            ? 'Étape suivante · Demander l’ajout du destinataire →'
                                            : 'Next · Request a consignee →'}
                                    </a>
                                ) : connection.label === 'Manager' ? (
                                    fr ? (
                                        'Examinez la demande, indiquez un motif et choisissez sa visibilité. Revenez ensuite en mode opérateur.'
                                    ) : (
                                        'Review the request, give a reason, choose visibility, then return to operator mode.'
                                    )
                                ) : connection.label === 'Other branch' ? (
                                    fr ? (
                                        'Vérifiez les dossiers visibles depuis une autre agence.'
                                    ) : (
                                        'Check which shipments another branch can see.'
                                    )
                                ) : section === '#consignee-requests' && !pending && consignees.length ? (
                                    <a href="#shipments">
                                        {fr
                                            ? 'Destinataire disponible · Ouvrir les expéditions →'
                                            : 'Consignee available · Open shipments →'}
                                    </a>
                                ) : fr ? (
                                    'Demandez un destinataire fictif. Passez ensuite en mode responsable pour l’approuver, puis revenez créer votre dossier.'
                                ) : (
                                    'Request a fictional consignee. Switch to manager to approve it, then return to create your shipment.'
                                )}
                            </p>
                            <label>
                                {fr ? 'Simuler un autre accès' : 'Simulate access'}
                                <select
                                    disabled={busy || dirty}
                                    value={connection.label}
                                    onChange={(e) => {
                                        const label = e.target.value
                                        connectReview(
                                            label === 'Manager'
                                                ? 'manager'
                                                : label === 'Operator'
                                                  ? 'operator'
                                                  : 'dallas',
                                            label,
                                        )
                                    }}
                                >
                                    <option value="Operator">{fr ? 'Opérateur' : 'Operator'}</option>
                                    <option value="Manager">{fr ? 'Responsable' : 'Manager'}</option>
                                    <option value="Other branch">
                                        {fr ? 'Autre agence' : 'Other branch'}
                                    </option>
                                </select>
                            </label>
                        </div>
                    )}
                    {!interactive && (
                        <nav aria-label={t('Operations')}>
                            <a href="#consignee-requests">{t('Consignee requests')}</a>
                            {canUseShipments && <a href="#shipments">{t('Shipments')}</a>}
                            <a href="#audit-history">{t('Audit history')}</a>
                        </nav>
                    )}
                    {pilot && section === '#consignee-requests' && (
                        <p className="demo-guide">
                            {fr
                                ? 'Une autre personne habilitée doit approuver chaque demande. Vous ne pouvez pas approuver votre propre demande.'
                                : 'Another manager must approve the request. You cannot approve your own request.'}
                        </p>
                    )}
                    <fieldset hidden={!show('#consignee-requests')} disabled={busy} id="consignee-requests">
                        <legend>{t('Consignee requests')}</legend>
                        <form onSubmit={submitParty}>
                            <label>
                                {t('Consignee name')}
                                <input name="name" required maxLength={200} />
                            </label>
                            <button>{t('Request consignee')}</button>
                        </form>
                        {requests.length === 0 && <p>{t('No requests in this branch.')}</p>}
                        <ul>
                            {requests.map((request) => (
                                <li key={request.id}>
                                    <strong>{request.name}</strong> · {t(request.status)}
                                    {request.visibilityScope &&
                                        ` · ${t(request.visibilityScope + '-scoped')}`}
                                    {request.status === 'pending' &&
                                        (pilot
                                            ? office?.manager
                                            : !review || connection.label === 'Manager') && (
                                            <form onSubmit={(event) => decide(event, request.id)}>
                                                <label>
                                                    {t('Decision reason')}
                                                    <input name="reason" required maxLength={500} />
                                                </label>
                                                <label>
                                                    {t('Visibility when approved')}
                                                    <select name="visibilityScope" defaultValue="">
                                                        <option value="">{t('Choose a scope')}</option>
                                                        <option value="branch">
                                                            {t('This branch only')}
                                                        </option>
                                                        <option value="tenant">
                                                            {t('All authorized branches in the tenant')}
                                                        </option>
                                                    </select>
                                                </label>
                                                <div className="m1-actions">
                                                    <button value="approve">{t('Approve')}</button>
                                                    <button value="reject">{t('Reject')}</button>
                                                </div>
                                            </form>
                                        )}
                                </li>
                            ))}
                        </ul>
                    </fieldset>
                    {canUseShipments && (
                        <fieldset hidden={!show('#shipments')} disabled={busy} id="shipments">
                            <legend>{t('Straight shipments')}</legend>
                            <div className="m1-actions">
                                <button onClick={() => openDraft()}>{t('New draft')}</button>
                            </div>
                            {drafts.length ? (
                                <div className="m1-table-scroll">
                                    <table>
                                        <thead>
                                            <tr>
                                                <th scope="col">{t('Shipment')}</th>
                                                <th scope="col">{t('Route')}</th>
                                                <th scope="col">{t('Customer')}</th>
                                                <th scope="col">{t('Status')}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {drafts.map((draft) => (
                                                <tr key={draft.id}>
                                                    <td>
                                                        <button
                                                            className="m1-record-link"
                                                            onClick={() => openDraft(draft)}
                                                            aria-pressed={selected?.id === draft.id}
                                                        >
                                                            {draft.id.slice(0, 8)}
                                                        </button>
                                                    </td>
                                                    <td>
                                                        {draft.origin ?? t('Pending')} →{' '}
                                                        {draft.destination ?? t('Pending')}
                                                    </td>
                                                    <td>{draft.customer ?? t('Pending')}</td>
                                                    <td>
                                                        <span
                                                            className={
                                                                draft.status === 'validated'
                                                                    ? 'm1-status m1-status-ready'
                                                                    : 'm1-status'
                                                            }
                                                        >
                                                            {t(draft.status)}
                                                        </span>
                                                        {interactive && data.records[draft.id] && (
                                                            <small className="record-progress">
                                                                {data.records[draft.id].files.length} doc. ·{' '}
                                                                {data.records[draft.id].milestones.length}/4{' '}
                                                                {fr ? 'étapes' : 'steps'}
                                                            </small>
                                                        )}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <p className="m1-empty">{t('No shipments in this branch.')}</p>
                            )}
                            {interactive && (
                                <>
                                    <h3>
                                        {selected ? selected.id.slice(0, 8) : t('New draft')} ·{' '}
                                        {selected
                                            ? [selected.origin, selected.destination].join(' → ')
                                            : profile.airport + ' → JFK'}
                                    </h3>
                                    <datalist id="client-names">
                                        {data.clients.map((c) => (
                                            <option key={c.name} value={c.name} />
                                        ))}
                                    </datalist>
                                    {!selected && !!data.clients.length && (
                                        <label>
                                            {fr
                                                ? 'Reprendre un client du répertoire'
                                                : 'Use directory customer'}
                                            <select
                                                value={customer}
                                                onChange={(e) => openDraft(undefined, e.target.value)}
                                            >
                                                <option value="">—</option>
                                                {data.clients.map((c) => (
                                                    <option key={c.name}>{c.name}</option>
                                                ))}
                                            </select>
                                        </label>
                                    )}
                                </>
                            )}
                            {interactive && !selected && !consignees.length && (
                                <p>
                                    <a href="#consignee-requests">
                                        {fr
                                            ? 'Demander un destinataire avant validation →'
                                            : 'Request a consignee before validation →'}
                                    </a>
                                </p>
                            )}
                            <form key={editorKey} onSubmit={save} onChange={() => setDirty(true)}>
                                <div className="m1-fields">
                                    <label>
                                        {t('Customer')}
                                        <input
                                            name="customer"
                                            list="client-names"
                                            maxLength={200}
                                            defaultValue={selected ? (selected.customer ?? '') : customer}
                                            disabled={selected?.status === 'validated'}
                                        />
                                    </label>
                                    <label>
                                        {t('Shipper')}
                                        <input
                                            name="shipper"
                                            list="client-names"
                                            maxLength={200}
                                            defaultValue={selected ? (selected.shipper ?? '') : customer}
                                            disabled={selected?.status === 'validated'}
                                        />
                                    </label>
                                </div>
                                <label>
                                    {t('Approved consignee')}
                                    <select
                                        name="consignee"
                                        defaultValue={selected?.consigneeId ?? ''}
                                        disabled={selected?.status === 'validated'}
                                    >
                                        <option value="">{t('Select a consignee')}</option>
                                        {consignees.map((party) => (
                                            <option key={party.id} value={party.id}>
                                                {party.name} (
                                                {t(party.visibilityScope === 'tenant' ? 'tenant' : 'branch')})
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <div className="m1-fields">
                                    <label>
                                        {t('Origin airport')}
                                        <input
                                            name="origin"
                                            maxLength={3}
                                            defaultValue={
                                                selected
                                                    ? (selected.origin ?? '')
                                                    : interactive
                                                      ? profile.airport
                                                      : ''
                                            }
                                            disabled={selected?.status === 'validated'}
                                        />
                                    </label>
                                    <label>
                                        {t('Destination airport')}
                                        <input
                                            name="destination"
                                            maxLength={3}
                                            defaultValue={
                                                selected
                                                    ? (selected.destination ?? '')
                                                    : interactive
                                                      ? 'JFK'
                                                      : ''
                                            }
                                            disabled={selected?.status === 'validated'}
                                        />
                                    </label>
                                    <label>
                                        {t('Pieces')}
                                        <input
                                            name="pieceCount"
                                            type="number"
                                            min="1"
                                            step="1"
                                            defaultValue={selected?.pieceCount ?? ''}
                                            disabled={selected?.status === 'validated'}
                                        />
                                    </label>
                                    <label>
                                        {t('Gross weight (kg)')}
                                        <input
                                            name="weight"
                                            inputMode="decimal"
                                            pattern="[0-9]+([.,][0-9]+)?"
                                            defaultValue={
                                                selected?.grossWeightKg
                                                    ?.toString()
                                                    .replace('.', language === 'fr' ? ',' : '.') ?? ''
                                            }
                                            disabled={selected?.status === 'validated'}
                                        />
                                    </label>
                                </div>
                                <label>
                                    {t('Goods description')}
                                    <textarea
                                        name="goodsDescription"
                                        maxLength={1000}
                                        defaultValue={selected?.goodsDescription ?? ''}
                                        disabled={selected?.status === 'validated'}
                                    />
                                </label>
                                <div className="m1-fields">
                                    <label>
                                        Incoterm
                                        <select
                                            name="incotermCode"
                                            defaultValue={selected?.incotermCode ?? ''}
                                            disabled={selected?.status === 'validated'}
                                        >
                                            <option value="">{t('Select an Incoterm')}</option>
                                            <option value="FCA">FCA 2020</option>
                                            <option value="CPT">CPT 2020</option>
                                            <option value="DAP">DAP 2020</option>
                                        </select>
                                    </label>
                                    <label>
                                        {t('Incoterm named place')}
                                        <input
                                            name="incotermNamedPlace"
                                            maxLength={200}
                                            defaultValue={selected?.incotermNamedPlace ?? ''}
                                            disabled={selected?.status === 'validated'}
                                        />
                                    </label>
                                    <label>
                                        {t('Notify Party (optional)')}
                                        <input
                                            name="notifyParty"
                                            maxLength={200}
                                            defaultValue={selected?.notifyParty ?? ''}
                                            disabled={selected?.status === 'validated'}
                                        />
                                    </label>
                                </div>
                                {selected?.status === 'validated' ? (
                                    <p>
                                        {t('Validated · version')} {selected.version}
                                    </p>
                                ) : (
                                    <div className="m1-actions">
                                        <button>{t('Save draft')}</button>
                                        {selected && (
                                            <button
                                                type="button"
                                                disabled={dirty}
                                                onClick={() =>
                                                    void run(async () => {
                                                        select(
                                                            await api<Draft>(
                                                                connection,
                                                                `/shipments/${selected.id}/validate`,
                                                                'POST',
                                                                { version: selected.version },
                                                            ),
                                                        )
                                                        setNotice('Shipment validated.')
                                                        await refresh(connection)
                                                    })
                                                }
                                            >
                                                {t('Validate saved draft')}
                                            </button>
                                        )}
                                    </div>
                                )}
                            </form>
                            {interactive && selected && (
                                <ShipmentTools
                                    remote={remote}
                                    key={selected.id}
                                    fr={fr}
                                    id={selected.id}
                                    data={data}
                                    update={update}
                                    validated={selected.status === 'validated'}
                                />
                            )}
                        </fieldset>
                    )}
                    <fieldset hidden={!show('#audit-history')} disabled={busy} id="audit-history">
                        <legend>{t('Audit history')}</legend>
                        <button
                            onClick={() =>
                                void run(async () => {
                                    setAudit(await api<Audit[]>(connection, '/audit-events'))
                                    setShowAudit(true)
                                })
                            }
                        >
                            {t('Load audit history')}
                        </button>
                        {showAudit &&
                            (audit.length ? (
                                <ul>
                                    {audit.map((entry) => (
                                        <li key={entry.id}>
                                            {t(entry.action)} · {entry.entityId.slice(0, 8)} ·{' '}
                                            {new Date(entry.occurredAt).toLocaleString(
                                                language === 'fr' ? 'fr-FR' : 'en-GB',
                                                {
                                                    timeZone: 'Europe/Paris',
                                                    dateStyle: 'short',
                                                    timeStyle: 'short',
                                                },
                                            )}
                                            {` · ${t('Actor')}: ${entry.actorId}`}
                                            {entry.reason && ` · ${entry.reason}`}
                                            {entry.visibilityScope &&
                                                ` · ${t(entry.visibilityScope + '-scoped')}`}
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p>{t('No events yet.')}</p>
                            ))}
                    </fieldset>
                </>
            )}
            {busy && <p role="status">{t('Working…')}</p>}
            {notice && <p role="status">{t(notice)}</p>}
            {errors.length > 0 && (
                <p className="m1-error" role="alert">
                    {errors
                        .map((message) => translate(language, message, t('The request failed.')))
                        .join(' ')}
                </p>
            )}
        </section>
    )
}
