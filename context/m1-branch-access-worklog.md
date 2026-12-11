# Journal de travail — M1 : accès par branche et validation d’expédition

- Auteur : `abdelkader05`
- Rédaction : `2026-12-12T00:27:13+01:00` (`Europe/Paris`, heure relevée sur la machine)
- Branche locale : `feature/m1-branch-access`
- Objet : reprendre, relire et intégrer la tranche M1 sans avoir à retrouver les échanges précédents.

## 1. Décisions métier confirmées

M1 couvre le transport aérien et s’arrête à la transition **Brouillon → Validée** pour une expédition simple. Un brouillon peut être enregistré incomplet. Pour le valider, il faut un **client** et un **expéditeur** (champs texte en M1), un **destinataire approuvé et utilisable dans la branche**, les aéroports d’origine et de destination, un nombre de colis et un poids brut positifs, une description des marchandises et un Incoterm avec lieu nommé. L’Incoterm conserve sa représentation par édition et code. Le **Notify Party est facultatif**. Un refus de validation ne change ni l’état, ni la version, ni l’historique d’audit.

Un membre peut cumuler des rôles : ses permissions s’additionnent, mais ne s’étendent pas à un autre tenant ou à une branche non autorisée. Un octroi `all_branches` inclut les branches actives créées par la suite dans le même tenant. L’identité provient du jeton validé et les droits des adhésions actives en base. Les IDs de tenant et de branche de l’URL désignent le contexte demandé ; ils ne prouvent aucun accès. L’API vérifie les permissions et PostgreSQL les applique également avec ses politiques de sécurité par ligne (RLS). Le compte d’exécution n’est ni propriétaire des tables protégées ni autorisé à contourner la RLS.

L’Opérateur peut demander un destinataire manquant. Un autre Manager ou un Admin ayant accès à la branche de la demande peut décider. L’auteur ne peut pas s’approuver lui-même, même s’il cumule Opérateur et Manager. À l’approbation, le décideur fournit un motif et choisit explicitement `branch` (branche de la demande) ou `tenant` (branches autorisées du même tenant). Un rejet exige seulement un motif et ne crée aucun destinataire utilisable. Un Admin qui n’a pas de rôle opérationnel peut traiter sa file sans pouvoir consulter le catalogue des destinataires ou les expéditions.

L’audit M1 couvre la demande (`party.requested`), la décision (`party.approved` ou `party.rejected`) et la validation (`shipment.validated`). L’écriture métier et son événement sont enregistrés dans la même transaction. Une sauvegarde de brouillon ne crée pas d’événement. Le Manager peut consulter l’historique opérationnel dans son périmètre. Seul Finance est autorisé à consulter coûts, revenus et marges, mais M1 ne livre ni données ni écran financier.

Restent hors M1 : modification ou archivage de tiers, détection des doublons, réouverture des brouillons, réservation, AWB, consolidation, livraison et finance. Les données utilisées sont fictives ; les vérifications ne nécessitent aucune base persistante ou de production.

## 2. Socle local déjà présent avant la relecture critique

Les changements ci-dessous étaient **déjà dans la copie de travail** au début de la relecture. Cette liste décrit le socle retrouvé et ne l’attribue pas à la relecture. Les retouches réalisées ensuite sont isolées dans la section suivante.

### PostgreSQL, API et persistance

- [`db/migrations/0003_m1_party_approval.sql`](../db/migrations/0003_m1_party_approval.sql) — le modèle d’approbation utilise `membership_roles` pour attribuer plusieurs rôles à une même adhésion et `role_permissions` pour en combiner les droits. Les politiques RLS limitent les demandes à la branche active, vérifient le droit de décider, et empêchent l’auteur de décider sur sa propre demande. La demande conserve sa branche d’origine ; le destinataire approuvé porte soit cette branche comme portée d’usage, soit une portée tenant sans `branch_id` d’usage. Le catalogue et l’audit ont leurs propres droits.
- [`db/migrations/0004_m1_shipments.sql`](../db/migrations/0004_m1_shipments.sql) — le stockage accepte les champs manquants à l’état Brouillon, mais impose les champs requis à l’état Validée. Les références aux aéroports, au catalogue d’Incoterms et au destinataire sont contrôlées ; la clé Incoterm édition/code doit être entièrement fournie ou absente. La RLS limite lecture et écriture à la branche active, ne permet de modifier que les brouillons et contrôle la visibilité du destinataire à l’écriture. L’événement `shipment.validated` est autorisé pour une expédition validée dans le bon périmètre.
- [`src/server/Tms.Infrastructure/Data/RequestScope.cs`](../src/server/Tms.Infrastructure/Data/RequestScope.cs) — ajoute `tms.branch_id` au contexte PostgreSQL, aux côtés du tenant et de l’identité (`iss` / `sub`). Les réglages sont attachés à la transaction (`set_config(..., true)`) pour ne pas rester sur une connexion réutilisée.
- [`src/server/Tms.Api/PartyEndpoints.cs`](../src/server/Tms.Api/PartyEndpoints.cs) — l’API exige un motif et, uniquement à l’approbation, un choix explicite de visibilité. Elle renvoie l’état et la portée des demandes et distingue le manque de permission dans une branche accessible d’un périmètre auquel le demandeur n’a pas accès.
- [`src/server/Tms.Infrastructure/Data/PartyApprovalStore.cs`](../src/server/Tms.Infrastructure/Data/PartyApprovalStore.cs) — les requêtes filtrent par tenant et branche en plus de la RLS. Le catalogue inclut les destinataires tenant-wide et ceux de la branche active, sans être ouvert à un Admin chargé uniquement des décisions. La décision, la création du destinataire en cas d’approbation et l’audit (acteur, motif, portée si applicable) sont atomiques. Une tentative répétée ne remplace pas une décision déjà prise.
- [`src/server/Tms.Api/ShipmentEndpoints.cs`](../src/server/Tms.Api/ShipmentEndpoints.cs) — expose les champs M1 et permet d’enregistrer un brouillon incomplet. Les valeurs vides sont normalisées, les références fournies sont contrôlées et le destinataire est vérifié de nouveau lors de la validation. Le contrôle de version rejette un changement périmé. En cas de succès seulement, la nouvelle version, l’état Validée et l’événement sont enregistrés ensemble.
- [`src/server/Tms.Api/Program.cs`](../src/server/Tms.Api/Program.cs) — ne présentait qu’un réordonnancement local des `using` au début de la relecture. La configuration JWT et le branchement des endpoints existaient déjà dans `HEAD`.
- [`Directory.Packages.props`](../Directory.Packages.props) — comportait déjà `CentralPackageTransitivePinningEnabled` et l’épinglage de `Microsoft.Bcl.Cryptography` à `10.0.16`. Leur nécessité a été vérifiée ensuite ; ils n’ont pas été ajoutés pendant la relecture.

### Interface, fixture, tests et documentation

- [`src/web/src/M1Workspace.tsx`](../src/web/src/M1Workspace.tsx) — le formulaire reprend les champs du brouillon, affiche les erreurs par champ et rend l’expédition non modifiable dans l’éditeur une fois validée. La file de demandes reste utilisable quand les chargements du catalogue ou des expéditions renvoient `403`. L’écran demande une portée à l’approbation seulement. Ces choix d’interface ne remplacent jamais l’autorisation côté serveur.
- [`src/web/src/M1Workspace.css`](../src/web/src/M1Workspace.css) — applique le style du formulaire à la zone de description des marchandises et permet son redimensionnement vertical.
- [`docs/fixtures/m1-branch-access.sql`](../docs/fixtures/m1-branch-access.sql) — charge les migrations numérotées puis des données fictives : deux tenants, plusieurs branches et des profils d’Opérateur, de Manager, d’Admin, de cumul de rôles et d’accès toutes branches.
- [`tests/Tms.BranchAccess.Checks/Program.cs`](../tests/Tms.BranchAccess.Checks/Program.cs) — pilote les vérifications directement sur PostgreSQL avec une connexion propriétaire de fixture et une connexion d’exécution restreinte. Vérifie notamment l’adhésion inactive, la visibilité d’une branche après création malgré un octroi `all_branches` antérieur, et l’absence de contexte RLS résiduel. Appelle ensuite les tests HTTP.
- [`tests/Tms.BranchAccess.Checks/BranchHttpChecks.cs`](../tests/Tms.BranchAccess.Checks/BranchHttpChecks.cs) — disposait déjà d’une API en mémoire via `WebApplicationFactory`, du vrai gestionnaire JWT avec métadonnées d’identité synthétiques, et de requêtes vers une vraie base PostgreSQL. Les scénarios couvraient déjà les accès, l’approbation, les brouillons et l’audit. Une assertion en échec arrête la suite avec un code non nul.
- [`README.md`](../README.md) — décrivait déjà le démarrage local, le comportement de la branche et le parcours de démonstration M1 avec données fictives.
- [`docs/m1-implementation-plan.md`](../docs/m1-implementation-plan.md) — contenait déjà le plan de livraison et les décisions sur le cumul des rôles, la portée, l’auto-approbation et le Notify Party.
- [`docs/release-1-workflow.md`](../docs/release-1-workflow.md) — avait été retouché lors de la phase précédente, avant la relecture critique : la limite de M1 et le caractère facultatif de Notify Party y étaient déjà indiqués. Des critères de tiers hors périmètre restaient à distinguer du parcours accepté.

Le relevé au début de la relecture comptait **16 fichiers suivis modifiés** : les 15 d’origine et `docs/release-1-workflow.md`, retouché lors de la phase précédente. Cette différence de comptage ne désigne pas du travail réalisé pendant la relecture.

## 3. Changements effectivement réalisés pendant la relecture et les corrections ciblées

- [`db/migrations/0003_m1_party_approval.sql`](../db/migrations/0003_m1_party_approval.sql) — le contrôle des insertions d’audit relie maintenant tous les événements de tiers à une demande du même tenant et de la même branche. La demande doit être en attente et l’acteur son auteur pour `party.requested` ; pour une décision, le statut et le décideur doivent correspondre, et la portée aussi dans le cas d’une approbation. La contrainte impose un motif non vide pour une décision. Aucun nouveau type d’événement.
- [`db/migrations/0004_m1_shipments.sql`](../db/migrations/0004_m1_shipments.sql) — la contrainte de poids rejette `NaN` et `Infinity`, que PostgreSQL peut accepter comme valeurs `numeric` si l’on ne contrôle que `> 0`. Cela aligne la base sur les poids physiques attendus par l’API.
- [`docs/fixtures/m1-branch-access.sql`](../docs/fixtures/m1-branch-access.sql) — ajoute un Opérateur autorisé uniquement à Dallas et un Opérateur du second tenant autorisé à Francfort. Ces comptes peuvent vérifier leurs accès légitimes avant de tester les refus à Chicago, plutôt que de n’utiliser que des comptes non rattachés au périmètre visé.
- [`tests/Tms.BranchAccess.Checks/BranchHttpChecks.cs`](../tests/Tms.BranchAccess.Checks/BranchHttpChecks.cs) — consolide le scénario Admin seul → Opérateur : file accessible, approbation à portée explicite, puis brouillon ORD → FRA sans poids, correction à 24 kg et validation sans Notify Party. Contrôle les deux portées, le refus hors branche ou tenant, le cumul des rôles sans auto-approbation, le rejet avec motif seul, les champs obligatoires, l’Incoterm partiel et les poids non finis. L’éligibilité d’un destinataire est modifiée temporairement dans la fixture puis restaurée. Les assertions lisent la base pour vérifier qu’un échec conserve l’état, la version et l’absence d’audit ; deux sauvegardes suivies d’une validation réussie donnent un seul événement d’expédition. L’audit de tiers vérifie l’acteur, le motif et la portée attendus.
- [`src/web/src/M1Workspace.tsx`](../src/web/src/M1Workspace.tsx) — retire une requête de connexion redondante : le chargement de la file vérifie déjà le périmètre auprès de l’API. Une retouche ultérieure affiche l’identifiant de l’acteur sur **chaque** ligne d’audit, y compris les demandes et les validations sans motif. Le motif et la portée restent conditionnels.
- [`src/server/Tms.Api/Program.cs`](../src/server/Tms.Api/Program.cs) — annule uniquement le réordonnancement des `using`. Le fichier est de nouveau identique à `HEAD`.
- [`docs/release-1-workflow.md`](../docs/release-1-workflow.md) — retire des critères M1 la modification, l’archivage et la recherche de doublons ; précise l’accès de l’Admin à la branche de la demande, le rôle de PostgreSQL sur la portée et l’absence d’audit en cas d’échec de validation.
- [`docs/m1-implementation-plan.md`](../docs/m1-implementation-plan.md) — précise qu’un Manager **ou** un Admin autorisé peut approuver et que les trois étapes pertinentes (demande, décision, validation) doivent être visibles dans l’audit.
- [`README.md`](../README.md) — documente la commande de vérification autonome, ses prérequis, le fonctionnement du job existant et l’usage réservé à la fixture de la connexion propriétaire.
- [`tests/Tms.BranchAccess.Checks/run.sh`](../tests/Tms.BranchAccess.Checks/run.sh) — nouveau fichier, encore non suivi. Il crée un cluster PostgreSQL dans un répertoire temporaire, utilise uniquement son socket Unix privé sans écoute TCP, et crée une base fictive avec deux rôles séparés. Il applique les migrations et la fixture avant de lancer les tests. À la sortie, le script arrête sa propre instance avant de supprimer son répertoire ; un échec de migration ou de test doit rester non nul. Il désactive aussi `PGHOSTADDR` et `PGSERVICE` hérités pour éviter qu’un réglage libpq ne détourne `psql` du socket privé. Aucun accès à une base existante n’est prévu.

## 4. Éléments vérifiés ou discutés, mais non modifiés

- **Épinglage NuGet conservé.** `dotnet nuget why` a montré la chaîne `Tms.Api` → `Microsoft.AspNetCore.Authentication.JwtBearer 10.0.15` → `Microsoft.IdentityModel.Protocols.OpenIdConnect 8.19.2` → `Microsoft.IdentityModel.Tokens 8.19.2` → `Microsoft.Bcl.Cryptography`. Sans épinglage, la restauration retombe sur `10.0.2` et échoue avec `NU1903` : le dépôt traite comme une erreur l’avertissement lié à une [vulnérabilité de gravité élevée](https://github.com/advisories/GHSA-jhxf-6qff-p2jg). L’option centrale permet de relever cette dépendance transitive sans la déclarer comme dépendance métier directe ni désactiver l’audit. `10.0.16` est la version déjà retenue, résolue avec succès et vérifiée par le build ; il n’a pas été établi que c’était la première version corrigée.
- **Socle SQL conservé.** [`0001_branch_access.sql`](../db/migrations/0001_branch_access.sql) gère les tenants, utilisateurs, adhésions et octrois de branche ; [`0002_m1_reference_catalogs.sql`](../db/migrations/0002_m1_reference_catalogs.sql) fournit les références de pays, aéroports et Incoterms. Ces deux migrations ont été chargées dans la fixture sans être modifiées. Les ajustements M1 restent dans les migrations existantes : aucune nouvelle procédure de migration de production n’a été introduite.
- **CI conservée.** Le job `m1-integration` de [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) provisionne déjà un service PostgreSQL 17 jetable, charge la fixture et exécute la suite .NET. Aucun nouveau job, outil navigateur ni service n’a été ajouté au dépôt. Le job distant n’a pas été déclenché ni vérifié pendant ces travaux locaux.
- **Hors périmètre.** Les travaux post-M1 et la vérification d’une connexion à un fournisseur d’identité externe restent distincts de l’acceptation M1 locale. Les métadonnées JWT synthétiques permettent de vérifier le traitement du jeton par l’API, pas la découverte ou la connexion auprès d’un fournisseur externe.

## 5. Vérifications et commandes

### Vérifications réellement passées

- `dotnet build Tms.sln` et `dotnet build tests/Tms.BranchAccess.Checks --configuration Release` : succès, sans avertissement ni erreur, y compris après les corrections ciblées.
- `npm run build` et `npm run lint`, exécutés dans `src/web` : succès. `git diff --check` : succès lors des deux passes de vérification.
- Sur **une instance PostgreSQL 17 réellement jetable**, les migrations et données fictives ont été chargées avec `psql -X -h 127.0.0.1 -p 55440 -U tms_owner -d tms_m1_fixture -v ON_ERROR_STOP=1 -v runtime_role=tms_runtime -f docs/fixtures/m1-branch-access.sql`, après création de la base vide et du rôle d’exécution dans cette instance. Le binaire Release, compilé sous Windows puis exécuté avec le runtime Linux dans WSL sous la forme `dotnet tests/Tms.BranchAccess.Checks/bin/Release/net10.0/Tms.BranchAccess.Checks.dll`, a produit **70 contrôles réussis**, code `0`. Les deux variables `TMS_BRANCH_FIXTURE_CONNECTION` et `TMS_BRANCH_RUNTIME_CONNECTION` désignaient cette seule fixture. L’instance a été arrêtée. La suite réelle n’a pas été relancée lors des retouches ultérieures limitées à l’affichage, aux imports et au lanceur.
- Parcours Edge bout en bout avec le harnais temporaire existant : l’API de test utilisait cette fixture et le frontend était lancé avec `npm run dev -- --host 127.0.0.1 --port 5173 --strictPort`. La commande `node` sur le script temporaire `walkthrough.cjs` a confirmé le parcours Admin → Opérateur jusqu’à la validation sans Notify Party. Les serveurs de test ont été arrêtés. Le harnais n’est pas versionné dans le dépôt.
- `dotnet nuget why Tms.sln Microsoft.Bcl.Cryptography` : résolution `10.0.16` confirmée. L’essai témoin `dotnet restore Tms.sln --force-evaluate -p:CentralPackageTransitivePinningEnabled=false` a donné l’échec attendu `NU1903` sur `10.0.2`. Le build suivant, avec l’épinglage et l’audit actifs, a rétabli une restauration réussie.

### Vérifications simulées ou partielles

- `bash -n tests/Tms.BranchAccess.Checks/run.sh`, via WSL : syntaxe valide. Un lancement sur le `PATH` disponible s’est arrêté avant le démarrage de PostgreSQL avec `Missing required command: dotnet`.
- Un harnais Bash temporaire (`check-runner-cleanup.sh`) a exécuté le lanceur avec `initdb`, `pg_ctl`, `psql` et `dotnet` **simulés**. Il a vérifié la neutralisation des paramètres libpq hérités, l’appel à l’arrêt et la suppression du répertoire temporaire, pour un succès (`0`), un échec de migration (`17`) et un échec de test (`23`). Ce résultat vérifie l’enchaînement du script, pas le démarrage réel du cluster par ce lanceur.
- La commande `node` sur le script temporaire `audit-actors.cjs` a vérifié dans Edge le frontend compilé, avec réponses d’API **simulées**. Les quatre types d’événements affichaient l’acteur ; le motif et la portée n’apparaissaient que lorsqu’ils étaient renseignés.

### Commandes de relance et limites

Depuis la racine, sur Linux, macOS ou WSL avec le SDK .NET et les outils PostgreSQL 17 (`initdb`, `pg_ctl`, `psql`) sur le `PATH`, sous un utilisateur non privilégié :

```bash
bash tests/Tms.BranchAccess.Checks/run.sh
```

Cette commande **n’a pas été exécutée de bout en bout avec PostgreSQL réel et le SDK** dans l’environnement local : les prérequis n’étaient pas tous disponibles sur le `PATH` de WSL. La suite réelle a été exécutée séparément comme indiqué plus haut. Le job CI existant utilise la commande ci-dessous après chargement de sa fixture neuve et configuration des deux connexions ; elle ne doit pas viser une base persistante :

```bash
dotnet run --project tests/Tms.BranchAccess.Checks --configuration Release
```

## 6. État Git à la rédaction

`HEAD` : `4c7240d5e34c7e785efa34b9ffc710a2ce5b9a41`, fusion locale de `main` dans `feature/m1-branch-access`. Git indiquait `ahead 2` **par rapport à la référence locale de suivi** `origin/feature/m1-branch-access` ; aucune comparaison en direct avec le serveur n’a été faite pour ce document. Les modifications ci-dessous ne sont pas dans `HEAD` et ne sont pas présentées comme publiées. L’index était vide de changements préparés. Aucun commit ni push n’a été fait lors de la relecture, des corrections ciblées ou de la rédaction.

État relevé juste avant l’ajout de ce journal :

```text
 M Directory.Packages.props
 M README.md
 M db/migrations/0003_m1_party_approval.sql
 M db/migrations/0004_m1_shipments.sql
 M docs/fixtures/m1-branch-access.sql
 M docs/m1-implementation-plan.md
 M docs/release-1-workflow.md
 M src/server/Tms.Api/PartyEndpoints.cs
 M src/server/Tms.Api/ShipmentEndpoints.cs
 M src/server/Tms.Infrastructure/Data/PartyApprovalStore.cs
 M src/server/Tms.Infrastructure/Data/RequestScope.cs
 M src/web/src/M1Workspace.css
 M src/web/src/M1Workspace.tsx
 M tests/Tms.BranchAccess.Checks/BranchHttpChecks.cs
 M tests/Tms.BranchAccess.Checks/Program.cs
?? diff.txt
?? tests/Tms.BranchAccess.Checks/run.sh
```

La rédaction ajoute uniquement `context/m1-branch-access-worklog.md` aux fichiers non suivis. Elle ne modifie ni le code, ni les migrations, ni les tests, ni la CI.

## État et prochaines étapes

1. Relire le diff local, en ouvrant séparément `run.sh` puisqu’il est non suivi et n’apparaît pas dans `git diff`. Choisir les fichiers à intégrer explicitement ; `diff.txt` n’est pas nécessaire à la livraison M1.
2. Relancer `bash tests/Tms.BranchAccess.Checks/run.sh` avec les prérequis complets. Constater avec PostgreSQL réel le code de sortie et le nettoyage du cluster ; les simulations ne remplacent pas cette vérification.
3. Après la revue locale et une publication autorisée, vérifier le résultat du job CI `m1-integration` sur la révision à intégrer. La connexion à un fournisseur d’identité externe reste un contrôle distinct si elle est utilisée pour la démonstration.
