# Project Bezos browser worker

This Worker is the isolated execution layer for explicitly approved contact-form drafts. It uses Cloudflare Browser Run (the `BROWSER` binding), a Durable Object single-use claim, and HMAC-authenticated jobs from the Vercel webhook.

## Local checks

```sh
npm install
npm run typecheck
npm test
```

## Configure Cloudflare

1. Create or select the Cloudflare account that will own this Worker.
2. Ensure Browser Run is enabled for the account.
3. Set the Worker secret:
   ```sh
   npx wrangler secret put APP_HMAC_SECRET
   ```
   Use the same high-entropy secret as Vercel's `PROJECT_BEZOS_WORKER_SECRET`.
4. Deploy from this directory:
   ```sh
   npx wrangler deploy
   ```
5. Check `https://<worker-subdomain>.workers.dev/health`. It should return `ok: true` and `browserBinding: true`.
6. Add the Worker origin to Vercel as `PROJECT_BEZOS_WORKER_URL`, and the matching secret as `PROJECT_BEZOS_WORKER_SECRET`. Do not expose either value in browser code or Telegram callback data.

The Wrangler config creates the `SubmissionLock` Durable Object namespace through its migration. The object permanently claims a submission ID before opening a browser, so duplicate callback deliveries cannot launch another browser session for the same submission.

## Execution policy

- Only signed jobs issued by the app backend after the Telegram **Approve & Submit** callback are accepted.
- Approval is bound to one workspace, submission ID, exact draft hash, official form URL and same-origin POST action.
- Browser requests are restricted to the verified form origin; cross-origin resources and redirects are blocked.
- CAPTCHA, anti-bot, MFA, file uploads, hidden verification controls, unsupported fields, changed form actions and unmapped required fields stop before submission and return `manual_required`.
- A submit click alone is never success. Only explicit confirmation text is returned as `submitted`; inconclusive outcomes are `attempted` and must not be retried automatically.
- The Worker never stores the form draft, logs form values, bypasses access controls, or attempts to solve human verification.

## Limits and rollout

Cloudflare Workers Free Browser Run is currently limited to 10 browser minutes/day, 3 concurrent browser sessions and a 60-second browser timeout. This is a small pilot allowance, not a production throughput guarantee.

This Worker is not live until deployed and connected to Vercel secrets. The Supabase migration must be applied to staging before Telegram approval is enabled. Test against a controlled fixture form first; never use a real supplier's form as a test target.
