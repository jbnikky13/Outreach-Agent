# Project Bezos staging integration test

The Preview-only endpoint `/api/project-bezos/staging-integration-test` runs a one-off end-to-end test against the configured Cloudflare browser Worker.

Open the endpoint on a Vercel **Preview** deployment to run it. It is deliberately unavailable when `VERCEL_ENV` is not `preview`.

The Preview backend:
1. Builds a synthetic approved job from fixed fixture values.
2. Computes the canonical draft SHA-256 and signs the exact request body with `PROJECT_BEZOS_WORKER_SECRET`.
3. Sends a bad signature first and expects HTTP 401.
4. Sends the correctly signed job to `/jobs/submit`.
5. Expects browser execution to fill the disposable form and observe its confirmation page.
6. Replays the exact signed job and expects the Durable Object to reject it with HTTP 409 / `DUPLICATE_JOB`.
7. Deletes the stateless fixture route in a `finally` block.

The Worker fixture routes are enabled by `STAGING_TEST_MODE=true`. They serve a fixed HTML form on the Worker origin and accept only the exact synthetic field values in the test source. They do not store or forward form data, contact a third party, or accept arbitrary target URLs. The browser session is closed by the Worker after execution. The idempotency claim remains in Durable Object storage to prevent a second browser submission for the same Preview deployment.

The endpoint returns only boolean check results and non-secret status metadata. It never returns the HMAC key, signature, or signed request body.

Required Preview environment variables (already configured for the current Preview setup):
- `PROJECT_BEZOS_WORKER_URL`
- `PROJECT_BEZOS_WORKER_SECRET` (same value as the Worker `APP_HMAC_SECRET`)

No Supabase migration or production deployment is required.
