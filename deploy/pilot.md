# French pilot deployment

Use a dedicated hostname, Entra application registrations, database and private container. Never connect the anonymous review host or sample accounts to pilot resources.

## Database

Provision PostgreSQL in the target region with separate schema owner and runtime login roles. Use a dedicated database. The runtime login must be NOSUPERUSER NOBYPASSRLS with no owner membership or schema creation rights. Revoke CREATE on public from PUBLIC. Back up before migrating.

On an empty database apply 0001 through 0005 in order as owner. On an existing M1 database with 0001 through 0004 applied, run only 0005. Never load the demo fixture. Use an authenticated owner connection configured through libpq and the runtime role name for that database.

```sh
psql -X -v ON_ERROR_STOP=1 -v runtime_role=tms_runtime -f db/migrations/0005_pilot.sql
```

## Identity and storage

Set up Microsoft Entra External ID with a SPA registration, a separate API registration exposing a delegated scope, and a sign-up/sign-in user flow. Register the HTTPS origin with trailing slash as a SPA redirect and sign-out return URL. Grant the SPA the delegated API permission. Configure recovery and MFA in the identity provider. Test both using disposable identities before onboarding customers.

Create a private Azure Blob container with anonymous access disabled. Provide a short-lived HTTPS-only container SAS with read and create permissions for the API, via a protected secret reference. Rotate before expiry. No SAS or database credentials belong in the web build. The API uses private tenant/branch/shipment/file paths. PDF and JPEG/PNG attachments are immutable, limited to 5 MiB and served as downloads. File signatures and checksums do not scan for malware. Configure scanning and retention before accepting external documents. Review orphaned blobs if a storage write succeeds but a database commit fails.

## Host settings

Use one HTTPS origin with ASP.NET Core 10 serving the SPA and API. Restrict ingress to this origin. Set these server settings in the hosting platform.

| Setting | Value |
|---|---|
| ASPNETCORE_ENVIRONMENT | Production |
| Pilot__Enabled | true |
| Pilot__ClientId | SPA application ID |
| Pilot__Authority | Entra External ID authority for the SPA |
| Pilot__ApiScope | Full delegated scope URI for the SPA |
| Authentication__Authority | Tenant-specific API validation authority with v2 metadata |
| Authentication__Audience | API access token audience |
| Authentication__Scope | Delegated scope name in the scp claim |
| ConnectionStrings__Tms | Secret reference to the runtime PostgreSQL connection with TLS verification |
| Pilot__ContainerSas | Secret reference to the full container URL including SAS |
| AllowedHosts | Dedicated host name |

Build from the repo root using Node 22.12+ and .NET 10. Use a clean checkout or separate build directory so npm ci does not interfere with an active developer session.

```sh
npm --prefix src/web ci
bash deploy/package-pilot.sh
```

Deploy the printed zip to a configured Linux .NET 10 Azure App Service. The following example expects the target subscription and resource identifiers already selected and the application settings above provisioned.

```sh
az webapp deploy --resource-group "$GROUP" --name "$APP" --src-path "$PACKAGE" --type zip
```

Configure the custom hostname and domain verification records at the chosen DNS provider. Bind a valid TLS certificate, require HTTPS, and disable public access to any staging slot. Verify /health/live and /health/ready and inspect /api/client-settings for the three public fields only. The /review-session route must return 404. An unauthenticated POST to /api/account/list must return 401.

## Pilot acceptance

1. Sign up, create an enterprise with a CDG branch and add a Lyon branch.
2. Create an operator invitation and share the single-use code privately. It expires after 48 hours. A second authenticated user joins through the invitation screen. Verify an additional redemption fails.
3. The operator registers a fictional customer and requests a consignee. A different manager approves the request. The operator creates a CDG to JFK shipment and attaches a synthetic PDF, schedules departure in Paris local time, validates and confirms booking.
4. Sign out and back in. Verify customer, schedule, milestone history and exact file bytes. Verify the sibling branch cannot download the attachment. Remove the employee and verify the next protected read is denied.
5. Test the branded domain, Entra recovery and MFA, SAS rotation, backups and restore before sharing the URL. For application rollback redeploy the previous zip, leaving the additive schema intact.

The test suite uses synthetic JWTs and a disposable PostgreSQL database. Development stores file bytes in PostgreSQL when no container is configured. It does not exercise Azure availability, delegated consent, or DNS.

## Temporary Mac pilot

This is a separate synthetic-data service. Leave the anonymous review host on its own disposable database. For the temporary pilot, run `bash deploy/local-pilot.sh` from the repository. Add `--build` to refresh the hosted code after stopping the previous process. PostgreSQL uses a private socket in the current user's Application Support directory. This launcher initializes a fresh database once. Back up the data directory using PostgreSQL tools before applying later migrations.

In a second terminal run `cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:5198`. Use the printed HTTPS URL with `/#m1`. A new tunnel receives a new address. Keep both processes running and the Mac online. Stop the tunnel first when the review ends.

The launcher creates three private keys in `~/Library/Application Support/AirfreightPilot/Acces-{1,2,3}.txt`. Share only the intended recipient's file privately. These keys identify users. Company membership and roles are assigned separately through registration and invitation. No initial company is created automatically on a new machine. Sessions expire after four hours or an API restart. Reloading the page requires signing in again. The local pilot stores files in PostgreSQL. It is unsuitable for customer data.
