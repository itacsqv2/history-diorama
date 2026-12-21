# Deploy su Cloudflare

> Il riferimento è la versione inglese, [DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md). Se le due versioni non coincidono, vale quella inglese.

DIORAMA passa da Vercel a Cloudflare nella milestone M7. Pages serve l'app, una Pages Function serve `/data/*` da un bucket R2 privato (#274) e Vercel resta attivo fino al passaggio. Questa pagina descrive il progetto Pages e i suoi header. La procedura di aggiornamento dei dati è in "Aggiornamento dei dati" (#276).

## Progetto Pages

Il proprietario ha creato il progetto `diorama`, collegato al repository GitHub. Pubblica a ogni push su `main` su https://diorama-7qy.pages.dev/.

| Impostazione | Valore |
|---|---|
| Framework preset | None |
| Cartella radice | `/` (la radice del repository) |
| Comando di build | `npm run build` |
| Cartella di output | `app/dist` |
| Node.js | 24, da `.nvmrc` |
| Python | non installato (vedi sotto) |

La build di Pages non ha i dati completi: `app/public/data` è ignorata da git e i dati stanno in R2.

### Perché l'immagine di build installava Python

Il primo log di build diceva `Detected the following tools from environment: nodejs@24.22.1, python@3.14.3, npm@10.9.9`. L'immagine di build di Cloudflare legge `.python-version` e `runtime.txt` alla radice del repository ([build image](https://developers.cloudflare.com/pages/configuration/build-image/)). Il nostro `.python-version` stava lì per la pipeline dei dati, quindi l'immagine installava Python 3.14.3 e ci metteva circa 2 minuti su 4. La build dell'app usa solo Node.

Il file ora sta in `pipeline/.python-version`. L'immagine di build non lo cerca lì e la pipeline locale lo legge da lì (`scripts/python.mjs`). La configurazione di `.venv` in `TESTING.md` non cambia. Gli strumenti che cercano `.python-version` risalendo dalla cartella corrente, come pyenv, lo trovano se eseguiti dentro `pipeline/`.

Se un futuro log di build elenca di nuovo `python`, controlla che nessun file `.python-version`, `runtime.txt` o `.tool-versions` sia tornato alla radice. Impostare `PYTHON_VERSION` nella dashboard non serve: sceglie una versione, non decide se installarla.

### Limiti di dimensione

`npm run build` termina con `scripts/check-deploy-size.mjs`, che controlla i limiti di `scripts/deploy-budget.json`:

| Destinazione | Limite | Origine |
|---|---|---|
| Pages | Al massimo 20.000 file e 25 MiB per file in `app/dist`; l'app senza `data/` al massimo 3,7 MB | Limiti di Pages; la riserva dell'app è #210 |
| R2 | `data/` al massimo 3 GB per versione, avviso sopra 1 GB | Nostro budget |
| Vercel | App più dati al massimo 95 MB | Limite di upload di 100 MB di Vercel Hobby |

Il controllo Vercel gira solo con `--target vercel`, e lo esegue `scripts/deploy-vercel.ps1`. Il limite di 35 MB per eventi più dettagli è un budget di prestazioni della pagina nella build dei dati, non un limite dell'host.

## Header

`app/public/_headers` dà ai file statici gli stessi header che invia Vercel. Vite lo copia in `app/dist/_headers` e Pages lo legge da lì ([documentazione](https://developers.cloudflare.com/pages/configuration/headers/)). Pages ammette 100 regole e 2.000 caratteri per riga; il file usa 3 regole.

| Percorso | Header |
|---|---|
| `/*` | `Content-Security-Policy`: `default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'` |
| `/*` | `X-Content-Type-Options: nosniff` |
| `/*` | `Referrer-Policy: strict-origin-when-cross-origin` |
| `/*` | `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` |
| `/assets/*` | `Cache-Control: public, max-age=31536000, immutable` |
| `/third-party-licenses.txt` | `Content-Type: text/plain; charset=utf-8` |

`/data/*` non è nel file. Pages non applica `_headers` alla risposta di una Function, quindi è la Function a impostare gli header dei dati (#274).

`vercel.json` resta la fonte per Vercel. `app/test/pages-headers.test.ts` fallisce quando `_headers` e `vercel.json` differiscono fuori da `/data/`. Modifica i due file nella stessa PR.

## Aggiornamento dei dati

Di competenza di #276.
