# DIORAMA

**Esplora il mondo attraverso il tempo.**

DIORAMA è un'applicazione web pubblica che funziona come un atlante del mondo con una quarta dimensione: il tempo. Una mappa a tutto schermo è l'interfaccia principale e una timeline è sempre a portata di mano. Sposta la data e confini, città ed eventi sulla mappa cambiano di conseguenza. Fai zoom sulla mappa e cambia il dettaglio di ciò che vedi. Fai zoom sulla timeline e cambia la granularità degli eventi. I due zoom sono indipendenti: muoverne uno non sposta mai l'altro. Questo paragrafo descrive il prodotto finito; la sezione Stato dice cosa esiste oggi.

> English: [README.md](README.md)

**Non** è un'enciclopedia, una dashboard o una raccolta di schede. È una mappa in cui viaggiare, dal Big Bang a oggi.

## Stato

DIORAMA è in sviluppo attivo e **non è ancora pubblicato**. Il proprietario verifica le build su anteprime Vercel protette; nessuna è pubblica.

| Milestone | Contenuto | Stato |
|---|---|---|
| M0 Discovery | Specifica di prodotto, progetto, ricerca sui dati, verifica delle licenze, prototipo di fattibilità | Completata e approvata |
| M1 Fondamenta e confini | Modello del tempo, schema dati, snapshot dei dati bloccati, timeline, confini storici su mappa, crediti, URL condivisibile, italiano e inglese | Completata |
| M2 Eventi e zoom semantico | Eventi geolocalizzati, ranking, clustering, dettaglio progressivo | Fatta: funzionano eventi, luoghi, dettaglio delle entità politiche, la striscia di densità della timeline, un Riprova per gli eventi che non si caricano e l'attivazione dei livelli |
| M3 Nel frattempo, nel resto del mondo | Eventi contemporanei altrove, bilanciati per regioni e domini, ricerca, una vista di fiducia | Fatta: funzionano i pannelli Qui e Nel frattempo, la ricerca, la vista della persona, un filtro "Solo verificati" e i crediti completi |
| M4 Arricchimento | Altri dataset, schede delle entità, fonti e media con licenze, confronto affiancato di due date | Pianificata |
| M5 Tempo profondo | Cosmologia, geologia, paleogeografia, evoluzione | Pianificata |
| M6 Pubblicazione | Accessibilità, sicurezza, prestazioni, SEO, deployment | Pianificata |

Cosa esiste oggi: la timeline sempre visibile; i confini storici su globo o mappa piana, che cambiano con la data scelta; una vista crediti con tutte le fonti e le licenze; un URL condivisibile che ripristina data e vista; inglese e italiano; il modello del tempo e lo schema dei dati condivisi; una build riproducibile e offline dei dati completi a partire da snapshot bloccati; una procedura per un'anteprima Vercel protetta.

Gli eventi sono il lavoro di M2: 17.627 eventi da Wikidata e dal database NOAA dei terremoti significativi sono ordinati per rilevanza e disegnati sulla mappa, pochi a zoom mondiale e più man mano che ingrandisci, mai più di 14 in una vista. Quelli nascosti da questo limite sono contati in un alone intorno all'evento più vicino. Seleziona un evento per vedere descrizione, date, precisione e fonti, e un link che lo ripristina. Una striscia sotto la timeline mostra quanti eventi cadono in ogni periodo; le tinte più scure indicano eventi più rilevanti. Quando alcuni dati degli eventi non si caricano, la pagina lo dice e offre Riprova. Da zoom 11 la mappa mostra i luoghi (più di 11.000) come quadratini vuoti; selezionane uno per vederne la storia. Quando più luoghi condividono lo stesso punto, la scheda del luogo dice quanti sono, e un altro clic o tocco sul punto, o "Luogo successivo qui", apre il successivo. Seleziona un'entità politica per vedere gli eventi e i luoghi collegati: prima gli eventi che i dati le collegano, poi quelli situati entro i suoi confini in quegli anni.

Il menu Livelli attiva e disattiva confini, eventi, luoghi e il riferimento moderno, dove disponibile, e l'URL conserva la scelta. Il riferimento moderno disegna strade e acque di oggi sotto i confini da zoom 10, solo per l'area di Milano. Nessuna build lo distribuisce ancora. I test nel browser usano un archivio sintetico di strade inventate, e un estratto reale di OpenStreetMap aspetta che il proprietario confermi come rispettarne la licenza ODbL.

M3 aggiunge ciò che accadeva altrove nello stesso momento. Un pannello sotto la mappa, chiuso all'inizio, mostra due elenchi per l'area sullo schermo: "Cosa succede qui" e "Nel frattempo, nel mondo". Sotto zoom 3 "qui" è la macroregione al centro della vista, e "nel frattempo" contiene eventi delle altre regioni, senza che una regione occupi più della metà delle righe. Scegli una riga e la mappa vola all'evento e tiene la data. Il campo di ricerca trova luoghi, entità politiche, eventi e persone per nome, e una data scritta lì sposta la timeline; una scelta sposta data e mappa come richiede il tipo di elemento, e mantiene il tuo zoom. Una persona ha una vista propria, con le persone e i luoghi collegati. Un terremoto mostra magnitudo e numero di morti. Il menu Livelli ha un filtro "Solo verificati" che tiene gli eventi rivisti da una persona o confermati da una seconda fonte; nessun evento è ancora rivisto a mano, quindi per ora tiene solo i terremoti trovati sia in Wikidata sia in NOAA. La vista crediti elenca ogni dataset, font e file che l'app distribuisce. I dati che l'app distribuisce, dallo snapshot dell'11-12-2026, contano 17.627 eventi, 11.331 luoghi, 1.466 persone e 1.526 entità politiche in 74,4 MB, e la ricerca copre 63.504 nomi. Il confronto affiancato di due date passa a M4. Un prototipo usa e getta in [`spike/`](spike/) ha dimostrato che l'interazione principale funziona su dati reali.

## L'idea

Questa sezione descrive il prodotto finito. La sezione Stato qui sopra dice cosa esiste oggi.

- **Prima la mappa.** La mappa occupa quasi tutto lo schermo. I pannelli sono discreti e secondari.
- **Il tempo come dimensione.** Una timeline va da miliardi di anni fa a oggi. Confini, entità politiche ed eventi seguono la data selezionata.
- **Doppio zoom semantico.** Lo zoom geografico va dal pianeta al continente, alla regione, alla città, al singolo luogo. Lo zoom temporale va da miliardi di anni agli anni, fino ai giorni dove le fonti lo permettono. Nessuno dei due modifica l'altro.
- **Cosa succede qui, e nel frattempo nel mondo.** Per ogni data, due letture: gli eventi nell'area che stai guardando e ciò che accadeva nello stesso momento altrove, in politica, scienza, filosofia, religione, arte, economia, medicina, tecnologia, ambiente e storia sociale. L'equilibrio tra le regioni del mondo è una regola scritta e misurabile, non un caso.
- **Storia onesta.** I confini ricostruiti non sono mai disegnati come certi. Le aree senza dati non sono mai disegnate come vuote. Ogni affermazione mostra la fonte, la precisione della data e il grado di certezza.
- **Tempo profondo con il renderer giusto.** Prima che esista la Terra non c'è una mappa. Ogni epoca ha il renderer adatto: cosmologico, geologico, paleogeografico, poi cartografia politica e culturale.
- **Condivisibile.** La vista esatta (data, finestra, posizione, zoom, livelli, selezione, lingua) sta nell'URL.

La definizione di prodotto è in [`PRODUCT.md`](PRODUCT.md) e il progetto tecnico in [`docs/diorama/design.md`](docs/diorama/design.md).

## Dati

DIORAMA usa dataset reali e con licenza, e non inventa mai confini, coordinate, eventi o fonti. I modelli linguistici possono aiutare a classificare durante la preparazione dei dati ma non sono mai fonte di verità e a runtime non si dipende da loro.

| Fonte | Uso | Licenza |
|---|---|---|
| [Cliopatria](https://github.com/Seshat-Global-History-Databank/cliopatria) (Seshat), v0.2.2 | Entità politiche storiche e confini, dal 3400 a.C. al 2024 d.C. | CC BY 4.0 |
| [Natural Earth](https://www.naturalearthdata.com/) 1:50m | Mappa di base moderna | Pubblico dominio |
| [Wikidata](https://www.wikidata.org/) | Eventi, luoghi e nomi in molte lingue | CC0 |
| NOAA NCEI Significant Earthquake Database | Terremoti come eventi | Pubblico dominio |

Cliopatria è descritto in Bennett et al. (2025), *Scientific Data* 12, 247, <https://doi.org/10.1038/s41597-025-04516-9>.

I dati grezzi sono pubblicati come snapshot versionato e con checksum (una release GitHub con tag `data-<data>`). La build lo scarica, verifica il checksum e poi procede **offline**, così gli stessi input danno sempre gli stessi output. Altre fonti (OpenHistoricalMap, GPlates, Historical Basemaps, CShapes, Wikimedia Commons e altre) sono state valutate per licenza, copertura e qualità: i risultati sono in [`docs/research/`](docs/research/). Le fonti i cui termini non permettono la ridistribuzione, o non sono ancora verificati, non vengono distribuite.

## Come è costruito

- Un **sito statico**, senza backend operativo. Usa React, TypeScript, Vite, scale D3 per la timeline e, per la mappa, MapLibre GL JS (globo e mappa piana) con tile vettoriali PMTiles.
- Un **motore spazio-temporale** indipendente dall'interfaccia e con test propri: intersezione di tempo e area, indice spaziale, ranking, clustering, limiti di densità, dettaglio progressivo, cache.
- Un **modello del tempo** che non usa `Date` di JavaScript: un anno astronomico come numero in virgola mobile, con precisione dichiarata, valido dal Big Bang a oggi, con formattazione a.C./d.C. e geologica per lingua.
- Una **pipeline dati ripetibile** in Python: acquisizione, normalizzazione, validazione, deduplicazione, georeferenziazione, pubblicazione.
- Per l'hosting basta un host statico a basso costo. Per ora non c'è nulla di pubblico.
- Per provare una build su un'anteprima Vercel protetta dal PC del proprietario, vedi [`docs/DEPLOY-PREVIEW.it.md`](docs/DEPLOY-PREVIEW.it.md) (il riferimento resta la versione inglese, [`docs/DEPLOY-PREVIEW.md`](docs/DEPLOY-PREVIEW.md)). L'hosting resta una decisione del proprietario.

### Struttura del repository

| Percorso | Contenuto |
|---|---|
| `app/` | L'applicazione web |
| `packages/time` | Il modello del tempo e la sua formattazione |
| `packages/schema` | Record dati e identificatori condivisi (validazione in TypeScript e Python) |
| `packages/engine` | Il motore spazio-temporale: query per tempo e area, ranking, griglia di densità, limite di 14 marcatori |
| `pipeline/` | La pipeline dati (Python) |
| `data/` | Il file di lock dello snapshot dei dati |
| `fixtures/` | Piccole fixture di dati reali per i test offline |
| `docs/` | Progetto, decisioni di gate e ricerca |
| `spike/` | Il prototipo di M0, conservato come riferimento, non fa parte del prodotto |

## Per iniziare

Requisiti: Node 24 (vedi `.nvmrc`) e Python 3.14 (vedi `.python-version`).

```bash
npm ci

# Ambiente Python da creare una volta per la pipeline e i suoi test
python -m venv .venv
.venv/Scripts/python -m pip install -r pipeline/requirements.txt   # Windows
.venv/bin/python -m pip install -r pipeline/requirements.txt       # macOS, Linux

npm run verify        # lint, controllo dei tipi, test, test nel browser, build
npm run dev -w app    # avvia l'applicazione in locale
```

Altri comandi utili:

| Comando | Cosa fa |
|---|---|
| `npm run data` | Scarica lo snapshot dei dati bloccato, ne verifica il checksum e costruisce offline |
| `npm run data:fixtures` | Costruisce solo dalle fixture committate |
| `npm run data:refresh` | Scarica fonti aggiornate e prepara un nuovo snapshot (di default non lo pubblica) |
| `npm run schema:emit` | Rigenera gli schemi JSON usati da Python |

La build dei dati richiede Node 24 o 25 (engines >=24 <26) oltre a Python: l'ultimo passo esegue il motore in Node su viste campione fisse per il rapporto di bilanciamento (#153). Senza Node la build fallisce e lascia l'output precedente.

## Qualità

Non c'è una CI ospitata. Il gate è `npm run verify`, gira in locale e deve essere verde prima di unire una modifica. Esegue lint (i warning sono errori), controllo dei tipi, test unitari e di contratto (Vitest, pytest), test nel browser (Playwright su profili desktop, mobile e con GPU reale, inclusi controlli di accessibilità) e la build di produzione. Vedi [`TESTING.md`](TESTING.md).

Ogni modifica è una issue, un branch e una pull request, rivista da un agente indipendente prima del merge. Le regole di processo sono in [`AGENTS.md`](AGENTS.md).

## Licenza

Il codice è rilasciato con [licenza MIT](LICENSE). Ogni dataset mantiene la propria licenza, elencata sopra. La vista crediti nell'app elenca tutte le fonti e le licenze.

### Licenze dei dati

La licenza MIT copre solo il codice. Ogni file di dati pubblicato mantiene la licenza della sua fonte: CC BY 4.0, CC0, pubblico dominio, oppure valori misurati pubblicati e citati, per i quali non si dichiara alcuna licenza (i numeri di Planck). I font sono sotto SIL Open Font License 1.1 e i pacchetti npm sotto licenze permissive (MIT, ISC, BSD), con i testi in `third-party-licenses.txt` alla radice della build.

- Nessun file di dati ha una licenza share-alike o non commerciale, e nessun file viene unito a un altro con licenza diversa. L'unica eccezione sono le foto di Commons di luoghi ed eventi (#130): ognuna esce come file a sé in `media/` con autore, licenza e link alla licenza e alla sua pagina su Commons, e la licenza è CC0, pubblico dominio, CC BY o CC BY-SA, file per file. Una foto share-alike non cambia la licenza di nessun altro file. Un test fallisce se una foto pubblicata ha un'altra licenza, per esempio non commerciale.
- OpenStreetMap (ODbL) e i dati del Global Volcanism Program dello Smithsonian non sono pubblicati. Un test fallisce se uno dei due compare in un file di lock, in `sources.json`, nell'inventario dei crediti o nel nome di un file pubblicato, o se compare una base `.pmtiles` che nessun lock nomina.
- Dove leggere l'elenco completo: la vista crediti nell'app, `sources.json` nella build e `LICENSES/ATTRIBUTION.md` in ogni release dei dati (`data-<data>`). Un test verifica che la funzione che scrive quell'avviso elenchi ogni fonte del lock; il refresh richiede la rete e nei test non viene eseguito.
- Quando una fonte lo chiede, i crediti dicono che cosa DIORAMA ha cambiato: ritaglio, semplificazione, riproiezione, maiuscole dei titoli, ridimensionamento di un'immagine.
