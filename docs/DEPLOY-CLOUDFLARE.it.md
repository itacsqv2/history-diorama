# Pubblicare DIORAMA su Cloudflare

> Il riferimento è la versione inglese, [DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md). Questo file la traduce. Se le due versioni non coincidono, vale quella inglese.

DIORAMA gira su Cloudflare Pages. Il sito è la build statica in `app/dist`. I dati non sono nella build: stanno nel bucket R2 privato `diorama-bucket` (giurisdizione UE) e una Function di Pages serve `/data/*` da lì (`functions/data/[[path]].ts`, #274). Il sito è <https://diorama.chscq.info>, un dominio personalizzato del progetto Pages `diorama`, che risponde anche su <https://diorama-7qy.pages.dev>. I comandi di questa pagina li eseguono solo il proprietario e il coordinatore. Gli agenti eseguono `--dry-run` e non scrivono mai sull'account.

## Progetto Pages

Il proprietario ha creato il progetto `diorama`, collegato al repository GitHub. Pubblica a ogni push su `main` su https://diorama-7qy.pages.dev/.

### Dominio personalizzato

L'indirizzo di produzione è `https://diorama.chscq.info` (#288). Il proprietario l'ha aggiunto come dominio personalizzato del progetto; è un CNAME verso `diorama-7qy.pages.dev`. Cloudflare emette il certificato e reindirizza `http://` su `https://` con un 301. I due indirizzi servono lo stesso deploy, con gli stessi header.

La build di produzione scrive `robots.txt` con la riga `Sitemap` e `sitemap.xml` per il dominio personalizzato. `scripts/seo-files.mjs` prende l'indirizzo da `DIORAMA_SITE_URL`, se impostata. Altrimenti, in una build di Pages (`CF_PAGES=1`) del branch `main`, usa `PRODUCTION_SITE_URL`, `https://diorama.chscq.info`. Le build di anteprima non hanno sitemap. Per spostare il sito su un altro dominio, cambiare `PRODUCTION_SITE_URL` e questa sezione nella stessa pull request.

Nessuno dei due indirizzi manda `Strict-Transport-Security`. Pages non lo aggiunge e `_headers` non lo imposta. HSTS è un'impostazione della zona (SSL/TLS, Edge Certificates) che può attivare solo il proprietario.

Un vecchio deploy su Vercel (`https://diorama-theta.vercel.app`) contiene i dati del 2026-12-19. Il proprietario ha messo in pausa il progetto il 2026-12-23: risponde 503 `DEPLOYMENT_PAUSED` e si riattiva in Vercel, in Settings, General. Non è l'host e non riceve dati nuovi: il suo tetto di upload di 95 MB conta `media/` e `dress/img/`, quindi i dati attuali non ci stanno.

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
| Vercel (solo la vecchia riserva) | App più dati al massimo 95 MB, senza `data/roads` | Limite di upload di 100 MB di Vercel Hobby |

Il controllo Vercel gira solo con `--target vercel`, e lo esegue `scripts/deploy-vercel.ps1`. Il limite di 35 MB per eventi più dettagli è un budget di prestazioni della pagina nella build dei dati, non un limite dell'host.

## Header

`app/public/_headers` dà ai file statici gli header di `vercel.json`. Vite lo copia in `app/dist/_headers` e Pages lo legge da lì ([documentazione](https://developers.cloudflare.com/pages/configuration/headers/)). Pages ammette 100 regole e 2.000 caratteri per riga; il file usa 3 regole.

| Percorso | Header |
|---|---|
| `/*` | `Content-Security-Policy`: `default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'` |
| `/*` | `X-Content-Type-Options: nosniff` |
| `/*` | `Referrer-Policy: strict-origin-when-cross-origin` |
| `/*` | `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` |
| `/assets/*` | `Cache-Control: public, max-age=31536000, immutable` |
| `/third-party-licenses.txt` | `Content-Type: text/plain; charset=utf-8` |

`/data/*` non è nel file. Pages non applica `_headers` alla risposta di una Function, quindi è la Function a impostare gli header dei dati (#274).

`vercel.json` resta il riferimento: `scripts/serve-static.mjs` lo usa per servire i test nel browser, e la Function ne copia gli header di sicurezza. `app/test/pages-headers.test.ts` fallisce quando `_headers` e `vercel.json` differiscono fuori da `/data/`. Modifica i due file nella stessa PR.

## File mancanti

`app/public/404.html` fa rispondere Pages con 404 e `Cache-Control: no-store` per un file che non esiste. Non toglierlo. Senza, Pages manda `index.html` con stato 200, e sotto `/assets/` aggiunge `immutable`: il browser può tenere per un anno una pagina HTML al posto di un file di codice e non mostrare la mappa (#354). L'app tiene il suo stato nell'hash, quindi non le serve una pagina di ripiego.

## Aggiornare i dati

Un aggiornamento dei dati è una nuova versione nel bucket più una pull request che punta il sito a quella versione. Una versione contiene solo i file nuovi e cambiati e condivide gli altri con le versioni precedenti (#306).

**Come è organizzato il bucket.**

| Chiave | Contenuto |
|---|---|
| `v/<versione>/<percorso>` | I file nuovi o cambiati in quella versione. La cartella `v/2026-12-22b/` è di una versione ritirata, ma le versioni successive leggono ancora file al suo interno: non cancellare mai la cartella. |
| `index/<versione>/<00..ff>.json` | `{"<percorso>": "<chiave R2>"}`: quale oggetto contiene ogni percorso. Un hash del percorso sceglie uno dei 256 file (`functions/_lib/dataIndex.ts`). La Function legge `/data/<percorso>` tramite l'indice di `DATA_VERSION`. |
| `manifests/<versione>.json` | `{"version", "files": {"<percorso>": {"size", "sha256", "key"}}}`, dove `key` è la chiave R2 che contiene i byte. Si scrive dopo i file e l'indice: una versione senza manifest è incompleta. |
| `manifests/index.json` | `{"versions": [...]}`, tutte le versioni pubblicate con un manifest, comprese quelle ritirate. Wrangler non sa elencare gli oggetti di R2, quindi lo script tiene questa lista da sé. |

Il nome di una versione è l'etichetta dello snapshot da cui è costruita: una data come `2026-12-22`, più fino a quattro lettere minuscole o cifre per un secondo snapshot dello stesso giorno (`2026-12-22b`, da `npm run data:refresh -- --suffix b`). I nomi devono ordinarsi nell'ordine di pubblicazione, perché lo script tiene le più recenti in base al nome. `functions/_lib/config.test.ts` controlla la forma in `wrangler.toml`. Quando cambiano solo gli input versionati nel repository (`data/flows/`, `data/roads/`, `data/cosmos/`, `journeys/`) o il codice della pipeline, non c'è un nuovo snapshot: la versione riusa il lock e prende la lettera successiva (`2026-12-26b` dopo `2026-12-26`).

Il 2026-12-28 il sito serve `2026-12-26c`. Il bucket tiene `2026-12-26`, `2026-12-26b` e `2026-12-26c`, tutte con manifest. `2026-12-22` e `2026-12-22b` sono ritirate: quel giorno una pulizia ha cancellato 13.133 oggetti: i 12.619 file di dati usati solo da loro (688 MB), i loro 512 file di indice e i 2 manifest. `manifests/index.json` le elenca ancora, senza conseguenze: lo script prevede versioni ritirate senza manifest. Il bucket contiene anche file che nessun manifest nomina, come i video della guida (circa 36 MB) e file residui di `2026-12-19`, che una pulizia successiva può cancellare. In tutto sono circa 0,85 GB sui 3 GB del tetto. La prossima versione ritirerà `2026-12-26`: lo script tiene le tre più recenti.

**Passi.**

1. Costruisci i dati completi: `npm run data`. La build richiede la raccolta degli abiti in `data/dress-out/dress/` (`python -m pipeline.dress.harvest`); senza, la build fallisce. Una nuova raccolta legge i dati dei musei in quel momento e può scegliere altri oggetti. Se la cartella è andata persa e vuoi la selezione già pubblicata, copia `dress/` dalla versione pubblicata, controlla ogni file con il suo manifest R2 e ricostruisci `data/dress-out/dress/sources.json` dai due record dei musei nel `sources.json` pubblicato (`harvest.source_records`). Tieni una copia della cartella fuori dai worktree. Per pubblicare senza la sezione sugli abiti, esegui `python -m pipeline.build --snapshot --no-dress`.
2. Controlla il piano, che non scrive nulla:

   ```
   node scripts/publish-data-r2.mjs --version 2026-12-19 --dry-run
   ```

   Serve `wrangler login` (accesso in lettura all'account). `--data <cartella>` legge una cartella diversa da `app/public/data`.
3. Pubblica: lo stesso comando senza `--dry-run`.
4. Controlla la versione con un'anteprima Pages prima del cambio (vedi "Controllo prima del cambio" più sotto).
5. Sposta il sito. Lo script stampa questo passo alla fine. Apri una pull request che imposta `DATA_VERSION` in `wrangler.toml`, sia sotto `[env.production.vars]` sia sotto `[env.preview.vars]`. Pages pubblica al merge.
6. Per tornare indietro, annulla quella pull request (revert). I file della versione vecchia restano nel bucket finché è tra le tre più recenti.

**Cosa controlla e fa lo script.**

- Rifiuta una cartella in cui `sources.json` manca, non ha record o contiene `fixture_cut` (le fixture di test).
- Scrive il manifest: dimensione e sha256 di ogni file.
- Confronta dimensione e sha256 di ogni file con le tre versioni più recenti. Un file che una di loro contiene già è condiviso: la nuova versione indica lo stesso oggetto. `--dry-run` stampa quanti file sono condivisi.
- Carica gli altri file in `v/<versione>/` con `wrangler r2 bulk put` (i content type sono la stessa tabella della Function): un processo wrangler per lotto di al massimo 500 file dello stesso content type, 20 upload alla volta, un lotto dopo l'altro. Lo script limita i PUT a 1.000 ogni 5 minuti. Un lotto che fallisce (anche per un 429) aspetta 5 minuti e riprova, fino a quattro volte. Se continua a fallire, non carica il manifest, esce con 1 e nomina i file del lotto. Rilancia lo stesso comando.
- Scrive un file di avanzamento (`diorama-r2-progress-<versione>.json` nella cartella temporanea, o il file indicato con `--progress`) con lo sha256 di ogni file il cui lotto è stato caricato. Una nuova esecuzione per la stessa versione salta quei file: un upload interrotto riprende da dove si era fermato invece di ripartire da zero. Lo script cancella il file dopo aver pubblicato il manifest. Un file con sha256 cambiato viene caricato di nuovo.
- Carica i 256 file di indice, poi `manifests/<versione>.json`, poi `manifests/index.json`.
- Salta un file se `manifests/<versione>.json` esiste già e ha lo stesso sha256 per quel file. Così una seconda esecuzione per la stessa versione costa poco. Lo script rifiuta una versione già pubblicata i cui file sono cambiati: i siti ne tengono l'indice per un giorno e altre versioni ne condividono i file. Usa un nuovo nome di versione.

**Una versione precedente all'indice.** La Function risponde 502 per una versione senza file di indice. `node scripts/publish-data-r2.mjs --version <versione> --write-index` li scrive a partire dal manifest e aggiunge le chiavi al manifest. Non cambia nessun file di dati. Ogni versione ora nel bucket ha il suo indice.

**Tornare alla Function precedente.** La Function precedente a #306 legge solo `v/<DATA_VERSION>/`. Dopo la pulizia del 2026-12-28 nessuna versione nel bucket ha la cartella completa, quindi quella Function non può più servire i dati. Per tornarci, pubblica prima i dati completi con un nuovo nome di versione, usando lo script precedente a #306 (`git show 4c627b0^:scripts/publish-data-r2.mjs`): lo script attuale condivide i file e non sa scrivere una copia completa. Non eseguire i comandi di cancellazione che lo script vecchio stampa: comprendono file usati da altre versioni.

**Controllo prima del cambio.** Pubblicare una versione non cambia nulla online. Per vedere che un sito la serve, punta prima un'anteprima: apri una pull request che imposta `DATA_VERSION` sotto `[env.preview.vars]`, aspetta il deploy di anteprima di Pages, poi lancia:

```
node scripts/publish-data-r2.mjs --version 2026-12-19 --verify https://<hash>.diorama-7qy.pages.dev
```

Il controllo legge `manifests/<versione>.json`, invia una HEAD per ogni file a `<base>/data/<percorso>` e richiede stato 200 e la dimensione del manifest in `Content-Length` (chiede nessuna compressione). Poi scarica 20 file, compreso il più grande, e confronta dimensione e sha256. Ritenta ogni richiesta fino a tre volte dopo un errore di rete o una risposta 5xx, ed elenca un file solo dopo l'ultimo tentativo. Elenca ogni problema ed esce con 1 se ce n'è uno. Sposta la produzione solo dopo che passa.

**Velocità e limite dell'account.** Il vecchio script avviava un processo wrangler per file e impiegava circa 12 secondi a file sulla macchina del proprietario (12.231 file, circa 7 ore): il costo era l'avvio del processo, non l'upload. Un'esecuzione bulk parte una volta per lotto (misurato sulla stessa macchina, R2 locale: 600 file in 33 s in un'esecuzione, contro 17 s per ciascuno di 5 file singoli). Ora il limite è l'API Cloudflare: 1.200 richieste ogni 5 minuti per l'intero account, condivise da ogni esecuzione e strumento, e wrangler non ritenta un 429. Lo script resta a 1.000 PUT ogni 5 minuti, così lascia spazio al manifest e ad altri comandi. Contano anche i 256 file di indice. Non lanciare due pubblicazioni, né un altro strumento bulk, nello stesso momento. `--dry-run` stampa `about N min`, una finestra di 5 minuti ogni 1.000 file: 12.231 file richiedono circa 65 minuti, 2.000 file circa 15 minuti. La pubblicazione reale di `2026-12-22` ha confermato la stima: 12.231 file in circa 65 minuti, nessun lotto fallito.

**Errori e versione di wrangler.** Lo script esegue il pacchetto `wrangler` installato, fissato a `4.176.1` (la `devDependency` esatta), e rifiuta un'altra versione. Non esegue mai `npx wrangler`: un `npx` senza versione ha scaricato una nuova patch a metà di un caricamento il 2026-12-21 e 35 file sono falliti. Un file che fallisce viene ritentato, poi segnalato per nome. Se anche un solo file fallisce, lo script esce con 1 e non carica il manifest, quindi la versione resta incompleta.

**Il tetto di spazio.** Il bucket può contenere 3 GB (decimali) in tutte le versioni insieme. Prima di caricare, lo script somma i byte che scriverebbe alla dimensione del bucket e si ferma se la somma supera il tetto. Prende la dimensione da `wrangler r2 bucket info`, che è arrotondata e in ritardo di qualche minuto rispetto a un caricamento. Somma anche i manifest delle versioni in `manifests/index.json`, contando una volta sola ogni oggetto condiviso, e usa il valore maggiore.

**Versioni vecchie.** Lo script tiene le tre versioni più recenti. Per le più vecchie stampa i comandi `wrangler r2 object delete` e non li esegue mai. L'elenco contiene solo gli oggetti che nessuna versione tenuta usa, poi i file di indice e il manifest della versione vecchia. Eseguili quando il sito non legge più quella versione, e prima della pubblicazione successiva. `--dry-run` non li stampa. Una versione senza manifest non si può elencare. Lo script dice allora se le versioni tenute usano ancora file nella sua cartella. Se li usano, non cancellare mai quella cartella. Se una versione tenuta non ha il manifest, lo script non elenca nulla, perché quella versione può usare qualsiasi file.

**Controllo dopo il cambio.** Apri il sito e i percorsi `/data/...` che carica (DevTools, Network): rispondono 200 con gli header di `functions/_lib/data.ts`.

## La guida video

Il pulsante Guida riproduce un video da R2, non da Pages: la riserva dell'app ha circa 100 kB liberi. I file stanno fuori da ogni versione dei dati, sotto `guide/<GUIDE_VERSION>/`, e la Function serve `/data/guide/<percorso>` dalla chiave `guide/<percorso>` qualunque sia `DATA_VERSION` (`functions/_lib/data.ts`). Un aggiornamento dei dati quindi non li copia e non li perde.

| Chiave | Content type |
|---|---|
| `guide/<GUIDE_VERSION>/guide.webm` | `video/webm` |
| `guide/<GUIDE_VERSION>/guide.it.vtt` | `text/vtt; charset=utf-8` |
| `guide/<GUIDE_VERSION>/guide.en.vtt` | `text/vtt; charset=utf-8` |
| `guide/<GUIDE_VERSION>/poster.webp` | `image/webp` |

La Function ricava il content type dall'estensione, quindi quello salvato con l'oggetto non conta; i comandi lo impostano comunque. I browser mostrano i sottotitoli solo da `text/vtt`.

**Passi.**

1. Registra: `npm run guide:record` (circa 10 minuti; serve una scheda grafica, su Windows o Linux; esegue lo scenario due volte sul sito, in sola lettura, e tiene il lock pesante della macchina condivisa). Scrive i file in `guide-out/`, più `docs/media/guide-preview.webp` e `docs/media/guide-poster.webp` per il README, e stampa la durata.
2. Scegli un nuovo nome di cartella, la data della registrazione (`2026-12-28`), e imposta `GUIDE_VERSION` e `GUIDE_SECONDS` in `app/src/guide/guide.ts`. Non caricare mai file cambiati sotto un nome di cartella già in uso: la Function serve `guide/` come `immutable` per un anno, quindi browser ed edge tengono i vecchi file.
3. Carica, dalla radice del repository, prima del merge della pull request:

   ```
   V=2026-12-28
   W="node node_modules/wrangler/bin/wrangler.js r2 object put --jurisdiction eu --remote"
   $W diorama-bucket/guide/$V/guide.webm   --file guide-out/guide.webm   --content-type video/webm
   $W diorama-bucket/guide/$V/guide.it.vtt --file guide-out/guide.it.vtt --content-type "text/vtt; charset=utf-8"
   $W diorama-bucket/guide/$V/guide.en.vtt --file guide-out/guide.en.vtt --content-type "text/vtt; charset=utf-8"
   $W diorama-bucket/guide/$V/poster.webp  --file guide-out/poster.webp  --content-type image/webp
   ```

4. Controlla dall'anteprima Pages della pull request: `curl -sI https://<hash>.diorama-7qy.pages.dev/data/guide/$V/guide.webm` risponde 200, `video/webm` e la dimensione del file, e il dialogo riproduce il video con i sottotitoli.
5. Fai il merge. La vecchia cartella resta finché nessun commit pubblicato la nomina; poi `wrangler r2 object delete` toglie le sue quattro chiavi.

La guida aggiunge circa 24 MB al bucket per ogni registrazione, fuori dai manifest delle versioni. Il controllo del limite di spazio di `publish-data-r2.mjs` legge la dimensione del bucket, quindi li conta.
