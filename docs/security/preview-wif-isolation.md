# ADR: Preview-only Workload Identity Federation and Firestore isolation

Status: proposed; not applied
Date: 2026-12-06
Scope: PR #107 / Treasury challenge persistence

## Evidence observed

- The application obtains a Vercel OIDC subject token with `getVercelOidcToken({ audience })`, exchanges it at Google STS, and optionally impersonates `GCP_SERVICE_ACCOUNT_EMAIL`.
- The Firestore project is selected by `FIREBASE_PROJECT_ID` (fallback: `GCP_PROJECT_ID`).
- The current Firestore client uses the same environment-variable names in every Vercel environment; the client does not itself enforce a Preview-vs-Production identity/project mapping.
- Vercel environment metadata (queried with decryption disabled) showed `GCP_WIF_AUDIENCE`, `GCP_SERVICE_ACCOUNT_EMAIL`, and `FIREBASE_PROJECT_ID` each targeted to Production, Preview, and Development. Values were not decrypted or copied.
- The Firestore Emulator is explicitly guarded to loopback and `demo-*` projects. The emulator config/rules are separate from production config/rules.
- GitHub Actions CI grants `contents: read`; the emulator suite uses `demo-gxeon`.

## Security conclusion

The Vercel configuration currently permits the same GCP federation audience, service-account identity, and Firestore project selector to be injected into Production, Preview, and Development. This is a configuration-level coupling, not proof that a Preview token is accepted by Google or that Preview can access production data. The actual Google Workload Identity Provider attribute conditions, IAM bindings, service-account roles, and Firestore project ownership were not available through the connected GitHub/Vercel read surfaces and remain unverified.

Do not claim environment isolation until the Google-side trust policy and effective permissions are independently inspected.

## Target design

1. **Separate GCP projects:** retain the existing production GCP project unchanged; create/use a dedicated non-production GCP project for Preview. Development should use Emulator or a separate non-production identity/project.
2. **Separate service accounts:** production runtime service account only in Production; a distinct Preview service account in Preview. Neither account receives Owner/Editor. Grant only the Firestore permissions required by the application and restrict resource scope as narrowly as supported.
3. **Separate WIF trust:** create/use distinct Workload Identity Federation providers or tightly scoped attribute conditions for Production and Preview. Bind each provider to only its corresponding service account. Conditions must constrain the Vercel issuer, audience, team/project identity, and deployment environment/branch claims using the exact claims verified from a real Vercel OIDC token. Do not guess claim names or copy a production audience into Preview.
4. **Environment-specific variables:** Production-only `GCP_WIF_AUDIENCE`, `GCP_SERVICE_ACCOUNT_EMAIL`, and `FIREBASE_PROJECT_ID`; Preview-only values point to the Preview provider, Preview service account, and Preview GCP project. Development uses Emulator or its own isolated values. Never use a single all-target variable for these three settings.
5. **Fail closed:** reject unknown `VERCEL_ENV` values and missing environment-specific settings. In production, reject Emulator configuration. In Preview, assert the resolved GCP project and service account are the Preview allowlisted values before token exchange. Do not silently fall back from Preview to production variables.
6. **No credential copying:** use Vercel OIDC and Google STS; do not create or upload service-account JSON keys, private keys, or copied production credentials.
7. **Data separation:** Preview Firestore database/project contains synthetic data only. No production data export, restore, or shared database. Keep emulator rules/config separate from deployable Firebase configuration.
8. **Auditability:** log non-secret environment identity metadata (environment, project ID, provider/resource identifier, service-account email where policy allows, request/correlation ID). Never log OIDC subject tokens, STS access tokens, signatures, challenge secrets, or full environment values.

## Required verification before implementation is enabled

### Google Cloud read-only inspection
- Identify the exact production project ID and project number.
- Inspect Workload Identity Pool and Provider issuer URI, allowed audiences, attribute mapping, and attribute condition.
- Inspect IAM policy bindings on the pool/provider and service accounts.
- Inspect service-account IAM roles and effective Firestore permissions.
- Verify whether Preview claims can impersonate the production service account. Expected result: denied.
- Verify whether Production claims can impersonate the Preview service account. Expected result: denied.
- Verify the Preview service account can access only the dedicated Preview Firestore project/database.
- Confirm no service-account key is required or present for this path.

### Vercel read-only inspection
- Confirm the project ID, team, production branch, and Preview branch.
- Inventory variable names and targets with decryption disabled.
- Confirm the three GCP variables have mutually exclusive targets after an approved change.
- Check custom environments and branch-specific Preview overrides for shadowing/duplicate values.

### Application and CI tests
- Unit-test environment resolver for Production, Preview, Development, and unknown/missing environment.
- Test that Preview configuration cannot resolve production project/service-account/audience.
- Test fail-closed behavior for missing or mismatched environment configuration.
- Test OIDC/STS exchange against a dedicated non-production provider only after cloud-side policy is reviewed.
- Test Firestore read/write with synthetic records in the Preview project.
- Assert no production project identifier is used in Preview logs or test fixtures.
- Keep emulator CI green; do not use CI success as proof of Google IAM correctness.

## Safe rollout sequence (requires separate operator approval)

1. Export/read and review current Google-side WIF/IAM configuration without changing it.
2. Provision the isolated Preview GCP project, pool/provider, service account, and Firestore only after explicit approval.
3. Add Preview-only Vercel variables using newly created non-production identifiers; do not alter Production values.
4. Add environment resolver and tests in a separate implementation PR.
5. Deploy only to Preview after approval and verify synthetic Firestore operations.
6. Independently verify negative cross-environment impersonation tests.
7. Keep Production unchanged until a separate reviewed change and explicit approval.

## Explicit non-actions in this change

- No Vercel environment variables were changed or decrypted.
- No Google Cloud resources, WIF providers, IAM bindings, service accounts, or Firestore databases were created or modified.
- No token was requested, exchanged, or logged.
- No signature, payment, merge, or deployment was performed.

## Acceptance criteria

- Preview and Production have distinct WIF trust boundaries, service accounts, and Firestore projects.
- Cross-environment impersonation is denied in both directions.
- Preview cannot read or write production Firestore.
- Production runtime configuration remains unchanged throughout Preview rollout.
- The application fails closed on unknown/missing environment identity.
- CI and Preview integration tests pass with synthetic data and inspectable evidence.
