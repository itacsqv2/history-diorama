# Cloudflare deploy

> The Italian version is [DEPLOY-CLOUDFLARE.it.md](DEPLOY-CLOUDFLARE.it.md). If the two differ, this English file wins.

DIORAMA moves from Vercel to Cloudflare in milestone M7. Pages serves the app, a Pages Function serves `/data/*` from a private R2 bucket (#274), and Vercel stays live until the switch. This page holds the Pages project and its headers. The data update procedure is in "Data update" (#276).

## Pages project

The owner created the project `diorama`, linked to the GitHub repository. It deploys on every push to `main` at https://diorama-7qy.pages.dev/.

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
| Vercel | App plus data at most 95 MB | Vercel Hobby's 100 MB upload limit |

The Vercel check runs only with `--target vercel`. `scripts/deploy-vercel.ps1` runs it. The 35 MB limit on events plus details is a page performance budget in the data build, not a host limit.

## Headers

`app/public/_headers` gives the static files the same headers Vercel sends. Vite copies it to `app/dist/_headers`, and Pages reads it from there ([docs](https://developers.cloudflare.com/pages/configuration/headers/)). Pages allows 100 rules and 2,000 characters per line; the file uses 3 rules.

| Path | Header |
|---|---|
| `/*` | `Content-Security-Policy`: `default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'` |
| `/*` | `X-Content-Type-Options: nosniff` |
| `/*` | `Referrer-Policy: strict-origin-when-cross-origin` |
| `/*` | `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` |
| `/assets/*` | `Cache-Control: public, max-age=31536000, immutable` |
| `/third-party-licenses.txt` | `Content-Type: text/plain; charset=utf-8` |

`/data/*` is not in the file. Pages does not apply `_headers` to a Function's response, so the Function sets the data headers itself (#274).

`vercel.json` stays the source for Vercel. `app/test/pages-headers.test.ts` fails when `_headers` and `vercel.json` differ outside `/data/`. Change both files in the same PR.

## Data update

Owned by #276.
