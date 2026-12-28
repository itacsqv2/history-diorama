# Costs and limits on Cloudflare

> Italiano: [COSTS.it.md](COSTS.it.md)

DIORAMA on Cloudflare costs 0 a month, and the design cannot bill without a change the owner makes by hand. This page shows why, with the figures it rests on, and lists what would break that.

The site is `https://diorama.chscq.info`, a custom domain of the Cloudflare Pages project that also answers at `https://diorama-7qy.pages.dev`. Both addresses count against the same allowances. The data lives in a private R2 bucket, `diorama-bucket` (EU), that only a Pages Function reads, through its binding. Every request whose path starts with `/data/` goes through that Function. The app shell (HTML, JS, CSS, fonts) is served as static Pages assets.

## What is free, and the limit that matters

| Part | Free allowance | Source |
|---|---|---|
| Pages static requests | Free and unlimited, on free and paid plans | [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) |
| Pages Functions | Count against the Workers Free quota: 100,000 requests a day, reset at midnight UTC | [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) |
| Over the Functions limit | Workers return error 1027 (fail closed) and are not billed | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| R2 storage | 10 GB-month | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 Class A (writes, lists) | 1 million a month | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 Class B (reads, `GetObject`) | 10 million a month | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 egress | Free | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |

Past the R2 free tier, Class B costs $0.36 per million and storage $0.0185 per GB-month ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). Normal use does not get there.

The Workers limits page documents error 1027 for Workers. The Pages pricing page says Pages Functions count against the same Workers Free quota, but does not repeat the error. Read the Pages case as the same behaviour. The owner can confirm it once the site is live, in Functions Metrics (see "What the owner does").

## Requests per visit, measured

The spec `app/e2e/requests-per-visit.spec.ts` counts the requests whose URL path starts with `/data/`, on the full data (`npm run data`, `fixture_cut` count 0, 84 MB). The table below was measured on data 2026-12-19 and has not been re-measured since. Later versions add galleries, portraits, voyages, Roman roads, journeys and clothing, and `2026-12-26` the modern reference of Milan, which can add requests to a visit. Re-run the spec on the current data before relying on the visit counts. It is opt-in, so the normal e2e run is unchanged:

```
npm run data
DIORAMA_MEASURE_REQUESTS=1 npx playwright test app/e2e/requests-per-visit.spec.ts --project=desktop --project=mobile
npm run data:fixtures
```

Each visit runs three times on a fresh browser context (empty cache), against the gzip static host with the `vercel.json` cache headers. The engine worker's requests count. Bytes are response body sizes on the wire. The counts were the same in all three runs, so the median equals the maximum.

- **Journey**: the PRODUCT.md journey in one page load: world at 1500, Europe, Italy, Milan, search to Santa Maria delle Grazie, 1450 to 1550, the Meanwhile list, deep time at 270 Ma and back to 1500.
- **Phone**: open, scrub the timeline, tap an event (a click on desktop).
- **Deep time**: open, then 270 Ma, 66 Ma, 540 Ma and 9 Ga.

| Visit | Viewport | `/data/` requests (median = max) | Of which JSON | Of which `.pmtiles` | Bytes | Visits a day under 100,000 |
|---|---|---|---|---|---|---|
| Journey | desktop | 146 | 33 | 109 | 3.5 MB | 684 |
| Journey | mobile | 98 | 33 | 61 | 3.1 MB | 1,020 |
| Phone | desktop | 72 | 19 | 49 | 2.7 MB | 1,388 |
| Phone | mobile | 47 | 19 | 24 | 2.4 MB | 2,127 |
| Deep time | desktop | 52 | 26 | 21 | 2.4 MB | 1,923 |
| Deep time | mobile | 41 | 26 | 10 | 2.2 MB | 2,439 |

Visits a day is `floor(100,000 / requests)`. Some requests repeat the same range of an archive (for example 146 requests, 104 distinct on the desktop journey), so the counts are on the safe side. The synthetic OpenStreetMap reference archive for Milan is not published, so its range requests are not in the table. Add them if it ships.

Reading the table:

- The heaviest scripted visit, the full journey on a desktop, makes 146 requests. That is under the 300 the plan set as the line for a fix, so no change is proposed.
- The worst case is about 680 such visits a day. A mix of lighter visits gives 1,000 to 2,400 a day. These are visits that start with an empty cache; a returning reader gets JSON from the browser cache for 5 minutes (`max-age=300`) and archives for 24 hours.
- Above the limit the Function fails closed for the rest of the UTC day. The app shell still loads, because it is static, but the map has no data until midnight UTC.

## Why the monthly bill stays at 0

1. Static requests are free and unlimited, so the app shell never costs anything.
2. The Function cannot exceed 100,000 requests a day without failing, and a failed request is not billed on the free plan. The limit is a cap, not a meter.
3. A Function request that misses the edge cache makes one Class B operation for the file. It makes up to three more: one index file when neither the memory nor the edge has it (#306), one check for an `If-Range` header, and one read of the whole archive to warm the edge. An average of up to three operations a request stays free even at the cap: 100,000 × 31 × 3 = 9.3 million a month, under the 10 million free. All four on every request of a month would be 12.4 million, about $0.86 over the free tier. Normal visits do not get there: a hit in the edge cache reads nothing, and an index file is read once and then kept.
4. Class A operations happen only when the owner uploads data with `scripts/publish-data-r2.mjs`. Data `2026-12-26c` has 14,281 files, and a version uploads only new and changed files plus 256 index files: this one wrote 5 files and the index. A release with nothing to share writes about 14,500 objects, far under 1 million.
5. R2 egress is free, so the bytes in the table cost nothing.
6. Data `2026-12-26c` is 694 MB, of which 23.7 MB are new files. On 2026-12-28 the bucket keeps `2026-12-26`, `2026-12-26b` and `2026-12-26c`, all with manifests; `2026-12-22` and `2026-12-22b` are retired, and the files that only they used were deleted that day (688 MB). The kept versions still use about 618 MB in `v/2026-12-22b/`. It also holds files that no manifest names, such as the guide videos (about 36 MB) and leftover `2026-12-19` files, which a later cleanup can delete. In total that is about 0.85 GB, against 10 GB free and the owner's 3 GB cap (`STORAGE_CAP` in the publish script, which keeps the three newest versions).

## What would break it

- **A public bucket, or an `r2.dev` URL.** Readers would then hit R2 directly, with no 100,000 a day cap. The free Class B tier would be the only limit, and above it every million reads costs $0.36. Keep the bucket private and read only through the Function binding.
- **A paid Workers plan.** The daily cap goes away and Functions requests are billed past the included amount. Do not switch the plan without redoing this page.
- **A custom domain with extra products** (Argo, Load Balancing, a paid zone plan). They bill on their own.
- **Data growth.** More than 10 GB stored, or a release that writes over 1 million objects in a month.
- **A change that makes a visit much heavier**, for example a Function call per tile in a new layer. Re-run the spec and update the table. If a visit passes 300 requests, serve the small JSON files as static Pages assets (free, no Function call), or build larger chunks so a view needs fewer requests.

## What the owner does

1. **Watch Functions usage.** Cloudflare dashboard, Workers & Pages, the project, Functions Metrics ([doc](https://developers.cloudflare.com/pages/functions/metrics/)). It shows total, successful and errored requests. A rise in errors near the end of the UTC day means the cap was hit.
2. **Watch R2.** R2 object storage, Overview, the bucket, Metrics tab ([doc](https://developers.cloudflare.com/r2/platform/metrics-analytics/)). It shows operations and storage.
3. **Set a Usage Based Billing notification, if the account allows it.** Notifications, add, type Billable Usage. The notification list says it is included with Professional plans or higher and for pay-as-you-go accounts only ([notifications list](https://developers.cloudflare.com/notifications/notification-available/), [Usage Based Billing](https://developers.cloudflare.com/billing/usage-based-billing/)). A free account probably cannot use it. The owner checks in the dashboard.
4. **Keep the bucket private.** Check that the bucket's Public Development URL (`r2.dev`) is off and that no custom domain is attached.

All figures were read on developers.cloudflare.com on 2026-12-21. The request counts come from the spec above, on the commit of the PR that added it.
