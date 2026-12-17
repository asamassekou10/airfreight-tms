import { useState } from 'react'
import type { FormEvent } from 'react'
import './M1Workspace.css'
import { translate } from './locale'
import type { Language } from './locale'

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
type Audit = { id: string; actorId: string; action: string; entityId: string; reason: string | null; visibilityScope: 'branch' | 'tenant' | null; occurredAt: string }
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

export default function M1Workspace({ review = false, language }: { review?: boolean; language: Language }) {
  const t = (message: string) => translate(language, message)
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

  async function api<T>(session: Connection, path: string, method = 'GET', body?: object): Promise<T> {
    const response = await fetch(session.path + path, {
      method,
      headers: { Authorization: `Bearer ${session.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) {
      const problem = await response.json().catch(() => ({})) as { errors?: Record<string, string[]>; error?: string }
      const fields = Object.values(problem.errors ?? {}).flat()
      const messages: Record<number, string> = {
        401: 'Your access token is missing or expired.',
        403: 'Your role does not allow this action.',
        404: 'This record or branch is unavailable.',
        409: 'This record has changed or the action conflicts with an existing record. Refresh and try again.',
      }
      throw new ApiError(response.status, fields.length ? fields : [problem.error || messages[response.status] || (response.status === 400 ? 'Check the entered values and try again.' : 'The request failed.')])
    }
    return (response.status === 204 ? undefined : await response.json()) as T
  }

  async function run(action: () => Promise<void>) {
    setBusy(true); setErrors([]); setNotice('')
    try { await action() }
    catch (failure) { setErrors(failure instanceof ApiError ? failure.messages : [failure instanceof Error ? failure.message : 'The request failed.']) }
    finally { setBusy(false) }
  }

  async function refresh(session: Connection) {
    // An approval-only Admin can use the queue even when shipment data is forbidden.
    async function optionalPanel<T>(path: string) {
      try { return await api<T>(session, path) }
      catch (failure) {
        if (failure instanceof ApiError && failure.status === 403) return undefined
        throw failure
      }
    }

    const [partyRequests, approved, shipments] = await Promise.all([
      api<Party[]>(session, '/party-requests'),
      optionalPanel<Party[]>('/consignees'),
      optionalPanel<Draft[]>('/shipments'),
    ])
    setRequests(partyRequests); setConsignees(approved ?? []); setDrafts(shipments ?? [])
    setCanUseShipments(approved !== undefined && shipments !== undefined)
    return shipments ?? []
  }

  function select(draft?: Draft) {
    setDirty(false); setSelected(draft); setEditorKey(key => key + 1)
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const token = String(values.get('token') ?? '').trim()
    const tenant = String(values.get('tenant') ?? '').trim()
    const branch = String(values.get('branch') ?? '').trim()
    const session = { token, path: `/api/tenants/${encodeURIComponent(tenant)}/branches/${encodeURIComponent(branch)}` }
    form.reset()
    void run(async () => {
      await refresh(session)
      setConnection(session); setAudit([]); setShowAudit(false); select()
    })
  }

  function connectReview(role: string, label: string) {
    void run(async () => {
      const response = await fetch(`/review-session?role=${encodeURIComponent(role)}`, {
        method: 'POST', headers: { 'X-Tms-Review': 'local' },
      })
      if (!response.ok) throw new Error('Start the local review launcher to use demo sessions.')
      const session = { ...await response.json() as Connection, label }
      await refresh(session)
      setConnection(session); setAudit([]); setShowAudit(false); select()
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
    const weight = String(values.get('weight') ?? '').trim().replace(',', '.')
    const weightValue = weight ? Number(weight) : null
    void run(async () => {
      if (weightValue !== null && (!Number.isFinite(weightValue) || weightValue <= 0)) {
        throw new Error('When supplied, piece count and gross weight must be positive; edits also require the current version.')
      }
      const draft = await api<Draft>(connection, selected ? `/shipments/${selected.id}` : '/shipments', selected ? 'PUT' : 'POST', {
        version: selected?.version,
        customer: String(values.get('customer') ?? '').trim() || null,
        shipper: String(values.get('shipper') ?? '').trim() || null,
        consigneeId: values.get('consignee') || null,
        origin: String(values.get('origin') ?? '').trim().toUpperCase() || null,
        destination: String(values.get('destination') ?? '').trim().toUpperCase() || null,
        pieceCount: values.get('pieceCount') ? Number(values.get('pieceCount')) : null,
        grossWeightKg: weightValue,
        goodsDescription: String(values.get('goodsDescription') ?? '').trim() || null,
        incotermEdition: values.get('incotermCode') ? 2020 : null,
        incotermCode: values.get('incotermCode') || null,
        incotermNamedPlace: String(values.get('incotermNamedPlace') ?? '').trim() || null,
        notifyParty: String(values.get('notifyParty') ?? '').trim() || null,
      })
      select(draft); setNotice('Draft saved.'); await refresh(connection)
    })
  }

  return <section className="m1-workspace" id="m1">
    <h1>{t('Shipment workspace')}</h1>
    {!connection ? review ? <div className="m1-actions">
      <button disabled={busy} onClick={() => connectReview('operator', 'Chicago operator')}>{t('Chicago operator')}</button>
      <button disabled={busy} onClick={() => connectReview('manager', 'Chicago manager')}>{t('Chicago manager')}</button>
      <button disabled={busy} onClick={() => connectReview('dallas', 'Dallas operator')}>{t('Dallas operator')}</button>
    </div> : <form onSubmit={connect}>
      <label>{t('Tenant ID')}<input name="tenant" required /></label>
      <label>{t('Branch ID')}<input name="branch" required /></label>
      <label>{t('Development API access token')}<input name="token" type="password" autoComplete="off" required /></label>
      <button disabled={busy}>{t('Connect')}</button>
    </form> : <>
      {connection.label && <p>{t('Current session:')} <strong>{t(connection.label)}</strong></p>}
      <div className="m1-actions">
        <button disabled={busy} onClick={() => void run(async () => {
          const fresh = await refresh(connection)
          if (selected) {
            select(fresh.find(draft => draft.id === selected.id))
          }
          if (showAudit) setAudit(await api<Audit[]>(connection, '/audit-events'))
        })}>{t('Refresh')}</button>
        <button disabled={busy} onClick={() => {
          setConnection(undefined); setRequests([]); setConsignees([]); setDrafts([])
          setCanUseShipments(false)
          setAudit([]); setShowAudit(false); setErrors([]); setNotice(''); select()
        }}>{t('Switch session')}</button>
      </div>
      <fieldset disabled={busy} id="consignee-requests">
        <legend>{t('Consignee requests')}</legend>
        <form onSubmit={submitParty}>
          <label>{t('Consignee name')}<input name="name" required maxLength={200} /></label>
          <button>{t('Request consignee')}</button>
        </form>
        {requests.length === 0 && <p>{t('No requests in this branch.')}</p>}
        <ul>{requests.map(request => <li key={request.id}>
          <strong>{request.name}</strong> · {t(request.status)}
          {request.visibilityScope && ` · ${t(request.visibilityScope + "-scoped")}`}
          {request.status === 'pending' && <form onSubmit={event => decide(event, request.id)}>
            <label>{t('Decision reason')}<input name="reason" required maxLength={500} /></label>
            <label>{t('Visibility when approved')}<select name="visibilityScope" defaultValue="">
              <option value="">{t('Choose a scope')}</option>
              <option value="branch">{t('This branch only')}</option>
              <option value="tenant">{t('All authorized branches in the tenant')}</option>
            </select></label>
            <div className="m1-actions"><button value="approve">{t('Approve')}</button><button value="reject">{t('Reject')}</button></div>
          </form>}
        </li>)}</ul>
      </fieldset>
      {canUseShipments && <fieldset disabled={busy} id="shipments">
        <legend>{t('Straight shipments')}</legend>
        <div className="m1-actions"><button onClick={() => select()}>{t('New draft')}</button></div>
        {drafts.length ? <div className="m1-table-scroll"><table>
          <thead><tr><th scope="col">{t('Shipment')}</th><th scope="col">{t('Route')}</th><th scope="col">{t('Customer')}</th><th scope="col">{t('Status')}</th></tr></thead>
          <tbody>{drafts.map(draft => <tr key={draft.id}>
            <td><button className="m1-record-link" onClick={() => select(draft)} aria-pressed={selected?.id === draft.id}>{draft.id.slice(0, 8)}</button></td>
            <td>{draft.origin ?? t('Pending')} → {draft.destination ?? t('Pending')}</td>
            <td>{draft.customer ?? t('Pending')}</td>
            <td><span className={draft.status === 'validated' ? 'm1-status m1-status-ready' : 'm1-status'}>{t(draft.status)}</span></td>
          </tr>)}</tbody>
        </table></div> : <p className="m1-empty">{t('No shipments in this branch.')}</p>}
        <form key={editorKey} onSubmit={save} onChange={() => setDirty(true)}>
          <div className="m1-fields">
            <label>{t('Customer')}<input name="customer" maxLength={200} defaultValue={selected?.customer ?? ''} disabled={selected?.status === 'validated'} /></label>
            <label>{t('Shipper')}<input name="shipper" maxLength={200} defaultValue={selected?.shipper ?? ''} disabled={selected?.status === 'validated'} /></label>
          </div>
          <label>{t('Approved consignee')}<select name="consignee" defaultValue={selected?.consigneeId ?? ''} disabled={selected?.status === 'validated'}>
            <option value="">{t('Select a consignee')}</option>
            {consignees.map(party => <option key={party.id} value={party.id}>
              {party.name} ({t(party.visibilityScope === 'tenant' ? 'tenant' : 'branch')})
            </option>)}
          </select></label>
          <div className="m1-fields">
            <label>{t('Origin airport')}<input name="origin" maxLength={3} defaultValue={selected?.origin ?? ''} disabled={selected?.status === 'validated'} /></label>
            <label>{t('Destination airport')}<input name="destination" maxLength={3} defaultValue={selected?.destination ?? ''} disabled={selected?.status === 'validated'} /></label>
            <label>{t('Pieces')}<input name="pieceCount" type="number" min="1" step="1" defaultValue={selected?.pieceCount ?? ''} disabled={selected?.status === 'validated'} /></label>
            <label>{t('Gross weight (kg)')}<input name="weight" inputMode="decimal" pattern="[0-9]+([.,][0-9]+)?" defaultValue={selected?.grossWeightKg?.toString().replace('.', language === 'fr' ? ',' : '.') ?? ''} disabled={selected?.status === 'validated'} /></label>
          </div>
          <label>{t('Goods description')}<textarea name="goodsDescription" maxLength={1000} defaultValue={selected?.goodsDescription ?? ''} disabled={selected?.status === 'validated'} /></label>
          <div className="m1-fields">
            <label>Incoterm<select name="incotermCode" defaultValue={selected?.incotermCode ?? ''} disabled={selected?.status === 'validated'}>
              <option value="">{t('Select an Incoterm')}</option>
              <option value="FCA">FCA 2020</option>
              <option value="CPT">CPT 2020</option>
              <option value="DAP">DAP 2020</option>
            </select></label>
            <label>{t('Incoterm named place')}<input name="incotermNamedPlace" maxLength={200} defaultValue={selected?.incotermNamedPlace ?? ''} disabled={selected?.status === 'validated'} /></label>
            <label>{t('Notify Party (optional)')}<input name="notifyParty" maxLength={200} defaultValue={selected?.notifyParty ?? ''} disabled={selected?.status === 'validated'} /></label>
          </div>
          {selected?.status === 'validated' ? <p>{t('Validated · version')} {selected.version}</p> : <div className="m1-actions">
            <button>{t('Save draft')}</button>
            {selected && <button type="button" disabled={dirty} onClick={() => void run(async () => {
              select(await api<Draft>(connection, `/shipments/${selected.id}/validate`, 'POST', { version: selected.version }))
              setNotice('Shipment validated.'); await refresh(connection)
            })}>{t('Validate saved draft')}</button>}
          </div>}
        </form>
      </fieldset>}
      <fieldset disabled={busy} id="audit-history">
        <legend>{t('Audit history')}</legend>
        <button onClick={() => void run(async () => {
          setAudit(await api<Audit[]>(connection, '/audit-events')); setShowAudit(true)
        })}>{t('Load audit history')}</button>
        {showAudit && (audit.length ? <ul>{audit.map(entry => <li key={entry.id}>
          {t(entry.action)} · {entry.entityId.slice(0, 8)} · {new Date(entry.occurredAt).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' })}
          {` · ${t("Actor")}: ${entry.actorId}`}
          {entry.reason && ` · ${entry.reason}`}
          {entry.visibilityScope && ` · ${t(entry.visibilityScope + "-scoped")}`}
        </li>)}</ul> : <p>{t('No events yet.')}</p>)}
      </fieldset>
    </>}
    {busy && <p role="status">{t('Working…')}</p>}
    {notice && <p role="status">{t(notice)}</p>}
    {errors.length > 0 && <p className="m1-error" role="alert">{errors.map(message =>
      translate(language, message, t('The request failed.'))).join(' ')}</p>}
  </section>
}
