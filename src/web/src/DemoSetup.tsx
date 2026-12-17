import { useState } from 'react'
import type { Language } from './locale'

export type Profile = { company: string; branch: string; airport: string }

export default function DemoSetup({
    language,
    initial,
    busy,
    onStart,
}: {
    language: Language
    initial: Profile
    busy: boolean
    onStart: (profile: Profile) => void
}) {
    const fr = language === 'fr'
    const [profile, update] = useState(initial)
    const [agency, setAgency] = useState(false)
    return (
        <div className="setup">
            <div>
                <span>
                    {agency ? '02' : '01'} / 02 · {fr ? 'Démonstration' : 'Demo'}
                </span>
                <h1>
                    {agency
                        ? fr
                            ? 'Votre première agence.'
                            : 'Your first branch.'
                        : fr
                          ? 'Bienvenue chez Airfreight.'
                          : 'Welcome to Airfreight.'}
                </h1>
                <p>
                    {agency
                        ? fr
                            ? 'Chaque nouveau dossier reprendra cet aéroport de départ. Vous pourrez le modifier à chaque expédition.'
                            : 'New shipments will use this departure airport. You can change it for each shipment.'
                        : fr
                          ? 'Configurez votre espace de transit aérien, puis préparez votre première expédition vers New York.'
                          : 'Set up your air freight workspace and prepare your first shipment to New York.'}
                </p>
            </div>
            <form
                onSubmit={(event) => {
                    event.preventDefault()
                    if (!agency) return setAgency(true)
                    onStart({ ...profile, company: profile.company.trim(), branch: profile.branch.trim() })
                }}
            >
                <h2>{agency ? profile.company : fr ? 'Votre entreprise' : 'Your company'}</h2>
                {agency ? (
                    <>
                        <label>
                            {fr ? 'Nom de l’agence' : 'Branch name'}
                            <input
                                required
                                pattern=".*\S.*"
                                maxLength={60}
                                value={profile.branch}
                                onChange={(e) => update({ ...profile, branch: e.target.value })}
                            />
                        </label>
                        <label>
                            {fr ? 'Aéroport de départ' : 'Departure airport'}
                            <select
                                value={profile.airport}
                                onChange={(e) => update({ ...profile, airport: e.target.value })}
                            >
                                <option value="CDG">Paris Charles de Gaulle (CDG)</option>
                                <option value="LYS">Lyon Saint-Exupéry (LYS)</option>
                            </select>
                        </label>
                    </>
                ) : (
                    <>
                        <label>
                            {fr ? 'Raison sociale fictive' : 'Fictional company name'}
                            <input
                                required
                                pattern=".*\S.*"
                                maxLength={80}
                                value={profile.company}
                                onChange={(e) => update({ ...profile, company: e.target.value })}
                            />
                        </label>
                        <p>France · Europe/Paris · kg</p>
                    </>
                )}
                <small>
                    {fr
                        ? 'Profil limité à cet onglet. Les dossiers de démonstration sont partagés. Utilisez uniquement des données fictives.'
                        : 'Profile saved in this tab only. Demo records are shared. Use fictional data only.'}
                </small>
                <div className="m1-actions">
                    <button disabled={busy}>
                        {agency
                            ? fr
                                ? 'Ouvrir mon espace'
                                : 'Open my workspace'
                            : fr
                              ? 'Continuer'
                              : 'Continue'}{' '}
                        →
                    </button>
                    {agency && (
                        <button type="button" disabled={busy} onClick={() => setAgency(false)}>
                            {fr ? 'Retour' : 'Back'}
                        </button>
                    )}
                </div>
            </form>
        </div>
    )
}
