---
name: migrate-from-gadget
description: Move a Shopify app built on Gadget (gadget.dev) to a standard Shopify CLI app hosted on ShopHost, before Gadget shuts down on March 31, 2027. Use when the user mentions Gadget, gadget.app, ggt, the Gadget shutdown, or wants to move, migrate, export or rescue an app from Gadget. Covers pulling the code, planning, rewriting it on the Shopify React Router template, exporting the data, testing, and switching the live app over without merchants reinstalling.
---

# Migrate a Gadget app to ShopHost

Gadget announced its shutdown on November 9, 2026. Support ends at the end of 2026, and on **March 31, 2027** every Gadget app stops running, database included. This skill moves a Gadget Shopify app to plain Shopify CLI code (the React Router template, Prisma and SQLite) that the user owns outright, hosted on ShopHost.

**Status: beta.** The steps follow Gadget's documentation as of December 2026, but this skill has not yet migrated a real Gadget app. Tell the user that once, say plainly when a step behaves differently from what is written here, and adapt.

The migration is a rewrite, not a copy: Gadget's framework (`gadget-server`, `@gadgetinc/react`, synced models, Gelly filters) doesn't exist outside Gadget. Most apps are small, so the rewrite is usually a few hours of your work. The live app keeps running on Gadget until the final switch in Phase 6, and the switch can be undone until Gadget shuts down.

Two other skills do part of the work:
- `deploy-shopify-app` (this plugin) for creating, deploying and fixing the ShopHost app. Its CLI is `scripts/shophost.mjs` in that skill's directory; this file calls it `shophost`.
- The Shopify plugin's `shopify` skill, if installed, for Admin GraphQL queries and Polaris components. Validate generated GraphQL with it when you can.

## Phase 0: Tools and access

1. `node --version` is 22 or later. `shopify version` works. Check ShopHost: `shophost whoami` (Step 0 of `deploy-shopify-app`).
2. Gadget CLI: `npx ggt@latest whoami`. If not logged in, the user runs `npx ggt@latest login` in their own terminal (it opens a browser).
3. Ask the user for the app's **slug** (the part before `.gadget.app`) and the store or stores it's installed on.

## Phase 1: Get the production code

Work in a new folder next to the user's projects, for example `<app>-migration/`:

```
mkdir <app>-migration && cd <app>-migration
npx ggt@latest dev ./gadget-source --app <slug> --env development
```

`ggt dev` keeps a two-way sync running. Run it in the background, wait until files appear in `gadget-source/` (`api/` and `web/`), then stop it. **Production can differ from development**, and production is what merchants use, so pull it:

```
cd gadget-source && npx ggt@latest pull --env=production --force && cd ..
```

If `ggt` behaves differently (for example, `pull` can't select production), tell the user, and ask them to confirm in the Gadget editor that development matches production before you continue.

Never edit `gadget-source/`. It's the reference copy.

## Phase 2: Inventory and plan

Read the whole app, then write `<app>-migration/MIGRATION.md` with these sections and show it to the user. **Get their approval before writing code.**

| Section | Where to look | What to record |
| --- | --- | --- |
| Shopify app | `shopify.app.toml` and `shopify.app.<env>.toml` | Production `client_id`, scopes, webhook topics, app proxy, compliance webhooks. Apps on framework versions before 1.7 may have no TOML; then scopes are in `settings.gadget.ts` and webhook topics in action `options.triggers` |
| Data models | `api/models/<model>/schema.gadget.ts` | Each custom model, its fields, relations and validations. Mark Shopify models (`shopify*`) separately |
| Shopify data used | `shopify*` model folders, and code calling `api.shopifyX.findMany` | Which synced Shopify data the app reads, and how |
| Model actions | `api/models/<model>/actions/*` | Custom logic in `run` / `onSuccess` beyond default create, update and delete |
| Global actions | `api/actions/*` | What each does, and its trigger: called from UI, Shopify webhook (`triggers.shopify`) or scheduler (`triggers.scheduler`) |
| Background work | `api.enqueue(` anywhere | What is enqueued, and how long it takes |
| HTTP routes | `api/routes/**` | Path, method, who calls it (app proxy, external service, frontend) |
| Frontend pages | `web/routes`, `web/components` | Each page, the data it shows and the actions it calls |
| Permissions | `accessControl/` | Roles and row filters, usually `shopId == $session.shopId` |
| Config | `config.` in code, and environment variables in the Gadget editor | Every variable name. Ask the user for values later; never guess |
| Extensions | `extensions/` | Theme, checkout and other Shopify extensions. These move over unchanged except URLs |
| Data size | Gadget editor, or a count query | Rough record counts per custom model |

Then state the plan: what each item becomes (use `references/translation.md`), what can't move yet, and how the switch will work.

**Works differently on ShopHost, so plan for it:**
- **Scheduled actions** (`triggers.scheduler`) become ShopHost scheduled jobs: a `shophost.jobs.json` entry plus a route. Follow `references/scheduled-jobs.md` in the `deploy-shopify-app` skill. Schedules are in UTC.
- **Background jobs.** `api.enqueue` work that finishes in under about 20 seconds can run inline in the webhook or request. Longer work goes into a `Job` table that a scheduled job drains in batches (the "work queue" pattern in the same reference). It then starts within a few minutes, not instantly; tell the user.

**Not supported on ShopHost yet, so say it up front:**
- **Postgres-specific features**, such as vector fields or very large tables (over about a million rows). The target database is SQLite.

## Phase 3: Build the new app

1. Scaffold the template next to the source:
   ```
   git clone --depth 1 https://github.com/Shopify/shopify-app-template-react-router <app>-shophost
   cd <app>-shophost && rm -rf .git && npm install
   ```
   Then make the database change from `deploy-shopify-app` Step 2.1: set `url = env("DATABASE_URL")` and add `DATABASE_URL="file:dev.sqlite"` to `.env`.
2. Translate the app, following `references/translation.md`, in this order:
   1. Prisma models, then `npx prisma migrate dev --name gadget_import`.
   2. Server logic: model actions and global actions become plain functions in `app/models/*.server.ts` and `app/lib/*.server.ts`.
   3. Webhooks: handlers in `app/routes/webhooks.*.tsx`, subscriptions in `shopify.app.toml`.
   4. HTTP routes and app proxy routes.
   5. Admin pages: `web/` pages become `app/routes/app.*.tsx`.
   6. Extensions: copy `extensions/` over, and replace any `*.gadget.app` URL.
3. Copy scopes, webhook topics (with the new relative `uri`s), the app proxy and compliance topics into `shopify.app.toml`.
4. Every query on shop data must filter by the current shop (`where: { shop: session.shop }`). This replaces Gadget's Gelly row filters. Check it twice; it's what stops one store from seeing another's data.
5. `npm run build` must pass. Run the `deploy-shopify-app` preflight (Step 2).

## Phase 4: Move the data

1. In the Gadget editor, under **Settings → API Keys**, the user creates an API key with **access control turned off** for the production environment. They set it in their own terminal, so it doesn't land in the chat, and run the export there, or ask you to run it with the variable already exported:
   ```
   export GADGET_API_KEY=gsk-...
   node <this skill's base directory>/scripts/export-gadget-data.mjs --app <slug> --env production --source ./gadget-source --out ./gadget-export
   ```
   It writes one NDJSON file per custom model, plus `shopifyShop.ndjson` (shop ID, domain and name, used to turn `shopId` into a shop domain) and `manifest.json` with the counts. Shopify-synced models are skipped: the new app reads Shopify data from the Admin API.
2. Write `<app>-shophost/scripts/import-gadget-data.mjs`. It reads the NDJSON files, maps each record to the new Prisma models (keep Gadget's `id` values as string IDs so relations stay intact, and replace `shopId` with the shop's `myshopifyDomain`), and writes them to a fresh SQLite file:
   ```
   rm -f /tmp/import.sqlite && DATABASE_URL=file:/tmp/import.sqlite npx prisma migrate deploy
   DATABASE_URL=file:/tmp/import.sqlite node scripts/import-gadget-data.mjs ../gadget-export
   ```
3. Compare the record counts with `manifest.json` and spot-check a few records with the user.
4. The database goes to ShopHost in Phase 5, after the app exists.

**Shop tokens:** by default they are not exported. After the switch, each store gets a new session the first time someone opens the app in the Shopify admin. That's fine for one store. For a public app on many stores, webhook handlers that call the Admin API will fail for a store until it reopens the app. Then discuss with the user whether to export tokens with `--include-shop-tokens` and import them into the `Session` table (`id` = `offline_<shop domain>`, `isOnline` false). Gadget moved shops to expiring tokens in October 2026, and the refresh-token field names aren't documented, so inspect the export before relying on it.

## Phase 5: Test with a separate app

Never test against the live Shopify app. Using `deploy-shopify-app`:

1. Create a **staging** production config. The user runs `shopify app config link --config staging` in their terminal and creates a new app named "<App> staging". Deploy with `shophost create "<app>-staging"`, `secrets sync-shopify --config staging`, the URLs in `shopify.app.staging.toml`, then `shophost deploy` and `shopify app deploy --config staging --allow-updates`.
2. Load the imported data: `shophost db push /tmp/import.sqlite --yes`.
3. Install the staging app on a development store (`shopify store create dev`), and walk through every page and action from `MIGRATION.md` with the user. Data is scoped by shop domain, so imported records only show for the stores they belong to. To see real data, test on a development store whose domain you put in a copy of the import.
4. Fix, redeploy, repeat. When the user is satisfied, delete the staging app (`shophost destroy --yes` in its folder) or keep it for future testing.

## Phase 6: Switch the live app

This moves real merchants. Agree on a time with the user, ideally when the app is least used. Confirm each step before running it.

1. Link the **existing** production Shopify app, the one Gadget uses, so merchants don't reinstall:
   ```
   shopify app config link --client-id <production client_id from Phase 2> --file-name shopify.app.production.toml --no-input
   ```
   Then make it match `shopify.app.toml` (Step 3.5 of `deploy-shopify-app`).
2. `shophost create "<app>"`, `shophost secrets sync-shopify --config production`, set the hosted URLs in `shopify.app.production.toml`, then `shophost deploy`. Nothing points to it yet.
3. **Freeze and copy the data.** Ask the user to pause any work in the app. Run the export again so it includes the latest changes, rebuild the import file, and `shophost db push /tmp/import.sqlite --yes`.
4. **Switch:** `shopify app deploy --config production --allow-updates`. Shopify now sends the admin, webhooks and app proxy traffic to ShopHost.
5. Open the app in a store's admin with the user. Check `shophost logs` for errors and for webhooks arriving.
6. Per-shop webhooks Gadget registered through the API (metafield and metaobject definitions) aren't in the TOML and still point at Gadget. List them with Admin GraphQL `webhookSubscriptions` for each store and re-create any the app needs.

**Rollback** until March 31, 2027: restore Gadget's `application_url`, `redirect_urls` and webhook `uri`s (they're in `gadget-source/shopify.app.toml`), and run `shopify app deploy --config production --allow-updates`. Data written on ShopHost after the switch would need to be copied back by hand, so decide quickly.

## Phase 7: Wrap up

1. Keep the Gadget app running, untouched, for at least a week as a fallback. Then the user can delete it.
2. Delete `gadget-export/` once the import is verified, and immediately if it contains shop tokens. Ask the user to delete the Gadget API key.
3. Tell the user they own the code now. Suggest putting `<app>-shophost/` in a git repository, and that `shophost db pull` downloads their data whenever they want.
4. Summarize: what moved, what changed behaviour (anything from the "not supported yet" list), where the code lives, and how to redeploy ("redeploy my app").
