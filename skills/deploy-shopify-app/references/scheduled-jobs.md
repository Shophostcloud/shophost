# Scheduled jobs and background work

ShopHost apps sleep when nobody is using them, so timers inside the app (`setInterval`, `node-cron`) don't fire reliably. Use ShopHost's scheduler instead: the app lists its jobs in a file, and at the scheduled minute ShopHost sends a signed `POST` to the job's path, which wakes the app.

Use it for anything that has to happen on a clock: review-request emails some days after delivery, loyalty points that expire, a nightly supplier stock or price import, a weekly report, clearing old rows.

## 1. List the jobs

Create `shophost.jobs.json` in the app's root folder and commit it:

```json
{
  "jobs": [
    { "name": "review-requests", "path": "/jobs/review-requests", "schedule": "0 * * * *" },
    { "name": "supplier-sync", "path": "/jobs/supplier-sync", "schedule": "30 2 * * *" }
  ]
}
```

- `name`: lowercase letters, digits and hyphens.
- `path`: a route in this app. ShopHost only ever calls the app's own URL.
- `schedule`: five cron fields (minute, hour, day of month, month, weekday), **in UTC**. `*/15 * * * *` is every 15 minutes, `0 7 * * 1-5` is weekdays at 07:00 UTC. `@hourly`, `@daily`, `@weekly` and `@monthly` also work. Convert the user's local time to UTC and tell them which you used.
- Up to 10 jobs per app. Prefer the least frequent schedule that does the job: every run wakes the app.

A mistake in this file fails the deploy with a message that says what is wrong; nothing changes until it is fixed.

## 2. Write the route

One route file per job. In the React Router template, `app/routes/jobs.review-requests.tsx` serves `/jobs/review-requests`:

```ts
import type { ActionFunctionArgs } from "react-router";
import { timingSafeEqual } from "node:crypto";
import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";

// Only ShopHost knows SHOPHOST_JOB_SECRET. Without this check anyone could trigger the job.
function fromShopHost(request: Request) {
  const secret = process.env.SHOPHOST_JOB_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const got = Buffer.from(request.headers.get("authorization") ?? "");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export const action = async ({ request }: ActionFunctionArgs) => {
  if (!fromShopHost(request)) return new Response("Forbidden", { status: 403 });

  const deadline = Date.now() + 40_000; // answer well inside the 60-second limit
  while (Date.now() < deadline) {
    const due = await prisma.reviewRequest.findMany({ where: { sentAt: null, sendAfter: { lte: new Date() } }, take: 20 });
    if (due.length === 0) return Response.json({ more: false });
    for (const item of due) {
      const { admin } = await unauthenticated.admin(item.shop); // the shop's stored offline session
      // ... do the work for this item ...
      await prisma.reviewRequest.update({ where: { id: item.id }, data: { sentAt: new Date() } });
    }
  }
  return Response.json({ more: true }); // out of time: ShopHost calls again straight away
};
```

Rules for every job route:

- **Check the secret first**, exactly as above. ShopHost sets `SHOPHOST_JOB_SECRET` on the app at the first deploy that has jobs; never set or print it yourself.
- **Answer within 60 seconds.** Work in batches against a time budget.
- **Long jobs:** when work is left, answer `{"more": true}` and ShopHost calls the route again immediately, up to 120 calls and 30 minutes per run. Each call must pick up where the last one stopped, so keep progress in the database (a `sentAt` column, a cursor row), never in memory.
- **Make it safe to repeat.** A call can time out after it did the work. Mark each item done as you go, so a second call skips it.
- **One run at a time.** ShopHost never starts a job while its previous run is still going.
- There is no merchant session in a job. Use `unauthenticated.admin(shop)` with the shop domains stored in the `Session` table.
- A response other than 2xx marks the run failed. The response body (first 300 characters) is kept as the run's detail, so return something useful, such as `{"more": false, "sent": 14}`.

## 3. Test locally, then deploy

Add `SHOPHOST_JOB_SECRET="dev"` to `.env`, start the app, and call the job:

```
curl -i -X POST -H "Authorization: Bearer dev" http://localhost:<port>/jobs/review-requests
```

Also check that it answers 403 without the header. Then deploy; the deploy output lists the jobs it registered.

```
shophost jobs                     # each job, its schedule and its last run
shophost jobs run review-requests # run it now and wait for the result
```

Always run each new job once with `jobs run` after deploying, and read `shophost logs` if it fails.

## Work that starts from a webhook or a click

If a webhook or a button starts work that takes longer than about 20 seconds, don't do it inside that request:

1. In the webhook or action, insert a row into a small `Job` table (what to do, for which shop, status `pending`) and answer straight away.
2. Add a scheduled job such as `{"name": "work-queue", "path": "/jobs/work-queue", "schedule": "*/5 * * * *"}` that takes pending rows in batches, as in the route above.

The work then starts within five minutes. Tell the user about that delay; if they need it sooner, a `* * * * *` schedule runs every minute but keeps the app awake all the time.

## Removing a job

Delete it from `shophost.jobs.json` and deploy. The list is replaced on every successful deploy.
