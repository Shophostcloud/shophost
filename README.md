# ShopHost for Claude Code

Put the Shopify apps you build with Claude online. Say "deploy my app" in a Shopify app folder and Claude checks the app, sets up its production Shopify config, stores its credentials, and runs it on ShopHost with HTTPS and a persistent database. You don't need Vercel, DigitalOcean or a server of your own.

## Install

```
/plugin marketplace add shophostcloud/shophost
/plugin install shophost@shophost
```

## What it does

| Skill | Use it when you say |
| --- | --- |
| `deploy-shopify-app` | "Deploy my app", "put it live on my store", "redeploy", "why is my app broken?", "download my data" |
| `migrate-from-gadget` (beta) | "Move my app off Gadget". Gadget shuts down on March 31, 2027 |

Before every deploy, Claude runs a preflight:
- It checks the database setup and the migrations, builds the app, and looks for hard-coded secrets.
- It runs Shopify's own security check.

Claude asks before it changes your code or releases a new version of your app on Shopify.

## Things to try

- "Deploy this app to ShopHost and install it on my store."
- "Every morning at 7, email me yesterday's orders that are still unfulfilled." Claude adds a scheduled job, and ShopHost wakes the app to run it.
- "My app shows an error in the Shopify admin. Find out why and fix it."
- "Download a copy of my app's database."

## Scheduled jobs

Apps sleep when nobody is using them and wake in under a second. For work that has to happen on a clock, the app lists its jobs in `shophost.jobs.json` and ShopHost calls them on schedule, signed with a secret only your app knows. Long jobs run as a series of short calls, up to 30 minutes per run.

## Requirements

- An app made from the Shopify CLI template (React Router or Remix), using npm and SQLite. Other setups aren't supported yet; Claude will tell you.
- Node 20 or later and the Shopify CLI (`npm install -g @shopify/cli@latest`).
- The ShopHost CLI, the `shophost` command. It is a separate package; setup steps are at https://www.npmjs.com/package/shophost.
- A ShopHost account. Claude gives you a link when you first deploy: you choose a plan, start the 14-day free trial with a card, and you're logged in. Payment is handled by Stripe.

## Your data

- **What leaves your machine:** a compressed copy of your app's source code, uploaded to ShopHost to build it.
  - Never included: `node_modules`, build output, `.git`, local databases and `.env` files.
- **Credentials:** your Shopify app's client ID, client secret and scopes go straight from the Shopify CLI to ShopHost and are stored as encrypted secrets.
  - The secret is never printed in your terminal or in the conversation.
- **Where it runs:** each app runs in its own container with its own database volume.
  - Logs have Shopify tokens and signatures removed before anyone sees them.
- **Scheduled jobs:** if your app has them, ShopHost sends requests to your app's own address at the times you set. Nothing else is called.
- **Network:** the ShopHost CLI talks only to the ShopHost API (`https://api.shophost.cloud`) and runs the Shopify CLI on your machine. Your key is saved in `~/.config/shophost/config.json`, readable only by you.
- **No lock-in:** your code stays standard Shopify template code in your own folder.
  - `shophost db pull` downloads your database whenever you want.

## Commands

Claude runs these for you; they're listed here so you know what's happening. The CLI is the `shophost` command, a separate package: see https://www.npmjs.com/package/shophost. Its full source is public at https://github.com/shophostcloud/shophost-cli.

| Command | What it does |
| --- | --- |
| `signup`, `login`, `whoami` | Create or connect to your ShopHost account |
| `billing` | A link to change plan or card, or to cancel |
| `create <name>` | Create hosting for the app in this folder |
| `secrets sync-shopify`, `secrets set` | Store credentials (values are never printed) |
| `deploy` | Upload, build and release |
| `status`, `logs` | See the app's state and recent logs |
| `jobs`, `jobs run <name>` | See the app's scheduled jobs and their last runs, or run one now |
| `db pull`, `db push` | Download or replace the database (a backup is kept) |
| `destroy` | Delete the hosted app and its data |

## Support

Open an issue at https://github.com/shophostcloud/shophost/issues.

[Privacy policy](https://app.shophost.cloud/privacy) · [Terms of service](https://app.shophost.cloud/terms)

## License

MIT. See `LICENSE`.
