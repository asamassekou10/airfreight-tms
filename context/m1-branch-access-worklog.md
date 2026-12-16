# Journal de travail — M1 : accès par branche et validation d’expédition

- Auteur : `abdelkader05`
- Dernière mise à jour : `2026-12-16` (`Europe/Paris`)
- Branche : `feature/m1-branch-access`
- HEAD publié : `bcee1ccaef8ce857d28a2d0b39e5c621a6361bf3` — *Package the local M1 logistics review build*
- PR : [#14](https://github.com/asamassekou10/airfreight-tms/pull/14) (brouillon, `main` ← `feature/m1-branch-access`)
- Objet : donner aux LLM et aux développeurs l’état **actuel** de la tranche M1, sans relire les échanges précédents.

## 1. État actuel (source de vérité)

La branche est **12 commits devant** `origin/main` (code M1 sur `bcee1cc`), plus le commit documentaire du 2026-12-16 qui aligne `TMS_BUILD_PLAN.md`, `docs/m1-implementation-plan.md`, `src/web/README.md` et ce journal.

| Élément | Statut |
| --- | --- |
| PR #14 | Ouverte en **draft**, fusionnable (`mergeable_state: clean`) |
| Commentaires / reviews GitHub sur #14 | Aucun |
| CI sur `bcee1cc` | Succès : `.NET build`, `Web build`, `M1 API and PostgreSQL checks` |
| Périmètre livré dans la branche | Workflow M1 complet jusqu’à Draft → Validated (pas seulement le lookup de branche) |

### Ce que contient réellement la PR #14

Titre et description GitHub mis à jour le 2026-12-16 : *Deliver M1 secure shipment draft workflow*. Le contenu livré couvre :

1. Authentification bearer + résolution d’adhésion active (`iss` / `sub`)
2. Accès tenant / branche, rôles cumulatifs, permissions
3. Migrations PostgreSQL + RLS (rôles owner vs runtime)
4. Seed catalogues (#10) : aéroports, pays, Incoterms
5. Demandes / décisions destinataire (#4 sous-ensemble M1)
6. Brouillons d’expédition et validation (#5)
7. Audit opérationnel atomique
8. Fixture synthétique, suite `Tms.BranchAccess.Checks`, job CI `m1-integration`
9. Lanceur de revue locale `bash tests/Tms.BranchAccess.Checks/run.sh --review`
10. Écran web `M1Workspace` branché sur l’API réelle

### Limites encore ouvertes (pas des régressions)

- Connexion réelle au fournisseur d’identité de développement et flux de sign-in hébergé : **non vérifiés** ; les checks utilisent des métadonnées de jeton synthétiques.
- Sign-in hébergé / MSAL côté web : **pas câblé**.
- Issue #4 reste ouverte pour le master data complet : adresses, contacts, détection de doublons, archivage. M1 livre seulement le chemin « destinataire manquant → demande → décision ».
- Issue #2 (partenaire e-AWB) : en parallèle, hors démo shipment.
- Après M1 : booking, AWB, consolidation, livraison, finance.

## 2. Décisions métier confirmées

M1 couvre le transport aérien et s’arrête à **Brouillon → Validée** pour une expédition simple. Un brouillon peut être enregistré incomplet. Pour le valider : client et expéditeur (texte M1), destinataire approuvé et utilisable dans le périmètre, aéroports distincts, pièces et poids brut positifs finis, description, Incoterm avec lieu nommé. **Notify Party facultatif**. Un refus de validation ne change ni l’état, ni la version, ni l’audit.

Rôles cumulatifs = union des permissions, limitée au tenant et aux branches autorisées. `all_branches` inclut les branches actives créées ensuite. L’identité vient du jeton ; les IDs d’URL ne prouvent aucun accès. API + RLS PostgreSQL. Le rôle runtime n’est ni propriétaire des tables ni `BYPASSRLS`.

Demande destinataire : un autre Manager ou un Admin avec accès à la branche décide ; pas d’auto-approbation. À l’approbation : motif + `branch` ou `tenant`. Rejet : motif seul. Audit M1 : `party.requested`, `party.approved` / `party.rejected`, `shipment.validated`.

Références : `docs/release-1-workflow.md`, `docs/m1-implementation-plan.md`, `README.md`, `TMS_BUILD_PLAN.md`.

## 3. Milestone GitHub et issues

Milestone **M1: Secure shipment draft vertical slice** :

- Texte du milestone (aligné le 2026-12-16) : issues **#1, #3, #4, #5, et #10**
- **#10** = catalogues aéroports / pays / Incoterms requis pour valider une expédition
- #1 est **fermée** (workflow documenté via PR #6)
- #2 est **ouverte**, hors milestone M1 (parallèle e-AWB)
- #3, #4, #5, #10 : encore **ouvertes** côté GitHub alors que la branche PR #14 porte l’implémentation ; fermeture après review/merge et critères « Done when » vérifiés

Cohérence #4 : l’issue décrit le résultat master-data complet. Ce n’est pas une doc obsolète. `docs/release-1-workflow.md` précise que **M1** ne couvre que les demandes de destinataire manquant ; le reste de #4 continue après la tranche verticale.

## 4. Fichiers clés (carte rapide)

| Zone | Chemins |
| --- | --- |
| Migrations | `db/migrations/0001_branch_access.sql` … `0004_m1_shipments.sql` |
| Fixture | `docs/fixtures/m1-branch-access.sql` |
| API | `src/server/Tms.Api/PartyEndpoints.cs`, `ShipmentEndpoints.cs`, `Program.cs` |
| Persistance | `RequestScope.cs`, `PartyApprovalStore.cs`, stores shipment |
| Web | `src/web/src/M1Workspace.tsx` |
| Checks | `tests/Tms.BranchAccess.Checks/` + `run.sh` |
| CI | `.github/workflows/ci.yml` (`m1-integration`) |
| Revue 1 jour | `docs/one-day-mvp-review.md` |

## 5. Commandes de vérification

```bash
dotnet build Tms.sln
cd src/web && npm run build && npm run lint

# Linux / macOS / WSL — cluster PostgreSQL jetable + suite
bash tests/Tms.BranchAccess.Checks/run.sh

# Même setup + UI de revue locale
bash tests/Tms.BranchAccess.Checks/run.sh --review
# puis http://127.0.0.1:5188/?review=1
```

CI distant sur le HEAD actuel : **vert** (14 déc. 2026).

## 6. Prochaines étapes recommandées

1. Demander une review teammate ; **ne plus empiler** de nouvelles tranches dans la même PR — tranches suivantes = PRs séparées.
2. Vérifier le sign-in IdP de développement si la démo utilise un vrai fournisseur (distinct des checks synthétiques).
3. Après merge : décider la fermeture ou le suivi de #3 / #5 / #10, et laisser #4 ouverte pour adresses, contacts, doublons et archivage.
4. Continuer #2 en parallèle, hors démo shipment.

## 7. Historique (ne plus traiter comme statut courant)

Les sections détaillées de relecture du 2026-12-12 (diff local non publié, `ahead 2`, fichiers `M` / `??`) décrivaient un **état intermédiaire**. Ce travail a été intégré et publié : HEAD actuel `bcee1cc`, branche à jour avec `origin`, CI verte. Ne pas reprendre l’ancien listing Git comme état du dépôt.
