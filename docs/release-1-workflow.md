# Release 1 workflow and permissions

M1 decisions recorded on 2026-12-08. M1 is the approved first slice. Transitions and paths beyond draft validation remain proposals pending operations and engineering review. See [issue #1](https://github.com/asamassekou10/airfreight-tms/issues/1).

## Shipment lifecycle

M1 covers creating a Draft and validating it. Booking, transit, arrival, delivery, cancellation, consolidation, and AWB rules below are post-M1 proposals and are not implementation approval. The Notify Party is optional in M1.

| From | To | Who | Conditions |
| --- | --- | --- | --- |
| None | Draft | Operator, Manager | Active branch in the user's tenant. Allow incomplete drafts. |
| Draft | Validated | Operator, Manager | Required parties are approved and eligible. Route, cargo, and required commercial fields pass validation. Return field errors and retain Draft on failure. |
| Validated | Draft | Operator, Manager | Reopen before booking to change validated details. Require validation again. |
| Validated | Booked | Operator, Manager | Record a confirmed booking reference. For a consolidation, use the shared booking. |
| Booked | In transit | Operator, Manager | Record departure for the applicable air movement. |
| In transit | Arrived | Operator, Manager | Record arrival at the final airport. |
| Arrived | Delivered | Operator, Manager | Record delivery or approved handover evidence. |
| Draft, Validated, Booked | Cancelled | Manager | Require a reason. If booked, reconcile the booking and any issued AWB before completing cancellation. |

Statuses describe the shipment. Milestones are timestamped events with a source and may be recorded per leg. Duplicate events must not advance state twice. Late or conflicting events should be flagged without moving the shipment backward automatically. Confirm exception handling for partial movements, rebooking, and cancellation after departure with operations.

## Straight and consolidated paths

- **Straight:** Create and validate a shipment, confirm booking, then issue the applicable master AWB. Record departure, arrival, and delivery. Finance records costs, revenue, and invoice status separately from shipment status.
- **Consolidated:** Validate each house shipment, group eligible houses under one consolidation and master AWB, and confirm the shared booking. Each house has its own house AWB. Shared flight milestones may apply to multiple houses, while delivery and billing are tracked per house. Confirm grouping rules, issuance order, and when membership becomes locked.
- **AWB lifecycle proposal:** Draft → Issued → Superseded or Voided. Issuance requires validated data, an eligible booking, and number allocation. Corrections create a new issued version and preserve the prior version. Voiding requires a reason and retains history. Partner send, acceptance, and rejection are recorded separately from document state. Confirm which edits require revalidation or partner resubmission.

## Proposed permissions

All grants apply within the user's tenant and authorized branches where the resource has branch scope. The API derives scope from active membership and denies actions without an explicit grant. Tenant administration and operational authority are separate grants.

A user may hold multiple roles at once. Effective permissions are the union of the user's role grants, still limited by tenant and branch scope. Holding multiple roles does not permit a user to approve their own party request.

| Action | Admin | Manager | Operator | Finance |
| --- | --- | --- | --- | --- |
| Manage tenant memberships and branch access | Yes | — | — | — |
| Read approved party data and shipments | — | Yes | Yes | Shipment details needed for billing |
| Request new or changed party data | — | Yes | Yes | — |
| Approve or reject a party request | Yes | Yes | — | — |
| Archive approved party data | — | Yes | — | — |
| Create, edit, validate, or reopen drafts | — | Yes | Yes | — |
| Record booking and operational milestones | — | Yes | Yes | — |
| Cancel shipment or issue, correct, or void AWB | — | Yes | — | — |
| View cost, revenue, and margin | — | — | — | Yes |
| Record costs, revenue, and invoice status | — | — | — | Yes |
| View audit history | Membership and branch administration | Operations in scope | — | — |

Only Finance may view costs, revenue, or margin. Admin and Manager may approve or reject party requests. The requester cannot approve their own request, even if they also hold the Manager role; another Manager or an Admin must make the decision.

At approval time, the approving Manager or Admin must choose one of these scopes:

- **Branch-scoped:** the party is usable only in the approving branch.
- **Tenant-wide:** the party is usable by authorized branches throughout the tenant.

The API must enforce the selected scope on reads, writes, search, and shipment validation. An all-branch grant includes branches created in the future. A branch-scoped grant with no eligible branches provides no branch access. Admin grant authority, manager delegation, and whether a Manager may perform tenant-wide administrative actions beyond this party approval choice remain to be confirmed.

## M1 acceptance walkthrough

1. An operator finds that the consignee is missing and submits a party request. The pending record cannot be selected for shipment validation.
2. The operator cannot approve the request, even if the same user also holds the Manager role. The request remains pending.
3. A different authorized Manager or an Admin approves or rejects the request with a reason and chooses branch-scoped or tenant-wide visibility. The decision and its scope are recorded in the audit history.
4. An approved, active party within the shipment's authorized scope becomes selectable. Rejected, archived, or out-of-scope records cannot be selected for new shipments.
5. The operator creates a straight shipment draft. Validation reports missing required data without changing state. After correcting the draft, validation advances it to Validated.
6. Unauthorized roles and users outside the tenant or branch scope cannot read or change the shipment. Inaccessible records are not disclosed through list results or error messages.

M1 ends at draft validation. Booking, consolidation, AWB issuance, partner exchange, delivery, and finance follow in later slices. Native desktop, customs filing, and general ledger are outside Release 1.

## Concrete M1 review scenario

Use synthetic data throughout. Demo Forwarding has two branches, Chicago and Dallas. A Chicago operator and a Chicago manager each have access only to Chicago. Another forwarding company has its own operator and manager. The sample shipment is a straight shipment from ORD to FRA with two cartons of printed brochures at 24 kg total gross weight.

| Step | Action | Expected result |
| --- | --- | --- |
| 1 | The Chicago operator requests the missing consignee, Demo Receiving GmbH. | The request is pending and the consignee is unavailable for shipment validation. |
| 2 | The requester attempts to approve the request, including while acting with both Operator and Manager roles. | The API denies self-approval and the request remains pending. |
| 3 | A different Chicago Manager or an authorized Admin approves the request with a reason and selects branch-scoped or tenant-wide visibility. | The decision, reason, approver, and selected scope are recorded in the audit history. The approved consignee is selectable only within that scope. |
| 4 | The Chicago operator saves a draft with the approved consignee but leaves gross weight blank, then submits it for validation. | The draft saves. Validation identifies the missing gross weight and the shipment remains Draft. |
| 5 | The operator adds 24 kg and supplies all other required fields, then submits again. | The shipment advances to Validated and the transition is recorded in the audit history. A Notify Party is not required for M1. |
| 6 | A Dallas-only user or a user from the other tenant attempts to read or validate the Chicago shipment. | The API denies access, exposes no shipment data, and leaves the record unchanged. |

### Decisions recorded for M1

| Topic | Decision |
| --- | --- |
| M1 scope | M1 ends when a straight-shipment draft is validated. Booking, AWB, consolidation, delivery, and finance are later slices. |
| Required fields | Customer, shipper, consignee, origin and destination airports, piece count, gross weight, goods description, and Incoterm with named place. |
| Notify Party | Optional in M1. |
| Party approval | An operator may request a new or changed party. A different Manager or an Admin must approve or reject with a reason. The requester cannot approve their own request, even when holding both Operator and Manager roles. |
| Party visibility | At approval time, the Manager or Admin chooses branch-scoped or tenant-wide visibility. The API enforces that scope. |
| Role combinations | A user may hold multiple roles simultaneously; effective permissions are the union of those grants within the user's tenant and branch scope. |
| Financial visibility | Only Finance may view cost, revenue, and margin. |
| All-branch access | An all-branch grant includes branches created in the future. |
| Audit access | Admin may view membership and branch administration history. Manager may view operations history within their authorized scope. Operator and Finance have no audit-history access under the current matrix. |

## Implementation criteria for the shipment draft

These criteria elaborate [issue #5](https://github.com/asamassekou10/airfreight-tms/issues/5). M1 required fields are confirmed above; Notify Party is optional. Role grants remain tenant- and branch-scoped.

| Case | Expected API behavior |
| --- | --- |
| Save an incomplete draft | Persist supplied fields and keep the shipment in Draft. Reject malformed values and invalid references during the save. |
| Validate an incomplete draft | Return field-level errors and leave the state and version unchanged. |
| Validate with an ineligible party | Reject validation if a selected party is missing, unapproved, archived, outside the tenant or approved visibility scope, or lacks the required role. Apply the same checks when validating a previously saved reference. |
| Validate a complete draft | Persist the Validated state and its audit event in one transaction. The event records actor, shipment, branch, timestamp, and the state transition. |
| Save or validate an outdated version | Reject the request as a conflict. Preserve the current data and let the client reload before retrying. |
| List, read, edit, or validate outside authorized scope | Apply tenant and branch scope to each operation. Exclude inaccessible rows from lists and avoid disclosing record details through errors. |

For the first demonstration, show only the actions needed to find approved parties, save a draft, correct validation errors, and confirm the resulting status and audit record. Use the authorization foundation from issue #3 and approved party records from issue #4.

## Implementation criteria for party approval

These proposed criteria elaborate [issue #4](https://github.com/asamassekou10/airfreight-tms/issues/4). The first demonstration covers a request for a missing consignee.

| Case | Expected API behavior |
| --- | --- |
| Submit a new or changed party request | Save a Pending request with its requester and scope. A pending change does not alter an existing approved party. |
| Review potential duplicates | Surface eligible matches within the reviewer's authorized scope. Allow the reviewer to use an eligible existing party or approve a new one with a reason. Avoid treating name similarity alone as proof of duplication. |
| Approve a pending request | Verify that the approver is a different authorized Manager or an Admin. Reject self-approval even if the requester also holds the Manager role. Save the decision, reason, selected branch or tenant scope, resulting party reference, and audit event in one transaction. Only an active party with the required role becomes selectable within the approved scope. |
| Reject a pending request | Verify the approver is a different authorized Manager or an Admin. Record the reviewer and reason in the decision and audit history. Leave existing party records untouched. |
| Two reviewers decide the same request | Accept only one decision. Return a conflict to the second reviewer and preserve the first decision and its effects. |
| Archive an approved party | Remove it from new selections and reject it on subsequent draft validation. Preserve historical references and issued document snapshots. |
| Access a request or party outside authorized scope | Exclude it from search and reject direct reads and writes without exposing record details. |

Request state and party eligibility are separate. Proposed request states are Pending, Approved, and Rejected. At approval, a Manager or Admin selects branch-scoped or tenant-wide visibility, and the API enforces that choice. Approval and archive operations depend on the authorization foundation in issue #3.

## Review before implementation

- M1 workflow decisions and required fields are recorded above.
- Operations review remains open for post-M1 booking and AWB ordering, cancellation, milestone evidence, consolidation rules, and billing per house versus per consolidation.
- Both developers should align the permission matrix and branch scope with the tenancy design in issue #3 before implementing the remaining post-M1 workflow.
