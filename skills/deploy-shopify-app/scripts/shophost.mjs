#!/usr/bin/env node
// ShopHost CLI: deploys a Shopify app to ShopHost. Zero dependencies; needs Node 20+ and `tar`.
//
//   shophost login [--token T] [--api URL]   save credentials (prompts for the token if not given)
//   shophost whoami
//   shophost apps                              list your apps
//   shophost create <name> [--region ams]      create hosting, link this folder (.shophost.json)
//   shophost link <slug>                        link this folder to an existing app
//   shophost status                             app URL, secrets, last deploy
//   shophost secrets sync-shopify [--config production]
//                                               copy API key, secret and scopes from the Shopify CLI
//   shophost secrets set NAME=value ...         set other secrets (values are never printed)
//   shophost deploy [--no-wait]                 upload this folder and build it
//   shophost logs                               recent runtime logs
//   shophost jobs                               scheduled jobs (from shophost.jobs.json) and recent runs
//   shophost jobs run <name>                    run a scheduled job now and wait for the result
//   shophost db pull [file]                      download a snapshot of the app's database
//   shophost db push <file> --yes                replace the app's database (current one is backed up)
//   shophost destroy --yes                      delete the hosted app and its data
//
// Add --json to any command for machine-readable output.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, mkdtempSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const CONFIG_DIR_SET = process.env.SHOPHOST_CONFIG_DIR || process.env.VIBELIFT_CONFIG_DIR;
const CONFIG_DIR = CONFIG_DIR_SET || join(homedir(), ".config", "shophost");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");
const LINK_FILE = ".shophost.json";
const DEFAULT_API = "https://shophost-api-ed30.fly.dev";

// Never uploaded: dependencies, build output, local databases and anything that holds secrets.
const EXCLUDES = [
  "node_modules", ".git", "build", ".cache", ".shopify", ".react-router", ".DS_Store",
  ".env", ".env.*", "*.sqlite", "*.sqlite-journal", "*.sqlite-wal", "*.sqlite-shm", "*.db",
  "Dockerfile.shophost", "fly.shophost.toml", ".shophost-start.sh", LINK_FILE,
  "Dockerfile.vibelift", "fly.vibelift.toml", ".vibelift-start.sh", ".vibelift.json",
];

// ---------- arg parsing ----------
const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) {
    const [k, v] = a.slice(2).split("=", 2);
    if (v !== undefined) flags[k] = v;
    else if (argv[i + 1] && !argv[i + 1].startsWith("--") && ["token", "api", "region", "config", "path"].includes(k)) flags[k] = argv[++i];
    else flags[k] = true;
  } else pos.push(a);
}
const JSON_OUT = !!flags.json;
const cwd = resolve(flags.path || ".");

// ---------- output ----------
function out(human, data) {
  if (JSON_OUT) console.log(JSON.stringify(data ?? { message: human }, null, 2));
  else console.log(human);
}
function die(msg, hint, code = 1) {
  if (JSON_OUT) console.log(JSON.stringify({ error: msg, hint }));
  else console.error(`error: ${msg}${hint ? `\nhint: ${hint}` : ""}`);
  process.exit(code);
}

// ---------- config ----------
// The product was called Vibelift for a while; read its config, link file and variables too.
const LEGACY_CONFIG_FILE = join(homedir(), ".config", "vibelift", "config.json");
const LEGACY_LINK_FILE = ".vibelift.json";
const mtime = (p) => (existsSync(p) ? statSync(p).mtimeMs : 0);

function loadConfig() {
  const env = {
    api: process.env.SHOPHOST_API || process.env.VIBELIFT_API,
    token: process.env.SHOPHOST_TOKEN || process.env.VIBELIFT_TOKEN,
  };
  let file = {};
  // A Vibelift login can be newer than one left from the first ShopHost days: the newer file wins.
  if (!CONFIG_DIR_SET && mtime(LEGACY_CONFIG_FILE) > mtime(CONFIG_FILE)) {
    file = JSON.parse(readFileSync(LEGACY_CONFIG_FILE, "utf8"));
    saveConfig(file); // carry the login over to the new location
  } else if (existsSync(CONFIG_FILE)) file = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  return { api: env.api || file.api || DEFAULT_API, token: env.token || file.token };
}
function saveConfig(c) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
}
function loadLink() {
  const p = join(cwd, LINK_FILE);
  const legacy = join(cwd, LEGACY_LINK_FILE);
  if (!existsSync(p) && existsSync(legacy)) renameSync(legacy, p);
  if (!existsSync(p)) die("this folder is not linked to a ShopHost app", "Run `shophost create <name>` or `shophost link <slug>` first.");
  return JSON.parse(readFileSync(p, "utf8"));
}
function saveLink(app) {
  writeFileSync(join(cwd, LINK_FILE), JSON.stringify({ slug: app.slug, url: app.url }, null, 2) + "\n");
}

// ---------- http ----------
async function api(method, path, { body, raw, contentType } = {}) {
  const { api: base, token } = loadConfig();
  if (!token) die("not logged in", "Run `shophost login` with your ShopHost token.");
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { "content-type": "application/json" } : {}),
        ...(raw ? { "content-type": contentType || "application/octet-stream" } : {}),
      },
      body: body ? JSON.stringify(body) : raw,
    });
  } catch (e) {
    die(`could not reach ShopHost at ${base}`, e.cause?.code || e.message);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) die(data.error || `HTTP ${res.status}`, data.hint);
  return data;
}

// ---------- commands ----------
async function login() {
  const cfg = loadConfig();
  let token = flags.token;
  if (!token) {
    if (!process.stdin.isTTY) die("no token given", "Pass --token, or run `shophost login` in a terminal to be prompted.");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    token = await new Promise((r) => rl.question("ShopHost token: ", (a) => { rl.close(); r(a.trim()); }));
  }
  const next = { api: flags.api || cfg.api, token };
  saveConfig(next);
  const me = await api("GET", "/v1/whoami");
  out(`Logged in to ${next.api} as ${me.name}.`, { api: next.api, name: me.name });
}

async function whoami() {
  const me = await api("GET", "/v1/whoami");
  out(`${me.name} @ ${loadConfig().api}`, { ...me, api: loadConfig().api });
}

async function apps() {
  const { apps } = await api("GET", "/v1/apps");
  if (JSON_OUT) return out("", { apps });
  if (!apps.length) return console.log("No apps yet. Create one with `shophost create <name>`.");
  for (const a of apps) console.log(`${a.slug}\t${a.url}\t${a.last_deploy ? a.last_deploy.status : "never deployed"}`);
}

async function create() {
  const name = pos[1];
  if (!name) die("usage: shophost create <name> [--region ams]");
  if ((existsSync(join(cwd, LINK_FILE)) || existsSync(join(cwd, LEGACY_LINK_FILE))) && !flags.force)
    die("this folder is already linked to a ShopHost app", "Use `shophost status`, or pass --force to create another.");
  const app = await api("POST", "/v1/apps", { body: { name, ...(flags.region ? { region: flags.region } : {}) } });
  saveLink(app);
  out(`Created ${app.slug}\nURL: ${app.url}\nLinked this folder in ${LINK_FILE}.`, app);
}

async function link() {
  const slug = pos[1];
  if (!slug) die("usage: shophost link <slug>");
  const app = await api("GET", `/v1/apps/${encodeURIComponent(slug)}`);
  saveLink(app);
  out(`Linked this folder to ${app.slug} (${app.url}).`, app);
}

async function status() {
  const { slug } = loadLink();
  const app = await api("GET", `/v1/apps/${slug}`);
  if (JSON_OUT) return out("", app);
  const d = app.last_deploy;
  console.log(`App:      ${app.slug}\nURL:      ${app.url}\nRegion:   ${app.region}\nSecrets:  ${app.secrets.join(", ") || "(none)"}`);
  console.log(`Deploy:   ${d ? `#${d.id} ${d.status} (${d.finished_at || d.created_at} UTC)` : "never deployed"}`);
}

// On Windows npm installs the Shopify CLI as shopify.cmd, which Node can only start through
// the shell, so arguments are quoted for cmd.exe there.
function runShopify(args) {
  const opts = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
  if (process.platform !== "win32") return spawnSync("shopify", args, opts);
  const q = (a) => (/[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
  const r = spawnSync(["shopify", ...args.map(q)].join(" "), { ...opts, shell: true });
  // cmd.exe reports a missing command as exit code 1 with this message, not as r.error.
  if (r.status !== 0 && /not recognized as an internal or external command/i.test(r.stderr || "")) r.error = new Error("ENOENT");
  return r;
}

// Reads SHOPIFY_API_KEY, SHOPIFY_API_SECRET and SCOPES from the Shopify CLI and sends them
// straight to ShopHost, so the client secret never appears in the terminal or the chat.
async function syncShopify() {
  const { slug } = loadLink();
  const args = ["app", "env", "show", "--no-color", "--path", cwd];
  if (flags.config) args.push("--config", String(flags.config));
  const r = runShopify(args);
  if (r.error) die("the Shopify CLI is not installed", "Install it with `npm install -g @shopify/cli@latest`.");
  const text = (r.stdout || "") + (r.stderr || "");
  const secrets = {};
  for (const m of text.matchAll(/^\s*(SHOPIFY_API_KEY|SHOPIFY_API_SECRET|SCOPES)\s*=\s*(.*?)\s*$/gm)) {
    if (m[2]) secrets[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  if (!secrets.SHOPIFY_API_KEY || !secrets.SHOPIFY_API_SECRET) {
    const authProblem = /log ?in|auth|session|no-input/i.test(text);
    die(
      "could not read the app credentials from the Shopify CLI",
      authProblem
        ? "Log in to the Shopify CLI first: run `shopify auth login` in a terminal, then try again."
        : `Check that the config exists (shopify.app.${flags.config || "<name>"}.toml) and is linked to an app.`
    );
  }
  const res = await api("PUT", `/v1/apps/${slug}/secrets`, { body: { secrets } });
  out(`Stored ${Object.keys(secrets).join(", ")} for ${slug}. ${res.note}`, { stored: Object.keys(secrets), ...res });
}

async function secretsSet() {
  const { slug } = loadLink();
  const secrets = {};
  for (const kv of pos.slice(2)) {
    const i = kv.indexOf("=");
    if (i < 1) die(`expected NAME=value, got "${kv.slice(0, 20)}"`);
    secrets[kv.slice(0, i)] = kv.slice(i + 1);
  }
  if (!Object.keys(secrets).length) die("usage: shophost secrets set NAME=value ...");
  const res = await api("PUT", `/v1/apps/${slug}/secrets`, { body: { secrets } });
  out(`Stored ${Object.keys(secrets).join(", ")}. ${res.note}`, res);
}

async function secretsList() {
  const { slug } = loadLink();
  const app = await api("GET", `/v1/apps/${slug}`);
  out(app.secrets.join("\n") || "(no secrets)", { secrets: app.secrets });
}

function packSource() {
  if (!existsSync(join(cwd, "package.json"))) die(`no package.json in ${cwd}`, "Run this from the app's root folder.");
  if (!existsSync(join(cwd, "package-lock.json")))
    die("package-lock.json is missing", "Run `npm install` once so the build installs the exact same versions.");
  const dir = mkdtempSync(join(tmpdir(), "shophost-"));
  const file = join(dir, "src.tgz");
  const args = ["-czf", file, ...EXCLUDES.flatMap((e) => ["--exclude", e]), "-C", cwd, "."];
  const r = spawnSync("tar", args, { encoding: "utf8", env: { ...process.env, COPYFILE_DISABLE: "1" } });
  if (r.status !== 0) die("could not package the app", r.stderr);
  return { dir, file, size: statSync(file).size };
}

async function deploy() {
  const { slug, url } = loadLink();
  const { dir, file, size } = packSource();
  if (!JSON_OUT) console.log(`Uploading ${(size / 1024 / 1024).toFixed(1)} MB...`);
  let d;
  try {
    d = await api("POST", `/v1/apps/${slug}/deploys`, { raw: readFileSync(file), contentType: "application/gzip" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (flags["no-wait"]) return out(`Deploy #${d.id} queued. Check it with \`shophost status\`.`, d);

  if (!JSON_OUT) console.log(`Deploy #${d.id} started. Building (first builds take 2-4 minutes)...`);
  let printed = 0;
  const started = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const s = await api("GET", `/v1/deploys/${d.id}`);
    if (!JSON_OUT) {
      const lines = s.log.split("\n");
      // Print only the platform's own lines and the tail of build output, not thousands of npm lines.
      for (const line of lines.slice(printed, -1)) if (/^\[(shophost|vibelift)\]|error|ERR!|failed/i.test(line)) console.log(line);
      printed = Math.max(printed, lines.length - 1);
    }
    if (s.status === "succeeded") return out(`Deployed. Live at ${url}`, { id: d.id, status: s.status, url });
    if (s.status === "failed") {
      const tail = s.log.trim().split("\n").slice(-40).join("\n");
      if (JSON_OUT) { console.log(JSON.stringify({ id: d.id, status: "failed", log_tail: tail })); process.exit(2); }
      console.error(`\nDeploy #${d.id} failed. Last lines of the build log:\n${tail}`);
      process.exit(2);
    }
    if (Date.now() - started > 15 * 60 * 1000) die(`deploy #${d.id} is still running after 15 minutes`, "Check `shophost status` later.");
  }
}

async function logs() {
  const { slug } = loadLink();
  const r = await api("GET", `/v1/apps/${slug}/logs`);
  out(r.logs, r);
}

const fmtRun = (r) => `#${r.id} ${r.status}${r.calls > 1 ? ` after ${r.calls} calls` : ""} (${r.finished_at || r.started_at} UTC, ${r.trigger})${r.status === "failed" && r.detail ? `: ${r.detail}` : ""}`;

async function jobsList() {
  const { slug } = loadLink();
  const r = await api("GET", `/v1/apps/${slug}/jobs`);
  if (JSON_OUT) return out("", r);
  if (!r.jobs.length) return console.log(`No scheduled jobs. Add ${r.file} to the app and deploy.`);
  for (const j of r.jobs) {
    console.log(`${j.name.padEnd(24)} ${j.schedule.padEnd(16)} ${j.path}`);
    console.log(`  last run: ${j.last_run ? fmtRun(j.last_run) : "never"}`);
  }
}

async function jobsRun() {
  const name = pos[2];
  if (!name) die("usage: shophost jobs run <name>");
  const { slug } = loadLink();
  const started = await api("POST", `/v1/apps/${slug}/jobs/${encodeURIComponent(name)}/run`);
  if (!JSON_OUT) console.log(`Running ${name} (#${started.id})...`);
  const begun = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, flags.fast ? 50 : 2000));
    const run = await api("GET", `/v1/apps/${slug}/jobs/${started.id}`);
    if (run.status !== "running") {
      out(fmtRun(run), run);
      if (run.status !== "succeeded") process.exit(2);
      return;
    }
    if (Date.now() - begun > 31 * 60 * 1000) die(`${name} is still running after 30 minutes`, "Check it with `shophost jobs`.");
  }
}

async function dbPull() {
  const { slug } = loadLink();
  const file = resolve(pos[2] || `${slug}-${new Date().toISOString().slice(0, 10)}.sqlite`);
  if (existsSync(file)) die(`${file} already exists`, "Pass a different file name.");
  const { api: base, token } = loadConfig();
  if (!token) die("not logged in", "Run `shophost login` with your ShopHost token.");
  if (!JSON_OUT) console.log("Taking a snapshot of the live database...");
  const res = await fetch(`${base}/v1/apps/${slug}/database`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) { const d = await res.json().catch(() => ({})); die(d.error || `HTTP ${res.status}`, d.hint); }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(file, buf);
  out(`Saved ${(buf.length / 1024).toFixed(0)} KB to ${file}`, { file, bytes: buf.length });
}

async function dbPush() {
  const { slug } = loadLink();
  const file = pos[2] && resolve(pos[2]);
  if (!file || !existsSync(file)) die("usage: shophost db push <file.sqlite> --yes");
  if (readFileSync(file).subarray(0, 16).toString("latin1") !== "SQLite format 3\0") die(`${file} is not a SQLite database`);
  if (!flags.yes) die(`this replaces the live database of ${slug}`, "The current database is kept as a backup on the volume. Re-run with --yes to confirm.");
  if (!JSON_OUT) console.log("Uploading and swapping the database; the app restarts...");
  const r = await api("PUT", `/v1/apps/${slug}/database`, { raw: readFileSync(file), contentType: "application/vnd.sqlite3" });
  out(`Database replaced. Previous copy kept at ${r.backup}. ${r.note}`, r);
}

async function destroy() {
  const { slug } = loadLink();
  if (!flags.yes) die(`this deletes ${slug} and its database permanently`, "Re-run with --yes to confirm.");
  await api("DELETE", `/v1/apps/${slug}`);
  rmSync(join(cwd, LINK_FILE), { force: true });
  rmSync(join(cwd, LEGACY_LINK_FILE), { force: true });
  out(`Deleted ${slug}.`, { deleted: slug });
}

const commands = {
  login, whoami, apps, create, link, status, deploy, logs, destroy,
  db: () => {
    if (pos[1] === "pull") return dbPull();
    if (pos[1] === "push") return dbPush();
    die("usage: shophost db pull [file] | db push <file> --yes");
  },
  jobs: () => (pos[1] === "run" ? jobsRun() : pos[1] ? die("usage: shophost jobs | jobs run <name>") : jobsList()),
  secrets: () => {
    const sub = pos[1];
    if (sub === "sync-shopify") return syncShopify();
    if (sub === "set") return secretsSet();
    if (sub === "list") return secretsList();
    die("usage: shophost secrets sync-shopify|set|list");
  },
};

const cmd = commands[pos[0]];
if (!cmd || flags.help) {
  const lines = readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1);
  console.log(lines.slice(0, lines.findIndex((l) => !l.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(cmd || flags.help ? 0 : 1);
}
await cmd();
