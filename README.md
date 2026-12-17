# Airfreight TMS

Multi-tenant airfreight-forwarding TMS. The product and architecture decisions are in [TMS_BUILD_PLAN.md](TMS_BUILD_PLAN.md).

## Current goal

Run the French-first pilot with two people at a freight forwarding company. The operator prepares a CDG–JFK export. A different person approves the consignee. After signing back in, the operator should find the customer, shipment, documents and manually recorded milestones intact.

## Start the persistent pilot on a new Mac

Use a regular user account. Install Git, .NET 10, Node.js 22.12+, npm, PostgreSQL server and client tools, Python 3, zip and unzip. No Docker, Azure account or tunnel is needed for local testing. On Homebrew, add the keg-only tools to the current shell after installing them.

```sh
brew install dotnet@10 node@24 postgresql@17 python
export PATH="$(brew --prefix dotnet@10)/libexec:$(brew --prefix node@24)/bin:$(brew --prefix postgresql@17)/bin:$PATH"
git clone https://github.com/asamassekou10/airfreight-tms.git
cd airfreight-tms
npm --prefix src/web ci
bash deploy/local-pilot.sh --build
```

Until the Phase 1 PR merges, run `git switch --track origin/codex/phase-one-pilot` immediately after entering the cloned directory. Use a separate branch from the accepted base for follow-up work.

1. Open [the pilot](http://127.0.0.1:5198/#m1). Find the three private key files in `~/Library/Application Support/AirfreightPilot/`. Each installation creates its own accounts and empty database.
2. Use the contents of `Acces-1.txt` as your personal key. Create a fictional company and Roissy branch. Under **Équipe et agences**, generate an operator invitation.
3. In another browser profile sign in with `Acces-2.txt`. Select **J’ai un code d’invitation** and enter the invitation from step 2. The personal key signs you in. The invitation grants membership.
4. Follow the [acceptance walkthrough](deploy/pilot.md#pilot-acceptance). Use fictional data only. Never paste keys, invitations or customer data into GitHub.

Stop the API with Ctrl+C. Re-run `bash deploy/local-pilot.sh` for the cached build or add `--build` after code changes. The private PostgreSQL cluster continues running. To stop it after the API exits, use `pg_ctl -D "$HOME/Library/Application Support/AirfreightPilot/data" -m fast -w stop`. The launcher starts it again on the next run. Do not remove the data directory to fix a migration failure.

See the [architecture and handoff](docs/decisions/0002-pilot.md) and [deployment guide](deploy/pilot.md). The Docker setup below is for direct API development and uses a different database.

## Repository layout

```text
docs/                         Architecture decisions and team workflow
src/server/Tms.Api/           ASP.NET Core API
src/server/Tms.Application/   Use cases and application contracts
src/server/Tms.Domain/        Domain model and rules
src/server/Tms.Infrastructure/Database and external service adapters
src/server/Tms.Worker/        Background integration processing
src/web/                      React + TypeScript web client
```

The backend is a modular monolith. Keep domain modules in the same deployable API until a measured business or scaling need justifies a service boundary. The optional Windows client is planned as a later WPF client of the same API.

## Prerequisites

- .NET 10 SDK
- Node.js 22.12 or later with npm
- Docker Desktop or another Docker Engine with Compose

On macOS with Homebrew, install the .NET 10 SDK with `brew install dotnet@10`. Homebrew installs it as a keg-only formula. Add its `libexec` directory to your shell PATH as shown by `brew info dotnet@10`, then verify `dotnet --version` reports a 10.0 SDK.

## Start local development

From the repository root:

1. Start PostgreSQL:

   ```sh
   docker compose up -d postgres
   ```

2. Restore and build the backend:

   ```sh
   dotnet restore Tms.sln
   dotnet build Tms.sln --no-restore
   ```

3. Start the API in one terminal. The connection string below is for the local Docker database only:

   ```sh
   ConnectionStrings__Tms='Host=localhost;Port=5432;Database=tms_dev;Username=tms_dev;Password=tms_dev_only' \
     dotnet run --project src/server/Tms.Api --urls http://localhost:5080
   ```

   OpenAPI is available at `http://localhost:5080/openapi/v1.json` in Development. Liveness and database readiness are at `/health/live` and `/health/ready`.

4. Install and run the web client in another terminal:

   ```sh
   cd src/web
   npm ci
   npm run dev
   ```

   The Vite development server runs at `http://localhost:5173`.

5. The worker is scaffolded but has no message consumers yet. Start it when working on background processing:

   ```sh
   dotnet run --project src/server/Tms.Worker
   ```

## API access and isolation

The issue #3 branch lookup is available at `GET /api/tenants/{tenantId}/branches/{branchId}` when both `Authentication__Authority` (the HTTPS identity provider authority) and `Authentication__Audience` (the API audience) are configured. Use an API access token. Apply the checked-in migrations to provision the required PostgreSQL tables, then use active memberships matching the tenant and branch being requested.

An active membership can read an active branch in its tenant through an explicit assignment or the membership's `all_branches` flag. The endpoint returns 401 for unauthenticated requests and 404 for inaccessible or absent branches. It treats `all_branches` as granting access to every active branch, including branches added later. A membership may hold several roles; their permissions are cumulative but remain limited by tenant and branch scope.

### Exercise the branch lookup locally

1. In a disposable PostgreSQL instance, create an empty `tms_m1_fixture` database and a separate login role named `tms_runtime` with no elevated privileges. As the schema owner, load [the synthetic fixture](docs/fixtures/m1-branch-access.sql) with `psql -d tms_m1_fixture -v runtime_role=tms_runtime -f docs/fixtures/m1-branch-access.sql`. Point `ConnectionStrings__Tms` at that database using the runtime login.
2. Configure the authority and audience of a development identity provider. In the fixture database, update the demo user's `identity_issuer` and `identity_subject` to match the `iss` and `sub` of a test user's API access token.
3. Call the branch endpoint with the test bearer token. Use the tenant and branch IDs from the fixture. Expect Chicago to return 200, Dallas to return 404 for the same tenant, and Frankfurt to return 404 even with its correct tenant ID. The configured endpoint should return 401 without a token.

### Run the M1 integration checks

From the repository root, run `bash tests/Tms.BranchAccess.Checks/run.sh` on Linux, macOS or WSL with the .NET SDK and PostgreSQL 17 tools (`initdb`, `pg_ctl`, `psql`) on `PATH`. Run as a regular user. The script starts a fresh, private PostgreSQL instance, applies the migrations and synthetic fixture, runs the checks, and removes the instance on exit. A failing migration or check exits nonzero.

The existing `m1-integration` CI job provides its own disposable PostgreSQL service and uses `dotnet run --project tests/Tms.BranchAccess.Checks --configuration Release`, with `TMS_BRANCH_FIXTURE_CONNECTION` and `TMS_BRANCH_RUNTIME_CONNECTION` pointing respectively to the fixture owner and the restricted runtime login. Use that command directly only with a fresh disposable fixture: the owner connection changes and inspects synthetic data to exercise edge cases. HTTP checks use the API's bearer handler and synthetic identity metadata; the manual steps above verify discovery and sign-in with a development identity provider.

For a database without demo data, apply the SQL files in [db/migrations](db/migrations) in numeric order as the schema owner, passing `-v runtime_role=<runtime-login>` to each `psql` invocation. The runtime login must have no membership in the owner role and no `BYPASSRLS` privilege. The API supplies verified identity and the requested tenant as transaction settings. PostgreSQL checks active membership and branch access before returning rows. Only the API should hold the runtime login.

The consignee approval slice uses the same branch route prefix. Operators and managers create requests with `POST /party-requests` and a JSON `name`. A different Manager or an Admin approves with a `reason` and `visibilityScope` of `branch` or `tenant`; rejection needs only a `reason`. Self-approval is denied even when the requester also holds the Manager role. `GET /consignees` returns branch-scoped parties for the active branch plus tenant-wide parties, and managers can read the latest in-scope operational events with `GET /audit-events`.

The pilot records manual milestones after validation. Automated airline tracking, booking integrations, AWB issuance and billing remain outside this release.

Never place real credentials, customer data, partner payloads, or production connection strings in the repository. Production secrets belong in Azure Key Vault and are supplied through managed identity and environment configuration.

The shipment API uses the same branch prefix. List or create drafts at `/shipments`, update them at `PUT /shipments/{id}`, and validate with `POST /shipments/{id}/validate`. Validation requires customer, shipper, an approved in-scope consignee, distinct origin and destination airports, piece count, gross weight, goods description, and an Incoterm with named place. Notify Party is optional in M1. Edits and validation require the current version from the preceding response.

### Run the M1 browser walkthrough

The workspace opens in French by default. Use **Langue → English** if you want to follow the English button names below. The browser remembers the selected language. Audit timestamps are displayed in the Europe/Paris time zone.

For the logistics review on the same computer, run `bash tests/Tms.BranchAccess.Checks/run.sh --review` from the repo root. It requires Node/npm in addition to .NET and the PostgreSQL command-line tools. Open [the local review workspace](http://127.0.0.1:5188/?review=1). Choose **Créer mon espace**, configure the sample company and branch, and open the dashboard. This disposable mode discards data on shutdown. The customer directory, attachments and milestones in this mode reset on reload.

1. Request a fictional consignee as the operator.
2. Select **Responsable** under **Simuler un autre accès**. Enter a reason and choose branch visibility before approving.
3. Return to **Opérateur** and create a CDG–JFK draft with two pieces of printed brochures and DAP 2020 with a named place. Save without weight, verify validation fails, then save 24 kg and validate again.
4. Check the audit history as manager. Choose **Autre agence** to verify that the shipment is absent.

The local review launcher uses synthetic identities. For a walkthrough with the development identity provider, use the setup below.

Start the API on port 5080 with the fixture runtime connection, authority, and audience. Update the fixture identities to match development API access tokens. Start Vite as above and open Shipments. Connect with the fixture tenant and Chicago branch IDs and the operator token. Request a consignee, switch to a different Manager or Admin token, approve it with branch or tenant visibility, then switch back to the operator. Save an ORD to FRA draft without gross weight and validate it to see the field error. Enter 24 kg, save all other required M1 fields, and validate again. Switch to the manager session and load audit history to see the approval and shipment validation.

The development workspace accepts an API token manually and holds it in memory until the session is switched or the page is reloaded. Vite proxies API requests to the local backend. Hosted sign-in and the deployment routing for the frontend remain separate setup work.

## Team workflow

- Branch from `main` using `feature/<short-name>` or `fix/<short-name>`.
- Keep pull requests focused and include workflow-level acceptance criteria.
- Require at least one teammate review before merging to `main` once branch protection is enabled on the hosted repository.
- Record architecture changes in `docs/decisions/` and update the build plan when a decision changes scope or security boundaries.
