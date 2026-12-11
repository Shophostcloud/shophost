# Troubleshooting ShopHost deploys

Find the symptom, apply the fix, redeploy with `shophost deploy`. Runtime errors come from `shophost logs`; build errors come from the log tail that `shophost deploy` prints.

## Build fails

| Log shows | Cause | Fix |
| --- | --- | --- |
| `npm ci` ... `package-lock.json` is out of sync / `Missing: x from lock file` | `package.json` changed without updating the lockfile | Run `npm install` locally and deploy again |
| `npm ci` can only install with an existing package-lock.json | No lockfile | `npm install`, then deploy |
| TypeScript or Vite errors during `npm run build` | The code doesn't build | Run `npm run build` locally and fix the errors |
| `Cannot find module` during build | A package is imported but not in `package.json` | `npm install <package>` |
| `upload larger than 50 MB` | Large assets in the folder | Move videos or large images to Shopify Files or a CDN. `node_modules`, `build` and `.git` are already excluded |
| Node engine error | The app needs a different Node major | ShopHost builds on Node 22. Tell the user; it is a platform limit for now |

## App crashes at start

| Log shows | Cause | Fix |
| --- | --- | --- |
| `SHOPIFY_API_KEY` / `apiKey` missing, or `Detected an empty appUrl` | Secrets not set | `shophost secrets sync-shopify --config production`, then deploy |
| `The table main.X does not exist` | A model has no migration | Step 2 check 2 in SKILL.md: create the migration, deploy |
| `Environment variable not found: DATABASE_URL` locally | `.env` is missing the local value | Add `DATABASE_URL="file:dev.sqlite"` to `.env` |
| `Error: P3009` migrate found failed migrations | A previous migration failed halfway | Fix the migration SQL. If the app holds no data worth keeping, ask the user, then `shophost destroy --yes` and start over |
| `EADDRINUSE` or the app listens on another port | Custom server code | The app must listen on `process.env.PORT` (3000) |

## App runs but Shopify shows an error

| Symptom | Cause | Fix |
| --- | --- | --- |
| "redirect_uri is not whitelisted" or `invalid_request` during install | `[auth] redirect_urls` doesn't match the hosted URL | Set it to `<URL>/auth/callback` in `shopify.app.production.toml`, then `shopify app deploy --config production --allow-updates` |
| The admin opens the old or a tunnel URL | `application_url` still points elsewhere, or the dev config was deployed | Fix `application_url`; deploy with `--config production`, never the dev config |
| "This app can't load due to an issue with browser cookies" or an infinite login loop | `SHOPIFY_APP_URL` and `application_url` differ | ShopHost sets `SHOPIFY_APP_URL` to the URL in `.shophost.json`; make `application_url` match it exactly, with no trailing slash |
| HTTP 401 on webhooks in `shophost logs` | Webhooks are signed with a different app's secret | Re-run `shophost secrets sync-shopify --config production` (the dev app's secret may have been stored), then deploy |
| Webhook not received | Subscription only exists in the dev config | Copy the `[[webhooks.subscriptions]]` entries into `shopify.app.production.toml` and push the config |
| Access denied on a GraphQL field after adding a feature | New scope not approved | Add it to `[access_scopes]` in the production config, push it, and have the merchant open the app to approve |

## CLI errors

| Message | Fix |
| --- | --- |
| `not logged in` / `invalid or missing token` | `shophost signup` for a new account, or `shophost login` with an existing key (SKILL.md Step 0) |
| `could not reach ShopHost` | Check the network; `SHOPHOST_API` overrides the API address |
| `your account has no active plan` / `your plan includes N apps` | The user chooses or changes their plan: `shophost billing` prints the link (accounts from the Shopify App Store use the ShopHost app in their Shopify admin), or deletes an app they no longer need (`shophost destroy`, after offering `db pull`) |
| `this app is paused because your plan ended` | The plan lapsed more than 7 days ago. The app's data is kept; it starts again by itself once the user picks a plan that covers it in the ShopHost app in their Shopify admin |
| `shophost.jobs.json ...` in the deploy log | The jobs file has a mistake; the message says which. Fix it (see `scheduled-jobs.md`) and deploy |
| A job run failed with `the app answered HTTP 403` | The route's secret check is wrong, or `SHOPHOST_JOB_SECRET` was read at build time. Compare with the route in `scheduled-jobs.md` and read it from `process.env` at request time |
| A job run failed with `HTTP 404` or `405` | No route at the job's `path`, or the route exports `loader` and not `action`. Jobs are sent as `POST` |
| A job run failed with `no answer within 60 seconds` | The route does too much per call. Work in batches against a time budget and answer `{"more": true}` |
| `still reporting more work after 120 calls` | The job never finishes: it isn't recording progress, so each call starts over |
| `deploy N is still running` | Wait for it: `shophost status` |
| `could not read the app credentials from the Shopify CLI` | `shopify auth login` in a terminal, and check `shopify.app.production.toml` exists and has a `client_id` |
