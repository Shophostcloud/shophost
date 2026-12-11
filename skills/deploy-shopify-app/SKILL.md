---
name: deploy-shopify-app
description: Deploy a Shopify app to ShopHost so it runs on the internet with a stable HTTPS URL. Use when the user wants to deploy, host, publish, launch, ship, put online or redeploy a Shopify app they built (the Shopify CLI React Router or Remix template), or asks for its hosting status, logs, secrets or environment variables. Handles the production app config, Shopify credentials, the database, the build and the Shopify config push.
---

# Deploy a Shopify app to ShopHost

ShopHost runs the merchant's Shopify app for them: a container with an HTTPS URL, a persistent SQLite database at `/data`, and the Shopify credentials stored as secrets. Your job is to get the app from this folder to a working install on the merchant's store, and to fix the things that usually break on the way.

The user is often a merchant, not a developer. Explain each step in one plain sentence, ask before you change their code or touch their live store, and never paste secrets into the chat.

## The CLI

Every ShopHost action goes through the ShopHost CLI, the `shophost` command. It is a separate program, not part of this plugin: a small Node package named `shophost` on the npm registry. If `shophost whoami` fails with "command not found", the CLI isn't on this machine yet. Tell the user it is needed, point them to the setup steps at https://www.npmjs.com/package/shophost, and go on once `shophost whoami` runs.

Run it from the app's root folder. Add `--json` when you need to parse the output. `--help` lists the commands.

## Step 0: Check the tools

1. `node --version` must be 20 or later. `shopify version` must work; if not: `npm install -g @shopify/cli@latest`.
2. `shophost whoami`. If it says "not logged in", the user needs a ShopHost account. Run `shophost signup --no-wait`: it prints a link. Give the user the link and tell them what it is: a page where they choose a plan (Starter, 1 app, $15 a month; Pro, 5 apps, $50 a month; both start with a 14-day free trial) and enter a card with Stripe. When they say they're done, run `shophost signup` again; it logs this machine in. The key goes straight into the CLI's config and never appears in this conversation. If the user already has a key, they run `shophost login` in their own terminal instead, where it prompts for the key. Merchants who installed the ShopHost app from the Shopify App Store get their key there, under "Connect Claude Code".
3. Check the Shopify CLI is logged in by running `shopify app info --no-input`. If it reports a login problem, ask the user to run `shopify app info` in their own terminal, from the app folder, and approve the browser prompt. `! shopify auth login` inside Claude Code often doesn't stick, because the CLI later asks for a fresh device login it can't complete without a terminal.

## Step 1: Recognize the app

Read `package.json`, `shopify.app*.toml` and `prisma/schema.prisma`. ShopHost currently supports:

| Requirement | How to check | If missing |
| --- | --- | --- |
| Node app built from the Shopify template | depends on `@shopify/shopify-app-react-router` or `@shopify/shopify-app-remix` | Stop: explain only template-based apps are supported for now |
| `build` and `docker-start` scripts | `package.json` scripts | Add `"docker-start": "npm run setup && npm run start"` if `setup` and `start` exist; otherwise stop |
| npm lockfile | `package-lock.json` exists | If yarn or pnpm is used, stop and explain; if no lockfile, run `npm install` |
| SQLite or no database | `provider = "sqlite"` in the Prisma datasource | Postgres or MySQL: stop, not supported yet |

If `.shophost.json` exists (or `.vibelift.json`, its older name, which the CLI renames by itself), this folder is already deployed: jump to **Redeploy**.

## Step 2: Preflight (first deploy and every redeploy)

Run these checks, then tell the user what you found in a short list. Fix problems only after the user agrees.

1. **Database location.** Hosted apps keep their database at `/data/app.sqlite` (ShopHost sets `DATABASE_URL`). If the datasource in `prisma/schema.prisma` has a hard-coded `url = "file:dev.sqlite"`, change it to `url = env("DATABASE_URL")`. Then add `DATABASE_URL="file:dev.sqlite"` to `.env`, creating it if needed, so local development keeps using the same file. Make sure `.env` is in `.gitignore`. Without this change, every deploy wipes the app's data.
2. **Migrations match the schema.** Apps edited with `prisma db push` often have tables with no migration, and they crash in production. Check:
   ```
   rm -f /tmp/shophost-check.sqlite
   DATABASE_URL=file:/tmp/shophost-check.sqlite npx prisma migrate deploy
   npx prisma migrate diff --from-url file:/tmp/shophost-check.sqlite --to-schema-datamodel prisma/schema.prisma --exit-code
   ```
   Exit code 0 means they match. Exit code 2 means a migration is missing: create it with `npx prisma migrate dev --name shophost_sync --create-only`, review the SQL it wrote, and tell the user what it adds.
3. **It builds.** Run `npm run build`. Fix errors before going on; the platform build runs the same command.
4. **No secrets in the code.** Search the source (not `node_modules`, `.env` or `build`) for `shpss_`, `shpat_`, `shpca_`, `shppa_` and for literal values next to `apiSecretKey` or `accessToken`. Move any you find to a secret (`shophost secrets set NAME=value`, then read `process.env.NAME`). Warn the user to rotate a leaked Shopify secret in the Dev Dashboard.
5. **Security check.** It needs the production app, so on a first deploy run it right after Step 3:
   ```
   shopify app security check --config production --no-input --skip-instructions --blocking high --exclude 'node_modules/**' --exclude 'build/**' --exclude '.cache/**'
   ```
   The excludes matter: in a folder that isn't a git repository, the check scans dependencies and reports dozens of findings that aren't the app's. Read `.shopify/app-security/shopify.app.production/deterministic-findings.json`. Its shape: `checks` is an array of `{ id, status, findings }`, and each finding has `location.file`, `location.line` and `message`. One command lists them all:
   ```
   node -e 'for (const c of require("./.shopify/app-security/shopify.app.production/deterministic-findings.json").checks) for (const f of c.findings || []) console.log(c.id, f.location?.file, f.location?.line ?? "", f.message)'
   ``` Summarize findings in the app's own files in plain words and offer to fix them. `MISSING_COMPLIANCE_WEBHOOKS` only blocks App Store (public) apps; for an app on one store, mention it and move on. If the command can't run, say so and continue.
6. **Uninstall webhook.** Make sure an `app/uninstalled` webhook subscription and a handler that deletes the shop's sessions exist; the template has both.

## Step 3: Production app config (first deploy only)

The hosted app needs its own Shopify app, separate from the one `shopify app dev` uses. Otherwise local development keeps rewriting the live app's URLs.

1. If `shopify.app.production.toml` already exists, use it and skip to Step 4.
2. **Save the current settings first, before you ask the user to run anything.** Copy `shopify.app.toml` to `/tmp/shopify.app.before-link.toml` in the same turn as your request; the user may run the link command before you get another chance. Linking writes the remote app's config into local files, and a new app's remote config has empty scopes and a different webhook API version.
3. Create and link the production app. The quickest way is for the user to run this in their own terminal, from the app folder; it prompts, so it can't run inside Claude Code:
   ```
   shopify app config link --config production
   ```
   They choose to create a new app and name it after their app. This writes `shopify.app.production.toml`. The CLI asks for one app name; merchants see it in the Shopify admin, so suggest the app's real name, without "dev" or "production".
   Alternative without a terminal: the user creates the app at https://dev.shopify.com/dashboard and sends you its Client ID (not a secret). Then run `shopify app config link --client-id <CLIENT_ID> --file-name shopify.app.production.toml --no-input`.
4. Compare `shopify.app.toml` with the saved copy. If linking emptied `scopes` or changed `api_version`, restore the saved values.
5. Make the production config carry the app's real settings. Keep `client_id`, `name` and `handle` from the linked `shopify.app.production.toml`. Copy every other section from `shopify.app.toml`: access scopes, webhooks, events, metafields, metaobjects, app proxy and the rest. The URLs are filled in during Step 5.

## Step 4: Create the hosting and store the credentials (first deploy only)

Do Step 3.5 first: `sync-shopify` takes `SCOPES` from `shopify.app.production.toml`, so it must already carry the real scopes. Copy them before syncing, or sync again afterwards.

```
shophost create "<app name>" --region <ams|iad|lhr|syd|...>
shophost secrets sync-shopify --config production
```

Pick the region closest to the merchant; it defaults to `ams`. `create` prints the app's URL and writes `.shophost.json`. `sync-shopify` copies `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` and `SCOPES` from the Shopify CLI straight to ShopHost, so the secret never passes through this conversation. Do not run `shopify app env show` yourself: it prints the secret.

Add any other secrets the app reads from `process.env` (look for them in the code) with `shophost secrets set NAME=value`. Ask the user for the values. ShopHost manages `PORT`, `NODE_ENV`, `DATABASE_URL`, `SHOPIFY_APP_URL` and `SHOPHOST_JOB_SECRET`.

## Step 5: Point Shopify at the hosted URL and deploy

1. In `shopify.app.production.toml`, set these values, using the URL from `.shophost.json`:
   ```toml
   application_url = "<URL>"

   [auth]
   redirect_urls = ["<URL>/auth/callback"]

   [build]
   automatically_update_urls_on_dev = false
   include_config_on_deploy = true
   ```
   If the config has an `[app_proxy]` section, set its `url` to the hosted URL too.
2. Deploy the code: `shophost deploy`. The first build takes 2–4 minutes. If it fails, read the log tail it prints, fix the cause (see `references/troubleshooting.md`), and deploy again.
3. Check that it answers: `curl -s -o /dev/null -w "%{http_code}" <URL>/` should return 200 or 302. If it returns 5xx, run `shophost logs`.
4. Push the Shopify config. **Ask the user first**: this releases a new version of their app on Shopify.
   ```
   shopify app deploy --config production --allow-updates
   ```

## Step 6: Install on the store (first deploy only)

The user installs the app once:

1. In the Dev Dashboard, open the production app.
   - **A development store in the same organization:** choose **Install app** and pick the store.
   - **A real store:** choose **Distribution**, then **Custom distribution**, then enter the store's `*.myshopify.com` domain. Shopify generates an install link.
2. The store owner opens the link and approves the access the app requests.
3. The app opens inside the Shopify admin. If it shows an error, run `shophost logs` and check `references/troubleshooting.md`.

If the user needs the app on more than one store, or wants to sell it on the App Store, tell them that is public distribution and needs Shopify's app review; ShopHost hosting stays the same.

## Redeploy

When `.shophost.json` (or the older `.vibelift.json`) exists:

1. Run the preflight checks in Step 2. They are quick, and they catch the usual cause of a broken redeploy: a schema change without a migration.
2. `shophost deploy`.
3. If `shopify.app.toml` changed since the last deploy (scopes, webhooks) or anything under `extensions/` changed, copy those changes into `shopify.app.production.toml`. Then run `shopify app deploy --config production --allow-updates`, after asking. New scopes require the merchant to approve them when they next open the app.

## Scheduled jobs and background work

ShopHost apps sleep when idle, so in-app timers (`setInterval`, `node-cron`) are unreliable. If the app needs anything on a clock (review-request emails, expiring loyalty points, a nightly supplier import, a weekly report) or does work that takes longer than about 20 seconds, read `references/scheduled-jobs.md` and follow it: list the jobs in `shophost.jobs.json`, write one secret-checked route per job, deploy, then run each job once with `shophost jobs run <name>`.

During the preflight, search the code for `setInterval(`, `node-cron`, `cron.schedule` and `setTimeout(` with long delays. If you find timers doing real work, tell the user they won't run reliably and offer to convert them to scheduled jobs.

## Other requests

| User asks | Run |
| --- | --- |
| Is it up? Where is it? | `shophost status` |
| Why is it broken? | `shophost logs`, then `references/troubleshooting.md` |
| Run this every hour / every night / on Mondays | `references/scheduled-jobs.md` |
| Did my scheduled job run? | `shophost jobs`; run one now with `shophost jobs run <name>` |
| Add an API key for another service | `shophost secrets set NAME=value`, then `shophost deploy` |
| Download my data / back up the database | `shophost db pull` (a SQLite file the user owns; nothing ties them to ShopHost) |
| Load data into the hosted app | Confirm first: `shophost db push <file.sqlite> --yes` replaces the live database, keeps a backup on the volume, and restarts the app |
| Moving an app off Gadget | Use the `migrate-from-gadget` skill |
| Delete the hosted app | Confirm with the user; it deletes the database too. Offer `shophost db pull` first. Then `shophost destroy --yes` |

## Report back

Finish with a short summary: the live URL, what you changed in their code and why, whether the Shopify config was pushed, and what the user still has to do (usually the install link from Step 6). Tell them to say "redeploy my app" after future changes.
