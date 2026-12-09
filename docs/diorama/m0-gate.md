# DIORAMA: gate di approvazione M0

> **Stato:** approvato dal proprietario il 2026-12-09 ("approvato"). Le decisioni aperte D1–D8 seguono le raccomandazioni:
> - D1: stati dei confini solo da fonti che li dichiarano;
> - D2: italiano e inglese da M1;
> - D3: codice con licenza MIT;
> - D4: **cambiata dal proprietario lo stesso giorno: Vercel** (vedi registro decisioni). Nessun deploy senza approvazione esplicita;
> - D5: estratto OSM come riferimento moderno;
> - D6: chiedere i termini di Aligned Cliopatria;
> - D7: verificare i termini GVP prima di M4;
> - D8: prova su un telefono reale prima di chiudere M1.

Questo documento riassume cosa devi decidere. Il dettaglio tecnico sta in [`design.md`](design.md) (revisione 3.3), i requisiti in [`PRODUCT.md`](../../PRODUCT.md) e le prove nello [`spike/`](../../spike/).

## In breve

- **Cosa ti chiedo.** Approvare le decisioni della sezione 1. Scegliere le opzioni della sezione 2. Prendere atto dei rischi della sezione 3.
- **Cosa succede dopo.** Lancio `/plan`: issue e milestone da M1 a M6 sulla board. Poi parte il ciclo di consegna (`next-issue` → `task-to-pr` → review indipendente → `npm run verify` locale).
- **Già fatto prima di questo gate.** Dopo il tuo login `gh` come itacsqv2 ho pushato `main` e `m0/discovery`, ho creato la board Projects #1 e ho aperto la PR #1, che contiene solo documenti e spike. Non c'è nessun deploy e nessun servizio a pagamento.

## 1. Decisioni prese

| Decisione | Alternative scartate | Compromesso accettato |
|---|---|---|
| Sito statico: file PMTiles e JSON su un host statico, senza backend | PostGIS + tile server; API a pagamento | Tutto il lavoro pesante si fa in fase di build, e il client gestisce da sé archivi e chunk |
| MapLibre GL JS 6 (globo e mappa piana) | Cesium (pesante, orientato al 3D); Mapbox (licenza e chiave API); deck.gl da solo | Serve WebGL2. Senza WebGL2 si mostra una pagina statica di spiegazione |
| Confini da Cliopatria (Seshat) v0.2.2, CC BY 4.0 | historical-basemaps (GPL/NC, esclusa); CShapes (NC-SA, solo per validazione); Aligned Cliopatria (termini da confermare) | Unica fonte con copertura globale dal 3400 a.C. Non ha incertezza dichiarata, quindi tutti i confini sono "approssimati" |
| Confini filtrati con `setFilter` su archivi per epoca, uno visibile alla volta | Archivio unico (126–141 ms p50 su GPU, fuori budget); feature-state (4,6 s); confini interpolati (vietati dal brief) | Il cambio di confine è istantaneo, senza dissolvenza. Al passaggio d'epoca si vede per un attimo lo stato precedente, mai uno stato vuoto |
| Tempo: un solo float64 (anno astronomico decimale) con precisione salvata come ampiezza in anni | JS `Date` (vietato e insufficiente prima del 271.821 a.C.); BigInt; tempo stringa ISO | Una sola scala dal Big Bang a oggi. Il calendario si gestisce a mano, per fonte |
| Eventi: Wikidata (CC0) come base, NOAA per i terremoti | Testi di Wikipedia (CC BY-SA, solo link); estrazione con LLM (vietata come fonte di verità) | La copertura è sbilanciata: nel 1400–1600 l'82% degli eventi è europeo. Il bilanciamento si applica alla visualizzazione |
| Build riproducibile: snapshot dei dati grezzi versionati, `verify` offline su fixture reali committate | Interrogare Wikidata live a ogni build (dati che cambiano ogni giorno) | Aggiornare i dati richiede un comando apposito (`data:refresh`) e una PR |
| Rilevanza da cinque segnali calcolati in build, senza page view | Popolarità (vietata); classifica fatta a mano | I segnali mancanti abbassano gli eventi poco documentati. Lo compensano le quote di bilanciamento |
| Bilanciamento: 10 macro-regioni da UN M49; in "Nel frattempo" nessuna regione oltre il 50%; nei marker della vista mondo massimo 40% per regione e 30% per dominio | Nessuna quota; quote basate sulla popolazione (non ancora disponibili) | La lista può risultare più corta pur di rispettare le quote |
| Verifica: nessun requisito di CI ospitata; `npm run verify` locale come gate | GitHub Actions | La prova dipende dalla macchina locale. I budget si confrontano solo sulla macchina di riferimento |
| Stato dei confini (amministrato, rivendicato, conteso) solo quando una fonte lo dichiara | Ricavarlo dalle righe aggregate di Cliopatria | Fino a M4 quasi tutto risulta "approssimato" (vedi decisione aperta D1) |

## 2. Decisioni aperte per te

| ID | Domanda | Opzioni | Raccomandazione | Blocca |
|---|---|---|---|---|
| D1 | Come rendere "amministrato, rivendicato, conteso" con Cliopatria, che non ha questo campo | **a)** Non derivarli: le righe aggregate (es. "(Sacro Romano Impero)") restano un contorno tratteggiato "parte di", e tutto il resto è "approssimato" fino ai tag di OpenHistoricalMap (M4) o a un file di correzioni con fonte citata. **b)** Derivarli dalle righe aggregate e di relazione: aggregato = sovranità nominale, membro = amministrato | **a)** Un'appartenenza nominale non è una rivendicazione né un'amministrazione. Derivarla sarebbe un'interpretazione nostra, contro la regola "non inventare" | Solo il task di stile dei confini in M1. Resa scelta in #10: contorno tratteggiato tenue (0,8 px, opacità 0,33), solo sotto lo zoom 5 (design 3.6) |
| D2 | Lingue (requisito nuovo PRD-I18N-01..04) | **a)** IT + EN da M1. **b)** EN in M1, IT in M2 | **a)** Catalogo stringhe, stato `lang` ed etichette per lingua nella pipeline costano poco se fatti all'inizio e molto se aggiunti dopo in ogni componente e file di dati. Costo stimato: circa 3 esecuzioni in più in M1, contro circa 5 per aggiungerlo in M2 | Sì, la struttura di M1 dipende da questa scelta |
| D3 | Licenza del codice | MIT; Apache-2.0; AGPL-3.0 | **MIT.** Progetto divulgativo e repository pubblico. I dati mantengono ognuno la propria licenza, elencata nella vista attribuzioni | Prima della prima PR di codice (M1) |
| D4 | Host di pubblicazione | Cloudflare Pages + R2 (piano gratuito); Vercel; GitHub Pages (non serve bene i file PMTiles grandi); Netlify | Raccomandato inizialmente: Cloudflare Pages + R2. **Decisione del proprietario: Vercel** (registro decisioni) | No: la configurazione si prepara in M1, il deploy richiede approvazione |
| D5 | Mappa moderna di riferimento a scala città (da zoom 10) | Estratto OSM via Protomaps (ODbL, con avviso e link alla fonte); tile di OpenHistoricalMap (storiche ma rade); nessuna | **Estratto OSM**, molto chiaro, etichettato "riferimento moderno" | Solo il task città in M2 |
| D6 | Aligned Cliopatria (geometrie più pulite) | Chiedere i termini al team UC Merced; non usarla | **Chiedere.** Nel frattempo resto su Seshat Cliopatria | No |
| D7 | Smithsonian GVP (eruzioni) | Verificare i termini; escluderla | **Verificare prima di M4.** Senza il permesso, niente eruzioni oltre a quelle già in Wikidata | No |
| D8 | Prova su un telefono reale | Fai tu una prova su un telefono di fascia media, in rete locale, prima di chiudere M1; oppure niente prova | **Prova reale.** Il telefono emulato in headless rende in software e non dice nulla sulla fluidità vera | Solo la chiusura di M1 |

## 3. Rischi principali

| Rischio | Effetto | Mitigazione | Responsabile |
|---|---|---|---|
| L'archivio di confini 1800–2025 è il più denso e non è ancora misurato | Lo scorrimento del tempo nel periodo moderno sfora i 100 ms p50 | Misura nel task confini di M1. Se sfora, lo divido in archivi più piccoli | Agente (M1) |
| Prestazioni senza GPU | Su macchine senza accelerazione grafica nessuna configurazione rispetta il budget (archivio per epoca: 344 ms p50 in software) | Budget imposto solo con GPU, prova su telefono reale (D8), possibilità di disattivare le etichette | Agente + tu (D8) |
| Sbilanciamento di Wikidata (82% Europa nel 1400–1600) | "Nel frattempo" povero per alcune regioni e periodi | Quote alla visualizzazione, report di copertura per regione e secolo, fonti curate in M4 (Pleiades, UNESCO) | Agente (M3, M4) |
| Etichette italiane mancanti in Wikidata | Molti titoli restano in inglese | Ripiego visibile sull'inglese o su un'altra lingua della fonte, con un marcatore che indica la lingua; report di copertura; mai traduzione automatica | Agente (M1, M2) |
| Il formato del calendario di Wikidata non è verificato | Date sfasate di 9–13 giorni | Fixture (terremoto Meiō, data britannica 1700–1752, 100 a.C.) prima di scrivere il convertitore | Agente (M1) |
| Licenze non chiarite (Aligned Cliopatria, GVP, variabili Seshat) | Dati che non si possono pubblicare | Esclusi finché non sono chiariti (D6, D7) | Tu (contatti) + agente |
| La build di GDAL potrebbe non essere deterministica | Build non riproducibile (PRD-PLT-05) | Confronto sul contenuto decodificato delle tile; Planetiler come alternativa | Agente (M1) |
| Vercel Hobby è riservato a uso non commerciale | Se il progetto diventasse commerciale (donazioni con contropartita, sponsor, pubblicità), servirebbe il piano Pro a pagamento | Restare non commerciale; rivalutare prima di qualunque monetizzazione; nessun servizio a pagamento senza approvazione | Tu |
| Limiti di Vercel su file statici e banda (dimensione massima dei file, banda mensile del piano gratuito, supporto alle richieste Range su `.pmtiles`) | File PMTiles troppo grandi o richieste Range non servite rompono la mappa | Il task di configurazione Vercel in M1 controlla i limiti documentati; la prova Range si fa su una preview solo dopo la tua approvazione; dati su un'origine separata come ripiego | Agente + tu (approvazione preview) |
| Un solo PC di riferimento per i budget | Numeri non confrontabili altrove | Macchina registrata in `TESTING.md`; confronti solo lì | Agente |

## 4. Criteri di accettazione per milestone

Ogni milestone si chiude con `npm run verify` verde e con la build completa sullo snapshot corrente. Gli ID AC sono quelli di `design.md` sezione 4.

| Milestone | Contenuto | Fatto quando | Requisiti |
|---|---|---|---|
| **M1 Fondamenta e confini** | Modulo tempo, schema dati, snapshot e fixture, pipeline dei confini con archivi per epoca e colori, mappa e timeline, URL condivisibile, i18n di base (con D2 = a), gate `verify`, vista crediti minima, configurazione statica Vercel (senza deploy) | AC-1, 2, 3, 4, 8, 9, 10, 12 (senza selezione di eventi), 15 (dati e font di M1), 16, 17, 20, 21, 22, 26, 29, 31, 33, 34; budget dei confini rispettati sulla build completa, archivio 1800–2025 compreso; prova sul telefono (D8) | NAV-01..08, GEO-01, 02, 04, 07, DTM-04, PLT-02, 03, 05 (riproducibilità), I18N-01, 04 |
| **M2 Eventi e zoom** | Pipeline eventi, scelta del set di glifi (AC-35), (Wikidata, NOAA), chunk e worker, comparsa progressiva con lo zoom, luoghi e marker luogo, shard di dettaglio, mappa città (D5), stati di errore, etichette IT | AC-5, 6, 12 (completo), 18, 23, 24, 25, 28, 30, 32 | EVT-01..06, GEO-05, 06, PLT-03, I18N-02, 03 |
| **M3 Nel frattempo, ricerca, fiducia** | Macro-regioni, rilevanza, pannelli "qui" e "nel frattempo", quote, modalità confronto, ricerca statica, fonti, precisione, stato di verifica, vista attribuzioni completa (media e fonti curate) | AC-7, 11, 15 (completo), 19, 27 | MWA-01..06, SRC-01, 02, TRU-01..04 |
| **M4 Arricchimento** | OpenHistoricalMap (stati dei confini), Pleiades, HYDE, GVP (se D7), media da Commons, distinzione tra "nessun dato" e "nessuna entità politica" | GEO-03 e GEO-04 completi; ogni media ha licenza e autore; report di bilanciamento con le fonti curate | GEO-03, 04, TRU-03 |
| **M5 Tempo profondo** | Vista cosmica, scala geologica (Macrostrat), paleogeografia GPlates precalcolata, specie (PBDB) | AC-13; nessuna geografia moderna prima di 3 milioni di anni fa; ogni ricostruzione mostra modello ed età | DTM-01..03 |
| **M6 Pubblicazione** | WCAG 2.2 AA, SEO, header e CSP, budget sulla build completa, attribuzioni complete, deploy (solo con la tua approvazione, D4) | AC-14, 15, 16 con scansione axe pulita; header verificati sull'host di prova | PLT-01, 04, 05 |

## 5. Stima dello sforzo

Un'**esecuzione** è un task portato fino a una PR revisionata e verificata (`task-to-pr` più una review indipendente). Le stime sono indicative, ±30%.

| Milestone | Esecuzioni | Di cui i18n | Costi esterni |
|---|---|---|---|
| M1 | 12–14 | 3 (catalogo e switch, formattazione date e ere, etichette per lingua nella pipeline dei confini) | 0 € |
| M2 | 10–12 | 1 (etichette degli eventi e verifica del percorso in italiano) | 0 € |
| M3 | 9–11 | 0 (gli indici di ricerca includono già entrambe le lingue) | 0 € |
| M4 | 7–9 | 0 | 0 € |
| M5 | 6–8 | 0 | 0 € |
| M6 | 5–7 | 0 | 0 € fino al deploy; poi Vercel Hobby gratuito, solo uso non commerciale (D4) |
| **Totale** | **49–61** | **4** | **0 €** senza approvazioni |

Con D2 = b, l'italiano in M2 costa circa 5 esecuzioni invece di 4, perché catalogo e formattazione vanno inseriti in componenti già scritti.

## 6. Prove

| Affermazione | Prova | Numeri misurati |
|---|---|---|
| Il gate locale esiste e passa | `cd spike/app && npm run verify` sul commit `d128ca7` | oxlint 0 warning; `tsc -b` pulito; Vitest 21/21; Playwright 18/18 (desktop, mobile, desktop-gpu) in 4,7 min; build ok; tempo totale 4 min 46 s |
| Il motore spazio-tempo rispetta l'indipendenza mappa/tempo, la comparsa progressiva, la densità e il bilanciamento | `spike/app/src/engine/engine.test.ts` | 21 test superati |
| Il percorso principale funziona con dati reali | `spike/app/e2e/journey.spec.ts` (journey) | Mondo 1500 con più di 20 entità politiche; Italia con Milano e Venezia; Santa Maria delle Grazie con "15th century" e link Wikidata; mappa ferma da 1450 a 1550 mentre le entità cambiano |
| Cambio di confine: solo l'archivio per epoca senza dissolvenze rispetta il budget, e solo con GPU | Benchmark di scorrimento, 30 passi su 120 anni (`?bench=1&tiles=polities-1400-1600`) | desktop-gpu 62 / 200 ms (p50 / p95). Archivio intero: 141 / 264 ms; con dissolvenze: 726 / 779 ms. Software desktop 344 / 430 ms; software mobile 358 / 800 ms |
| Feature-state è scartato | Esperimento precedente, codice rimosso (design 3.6) | 4.624 / 5.296 ms |
| JavaScript iniziale sotto i 450 KB gzip | Output di `vite build` | 384 KB gzip |
| Dati dello spike | `spike/pipeline/*.py`, `events-report.json` | 13.246 righe Cliopatria, 509 anni di cambiamento; 12.390 eventi 1400–1600, 2.449 scartati perché la classe non era riconosciuta; etichette dei confini 195 KB gzip |
| Limiti dello spike, dichiarati | `spike/README.md`, design 3.7 | Rilevanza = solo numero di lingue su Wikipedia; regioni = riquadri grezzi; insieme 82% europeo. **Non** è una selezione editoriale bilanciata |
| Licenze verificate | `docs/research/research-boundaries.md`, `research-events-deeptime.md` | Cliopatria CC BY 4.0 (LICENSE e Zenodo); Wikidata CC0; NOAA di pubblico dominio; esclusioni motivate |
| Il design ha superato la review indipendente | `architecture-review`, 5 giri | Request changes ×4, poi Approve sulla revisione 3.2. La revisione 3.3 (i18n e numeri aggiornati) è stata rivista: 5 correzioni (I1–I5) applicate |

## Registro decisioni

| Data | Decisione | Da chi | Effetto |
|---|---|---|---|
| 2026-12-09 | Gate M0 approvato, D1–D8 come raccomandato | Proprietario ("approvato") | Parte `/plan` per M1 |
| 2026-12-09 | D4 cambiata: hosting su **Vercel** invece di Cloudflare Pages + R2 | Proprietario, riferito dalla sessione project lead | M1 prepara `vercel.json` (Range e content-type per PMTiles, cache, CSP e header). Nessun deploy: il proprietario esegue `vercel login` e approva esplicitamente dopo M1. Rischio "solo uso non commerciale" registrato |
| 2026-12-09 | La vista crediti minima passa da M3 a M1 | Proprietario, riferito dalla sessione project lead | AC-15 è verificato in M1 per i dati e i font di M1, e completato in M3 |

