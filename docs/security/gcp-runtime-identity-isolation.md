# GCP runtime identity isolation

The Firestore REST client resolves credentials by `VERCEL_ENV`.

## Production

Production keeps the existing variable names to avoid changing the live Treasury:
- `FIREBASE_PROJECT_ID` (or legacy `GCP_PROJECT_ID`)
- `GCP_WIF_AUDIENCE`
- optional `GCP_SERVICE_ACCOUNT_EMAIL`

## Preview

Preview is fail-closed and never falls back to production variables. Configure separate, non-production resources:
- `GCP_PREVIEW_PROJECT_ID`
- `GCP_PREVIEW_WIF_AUDIENCE`
- optional `GCP_PREVIEW_SERVICE_ACCOUNT_EMAIL`

The Preview project, WIF audience/provider and service account must be distinct from Production. IAM must grant the Preview federated principal access only to the Preview service account and Preview Firestore project. This code guard is defense-in-depth; it does not create or prove GCP IAM isolation.

## Development

Development requires:
- `FIREBASE_PROJECT_ID=demo-...`
- `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`

Remote WIF audience or service-account impersonation variables are rejected in Development. Emulator requests are sent directly to the configured emulator without Google credentials.

## Rollout checklist

1. Provision or identify a dedicated Preview GCP project.
2. Configure a separate WIF pool/provider with a restrictive Vercel subject condition for the Preview project/environment.
3. Create a Preview-only service account with least-privilege Firestore access.
4. Add the three Preview variables to the Vercel Preview target only; do not copy Production values.
5. Verify negative impersonation and Firestore access tests using GCP audit logs.
6. Keep Production variables unchanged.
7. Run Preview-only smoke tests before any production rollout.

Until steps 1–5 are independently evidenced, Preview is intentionally unable to use remote Firestore.
