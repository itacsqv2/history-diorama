# Pubblicare DIORAMA su Cloudflare

> Il riferimento è la versione inglese, [DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md). Questo file la traduce. Se le due versioni non coincidono, vale quella inglese.

DIORAMA gira su Cloudflare Pages. Il sito è la build statica in `app/dist`. I dati non sono nella build: stanno nel bucket R2 privato `diorama-bucket` (giurisdizione UE) e una Function di Pages serve `/data/*` da lì (`functions/data/[[path]].ts`, #274). Il progetto Pages è `diorama` su <https://diorama-7qy.pages.dev>. I comandi di questa pagina li eseguono solo il proprietario e il coordinatore. Gli agenti eseguono `--dry-run` e non scrivono mai sull'account.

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

## Aggiornare i dati

Un aggiornamento dei dati è una nuova cartella nel bucket più una pull request che punta il sito a quella cartella.

**Come è organizzato il bucket.**

| Chiave | Contenuto |
|---|---|
| `v/<versione>/<percorso>` | I file di `app/public/data` cambiati rispetto alla versione di base (tutti, per la prima versione). La Function legge `/data/<percorso>` da `v/<DATA_VERSION>/<percorso>`. |
| `manifests/<versione>.json` | `{"version", "files": {"<percorso>": {"size", "sha256", "from"?}}}`: ogni file della versione. `from` indica la versione più vecchia, nella cui cartella sta un file invariato. Si scrive per ultimo: una versione senza manifest è incompleta. |
| `manifests/index.json` | `{"versions": [...]}`, le versioni presenti nel bucket. Wrangler non sa elencare gli oggetti di R2, quindi lo script tiene questa lista da sé. |

Il nome di una versione è una data, come `2026-12-19`. I nomi devono ordinarsi nell'ordine di pubblicazione, perché lo script tiene le più recenti in base al nome.

**Passi.**

1. Costruisci i dati completi: `npm run data`. La build richiede la raccolta degli abiti in `data/dress-out/dress/` (`python -m pipeline.dress.harvest`); senza, la build fallisce. Per pubblicare senza la sezione sugli abiti, esegui `python -m pipeline.build --snapshot --no-dress`.
2. Controlla il piano, che non scrive nulla:

   ```
   node scripts/publish-data-r2.mjs --version 2026-12-19 --dry-run
   ```

   Serve `wrangler login` (accesso in lettura all'account). `--data <cartella>` legge una cartella diversa da `app/public/data`.
3. Pubblica: lo stesso comando senza `--dry-run`.
4. Controlla la versione con un'anteprima Pages prima del cambio (vedi "Controllo prima del cambio" più sotto).
5. Sposta il sito. Lo script stampa questo passo alla fine. Apri una pull request che imposta `DATA_VERSION` in `wrangler.toml`, sia sotto `[env.production.vars]` sia sotto `[env.preview.vars]`. Pages pubblica al merge.
6. Per tornare indietro, annulla quella pull request (revert). La cartella vecchia resta nel bucket finché è tra le tre più recenti.

**Cosa controlla e fa lo script.**

- Rifiuta una cartella in cui `sources.json` manca, non ha record o contiene `fixture_cut` (le fixture di test).
- Scrive il manifest: dimensione e sha256 di ogni file.
- Legge il manifest della versione di base: la più recente tra le altre nell'indice, o quella indicata con `--base <versione>`. Un file con la stessa dimensione e lo stesso sha256 non viene caricato. La sua voce nel manifest riceve `"from": "<versione>"`, la versione nella cui cartella stanno i byte (mai una catena: se anche la base lo condivide, `from` è la cartella originale). `--full` ignora la base e carica tutto.
- `--resume <url base>` completa un caricamento interrotto prima del manifest (per esempio una corsa file per file fermata). Wrangler non sa elencare un bucket, quindi lo script invia un HEAD per ogni file a una preview che serve questa versione (`<url base>/data/<percorso>`). Un file che risponde 200 con la dimensione del manifest conta come caricato e viene saltato. Gli altri vengono caricati. Lo script rifiuta `--resume` se la versione ha già un manifest: vale lo skip normale per sha256.
- Carica gli altri file in `v/<versione>/` con `wrangler r2 bulk put`: un processo wrangler per ogni gruppo di al massimo 500 file dello stesso content type (la stessa tabella della Function), 20 caricamenti alla volta, un gruppo dopo l'altro. Un gruppo che fallisce viene ritentato intero, fino a quattro volte. Se un file continua a fallire, non carica il manifest ed esce con 1. Rilancia lo stesso comando.
- Carica `manifests/<versione>.json`, poi `manifests/index.json`.
- Salta un file se `manifests/<versione>.json` esiste già e ha lo stesso sha256 per quel file. Così una seconda esecuzione per la stessa versione costa poco.
- `--dry-run` stampa quanti file vengono caricati e quanti condivisi, con una stima del tempo.

**Controllo prima del cambio.** Pubblicare una versione non cambia nulla online. Per vedere che un sito la serve, punta prima un'anteprima: apri una pull request che imposta `DATA_VERSION` sotto `[env.preview.vars]`, aspetta il deploy di anteprima di Pages, poi lancia:

```
node scripts/publish-data-r2.mjs --version 2026-12-19 --verify https://<hash>.diorama-7qy.pages.dev
```

Il controllo legge `manifests/<versione>.json`, invia una HEAD per ogni file a `<base>/data/<percorso>` e richiede stato 200 e la dimensione del manifest in `Content-Length` (chiede nessuna compressione). Poi scarica 20 file, compreso il più grande, e confronta dimensione e sha256. Ritenta ogni richiesta fino a tre volte dopo un errore di rete o una risposta 5xx, ed elenca un file solo dopo l'ultimo tentativo. Elenca ogni problema ed esce con 1 se ce n'è uno. Sposta la produzione solo dopo che passa.

**Velocità.** Il vecchio script avviava un processo wrangler per file e impiegava circa 12 secondi a file sul computer del proprietario (12.231 file, circa 7 ore): il costo era l'avvio del processo, non il caricamento. Un'esecuzione bulk parte una volta per gruppo (misurato sullo stesso computer, R2 locale: 600 file in 33 s in una sola esecuzione, contro 17 s per ciascuno di 5 file singoli). Il limite ora è quello di wrangler per un'esecuzione, 1.100 richieste ogni 5 minuti, e quello dell'API Cloudflare per l'account, 1.200 ogni 5 minuti. Lo script stampa `about N min` come una finestra di 5 minuti ogni 1.100 file: un caricamento completo di 12.000 file richiede al massimo circa 60 minuti, e una versione con 2.000 file cambiati circa 10 minuti.

**File condivisi e Function.** La Function legge prima `v/<DATA_VERSION>/<percorso>`. Solo se quella chiave manca legge `manifests/<DATA_VERSION>.json` (tenuto nel Worker per 60 secondi) e, se la voce ha `from`, il file in `v/<from>/<percorso>`. Un percorso che il manifest non elenca dà 404, anche se una cartella più vecchia lo contiene. Una versione pubblicata prima di questa modifica non ha voci `from`, quindi si legge come prima. La chiave della cache all'edge porta ancora la versione richiesta.

**Errori e versione di wrangler.** Lo script esegue il pacchetto `wrangler` installato, fissato a `4.176.1` (la `devDependency` esatta), e rifiuta un'altra versione. Non esegue mai `npx wrangler`: un `npx` senza versione ha scaricato una nuova patch a metà di un caricamento il 2026-12-21 e 35 file sono falliti. Un file che fallisce viene ritentato, poi segnalato per nome. Se anche un solo file fallisce, lo script esce con 1 e non carica il manifest, quindi la versione resta incompleta.

**Il tetto di spazio.** Il bucket può contenere 3 GB (decimali) in tutte le versioni insieme. Prima di caricare, lo script somma i byte che scriverebbe alla dimensione del bucket e si ferma se la somma supera il tetto. Prende la dimensione da `wrangler r2 bucket info`, che è arrotondata e in ritardo di qualche minuto rispetto a un caricamento. Somma anche i manifest delle versioni in `manifests/index.json` e usa il valore maggiore.

**Versioni vecchie.** Lo script tiene le tre versioni più recenti. Per le più vecchie stampa i comandi `wrangler r2 object delete`, uno per file, e non li esegue mai. Eseguili quando il sito non legge più quella versione. Un file di una versione ritirata che una versione tenuta legge tramite `from` non è nell'elenco, e lo script dice quanti ne ha lasciati fuori. Una versione senza manifest non si può elencare: lo script lo segnala. Cancella una versione solo quando nessun'altra versione dell'indice legge la sua cartella.

**Controllo dopo il cambio.** Apri il sito e i percorsi `/data/...` che carica (DevTools, Network): rispondono 200 con gli header di `functions/_lib/data.ts`.
