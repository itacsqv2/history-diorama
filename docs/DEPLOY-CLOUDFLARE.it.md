# Pubblicare DIORAMA su Cloudflare

> Il riferimento è la versione inglese, [DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md). Questo file la traduce. Se le due versioni non coincidono, vale quella inglese.

DIORAMA gira su Cloudflare Pages. Il sito è la build statica in `app/dist`. I dati non sono nella build: stanno nel bucket R2 privato `diorama-bucket` (giurisdizione UE) e una Function di Pages serve `/data/*` da lì (`functions/data/[[path]].ts`, #274). Il progetto Pages è `diorama` su <https://diorama-7qy.pages.dev>. I comandi di questa pagina li eseguono solo il proprietario e il coordinatore. Gli agenti eseguono `--dry-run` e non scrivono mai sull'account.

## Aggiornare i dati

Un aggiornamento dei dati è una nuova cartella nel bucket più una pull request che punta il sito a quella cartella.

**Come è organizzato il bucket.**

| Chiave | Contenuto |
|---|---|
| `v/<versione>/<percorso>` | Una copia completa di `app/public/data`. La Function legge `/data/<percorso>` da `v/<DATA_VERSION>/<percorso>`. |
| `manifests/<versione>.json` | `{"version", "files": {"<percorso>": {"size", "sha256"}}}` di quella cartella. Si scrive per ultimo: una versione senza manifest è incompleta. |
| `manifests/index.json` | `{"versions": [...]}`, le versioni presenti nel bucket. Wrangler non sa elencare gli oggetti di R2, quindi lo script tiene questa lista da sé. |

Il nome di una versione è una data, come `2026-12-19`. I nomi devono ordinarsi nell'ordine di pubblicazione, perché lo script tiene le più recenti in base al nome.

**Passi.**

1. Costruisci i dati completi: `npm run data`. Le fixture di test non bastano.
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
- Carica ogni file in `v/<versione>/` con il suo content type (la stessa tabella della Function), sei alla volta, ognuno con fino a quattro tentativi. Se un file continua a fallire, non carica il manifest ed esce con 1. Rilancia lo stesso comando.
- Carica `manifests/<versione>.json`, poi `manifests/index.json`.
- Salta un file solo se `manifests/<versione>.json` esiste già e ha lo stesso sha256 per quel file. Così una seconda esecuzione per la stessa versione costa poco. Un file invariato rispetto a una versione più vecchia viene comunque caricato: la Function legge una cartella sola, quindi ogni cartella contiene tutti i file.

**Controllo prima del cambio.** Pubblicare una versione non cambia nulla online. Per vedere che un sito la serve, punta prima un'anteprima: apri una pull request che imposta `DATA_VERSION` sotto `[env.preview.vars]`, aspetta il deploy di anteprima di Pages, poi lancia:

```
node scripts/publish-data-r2.mjs --version 2026-12-19 --verify https://<hash>.diorama-7qy.pages.dev
```

Il controllo legge `manifests/<versione>.json`, invia una HEAD per ogni file a `<base>/data/<percorso>` e richiede stato 200 e la dimensione del manifest in `Content-Length` (chiede nessuna compressione). Poi scarica 20 file, compreso il più grande, e confronta dimensione e sha256. Ritenta ogni richiesta fino a tre volte dopo un errore di rete o una risposta 5xx, ed elenca un file solo dopo l'ultimo tentativo. Elenca ogni problema ed esce con 1 se ce n'è uno. Sposta la produzione solo dopo che passa.

**Errori e versione di wrangler.** Lo script esegue il pacchetto `wrangler` installato, fissato a `4.176.1` (la `devDependency` esatta), e rifiuta un'altra versione. Non esegue mai `npx wrangler`: un `npx` senza versione ha scaricato una nuova patch a metà di un caricamento il 2026-12-21 e 35 file sono falliti. Un file che fallisce viene ritentato, poi segnalato per nome. Se anche un solo file fallisce, lo script esce con 1 e non carica il manifest, quindi la versione resta incompleta.

**Il tetto di spazio.** Il bucket può contenere 3 GB (decimali) in tutte le versioni insieme. Prima di caricare, lo script somma i byte che scriverebbe alla dimensione del bucket e si ferma se la somma supera il tetto. Prende la dimensione da `wrangler r2 bucket info`, che è arrotondata e in ritardo di qualche minuto rispetto a un caricamento. Somma anche i manifest delle versioni in `manifests/index.json` e usa il valore maggiore.

**Versioni vecchie.** Lo script tiene le tre versioni più recenti. Per le più vecchie stampa i comandi `wrangler r2 object delete`, uno per file, e non li esegue mai. Eseguili quando il sito non legge più quella versione. Una versione senza manifest non si può elencare: lo script lo segnala.

**Controllo dopo il cambio.** Apri il sito e i percorsi `/data/...` che carica (DevTools, Network): rispondono 200 con gli header di `functions/_lib/data.ts`.
