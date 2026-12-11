# Translating Gadget code to the Shopify React Router template

Source on the left, target on the right. Target files follow the template's conventions: routes in `app/routes/` (flat file routing), server-only code in `*.server.ts`, Shopify helpers from `app/shopify.server.ts`.

## Data models → `prisma/schema.prisma`

Every custom model becomes a Prisma model. Keep Gadget's record IDs so relations and imported data line up:

```prisma
model Widget {
  id        String   @id @default(cuid())   // imported rows keep Gadget's id
  shop      String                           // was: shop belongsTo shopifyShop
  name      String
  price     Float?
  tags      Json?                            // multi-select enum
  status    String   @default("draft")      // enum: validate the options in code
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  parts     Part[]

  @@index([shop])
}

model Part {
  id       String @id @default(cuid())
  shop     String
  widgetId String
  widget   Widget @relation(fields: [widgetId], references: [id], onDelete: Cascade)

  @@index([shop])
}
```

| Gadget field type | Prisma (SQLite) | Notes |
| --- | --- | --- |
| `string`, `email`, `url`, `color` | `String` | Move `validations` (required, stringLength, regex) into the create and update functions |
| `number` | `Float`, or `Int` if it's always a whole number | Money: `Float` is fine for display; use an integer of cents if the app does arithmetic on it |
| `boolean` | `Boolean` | |
| `dateTime` | `DateTime` | Date-only fields too |
| `json` | `Json` | |
| `enum` | `String` | Multi-select (`acceptMultipleSelections`) → `Json` array. Check the option list in code |
| `richText` | `String` | Gadget stores `{ markdown }`; keep the markdown |
| `file` | `String` (a URL) | **Gadget-hosted files disappear on March 31, 2027.** Download each one during the export and upload it to Shopify Files (`stagedUploadsCreate` then `fileCreate`), or another store, and save the new URL |
| `encryptedString` | `String` | Gadget encrypted it at rest. If it holds a credential, ask whether it should become a ShopHost secret instead |
| `password` | `String` (a hash) | Only relevant for non-Shopify user logins; see "Not covered" |
| `belongsTo` | `<name>Id String` + `@relation` | To `shopifyShop`: becomes `shop String` (the myshopify domain) |
| `hasMany`, `hasOne` | The relation's other side | |
| `hasManyThrough` | An explicit join model | |
| `computed` (Gelly) | Compute it in the server function that reads it | |
| `vector` | Not supported | Stop and discuss |
| `roleList` | Drop | Gadget roles; Shopify staff permissions replace them |

`id`, `createdAt` and `updatedAt` exist on every Gadget record; keep them.

## Getting the current shop and Shopify access

| Gadget | Template |
| --- | --- |
| `connections.shopify.current` in an action called from the admin | `const { admin, session } = await authenticate.admin(request);` in the route's `loader` or `action` |
| `connections.shopify.current.graphql(query, vars)` (returns `data` directly) | `const res = await admin.graphql(query, { variables: vars }); const { data } = await res.json();` |
| `connections.shopify.forShopDomain(shop)` or `forShopId(id)` | `const { admin } = await unauthenticated.admin(shopDomain);` |
| `connections.shopify.currentShopId` | `session.shop` (a domain such as `x.myshopify.com`, not an ID) |
| `preventCrossShopDataAccess(params, record)` and Gelly filters `shopId == $session.shopId` | `where: { shop: session.shop }` on **every** query, and `shop: session.shop` on every create |
| `api.shopifyShop.findOne(id)` for shop details | Admin GraphQL `shop { name email currencyCode myshopifyDomain }` |

## Model and global actions → server functions

A model action's `run` becomes a function that takes the shop and the input, validates it, and writes with Prisma:

```ts
// app/models/widget.server.ts
import prisma from "../db.server";

export async function createWidget(shop: string, input: { name: string; price?: number }) {
  if (!input.name?.trim()) throw new Response("Name is required", { status: 400 });
  return prisma.widget.create({ data: { shop, name: input.name.trim(), price: input.price ?? null } });
}

export function listWidgets(shop: string) {
  return prisma.widget.findMany({ where: { shop }, orderBy: { createdAt: "desc" } });
}
```

| Gadget | Template |
| --- | --- |
| `applyParams(params, record); await save(record);` | `prisma.<model>.update({ where: { id, shop }, data })` |
| `deleteRecord(record)` | `prisma.<model>.delete({ where: { id } })` after checking it belongs to `shop` |
| `onSuccess` (runs after the transaction) | Code after the Prisma write, in the same function |
| `api.<model>.findMany({ filter, sort, first })` inside actions | `prisma.<model>.findMany({ where, orderBy, take })` |
| `api.<globalAction>(params)` | A plain function call |
| `logger.info({ x }, "message")` | `console.log("message", { x })` (shows in `shophost logs`) |
| `config.MY_KEY` | `process.env.MY_KEY`, set with `shophost secrets set MY_KEY=...` |
| `api.enqueue(action, input)` | Call it inline if it finishes in under about 20 seconds; otherwise use the work-queue pattern in `deploy-shopify-app/references/scheduled-jobs.md` |
| `options.triggers.scheduler` | A ShopHost scheduled job: an entry in `shophost.jobs.json` and a route (see `deploy-shopify-app/references/scheduled-jobs.md`). Convert the schedule to cron in UTC |
| `emails.sendMail(...)` | No built-in mailer. Use an email API (Resend, Postmark) with its key as a ShopHost secret |
| Model `run` transactions | `prisma.$transaction(async (tx) => { ... })` |

## Shopify install, uninstall and webhooks

| Gadget | Template |
| --- | --- |
| `api/models/shopifyShop/actions/install.*` | `hooks: { afterAuth: async ({ session, admin }) => { ... } }` in `shopifyApp({...})` in `app/shopify.server.ts` |
| `api/models/shopifyShop/actions/uninstall.*` | `app/routes/webhooks.app.uninstalled.tsx` (the template's handler already deletes sessions; add the app's own cleanup) |
| A global action with `triggers: { shopify: { webhooks: ["orders/create"] } }`, or a `triggerKey` webhook in the TOML | `app/routes/webhooks.orders.create.tsx`, plus a subscription in `shopify.app.toml` |
| Model actions on `shopify*` models that react to synced changes (`shopifyProduct` `update`, etc.) | A webhook route for the matching topic (`products/update`) |
| Compliance topics (`customers/data_request`, `customers/redact`, `shop/redact`) | `app/routes/webhooks.customers.redact.tsx` etc., subscribed under `compliance_topics` |

A webhook route:

```ts
// app/routes/webhooks.orders.create.tsx
import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, admin } = await authenticate.webhook(request);
  // admin is undefined until the shop has a session (it opened the app after the move).
  await handleNewOrder(shop, payload);
  return new Response();
};
```

```toml
[[webhooks.subscriptions]]
topics = [ "orders/create" ]
uri = "/webhooks/orders/create"
```

Replace Gadget's absolute webhook `uri`s (`https://webhooks.gadget-services.net/...`) with relative paths like this. Webhook handlers must answer within 5 seconds; keep them short.

## Synced Shopify models

Gadget kept a copy of Shopify data (`shopifyProduct`, `shopifyOrder`, ...) in its database. The new app doesn't sync by default.

- **Reads for a page** (`api.shopifyProduct.findMany`): query the Admin API in the route's `loader`. For example:
  ```graphql
  query Products($first: Int!, $query: String) {
    products(first: $first, query: $query) {
      nodes { id title handle status totalInventory }
    }
  }
  ```
- **The app needs its own copy** (joins with custom models, reports over thousands of records): store only the fields it uses in a Prisma model, kept current with the matching webhooks (`products/create`, `products/update`, `products/delete`). Fill it once with a backfill run after the switch.
- **Fields from `shopify.fields` in a schema, or metafield-backed fields (`shopifyMetafield`)**: read them from the Admin API too.

## HTTP routes and the app proxy

| Gadget | Template |
| --- | --- |
| `api/routes/GET-report.ts` | `app/routes/api.report.tsx` exporting `loader` |
| `api/routes/POST-sync.ts` | `app/routes/api.sync.tsx` exporting `action` |
| `api/routes/items/GET-[id].ts` | `app/routes/api.items.$id.tsx` (`params.id`) |
| `reply.code(200).send(obj)` | `return Response.json(obj)` |
| `request.query`, `request.body` | `new URL(request.url).searchParams`, `await request.json()` |
| Routes behind the app proxy (`[app_proxy]` in the TOML) | `app/routes/proxy.*.tsx` with `const { session, liquid } = await authenticate.public.appProxy(request);`, and `[app_proxy] url` set to `<hosted URL>/proxy` |
| Public routes with their own auth (an external service calling in) | A resource route that checks the shared secret from `process.env` itself |

## Frontend (`web/`) → admin routes

| Gadget | Template |
| --- | --- |
| `web/routes/index.jsx`, `web/routes/<page>.jsx` | `app/routes/app._index.tsx`, `app/routes/app.<page>.tsx`; add links in `app/routes/app.tsx` navigation |
| `useFindMany(api.widget, { filter })` | A `loader` that calls `listWidgets(session.shop)`, read with `useLoaderData()` |
| `useFindOne(api.widget, id)` | A `loader` with `params.id` |
| `useAction(api.widget.create)`, `useActionForm` | A `<Form method="post">` or `useFetcher().submit(...)`, handled by the route's `action` |
| `useGlobalAction(api.doThing)` | Same as above, calling the function |
| `<Provider>` from `@gadgetinc/react-shopify-app-bridge`, `useGadget()` | Remove: `app/routes/app.tsx` sets up App Bridge, and `authenticate.admin` handles sessions |
| Polaris web components (`<s-page>`, `<s-button>`) | Keep as they are |
| `@shopify/polaris` React components | Keep them if there are many pages (`npm install @shopify/polaris`), or rewrite with Polaris web components like the template |
| Live queries (`live: true`) | Not available; reload with `useRevalidator()` after changes |

## Not covered

Stop and discuss with the user if the app uses any of these:

- Non-Shopify user accounts (Gadget's `user` model, Google or email sign-in for people outside the Shopify admin).
- Gadget's built-in search or vector fields.
- Multiple environments beyond development and production.
- More than about a million records in one model.
