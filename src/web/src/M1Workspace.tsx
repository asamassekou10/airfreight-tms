import { useState } from 'react'
import type { FormEvent } from 'react'
import './M1Workspace.css'

type Party = { id: string; name: string; status: string }
type Draft = { id: string; version: number; status: string; consigneeId: string | null; origin: string | null; destination: string | null; grossWeightKg: number | null }
type Audit = { id: string; action: string; entityId: string; reason: string | null; occurredAt: string }
type Connection = { path: string; token: string }

export default function M1Workspace() {
  const [connection, setConnection] = useState<Connection>()
  const [requests, setRequests] = useState<Party[]>([])
  const [consignees, setConsignees] = useState<Party[]>([])
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [selected, setSelected] = useState<Draft>()
  const [audit, setAudit] = useState<Audit[]>([])
  const [showAudit, setShowAudit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
      const fields = Object.values(problem.errors ?? {}).flat().join(' ')
      const messages: Record<number, string> = {
        401: 'Your access token is missing or expired.',
        403: 'Your role does not allow this action.',
        404: 'This record or branch is unavailable.',
        409: 'This record has changed or the action conflicts with an existing record. Refresh and try again.',
      }
      throw new Error(fields || problem.error || messages[response.status] || `The API returned ${response.status}.`)
    }
    return (response.status === 204 ? undefined : await response.json()) as T
  }

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('')
    try { await action() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'The request failed.') }
    finally { setBusy(false) }
  }

  async function refresh(session: Connection) {
    const [pending, approved, shipments] = await Promise.all([
      api<Party[]>(session, '/party-requests'), api<Party[]>(session, '/consignees'), api<Draft[]>(session, '/shipments'),
    ])
    setRequests(pending); setConsignees(approved); setDrafts(shipments)
  }

  function select(draft?: Draft) {
    setSelected(draft); setEditorKey(key => key + 1)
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
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim()
    void run(async () => {
      await api(connection, `/party-requests/${id}/${decision}`, 'POST', { reason })
      setNotice(decision === 'approve' ? 'Consignee approved.' : 'Request rejected.')
      await refresh(connection)
    })
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!connection) return
    const values = new FormData(event.currentTarget)
    const weight = String(values.get('weight') ?? '')
    void run(async () => {
      const draft = await api<Draft>(connection, selected ? `/shipments/${selected.id}` : '/shipments', selected ? 'PUT' : 'POST', {
        version: selected?.version, consigneeId: values.get('consignee') || null,
        origin: String(values.get('origin') ?? '').trim().toUpperCase() || null,
        destination: String(values.get('destination') ?? '').trim().toUpperCase() || null,
        grossWeightKg: weight ? Number(weight) : null,
      })
      select(draft); setNotice('Draft saved.'); await refresh(connection)
    })
  }

  return <section className="m1-workspace" id="m1">
    <h2>Shipment workspace</h2>
    {!connection ? <form onSubmit={connect}>
      <label>Tenant ID<input name="tenant" required /></label>
      <label>Branch ID<input name="branch" required /></label>
      <label>Development API access token<input name="token" type="password" autoComplete="off" required /></label>
      <button disabled={busy}>Connect</button>
    </form> : <>
      <div className="m1-actions">
        <button disabled={busy} onClick={() => void run(async () => {
          await refresh(connection)
          if (selected) {
            const fresh = await api<Draft[]>(connection, '/shipments')
            select(fresh.find(draft => draft.id === selected.id))
          }
          if (showAudit) setAudit(await api<Audit[]>(connection, '/audit-events'))
        })}>Refresh</button>
        <button disabled={busy} onClick={() => {
          setConnection(undefined); setRequests([]); setConsignees([]); setDrafts([])
          setAudit([]); setShowAudit(false); setError(''); setNotice(''); select()
        }}>Switch session</button>
      </div>
      <fieldset disabled={busy}>
        <legend>Consignee requests</legend>
        <form onSubmit={submitParty}>
          <label>Consignee name<input name="name" required maxLength={200} /></label>
          <button>Request consignee</button>
        </form>
        {requests.length === 0 && <p>No requests in this branch.</p>}
        <ul>{requests.map(request => <li key={request.id}>
          <strong>{request.name}</strong> · {request.status}
          {request.status === 'pending' && <form onSubmit={event => decide(event, request.id)}>
            <label>Manager decision reason<input name="reason" required maxLength={500} /></label>
            <div className="m1-actions"><button value="approve">Approve</button><button value="reject">Reject</button></div>
          </form>}
        </li>)}</ul>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Straight shipments</legend>
        <div className="m1-actions"><button onClick={() => select()}>New draft</button></div>
        <ul>{drafts.map(draft => <li key={draft.id}>
          <button onClick={() => select(draft)}>{draft.origin ?? 'Origin pending'} → {draft.destination ?? 'Destination pending'} · {draft.status} · {draft.id.slice(0, 8)}</button>
        </li>)}</ul>
        <form key={editorKey} onSubmit={save}>
          <label>Approved consignee<select name="consignee" defaultValue={selected?.consigneeId ?? ''} disabled={selected?.status === 'validated'}>
            <option value="">Select a consignee</option>
            {consignees.map(party => <option key={party.id} value={party.id}>{party.name}</option>)}
          </select></label>
          <div className="m1-fields">
            <label>Origin airport<input name="origin" maxLength={3} defaultValue={selected?.origin ?? ''} disabled={selected?.status === 'validated'} /></label>
            <label>Destination airport<input name="destination" maxLength={3} defaultValue={selected?.destination ?? ''} disabled={selected?.status === 'validated'} /></label>
            <label>Gross weight (kg)<input name="weight" type="number" min="0" step="any" defaultValue={selected?.grossWeightKg ?? ''} disabled={selected?.status === 'validated'} /></label>
          </div>
          {selected?.status === 'validated' ? <p>Validated · version {selected.version}</p> : <div className="m1-actions">
            <button>Save draft</button>
            {selected && <button type="button" onClick={() => void run(async () => {
              select(await api<Draft>(connection, `/shipments/${selected.id}/validate`, 'POST', { version: selected.version }))
              setNotice('Shipment validated.'); await refresh(connection)
            })}>Validate saved draft</button>}
          </div>}
        </form>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Audit history</legend>
        <button onClick={() => void run(async () => {
          setAudit(await api<Audit[]>(connection, '/audit-events')); setShowAudit(true)
        })}>Load audit history</button>
        {showAudit && (audit.length ? <ul>{audit.map(entry => <li key={entry.id}>
          {entry.action} · {entry.entityId.slice(0, 8)} · {new Date(entry.occurredAt).toLocaleString()} {entry.reason && `· ${entry.reason}`}
        </li>)}</ul> : <p>No events yet.</p>)}
      </fieldset>
    </>}
    {busy && <p role="status">Working…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="m1-error" role="alert">{error}</p>}
  </section>
}
