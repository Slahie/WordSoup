# Word Soup production progress

Slahie Studios approved the public launch of Word Soup at `https://wordsoup.io`. The canonical site is live over HTTPS. Private staging is deployed, and advertising is disabled.

## Repository audit

- Main started clean at `b5e114d`. The Vite/React client renders a pixel-art game on canvas with synthesized audio. The deterministic headless engine owns physics, the SCOWL-derived dictionary, time, score, rarity, heat and the Golden Word. React receives a small HUD snapshot. The game stores daily attempts, personal best and streak in browser storage.
- There was no API, database, account service, production CI, public ranking, or provider configuration on main. Local storage and client summaries provide no ranking authority. The original replay log records selected tile IDs but omits actual pointer paths and frame timing, so it cannot establish that a claimed drag followed the board.
- The existing `origin/soup-studio` branch contains the bot, path handling, offline audio, landscape recordings, highlights, local gallery and separate private build. Its changes were imported from the tracked branch into the production work. The sandboxed fast-forward was blocked by the read-only Git metadata directory.
- The first load fetches a 1.2 MB uncompressed, versioned dictionary and renders a moving attract bowl. Cache and compress dictionary delivery before replacing game assets or rewriting render code. The game already has touch input, viewport-aware layout, reduced-motion and high-contrast settings. Browser QA still needs to check small screens and interruption handling.

## Implementation order

1. Preserve the game and Studio, introduce Slahie Studios publishing credits, and capture the baseline tests.
2. Add same-origin API and Supabase migrations, a deterministic ranked input stream, replay verification, and atomic score persistence. Measure replay CPU before enabling hosted ranked play.
3. Add guest and optional permanent accounts, leaderboards, rank feedback, and the protected moderation and analytics UI.
4. Add publisher pages, SEO and consent-based advertising integration. Keep provider code off until approved.
5. Verify with headless, database and browser checks. Document free-tier limits, staging, production and rollback. Hold public deployment for owner approval.

## Implemented

| Phase | Local deliverable |
| --- | --- |
| 1. Audit | Architecture, risk review and implementation order above. |
| 2. Infrastructure | Vite public build, same-origin Pages API, Supabase verifier and migration, security headers, immutable assets, GitHub CI and manually gated deployments. |
| 3. Accounts | Persistent anonymous identity, Google and passwordless email linking, recovery flow, unique moderated usernames, profile, verified statistics and history. |
| 4. Ranking | Daily rank and percentile, weekly and all-time personal best boards, skill ratings and divisions, post-game rank and personal-best feedback. |
| 5. Integrity | Server-issued daily seed and ticket, shared pointer and physics replay, authoritative scoring, rate limits, private tables, atomic retry, suspicious run flags and moderation. |
| 6. Studio | Existing automated play, landscape capture, highlights and gallery integrated in an authenticated loopback build. The public build scans for Studio code. |
| 7. Advertising | Google provider adapter, opt-in consent, disabled-by-default settings, reserved mobile and desktop slots, optional post-game H5 placement, generated ads.txt. Live providers remain disabled. |
| 8. Web and SEO | Slahie Studios credit, eight information pages, social preview, canonical metadata, sitemap, robots file, favicon and 404. |
| 9. Analytics | Protected online activity, cohort retention, score buckets, account conversion, failures and moderation. Offline play is outside these metrics. |
| 10. Performance | Cached and capped leaderboards, indexed personal-best tables, on-demand auth bundle, no per-frame network requests, retry and unranked fallback. Cost model in `DEPLOYMENT.md`. |
| 11. QA | Headless simulation and Studio regressions, embedded PostgreSQL integration, Chromium tests and local Pages runtime smoke test. |
| 12. Deployment | Runbook with provider and dashboard steps, launch gates, rollback, monitoring and future monetization. |

## Local verification

- `npm test` passes physics and scoring, all seven Studio personalities, ranked replay and API checks, SQL grants, forged-score handling, concurrent start and finish, profile continuity, moderation, ranking and public build isolation.
- The complete 90-second replay took roughly 0.43–0.54 seconds in observed local Node runs. On disk the dictionary is 1,266,606 bytes, or 364,702 bytes with gzip and 303,104 bytes with Brotli in a local compression measurement. CDN transfer sizes await hosted verification.
- `npm run build:verifier`, a private Studio build and Wrangler's Pages Functions compilation pass. A local Wrangler HTTP smoke test serves the Slahie Studios pages, CSP and immutable dictionary headers and a structured fallback on the unconfigured API.
- Chromium covers the branded site and SEO routes, 320-pixel game layout, unranked play during an outage, real browser drag replay, interrupted result submission and retry, guest identity across reload, ad isolation, and Studio lock/unlock. The browser suite stubs hosted Auth and API responses.
- `npm audit --audit-level=high` reported zero known vulnerabilities at the time of the check. Google OAuth, SMTP, Turnstile, hosted Supabase permissions and performance, Cloudflare DNS/HTTPS and live ad behavior require provider testing.

## Load testing

- Staging load tests (December 3, 2026, `scripts/load-test.ts`): one ranked verification costs about 0.55 s on the Supabase verifier (warm finish p50 815 ms, against 235 ms for a profile read; 1.5 s cold). With 1, 2 and 4 simultaneous completions, all succeeded, with 4 taking about 2.3 s each. With 8, 7 failed together after 2.73 s with `546 WORKER_RESOURCE_LIMIT`: overlapping replays share one isolate's 2 s CPU budget, and exceeding it ends every request in flight on that isolate. A later run with the isolates already warm passed widths 5, 6 and 8. Players who press Play together finish 90 s later together, so a small synchronized burst can fail. The staging verifier predates `bonus`, so each test user produced only its one daily ticket. Auth limited magic-link verification and refresh to about 30 per 5 minutes per IP.
- Responses: the client now retries a transient finish failure after the 15 s claim lock, with jitter, and spreads the first send by up to 2 s. This covers daily and bonus bowls. Bonus finishes get the 24 s timeout. The Pages Function has an opt-in direct mode that verifies in-process on Workers Paid (DEPLOYMENT.md section 6). `npm run rankedcheck` covers it, and a local `wrangler pages dev` run against staging verified 10 sequential completions and an 8-wide burst. Hosted direct mode awaits Workers Paid and the two Pages secrets.
- Ranked fixes (December 3, 2026). Physics now uses deterministic fdlibm math (`src/game/dmath.ts`) instead of `Math.sin/cos/exp/atan2/hypot`. Those built-ins differ in the last bits between Chrome, Firefox, Safari and Node, and the bowl amplified the difference to 20–110 px by the boil, so late words could fail server verification. A Playwright check measured zero position drift across Chromium, Firefox and WebKit. A local idle replay now costs about 0.6 s, against about 0.45 s with plain `Math`, after per-step caching in the flow field. Related changes: `REPLAY_VERSION` 2, input thinning for 1000 Hz mice, and no voided run for a press and release in the same tick.
- Migration `202612030001_start_retry_and_bonus_moderation.sql`: an idempotent start key, so a lost `/api/start` response no longer burns the daily run. Practice and 1v1 runs can now be flagged and moderated, and removing a run gives back its points and game count.
- Client changes:
  - a pending result is re-sent automatically after a reload or on reconnect;
  - cancelling the captcha no longer starts an unranked game;
  - dialogs close when a game starts;
  - 1v1 keeps the bowl's day across midnight;
  - share cards mark unranked and practice bowls;
  - the results streak comes from the server;
  - the leaderboard edge cache is keyed by Eastern day.
- Rules version 2 (December 3, 2026): the bowl's consonant mix has a little more H, M, G, B, Y, W, K, V and X, and letter bonuses rose from +25/+10 to +30/+15 (J Q X Z / K V W Y). `RULES_VERSION` 2 changes every bowl seed, including the Daily Bowl on the day of the deploy, so deploy just after midnight Eastern. Scores on the weekly and all-time boards from before the deploy used the old bonuses.
- Soup Studio (December 3, 2026): the Inhuman skill spells sentences from `src/studio/bot/messages.ts` to the viewer whenever the bowl has the letters, with route-finding so sentence words can always be dragged. The new Normal Human personality plays everyday short words and never passes 3,000 points.

## Resume points

- Lifetime points (December 1, 2026): migration `202612020001_lifetime_points.sql` adds `lifetime` and `bonus_runs`, streak bonuses (×1.1 at 3 days to ×1.5 at 30), a `points` board period, `ws_around` for the results-screen placement ladder, and moderation clawback. Practice bowls use server-issued seeds, and 1v1 bowls use HMAC-signed seeds. Both get the same replay verification as ranked runs, with 10 point-earning bowls of each kind per day (`BONUS_CAP`). The daily board still uses the first ranked run only. Chef ranks are defined in `src/game/chef.ts`. New API routes are `bonus`, `bonusfinish` and `around`. Deploying applies the migration and redeploys the verifier function. The production deploy has not run yet.
- 1v1 multiplayer (December 1, 2026) uses Supabase Realtime broadcast and presence on public channels `wordsoup-v1-queue` and `wordsoup-v1-room-<CODE>`. It needs no tables or migrations. Matches are unranked, and their scores are reported by each client. The network policy now allows `wss://` to the project origin. `npm run versuscheck -- staging` passed against hosted staging Realtime with host/join, a shared seed, live scores, rematch, the full-lobby case, leaving, and random pairing. A production run of that check is still pending.
- `www.wordsoup.io` redirects to the canonical site with a permanent redirect that preserves the path and query string. Pages deployment `e6d686d5` removed links to the About page and kept the studio credit as plain text. The account dialog checks Google provider availability, accepts email codes, and reports whether an auth return completed. Five browser tests passed. Production Google OAuth now opens Google's sign-in screen with the expected Supabase callback. Completing consent and returning to the game still needs a real account test. The Word Soup code templates and custom SMTP are pending.
- Slahie Studios approved public launch on December 1, 2026. Production preflight verified the separate Supabase project, publishable key, Turnstile, anonymous sign-ins, the canonical Auth site URL and redirect, refresh-token rotation, and email confirmation. Manual identity linking is enabled. Production credentials are in the ignored `.env.deploy-production.local`.
- The production migration `202612010001_wordsoup.sql` applied, the `wordsoup` verifier deployed, and Cloudflare Pages deployment `3a3f0ad3` uploaded after `npm test` passed. The production Pages hostname returned the site with CSP and `nosniff`, and the leaderboard returned HTTP 200. Signed-out admin access returned 401, a foreign-origin start returned 403, direct access to the verifier without its proxy secret returned 404, and anonymous signup without a CAPTCHA token returned `captcha_failed`.
- Public DNS delegates to Cloudflare. After the owner replaced the apex parking record with the Pages CNAME, `https://wordsoup.io` served the game with its CSP and the leaderboard returned HTTP 200. Plain HTTP redirected to HTTPS. The apex rejected signed-out admin and foreign-origin start requests. The live browser loaded the Turnstile script, with a successful guest sign-in still to verify. The `www` redirect is pending.
- Production deploys now check the Supabase project and public key, Turnstile protection, the canonical Auth site URL, redirect restrictions, token rotation, and email confirmation. The browser's network policy allows the selected Supabase origin. These checks passed locally. Real production Auth, HTTPS, mail routing, and DNS are pending account setup.
- Updated Wrangler's local Miniflare WebSocket dependency to `ws@8.23.1` for CVE-2026-140009. The updated dependency audit reported zero known vulnerabilities. The local test suite, four Chromium tests, and isolated Wrangler checks against the hosted staging proxy passed.

- Cloudflare Wrangler OAuth was authorized and the Direct Upload project `wordsoup-staging` was created with production branch `withheld`. The owner selected **Restrict previews**. Its default Cloudflare account-members policy covers `*.wordsoup-staging.pages.dev`.
- Ranked staging is at `https://staging.wordsoup-staging.pages.dev/` on hardened preview `ad61d189`. The branch alias and versioned preview both returned Cloudflare Access sign-in redirects while signed out. The Pages production URL returned 404. Preview `e663d892` is the previous unranked build.
- The Free Supabase project `wordsoup-staging` has migration `202612010001_wordsoup.sql`, the deployed `wordsoup` verifier, anonymous sign-ins enabled, and the verified Pages preview bindings. The generated proxy and seed secrets are in ignored `.env.verifier-staging.local`. Preserve them across deploys.
- A hosted staging guest received a ranked ticket and could finish only after the 90-second window. The server verified a 30-point replay, returned the same result on retry, and updated the leaderboard and player profile. The sample player is `staging_smoke`. Direct verifier requests without the proxy secret and database RPC requests using the publishable key were denied.
- Cloudflare's Worker runtime rejects Fetch's `redirect: 'error'` option. The Pages proxy now uses manual redirects and rejects upstream redirects. The fixed proxy passed a real Supabase integration check from local Wrangler for leaderboard, authenticated profile, rejected unauthenticated start, and cross-origin protection. `npm test` passed with the redirect regression check. The corrected proxy was uploaded with preview `f039aa37`.
- An authenticated browser smoke test through Cloudflare Access is still open. Before public release, verify identity linking and recovery, hosted concurrency and replay latency across a representative sample. Apply the maintenance schedule, validate its first successful run, and provision the owner admin.
- Slahie Studios has Free Cloudflare and Supabase accounts and is considering making the GitHub repository private. The local Wrangler and Supabase deployment path works independently of repository visibility. The production launch changes are currently local Git commits.
- The private-repo deploy command validates the expected Cloudflare branch and Access gate before staging. Local checks accepted a sample public key and rejected an incorrect Supabase ref, a backend secret used as a browser key, and a mock public staging URL without running migration or upload commands.
- Confirm whether `support@wordsoup.io` can receive mail and review the privacy and terms pages before announcing the site. Existing bowl numbering starts November 29, 2026.
- Local records stay on their original device and stay outside competitive history. Connecting an unused Google or email identity retains the guest UUID and verified results. Merging a guest into a different existing account needs a separate product decision.
- Skill uses up to ten eligible bowls over 90 days, with at least three bowls and twenty verified players per eligible bowl. The nightly job refreshes ratings. Public boards serve the top 500 and may lag a completed result by up to a cache interval.
- Pausing or hiding a ranked tab converts the run to unranked. A ranked result can be retried briefly after a connection drop. Deterministic verification establishes a valid path and score, while realistic synthetic gestures, shared-board rehearsal and multiple guest identities remain possible. Suspicious plays can be reviewed without automatic account bans.
- The server persists compact summaries and replay hashes. Full pointer traces are held in browser storage only for pending retry and used transiently by the verifier. Analytics count online activity and report verified-round duration, with no third-party analytics integration.
- Google CMP, display ads and H5 interstitials are configured for future authorized testing. Their hosted behavior, policy approval and activation are pending. The private Studio build and automated browser runs exclude live ad requests.
