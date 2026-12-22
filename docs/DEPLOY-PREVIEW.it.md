# Anteprima Vercel dal PC del proprietario

> Il riferimento è la versione inglese, [DEPLOY-PREVIEW.md](DEPLOY-PREVIEW.md). Questo file la traduce passo per passo. Se le due versioni non coincidono, vale quella inglese.

Questa procedura pubblica una build di DIORAMA su un URL di anteprima Vercel, controlla cosa invia davvero l'host e poi la rimuove. La esegue solo il proprietario. Gli agenti non eseguono mai un comando `vercel`. Se e dove ospitare DIORAMA resta una decisione del proprietario (design 3.11, "Hosting"). Il percorso rapido qui sotto pubblica in produzione con uno script; il resto della pagina è la procedura manuale per l'anteprima, tenuta come riferimento.

## Percorso rapido: lo script

Il proprietario pubblica in produzione con un solo script, `scripts/deploy-vercel.ps1`. Si lancia dalla radice del repository, in PowerShell:

```
powershell -ExecutionPolicy Bypass -File scripts\deploy-vercel.ps1 [-SkipData] [-KeepFullData] [-SiteUrl <url>]
```

`-SiteUrl` è l'indirizzo che la build Vercel scrive nella sitemap, `https://diorama-theta.vercel.app` per default (#213). Dalla #288 l'indirizzo di produzione è `https://diorama.chscq.info` su Cloudflare Pages ([`DEPLOY-CLOUDFLARE.it.md`](DEPLOY-CLOUDFLARE.it.md)); Vercel resta acceso come riserva finché il proprietario non lo spegne. Lo script lo imposta come `DIORAMA_SITE_URL` per la build, così `robots.txt` ha la riga `Sitemap` e la build scrive `sitemap.xml` (issue #208). `-SkipData` salta `npm run data` quando `app\public\data` contiene già i dati completi. `-KeepFullData` lascia i dati completi al loro posto alla fine, invece di ripristinare le fixture di test. Lo script si ferma al primo passo che fallisce e stampa `STOP:` con il motivo. Fa nove cose:

1. Controlla che il checkout sia pulito e su `main`, poi esegue `git pull --ff-only`.
2. Esegue `npm ci` e controlla che i quattro pacchetti `@diorama` siano collegati.
3. Costruisce i dati completi con `npm run data` (alcuni minuti) e non prosegue se `sources.json` contiene ancora il marcatore `fixture_cut` delle fixture di test.
4. Imposta `DIORAMA_SITE_URL` a `-SiteUrl` ed esegue `npm run build`, che controlla il budget del JS iniziale e i limiti di Cloudflare Pages, poi `node scripts/check-deploy-size.mjs app/dist --target vercel`, che controlla il tetto di 95 MB del deploy (#277).
5. Scrive `.vercel\output` (Build Output API v3) da `app\dist` e dalle intestazioni di `vercel.json`.
6. Controlla il caricamento rispetto ai limiti Hobby (meno di 100 MB e 15.000 file) e che gli archivi delle ere ci siano.
7. Ti chiede di scrivere `yes`, poi esegue `vercel deploy --prebuilt --prod`.
8. Controlla cosa invia l'host: la pagina, la CSP, `nosniff`, le policy referrer e permissions, il tipo del file delle licenze, che `/robots.txt` abbia la riga `Sitemap: <SiteUrl>/sitemap.xml` e che `/sitemap.xml` risponda 200, e i byte range su un archivio `.pmtiles` (206, poi 416).
9. Ripristina le fixture di test con `npm run data:fixtures`.

**Perché non usa `vercel build`.** Sul PC del proprietario la CLI Vercel nativa non riesce a eseguire `vercel build`: fallisce con `spawn cmd.exe ENOENT`, anche se `cmd.exe` è nel percorso. Lo script scrive da sé lo stesso `.vercel\output` e lo carica comunque con `vercel deploy --prebuilt`. Servono prima `vercel login` e un progetto collegato (`.vercel\project.json`, da `vercel link --yes --project diorama`).

**Decisione del proprietario.** La produzione è pubblica, senza Deployment Protection (vedi #213). Lo script imposta `DIORAMA_SITE_URL` da `-SiteUrl`, quindi la build di produzione ha la sitemap (vedi sotto, issue #208).txt` né `sitemap.xml` (vedi sotto, issue #208). Solo il proprietario esegue lo script. Gli agenti non lo eseguono e non eseguono mai `vercel`.

La procedura manuale qui sotto è il riferimento: dà un'anteprima protetta e spiega ogni controllo.

## Perché una procedura manuale

- `vercel.json` imposta `git.deploymentEnabled: false`, quindi un push non pubblica mai nulla. Ogni deploy passa da Vercel CLI.
- `app/public/data` è generata da `npm run data` e non è in git (`.gitignore`). Una build Vercel dal sorgente non ha la pipeline Python né i dati, quindi non può produrli.
- Per questo la procedura fa la build sul PC e carica solo il risultato: `vercel build` scrive `.vercel/output` e `vercel deploy --prebuilt` lo carica. Vercel non ricompila il sorgente e il sorgente non viene caricato ([vercel build](https://vercel.com/docs/cli/build)). `vercel.json` imposta la build a `npm run build` con output `app/dist`, quindi l'output contiene i dati completi costruiti sul PC. Il passo 3 lo controlla prima di caricare qualsiasi cosa.

## Due comportamenti di Vercel da sapere prima

- **Il primo deploy di un nuovo progetto è sempre di produzione.** Vale anche senza `--prod` e anche con `--target=preview` ([Environments, "First deployment"](https://vercel.com/docs/deployments/environments#first-deployment)). Il passo 4 lo gestisce: il primo deploy è protetto, il secondo è l'anteprima da controllare, e il passo 6 li rimuove entrambi.
- **Le anteprime sono dietro Vercel Authentication.** I nuovi progetti partono con Standard Protection, quindi chi visita deve accedere con un account Vercel che vede il progetto ([Environments, FAQ](https://vercel.com/docs/deployments/environments#who-can-view-my-preview-deployments)). Standard Protection non copre i domini di produzione, quindi il passo 2 porta il progetto su **All Deployments**, disponibile su tutti i piani, Hobby compreso ([Deployment Protection](https://vercel.com/docs/deployment-protection#all-deployments)). I controlli sugli header usano `vercel curl`, che aggiunge da solo un token per superare la protezione ([vercel curl](https://vercel.com/docs/cli/curl)).

## Passi

Esegui ogni comando in PowerShell dalla radice del repository.

### 1. Prerequisiti

1. Usa Node 24 (`.nvmrc`; `package.json` accetta `>=24 <26`) e il venv Python di `TESTING.md` ("Python"), che serve a `npm run data`.
2. Procurati un account Vercel. Il piano Hobby permette solo uso non commerciale (design 3.11).
3. Installa Vercel CLI e controlla la versione. `vercel curl` richiede la v48.8.0 o successiva ([CLI overview](https://vercel.com/docs/cli), [vercel curl](https://vercel.com/docs/cli/curl)):

   ```
   npm i -g vercel
   vercel --version
   ```

4. Accedi una volta e segui le richieste, che finiscono nel browser. La CLI tiene la sessione per i comandi successivi; `vercel whoami` mostra l'account ([vercel login](https://vercel.com/docs/cli/login)). La pagina della documentazione non descrive le richieste.

   ```
   vercel login
   ```

### 2. Crea, proteggi e collega il progetto

1. Crea un progetto vuoto. Il comando non crea nessun deploy ([vercel project](https://vercel.com/docs/cli/project#create)):

   ```
   vercel project create diorama
   ```

2. Prima di qualsiasi deploy, apri il progetto nella dashboard e cambia due impostazioni:
   - **Settings > Deployment Protection:** imposta l'ambito su **All Deployments** con **Vercel Authentication** ([Deployment Protection](https://vercel.com/docs/deployment-protection#where-to-find-deployment-protection-settings)). Non attivare Password Protection: non c'è su Hobby e su Pro si paga.
   - **Settings > General > Vercel Toolbar:** imposta **Pre-Production Deployments** e **Production Deployments** su **Off** ([Managing the toolbar](https://vercel.com/docs/vercel-toolbar/managing-toolbar#enable-or-disable-the-toolbar-project-wide)). La CSP blocca la toolbar, e il design 3.11 vieta di aggiungere `vercel.live` alla CSP.
3. Collega la cartella del repository al progetto. Il comando scrive `.vercel/project.json`, che `.gitignore` tiene fuori da git. Se fai parte di più team, aggiungi `--scope <team>` ([vercel link](https://vercel.com/docs/cli/link)):

   ```
   vercel link --yes --project diorama
   ```

4. Controlla che **Settings > Git** nella dashboard non mostri nessun repository collegato. Se ce n'è uno, scollegalo; il comando chiede conferma ([vercel git](https://vercel.com/docs/cli/git)):

   ```
   vercel git disconnect
   ```

5. Scarica le impostazioni di anteprima del progetto, che `vercel build` legge ([vercel pull](https://vercel.com/docs/cli/pull), [Deploying from local build](https://vercel.com/docs/cli/deploying-from-cli#deploying-from-local-build-prebuilt)):

   ```
   vercel pull --yes --environment=preview
   ```

### 3. Build con i dati completi

1. Costruisci i dati completi dallo snapshot bloccato. Il comando scarica solo l'asset della release bloccata e ne verifica il checksum:

   ```
   npm run data
   ```

2. Fai la build dell'app e controlla il budget del JS iniziale:

   ```
   npm run build
   ```

3. Produci la cartella della Build Output API. Il comando scrive `.vercel/output` e, senza `--prod`, usa le impostazioni Preview ([vercel build](https://vercel.com/docs/cli/build)). Dovrebbe eseguire di nuovo `installCommand` e `buildCommand` da `vercel.json` (`npm ci`, poi `npm run build`). La documentazione non lo dice, quindi non è verificato: cerca entrambi i comandi nel log. `npm ci` non tocca `app/public/data`, quindi i dati completi restano al loro posto.

   ```
   vercel build
   ```

4. Controlla cosa verrà caricato prima che lasci il PC:
   - Gli header sono nell'output: `Select-String -Path .vercel\output\config.json -Pattern 'Content-Security-Policy','nosniff','application/octet-stream','text/plain; charset=utf-8'` deve trovare tutti e quattro i valori. Se ne manca uno, fermati. La documentazione di Vercel non dice esplicitamente che `vercel build` copia gli header di `vercel.json` in `config.json`. È solo un primo avviso; il passo 5 prova cosa invia Vercel.
   - I dati ci sono: `Get-ChildItem .vercel\output\static\data -Recurse -Filter *.pmtiles` elenca gli archivi delle epoche.
   - La dimensione rientra nei limiti. Su Hobby, Vercel limita i file caricati da un deploy CLI a 100 MB e a 15.000 file ([Limits, "Static file uploads"](https://vercel.com/docs/limits#static-file-uploads) e ["Files"](https://vercel.com/docs/limits#files)). La pagina parla di "source files" e non dice se un caricamento prebuilt conta allo stesso modo, quindi considera 100 MB il limite per `.vercel/output`. Stampa il totale in MB:

     ```
     "{0:N1} MB" -f ((Get-ChildItem .vercel\output -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
     ```

   Riferimento: dopo `npm run data` e `npm run build` sul lock `data-2026-12-19`, il controllo della build (`scripts/check-deploy-size.mjs`, eseguito da `npm run build`) ha stampato `deploy: app 3,386,789 + data 85,550,001 = 88,936,790 B of 95,000,000 (margin 6,063,210)`. La cartella dei dati, `app/dist/data`, conteneva 612 file; il più grande è `data/polities/era_1800_2025.pmtiles`, 8.976.079 byte (8,6 MB). Il comando sopra stampa lo stesso totale come circa 84,8 MB (divide per 1.048.576), quindi `.vercel/output` dovrebbe avere più o meno quella dimensione, 11.063.210 byte sotto il limite di 100 MB di Hobby. Il repository tiene il deploy a 95.000.000 byte al massimo (`deployCap` in `scripts/deploy-budget.json`, issue #210) e la build fallisce sopra quella soglia, quindi una build che supera `npm run build` rientra anche qui.

### 4. Pubblica un'anteprima

1. Ricarica **Settings > Deployment Protection** nella dashboard e conferma che mostra **All Deployments** con **Vercel Authentication**. La CLI mostra le stesse impostazioni ([vercel project, "protection"](https://vercel.com/docs/cli/project#protection)):

   ```
   vercel project protection diorama
   ```

   Se uno dei due controlli mostra altro, fermati. Il prossimo deploy potrebbe essere di produzione e non deve essere pubblico.
2. Se il progetto non ha deploy (anche dopo che il passo 6 li ha rimossi), il prossimo deploy diventa di produzione qualunque opzione passi ([Environments, "What counts as the first deployment"](https://vercel.com/docs/deployments/environments#what-counts-as-the-first-deployment)). Fai ora quel primo deploy; la protezione appena controllata lo copre:

   ```
   vercel deploy --prebuilt
   ```

   Annota l'URL che stampa. Lo rimuovi al passo 6.

   Se la CLI rifiuta perché la build è per Preview, rifai la build per la produzione e pubblica con `--prod`, solo per questo deploy forzato. Poi rifai la build per Preview prima del deploy successivo:

   ```
   vercel build --prod
   vercel deploy --prebuilt --prod
   vercel build
   ```

   Che il target della build e quello del deploy debbano coincidere è una deduzione: la documentazione abbina sempre `vercel build --prod` a `vercel deploy --prebuilt --prod` ([Deploying from CLI](https://vercel.com/docs/cli/deploying-from-cli#deploying-from-a-ci/cd-pipeline)), ma nessuna pagina enuncia la regola.
3. Pubblica di nuovo. Questa è l'anteprima. Su `stdout` esce l'URL del deploy ([vercel deploy](https://vercel.com/docs/cli/deploy)):

   ```
   vercel deploy --prebuilt
   ```

4. Salva l'URL dell'anteprima per i controlli seguenti, per esempio:

   ```
   $u = "https://diorama-abc123-yourteam.vercel.app"
   ```

Non passare mai `--prod`, tranne nel ripiego del punto 2. Un semplice `vercel deploy` senza `--prod` crea un'anteprima quando il progetto ha già un deploy ([Environments](https://vercel.com/docs/deployments/environments#preview-environment-pre-production)).

`--prebuilt` carica `.vercel/output`, che in questa modalità la CLI non ignora mai ([Build features, "Ignored files and folders"](https://vercel.com/docs/builds/build-features#ignored-files-and-folders)). `.vercelignore` limita cosa carica un deploy dal sorgente ([.vercelignore](https://vercel.com/docs/deployments/vercel-ignore)). Le sue regole sono ancorate alla radice o nominano cartelle (`dist/`, `fixtures/`, `node_modules/`) che `.vercel/output/static` non contiene, quindi non tolgono nulla da questo caricamento. La documentazione non dice se `.vercelignore` si applichi ai file statici di un caricamento prebuilt; i controlli sui `.pmtiles` del passo 5 provano che i dati sono arrivati.

### 5. Controlla l'anteprima

`vercel curl` esegue il `curl.exe` di sistema (incluso in Windows 10 e 11) e aggiunge l'header per superare la protezione. Se il progetto non ha un segreto Protection Bypass for Automation, lo crea. Quel segreto apre ogni deploy del progetto finché non viene revocato, quindi il passo 6 lo rimuove. Le opzioni che non sono sue passano a curl ([vercel curl](https://vercel.com/docs/cli/curl)). Nessuna delle opzioni qui sotto si scontra con un'opzione di `vercel curl`, quindi non serve il separatore `--`. `-D -` stampa gli header della risposta e `-o NUL` scarta il corpo.

1. CSP e nosniff sulla pagina:

   ```
   vercel curl "$u/" -s -o NUL -D -
   ```

   Atteso: stato 200, `content-security-policy` uguale alla policy in `vercel.json`, `x-content-type-options: nosniff`, `referrer-policy: strict-origin-when-cross-origin` e `permissions-policy`.

2. Content-Type del file delle licenze:

   ```
   vercel curl "$u/third-party-licenses.txt" -s -o NUL -D -
   ```

   Atteso: `content-type: text/plain; charset=utf-8` (issue #45). Solo questo controllo prova cosa invia Vercel per quel file (design 3.11).

3. Intervalli di byte su un archivio `.pmtiles`. Scegli un nome dall'elenco di `Get-ChildItem` del passo 3, per esempio `era_1500_1800.pmtiles`:

   ```
   $p = "$u/data/polities/era_1500_1800.pmtiles"
   vercel curl $p -s -o NUL -D - -H "Range: bytes=0-15"
   vercel curl $p -s -o NUL -D - -H "Range: bytes=999999999-"
   ```

   Atteso: `206` con `content-range: bytes 0-15/<size>` e `content-type: application/octet-stream` per il primo, e `416` per il secondo. Un `200` con il file intero vuol dire che l'host ignora gli intervalli, e la mappa non può funzionare.

4. La pagina dei crediti. Apri `$u` in un browser desktop con l'accesso a Vercel. Seleziona **Credits** nella barra in alto. La finestra elenca ogni dataset, senza l'errore "unavailable". Apri DevTools > Console e controlla che non ci siano violazioni della CSP, poi chiudi la finestra e sposta la timeline al 1500: gli stati compaiono sulla mappa.

5. Il controllo sul telefono (D8) via HTTPS, al posto dei passi sulla LAN di `TESTING.md`. Non si apre nessuna porta del PC, quindi non serve nessuna regola del firewall.
   1. Sul telefono, accedi a vercel.com con lo stesso account, così Vercel Authentication fa entrare il telefono. Funziona anche uno Shareable Link, ma Hobby ne permette uno per account e va revocato dopo ([Sharable Links](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/sharable-links)).
   2. Apri `$u/#t=1450&s=200` e segui i passi da 5 a 8 di "Real-phone check (D8)" in `TESTING.md`, con `$u` al posto di `http://<PC address>:4300`.

### 6. Rimuovi i deploy

1. Rimuovi i deploy in uno di due modi:
   - **Tieni il progetto e rimuovi i deploy** per URL: l'anteprima e il primo deploy di produzione ([vercel remove](https://vercel.com/docs/cli/remove)):

     ```
     vercel remove <preview-url> <first-deployment-url> --yes
     ```

     Poi revoca quello che il passo 5 ha aperto: elimina il segreto Protection Bypass for Automation in **Settings > Deployment Protection** ([Deployment Protection, "All Deployments"](https://vercel.com/docs/deployment-protection#which-requests-all-deployments-still-allows)) e riporta ogni Shareable Link su **Only people with access**. Senza deploy rimasti, il prossimo deploy è di nuovo di produzione (passo 4, punto 2).
   - **Elimina tutto il progetto** con tutti i suoi deploy. Non si può annullare ([vercel project](https://vercel.com/docs/cli/project#delete)):

     ```
     vercel project delete diorama
     ```

2. Se hai eliminato il progetto, elimina tutta la cartella `.vercel`, perché `.vercel\.env.preview.local` creato da `vercel pull` può contenere un token. Se hai tenuto il progetto, elimina almeno `.vercel\output`:

   ```
   Remove-Item -Recurse -Force .vercel
   ```

3. Ripristina i dati di test, così il prossimo `npm run verify` usa le fixture:

   ```
   npm run data:fixtures
   ```

## Fonti

Documentazione Vercel, letta il 2026-12-10:

- [vercel deploy](https://vercel.com/docs/cli/deploy): `--prebuilt`, `--prod`, stdout è l'URL, nota sul primo deploy.
- [vercel build](https://vercel.com/docs/cli/build): output in `.vercel/output`, impostazioni Preview di default.
- [Deploying from CLI](https://vercel.com/docs/cli/deploying-from-cli#deploying-from-local-build-prebuilt): `vercel pull`, `vercel build`, `vercel deploy --prebuilt`.
- [Environments](https://vercel.com/docs/deployments/environments#first-deployment): il primo deploy è di produzione; accesso alle anteprime.
- [Deployment Protection](https://vercel.com/docs/deployment-protection): Standard Protection e All Deployments a confronto, disponibilità per piano.
- [vercel curl](https://vercel.com/docs/cli/curl): token per superare la protezione, opzioni passate a curl.
- [Sharable Links](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/sharable-links).
- [Managing the Vercel Toolbar](https://vercel.com/docs/vercel-toolbar/managing-toolbar).
- [vercel login](https://vercel.com/docs/cli/login), [vercel link](https://vercel.com/docs/cli/link), [vercel pull](https://vercel.com/docs/cli/pull), [vercel project](https://vercel.com/docs/cli/project), [vercel git](https://vercel.com/docs/cli/git), [vercel remove](https://vercel.com/docs/cli/remove), [CLI overview](https://vercel.com/docs/cli).
- [Limits](https://vercel.com/docs/limits): 100 MB per caricamento CLI su Hobby, 15.000 file.
- [.vercelignore](https://vercel.com/docs/deployments/vercel-ignore) e [Build features](https://vercel.com/docs/builds/build-features#ignored-files-and-folders): file ignorati di default, `.vercel/output` con `--prebuilt`.

## Da confermare alla prima anteprima

La documentazione di Vercel lascia aperti questi punti. Scrivi i risultati nella lista "To confirm on the first preview" alla fine di [DEPLOY-PREVIEW.md](DEPLOY-PREVIEW.md), così restano in un solo posto.

- Se il primo `vercel deploy --prebuilt` (passo 4, punto 2), che Vercel rende di produzione, ha accettato la build Preview o l'ha rifiutata.
- Se `vercel build` copia gli header di `vercel.json` in `.vercel/output/config.json`, e in che formato (passo 3, punto 4).
- Se `vercel build` esegue `npm ci` prima di `npm run build` (passo 3, punto 3).
- Se `vercel link --yes` (passo 2, punto 3) ha collegato il remote git: cosa mostrava **Settings > Git** al passo 2, punto 4, e se hai eseguito `vercel git disconnect`.
- La dimensione reale di `.vercel/output`, come la stampa il comando del passo 3, punto 4.
