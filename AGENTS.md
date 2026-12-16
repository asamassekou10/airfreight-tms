# Repository guidance

- Follow `TMS_BUILD_PLAN.md`; the product is an airfreight-forwarding TMS, not a truck-fleet dispatch product.
- Keep the backend a modular monolith. Modules own their business rules and persistence writes; do not create microservices without a documented architecture decision.
- The API is the authorization boundary. Do not rely on hidden controls in the web or desktop clients.
- Every tenant-owned read, write, file, background job, and integration callback must be tenant-scoped. Fail closed when tenant context is missing.
- Never use production or customer data in local development. Do not commit credentials, tokens, personal data, or raw partner payloads.
- Keep issued AWB documents immutable. Corrections create a new version and an audit trail.
- Keep business transactions in PostgreSQL. Use an outbox for durable integration work; consumers must be idempotent.
- Prefer small vertical slices with domain behavior and acceptance criteria. Avoid adding Redis, PostGIS, microservices, or AI without measured requirements and a recorded decision.
- Run `dotnet build Tms.sln` and `npm run build` from `src/web` before proposing a code change as complete. Add focused tests with business behavior as implementation begins.


## Règles de travail de l'agent (obligatoires)

### Git
- Ne jamais faire `git commit`, `git push`, `git rebase`, `git reset`, `git merge` ni `git checkout` de branche sans demande explicite de l'utilisateur dans le message courant.
- Ne jamais pousser sur `main`. Ne jamais utiliser `--force`.
- Modifier les fichiers en local, puis s'arrêter et lister ce qui a changé (`git status` / `git diff --stat`). C'est l'utilisateur qui décide du commit.
- Une autorisation de commit ne vaut pas autorisation de push : demander séparément.

### Périmètre
- Faire uniquement ce qui est demandé. Pas de refactor, de nettoyage ni de nouveau scope « en bonus ».
- La PR #14 est gelée : aucun nouveau scope dedans. Toute nouvelle tranche passe par une autre branche et une autre PR, sur demande.
- Ne pas modifier les migrations déjà publiées (`db/migrations/0001` à `0004`) : créer une nouvelle migration si besoin.
- Ne pas modifier les fichiers de CI, `global.json` ni `Directory.Packages.props` sans demande.

### Avant de dire « terminé »
- Lancer `dotnet build Tms.sln` et, si le web a changé, `npm run build` dans `src/web`.
- Si des tests ont été touchés, lancer `bash tests/Tms.BranchAccess.Checks/run.sh`.
- Annoncer clairement ce qui a été exécuté, ce qui ne l'a pas été, et pourquoi.

### Quand l'agent a un doute
- Poser une question courte plutôt que deviner.
- Si l'agent a fait une action non demandée, il le dit tout de suite et propose comment l'annuler, sans le faire lui-même.
