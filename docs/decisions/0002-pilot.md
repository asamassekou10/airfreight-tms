# 0002 — Separate local review, persistent pilot and hosted pilot

**Status** Proposed for Phase 1

## Context

The logistics reviewer needs to repeat a French export workflow across sessions. A developer also needs to test it independently without access to the founders’ accounts, machine or data.

## Decision

Keep one ASP.NET Core API and one React client. The pilot package serves both on the same origin. PostgreSQL owns operational state. Use the same authorization checks across modes.

| Mode | Identity | Storage and lifetime |
| --- | --- | --- |
| Disposable review on port 5188 | Synthetic sessions from the test host | Disposable PostgreSQL fixture and browser-only extras |
| LocalPilot on port 5198 | Per-installation access keys, four-hour signed sessions | Private PostgreSQL cluster including attachment bytes |
| Hosted pilot | Entra External ID, delegated API scope | PostgreSQL and private Azure blobs with tenant, branch, shipment and file IDs |

LocalPilot binds to loopback. The optional Cloudflare tunnel forwards HTTP traffic to the Mac. Stopping it removes remote access. The tunnel does not replicate records or keep the API online. Restarting the API invalidates existing local sessions. Keep the local cluster and account files together and isolated from production.

## Code map and boundaries

- `deploy/local-pilot.sh` creates the cluster, keys and restricted runtime role. `deploy/package-pilot.sh` publishes the web bundle with `VITE_PILOT=true` separately from the demo.
- `src/web/src/identity.ts` selects the configured identity provider. `Account.tsx` handles onboarding and team administration. `M1Workspace.tsx` loads an authorized branch and `ReviewTools.tsx` handles customers, attachments and events.
- `LocalPilot.cs` validates the access key. The API derives issuer and subject from the authenticated principal. Keys do not convey business roles.
- Migration 0005 adds the privileged `pilot_account` function for account discovery and provisioning. Review owner checks and one-use invitation redemption when changing it. The runtime role must never own the schema.
- `PilotEndpoints.cs` opens a transaction with verified identity and branch scope. RLS restricts the operational tables. `PilotFiles.cs` checks shipment visibility, stores immutable attachments and verifies download checksums.
- The existing party and shipment endpoints retain their separate authorization and validation rules. A requester cannot approve their own request.

## Consequences and responsibilities

Review with synthetic data only. A named HTTPS endpoint, real identity flows, storage scanning and restore tests are release gates. The UI lists up to 100 shipments. The directory supplies names copied into drafts. Manual milestones do not trigger airline messages.

| Owner | Next work |
| --- | --- |
| Abdelkader05 | [Isolation and revocation regression tests](https://github.com/asamassekou10/airfreight-tms/issues/16) first, then [CI dependency pinning](https://github.com/asamassekou10/airfreight-tms/issues/19) in a separate change |
| asamassekou10 | [French logistics walkthrough](https://github.com/asamassekou10/airfreight-tms/issues/17) and [hosted release verification](https://github.com/asamassekou10/airfreight-tms/issues/18) |

Before review, run `dotnet build Tms.sln`, `npm --prefix src/web run build`, `npm --prefix src/web run lint` and `bash tests/Tms.BranchAccess.Checks/run.sh`. The integration suite starts its own temporary database. Never point it at a persistent cluster.
