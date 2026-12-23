# ROAMA Kids · Signal Quest

An adult-organized, one-time ROAMA Kids campaign built with Next.js, TypeScript, PostgreSQL, and Prisma. The browser never changes the global total directly: an adult email verification creates at most one unique star inside a database transaction, and the server returns the authoritative verified-adult-email claim count. The counter is not a count of children.

## The Great Signal pledges (staging since 30 Nov 2026)

`lib/pledges.ts`, routed in `cloudflare-worker.mjs` before Next.js (no middleware, no cookies):

- `POST /api/pledge` `{country?, lang, src?, token}` from allowed origins only (`PLEDGE_ALLOWED_ORIGINS`; default
  `https://roama.tech,https://www.roama.tech`). Turnstile token verified server-side (`TURNSTILE_SECRET_KEY`; the visitor's
  address is not sent). Rate limit: 25 attempts per network per UTC day (10 until 30 Nov), keyed on HMAC(daily salt, address); the salt is
  derived from `PLEDGE_HASH_SECRET` + date and never stored; rows are deleted 24 h after creation (on every pledge and by the
  daily cron). Stores **aggregate counters only** (D1 `pledge_counts`: total / country / lang / src). Pledges are a separate
  number from verified stars and are never added to them.
- `src` rules live in one place (`PLEDGE_SOURCES` + `SOURCE_PATTERNS`): fixed codes (`direct`, `chain`, `pledge-share`, `ics`,
  `press`, `gs-live`, `home-band`, `tiktok-<lang>`, `ig-<lang>`, `wa-<lang>`) plus patterns `lead-<code>` (Signal Keepers) and
  `fb-|tg-|wa-|rd-<code>`, lowercased, `[a-z0-9-]`, ≤ 30 chars. Anything else counts as `other`; free text is never stored.
- `GET /api/pledges` → `{total, countries, updated}` (CORS `*`, `Cache-Control: public, max-age=30`, no cookies). Per-src and
  per-lead counts are **not** public. Internal read (Kerem):
  `npx wrangler d1 execute <pledge-db-name> [--env staging] --remote --command "SELECT dimension, bucket, count FROM pledge_counts ORDER BY dimension, count DESC"`
- `GET /api/pledges/map` → `{total, countryCount, countries:[{code}]}`: only the codes of countries with ≥ 1 pledge ("none"
  excluded), never a per-country number. Same public headers and 30 s edge cache as `/api/pledges` (site live map, brief 30 Nov §B).
  "Your light" (4 Dec, migration 0014): plus `cities:[{id}]`, catalogue city ids with **≥ 3** pledges only (privacy floor);
  `n` (the count) only when `PLEDGE_CITY_COUNTS=1` (default off).
- Every monthly event (23 Dec, migration 0017; `lib/minute-month.ts`, `lib/event-results.ts`): `POST /api/pledge` takes an optional
  `event` (`great-hug-2027-01`); `GET /api/pledges?event=` and `/api/pledges/map?event=` answer for that event's month and repeat it
  as `month`. Counts are kept per **month**, so renaming an event never splits them. No `event`, or December 2026, = the old tables.
  A month opens 75 days before and closes on the 22nd at 06:00 UTC (the last 18:00 on Earth): then 409 `event_closed`.
- Archive: on the 23rd the daily cron writes the finished month's totals once into `event_results` (no data = no row; December 2026
  never: it did not take place). `GET /api/results` is public (totals, countries, cities ≥ 3), `GET /api/admin/results` has the
  breakdown; `participation` stays `null`: a pledge is not proof that somebody took part.
- Order for a release: `d1/pledges/0017_event_pledges.sql` (additive) → worker → site. Without 0017 a monthly pledge answers 503 and
  is not counted anywhere; the old December endpoints keep working.
- `GET /api/pledge/country` → `{country, city}` from Cloudflare's `cf.country` for the visitor's own request (pre-fills the optional
  field on roama.tech; not stored, `no-store`). `city` = the nearest catalogue id (`lib/pledge-cities.ts`) or null; the same
  value alone is at `GET /api/pledges/where` → `{city}`. The raw cf city/coordinates are never stored or logged.
- `POST /api/pledge` accepts an optional `city` (catalogue id from `lib/light-cities.json`, a copy of roama.tech's
  `src/config/light-cities.json`); an unknown id is dropped and the pledge still counts. Stored only as `pledge_city(city_id, count)`.
  Apply `d1/pledges/0014_pledge_city.sql` before the worker (the worker survives without it: the city is then not counted).
- Staging: `npm run cf:build && npx wrangler deploy --env staging` → `roama-signal-quest-staging` (workers.dev only, no cron,
  no DATABASE_URL, own D1 `roama-signal-quest-staging-pledges`, Turnstile TEST secret). Schema: `d1/pledges/0001_init.sql`.
- Production (needs Kerem's approval): create the D1 database, apply the schema, add the `PLEDGES_DB` binding at top level,
  `wrangler secret put TURNSTILE_SECRET_KEY` and `PLEDGE_HASH_SECRET`, optional `TURNSTILE_EXPECTED_HOSTNAMES`.

### "We're hosting too" (host registration) and the admin key

- `POST /api/hosts` `{name, type, city, country, website?, email, lang, token}`: organisations only. Turnstile, 5 entries per
  network per day, plain-text validation (length limits, control characters removed, website http/https only). Status `pending`.
  `type` is optional (host kit page, 1 Dec: name, city, country, email only; missing type = `other`).
- Host kit (1 Dec): every registration gets its own invite code, generated in the worker and returned as `leadCode`
  (`{ok:true, status:"pending", leadCode:"lead-rock-club-k3p7"}`): ASCII slug of the organisation name (≤ 16) + `-` + 4 random
  base32 chars, `^lead-[a-z0-9-]+$`, ≤ 30 chars, unique (UNIQUE index, retried on collision), never derived from the email.
  Stored in `hosts.lead_code` (migration `d1/pledges/0004_host_lead_code.sql`; **apply before deploying this code**, the
  INSERT needs the column) and shown in the admin host list. The page turns it into
  `roama.tech[/<lang>]/great-signal?src=lead-<code>` + a personal poster QR. `src=host` (the generic poster QR) and
  `src=lead-*` are counted per source (admin breakdown and daily report only).
- Invited by (23 Dec, migration 0016): `POST /api/hosts` takes an optional `invited_by_host_code` (another host's code, with or
  without `lead-`; letters, digits, hyphen, at most 21 characters, the longest code the worker makes). An unknown code is stored
  as `unverified` ("doğrulanmadı" in the CSV), never refused. CSV: `GET /api/admin/hosts?status=pending&format=csv`.
- Ambassador applications (23 Dec, migration 0016): `POST /api/ambassadors`, admin `/api/admin/ambassadors`; contract in
  `lib/ambassadors.ts`. **404 until `AMBASSADORS_ENABLED="true"`** (staging only until the privacy text covers it).
- `GET /api/hosts` → `{total, hosts:[{name, type, city, country}]}` with **approved** entries only, and `{total:null, hosts:[]}`
  until at least 10 are approved. The contact email and website are never public.
- Contact emails are used only for one thank-you and are **deleted on 31 January 2027** (Kerem, 30 Nov 2026): the daily cron
  (`0 3 * * *`) and every host request after that date set `contact_email` to NULL. Pledge aggregates have no personal data and
  are kept (the results page reads them); pledge rate-limit rows are deleted after 24 h.
- Admin (secret `ADMIN_KEY`, ≥ 32 chars; without it every admin path is 404). On staging the key is in
  `~/.config/roama/signal-quest-staging-admin-key` on Kerem's Mac (mode 600, not in any repository):

```sh
K=$(cat ~/.config/roama/signal-quest-staging-admin-key); W=https://roama-signal-quest-staging.keremeyubogluu.workers.dev
curl -s -H "X-Admin-Key: $K" "$W/api/admin/hosts?status=pending"                       # list (incl. email for the thank-you)
curl -s -H "X-Admin-Key: $K" -H 'Content-Type: application/json' -X POST "$W/api/admin/hosts" \
  -d '{"id":"<id from the list>","status":"approved"}'                                  # or "rejected"
curl -s -H "X-Admin-Key: $K" "$W/api/admin/pledges"                                     # per-src / per-lead / per-country counts
```

### "ROAMA for grown-ups" waitlist (roama.tech/grown-ups, Kerem 1 Dec 2026)

Website only (never the Kids app). `lib/grownups.ts`, routed in `cloudflare-worker.mjs` after hosts. Table `grownups`
(migrations `d1/pledges/0005_grownups.sql` then `0006_grownups_tr_marketing.sql`; **apply both, in order, before deploying this code**).
- `POST /api/grownups` `{email, consent:true, marketing?, lang, src?, token}`: allowed origins only, Turnstile, 5 tries per network per day
  (daily-salted HMAC key in `pledge_rate`, deleted after 24 h), email ≤ 254 chars, consent must be `true`, no other field.
  Stored: `id, email (trimmed, lower-case, UNIQUE), email_hash (HMAC, UNIQUE), lang, src (home | great-signal | direct | other),
  country (TR | other), marketing (0/1, separate optional news consent), created (UTC day)`.
  Türkiye (`request.cf.country == "TR"`): never emailed, only counted. `email` is NULL; only `email_hash` (HMAC-SHA-256 with
  `PLEDGE_HASH_SECRET`) is kept for de-duplication; marketing = 0. Same `{ok:true}`. Staging only: `GROWNUPS_COUNTRY_TEST_HEADER`
  lets `X-Test-Country: TR` simulate it (never set in production).
  A repeated email gets the same `{ok:true}` (no enumeration). Opt-in only: nothing is copied from pledges or hosts.
- Retention (proposal, Kerem decides): the list is deleted after the one email, at the latest after 31 Dec 2027
  (`GROWNUPS_DELETE_AT`; the daily cron and every waitlist request delete all rows from then on).
- Admin (same `X-Admin-Key`):

```sh
curl -s -H "X-Admin-Key: $K" "$W/api/admin/grownups"                     # {total, country{TR,other}, lang, src, marketing, days} — counts only
curl -s -H "X-Admin-Key: $K" "$W/api/admin/grownups?format=csv"          # email,lang,src,marketing,created (never TR rows)
curl -s -H "X-Admin-Key: $K" -X DELETE "$W/api/admin/grownups?email=a%40b.org"   # deletion request → {deleted:0|1}
scripts/grownups-report.sh [prod|staging]                               # prints the count (no emails)
```

## Architecture

- Next.js App Router renders the public campaign and challenge pages.
- The three owner-supplied activities and their exact artwork paths are maintained in `lib/challenge-content.ts` and `public/images/challenges/`. Public cards and deep links do not depend on challenge rows existing in PostgreSQL; published database content can override copy for a matching built-in slug, while the supplied artwork remains fixed.
- Prisma is the PostgreSQL access layer; versioned SQL lives in `prisma/migrations/`.
- Admin passwords are bcrypt hashes. Verification uses PostgreSQL `pgcrypto` so bcrypt work does not consume Workers Free request CPU. The database must permit this extension (Neon supports it); migrations enable it. Admin sessions are signed, eight-hour, HttpOnly cookies (`Secure` in production, `SameSite=Strict`). All admin API handlers re-check that the account still exists.
- Adult email verification uses Resend's HTTPS API. A cryptographically random, one-use token is sent only after a published challenge is selected; PostgreSQL stores only its SHA-256 hash, a keyed adult-email digest, the optional pseudonym, and a 20-minute expiry. Token consumption, one-star-per-digest enforcement, permanent number allocation, and the verified counter are transaction-safe. Star-verification email addresses are sent transiently to Resend and are not stored in the campaign database or used for marketing. The separate, optional Android launch list stores recoverable encrypted adult emails only after explicit notification consent.
- PostgreSQL-backed request buckets throttle email requests (5 per network key and 3 per email digest per hour), token redemption (10 per network key per hour), public star lookup (120 per network key per hour), and admin login (8 per 15 minutes). Network addresses are HMACed with `ABUSE_HASH_SECRET`; no raw address is stored. These security controls are separate from anonymous analytics. Cloudflare schedules cleanup of abuse hashes after 30 days, expired rate buckets after 24 hours, and expired email tokens after 24 hours.
- `POST /api/events` increments `AnonymousDailyCount` directly: event (with an allowlisted public page/mission label), UTC date, allowlisted source category and count only. There are no raw event rows, timestamps, IP/network hashes, user agents, cookies, visitor/session/referral IDs or fingerprints in analytics. Unknown source labels become `other`. No arbitrary UTM label can enter the counter. Counts are not unique visitors. The handler is same-origin and validates a closed vocabulary; it does not use per-network analytics rate buckets. Counts can include bots or repeated taps and never affect verified stars.
- The founder dashboard at `/admin` manages challenges and campaign content, targets, milestones, store URLs, and aggregate reports. CSV export contains aggregate challenge totals.

## App conversion funnel and Android prelaunch

- The campaign targets **ages 6–12**. Trying the three free activities needs no app, photos or sign-up. The optional adult email step claims a permanent web star; it is not a prerequisite for the success/app invitation.
- Challenge pages record `challenge_start` on explicit start and `challenge_complete` on the adult's completion report, once per mounted page. Completion shows the Pip app bridge, an attributed App Store link and grown-up share actions. Neither completion event creates a star.
- Every rendered App Store link uses `pt=129427648`, `ct=signalquest` and `mt=8`, including completion screens. Since 17 Nov 2026 the app is live on Google Play (`com.roama.kids`): Android devices see the official, localized Google Play badge (with the Google trademark notice) linking to the listing, iOS devices see the App Store button, desktop sees both. There is no email form or signup. The former endpoint returns HTTP 410 without reading the request body or changing existing records.
- Shadow Signal / Gölge İşareti uses the approved app mission The Great Signal / Büyük İşaret. Its maintained copy takes precedence over stale database overrides. Nighttime and outdoor steps require a grown-up.
- The Great Signal 2026 layer includes only accepted Shadow Signal stars first verified during `[2026-12-20T00:00:00+03:00, 2026-12-23T00:00:00+03:00)` (Europe/Istanbul). Recovery never re-dates a star. The map colors these stars blue, permits an event-only layer and exposes only positions and aggregate star/country counts, not event names or individual countries. Below 100 campaign stars the numeric star total remains hidden. Unknown countries are excluded, never invented. A contextual invitation appears only during the window.
- Cloudflare's coarse country header is saved privately at first verification in the existing nullable `Completion.countryCode` field. No precise location or child data is requested. No migration or backfill is required.
- Official icon and wordmark assets are copied from roama.tech. `node scripts/refresh-brand-assets.mjs` regenerates EN/TR sharing previews from those assets and the unchanged original challenge artwork. Homepage metadata intentionally uses these maintained branded previews rather than the old admin image override.
- The homepage and star-map total stay hidden until at least 100 verified adult stars exist. Below that, both show **Help us light the first 100 stars** and use the star-map visual. The visual marks only actual verified stars; it never creates registrations or substitutes a fabricated number.
- The “For Teachers & Clubs” section links teachers to `https://roama.tech/educators?utm_source=signalquest` for The Great Signal class pack and families to `https://roama.tech/explorer-kit?utm_source=signalquest` for the Explorer Kit. It does not link to missing local PDFs. The activities require no student account, name, email or other student data.
- Original challenge PNGs remain unchanged at their supplied paths. Pages serve WebP display derivatives; social previews include the current logo, localized campaign name and the complete original challenge artwork without cropping.
- Public channels are explicitly pinned by `?lang=tr` and `?lang=en`. A top-of-page **Türkçe / English** switch preserves the path, query and hash. Without `?lang=tr`, English is always the default, regardless of browser language.
- Request middleware forwards the selected language to the server layout. The initial HTML, headings, privacy information, instructions, safety/claim/share controls, star map, download cards and page metadata use that language; hydration does not start with the other channel. Turkish marketing copy uses maintained translations, not English-only admin overrides. Public user-created star names are not machine-translated.
- Each public page declares English/Turkish `hreflang` alternates and matching language canonicals; the sitemap lists both channels. **English text embedded in the three unchanged original challenge images remains the owner-approved exception**. Surrounding content uses the selected language.
- Language negotiation uses the edge `middleware.ts` convention intentionally: Next.js 16 deprecates its filename in favor of Node.js `proxy.ts`, but this OpenNext version labels Node middleware on workerd experimental/unsupported. Keep the supported edge runtime until the adapter supports the replacement reliably.
- Only an allowlisted `utm_source` from the current URL is used; internal links may carry that category. No attribution is saved in browser storage or attached to adult verification tokens. Shared challenge links use generic `utm_source=share`, never a unique referral code. The retired campaign sessionStorage key is removed without reading it on public page load.
- Anonymous analytics release: apply migration `202611140001_anonymous_daily_totals` before deploying the Worker, then run `npm run db:maintenance` immediately after deployment. Maintenance atomically converts recent legacy raw events into day/event/source totals and deletes all legacy raw rows (expired rows are not converted), clears legacy analytics network buckets and removes attribution from pending verification tokens. This never deletes or renumbers stars. The same SQL runs in daily Cloudflare maintenance; expired totals are also removed on event writes. Totals retain only the current UTC day and previous 29 days. Existing database backups remain subject to the provider's separate retention/access controls.
- Cloudflare account Web Analytics for `roama.tech` must remain **Disable**, not “Enable, excluding visitor data in the EU”. Its zone-level automatic injection also affected `signalquest.roama.tech`. Pages project `roama-tech-site` has no build analytics token/tag. Do not enable browser analytics when deploying; Cloudflare server/CDN statistics can remain enabled.
- `POST /api/android-waitlist` is closed (HTTP 410). No new waitlist records or signup events are created. Existing encrypted records and encryption helpers are retained; removing the form does not delete records.
- Waitlist records use `source=android_waitlist`, optional `completedChallenge` (the request field is `completed_challenge`, using the stable challenge slug), language, consent version/timestamp, expiry and UTM attribution (`utmSource` preserves the campaign source separately). Email encryption is AES-256-GCM with random IVs and an HKDF-derived, domain-separated key from the existing server-only `ADULT_EMAIL_HASH_SECRET`; the digest is also domain-separated from star verification. **Keep that secret stable and private.** Waitlist emails can only be decrypted server-side using `decryptWaitlistEmail` for an authorized launch notification or privacy request. No public/subscriber export route is provided.
- `android_waitlist_signup` is recorded by the signup transaction, not trusted from a browser event. `app_store_click` maps to the existing `STORE_CLICK` database event to retain report compatibility. The admin aggregate report automatically includes challenge starts, self-reported finishes and waitlist signups; it never includes subscriber emails.
- Waitlist records expire after 90 days. The local maintenance command and Cloudflare daily schedule remove expired records. Joining sends no email and does not change star-verification/marketing consent. Sending the single authorized launch notification and processing withdrawals at `info@roama.tech` are operator responsibilities, not an automatic bulk-mail job in this release.

### Deploying this funnel update

The additive `202610290001_android_waitlist` migration must be reviewed and applied to the intended database with `npm run db:deploy` **before** deploying this code (including its daily cleanup). It only creates the waitlist table/indexes and adds analytics enum values; it does not rewrite existing stars or verification records. Do not run it against production without owner approval. With the migration missing, new funnel events and waitlist writes fail explicitly; no signup is reported as successful. The existing `ADULT_EMAIL_HASH_SECRET` and `ABUSE_HASH_SECRET` must be available to the Worker. No new paid service, Resend domain, DNS change or additional secret is needed.

The ROAMA Kids fox logo was supplied directly by the owner. The shared brand component uses an optimized local WebP, with separate PNG browser and Apple touch icons derived from the same artwork. It replaces the temporary favicon taken from [roama.tech](https://roama.tech). The iOS App Store destination was verified against that official site; the default is `https://apps.apple.com/app/roama-kids/id6815158079`. The UI also retains its original constellation art. Challenge instructions and artwork are bundled locally; no participation data is seeded.

## Million-star sky and public names

- `/stars` is a separate, zoomable/pannable map with exactly **1,000 × 1,000** stable star positions. An initial 2,000 × 2,000 pixel texture contains exactly one million distinct star pixels; the browser does not create a million DOM elements. An overview shows regional density and recent discoveries, with enlarged glints from actual unlit positions to keep the sky legible below pixel resolution. Zooming in draws individual stars rather than enlarged square pixels and loads the visible regions. Buttons, keyboard panning, and star-number lookup are available alongside pointer navigation. Camera bounds keep the sky in view, including near the first and last stars.
- Only an accepted, adult-confirmed challenge completion lights a star. Empty positions are not fabricated participation. Each new completion receives a unique permanent number from a transactional counter; retries and conflicts roll back that reservation. The sky accepts at most **1,000,000** stars. Existing completions receive stable numbers in migration order.
- A fictional star name is optional (40 characters maximum). Named submissions require explicit public-name acknowledgement as well as adult completion confirmation. URLs, email addresses, markup, and long numeric identifiers are rejected. Input checks cannot identify every real name or inappropriate word: the interface prohibits personal details, but names appear immediately without pre-publication moderation at the owner's request.
- The challenge detail page collects an adult email, an optional fictional public pseudonym, and adult completion confirmation. After email verification, the reveal view offers a downloadable PNG, native share where available, a public star link, and the official App Store CTA. New and existing verified emails use the same generic request response; a verified existing email recovers its original star.
- Public `/api/stars` returns at most 400 regional counts and 500 recent stars. Individual 50 × 50 regions return at most 2,500 public `{starNumber, starName}` records. The browser fetches at most four regions concurrently and retains at most 32 regions, not every completion. Star data refreshes approximately every 30 seconds.
- Authenticated `/admin` → **Star names** lists named stars in pages of 50 and can remove a public name without deleting the completion or changing its number/count. Adults can contact `info@roama.tech` to request public-name removal or discuss a privacy request.

## Requirements

- Node.js 22 (Prisma 7 requires Node.js 20.19 or later; Node 22 is the recommended LTS line)
- Docker Compose for local PostgreSQL
- A standard PostgreSQL database for production (`DATABASE_URL`)

## Run locally

```sh
cp .env.example .env
```

Set `SESSION_SECRET`, `ABUSE_HASH_SECRET`, and `ADULT_EMAIL_HASH_SECRET` to different random values of at least 32 characters. For example, generate each with `openssl rand -base64 48` and store them only in your ignored local `.env` file. Keep `ADULT_EMAIL_HASH_SECRET` stable: rotating it prevents existing verified addresses from recovering their stars. The example database URL matches the included local Docker database.

```sh
docker compose up -d postgres
npm install
npm run db:generate
npm run db:deploy
npm run db:seed
npm run db:check
npm run dev
```

The campaign opens at `http://localhost:3000` with all three public challenge pages. Local `.env.example` defaults `STAR_CLAIMS_ENABLED=false`; production is enabled only after its sender, secrets, database schema and challenge records are verified.

The approved retention model keeps permanent star records and their keyed adult-email digest for the life of each star, solely to preserve recovery and one-star-per-email enforcement. The verified counter measures adult-email claims, not participating children. Only use a sender address whose domain is currently verified in the Resend account. Do not put API keys in the repository or frontend configuration.

## Initialize the first admin

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` privately in `.env`; use a unique strong password with at least 14 characters. Then run:

```sh
npm run admin:create
```

This command creates or rotates that account with a bcrypt password hash. There is no public admin registration endpoint. Remove `ADMIN_PASSWORD` from the environment after initialization. To rotate credentials later, set a new password and run the same trusted local command.

Sign in at `/admin`. Admin actions require the signed session cookie and a same-origin request. Configure `NEXT_PUBLIC_SITE_URL` to the exact public origin, including scheme, so the origin check matches.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Standard PostgreSQL connection string. Use a dedicated test database for tests. |
| `NEXT_PUBLIC_SITE_URL` | Canonical HTTPS site origin; used for metadata and same-origin mutation checks. |
| `SESSION_SECRET` | HMAC signing secret for admin sessions (32+ chars). |
| `ABUSE_HASH_SECRET` | Separate secret used to HMAC network keys for throttling (32+ chars). |
| `ADULT_EMAIL_HASH_SECRET` | Separate, stable HMAC key for one-way adult-email digests (32+ chars). |
| `RESEND_API_KEY` | Private server-side Resend API key used only for transactional verification messages. |
| `RESEND_FROM_EMAIL` | Sender name and address on a domain verified in the Resend account. |
| `RESEND_SENDER_DOMAIN_VERIFIED` | Set to `true` only after confirming the sender domain is currently verified in Resend; the provider remains authoritative and rejects unverified senders. |
| `STAR_CLAIMS_ENABLED` | Explicit opt-in for email verification and star creation; remains `false` in the local example and is enabled for production only after launch checks. |
| `ADMIN_EMAIL` | Initial admin account email used by `npm run admin:create`. |
| `ADMIN_PASSWORD` | Temporary initial/admin reset password; never commit or retain in deployment config longer than needed. |

Store URLs are editable in the authenticated Campaign tab. Only enter the actual ROAMA Kids listings. The service does not invent a store destination.

For Cloudflare, store `RESEND_API_KEY`, `ADULT_EMAIL_HASH_SECRET`, `ABUSE_HASH_SECRET`, and `SESSION_SECRET` as Worker secrets (for example with `wrangler secret put NAME`); set `RESEND_FROM_EMAIL`, `RESEND_SENDER_DOMAIN_VERIFIED=true`, and `NEXT_PUBLIC_SITE_URL` as Worker variables. Never paste secret values into chat or commit them.

## Database changes and maintenance

Create a development migration after changing `prisma/schema.prisma`:

```sh
npm run db:migrate
npm run db:generate
```

Apply committed migrations in a deployment:

```sh
npm run db:deploy
```

Run privacy cleanup daily from a trusted scheduled job:

```sh
npm run db:maintenance
```

It removes HMAC abuse hashes older than 30 days, rate-limit buckets older than 24 hours, and email-verification tokens more than 24 hours past expiry. Cloudflare deployments schedule equivalent SQL daily at 03:00 UTC through the Worker cron trigger; verify successful executions in Workers Logs. Other hosting providers still require an external schedule. Back up PostgreSQL on the provider’s supported schedule, encrypt backups, and periodically test restore into a separate database. Never point integration tests at production.

## Checks and tests

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

The database integration suite only runs when `TEST_DATABASE_URL` points to a dedicated database whose name contains `test`; otherwise those tests are skipped. For local integration tests, create the database once and apply migrations specifically to it:

```sh
docker compose exec -T postgres psql -U roama -d postgres -c 'CREATE DATABASE roama_test;'
DATABASE_URL='postgresql://roama:roama_local_dev@localhost:5432/roama_test?schema=public' npm run db:deploy
TEST_DATABASE_URL='postgresql://roama:roama_local_dev@localhost:5432/roama_test?schema=public' npm test
```

The suite checks accepted registration increments, sequential and simultaneous retry idempotency, concurrent distinct registrations, unique permanent star numbers, the million-star cap, name consent/validation, bounded public API responses, authenticated same-origin name removal, draft rejection, and database-backed rate limits. The bitmap and tile-partition tests verify exactly one million distinct positions, not a sampled or decorative approximation. Tests create and remove only their own uniquely named fixture records. Session signing, cookie flags, tamper rejection, and origin validation run without a database.

## Cloudflare Workers Free + Neon Free

The production app runs on the Cloudflare Worker `roama-signal-quest` at `signalquest.roama.tech`, with an OpenNext Cloudflare build and daily privacy-cleanup trigger. GitHub Actions runs checks but **does not deploy automatically**. After CI succeeds, `npm run cf:deploy` builds and publishes the Worker; verify the live routes and Worker logs afterward. A push by itself does not change production. The configuration provisions no R2, Images, or paid domain. A free `workers.dev` hostname is sufficient.

1. Create a **Neon Free** project. Save its pooled PostgreSQL URL in an ignored local `.env` as `DATABASE_URL`. Do not paste credentials into chat, commit them, or put them in `wrangler.jsonc`.
2. Generate separate random `SESSION_SECRET` and `ABUSE_HASH_SECRET` values (32+ characters each). Set `ADMIN_EMAIL` and a unique `ADMIN_PASSWORD` (14+ characters) locally.
3. Initialize the database with `npm run db:deploy`, `npm run db:seed`, `npm run admin:create`, and `npm run db:check`. The three public challenge activities are bundled with the app; no participation counts are fabricated.
4. Run `npx wrangler login`. The Worker name in `wrangler.jsonc` and its `WORKER_SELF_REFERENCE` service must match. The config retains `workers_dev: true` and declares `signalquest.roama.tech` as a Custom Domain; Wrangler provisions its DNS record and certificate on deployment, without changing the root site or email records.
5. Upload `DATABASE_URL`, `SESSION_SECRET`, `ABUSE_HASH_SECRET`, and `ADULT_EMAIL_HASH_SECRET` as Worker secrets. Add `RESEND_API_KEY` only after creating a sending-only Resend key restricted to `roama.tech`; never paste it into source, chat, or a plain variable.
6. Set `NEXT_PUBLIC_SITE_URL` as a Worker secret to `https://signalquest.roama.tech` and use the same value when building. `RESEND_FROM_EMAIL` and the verified-domain gate are set in `wrangler.jsonc` for the existing `info@roama.tech` sender. Keep the adult email HMAC secret stable so returning adults can recover their stars.
7. Run `npm run cf:deploy` only after CI passes and the required private secrets are present. This script sets the canonical site origin, runs the Cloudflare production build, and deploys with Wrangler; it does not migrate the database. For local Workers-runtime testing use `npm run cf:preview`; supply local runtime secrets through an ignored `.dev.vars` file. Plain `next dev` and the existing Node hosting path remain available.
8. Verify `/`, all three `/challenge/<slug>` pages, `/api/campaign`, `/privacy`, `/admin`, and an authenticated admin request. Confirm the sender and privacy disclosures, then check Workers CPU usage, logs, and the daily cleanup trigger. Remove the temporary `ADMIN_PASSWORD` from local configuration after storing it in a password manager.

Workers Free currently allows **100,000 requests/day** and **10 ms CPU per request**. Neon Free has its own compute/storage limits and may suspend inactive compute. Database wait time does not consume Worker CPU, but Next.js SSR, Prisma, and cold requests still must be measured on the deployed Worker. Moving bcrypt to PostgreSQL removes one known CPU hotspot; a successful build or local preview alone does **not** establish that all requests fit the free quota. Do not upgrade plans automatically; quota exhaustion can interrupt availability. Consult the current [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and Neon dashboard before launch.

In Workers, rate limiting uses Cloudflare's `CF-Connecting-IP` header and database pools do not retain used sockets between requests (`maxUses: 1`). Standard Node deployments preserve their existing pooling/proxy behavior. Never cache `/api/*` or `/admin` using a custom CDN cache-everything rule.

The schema generates separate Node and Cloudflare clients. The `@roama/prisma-client` alias defaults to Node for scripts, tests, and ordinary Next.js builds. `cf:build` selects the Cloudflare client with a Webpack module replacement, leaving its `.wasm?module` import for OpenNext/Wrangler to bundle statically. Workers prohibit the Node client's dynamic `WebAssembly.Module` compilation. The Cloudflare build uses Webpack to avoid Turbopack's overly broad WASM file tracing; ordinary Node builds retain their existing compiler.

Scoped npm overrides keep the adapter's `glob` dependency and the local preview runtime's `undici` dependency on patched releases within their existing major versions. Do not use `npm audit fix --force` to downgrade the deployment toolchain.

### Preview verification (2026-10-25)

- Deployed at [roama-signal-quest.keremeyubogluu.workers.dev](https://roama-signal-quest.keremeyubogluu.workers.dev).
- The public campaign API, real admin login, and authenticated reports/config/challenge APIs returned HTTP 200. Repeated and five concurrent public reads returned the real count of zero.
- Mobile width 390 px had no horizontal overflow; the canonical origin was correct.
- Twenty-seven automated tests passed using a separate `roama_test` database. A local Workers-runtime probe verified completion insertion, retry idempotency, cross-origin rejection, and scheduled cleanup without adding fake activity or completions to production.
- Browser checks covered named-star submission, the direct star receipt, unnamed completion from the challenge-detail page, admin name removal without deleting the star, zoom/pan, keyboard navigation, first/last star lookup, and modal Escape/focus restoration/reset. Layouts at 390, 666, and 1,440 px had no horizontal overflow. A responsive rule that hid the final odd-numbered challenge card on tablets was removed.
- The compiled Workers runtime also passed named completion, retry idempotency, consent/origin rejection, region reads, admin login, and name removal while preserving the accepted completion. Production `/stars`, public region reads, secure admin login, and the star-management API were verified; production participation remains zero.
- **CPU remains a launch blocker for a guaranteed free setup:** sampled live campaign API requests used approximately 22-252 ms CPU; one successful login used 470 ms and a reports request used 751 ms. These samples returned successfully but exceed the documented 10 ms Free request limit. The account's active subscription tier was not independently confirmed; no subscription was changed. Do not interpret successful requests as proof of Free-plan reliability.
- The owner chose to retain this deployment as a preview. Final challenge content, legal identity/contact, privacy review, and a public name-removal contact procedure remain outstanding. The official iOS App Store link is now connected; no Android listing has been invented. No paid plan was enabled by this setup.

## Alternative free hosting path

The least disruptive free-hosting target is **Netlify Free + Neon Free**. The existing app stays on the standard Next.js Node runtime, and Netlify's maintained OpenNext adapter supports the App Router, SSR, route handlers, and current stable Next.js releases. `netlify.toml` pins Node 22 and leaves framework adapter selection to Netlify's automatic detection.

1. Create a Neon project on the **Free** plan. Use its pooled PostgreSQL connection string (the `-pooler` host) as `DATABASE_URL`.
2. From a trusted local machine, set that Neon URL in the ignored `.env`, then run `npm run db:deploy`, `npm run db:seed`, and `npm run admin:create` to prepare the database and first admin. Never run tests against this database.
3. Connect the GitHub repository to a **Netlify Free** site. Keep the generated `*.netlify.app` address; no custom domain is needed.
4. Add `DATABASE_URL`, `SESSION_SECRET`, `ABUSE_HASH_SECRET`, and `NEXT_PUBLIC_SITE_URL` as private Netlify build/runtime variables. Set the site URL to the generated HTTPS `netlify.app` origin. Keep `ADMIN_EMAIL` and `ADMIN_PASSWORD` only in the trusted local environment used for `npm run admin:create`; remove `ADMIN_PASSWORD` after initialization. They are not needed by the deployed app.
5. Keep Netlify on Free with auto-recharge disabled, and keep Neon on Free. Netlify Free currently has a 300-credit monthly hard limit and pauses sites when it is reached. Neon Free currently includes 100 compute-hours and 1 GB storage per project, and suspends compute after inactivity. These ceilings prevent overage billing but can interrupt availability. Recheck plan terms before launch.

Netlify's Node function runtime avoids the Workers-specific 10 ms CPU constraint. Cloudflare deployment is now separately configured above; use measured Workers-runtime results to decide which free platform can reliably host this application.

Cloudflare and Neon are connected for the preview described above; the Netlify alternative has not been deployed. Do not select paid plans, add usage packs, enable auto-recharge, or attach a payment method for this $0 target. If a free quota is exceeded, accept interrupted availability rather than upgrading automatically.

## Privacy and launch review

The `/privacy` page describes this implementation and is not a claim of legal compliance. The campaign operator should review applicable rules for each market, analytics disclosures, data-subject requests and provider backup retention. Adult confirmation is a report of completion, not independent verification or universal legal parental consent.

Rate limits reduce automated bursts; they cannot prove that an activity occurred. Trust only proxy-supplied client address headers and configure the hosting proxy to strip untrusted incoming copies. Review aggregate suspicious-key counts as signals, not proof. No CAPTCHA is configured. There are no child accounts, uploads, comments, profile pages, or precise-location fields.

## Current limitations

- Docker is optional when using Neon. Database integration tests still require a separate database whose name contains `test`; never use the live campaign database for tests.
- Cloudflare Worker secrets are configured for Resend delivery, database access, abuse protection and adult-email hashing. The production Resend domain `roama.tech` is verified; a live transactional delivery check is required after changes. Official branding and the iOS App Store link are connected; no Android store URL has been verified.
- Analytics source attribution is stored, but reports currently show aggregate event totals rather than detailed campaign-source breakdowns.
- Abuse-rate limits are database-backed and Cloudflare client addresses are supported, but CAPTCHA and live abuse/load validation remain deployment tasks.
