# Airfreight TMS web client

React + TypeScript single-page client, built with Vite. The overview page is still a development shell, but its Shipments section (`M1Workspace`) runs the M1 workflow against the real API: consignee requests and approvals, shipment drafts, validation, and audit history.

The development workspace accepts a tenant ID, branch ID, and API access token entered manually. Opening `/?review=1` while the local review launcher runs (`bash tests/Tms.BranchAccess.Checks/run.sh --review`) offers synthetic demo sessions instead. Hosted sign-in is not wired yet. The API enforces every permission; hidden or disabled controls in this client are not an authorization boundary.

From this directory:

```sh
npm ci
npm run dev
npm run build
npm run lint
```

In development, Vite proxies `/api` to the API at `http://127.0.0.1:5080`. See the repository root `README.md` for the full local development workflow and the M1 browser walkthrough.
