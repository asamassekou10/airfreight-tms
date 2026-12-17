import { useState } from 'react'

type Client = { id?: string; name: string; city: string; address: string }
type RecordInfo = { files: (File | { name: string; id: string })[]; milestones: number[]; departure: string }
export type ReviewData = { clients: Client[]; records: Record<string, RecordInfo> }

export type Remote = (path: string, method: string, body?: object) => Promise<boolean>
type Props = { remote?: Remote; fr: boolean; data: ReviewData; update: (data: ReviewData) => void }

export function Directory({ fr, data, update, start, remote }: Props & { start: (name: string) => void }) {
    const [editing, setEditing] = useState<Client>()
    const [query, setQuery] = useState('')
    const [error, setError] = useState(false)
    return (
        <fieldset>
            <legend>{fr ? 'Répertoire clients' : 'Customer directory'}</legend>
            {!remote && (
                <p>
                    {fr
                        ? 'Utilisez des coordonnées fictives. Répertoire conservé jusqu’au rechargement.'
                        : 'Use sample details. Directory resets on reload.'}
                </p>
            )}
            <form
                key={editing?.id ?? 'new'}
                onSubmit={async (event) => {
                    event.preventDefault()
                    const form = event.currentTarget
                    const fields = new FormData(form)
                    const value = (key: string) => String(fields.get(key)).trim()
                    const name = value('company')
                    const duplicate = data.clients.some(
                        (c) =>
                            (!editing || c.id !== editing.id) && c.name.toLowerCase() === name.toLowerCase(),
                    )
                    setError(duplicate)
                    if (duplicate) return
                    if (remote) {
                        if (
                            !(await remote(
                                editing ? '/customers/' + editing.id : '/customers',
                                editing ? 'PUT' : 'POST',
                                { name, city: value('city'), address: value('address') },
                            ))
                        )
                            return
                        setEditing(undefined)
                    } else
                        update({
                            ...data,
                            clients: [
                                ...data.clients,
                                { name, city: value('city'), address: value('address') },
                            ],
                        })
                    form.reset()
                }}
            >
                <div className="m1-fields">
                    <label>
                        {fr ? 'Raison sociale' : 'Company'}
                        <input
                            required
                            pattern=".*\S.*"
                            defaultValue={editing?.name}
                            name="company"
                            maxLength={120}
                            placeholder="Atelier Lumière"
                        />
                    </label>
                    <label>
                        {fr ? 'Adresse' : 'Address'}
                        <input
                            defaultValue={editing?.address}
                            name="address"
                            maxLength={160}
                            placeholder="12 rue Exemple"
                        />
                    </label>
                    <label>
                        {fr ? 'Code postal et ville' : 'Postcode and city'}
                        <input
                            defaultValue={editing?.city}
                            name="city"
                            maxLength={90}
                            placeholder="75011 Paris"
                        />
                    </label>
                </div>
                {error && (
                    <span role="alert">{fr ? 'Ce client existe déjà.' : 'Customer already exists.'}</span>
                )}
                <button>
                    {editing ? (fr ? 'Enregistrer' : 'Save') : fr ? 'Ajouter le client' : 'Add customer'}
                </button>
            </form>
            <label>
                {fr ? 'Rechercher' : 'Search'}
                <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <ul>
                {data.clients
                    .filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
                    .map((c) => (
                        <li key={c.name} className="session-bar">
                            <span>
                                <strong>{c.name}</strong> · {[c.address, c.city].filter(Boolean).join(', ')}
                            </span>
                            {remote && (
                                <button onClick={() => setEditing(c)}>{fr ? 'Modifier' : 'Edit'}</button>
                            )}
                            <button onClick={() => start(c.name)}>
                                {fr ? 'Créer un dossier' : 'Create shipment'} →
                            </button>
                        </li>
                    ))}
            </ul>
        </fieldset>
    )
}

export function ShipmentTools({
    fr,
    data,
    update,
    id,
    validated,
    remote,
}: Props & { id: string; validated: boolean }) {
    const current = data.records[id] ?? { files: [], milestones: [], departure: '' }
    function change(patch: Partial<RecordInfo>) {
        update({ ...data, records: { ...data.records, [id]: { ...current, ...patch } } })
    }
    const steps = fr
        ? ['Réservé', 'Parti', 'Arrivé', 'Livré']
        : ['Booked', 'Departed', 'Arrived', 'Delivered']
    const next = steps[current.milestones.length]
    const date = (at: number) =>
        new Date(at).toLocaleString(fr ? 'fr-FR' : 'en-GB', {
            timeZone: 'Europe/Paris',
            dateStyle: 'short',
            timeStyle: 'short',
        })
    return (
        <div className="review-tools">
            <div>
                <h3>{fr ? 'Pièces jointes' : 'Attachments'}</h3>
                <p>
                    {remote
                        ? 'PDF, PNG, JPEG · 5 MB'
                        : fr
                          ? 'Fichiers fictifs uniquement. Ils restent sur votre appareil jusqu’au rechargement.'
                          : 'Sample files only. Files stay on your device until reload.'}
                </p>
                <input
                    type="file"
                    multiple={!remote}
                    accept={remote ? '.pdf,.png,.jpg,.jpeg' : undefined}
                    aria-label={fr ? 'Ajouter des documents' : 'Add documents'}
                    onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (remote && file)
                            void remote(
                                '/' + id + '/files?filename=' + encodeURIComponent(file.name),
                                'POST',
                                file,
                            )
                        else change({ files: [...current.files, ...Array.from(e.target.files ?? [])] })
                        e.target.value = ''
                    }}
                />
                <ul>
                    {current.files.map((file, i) => (
                        <li key={i} className="session-bar">
                            <button
                                type="button"
                                className="m1-record-link"
                                onClick={() => {
                                    if (!(file instanceof File)) {
                                        void remote?.('/' + id + '/files/' + file.id, 'GET', {
                                            name: file.name,
                                        })
                                        return
                                    }
                                    const link = document.createElement('a')
                                    link.href = URL.createObjectURL(file)
                                    link.download = file.name
                                    link.click()
                                    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
                                }}
                            >
                                ↓ {file.name}
                            </button>
                            {!remote && (
                                <button
                                    onClick={() => change({ files: current.files.filter((_, n) => n !== i) })}
                                >
                                    {fr ? 'Retirer' : 'Remove'}
                                </button>
                            )}
                        </li>
                    ))}
                </ul>
            </div>
            <div>
                <h3>
                    {remote
                        ? fr
                            ? 'Suivi du dossier'
                            : 'Shipment history'
                        : fr
                          ? 'Suivi simulé'
                          : 'Simulated tracking'}
                </h3>
                <p>
                    {remote
                        ? fr
                            ? 'Les étapes confirmées sont définitives.'
                            : 'Confirmed milestones are permanent.'
                        : fr
                          ? 'Étapes manuelles, réinitialisées au rechargement.'
                          : 'Manual milestones reset on reload.'}
                </p>
                {remote ? (
                    <form
                        key={current.departure}
                        onSubmit={(e) => {
                            e.preventDefault()
                            void remote('/' + id + '/schedule', 'PUT', {
                                departure: new FormData(e.currentTarget).get('date') || null,
                            })
                        }}
                    >
                        <label>
                            {fr ? 'Départ prévu (Paris)' : 'Departure (Paris)'}
                            <input type="datetime-local" name="date" defaultValue={current.departure} />
                        </label>
                        <button>{fr ? 'Enregistrer le départ' : 'Save departure'}</button>
                    </form>
                ) : (
                    <label>
                        {fr ? 'Départ prévu (heure de Paris)' : 'Departure (Paris time)'}
                        <input
                            type="datetime-local"
                            value={current.departure}
                            onChange={(e) => change({ departure: e.target.value })}
                        />
                    </label>
                )}
                <ol>
                    {current.milestones.map((at, i) => (
                        <li key={i}>
                            {steps[i]} · {date(at)}
                        </li>
                    ))}
                </ol>
                {!validated
                    ? fr
                        ? 'Validez le dossier pour commencer le suivi.'
                        : 'Validate to begin tracking.'
                    : next && (
                          <button
                              onClick={() =>
                                  remote
                                      ? remote('/' + id + '/events', 'POST', {
                                            step: current.milestones.length + 1,
                                        })
                                      : change({ milestones: [...current.milestones, Date.now()] })
                              }
                          >
                              {remote ? (fr ? 'Confirmer' : 'Confirm') : fr ? 'Simuler' : 'Simulate'} · {next}
                          </button>
                      )}
            </div>
        </div>
    )
}
