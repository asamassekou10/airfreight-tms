import { pilot } from './identity'
import type { Language } from './locale'
import './Landing.css'

const copy = {
  fr: {
    nav: 'Voir les étapes', open: 'Créer mon espace', intro: 'Logiciel de transit aérien',
    title: 'Votre fret aérien,', line: 'sous contrôle.',
    description: 'Préparez vos expéditions, faites approuver vos destinataires et validez vos dossiers dans un espace partagé par votre agence.',
    preview: 'Aperçu d’un dossier', example: 'Données fictives', origin: 'Paris', destination: 'New York',
    status: 'Validé', pieces: 'Colis', weight: 'Poids brut',
    workflow: 'Du destinataire au dossier validé',
    steps: [
      ['Demander un destinataire', 'L’opérateur soumet une demande à son agence.'],
      ['Approuver la demande', 'Le responsable précise son motif et les agences autorisées.'],
      ['Valider l’expédition', 'Chaque validation est consignée dans le journal d’audit.'],
    ],
  },
  en: {
    nav: 'Workflow', open: 'Set up my workspace', intro: 'Air freight forwarding software',
    title: 'Your air freight,', line: 'under control.',
    description: 'Prepare shipments, get consignees approved, and validate records in a shared workspace for your branch.',
    preview: 'Shipment preview', example: 'Sample data', origin: 'Paris', destination: 'New York',
    status: 'Validated', pieces: 'Pieces', weight: 'Gross weight',
    workflow: 'From consignee request to validated shipment',
    steps: [
      ['Request a consignee', 'The operator submits a request to their branch.'],
      ['Approve the request', 'The manager records a reason and chooses where the consignee can be used.'],
      ['Validate the shipment', 'The operator completes the record. Validation appears in the audit history.'],
    ],
  },
}

export default function Landing({ language, languageControl }: {
  language: Language
  languageControl: React.ReactNode
}) {
  const t = copy[language]
  const fr = language === 'fr'
  return (
    <div className="landing">
      <header className="landing-nav landing-boundary">
        <a className="landing-brand" href="#" aria-label="Airfreight TMS">
          <span className="landing-mark" aria-hidden="true" />
          <span>Airfreight<span className="landing-brand-suffix"> TMS</span></span>
        </a>
        <div className="landing-nav-links">
          <nav>
            <a href="#product">{fr ? 'Produit' : 'Product'}</a>
            <a href="#workflow">{fr ? 'Fonctionnement' : 'How it works'}</a>
            {languageControl}
          </nav>
          <a className="landing-button" href="#m1">{pilot ? (fr ? 'Connexion' : 'Sign in') : t.open}</a>
        </div>
      </header>
      <main>
        <section className="landing-hero">
          <div className="landing-boundary">
            <div className="landing-hero-grid" id="product">
              <div className="landing-copy">
                <h1>{t.title}<br /><em>{t.line}</em></h1>
              </div>
              <div>
                <p className="landing-description">{t.description}</p>
                <div className="landing-hero-actions">
                  <a className="landing-button" href="#m1">{t.open}</a>
                  <a className="landing-button landing-button-outline" href="#workflow">{t.nav}</a>
                </div>
              </div>
            </div>
            <section className="landing-workflow" id="workflow" aria-label={t.workflow}>
              <div className="landing-cards">
                <article className="landing-card landing-card-request">
                  <div className="landing-card-ui">
                    <div className="conversation">
                      <span>{fr ? 'Nouveau destinataire pour New York' : 'New consignee for New York'}</span>
                      <span>{fr ? 'Atlas Réception, pour l’agence de Paris.' : 'Atlas Réception, for the Paris branch.'}</span>
                      <span>{fr ? 'Demande envoyée au responsable.' : 'Request sent to the manager.'}</span>
                      <small>{fr ? 'En attente' : 'Pending'} · 09:12</small>
                    </div>
                  </div>
                  <div><h2>{t.steps[0][0]}</h2><p>{t.steps[0][1]}</p></div>
                </article>
                <article className="landing-card landing-card-approve">
                  <div className="landing-card-ui">
                    {[fr ? 'Demande reçue' : 'Request received', fr ? 'Coordonnées vérifiées' : 'Details verified', fr ? 'Destinataire approuvé' : 'Consignee approved'].map((label, index) => (
                      <div className="approval" key={label}>
                        <b>{index + 1}</b>{label}<time>{['09:12', '09:18', '09:20'][index]}</time>
                      </div>
                    ))}
                  </div>
                  <div><h2>{t.steps[1][0]}</h2><p>{t.steps[1][1]}</p></div>
                </article>
                <article className="landing-card landing-card-shipment">
                  <div className="landing-card-ui">
                    <div className="flight">
                      <svg viewBox="0 0 280 110" fill="white" stroke="#759aa2" aria-hidden="true">
                        <path d="M2 99 C160 85 82 38 190 29 Q255 26 278 3" fill="none"/>
                        <circle cx="190" cy="29" r="2"/><circle cx="278" cy="3" r="2" fill="#759aa2"/>
                      </svg>
                      <div><span>CDG</span><span>2 {t.pieces.toLowerCase()} · 24 kg</span><span>JFK</span></div>
                    </div>
                  </div>
                  <div><h2>{t.steps[2][0]}</h2><p>{t.steps[2][1]}</p></div>
                </article>
              </div>

            </section>
          </div>
        </section>
      </main>
    </div>
  )
}
