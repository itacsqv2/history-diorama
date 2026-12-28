# Stato del progetto

Pagina viva. Il coordinatore la aggiorna a ogni cambio di stato. Le prove di ogni merge stanno nelle PR e nei commenti delle issue.

**Aggiornato:** 2026-12-28 · **main:** `6a7b890`

## 27 dicembre: dove siamo

**Su main:**
- **Vercel** (il vecchio sito di riserva): in pausa, e ora lo dicono anche i documenti (PR #332).
- **Primo verify su Linux e Node 24** (#327, PR #328). Il verify è il controllo locale completo: lint, tipi, test e build. Su un checkout Linux pulito era rosso per colpa di test e dipendenze, non dell'app. Ora Vitest (test JavaScript) e pytest (test della pipeline dati) passano anche lì.
- **Contesto WebGL perso** (#329, PR #331). Quando il browser toglie alla mappa la grafica 3D, l'app poteva leggere per un istante una mappa già distrutta e dare un errore in console. Ora la smonta subito. A schermo non cambia nulla.
- Le prove fatte insieme per #328 e #331: lint, tipi, Vitest 3020, build (JS iniziale 139,8 KB di 450), `timeline.spec` e `headers.spec` desktop e telefono 118 passati e 2 saltati; pytest 2323 su `6ab0338`.
- **Apertura sull'ultima data con confini** (#330, PR #334): l'app si apre sul 31 dicembre 2024 invece che sul 1500.
- **Lettori di schermo e Play** (#336, PR #337): non sentono più una data a ogni passo di Play; sentono solo quella finale.
- Verify fatto insieme per #334 e #337 (albero `b0d66ac`): Vitest 3055, pytest 2323, test nel browser 390 passati, 11 saltati, 3 falliti con la macchina carica; quei tre, ripetuti, 30 passati su 30.
- **Lettori di schermo nei percorsi guidati** (#338, PR #340): dopo aver lasciato un percorso e averne aperto uno, i primi passi ora vengono letti.
- **Chi cambia la data** (#339, PR #341): mentre Play scorre, ogni altro cambio di data ferma Play e la data scelta resta.
- Prove fatte insieme per #340 e #341 (albero `edecd86`): lint, tipi, Vitest 3058, pytest 2323, build (JS iniziale 140,5 KB di 450). Test nel browser mirati, desktop e telefono: 355 passati, 10 saltati, 3 falliti. Due erano un errore nel test di #338, corretto, poi `guided-journey.spec` 62 passati; il terzo era un test sui tempi a macchina carica, poi 10 su 10.
- **Un tasto premuto all'apertura di un percorso guidato non si perde più** (issue #352, PR #353, unita come `f0f424a`). Prima, per esempio, Esc premuto in quell'istante non usciva dal percorso. Lo ha trovato il verify completo di #348.
- **La suite completa dei test nel browser riparte** (PR #344). Dalla #334 non veniva caricato nessun test, perché un file importava un componente che usa una costante definita solo da Vite; i controlli mirati non l'avevano visto. `npm run e2e:list` ora controlla in pochi secondi che tutti i file si carichino, e il verify lo esegue. Prove: Vitest 3058, pytest 2323, `bands`, `map`, `timeline` e `headers` nel browser 198 passati e 4 saltati.
- **Vecchia data nei percorsi guidati** (#342, PR #345): il lettore di schermo non ripete più una data non più vera. Prove su `76a75f4`: Vitest 3060, pytest 2323, `guided-journey`, `motion`, `map`, `timeline` e `headers` desktop e telefono 245 passati, 2 saltati, 1 fallito; quello fallito è un test sui tempi a macchina carica, poi 20 su 20 da solo.
- **Test che non dipendono più dalla velocità della macchina** (#346, PR #349, merge `0e86024`): cambiano solo i test nel browser, non l'app.
- **Gesti sulla timeline** (#350, PR #351, merge `50d05f4`): su un dispositivo lento trascinamenti, rotella e pizzico non perdono più i movimenti arrivati prima che la pagina si ridisegni.
- **Un file che non esiste ora risponde 404** (issue #354, chiusa; PR #355, unita come `65b996c`). Prima Cloudflare mandava la pagina dell'app con risposta 200, che il browser poteva tenere in cache per un anno. Era la causa **probabile, non dimostrata**, della visita fallita il 24 alle 11:15, pochi secondi dopo la pubblicazione di `f0f424a`. Verify mirato (solo i test nel browser che riguardano la modifica) su `f964959`: 197 test nel browser passati, 0 falliti; `pages-function` 14 passati. Sul sito: il file mancante risponde 404 con `no-store` e 4 visite, desktop e telefono, si aprono senza errori.
- **Due test nel browser fragili** (issue #356, chiusa; PR #357, unita come `078bfdc`): fallivano per un avvio lento o per una connessione rimasta ferma. L'app non cambia.
- **Il test `cosmos.spec.ts:193` non fallisce più per una chiusura lenta della mappa** (issue #335, chiusa; PR #358, unita come `2cb329a`). Quando la mappa si chiude, MapLibre blocca la pagina finché il browser non ha disegnato tutti i fotogrammi in coda. I test disegnano via software, quindi a macchina carica l'attesa supera i 5 secondi concessi. Misura: con sei browser insieme la scena compare dopo 6,2–14,1 secondi; con uno solo, dopo 0,04–0,3. Ora i test che passano dalla mappa aperta alla scena aspettano fino a 30 secondi. L'app non cambia. Su un dispositivo con una scheda grafica vera l'attesa non è stata misurata. Verify mirato su `a8970b1`: Vitest 3061, pytest 2323, test nel browser desktop e telefono 329 passati, 0 falliti, 21 saltati.
- **Altri due test nel browser fragili** (issue #361, chiusa; PR #362, unita come `a2eae74`): aspettavano troppo poco su una macchina carica. Li ha trovati il verify completo di #348 su `1be6efd`. L'app non cambia.
- **Un solo segno per fatto nella vista del mondo** (issue #347, chiusa; PR #348, unita come `7117a8e`). Sotto zoom 3 un fatto raccontato paese per paese, come la pandemia di COVID-19, ha un solo segno sulla mappa: prima ne aveva fino a otto. Ingrandendo tornano tutti; le liste non cambiano. Verify completo su `ac579b0`: Vitest 3072, pytest 2323, build 140,5 KB di 450, test nel browser 1251 passati, 0 falliti, 133 saltati, `pages-function` 14 passati. Sul sito: desktop e telefono si aprono senza errori. I verify completi precedenti erano rossi per test fragili e per un difetto già presente su main (#352), corretti in #353, #357, #358 e #362.
- **Un aggiornamento dei dati carica solo i file nuovi o cambiati** (issue #306, chiusa; PR #333, unita come `4c627b0`). Prima ogni versione era una copia completa di circa 14.300 file. Ora ogni versione ha un indice su R2 (l'archivio dei dati su Cloudflare) che dice dove sta ogni file, e la Function (il piccolo programma su Cloudflare che risponde alle richieste di dati) lo legge. Gli indici di `2026-12-22` e `2026-12-22b`, creati allora, sono stati cancellati il 28 dicembre. Verify completo su `3683a0b`: Vitest 3089, pytest 2323, build 140,5 KB di 450, test nel browser 1251 passati, 0 falliti, 133 saltati, `pages-function` 14 passati. Sul sito: desktop e telefono senza errori e 150 file presi a caso rispondono 200. Dal 28 dicembre annullare la PR non basta più per tornare indietro: la pulizia di R2 ha tolto le cartelle complete (`docs/DEPLOY-CLOUDFLARE.it.md`).
- **Terremoti NOAA avanti Cristo** (issue #119, chiusa; PR #359, unita come `0d85321`): delle 49 righe escluse ne sono ammesse 45. Le altre quattro restano fuori: due non hanno coordinate (31 e 9752) e due hanno coordinate sbagliate, che le mettono a Creta (11 e 21). Il tetto di spazio ne lascia sul sito 11, dalla versione dei dati `2026-12-26`. Verify mirato su `d48108c`: Vitest 3089, pytest 2329, test nel browser 257 passati, 0 falliti, 5 saltati.
- **Una voce tolta dall'indirizzo non torna più** (issue #364, chiusa; PR #365, unita come `baf3783`). Se il lettore toglieva una voce dall'indirizzo nell'istante in cui l'app lo riscriveva, la voce ricompariva e, per esempio, il filtro "solo verificati" restava acceso. Lo ha trovato il primo verify completo di #363. Riprodotto 4 volte su 198 prima della correzione, 0 su 212 dopo. Resta un caso raro: uno strato acceso o spento dal menu e tolto a mano dall'indirizzo entro 150 ms può tornare. Verify mirato su `4ba7531`: Vitest 3090, test nel browser 252 passati, 0 falliti, 4 saltati. Durante la pubblicazione il sito ha risposto 200 a tutte le 130 richieste di prova.
- **Mappa di oggi di Milano, la parte dati** (issue #61, PR #363, unita come `7d5971e` con il via del proprietario). L'aggiornamento dei dati sa ritagliare strade, acque, edifici e nomi di Milano da OpenStreetMap (licenza ODbL 1.0, 4,6 MB, solo la città). È sul sito dalla versione dei dati `2026-12-26`; la issue è chiusa. L'estratto vero è stato guardato nel browser, desktop e telefono. Primo verify completo su `1ad804f`: 2 errori, un elenco in un test (corretto) e il difetto di #364. Secondo, su `fde7dce`, verde: Vitest 3090, pytest 2370, test nel browser 1251 passati, 0 falliti, 133 saltati.
- **Secoli con pochi eventi** (issue #360, chiusa; PR #367, unita il 26 come `12ae184`). Un evento non arriva più nella vista del mondo solo perché nel suo secolo non ha concorrenti. Verify completo su `d60117e`: Vitest 3090, pytest 2375, test nel browser 1251 passati, 0 falliti, 133 saltati, `pages-function` 14 passati. La regola aveva però un difetto, corretto in #374.
- **Modalità confronto** (issue #158, chiusa; PR #372, unita il 26 come `b5d6870`). Da 1024 px di larghezza il pulsante "Compare" apre due mappe affiancate, alla stessa data e con camere separate. Verify mirato su `c15808b`: Vitest 3138, pytest 2375, test nel browser 188 passati, 28 saltati, 0 falliti. I tempi sono misurati su Linux con scheda grafica vera; mancano quelli `desktop-gpu` su Windows e la memoria grafica.
- **Il segno in movimento sui viaggi non blocca più il caricamento** (issue #368, chiusa; PR #373, unita il 26 come `3e38234`). Con i viaggi accesi la mappa poteva non risultare mai caricata: restavano la terra senza laghi e fiumi, o un'entità selezionata senza dettagli. Verify mirato su `8c70ef3`: Vitest 3141, pytest 2375, test nel browser 303 passati, 0 falliti, 29 saltati.
- **Gli eventi dei secoli poveri restano sul sito** (#360, PR #374, unita il 26 come `df83da6`). La regola di #367 ne avrebbe tolti circa 114, fra cui la Peste Nera e Praga; nessuna versione dati pubblicata l'ha avuta. Ora cambia solo lo zoom da cui si vedono. Verify mirato su `4c3ca3f`: Vitest 3141, pytest 2383, test nel browser 320 passati, 0 falliti, 12 saltati.
- **Crediti delle foto e dei terremoti** (#130, #119, PR #377, unita il 26 come `7dd0c58`). I crediti mostrano un nome invece di una pagina di testo, e dichiarano la conversione degli anni di NOAA. Verify mirato su `10edc1b`: Vitest 3141, pytest 2418, test nel browser 226 passati, 0 falliti, 4 saltati.
- **Il sito serve la versione dati `2026-12-26`** (PR #379, unita il 26 come `971a8f6`): la mappa di oggi di Milano (#61, chiusa), 11 terremoti avanti Cristo e la classifica corretta. Rispetto a prima escono 30 eventi e ne entrano 40; nessuna persona e nessuna entità esce. Verify mirato su `f5fe0c2`: Vitest 3141, pytest 2418, test nel browser 266 passati, 0 falliti, 12 saltati.
- **La barra in alto non perde più pulsanti** (issue #369, chiusa; PR #376, unita il 26 come `ef3d043`): da 761 px in su stanno tutti sullo schermo. Verify mirato su `308904f`: Vitest 3141, pytest 2418, test nel browser 357 passati, 0 falliti, 73 saltati.
- **Fondazioni monastiche** (#270, PR #380, unita il 27 come `1e33326`): 138 linee dalla casa madre alla casa figlia. Verify completo su `ebee5d9`: Vitest 3155, pytest 2466, test nel browser 1302 passati, 0 falliti, 172 saltati.
- **Viaggi della Compagnia olandese delle Indie Orientali, VOC** (PR #381, unita il 27 come `ecc9d5f`; **#270 chiusa**): 6.136 viaggi in 47 flussi. Verify completo su `853ee12`: Vitest 3181, pytest 2520, test nel browser 1311 passati, 0 falliti, 173 saltati. Fondazioni e VOC sono sul sito dalla versione dati `2026-12-26b`.
- **Precisione nei crediti** (#378, chiusa; PR #383, unita il 27 come `43773b2`): i crediti dicono la precisione vera delle strade romane e dei viaggi. Verify completo su `1f5d2bf`: Vitest 3181, pytest 2520, test nel browser 1311 passati, 0 falliti, 173 saltati, `pages-function` 14 passati.
- **Il sito serve la versione dati `2026-12-26b`** (PR #384, unita il 27 come `b06bde7`): fondazioni, viaggi VOC e crediti di #383. Usa lo stesso snapshot di `2026-12-26`: due file nuovi, 0,16 MB. Verify mirato su `5b796f3`: Vitest 3181, pytest 2520, test nel browser 212 passati, 0 falliti, 4 saltati. Sull'anteprima, 24 richieste su 14.281 non hanno avuto risposta per un errore di rete; quei 24 file, riscaricati, sono identici agli originali. Sul sito: quattro viste, desktop e telefono, senza errori.
- **Link con i due punti scritti `%3A`** (#370, chiusa; PR #385, unita il 27 come `cb9796e`): non perdono più la selezione. Verify mirato su `acbda8a`: Vitest 3183, pytest 2520, test nel browser 301 passati, 0 falliti, 5 saltati.
- **Scheda del percorso guidato** (#371 e #375, chiuse; PR #386, unita il 27 come `22b575b`): non copre più l'avviso di errore della mappa né la legenda. In una finestra bassa con due mappe, sotto circa 660 px, l'avviso può ancora finire sotto la riga dei crediti. Verify mirato su `e9c86aa`: Vitest 3181, pytest 2520, test nel browser 490 passati, 0 falliti, 96 saltati.
- **Legenda lunga** (#382, chiusa; PR #387, unita il 27 come `dabc341`): il pulsante resta in vista mentre le righe scorrono, e su un telefono basso in orizzontale la legenda aspetta che il lettore chiuda l'invito alla guida. Verify completo su `dba348c`: Vitest 3183, pytest 2520, test nel browser 1326 passati, 0 falliti, 184 saltati, `pages-function` 14 passati.

**Fatto il 28 dicembre:** la nuova guida video, 4:07, mostra tutte le funzioni principali ed è sul sito, con i README aggiornati (PR #391, `b8e256f`).

**Grandi imperi interi anche a zoom basso** (#390, chiusa; PR #392, unita il 28 come `ed2f9d8`): nei dati precedenti 104 forme di confine (contate era per era) mancavano da 103 tessere, 702 casi. Si incrociavano una volta proiettate in Mercatore e GDAL le lasciava fuori senza avvisare. Ora la build le ripara e si ferma se una tessera è incompleta. Il sito serve la versione dati `2026-12-26c` (PR #393), costruita dallo stesso snapshot: cinque file nuovi, 23,7 MB. Verify mirato su `cd0e136`: Vitest 3183, pytest 2523, test nel browser 196 passati, 0 falliti, 4 saltati.

**Issue aperte:** nessuna.

**Milestone M2, M4 e M8:** chiuse il 2026-12-27 con una deroga del proprietario. `TESTING.md` chiede le prove `desktop-gpu` su Windows prima della chiusura, e non sono state eseguite. Il proprietario ha provato il sito a mano su un PC Windows e non ha visto problemi, ma i tempi non sono stati misurati. Il verify completo è verde su `dba348c`, che ha gli stessi file di main `dabc341`.

**Decisioni del proprietario del 25 dicembre:**
- **#61, dati OpenStreetMap per Milano:** il controllo della licenza è fatto. Il proprietario accetta l'attribuzione "© OpenStreetMap contributors" e la pubblicazione dell'estratto con licenza ODbL 1.0, che impone di condividerlo alle stesse condizioni. L'area è il solo comune di Milano. I file in `osm/` non contano nel tetto totale dei dati, ma hanno un loro limite di 5 MB. I dati sono sul sito dalla versione `2026-12-26`.
- **#119, terremoti NOAA avanti Cristo:** le righe escluse entrano nei dati, tranne le quattro con coordinate assenti o sbagliate (PR #359). Il proprietario ha risposto che l'anno 0 vale 1 a.C., ma nessuna delle 49 righe ha anno 0. La regola nuova riguarda quindi gli anni negativi: `-31` è il 31 a.C. e sul nostro asse diventa `-30` (anno + 1). Un anno 0 resta rifiutato. La prova viene dalle righe, non da una dichiarazione di NCEI, l'ente che pubblica i dati. Il proprietario ha confermato la regola nuova. Undici righe sono sul sito dalla versione dati `2026-12-26`; le altre restano fuori per il tetto degli eventi.

**Problemi noti:**
- **Classifica degli eventi (#360):** un evento antico solo nel suo gruppo può scendere molto di zoom (l'eruzione minoica passa dallo zoom 1 al 7).
- **`desktop-gpu`** (i test con la scheda grafica vera, dove si controllano i budget di prestazioni) qui non è girato: richiede Windows. M2, M4 e M8 sono state chiuse senza, per deroga del proprietario. Resta da eseguire alla prima occasione su un PC Windows: se un budget non tiene, si apre una issue.

## Notte 22–23 dicembre: richieste del proprietario sul pannello

- **#318** pannello più largo e pulsante Espandi (sovrapposto alla mappa, mappa ferma).
- **#319** leggibilità: fondo pieno, bande di sezione, testo secondario 7,1:1 (prima 4,59:1); «Nel frattempo» in testa, raggruppato per regione, piede sempre visibile, due colonne da espanso.
- **#321** pannello ancora più grande: 440–560 px (sotto 900 px resta 380–440), espanso fino a 1000 px da 1200 px di schermo, testo +1 px; «Riduci» da espanso.
- **#320** documentazione: nuovo `ARCHITECTURE.md`, README IT/EN, TESTING, guide deploy e costi.
- **#322** pulizia: tolti `spike/`, due documenti chiusi, una chiave i18n morta.
- **#317** test per versioni dati con suffisso.
- Verify completo su main 19b6287: lint, tipi, Vitest 3003, pytest 2322, build ok; Playwright 1620 passati, 3 falliti (telefono, fonti della persona sotto la piega: regressione di #319). **#324** la corregge: fonti della persona subito sotto il nome, come per eventi e luoghi.
- **#326** (issue #325): in un percorso la foto di un evento restava sotto le tappe successive (due elementi con la stessa chiave React); corretto.
- **#323** video guida (1:28, sottotitoli IT/EN) dal pulsante Guida, avviso alla prima visita, anteprima nel README; file su R2 in `guide/2026-12-23/`. Approvata dal proprietario dopo la visione.
- In corso: nulla. Allora restava da fare un verify completo su main (#323 non aveva avuto l'e2e completo); da allora ne sono passati diversi, l'ultimo sul commit di #381.
- Vercel: il proprietario ha messo in pausa il sito di riserva il 2026-12-23.

## Priorità dal 2026-12-21

L'owner ha riordinato le milestone:
- **M7 Cloudflare migration:** **chiusa** il 2026-12-22.
- **M8 Flows, journeys, contemporaneity:** la vecchia M7. I design di #270, #271 e #272 sono approvati.
- **M9 Images and daily life:** **chiusa** il 2026-12-22.

**Cloudflare:**
- **Pages:** progetto `diorama` collegato a GitHub. Pubblica a ogni push su main: https://diorama-7qy.pages.dev/ (`diorama.pages.dev` è di un altro progetto)
- **R2:** bucket privato `diorama-bucket` (giurisdizione EU). Al 28 dicembre tiene le versioni `2026-12-26`, `2026-12-26b` e `2026-12-26c`, con i manifest. `2026-12-22` e `2026-12-22b` sono ritirate e il 28 i file usati solo da loro sono stati cancellati (13.133 oggetti con indici e manifest, 688 MB di dati; PR #394): il bucket è a 846 MB su 3 GB, e i 14.281 file del sito, ricontrollati dopo, sono identici alla build. Restano i video della guida e file residui di `2026-12-19` da pulire (`docs/DEPLOY-CLOUDFLARE.it.md`).
- **Vercel:** in pausa dal 2026-12-23 (503 `DEPLOYMENT_PAUSED`); si riattiva in Vercel, in Settings, General.
- **Regola:** mai `npm ci` nel checkout principale mentre gli agenti lavorano: i worktree linkano i suoi `node_modules`. Usare `npm install`.
- **Regola:** solo il coordinatore scrive sull'account Cloudflare. Gli agenti lavorano in locale o in sola lettura.

**M7, i passi:**
1. #274 / PR #275: **mergiata.** La Function `/data/*` legge da R2 ed è in produzione su diorama-7qy.pages.dev con i dati completi. Verificati: 200, Range 206, 416, 403 cross-site, header e cache.
2. #276 / PR #282: **mergiata.** `scripts/publish-data-r2.mjs` pubblica una versione dati e la controlla con `--verify`: 613 file su 613 in produzione.
3. #277 / PR #285: **mergiata.** Header in `_headers`, verificati in produzione; tetti separati per Pages, R2 e Vercel; Python tolto dalla build di Pages.
4. #278 / PR #281: **mergiata.** Da 41 a 146 richieste di dati per visita: da circa 680 a 2.400 visite al giorno gratis. I dettagli sono in `docs/COSTS.md`.
5. #288 / PR #307: **mergiata, M7 chiusa.** Dominio attivo dal 2026-12-22 mattina: https://diorama.chscq.info risponde 200 con certificato valido; dati 200, Range 206, 416. PR #307: la build di produzione scrive sitemap e `robots.txt` per il dominio; README e doc lo nominano come indirizzo principale. Verificato dopo il merge: `robots.txt` ha la riga Sitemap e `/sitemap.xml` risponde 200 XML.

**Dati 2026-12-22 (coordinatore):**
- Build completa pronta in `hd-wt-data`: 12.231 file, 617 MB (2.620 voci con foto, 11.770 immagini; flussi, vita, fasce, percorsi). Tutti i controlli verdi. Niente `dress/` (arriva con #299).
- Snapshot grezzo pubblicato: release `data-2026-12-22` (pre-release, 716 MB).
- PR #305 mergiata: upload R2 in blocchi con ritmo e ripresa. 12.231 file caricati in circa 65 minuti, 0 errori, manifest scritto.
- `--verify` sull'anteprima: 12.231 file 200 con la dimensione giusta, sha256 dei campioni uguali, Range 206, 416.
- PR #309 mergiata: **il sito serve 2026-12-22** (verificato su diorama.chscq.info: `sources.json` identico alla build).
- PR #311 mergiata: fixture ritagliate dallo snapshot 12-22, main di nuovo verde su test_fixtures e test_snapshot.
- PR #313 mergiata: refresh con `--suffix` nello stesso giorno, date `retrieved` sempre vere.
- **Il sito serve 2026-12-22b** (PR #314, sera del 22): ritratti, abiti, strade romane, collegamenti tra regioni. 14.277 file, 689 MB; `--verify` 14.277 su 14.277; release `data-2026-12-22b`. Su R2 restano 2026-12-22 e 2026-12-22b (1,3 GB di 3).
- Debito: 12-19 non ha manifest; si pulisce a mano. Versioni incrementali: #306, fatta il 25 (PR #333).

**M8 (aggiornato 2026-12-22, 09:20):**
- #271: mergiate #284 (schema e primo percorso) e #292 (controller). **#300 mergiata.** **#315 mergiata** (#298, anni dei passi sulla timeline, +0,30 KB). **#271 chiusa.**
- #270: mergiate #286 (23 viaggi) e #294 (livello sulla mappa, lista da tastiera, inquadratura). **#302 mergiata** (strade romane da Itiner-e, datazione dalla costruzione; fuori dal tetto totale come media). Restano migrazioni, commerci, diffusione. Il piano del 25 per finirla: fondazioni monastiche (diffusione) e viaggi della VOC (commerci), vedi sopra. **Entrambi uniti (#380, #381) e #270 chiusa il 27**; le migrazioni restano fuori.
- #272: mergiate #289 (tempo profondo) e #293 (fasce per regione, chiuse su telefono). **#308 mergiata, #272 chiusa.**
- #247: mergiate #290 (dati) e #297 (prime apparizioni nel pannello del tempo profondo, estinzioni sulla timeline). Mergiata #303 (spazio nel titolo). **#312 mergiata**: parte (a) completa. La parte (b), migrazioni, non ha una fonte aperta con rotte datate: **#247 chiusa il 2026-12-25** come non pianificata, da riaprire se la fonte compare.

**M9:**
- #279: mergiate #287 (dati foto) e #296 (galleria e lightbox).
- #291: **#301 mergiata** (ritratti delle persone). **Decisione del coordinatore per l'owner sulla privacy:** solo persone morte da almeno 25 anni, almeno 20 sitelink, scartate le immagini con diritti della personalità. 
- #280: mergiate #283 (raccolta) e #295 (sezione "Come si vestivano"). **#299 mergiata** (pubblicazione dati e crediti). La raccolta (563 oggetti CC0) è stata ricostruita il 26 dicembre dalla versione pubblicata: `docs/DEPLOY-CLOUDFLARE.it.md`, passo 1, spiega come.
- #279 e #280 chiuse con prova: dati in produzione da #314.
- **Verify completo su main 4ca878f: rosso.** Vitest 2.977, pytest 2.319, Playwright 1.521 passati, build e budget ok (scorrimento p50 95 ms). Falliscono: lint (4 avvisi in `Shell.tsx`, da #300) e `motion.spec.ts` su mobile (10 date invece di 15). Corretto da **#316** (lint a 0; il test di movimento conta le date per frame, perché SwiftShader disegna pochi frame, non per una regressione). **Verify completo su main 3e36978: verde** tranne 3 test rotti da #314 (versione con suffisso `b`), corretti da **#317**. Lint, typecheck, fixtures, Vitest 2.990, pytest 2.320, Playwright 1.559 passati, 0 falliti, 0 instabili; build ok, JS iniziale 138,1 KB di 450. Margine app sul budget Pages: 119 kB. Regola nuova per i cambi dati: pytest completo e Vitest prima del merge. Regola nuova: prima di ogni merge, `npm run lint` con `--deny-warnings`.

## Ripresa (sera del 2026-12-19)

**Online allora:** https://diorama-theta.vercel.app/ (in pausa dal 2026-12-23)
- Produzione pubblica, per decisione dell'owner.
- Deploy fatto con `scripts/deploy-vercel.ps1` (#273). Su questo PC la CLI nativa non riesce a eseguire `vercel build` (`spawn cmd.exe ENOENT`).
- Header, Range e dati completi verificati: #213 chiusa.

**M5 chiusa** (#246). Correzioni emerse dal verify:
- #266, test di build allineato al lock;
- #269, credito CC BY visibile sui telefoni oltre 1 Ga.

#267 chiusa senza codice: i budget sforati erano colpa della macchina carica.

**Da fare, in ordine** (elenco del 19, superato: i tre design sono stati approvati, #271, #272 e #247 sono chiuse):
1. **M6 chiusa il 2026-12-21:** l'owner ha provato il sito pubblico sul telefono (#214).
2. **M7 (owner):** rispondere alle domande dei tre design. Il coordinatore le ha riassunte con una raccomandazione per ciascuna; "ok a tutto" le approva tutte.
   - **#270 Movimenti e flussi** ([design](https://github.com/itacsqv2/history-diorama/issues/270#issuecomment-7872538827)). Le fonti aperte sono poche. Prima le spedizioni Wikidata (CC0, 153 viaggi, archi dritti, quasi tutti dopo il 1800). Le strade romane Itiner-e (CC BY 4.0, circa 3 MB) vengono dopo, se l'owner accetta il peso. Esclusi OWTRAD e Seshat (NC).
   - **#271 Viaggi guidati** ([design](https://github.com/itacsqv2/history-diorama/issues/271#issuecomment-7871586352)). Primo percorso proposto: "Gli iberici raggiungono Americhe e Asia, 1494–1521", 9 passi su eventi già nei dati. Colombo, da Gama, Magellano e Gutenberg mancano nei dati.
   - **#272 Contemporaneità** ([design](https://github.com/itacsqv2/history-diorama/issues/272#issuecomment-7871567981)). Fasce per regione sulla timeline, con archi. Correzione del tempo profondo: il foglio cercava le paleocoordinate nella griglia delle regioni moderne. Le liste restano.
3. **Dopo le risposte:** si approvano i tre design e partono tre PR in parallelo:
   - la correzione del tempo profondo (#272 PR 1);
   - il formato e il primo percorso (#271 PR 1);
   - i dati delle spedizioni (#270 PR 1).
4. **#247 (a), evoluzione:** piano approvato, il codice parte quando M6 è chiusa.

**Note:**
- Il 2026-12-19 la pulizia dei worktree ha svuotato `node_modules/@diorama` nel checkout principale. Il coordinatore lo ha ripristinato con `npm ci`. Lo script di deploy ora controlla che ci sia.
- Il 19 restavano solo i worktree main e `hd-wt-verify`. Oggi ce n'è uno per ogni lavoro (`git worktree list`).

## Chi fa cosa

| Ruolo | Chi | Compito |
|---|---|---|
| Owner | Christian | Ha delegato al coordinatore tutte le decisioni da owner. Il progetto è dimostrativo. |
| Coordinatore | Claude Opus (sessione di coordinamento) | Assegna il lavoro, fa audit e merge, prende le decisioni da owner, tiene aggiornata questa pagina, si prende i task troppo complessi. |
| Implementatore | Claude Sonnet (sessione di implementazione) | Porta un task alla volta fino a una PR pronta e verificata. |

## Milestone

| Milestone | Stato |
|---|---|
| M1 Foundations and borders | **Chiusa il 2026-12-10.** |
| M2 Events and zoom | Tutte le issue sono chiuse (l'ultima, #61, il 2026-12-26). **Chiusa il 2026-12-27**, con deroga sulle prove `desktop-gpu`. |
| M3 Meanwhile, search, trust | **Chiusa il 2026-12-17** (PR #188, `b05ac5c`). Due criteri non pieni, dichiarati: vedi sotto. |
| M4 Enrichment | Tutte le issue sono chiuse (l'ultima, #158, il 2026-12-26). **Chiusa il 2026-12-27**, con deroga sulle prove `desktop-gpu`. |
| M5 Deep time | **Chiusa il 2026-12-19.** **Pianificata** il 2026-12-17: 11 issue (#195–#205). Chiusa #195 (registro delle ere, #218). Chiusa #197 (scala geologica, #220; i dati arrivano con la prossima release). Chiuse #204 (preistoria, #224) e #196 (tabella cosmologica, #226) e **#200 (paleogeografia, #229: 126 slice, 8,9 MB; release dati `data-2026-12-17`)**. **Chiusa #201** (renderer della paleogeografia #230, oltre 1 Ga nessuna terra disegnata #233). **Chiuse #199** (scala geologica, #228), **#202** (fossili PBDB per piano geologico, #234), **#212** (budget sui dati completi tengono, #239). Mergiata #237 (Big Bang 13,797 Ga). **Chiusa #232** (layout mobile del tempo profondo, #236). **#211 parte 1** mergiata (#241: prove di licenza, ICS in CC BY 4.0, test anti-OSM). Mergiate #245 (#210: tetto deploy 95 MB misurato alla build, dati ≤91,3 MB) e #243 (#203a: fossili per piano e slice, 0–538,8 Ma). **Chiuse #198** (vista cosmologica prima di 4,54 Ga, #237 e #238) e **#209 parte 1** (audit WCAG 2.2 AA e correzioni, #248). Mergiate anche #250 (#240 parte 1: misura onesta della prima mappa, oggi 3.191 ms e 2.275 KB, sopra budget), #254 (test perf motore robusto), #251 (test cambio slice paleo), #253 (trattino nel pannello telefono), #242 (#130 parte A: foto Commons nei dati). **Chiuse #203** (livello fossili sulla paleogeografia, #243 e #244) e **#209** (WCAG 2.2 AA, #248, #253, #256). Mergiata #255 (#252 parte 1, schemi paleo e cosmos). **Chiuse #130** (foto Commons nel pannello, #242 e #258) e **#252** (schemi dati profondi, #255 e #259); #40 chiusa won't fix (la regola dava nomi sbagliati). Mergiate #257 (separatore a capo) e #261 (test crediti). **Release dati `data-2026-12-19` pubblicata** (pre-release: foto, fossili, paleo; email di terzi tolte; build 88,9 MB su 95). **Chiuse #249** (data digitata in altra era, #262) e **#211** (licenze, #241 e #264). README aggiornato (#263). **Chiuse #240** (prima mappa da 3,2 s a circa 2,0–2,4 s, dati critici da 2.275 a 1.296 KB, #250 e #260) e **#210** (release e tetto di deploy, #245 e #265; margine eventi+dettagli 9,7 KB). Mergiata #266 (test di build allineato al lock del 12-19). Aperta **#267** (scorrimento 1800–2025 e cambio piano fossili oltre 100 ms sui dati completi). Mergiata #269 (credito visibile sui telefoni nel tempo profondo). Chiusa #267 (era la macchina). **M5 chiusa** (#246). |
| M6 Public release | **Chiusa il 2026-12-21.** **Pianificata** il 2026-12-17: 9 issue (#206–#214), più #40 rinviata. Chiuse #208 (SEO, #219), #206 (annunci e movimento ridotto, #227) e #207 (verify offline, #231). |
| M7 Cloudflare migration | **Chiusa il 2026-12-22.** |
| M8 Flows, journeys, contemporaneity | Tutte le issue sono chiuse: #271, #272 e #270 (il 2026-12-27). **Chiusa il 2026-12-27**, con deroga sulle prove `desktop-gpu`. |
| M9 Images and daily life | **Chiusa il 2026-12-22.** |

## Chiusura di M3: cosa è stato provato

Verifica completa su fixture e sui dati veri (snapshot `data-2026-12-11`).

| Prova | Risultato |
|---|---|
| lint, typecheck, build | Verdi. JS iniziale 119.5 KB gzip su un tetto di 450 |
| Vitest | 1854 passati |
| pytest | 1170 passati (un file alla volta, per la memoria) |
| Browser su fixture | Desktop 302 passati, mobile 307 passati. Un flake noto (#181) |
| Browser sui dati veri | Journey e liste: desktop 28, mobile 28 passati, compresa la ricerca EN e IT |
| Dati veri | 74.4 MB su 80; 17,627 eventi, 11,331 luoghi, 1,466 persone, 63,504 voci di ricerca |

**Criteri non pieni, con deroga dell'owner:**

- **AC-14, prestazioni sui dati veri: FALLITO.** Lo scorrimento del tempo ha un p50 di 112 ms (1400–1600) e 128 ms (1800–2025), contro un budget di 100. L'indagine #191 ha separato le cause: circa 21 ms sono deriva dell'ambiente di questo PC (lo stesso codice del 10 dicembre oggi misura 100 invece di 80, con versioni identiche di Playwright e Chromium) e circa 9 ms sono codice di M2 e M3. Il target di 100 ms non cambia.
- **AC-21, link degli eventi unificati: PARZIALE alla chiusura, ora risolto.** 36 vecchi link NOAA su 112 puntavano a eventi rimasti fuori dai dati. Dal 2026-12-17 la build pubblica solo i redirect con destinazione pubblicata (#193).

## Lavoro di oggi (2026-12-17)

| PR | Cosa | Chi |
|---|---|---|
| #176 | Engine: uno slot di query per pannello mappa (base della modalità confronto) | Sonnet |
| #180 | Filtro "Solo verificati" | Sonnet |
| #182 | Report di bilanciamento sulle viste sonda | Sonnet |
| #187 | Indagine sul calo GPU "across 1500": causa trovata | Sonnet |
| #189 | Fix: un solo render al cambio di era. Across 1500 da 63 a 39–49 ms | Coordinatore |
| #188 | Chiusura M3: verifica completa, ricerca nel journey, tabella dei criteri | Sonnet |

## Corsie di lavoro in parallelo (dal 2026-12-17 sera)

L'owner ha chiesto il massimo parallelismo. Il codice, i test leggeri e i piani girano in parallelo. I job pesanti (Playwright, build completa, pytest intero, misure GPU) passano uno alla volta da un lock condiviso, perché la macchina non ne regge di più. Le regole comuni sono in `DIORAMA-PARALLEL-BRIEF.md`, nella cartella dei progetti, fuori dal repository. Dalle 22:20 il lock è una coda in ordine di arrivo (`diorama-lock.sh`), perché con il vecchio sistema #167 ha aspettato 80 minuti. Il collo di bottiglia ora è la coda: un solo job pesante alla volta.

| Corsia | Chi | Lavoro |
|---|---|---|
| 1 | Sonnet (sessione) | #181 chiusa (#215), #128 chiusa (nessun flake da #165) #161 chiusa (#217) → #130 misura fatta → #206 accessibilità (#227, chiusa) → ora #130 implementazione delle foto |
| 2 | Agente Sonnet | Fatto: piani di #164, #119, #23, #130 pubblicati e decisi |
| 8 | Agente Sonnet | Fatto: #164 nota del calendario giuliano (#225) |
| 9 | Agente Sonnet | Fatto: #23 chiavi stabili per le righe senza anno di fine (#216) |
| 10 | Agente Sonnet | Piani di #200 e #196 approvati → ora implementa **#200** paleogeografia (percorso critico di M5) |
| 12 | Agente Sonnet | #196 Cosmologia: PR #226 approvata, verify completo dopo il merge di #222 (toccano entrambe lo schema) |
| 11 | Agente Sonnet | Fatto: #208 SEO e riga "nessun tracciamento" (#219) → ora #207 verify offline |
| 3 | Agente Sonnet | Fatto: #167 fonti visibili senza scorrere su telefono (#223) |
| 4 | Agente Sonnet | Fatto: #39 contorni degli aggregati (#222). Ora #212 budget dello scrub. #40 rinviata a M6 |
| 5 | Agente Sonnet | Fatto: 20 issue create per M5 e M6 |
| 6 | Agente Sonnet | Fatto: #195 (#218) e #204 vista della preistoria (#224) → piani di #201 e #202 approvati; implementazione dopo il merge di #200 |
| 7 | Agente Sonnet | Fatto: #197 scala geologica (#220) → ora #199 barra della scala e bande delle ere |
| — | Coordinatore (Opus) | Review, merge, approvazioni, decisioni da owner, questa pagina |

## M4: ordine di lavoro

Un job pesante alla volta. Prima le prestazioni, perché sbloccano la modalità confronto.

| # | Issue | Tipo | Stato |
|---|---|---|---|
| 1 | #191 Regressione dello scorrimento sui dati veri (81 → 106 ms) | supervised | **Chiusa.** ~21 ms ambiente, ~9 ms codice. Baseline fixture rimisurata e regola dell'"anchor run" in TESTING.md (#192) |
| 2 | #190 Link NOAA verso eventi non pubblicati | supervised | **Chiusa** (#193). La build toglie i redirect verso eventi non pubblicati: 36 → 0. Eventi e dati invariati |
| 3 | #181, #161, #167, #40, #39 Fix piccoli (interfaccia, test, dati) | auto | **Chiuse** #181 (#215) e #128; #161 (#217); #39 (#222) |
| — | #185 Controlli sovrapposti alla top bar su telefono in orizzontale | auto | **Chiusa** (#194): un blocco CSS, test con bounding box |
| — | #174 "event near America" per il terremoto Meiō | auto | **Chiusa, non nostra:** è la descrizione inglese su Wikidata. La correzione si fa lì (azione pubblica, a scelta dell'owner) |
| 4 | #158 Modalità confronto (due mappe) | supervised | **Chiusa il 2026-12-26** (PR #372) |
| 5 | #164, #119, #23, #130 Calendario giuliano, anno 0 NOAA, chiavi stabili, foto | supervised | **Chiuse** #164, #23, #130 e #119 (PR #359) |

## Decisioni da owner

Il coordinatore le prende con la delega dell'owner. Ognuna ha un commento sulla issue.

| Tema | Decisione | Data |
|---|---|---|
| D2, data della polity nella ricerca (#155) | Resta la versione già in main. La variante "tieni se mostrata" va in M4. | 2026-12-17 |
| Formule di licenza O1–O3 (#157) | Confermate le formule prudenti già in main. | 2026-12-17 |
| Verifica ridotta per PR, completa a fine milestone | Confermata (era già decisa il 2026-12-12). | 2026-12-17 |
| Baseline GPU AC-14 (#147) | Nessuna ribaselinatura: il fix #189 riporta across 1500 sotto il limite. | 2026-12-17 |
| Modalità confronto (#158) | Spostata in M4: due mappe non stanno nei limiti GPU attuali. | 2026-12-17 |
| #161 (etichetta del report italianTitles) | Spostata in M4: non blocca la chiusura. | 2026-12-17 |
| Chiusura M3 con AC-14 fallito e AC-21 parziale | Deroga concessa. I due problemi sono le prime issue di M4 (#191, #190). | 2026-12-17 |
| Chiusura di M2, M4 e M8 senza le prove `desktop-gpu` | Deroga concessa dal proprietario in persona, dopo una prova a mano del sito su Windows. | 2026-12-27 |
| Ribaselinatura fixture (#192) | Approvata: lo stesso codice misura +20 ms oggi. Il target sui dati veri (100 ms) non cambia. Da ora ogni confronto parte da un "anchor run". | 2026-12-17 |
| Spazio dati per il deep time (M5) | File separati, caricati solo quando servono. Tetto totale da 80 ad al massimo 95 MB, sotto i 100 MB di Vercel Hobby | 2026-12-17 |
| Oltre 1 miliardo di anni | Globo schematico con cratoni e testo di incertezza. Nessun modello con licenza non verificata | 2026-12-17 |
| Passaggio dei modelli a 250 Ma | Un modello per intervallo, con il cambio dichiarato a schermo | 2026-12-17 |
| Hosting | Vercel Hobby non commerciale va bene: è una demo | 2026-12-17 |
| Fuori scope per M6 | Pagine SEO per era, analytics, dominio custom. Una riga "nessun tracciamento, nessun cookie" nei crediti | 2026-12-17 |
| #164 Nota giuliana | Solo per le date al giorno che sono state convertite | 2026-12-17 |
| #23 Chiavi aperte | `dataset|Name|FromYear|open`; quando la riga ottiene un anno di fine, nuova chiave con redirect | 2026-12-17 |
| #119 Anno 0 NOAA | **Superata il 2026-12-25** (vedi sotto). Le 49 righe restano escluse: nessuna fonte autorevole lo definisce. Bloccata finché non c'è una citazione | 2026-12-17 |
| #130 Foto | Nessun hotlinking. Misura fatta: l'80% degli eventi e il 99% dei luoghi hanno una foto, ma 7.698 "eventi" sono fondazioni con la foto dell'entità, quindi esclusi. Ammesse CC0, PD, CC BY/BY-SA (tutte le versioni) con autore. Budget fisso di 2 MB, ~150–200 miniature scelte per importanza, ospitate da noi | 2026-12-17 |
| #200 Paleogeografia | Tetto dati 92 MB (dati + app ≤ 95 MB). pyGPlates nella build (strumento GPL, non distribuito). 126 slice, semplificazione 0,35° (8,85 MB misurati). A schermo va detto che sono coste attuali spostate dal modello delle placche, non coste antiche | 2026-12-17 |
| #196 Cosmologia | Planck 2018. Tempi derivati ammessi solo se marcati come tali, con formula e fonti. Immagini solo pubblico dominio, CC0 o CC BY 4.0. Niente immagine Planck CMB (licenza ambigua) | 2026-12-17 |
| Colori della scala geologica | Quelli di Macrostrat, fonte con licenza CC BY. Il colore ICS solo per l'Adeano, che Macrostrat non ha | 2026-12-17 |
| #40 Nomi italiani delle polity | Rinviata a M6, con la prossima release dei dati. La snapshot attuale non ha i collegamenti Wikidata delle polity, quindi non c'è niente da seguire | 2026-12-17 |
| #196 Fonti della cosmologia | Valori Planck 2018 letti dalla copia arXiv dello stesso articolo (A&A blocca gli accessi automatici), citazione col DOI di A&A. Immagine WMAP esclusa: la pagina NASA non dichiara una licenza chiara. Spedita solo l'immagine Hubble Ultra Deep Field (CC BY 4.0, 83 KB) | 2026-12-17 |
| Verify completo per le PR sullo schema | #222, #225 e #226 toccano tutte `packages/schema`. Invece di tre verify completi (ore di coda), ognuna entra con Vitest completo, e2e mirati e pytest dei file toccati. Gira il verify già in coda di #222, poi uno solo su main dopo #222 e #226 | 2026-12-17 |
| #201 Renderer della paleogeografia | Slice più vicina alla data. Oltre 1 miliardo di anni una sfera con età e incertezza, **senza nomi dei cratoni**: non esiste una fonte con licenza (D2 corretta). Due PR. Nuovo budget GPU: p50 100 ms, p95 250 ms | 2026-12-18 |
| #202 Fossili PBDB | Paleocoordinate ricalcolate con lo stesso modello delle coste (pyGPlates), così i fossili stanno sulle coste disegnate. Ogni collezione va allo stadio che copre la maggior parte della sua età. Esagoni di 3°, tetto di 1,5 MB, solo dati | 2026-12-18 |
| Release dati con licenze non verificate (Cliopatria, GVP, OSM/ODbL) | Restano ferme finché ogni licenza non è verificata. Per OSM vale la riga sotto. | 2026-12-17 |
| #61 Licenza OpenStreetMap | Decisa dal proprietario: attribuzione "© OpenStreetMap contributors" ed estratto pubblicato con ODbL 1.0. Area: solo il comune di Milano. `osm/` è fuori dal tetto totale, con un limite suo di 5 MB. Toglie il blocco della riga sopra | 2026-12-25 |
| #119 Anni avanti Cristo di NOAA | Decisa dal proprietario: le righe entrano (45 su 49: quattro hanno coordinate assenti o sbagliate). Regola corretta dal coordinatore e confermata dal proprietario: un anno negativo Y diventa Y + 1 sul nostro asse; l'anno 0 resta rifiutato | 2026-12-25 |

## Cosa resta all'owner

- Facoltativo: riprovare su un telefono vero le novità recenti. La prova del sito pubblico è fatta dal 2026-12-21 (#214).
- Facoltativo: correggere su Wikidata la descrizione inglese di wd:Q4549898 (oggi "event near America" per un terremoto in Giappone).

### Verifica completa su main (2026-12-18)

Il verify completo dopo le PR che toccano lo schema (#222, #226, #229) e #230 è girato su `0017971` in 76 minuti:
- lint e typecheck puliti;
- Vitest 1927/1927, pytest 1310/1310;
- Playwright 880 passati, 221 saltati, 3 falliti;
- build 122,2 KB gzip di JS iniziale.

I 3 errori erano tutti `offline.spec`, uno per profilo. Il test fissava la lista esatta delle fonti, e #229 e #226 ne hanno aggiunte. È corretto in #235 (`286cb39`), provato su desktop e mobile. Regola nuova: chi aggiunge una fonte fa girare anche `offline.spec`.

## Debiti noti

- 2026-12-17 sera: i worktree collegavano l'intera `node_modules` a quella di main, quindi `@diorama/schema`, `engine`, `time` e `app` puntavano al codice di main. Una PR che cambiava `packages/` veniva testata in parte contro il codice vecchio. Lo ha scoperto #164. Anche la cache di Vitest (`node_modules/.vitest-cache`) era condivisa: un test identico riusava la trasformazione fatta su main. Da ora ogni worktree usa `diorama-worktree-modules.py` (cartella dei progetti), che punta `@diorama/*` al worktree stesso e dà a ogni worktree cache proprie. Le PR già mergiate con modifiche in `packages/` sono coperte dai verify fatti sul checkout di main (chiusura M3); la prossima chiusura di milestone rifà il verify completo su main.

- 2026-12-17: #193 aveva lasciato 3 test pytest rossi su main (`test_publish_places.py`), perché la sua prova non faceva girare quel file. Li ha trovati l'agente di #197 nel pytest completo; il coordinatore li ha corretti in #221. Lezione: una PR che cambia un conteggio del report fa girare tutti i test che lo leggono.

- Spazio dati: il tetto di `public/data` è 91,3 MB e gli eventi hanno al massimo 35 MB (`pipeline/publish/budget.py`). Il vecchio dato "74,4 MB su 80" non vale più.
- Il limite fixture dello scorrimento ora è 141.4 ms: protegge dalle regressioni grosse, non dal target di 100. Il target lo controlla solo la verifica sui dati veri a fine milestone.
- Il picco di memoria dello step probe-views sui dati veri non è misurato. Il processo Python principale arriva a 3.4 GB.
- I titoli dei segnali (P1343, P1435) appaiono solo in inglese nell'interfaccia italiana.

## Percorso critico fino al rilascio

Storico: M5 è chiusa dal 2026-12-19 e M6 dal 2026-12-21.

1. M5: #195 registro delle ere → #200 pipeline della paleogeografia (dentro c'è la decisione sul tetto) → #201 renderer → #202 e #203 fossili PBDB → #205 chiusura M5.
2. M6: #210 dimensione dei dati e release → #212 budget sui dati veri e #213 header sul preview → #214 test su telefono vero e deploy pubblico (solo con l'approvazione dell'owner).
3. In parallelo: cosmologia (#196, #198), scala geologica (#197, #199), preistoria (#204), accessibilità (#206, #209), build riproducibile (#207), SEO (#208), licenze (#211).
