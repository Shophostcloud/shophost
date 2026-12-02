#!/usr/bin/env node
// Exports a Gadget app's records to NDJSON files through Gadget's internal GraphQL API.
// Zero dependencies; Node 20+.
//
//   GADGET_API_KEY=gsk-... node export-gadget-data.mjs --app <slug> [--env production]
//       [--models widget,productReview] [--source ./gadget-source] [--out ./gadget-export]
//       [--include-shop-tokens]
//
// --models   API identifiers to export. Defaults to every folder in <source>/api/models,
//            minus Shopify-synced models (shopify*) and session, which the new app doesn't need.
//            shopifyShop is always exported with a few fields, to map shop IDs to shop domains.
// --include-shop-tokens  also export shopifyShop access and refresh tokens (sensitive; only for
//            public apps where merchants should not have to reopen the app after the move).
//
// The API key needs system-admin access: in the Gadget editor, Settings > API Keys, create a key
// with access control turned off. Pass it in GADGET_API_KEY, never on the command line.
import { existsSync, mkdirSync, readdirSync, writeFileSync, appendFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = args[i + 1];
  return v && !v.startsWith("--") ? v : true;
};

const app = flag("app");
const env = flag("env", "production");
const out = resolve(flag("out", "./gadget-export"));
const source = resolve(flag("source", "./gadget-source"));
const includeTokens = !!flag("include-shop-tokens", false);
const key = process.env.GADGET_API_KEY;

function die(msg) { console.error(`error: ${msg}`); process.exit(1); }
if (!app || app === true) die("pass --app <slug> (the part before .gadget.app)");
if (!key || !key.startsWith("gsk-")) die("set GADGET_API_KEY to a Gadget API key (it starts with gsk-)");
if (!["production", "development"].includes(env) && !/^[a-z0-9-]+$/.test(env)) die("bad --env");

// GADGET_ENDPOINT overrides the URL (used by tests).
const endpoint = process.env.GADGET_ENDPOINT || (env === "production"
  ? `https://${app}.gadget.app/api/graphql`
  : `https://${app}--${env}.gadget.app/api/graphql`);

let models = typeof flag("models") === "string" ? flag("models").split(",").map((m) => m.trim()).filter(Boolean) : null;
if (!models) {
  const dir = join(source, "api", "models");
  if (!existsSync(dir)) die(`no --models given and ${dir} not found; pull the code first or pass --models`);
  models = readdirSync(dir).filter((m) => statSync(join(dir, m)).isDirectory())
    .filter((m) => !/^shopify/.test(m) && m !== "session");
}

const SHOP_FIELDS = ["id", "myshopifyDomain", "domain", "name", "email", "planName", "currency", "createdAt", "updatedAt"];
const TOKEN_FIELDS = ["accessToken", "grantedScopes"];
// Field names for refresh tokens on shopifyShop are not documented; they are added only if present.

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function gql(query, variables) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, variables }),
      });
    } catch (e) {
      if (attempt < 5) { await sleep(1000 * 2 ** attempt); continue; }
      throw e;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 6) {
      const wait = Number(res.headers.get("retry-after")) * 1000 || 1000 * 2 ** attempt;
      await sleep(wait);
      continue;
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new Error(`HTTP ${res.status} from ${endpoint}`);
    if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join("; "));
    return body.data;
  }
}

async function exportModel(model, select) {
  const field = `list${cap(model)}`;
  const query = `query Export($first: Int, $after: String${select ? ", $select: [String!]" : ""}) {
    internal { ${field}(first: $first, after: $after${select ? ", select: $select" : ""}) {
      pageInfo { hasNextPage endCursor }
      edges { node }
    } }
  }`;
  const file = join(out, `${model}.ndjson`);
  writeFileSync(file, "");
  let after = null, count = 0;
  for (;;) {
    const data = await gql(query, { first: 250, after, ...(select ? { select } : {}) });
    const page = data.internal[field];
    for (const { node } of page.edges) appendFileSync(file, JSON.stringify(node) + "\n");
    count += page.edges.length;
    process.stdout.write(`\r${model}: ${count} records`);
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }
  process.stdout.write("\n");
  return count;
}

mkdirSync(out, { recursive: true });
const manifest = { app, env, exportedAt: new Date().toISOString(), models: {} };

try {
  manifest.models.shopifyShop = await exportModel("shopifyShop", includeTokens ? null : SHOP_FIELDS);
  if (!includeTokens) manifest.note = "shopifyShop exported without tokens; merchants open the app once after the move to create new sessions.";
  else manifest.note = `shopifyShop exported in full, including ${TOKEN_FIELDS.join(", ")}. Treat gadget-export/shopifyShop.ndjson as a secret and delete it after the import.`;
  for (const m of models) manifest.models[m] = await exportModel(m, null);
} catch (e) {
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ ...manifest, error: e.message }, null, 2));
  die(`${e.message}\nPartial export written to ${out}. Check the model API identifiers and that the key has access control turned off.`);
}

writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`Exported ${Object.values(manifest.models).reduce((a, b) => a + b, 0)} records from ${Object.keys(manifest.models).length} models to ${out}`);
