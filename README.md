# Airfreight TMS

Multi-tenant airfreight-forwarding TMS. The product and architecture decisions are in [TMS_BUILD_PLAN.md](TMS_BUILD_PLAN.md).

## Current goal

The first milestone is a secure shipment-draft vertical slice: a manager approves party data, an authorized operator creates and validates a straight-shipment draft, tenant/branch permissions are enforced by the API, and the actions are auditable. Track progress in the GitHub milestone **M1: Secure shipment draft vertical slice**. The full product outcome and milestone exit criteria are in the build plan.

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

## Current scaffold status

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

This branch implements the M1 development slice: bearer-token authentication, tenant and branch enforcement, cumulative roles, scoped consignee approval, shipment drafts, validation, and operational audit events. It is still a development workflow, not a production-ready TMS: hosted sign-in, complete master-data modeling, partner integrations, booking, AWB, finance, and post-validation shipment states remain future work.

Never place real credentials, customer data, partner payloads, or production connection strings in the repository. Production secrets belong in Azure Key Vault and are supplied through managed identity and environment configuration.

The shipment API uses the same branch prefix. List or create drafts at `/shipments`, update them at `PUT /shipments/{id}`, and validate with `POST /shipments/{id}/validate`. Validation requires customer, shipper, an approved in-scope consignee, distinct origin and destination airports, piece count, gross weight, goods description, and an Incoterm with named place. Notify Party is optional in M1. Edits and validation require the current version from the preceding response.

### Run the M1 browser walkthrough

The workspace opens in French by default. Use **Langue → English** if you want to follow the English button names below. The browser remembers the selected language. Audit timestamps are displayed in the Europe/Paris time zone.

For the logistics review on the same computer, run `bash tests/Tms.BranchAccess.Checks/run.sh --review` from the repo root. It requires Node/npm in addition to .NET and the PostgreSQL command-line tools. Open [the local review workspace](http://127.0.0.1:5188/?review=1) and choose a demo session. The launcher uses transient signing keys, the real API, and a disposable PostgreSQL database. Keep the terminal running during the review. Press Ctrl+C to stop and discard the fixture.

1. As **Chicago operator**, request a fictional consignee.
2. Switch to **Chicago manager**, enter a reason, choose branch visibility, and approve the request.
3. Switch back to **Chicago operator**. Create a draft using the approved consignee, a fictional customer and shipper, ORD to FRA, two pieces of printed brochures, and DAP 2020 with a named place. Save without weight, validate to see the error, then enter 24 kg, save, and validate again.
4. As **Chicago manager**, load audit history and verify the request, approval, and shipment validation. Switch to **Dallas operator** and confirm the Chicago shipment is absent.

The local review launcher uses synthetic identities. For a walkthrough with the development identity provider, use the setup below.

Start the API on port 5080 with the fixture runtime connection, authority, and audience. Update the fixture identities to match development API access tokens. Start Vite as above and open Shipments. Connect with the fixture tenant and Chicago branch IDs and the operator token. Request a consignee, switch to a different Manager or Admin token, approve it with branch or tenant visibility, then switch back to the operator. Save an ORD to FRA draft without gross weight and validate it to see the field error. Enter 24 kg, save all other required M1 fields, and validate again. Switch to the manager session and load audit history to see the approval and shipment validation.

The development workspace accepts an API token manually and holds it in memory until the session is switched or the page is reloaded. Vite proxies API requests to the local backend. Hosted sign-in and the deployment routing for the frontend remain separate setup work.

## Team workflow

- Branch from `main` using `feature/<short-name>` or `fix/<short-name>`.
- Keep pull requests focused and include workflow-level acceptance criteria.
- Require at least one teammate review before merging to `main` once branch protection is enabled on the hosted repository.
- Record architecture changes in `docs/decisions/` and update the build plan when a decision changes scope or security boundaries.
