# Deploying DIORAMA on Cloudflare

> Italiano: [DEPLOY-CLOUDFLARE.it.md](DEPLOY-CLOUDFLARE.it.md).

DIORAMA runs on Cloudflare Pages. The site is the static build in `app/dist`. The data is not in the build: it sits in the private R2 bucket `diorama-bucket` (EU jurisdiction), and a Pages Function serves `/data/*` from it (`functions/data/[[path]].ts`, #274). The site is <https://diorama.chscq.info>, a custom domain of the Pages project `diorama`, which also answers at <https://diorama-7qy.pages.dev>. Only the owner and the coordinator run the commands on this page. Agents run `--dry-run` and never write to the account.

## Pages project

The owner created the project `diorama`, linked to the GitHub repository. It deploys on every push to `main` at https://diorama-7qy.pages.dev/.

### Custom domain

The production address is `https://diorama.chscq.info` (#288). The owner added it as a custom domain of the project; it is a CNAME to `diorama-7qy.pages.dev`. Cloudflare issues its certificate and redirects `http://` to `https://` with a 301. Both addresses serve the same deployment, with the same headers.

The production build writes `robots.txt` with a `Sitemap` line and `sitemap.xml` for the custom domain. `scripts/seo-files.mjs` takes the address from `DIORAMA_SITE_URL` if set. Otherwise, on a Pages build (`CF_PAGES=1`) of the branch `main`, it uses `PRODUCTION_SITE_URL`, `https://diorama.chscq.info`. Preview builds get no sitemap. To move the site to another domain, change `PRODUCTION_SITE_URL` and this section in one pull request.

Neither address sends `Strict-Transport-Security`. Pages does not add it, and `_headers` does not set it. HSTS is a zone setting (SSL/TLS, Edge Certificates) that only the owner can turn on.

An old Vercel deployment (`https://diorama-theta.vercel.app`) holds data 2026-12-19. The owner paused its project on 2026-12-23: it answers 503 `DEPLOYMENT_PAUSED` and can be resumed in Vercel, under Settings, General. It is not the host and gets no new data: its 95 MB upload cap counts `media/` and `dress/img/`, so current data does not fit it.

| Setting | Value |
|---|---|
| Framework preset | None |
| Root directory | `/` (the repository root) |
| Build command | `npm run build` |
| Build output directory | `app/dist` |
| Node.js | 24, from `.nvmrc` |
| Python | not installed (see below) |

The Pages build has no full data: `app/public/data` is gitignored, and the data lives in R2.

### Why the build image used to install Python

The first build log said `Detected the following tools from environment: nodejs@24.22.1, python@3.14.3, npm@10.9.9`. Cloudflare's build image reads `.python-version` and `runtime.txt` at the repository root ([build image](https://developers.cloudflare.com/pages/configuration/build-image/)). Our `.python-version` sat there for the data pipeline, so the image installed Python 3.14.3 and spent about 2 of the 4 minutes on it. The app build is Node only.

The file now lives at `pipeline/.python-version`. The build image does not look there, and the local pipeline reads it from there (`scripts/python.mjs`). The `.venv` setup in `TESTING.md` is unchanged. Tools that read `.python-version` by walking up from the current folder, such as pyenv, find it when run inside `pipeline/`.

If a future build log lists `python` again, check that no `.python-version`, `runtime.txt` or `.tool-versions` file has returned to the root. Setting `PYTHON_VERSION` in the dashboard does not help: it chooses a version, not whether to install one.

### Size limits

`npm run build` ends with `scripts/check-deploy-size.mjs`, which checks the limits in `scripts/deploy-budget.json`:

| Target | Limit | Source |
|---|---|---|
| Pages | At most 20,000 files and 25 MiB per file in `app/dist`; the app without `data/` at most 3.7 MB | Pages limits; the app reserve is #210 |
| R2 | `data/` at most 3 GB per version, a warning above 1 GB | Our budget |
| Vercel (old fallback only) | App plus data at most 95 MB, `data/roads` left out | Vercel Hobby's 100 MB upload limit |

The Vercel check runs only with `--target vercel`. `scripts/deploy-vercel.ps1` runs it. The 35 MB limit on events plus details is a page performance budget in the data build, not a host limit.

## Headers

`app/public/_headers` gives the static files the headers of `vercel.json`. Vite copies it to `app/dist/_headers`, and Pages reads it from there ([docs](https://developers.cloudflare.com/pages/configuration/headers/)). Pages allows 100 rules and 2,000 characters per line; the file uses 3 rules.

| Path | Header |
|---|---|
| `/*` | `Content-Security-Policy`: `default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'` |
| `/*` | `X-Content-Type-Options: nosniff` |
| `/*` | `Referrer-Policy: strict-origin-when-cross-origin` |
| `/*` | `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` |
| `/assets/*` | `Cache-Control: public, max-age=31536000, immutable` |
| `/third-party-licenses.txt` | `Content-Type: text/plain; charset=utf-8` |

`/data/*` is not in the file. Pages does not apply `_headers` to a Function's response, so the Function sets the data headers itself (#274).

`vercel.json` stays the reference: `scripts/serve-static.mjs` serves the browser tests with it, and the Function copies its security headers. `app/test/pages-headers.test.ts` fails when `_headers` and `vercel.json` differ outside `/data/`. Change both files in the same PR.

## Missing files

`app/public/404.html` makes Pages answer 404 with `Cache-Control: no-store` for a file that does not exist. Keep it. Without it, Pages sends `index.html` with status 200, and under `/assets/` it adds `immutable`, so a browser can keep HTML in place of a code file for a year and show no map (#354). The app keeps its state in the hash, so it needs no fallback page.

## Updating the data

A data update is a new version in the bucket plus a pull request that points the site at it. A version stores only its new and changed files and shares the rest with older versions (#306).

**How the bucket is laid out.**

| Key | Holds |
|---|---|
| `v/<version>/<path>` | The files that were new or changed in that version. The folder `v/2026-12-22b/` belongs to a retired version, but later versions still read files in it: never delete the folder. |
| `index/<version>/<00..ff>.json` | `{"<path>": "<R2 key>"}`: which object holds each path. A hash of the path picks one of the 256 files (`functions/_lib/dataIndex.ts`). The Function reads `/data/<path>` through the index of `DATA_VERSION`. |
| `manifests/<version>.json` | `{"version", "files": {"<path>": {"size", "sha256", "key"}}}`, where `key` is the R2 key that holds the bytes. Written after the files and the index: a version without a manifest is incomplete. |
| `manifests/index.json` | `{"versions": [...]}`, every version published with a manifest, retired ones included. R2 has no listing command in wrangler, so the script keeps this list itself. |

A version name is the label of the snapshot it was built from: a date such as `2026-12-22`, plus up to four lowercase letters or digits for a second snapshot of the same day (`2026-12-22b`, from `npm run data:refresh -- --suffix b`). Names must sort in publish order, because the script keeps the newest by name. `functions/_lib/config.test.ts` checks the shape in `wrangler.toml`. When only the committed inputs (`data/flows/`, `data/roads/`, `data/cosmos/`, `journeys/`) or the pipeline code change, there is no new snapshot: the version reuses the lock and takes the next letter (`2026-12-26b` after `2026-12-26`).

On 2026-12-28 the site serves `2026-12-26c`. The bucket keeps `2026-12-26`, `2026-12-26b` and `2026-12-26c`, all with manifests. `2026-12-22` and `2026-12-22b` are retired: on that day a cleanup deleted 13,133 objects: the 12,619 data files that only they used (688 MB), their 512 index files and their 2 manifests. `manifests/index.json` still lists them, which is harmless: the script expects retired versions without a manifest. The bucket also holds files that no manifest names, such as the guide videos (about 36 MB) and leftover `2026-12-19` files, which a later cleanup can delete. In total that is about 0.85 GB of the 3 GB cap. The next version retires `2026-12-26`: the script keeps the three newest.

**Steps.**

1. Build the full data: `npm run data`. The test fixtures are not enough. The build needs the clothing harvest in `data/dress-out/dress/` (`python -m pipeline.dress.harvest`); without it the build fails. A new harvest reads the museums' live data and may select other objects. To keep the published selection when the folder is lost, copy `dress/` from the published version, check every file against its R2 manifest, and rebuild `data/dress-out/dress/sources.json` from the two museum records in the published `sources.json` (`harvest.source_records`). Keep a copy of the folder outside the worktrees. To publish with no clothing section, run `python -m pipeline.build --snapshot --no-dress`.
2. Check the plan, which writes nothing:

   ```
   node scripts/publish-data-r2.mjs --version 2026-12-19 --dry-run
   ```

   It needs `wrangler login` (read access to the account). `--data <folder>` reads another folder than `app/public/data`.
3. Publish: run the same command without `--dry-run`.
4. Check the version through a Pages preview before you switch (see "Check before the switch" below).
5. Switch the site. The script prints this step at the end. Open a pull request that sets `DATA_VERSION` in `wrangler.toml` under both `[env.production.vars]` and `[env.preview.vars]`. Pages deploys on merge.
6. Roll back by reverting that pull request. The files of the old version stay in the bucket as long as it is among the three newest.

**What the script checks and does.**

- It refuses a folder whose `sources.json` is missing, has no records, or holds `fixture_cut` (the test fixtures).
- It writes the manifest: the size and sha256 of every file.
- It compares the size and sha256 of every file with the three newest versions. A file that one of them holds is shared: the new version names the same object. `--dry-run` prints how many files are shared.
- It uploads the other files to `v/<version>/` with `wrangler r2 bulk put` (the content types are the same table as the Function): one wrangler process per batch of up to 500 files of one content type, 20 uploads at a time, batches one after another. The script paces the PUTs to at most 1,000 per 5 minutes. A batch that fails (a 429 included) waits 5 minutes and is tried again, up to four times. If it still fails, the script uploads no manifest, exits 1 and names the files of the batch. Run the same command again.
- It writes a progress file (`diorama-r2-progress-<version>.json` in the temp folder, or the file named by `--progress`) with the sha256 of each file whose batch went up. A rerun for the same version skips those files, so a stopped upload continues where it stopped instead of starting from zero. The script deletes the file after it publishes the manifest. A file whose sha256 changed is uploaded again.
- It uploads the 256 index files, then `manifests/<version>.json`, then `manifests/index.json`.
- It skips a file when `manifests/<version>.json` already exists and has the same sha256 for it. That makes a second run for the same version cheap. The script refuses a published version whose files changed: sites keep its index for a day, and other versions share its files. Use a new version name.

**A version from before the index.** The Function answers 502 for a version that has no index files. `node scripts/publish-data-r2.mjs --version <version> --write-index` writes them from the manifest, and adds the keys to the manifest. It changes no data file. Every version now in the bucket has its index.

**Rolling back the Function.** The Function from before #306 reads only `v/<DATA_VERSION>/`. No version in the bucket has a complete folder since the cleanup of 2026-12-28, so that Function can no longer serve the data. To go back to it, first publish the full data under a new version name with the script from before #306 (`git show 4c627b0^:scripts/publish-data-r2.mjs`): the current script shares files and cannot write a full copy. Do not run the delete commands that the old script prints: they include files that other versions use.

**Check before the switch.** Publishing a version changes nothing live. To see that a site can serve it, point a preview at it first: open a pull request that sets `DATA_VERSION` under `[env.preview.vars]`, wait for the Pages preview deployment, then run:

```
node scripts/publish-data-r2.mjs --version 2026-12-19 --verify https://<hash>.diorama-7qy.pages.dev
```

The check reads `manifests/<version>.json`, sends a HEAD for every file to `<base>/data/<path>`, and requires status 200 and the manifest size in `Content-Length` (it asks for no compression). Then it downloads 20 files, the largest among them, and compares size and sha256. It tries each request up to three times on a network error or a 5xx answer, and lists a file only after the last try. It lists every problem and exits 1 if there is one. Switch production only after it passes.

**Speed and the account limit.** The old script started one wrangler process per file and took about 12 seconds a file on the owner's machine (12,231 files, about 7 hours): the start of the process, not the upload, was the cost. A bulk run starts once for a batch (measured on the same machine, local R2: 600 files in 33 s in one run, against 17 s for each of 5 single files). The limit now is the Cloudflare API: 1,200 requests per 5 minutes for the whole account, shared by every run and tool, and wrangler does not retry a 429. The script keeps to 1,000 PUTs per 5 minutes, so it leaves room for the manifest and other commands. The 256 index files count too. Do not run two publishes, or another bulk tool, at the same time. `--dry-run` prints `about N min`, one 5-minute window per 1,000 files: 12,231 files take about 65 minutes, and 2,000 files about 15 minutes. The real publish of `2026-12-22` matched the estimate: 12,231 files in about 65 minutes, with no failed batch.

**Failures and the wrangler version.** The script runs the installed `wrangler` package, pinned to `4.176.1` (the exact `devDependency`), and refuses another version. It never runs `npx wrangler`: a bare `npx` fetched a new patch release in the middle of an upload on 2026-12-21 and 35 files failed. A failed file is retried, then reported by name. If any file fails, the script exits 1 and uploads no manifest, so the version stays incomplete.

**The storage cap.** The bucket may hold 3 GB (decimal) across all versions. Before it uploads, the script adds the bytes it would write to the bucket size and stops if the sum is over the cap. It takes the bucket size from `wrangler r2 bucket info`, which is rounded and lags an upload by a few minutes. It also adds up the manifests of the versions in `manifests/index.json`, counting each shared object once, and uses the larger figure.

**Old versions.** The script keeps the three newest versions. For older ones it prints `wrangler r2 object delete` commands and never runs them. The list holds only the objects that no kept version uses, then the index files and the manifest of the old version. Run them once the site no longer reads that version, and before the next publish. `--dry-run` does not print them. A version with no manifest cannot be listed. The script then says whether kept versions still use files in its folder. If they do, never delete that folder. If a kept version has no manifest, the script lists nothing, because that version may use any file.

**Check after the switch.** Open the site and the `/data/...` paths it loads (DevTools, Network): they answer 200 with the headers of `functions/_lib/data.ts`.

## The video guide

The Guide button plays a video from R2, not from Pages: the app reserve has about 100 kB left. The files sit outside every data version, under `guide/<GUIDE_VERSION>/`, and the Function serves `/data/guide/<path>` from the key `guide/<path>` whatever `DATA_VERSION` says (`functions/_lib/data.ts`). A data update therefore never copies or loses them.

| Key | Content type |
|---|---|
| `guide/<GUIDE_VERSION>/guide.webm` | `video/webm` |
| `guide/<GUIDE_VERSION>/guide.it.vtt` | `text/vtt; charset=utf-8` |
| `guide/<GUIDE_VERSION>/guide.en.vtt` | `text/vtt; charset=utf-8` |
| `guide/<GUIDE_VERSION>/poster.webp` | `image/webp` |

The Function sets the content type from the extension, so the one stored with the object does not matter; the commands set it anyway. Browsers show captions only from `text/vtt`.

**Steps.**

1. Record: `npm run guide:record` (about 10 minutes; it needs a GPU, on Windows or Linux; it runs the scenario twice against the live site, read-only, and holds the shared machine's heavy lock). It writes the files to `guide-out/`, plus `docs/media/guide-preview.webp` and `docs/media/guide-poster.webp` for the README, and prints the duration.
2. Pick a new folder name, the recording date (`2026-12-28`), and set `GUIDE_VERSION` and `GUIDE_SECONDS` in `app/src/guide/guide.ts`. Never upload changed files under a folder name that is already live: the Function serves `guide/` as `immutable` for a year, so browsers and the edge keep the old files.
3. Upload, from the repository root, before the pull request merges:

   ```
   V=2026-12-28
   W="node node_modules/wrangler/bin/wrangler.js r2 object put --jurisdiction eu --remote"
   $W diorama-bucket/guide/$V/guide.webm   --file guide-out/guide.webm   --content-type video/webm
   $W diorama-bucket/guide/$V/guide.it.vtt --file guide-out/guide.it.vtt --content-type "text/vtt; charset=utf-8"
   $W diorama-bucket/guide/$V/guide.en.vtt --file guide-out/guide.en.vtt --content-type "text/vtt; charset=utf-8"
   $W diorama-bucket/guide/$V/poster.webp  --file guide-out/poster.webp  --content-type image/webp
   ```

4. Check through the pull request's Pages preview: `curl -sI https://<hash>.diorama-7qy.pages.dev/data/guide/$V/guide.webm` answers 200, `video/webm` and the file size, and the dialog plays with captions.
5. Merge. The old folder stays until no deployed commit names it; then `wrangler r2 object delete` removes its four keys.

The guide adds about 24 MB per recording to the bucket, outside the per-version manifests. The storage cap check of `publish-data-r2.mjs` reads the bucket size, so it counts them.
