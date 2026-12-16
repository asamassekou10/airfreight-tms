# One-day logistics MVP review

Ship the M1 shipment workflow from draft PR #14 as a review build for the logistics cofounder. Use synthetic data. The reviewer should be able to request a consignee as an operator, approve it as a manager, correct and validate a straight shipment, and inspect the audit trail. Freeze the scope at Validated. Quoting, AWB issuance, booking, partner exchange, and billing stay in the backlog.

| Owner | Model | Assignment |
| --- | --- | --- |
| Backend release engineer | GPT-6.3 Astra | Review the candidate commit and rerun migrations on disposable PostgreSQL with separate owner and runtime roles. Check authorization, stale edits, and transactional audit writes. Fix defects that block the review or violate isolation. |
| Logistics experience engineer | GPT-6.1 Terra | Walk the real browser flow as operator and manager. Fix blocking form, error, or role-switching issues and write a short reviewer script with clear expected outcomes. |
| Release engineer | GPT-6.2 Sol | Package a repeatable review environment from the candidate commit. Use the configured development identity provider and private access if available. Prepare a local review build and guided screen share in parallel. Record the commit, startup steps, and checks. |
| Decision maker | Lead agent | Freeze scope, coordinate edits and integration, resolve blockers, verify the final build, and decide which delivery channel is ready. |

## Schedule from kickoff

1. **First hour:** Pin the candidate commit, confirm CI, and verify clean database setup. Establish whether the private remote environment and reviewer identities are usable.
2. **Hours 1–4:** Work the three tracks in parallel. Build the repeatable local path immediately. If using a synthetic identity harness, bind it to loopback, keep it out of production, and use the real API and restricted database login.
3. **Hours 4–6:** Run the complete browser rehearsal on the integrated candidate. Fix only issues that prevent review, corrupt data, or break access control.
4. **Hours 6–8:** Rerun checks on the final commit and deliver the review build, walkthrough, and known limitations. If private remote access or external identity is unavailable, use the working local build in a live guided review.

## Release gates

- A fresh fixture starts from the documented commands and CI passes on the exact review commit.
- The operator submits a synthetic consignee. A different manager approves it with a reason and chooses branch visibility. The operator can find the approved consignee in the assigned branch.
- The operator saves an ORD to FRA draft containing the required fields except gross weight. Validation shows the missing field. After saving 24 kg, validation succeeds.
- The manager can see request, approval, and validation events. An unauthorized role cannot approve. A user outside the assigned branch or tenant cannot see the shipment.
- The reviewer receives a working private entry point or a confirmed local walkthrough. Record whether external identity or synthetic identity was used. A local review build does not establish hosted sign-in readiness.

Ask the reviewer where the flow diverges from real operations, which fields are missing or mistimed, and which single capability they need next before trying this on a real file.
