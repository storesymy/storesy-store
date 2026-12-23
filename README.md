# Storesy Store

E-commerce platform on Cloudflare: custom-built MVC Worker API + React SPA, TypeScript end to end.

**Baseline (this milestone):** `/` (public storefront — a static document frozen on Publish), `/sign-up`, `/login`, `/home`, `/storefront`, `/p/{slug}` (public sales page — plain server-hosted HTML).

## Stack

| Layer | Choice |
| --- | --- |
| API | Cloudflare Worker, own-built MVC (Router → Context → Controller → Service → Model) |
| SPA | React 19 + Vite + React Router on **Cloudflare Pages** (`apps/frontend`) |
| Database | **D1** (SQLite) + **Drizzle ORM**, SQL migrations in `apps/api/db/migrations` |
| Sessions | **Durable Objects** (`SessionDO`), token stored hashed, HttpOnly cookie, **2h sliding window** (idle timeout) |
| Rate limits | **Durable Objects** (`RateLimitDO`), fixed windows per IP / per email |
| Config/flags | **KV** (binding present, used from phase 2) |
| Media/queues | **R2 + Queues** — reserved for phase 2 (not bound yet) |
| Contracts | `packages/shared` zod schemas used by both API and forms |
| UI kit | `packages/ui` reusable React components |

## Layout

```
apps/api        Cloudflare Worker (own MVC) + Drizzle schema + migrations + DOs
apps/frontend   Vite React SPA (Pages)
packages/shared zod schemas + API types + route table
packages/ui     reusable components (Button, TextField, Card, Shell, Alert)
.github         ci.yml (checks + multi-account production deploy)
```

## Local development

```bash
npm install
npm run db:migrate:local   # apply migrations to local D1
npm run dev                # wrangler dev (8787) + vite (5173), proxied
```

Open http://localhost:5173/sign-up — the SPA proxies `/api` (and `/p`, the public
sales-page documents) to the Worker, so cookies are same-origin.

| Script | What it does |
| --- | --- |
| `npm run dev` | API + frontend dev servers |
| `npm run typecheck` | TypeScript across all workspaces |
| `npm test` | Uptime tests only (see policy below) |
| `npm run build` | Production SPA build to `apps/frontend/dist` |
| `npm run db:generate` | Generate a new migration from Drizzle schema changes |
| `npm run db:migrate:local` / `db:migrate:remote` | Apply migrations to a locally configured D1 (CI uses the generated account config) |
| `npm run bootstrap:account -- smbiz` | Create/reuse one account's Cloudflare resources and print its GitHub Environment values |

## API surface

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | Uptime canary, no session/DB |
| GET | `/api/auth/signup-status` | Public: `{ open, message }` — whether the one-time first-user signup is still available |
| POST | `/api/auth/signup` | **First user only**: creates the install's `owner`; after that `403 signup_closed` with "Please get invites from admin". Rate limited 5/h per IP → `201` + cookie |
| POST | `/api/auth/login` | Rate limited10/15min per email → `200` + cookie, `429` + `Retry-After` |
| POST | `/api/auth/logout` | Revokes session → `204` |
| GET | `/api/me` | Current user → `200` / `401` |
| GET | `/api/shipping-zones` | Delivery rates (signed in) — zone/courier keys, price type, amount, status |
| POST | `/api/shipping-zones` | Create one rate per zone + courier → `201` / `409` duplicate / `422` |
| PATCH | `/api/shipping-zones/:uuid` | Edit a rate → `200` / `404` / `409` / `422` |
| DELETE | `/api/shipping-zones/:uuid` | Hard-delete a rate → `204` / `404` |
| GET | `/api/public/shipping-rates` | Signed-out rate card for the checkout — active keys/amounts, `requiresQuote`, courier labels + legacy `fallbackCents` |
| POST | `/api/public/shipping-quote` | Quote one allowlisted cart for a destination — flat zones, or a live MyParcel Asia domestic rate; rate-limited → `200` / `404` / `422` / `429` |
| POST | `/api/public/orders` | Place an order from a sales page's checkout — signed out, rate-limited, prices and shipping revalidated server-side → `201` / `404` / `409` / `422` / `429` |
| GET | `/api/orders` | Merchant's orders, newest first (`?page=spg_…` narrows to one page) |
| GET | `/api/orders/summary` | `{ toProcess }` — paid orders still unfulfilled, used by the sidebar badge |
| GET | `/api/orders/to-process` | Paid-but-unfulfilled orders, full list shape, for `/fulfilment` |
| GET | `/api/integrations` | Integration instances — **admin-only** (`401`/`403`); reads carry masked hints (`••••1234`), never a secret |
| POST | `/api/integrations` | Create = connect: provider + name + fields validated against the shared catalogue; secrets AES-GCM encrypted at rest → `201` / `422` |
| PATCH | `/api/integrations/:uuid` | Rename / rotate credentials / update config — omitted keys stay unchanged (blank secrets are refused) → `200` / `404` / `422` |
| DELETE | `/api/integrations/:uuid` | Hard-delete an instance → `204` / `404` |
| POST | `/api/integrations/:uuid/verify` | **Admin-only** setup check (MyParcel Asia): proves the stored key decrypts in this environment and asks for one sample quote — never returns a secret |
| POST | `/api/integrations/gmail/oauth/start` | Begin Google sign-in (optional `{ integrationUuid }` to reconnect) → `{ url }`; `400 gmail_oauth_not_configured` until the OAuth client is set |
| GET | `/api/integrations/gmail/oauth/callback` | Google's return trip — validates the single-use `state`, exchanges the code, encrypts the refresh token, then answers with an HTML redirect page (`?gmail=connected` / `?gmail=error`) |
| GET | `/api/integrations/gmail/oauth/pending` | The confirmation dialog's data — email, scopes, suggested name; **never a token** → `200` / `404` |
| POST | `/api/integrations/gmail/oauth/complete` | Save: writes the Gmail row from the pending flow and deletes it → `201`-style `200` / `404` |
| DELETE | `/api/integrations/gmail/oauth/pending` | Cancel: drop the pending flow and its cookie → `204` |
| GET | `/:slug` | Public sales page — the stored HTML document, signed out, counts visits |
| GET | `/*` | Anything else — branded HTML `404` (retired `/p/<slug>` links, typo'd paths); JSON under `/api/` |

Errors always return `{ "error": { "code", "message", "fields"? } }`.

## Gmail — connect with Google sign-in

Gmail is the one **OAuth** provider: `POST /api/integrations` refuses it, and
the card opens a sign-in dialog instead of a credential form. Only
`https://www.googleapis.com/auth/gmail.send` is requested, so Storesy can send
mail but never reads the mailbox.

### Flow

```
Gmail card "+"  →  Connect Gmail  →  Sign in with Google
      → Google consent
      → /api/integrations/gmail/oauth/callback   (code + single-use state)
      → token exchange + userinfo
      → pending row (encrypted refresh token) + HttpOnly cookie
      → /integrations?gmail=connected
      → confirmation dialog (account, permission, name)
      → Save  → integration row written, pending row deleted
```

Nothing exists until **Save**. Cancel, expiry (10 minutes) or a closed tab
simply deletes the pending row; the refresh token is encrypted with
`INTEGRATIONS_KEY` and is never returned to the browser or logged.

### Google Cloud setup (once, shared by every deployment)

1. Create a Google Cloud project and enable the **Gmail API**.
2. Configure the **OAuth consent screen** (External, unless you are on Google
   Workspace and want an Internal app).
3. Add the scopes `openid`, `email` and
   `https://www.googleapis.com/auth/gmail.send`.
4. Create an OAuth client (**Web application**) and add the redirect URIs —
   exact match, one per environment:

   ```text
   http://localhost:5173/api/integrations/gmail/oauth/callback
   https://smbiz.pages.dev/api/integrations/gmail/oauth/callback
   https://kakbelle.pages.dev/api/integrations/gmail/oauth/callback
   https://drhasseenah.pages.dev/api/integrations/gmail/oauth/callback
   https://store.drhasseenah.com/api/integrations/gmail/oauth/callback
   ```

5. Copy the client ID and secret into each GitHub Environment:

   | Name | Kind | Value |
   | --- | --- | --- |
   | `GOOGLE_CLIENT_ID` | Variable | the OAuth client ID |
   | `GOOGLE_CLIENT_SECRET` | Secret | the OAuth client secret |

   CI renders the ID into the Worker config and sets the secret with
   `wrangler secret put GOOGLE_CLIENT_SECRET`. Locally both live in
   `apps/api/.dev.vars`.

### Verification caveat

`gmail.send` is a **sensitive** scope. Until the OAuth app is verified and
published:

- only accounts listed as **Test users** can connect, and
- refresh tokens expire after **7 days**, so every connection needs a
  weekly re-approval.

Verification is required for a production store. An Internal (Google
Workspace) app avoids external verification but only works for accounts in
that Workspace.

### Reconnect

A revoked or expired grant shows as `502 email_send_failed` with
"Gmail access expired or was revoked. Reconnect Gmail." The details dialog's
**Reconnect** button restarts the same handshake against the existing row and
swaps the refresh token in place — the row keeps its name and history.

## Public sales pages (`/<slug>`)

The page a customer lands on is a plain HTML document — a crawler reads the
title, OG tags and every section without running a byte of JavaScript. The
SPA builds it on every save (`lib/salesPageDocument.ts`: SEO/OG `<head>`,
Google Fonts, section styles inlined, sections rendered with FAQ answers open
and carousel slides stacked) and sends it as `document`; the Worker stores it
in R2 (`salespages/<spg-uuid>/page.html`, path only in D1) and streams it at
`GET /:slug` — `no-store`, visits counted through the counter DO. A
complete imported document ships untouched; a page with no stored document,
or a closed one, serves a plain titled shell.

The address sits at the **root**, next to the app's own routes, the static
bundle and `/api`, so one classifier arbitrates:
`packages/shared/src/routing.ts` decides whether a path belongs to the API,
the build, the SPA shell or a page — and the Pages Function
(`apps/frontend/functions/[[slug]].ts`), the dev middleware
(`vite.config.ts`) and the slug schema all read that same list, so a page can
never shadow `/login` and never works locally but 404s after deploy.
Forwarding `/api/*` through that function also means the whole API is
proxied, not just the two endpoints a Pages Function used to cover. Reserved
slugs are refused at creation. `public/_routes.json` keeps `/assets/*` out of
the function, so bundle requests stay on the static tier instead of each one
invoking it.

The old `/p/<slug>` shape is retired: those links fall through to `GET /*`
and get the branded `404` document rather than a redirect.

## Checkout on the public page

When a page's Checkout tab is set to "Show Checkout" and has products picked,
the stored document carries a checkout block: real markup (product cards with
prices, cart, customer form — readable and crawlable with scripts off) plus
one small inline script that adds the cart behaviour. The script keeps the
cart in `localStorage` per page and submits to `POST /api/public/orders`
(same-origin; production forwards it through
`apps/frontend/functions/api/public/[[path]].ts`, and product images through
`…/api/images/[[path]].ts`). The API never trusts the page's prices: it
recomputes every line from its own rows and answers `409 price_changed` when
the document's baked total no longer matches (the script then reloads the
page).

Shipping comes from **Shipping Zone**. The most specific active rate for the
buyer's destination wins — state → Peninsular/Sabah-Sarawak → All State for
Malaysia, or the country zone elsewhere. Flat rows charge their stored amount;
`Follow API` rows ask **MyParcel Asia** for a live domestic quote, and
`API + Markup` adds the stored amount to that quote. Within a zone the cheapest
usable courier wins; the cart shows the courier, e.g. `Shipping (J&T)`.

Live rate rules:

- Domestic Malaysia only. International API rows are skipped; international
  flat rows still work.
- Parcel weight is the greater of actual and volumetric weight
  (`L×W×H/5000`) per unit, summed over the cart. Missing weight **and**
  dimensions blocks API pricing; a configured flat row in the same zone can
  still be used.
- MyParcel Asia needs a connected integration. Saving the connection reads the
  account's **sender name, phone, email, address, postcode and state** from
  MPA's `/user` profile; API-only zones and AWB booking use those saved
  details. Without them, API-only zones are refused.
- A provider failure is refused — it never silently falls back to a broader
  flat rate. A flat row in the same zone is a valid alternative.
- With no active zones at all, the legacy RM10.00 flat keeps an unconfigured
  store selling; once any zone exists, an uncovered destination is refused.

Each order snapshots the exact shipment method: the selected
`shipping_zones` row, the MyParcel Asia account row used, the MPA provider
code/label, quoted vs charged amounts, transit/send metadata, and the parcel
weight/dimensions. The merchant order page shows the courier, provider,
service, transit estimate and parcel; the internal row ids stay in the order
JSON for the later fulfilment/booking step.

Saving or deleting a zone rebuilds every page's stored document so an old page
cannot keep submitting the previous total.

After entering the MyParcel Asia credentials, use **Verify Connection** on the
integration: it proves the stored API key decrypts with this environment's
`INTEGRATIONS_KEY` and returns a sample quote. A key encrypted under an older
key cannot be recovered — re-enter the API Key and API Secret, then save.

Orders land as `pending` rows; the merchant reads them at
`GET /api/orders` (sidebar → **All Orders**). The sidebar's **Order to Process**
item carries a red count of paid-but-unfulfilled orders and opens
`/fulfilment`, the fulfilment queue. That table has **Pending / Selected /
Batches** views and shows NO, Customer, Send To (state for Malaysia, country
elsewhere), Courier, Quantity (`3 items`), Total KG, and Add to Selected.
Adding an order moves it from Pending into Selected; the Selected tab carries
a black count of the staged orders and reveals the **Generate AWB** action at
the far right of the tab row. Total KG comes from the shipment snapshot's
parcel (flat/legacy orders without one show `—`). A successful Generate AWB
saves each tracking number, marks the shipment **fulfilled**, and writes one
**batch**; the Batches tab carries a black batch count and lists Date, Total
Order, Courier and a Print AWB action that opens MyParcel Asia's combined
consignment-note PDF for the batch in a new tab.
The count refreshes on navigation, after a fulfilment change, when the tab
becomes visible, and on a 60-second poll. Imported/complete documents ship
untouched — no checkout is injected into them.

**User management.** Owner/admin accounts open **User** in the sidebar
(`/users`): search, 30 per page, Group/Status/Manage. **Invite User** creates a
pending account with a group (Admin or Staff) and per-menu sidebar access, then
emails a 48-hour link through the first connected Gmail/Cloudflare Email
integration. The invitee reviews their access at `/invite/:token`, sets a
password and is signed in immediately. Menu access is enforced by the API and
the SPA route guard, not just hidden in the sidebar; Owner always has every
menu, and only the Owner can invite or manage another Admin.

## Repo policies

**Tests — uptime and money only.**
Tests are written only for (1) things that break the system if they fail, and
(2) logic that affects money/profit. Nothing else gets a test unless explicitly
requested. Today that is `apps/api/test/auth.smoke.test.ts` (the full request
path: router → middleware → D1 → DOs → cookie). No coverage targets.

**Migrations — non-destructive.**
Applied SQL migrations are immutable: never edit or delete a file in
`apps/api/db/migrations`. Change the Drizzle schema, run `npm run db:generate`,
and commit the new file. CI fails any PR that modifies an existing migration.
Durable Object classes in `wrangler.jsonc` are append-only (`migrations` block:
add only). New Durable Objects on the Workers Free plan must be created with
`new_sqlite_classes`. Deploys are forward-only; app code tolerates old + new
schema.

**Deploy — every push to `main`.**
`.github/workflows/ci.yml` is the single pipeline: PRs and pushes run
typecheck → tests → build (plus the migration-immutability guard on PRs). On a
push to `main` (or a manual dispatch from `main`), the same build artifact is
deployed to every account in the matrix:

```
checks ──► deploy matrix ──┬── smbiz
                           ├── kakbelle
                           └── drhasseenah
```

Accounts are fully isolated Cloudflare stacks. Every account in the matrix
deploys the same build with its own D1/KV/R2/Pages resources. Deployments are
serialized across pushes
(`cancel-in-progress: false`); the accounts in the matrix deploy in parallel.

Within each account the order is fixed:

1. apply D1 migrations (`--remote`),
2. deploy the API Worker,
3. set the Worker secrets,
4. point Pages at the Worker (`API_ORIGIN`),
5. deploy the SPA to Pages,
6. health-check `<pages-url>/api/health`.

## Cloudflare accounts

| | smbiz | kakbelle | drhasseenah |
| --- | --- | --- | --- |
| GitHub Environment | `smbiz` | `kakbelle` | `drhasseenah` |
| Worker | `storesy-api` | `storesy-api` | `storesy-api` |
| D1 | `storesy` | `storesy` | `storesy` |
| KV | `storesy-kv` | `storesy-kv` | `storesy-kv` |
| R2 | `storesy-images` | `storesy-images` | `storesy-images` |
| Pages project | `smbiz` | `kakbelle` | `drhasseenah` |
| SPA URL | `https://smbiz.pages.dev` | `https://kakbelle.pages.dev` | `https://drhasseenah.pages.dev` |

Worker, D1, KV and R2 names are account-scoped, so they can stay the same in
every account. Pages project names become public `*.pages.dev` hostnames, so
each account uses its project label.

## Turning on smbiz — UI walkthrough

### 1. Create the Cloudflare API token (Cloudflare dashboard)

1. Open the Cloudflare dashboard while signed in to the **smbiz** account.
2. Go to **Manage Account → Account API Tokens → Create Token**.
   On older accounts this lives under **My Profile → API Tokens**.
3. Choose **Create Custom Token** and grant:
   - Account → Workers Scripts → Edit
   - Account → Workers KV Storage → Edit
   - Account → D1 → Edit
   - Account → Workers R2 Storage → Edit
   - Account → Cloudflare Pages → Edit
   - Account → Account Settings → Read
4. Create the token and copy it once. Cloudflare will not show it again.

Copy the **Account ID** too: open **Workers & Pages** and read it from the right
sidebar, or copy the ID from the dashboard URL
(`dash.cloudflare.com/<account-id>/...`).

> **There is no repository file for the Cloudflare token.** Never put it in
> `wrangler.jsonc`, `.dev.vars`, or any committed file. It goes into a GitHub
> Environment secret in step 5.

### 2. Bootstrap the account (one terminal command)

From the repository root:

```bash
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  npm run bootstrap:account -- smbiz
```

The script creates or reuses the account's D1 database, KV namespace, R2 bucket
and Pages project. It prints the values you will paste into GitHub in steps 4
and 5, including:

```text
CLOUDFLARE_ACCOUNT_ID
WORKER_NAME
D1_DATABASE_ID
KV_NAMESPACE_ID
R2_BUCKET_NAME
PAGES_PROJECT_NAME
WORKERS_SUBDOMAIN
WEB_ORIGIN
```

If your account token can use Workers but cannot read the `/workers/subdomain`
endpoint, pass the known value directly:

```bash
WORKERS_SUBDOMAIN=nbrobot \
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  npm run bootstrap:account -- smbiz
```

### 3. Create the GitHub Environment (GitHub UI)

1. Open the repository on GitHub.
2. Click **Settings** in the repository's top navigation.
3. In the left sidebar click **Environments**.
4. Click **New environment**.
5. Name it exactly **`smbiz`** and click **Configure environment**.

If `smbiz` already exists, just click it.

### 4. Add the Environment variables (GitHub UI)

Still on **Settings → Environments → smbiz**:

1. Find **Environment variables**.
2. Click **Add variable**.
3. Enter the name and value from the bootstrap output.
4. Click **Add variable** again for each row below.

| Name | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | the smbiz account ID |
| `WORKER_NAME` | `storesy-api` |
| `D1_DATABASE_ID` | from the bootstrap output |
| `KV_NAMESPACE_ID` | from the bootstrap output |
| `R2_BUCKET_NAME` | `storesy-images` |
| `PAGES_PROJECT_NAME` | `smbiz` |
| `WORKERS_SUBDOMAIN` | from the bootstrap output, without `.workers.dev` |
| `WEB_ORIGIN` | `https://smbiz.pages.dev` (or the exact value printed) |

To change one later: **Settings → Environments → smbiz → Environment variables
→ the variable's pencil/Update button**.

### 5. Add the Environment secrets (GitHub UI)

Still on **Settings → Environments → smbiz**:

1. Find **Environment secrets**.
2. Click **Add secret**.
3. Name it `CLOUDFLARE_API_TOKEN`, paste the token from step 1, click **Add secret**.
4. Click **Add secret** again for `INTEGRATIONS_KEY`.

`INTEGRATIONS_KEY` must be a random 32-byte base64 value, unique per account.
Generate one locally, for example:

```bash
openssl rand -base64 32
```

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | the token copied from the Cloudflare dashboard |
| `INTEGRATIONS_KEY` | a fresh `openssl rand -base64 32` value |

GitHub never shows a secret value again. To replace one, use the **Update**
button next to it. Changing a secret is a replacement, not an edit.

> Use **Environment secrets**, not **Settings → Secrets and variables → Actions →
> Repository secrets**. The deploy job selects `environment: smbiz`, and only
> environment-scoped values are visible to it.

### 6. Run the first deployment (GitHub UI)

1. Open the repository's **Actions** tab.
2. Select **CI & Deploy** in the left sidebar.
3. Click **Run workflow**.
4. Choose branch **main** and click **Run workflow**.

The run executes checks, then deploys every environment in the matrix
(`smbiz`, `kakbelle`, `drhasseenah`). After it succeeds, every push to `main`
deploys them automatically.

### Adding another account later

Repeat steps 1–6 with the matching label, then add it to the matrix in
`.github/workflows/ci.yml`:

```yaml
matrix:
  environment:
    - smbiz
    - kakbelle
    - drhasseenah
```

### GitHub Environment contents

Variables:

```text
CLOUDFLARE_ACCOUNT_ID
WORKER_NAME          # storesy-api
D1_DATABASE_ID
KV_NAMESPACE_ID
R2_BUCKET_NAME       # storesy-images
PAGES_PROJECT_NAME   # smbiz / kakbelle / drhasseenah
WORKERS_SUBDOMAIN    # just the subdomain, e.g. "smbiz" (before .workers.dev)
WEB_ORIGIN           # https://<pages-subdomain> (bootstrap prints the exact value)
```

Secrets:

```text
CLOUDFLARE_API_TOKEN
INTEGRATIONS_KEY     # unique per account
```

Optional:

```text
INTEGRATIONS_KEY_PREV   # only while rotating the key
API_ORIGIN              # optional override; normally derived from the Worker + subdomain
PAGES_BRANCH            # default: main
```

The deploy workflow renders `apps/api/wrangler.deploy.jsonc` from the committed
`apps/api/wrangler.jsonc`, injecting the account's IDs and origins. The generated
file is gitignored and contains no secrets. `API_ORIGIN` is then set on the Pages
project by CI, so the Pages dashboard needs no manual environment variables.

The API's CSRF guard allows state-changing requests when the browser `Origin`
matches the public origin stamped by the root Pages Function. The Pages
Function overwrites `X-Storesy-Public-Origin` with the host the browser actually
visited, so any custom domain attached to the Pages project — and its
`*.pages.dev` URL — is treated as same-origin automatically. It does not need to
be listed in `WEB_ORIGIN` for login or API writes, and attaching more custom
domains needs no Worker redeploy.

`WEB_ORIGIN` is still the explicit allowlist (exact origins or `*.` subdomain
wildcards, comma-separated) for cross-origin callers, and its first concrete
entry is used for invitation links, the Gmail OAuth fallback and the health
check. Scheme and port must match a wildcard, and the apex does not match:

```text
WEB_ORIGIN=https://store.drhasseenah.com,https://drhasseenah.pages.dev,https://*.drhasseenah.com
```

Entries containing `*` are skipped for link building. Wildcards match any
subdomain depth, e.g. `https://*.drhasseenah.com` matches
`https://shop.drhasseenah.com` and `https://a.b.drhasseenah.com`. List the
concrete primary origin first.

Cross-origin or direct requests whose `Origin` is not same-origin, proxied by
the Pages Function, or allowlisted fail with `csrf_rejected` (“Request origin is
not allowed”). Gmail OAuth still requires each custom domain's exact callback
URL to be registered in Google Cloud (`https://<domain>/api/integrations/gmail/oauth/callback`).

> **Do not wildcard shared hosting domains such as `https://*.pages.dev`.**
> Anyone can create a Pages project under `pages.dev`, and projects there are
> same-site with each other, so a wildcard would trust an attacker's project.
> List each own project origin exactly instead. Only wildcard a domain whose
> every subdomain you control.

### Rotation and rollback

- **Key rotation:** set `INTEGRATIONS_KEY_PREV` to the old key, rotate
  `INTEGRATIONS_KEY`, deploy, then remove `INTEGRATIONS_KEY_PREV`. The next
  deploy also deletes it from the Worker.
- **Code rollback:** revert the commit and push; all configured accounts deploy
  the reverted code. Worker versions and Pages deployments can also be rolled
  back in the dashboard.
- **Migrations are forward-only.** D1 captures a backup before applying; use
  Time Travel if a data restore is ever needed. Never edit an applied migration.

## Phase 2 (not in baseline)

Stores / orders / products / inventory / fulfilment CRUD, email verification &
password reset (Queues + provider), email templates, payment gateway
integrations, R2 media, OAuth login — money-touching logic gets tests.
