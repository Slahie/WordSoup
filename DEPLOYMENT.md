# Deploy Word Soup by Slahie Studios

**Release status** – Slahie Studios approved production launch on December 1, 2026. The public release depends on production security checks and domain setup. Advertising has its own approval. The configured production URL is `https://wordsoup.io`.

## Architecture

Cloudflare Pages serves the Vite application, information pages, and versioned dictionary. Pages Functions serves same-origin `/api/*` and forwards authenticated requests to one Supabase Edge Function. The verifier uses the same physics, drag selection, dictionary, and scoring code as the game. PostgreSQL owns attempt issuance, write-once verification, profiles, board indexes, permissions, and analytics. Supabase Auth supplies anonymous browser sessions and optional Google or email identity. Soup Studio runs from a separate local build.

Cloudflare Free has a 10 ms per-request CPU limit, so by default the Pages Function forwards the replay without running the physics. Supabase documents 2 seconds of CPU per Edge isolate. One verification needs about 0.55 s of CPU there, and overlapping completions share the isolate's budget: staging load tests on December 3, 2026 had 7 of 8 simultaneous completions fail with `546 WORKER_RESOURCE_LIMIT`. On Workers Paid, switch to **direct mode** (section 6), where the Pages Function verifies replays itself with a per-request CPU limit. [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Supabase Edge Function limits](https://supabase.com/docs/guides/functions/limits)

## 1. Local development

```sh
npm ci
npm run dev
npm test
npm run e2e
```

The first time on a machine, install Chromium for Playwright with `npx playwright install chromium`. Set `WORDSOUP_BROWSER` to a local Chrome or Chromium executable if you prefer to use it. The Vite development server is reachable on the local network. Use `npm run studio` and `http://localhost:4174/#studio` for the separate local recording build. Use the developer code shown in your own terminal; it is new at every start. Keep this host on loopback.

For a full local backend, install the Supabase CLI and run Docker Desktop or another supported Docker engine. From the repository root, run `supabase start`, `supabase db reset` and `npm run build:verifier`. The reset command replaces the **local** database and applies the migrations.

1. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL=http://127.0.0.1:54321` and `VITE_SUPABASE_PUBLIC_KEY` from `supabase status`. Leave Turnstile and ads disabled for local development.
2. Copy `.dev.vars.example` to `.dev.vars`. Enter the same URL and public key in the corresponding `WORDSOUP_*` variables. Generate two distinct random 32-byte secrets. Put the proxy secret in `.dev.vars`; put both `WORDSOUP_PROXY_SECRET` and `WORDSOUP_SEED_SECRET` in an ignored `.env.verifier.local`. Never copy the service-role key into Vite. It belongs in Pages only for direct mode (section 6).
3. Build the verifier with `npm run build:verifier`. Start it using `supabase functions serve wordsoup --env-file .env.verifier.local`. Build the client with `npm run build`, then run `npm run dev:edge` on port 8788.
4. Visit `http://127.0.0.1:8788/` for the Pages integration or `http://localhost:5173/` for hot reload. The Vite server proxies `/api` to port 8788. Add the exact test URL to local `supabase/config.toml` when testing OAuth or email callbacks.
5. Studio and the embedded PostgreSQL tests can run without Docker. Browser tests stub hosted Auth and HTTP routes while replaying browser input against the real verifier. The QA build writes only to ignored local paths.

## 2. Supabase and identity

1. In Supabase, create `wordsoup-staging` on the Free plan. Create `wordsoup-production` when preparing for public release and a Free project slot is available. Prefer the region closest to your expected player base. Record each project reference, project URL, publishable key, and database password. Use different passwords and secrets for each environment. Supabase allows two active Free projects across organizations you own or administer. [Supabase billing plans](https://supabase.com/docs/guides/platform/billing-on-supabase)
2. Open **Authentication → Providers / Sign In**. Enable Email and anonymous sign-ins. Enable manual identity linking. In **Authentication → URL Configuration**, set the production site URL and allowed redirect to `https://wordsoup.io/`. In staging use `https://staging.wordsoup-staging.pages.dev/` or the exact protected preview URL you choose. Avoid wildcard production redirects. [Supabase Auth configuration](https://supabase.com/docs/guides/auth/general-configuration)
3. In Cloudflare **Turnstile → Add widget**, create separate widgets for the staging and production hostnames. Select Managed mode. In Supabase **Authentication → Attack Protection**, enable CAPTCHA with that environment's Turnstile secret. Put the widget's public site key in `VITE_TURNSTILE_SITE_KEY`. Test anonymous and email sign-in after the challenge. [Supabase anonymous sign-ins](https://supabase.com/docs/guides/auth/auth-anonymous)
4. In Google Cloud **Google Auth Platform**, set the app branding to **Word Soup by Slahie Studios**, confirm the owner-controlled support email, configure **Audience**, and add staging testers. Under **Clients → Create client → Web application**, use the approved Word Soup origin. Add the corresponding callback `https://<project-ref>.supabase.co/auth/v1/callback` as an authorized redirect URI. Create distinct OAuth clients for production and staging if convenient. Copy the client ID and secret to **Supabase → Authentication → Providers → Google**. Keep nonce checks enabled. Review Google's publishing and branding prompts before enabling public Google login. [Supabase Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
5. In **Authentication → Emails → SMTP Settings**, configure a verified sender such as `signin@wordsoup.io` and the sender name **Word Soup**. New Supabase Free projects need custom SMTP before they can edit their auth email templates. The default SMTP only delivers to project team members. After saving SMTP, open **Templates**, set the subject to `Your Word Soup verification code`, and paste the HTML from `supabase/templates/word-soup-code.html` into **Confirm sign up**, **Magic link**, and **Change email address**. Each template uses `{{ .Token }}` for the code entered in the game. Turn off tracking for authentication messages and test registration, guest linking, and account recovery from a fresh browser. [Supabase free-tier template changes](https://supabase.com/changelog/46599-changes-to-email-template-customisation-on-free-tier), [Supabase custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp)
6. Under **Edge Functions → Secrets**, set `WORDSOUP_PROXY_SECRET` and a distinct `WORDSOUP_SEED_SECRET`. The proxy secret must match the Cloudflare secret for this environment. If using a Supabase publishable key, set `WORDSOUP_PUBLIC_KEY` to it. The verifier reads Supabase's injected `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Keep the seed secret stable across releases because it determines the common ranked board. Rotate proxy secrets in both systems together.
7. After deploying the migration, enable **Integrations → Cron**. Add a SQL job named `wordsoup-maintenance`, schedule `15 6 * * *` UTC, and enter `select word_soup.maintenance();`. This refreshes skill ratings after the Eastern day changes and prunes expired operational rows. Run it once and review its job log. [Supabase Cron quickstart](https://supabase.com/docs/guides/cron/quickstart)
8. Sign in to the game with a permanent, owner-controlled account. In Supabase **Authentication → Users**, copy that user's ID. Via **SQL Editor**, add the administrator and verify that Administration appears only for that account.

```sql
insert into word_soup.admins(player_id) values ('OWNER-AUTH-USER-UUID');
```

Administrators are left out of the player metrics, and so is any account that starts a bowl in a browser where an administrator has signed in. To leave out another account, such as an old test guest, run `insert into word_soup.internal_players(player_id) values ('PLAYER-UUID') on conflict do nothing;`.

## 3. Cloudflare Pages, GitHub, and private staging

1. Open Cloudflare **Workers & Pages** and use a Direct Upload project for staging. The CLI creates the project without uploading a build.

```sh
npx wrangler login
npx wrangler pages project create wordsoup-staging --production-branch withheld
```

2. On `wordsoup-staging`, open **Settings → General → Preview access** and select **Restrict previews**. **Manage** opens the generated Cloudflare Access application in Zero Trust. Confirm it covers `*.wordsoup-staging.pages.dev` and limits access to approved testers or Cloudflare account members. The staging workflow uploads only the `staging` branch, which is a preview because its production branch is `withheld`. Use `https://staging.wordsoup-staging.pages.dev/` after the first upload. Confirm an anonymous browser sees the Access gate. [Cloudflare preview deployments](https://developers.cloudflare.com/pages/configuration/preview-deployments/)
3. In **Pages → Project → Settings**, set the Functions compatibility date to `2026-11-29`, matching local Wrangler. In **Variables and Secrets**, enter these runtime bindings. For staging select **Preview**. For the public project select **Production**.

| Runtime binding | Storage |
| --- | --- |
| `WORDSOUP_SUPABASE_URL` | Plain variable, this environment's URL |
| `WORDSOUP_PUBLIC_KEY` | Plain variable, this environment's publishable key |
| `WORDSOUP_PROXY_SECRET` | Encrypted secret, same value as in this environment's verifier |

### Private GitHub repository on GitHub Free

You can keep `Slahie/WordSoup` private and use GitHub Actions for CI. Private repositories on GitHub Free lack deployment environments and environment secrets. Use the local deployment path below and enter hosting credentials on your machine. To change visibility yourself, open the repository and choose **Settings → General → Danger Zone → Change repository visibility → Make private**. Existing public forks retain their visibility. [GitHub deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments), [GitHub repository visibility](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)

1. Use the ignored local file `.env.deploy-staging.local` for your staging values. Enter the Supabase project ID in `SUPABASE_PROJECT_REF`, the publishable key in `VITE_SUPABASE_PUBLIC_KEY`, and the database password in `SUPABASE_DB_PASSWORD`. The script derives the Supabase URL from the project ref. Optional public settings such as `VITE_TURNSTILE_SITE_KEY` can use the same file.
2. In Cloudflare **API Tokens**, create an account-restricted token with **Account → Cloudflare Pages → Edit**. Enter `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the same file. Add a Supabase staging-scoped `SUPABASE_ACCESS_TOKEN` with read access to **Project settings**, **API keys**, **API key secrets**, and **Connection pooling**, and read/write access to **Edge Functions** and **Edge function secrets**. Connection pooling lets the CLI use the Free project's IPv4-compatible session pooler. Alternatively, authenticate Supabase locally with `npx supabase login`. Keep tokens and passwords out of GitHub and out of chat. [Cloudflare token setup](https://developers.cloudflare.com/pages/configuration/api/), [Supabase token scope](https://supabase.com/docs/guides/platform/personal-access-tokens), [Supabase database connections](https://supabase.com/docs/guides/database/connecting-to-postgres)
3. Confirm a signed-out browser visiting `https://staging.wordsoup-staging.pages.dev/` is redirected to your Cloudflare Access sign-in. If the branch alias does not exist yet, use the temporary PowerShell commands below to create it. They upload one text page from an isolated directory with no application files or Pages Functions. Enable the Access policy first, then repeat the signed-out check.

```powershell
New-Item -ItemType Directory -Force .qa/access-check | Out-Null
Set-Content -LiteralPath .qa/access-check/index.html -Encoding utf8 'Word Soup staging access check'
Push-Location .qa/access-check
try {
  node ../../node_modules/wrangler/bin/wrangler.js pages deploy . --project-name wordsoup-staging --branch staging
} finally {
  Pop-Location
}
```

4. From the repository root, run the commands below. With the project ref in the local file, the commands default to the `wordsoup-staging` Pages project. You can also pass the staging project ref and Pages project name as arguments if needed.

```sh
npm run deploy:local -- staging --check
npm run deploy:local -- staging
```

The first command validates the local configuration. The second checks that the Pages production branch is `withheld` and the staging alias challenges an unauthenticated request. Enter `DEPLOY PRIVATE STAGING` at the prompt. The script tests and builds the site, applies migrations, deploys the verifier, and uploads the private preview. Check both the branch alias and the new deployment URL while signed out, then test identity, ranked play and moderation while signed in.

### GitHub-hosted deployment on a plan that supports environments

1. Create an account-restricted Pages API token and record the Cloudflare account ID. In GitHub **Settings → Environments**, create `staging` and `production`. Restrict production deployment to `main` and add a required owner reviewer where the plan and visibility support it. Add values per environment.

| GitHub environment variables | GitHub environment secrets |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | `CLOUDFLARE_API_TOKEN` |
| `CLOUDFLARE_PAGES_PROJECT` | `SUPABASE_ACCESS_TOKEN` |
| `SUPABASE_PROJECT_REF` | `SUPABASE_DB_PASSWORD` |
| `SUPABASE_CLI_VERSION` – optional tested CLI pin | |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLIC_KEY`, `VITE_TURNSTILE_SITE_KEY` | |

2. Protect `main` and require the **Verify Word Soup** CI job where available. In **Actions → Deploy Word Soup → Run workflow**, choose `staging` and enter `DEPLOY PRIVATE STAGING` after verifying the Access policy. The workflow runs tests and builds, applies migrations, deploys the verifier, and uploads the site with Wrangler. Review provider statuses and test login, gameplay, moderation and fallback before approving any public deployment. [Cloudflare CI upload and token setup](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)

## 4. Namecheap DNS and canonical HTTPS

Complete after the owner authorizes the public launch. Keep Namecheap as the registrar.

1. Add `wordsoup.io` to the Cloudflare account on the Free plan. Save existing Namecheap DNS records first. Compare Cloudflare's imported records with the original list and restore all needed MX, SPF, DKIM, DMARC, verification and service records.
2. Check any active Namecheap forwarding addresses before moving DNS. Namecheap's free forwarding depends on its own nameservers. If forwarding is in use, record the aliases and destinations and arrange replacement routing on Cloudflare as part of the switch. In Namecheap **Domain List → wordsoup.io → Manage → Nameservers**, select **Custom DNS**. Paste the two Cloudflare-assigned nameservers and save. If DNSSEC is already active, remove old DS records before changing nameservers, then enable Cloudflare DNSSEC and install the new DS once delegation is active. Confirm resolution and mail delivery before continuing. [Namecheap nameservers](https://www.namecheap.com/support/knowledgebase/article.aspx/767/10/how-to-change-dns-for-a-domain/), [Namecheap forwarding limits](https://www.namecheap.com/support/api/methods/domains-dns/), [Cloudflare Email Routing](https://developers.cloudflare.com/email-service/get-started/route-emails/)
3. Create the production Pages project with `npx wrangler pages project create wordsoup --production-branch main` and configure its production bindings. On GitHub Free with a private repo, put production secrets in `.env.deploy-production.local` and production public client variables in `.env.production.local`. From a clean `main` checkout, run `npm run deploy:local -- production YOUR_PRODUCTION_PROJECT_REF wordsoup` and enter `LAUNCH WORDSOUP.IO` after approval. If using GitHub environments, run **Deploy Word Soup** from `main`, choose `production`, enter the same confirmation, and approve the protected environment where supported. Confirm the Pages deployment and record its ID. In **Workers & Pages → wordsoup → Custom domains**, add `wordsoup.io` and let Pages create the DNS record. Wait for status **Active** and a valid HTTPS certificate. [Cloudflare Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/)
4. In Cloudflare **DNS → Records**, add a **proxied** `www` CNAME pointing to `wordsoup.io`. In **Rules → Redirect Rules → Create Single Redirect**, match hostname `www.wordsoup.io`, select Dynamic target `concat("https://wordsoup.io", http.request.uri.path)`, enable **Preserve query string**, and select **301**. Add a Bulk Redirect from the production `wordsoup.pages.dev` hostname to the canonical hostname, with subpath and query preservation.
5. In **SSL/TLS**, use **Full (strict)** and enable **Always Use HTTPS**. In **Security**, keep Cloudflare's default DDoS protection enabled. Use the Free plan's rate-limit rule for suspicious bursts to `/api/start` and `/api/finish` if traffic measurements show it is needed. In **Rules → Compression Rules**, confirm Brotli/Gzip delivery on the game origin. The repository supplies immutable asset and dictionary caching. Never add a blanket cache rule for `/api/*`.
6. Verify `https://wordsoup.io/`, HTTP upgrade, `www` and `pages.dev` redirect behavior with paths and queries, `/robots.txt`, `/sitemap.xml`, `/social.png`, API security headers and asset compression. Reserve `support@wordsoup.io` and verify receipt and reply delivery before relying on it publicly. Cloudflare Email Routing can handle inbound forwarding. A sender or mailbox is still required for replies.

## 5. Release checks, rollback and maintenance

- The public deployment command requires a separate `wordsoup-production` project and a real Turnstile site key. It checks the project and publishable key, anonymous sign-ins, Turnstile enforcement, the canonical Auth URL, and redirect restrictions before running migrations or uploads. Give the production-scoped management token **Auth config → Read only** in addition to the staging token permissions. [Supabase Auth configuration API](https://supabase.com/docs/reference/api/v1-get-auth-service-config)
- Before approving production, verify Google and email account linking from a played guest account, recovery on a fresh browser, anonymous abuse controls, permissions, mobile selection, ranked verification p95 and errors, reconnect and replay retry, concurrency, rank refresh, moderation, and public pages. Record hosted results in `PROGRESS.md`.
- Leave advertising disabled for launch. Confirm the browser makes no advertising requests during play, while offline, or inside the Studio build.
- Cloudflare **Workers & Pages → wordsoup → Deployments** can roll back to a prior successful production deployment. Retain the matching Git revision and Supabase verifier build. Roll back the verifier by building the previous revision and redeploying `wordsoup`. Frontend and verifier should support the same replay protocol. Database rollbacks should use a reviewed forward migration or a tested backup restore. Avoid dropping results to roll back application code.
- For a ranked outage, remove the Pages proxy secret or deploy with empty `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLIC_KEY`. The game can run unranked while the backend is unavailable. Restore settings and rerun smoke tests after recovery.
- Watch **Cloudflare → Workers & Pages → Metrics** and **Supabase → Usage**, **Edge Functions → Logs** and **Cron → History**. Track 429/5xx, verifier CPU time, DB disk and query latency, auth emails, egress and MAU. Add account notifications around 70% and 90% of included usage where available. Leave any paid spend cap enabled until Slahie Studios authorizes a change.
- Back up the production database before migration and verify a restore in isolated staging. Free Supabase projects can pause after one inactive week. Schedule monitoring and data exports where provider tooling permits. Rotate tokens on personnel change or exposure. Rebuild versioned dictionary assets and increment the rules or replay version when their contents or semantics change.
- A replay-version change, such as `REPLAY_VERSION` 2 in December 2026, rejects runs that were started on the old client and finish after the deploy. Players with an open old tab must reload. Deploy in a low-traffic hour. Deploy the verifier and the site together: the deploy script does both, and applies new migrations first.

## 6. Direct verification on Workers Paid

By default the Pages Function forwards `/api/*` to the Supabase verifier. In direct mode it runs the same API code (`server/api.ts`) itself, then calls Supabase Auth, PostgREST and Storage directly. Each request gets its own CPU limit (30 s by default on Workers Paid), so simultaneous completions no longer share one isolate's 2-second budget. Direct mode also removes Supabase Edge invocations from the request path, which drops the 500,000-a-month Free quota as a limit. The dictionary loads from the same deployment's `/data/words-v1.txt`, so the client and verifier always use the same word list.

**Trade-off:** Cloudflare then holds the Supabase service-role key. Anyone who controls the Pages project, or its encrypted secrets, gains full database access instead of only the proxy path. Restrict Cloudflare account membership and API tokens to match.

1. Subscribe the Cloudflare account to **Workers Paid**. Never enable direct mode on Workers Free: every completion would exceed the 10 ms CPU limit.
2. In **Pages → Project → Settings → Variables and Secrets**, add two encrypted secrets for the environment (Preview for staging, Production for `wordsoup`):

| Runtime binding | Value |
| --- | --- |
| `WORDSOUP_SERVICE_KEY` | Supabase **Project Settings → API Keys** service-role or secret key for this environment |
| `WORDSOUP_SEED_SECRET` | The **same** value as this environment's verifier `WORDSOUP_SEED_SECRET`. A different value changes the daily board. |

3. Secrets take effect on the next deployment. Redeploy, then run the staging smoke and load tests through the Pages URL.
4. **Rollback:** delete either secret and redeploy. The Function returns to proxy mode and forwards to the Supabase verifier, which stays deployed. Keep `WORDSOUP_PROXY_SECRET` set for that fallback.

### Load testing

`scripts/load-test.ts` stresses the ranked path on **staging only** and refuses the production project ref. It reads the ignored staging env files. It creates tagged test users through the Auth admin API: Auth allows about 30 magic-link verifications per 5 minutes, so 100 users take about 17 minutes. Each user can issue one daily ticket per Eastern day, plus bonus tickets where the verifier supports them. Test users appear on the staging boards until `cleanup` deletes them; their player data cascades. Results are written to the ignored `.qa/load/` directory.

```sh
node scripts/run-ts.mjs scripts/load-test.ts provision 60
node scripts/run-ts.mjs scripts/load-test.ts s1          # sequential: request overhead, cold and warm verification
node scripts/run-ts.mjs scripts/load-test.ts s2 1,2,4,8 1  # simultaneous completions of rising width
node scripts/run-ts.mjs scripts/load-test.ts s3 5,6,8     # bursts with reads alongside, then retries of failures
node scripts/run-ts.mjs scripts/load-test.ts cleanup
```

Set `WORDSOUP_LOAD_BASE=http://127.0.0.1:8788` to send the same traffic through a local `wrangler pages dev` instead (correctness only: a local runtime has neither Cloudflare's CPU limits nor its concurrency).

## Capacity and indicative monthly infrastructure cost

Assume a 30-day month, one ranked attempt per daily active player, one completion per attempt, and up to one board fetch per player. Board cache hits still reach the Pages Function but skip Supabase. Account, admin, error, retry and abuse traffic adds to these figures.

| Daily active players | Pages API requests per day | Verifier/board invocations per month | Initial cost and constraints |
| ---: | ---: | ---: | --- |
| 100 | 300 | 6k–9k | $0 at the modeled volume |
| 1,000 | 3,000 | 60k–90k | $0 while database, egress, MAU and email stay inside free allowances |
| 10,000 | 30,000 | 600k–900k | About $25 minimum for Supabase Pro; benchmark DB and edge concurrency before reaching this level |
| 100,000 | 300,000 | 6m–9m | About $38–$44 minimum from Cloudflare Workers Paid and Supabase Pro plus function overage; compute, storage, egress and MAU can raise this materially |

The modeled 100,000-player floor assumes no MAU overage. At 300,000 MAU, Supabase Auth adds about $650/month at the listed rate. These estimates exclude Namecheap renewal, mailbox/SMTP, dedicated compute, backups and optional services. Supabase Free includes 500 MB database storage, 50,000 MAU and 500,000 monthly Edge invocations. Measure representative storage and join/query costs in staging. Budget roughly 0.7–2 KB per completed bowl with result metadata and indexes, before auth and operational rows. Review `EXPLAIN ANALYZE` for daily result counts and skill refresh as cohorts grow. [Supabase plans](https://supabase.com/pricing), [Edge invocations](https://supabase.com/docs/guides/functions/pricing), [Cloudflare pricing](https://developers.cloudflare.com/workers/platform/pricing/)

## Future advertising

1. Review the legal pages with Slahie Studios. Replace any unverified contact information and add disclosures appropriate for the chosen provider and audience before ads go live.
2. In Google AdSense **Sites**, add and verify `wordsoup.io`. Keep Auto ads off so the game controls every placement. Apply separately for H5 Games Ads if you plan to use post-game interstitials. In **Privacy & messaging**, configure and publish a Google-certified TCF consent message for this site. Obtain the provider's bootstrap URL and correct publisher and placement IDs.
3. Test Google render and consent behavior in a protected build with `VITE_ADS_TEST=true`. Use test IDs or provider test mode, and ensure browser requests stop if consent is declined. Set `VITE_ADS_PROVIDER=google`, `VITE_ADS_PUBLISHER`, `VITE_ADS_CMP_URL`, `VITE_ADS_DESKTOP_SLOT`, and `VITE_ADS_MOBILE_SLOT`. The build emits the matching `ads.txt` entry. Verify the CSP and inspect AdSense and consent diagnostics.
4. After explicit monetization approval, set the same variables in the GitHub **production** environment or the local `.env.production.local`. Set `WORDSOUP_MONETIZATION_APPROVED=true` in the GitHub environment variables or in the terminal session that runs the local production deploy. Only set `VITE_ADS_INTERSTITIAL=true` after H5 approval and verification of its lifecycle on mobile and desktop. The adapter uses eligible ranked results and waits for the provider callback before starting the next screen. Studio and Playwright runs skip ad bundles at runtime. Verify the approved build before any announcement. [AdSense H5 application](https://support.google.com/adsense/answer/1705831), [Google H5 ad placement](https://support.google.com/adsense/answer/9955214), [Google-certified consent](https://support.google.com/adsense/answer/13554116)
