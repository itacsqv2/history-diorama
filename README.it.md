# DIORAMA

**Esplora il mondo attraverso il tempo.**

[![Un breve ciclo dalla guida video: i confini che cambiano con l'anno, una foto, le fasce per regione, le strade romane, i viaggi della Compagnia olandese delle Indie orientali, due mappe affiancate e i fossili](docs/media/guide-preview.webp)](https://diorama.chscq.info/?guide#lang=it)

*Clicca il ciclo per guardare la guida completa di 3:54 sul sito. La sezione [Guida](#guida) dice cosa mostra.*

DIORAMA è un'applicazione web pubblica che funziona come un atlante del mondo con una quarta dimensione: il tempo. Una mappa a tutto schermo è l'interfaccia principale e una timeline è sempre a portata di mano. Sposta la data e confini, città ed eventi sulla mappa cambiano di conseguenza. Fai zoom sulla mappa e cambia il dettaglio di ciò che vedi. Fai zoom sulla timeline e cambia la granularità degli eventi. I due zoom sono indipendenti: muoverne uno non sposta mai l'altro. Questo paragrafo descrive il prodotto finito; la sezione Stato dice cosa esiste oggi.

> English: [README.md](README.md)

**Non** è un'enciclopedia, una dashboard o una raccolta di schede. È una mappa in cui viaggiare, dal Big Bang a oggi. Si apre sul 31 dicembre 2024, l'ultimo giorno coperto dai dati dei confini.

## Guida

Un video di 3:54, senza audio, mostra tutte le funzioni principali di DIORAMA. È registrato sul sito il 28 dicembre 2026 (versione dei dati `2026-12-26b`). Aprilo da **Guida** nella barra in alto (sul telefono, dal menu Livelli), oppure da un link:

- [Guarda con i sottotitoli in italiano](https://diorama.chscq.info/?guide#lang=it)
- [Watch with English captions](https://diorama.chscq.info/?guide#lang=en)

Cosa mostra:

1. La linea del tempo: trascinala per cambiare anno, usa la rotella per stringere o allargare il periodo e premi Riproduci.
2. La mappa: zoom e spostamento, i confini che cambiano con l'anno, una data scritta a mano, un territorio con la sua fonte e gli eventi collegati, globo o mappa piana.
3. Un evento: cliccalo sulla mappa per data, luogo e fonti; le immagini si aprono in grande, con autore e licenza.
4. Il pannello «Qui e nel frattempo»: Espandi, cosa accadeva altrove e le dieci fasce per regione.
5. La ricerca, e la scheda di una persona con ritratto ed eventi.
6. La scala della città: i luoghi di Roma e, a Milano, le strade di oggi sotto i confini.
7. I livelli: strade romane, fondazioni monastiche e viaggi della Compagnia olandese delle Indie orientali.
8. Confronta: due luoghi affiancati nello stesso anno.
9. Un percorso guidato dal menu Percorsi, tre tappe.
10. «Come si vestiva»: abiti dei musei per luogo ed epoca.
11. Il tempo profondo: il Big Bang, i continenti di 150 milioni di anni fa e i fossili alla fine del Cretaceo.

Si chiude con i crediti, le due lingue e l'indirizzo, che conserva la vista esatta.

`npm run guide:record` la registra di nuovo dal sito e scrive i file che il coordinatore carica su R2 ([docs/DEPLOY-CLOUDFLARE.it.md](docs/DEPLOY-CLOUDFLARE.it.md#la-guida-video)).

## Stato

DIORAMA è in sviluppo attivo. È pubblico su <https://diorama.chscq.info>, su Cloudflare Pages.

| Milestone | Contenuto | Stato |
|---|---|---|
| M0 Discovery | Specifica di prodotto, progetto, ricerca sui dati, verifica delle licenze, prototipo di fattibilità | Completata e approvata |
| M1 Fondamenta e confini | Modello del tempo, schema dati, snapshot dei dati bloccati, timeline, confini storici su mappa, crediti, URL condivisibile, italiano e inglese | Completata |
| M2 Eventi e zoom semantico | Eventi geolocalizzati, ranking, clustering, dettaglio progressivo | Fatta (chiusa il 2026-12-27): funzionano eventi, luoghi, dettaglio delle entità politiche, la striscia di densità della timeline, un Riprova per gli eventi che non si caricano e l'attivazione dei livelli |
| M3 Nel frattempo, nel resto del mondo | Eventi contemporanei altrove, bilanciati per regioni e domini, ricerca, una vista di fiducia | Fatta: funzionano i pannelli Qui e Nel frattempo, la ricerca, la vista della persona, un filtro "Solo verificati" e i crediti completi |
| M4 Arricchimento | Altri dataset, schede delle entità, fonti e media con licenze, confronto affiancato di due date | Fatta (chiusa il 2026-12-27): funzionano le foto di eventi e luoghi con le loro licenze, le note del calendario giuliano sulle date e le chiavi stabili per le righe senza anno di fine. La modalità confronto (#158) mostra due aree affiancate alla stessa data; il confronto tra due date non è costruito, e il costo di GPU e memoria della seconda mappa non è ancora misurato |
| M5 Tempo profondo | Cosmologia, geologia, paleogeografia, evoluzione | Fatta (chiusa il 2026-12-19): la vista cosmologica, la scala dei tempi geologici, le slice di paleogeografia e il livello dei fossili |
| M6 Pubblicazione | Accessibilità, sicurezza, prestazioni, SEO, deployment | Fatta (chiusa il 2026-12-21): movimento ridotto, annunci per gli screen reader, l'audit WCAG 2.2 AA, i metadati SEO, la prova della build offline, i budget di prestazioni, le licenze, gli header di sicurezza e la prova su un telefono vero |
| M7 Migrazione a Cloudflare | Pages, i dati in R2, il dominio personalizzato | Fatta (chiusa il 2026-12-22): il sito è <https://diorama.chscq.info> |
| M8 Flussi, percorsi, contemporaneità | Movimenti sulla mappa, percorsi guidati, ciò che accadeva nello stesso momento | Fatta (chiusa il 2026-12-27): funzionano viaggi, fondazioni monastiche, viaggi della Compagnia olandese delle Indie orientali, strade romane, percorsi guidati, fasce per regione con spilli e archi, e i primi fossili noti. Migrazioni, altre rotte commerciali e diffusione delle culture non sono costruite |
| M9 Immagini e vita quotidiana | Gallerie di immagini, ritratti, abiti | Fatta (chiusa il 2026-12-22): gallerie con lightbox, ritratti delle persone, "Come si vestivano" |

Cosa esiste oggi: la timeline sempre visibile; i confini storici su globo o mappa piana, che cambiano con la data scelta; una vista crediti con tutte le fonti e le licenze; un URL condivisibile che ripristina data e vista; inglese e italiano; il modello del tempo e lo schema dei dati condivisi; una build riproducibile e offline dei dati completi a partire da snapshot bloccati; un deploy su Cloudflare Pages con i dati in un bucket R2 privato. Il tempo profondo, le immagini, i movimenti e i percorsi hanno sezioni proprie più sotto.

Gli eventi sono il lavoro di M2: 15.705 eventi da Wikidata e dal database NOAA dei terremoti significativi sono ordinati per rilevanza e disegnati sulla mappa, pochi a zoom mondiale e più man mano che ingrandisci, mai più di 14 in una vista. Quelli nascosti da questo limite sono contati in un alone intorno all'evento più vicino. Seleziona un evento per vedere descrizione, date, precisione e fonti, e un link che lo ripristina. Una striscia sotto la timeline mostra quanti eventi cadono in ogni periodo; le tinte più scure indicano eventi più rilevanti. Quando alcuni dati degli eventi non si caricano, la pagina lo dice e offre Riprova. Da zoom 11 la mappa mostra i luoghi (più di 10.000) come quadratini vuoti; selezionane uno per vederne la storia. Quando più luoghi condividono lo stesso punto, la scheda del luogo dice quanti sono, e un altro clic o tocco sul punto, o "Luogo successivo qui", apre il successivo. Seleziona un'entità politica per vedere gli eventi e i luoghi collegati: prima gli eventi che i dati le collegano, poi quelli situati entro i suoi confini in quegli anni.

Il menu Livelli attiva e disattiva confini, eventi, luoghi, il riferimento moderno (dove disponibile), fossili, movimenti e strade romane, e l'URL conserva la scelta. Fossili, movimenti e strade sono spenti di default. Il riferimento moderno disegna strade e acque di oggi sotto i confini da zoom 10, solo per la città di Milano. È un estratto di OpenStreetMap con licenza ODbL 1.0, pubblicato dalla versione dei dati `2026-12-26`. I test nel browser usano un archivio sintetico di strade inventate.

M3 aggiunge ciò che accadeva altrove nello stesso momento. Un pannello sotto la mappa, chiuso all'inizio, mostra due elenchi per l'area sullo schermo: "Cosa succede qui" e "Nel frattempo, nel mondo". Sotto zoom 3 "qui" è la macroregione al centro della vista, e "nel frattempo" contiene eventi delle altre regioni, senza che una regione occupi più della metà delle righe. Scegli una riga e la mappa vola all'evento e tiene la data. Il campo di ricerca trova luoghi, entità politiche, eventi e persone per nome, e una data scritta lì sposta la timeline; una scelta sposta data e mappa come richiede il tipo di elemento, e mantiene il tuo zoom. Una persona ha una vista propria, con le persone e i luoghi collegati. Un terremoto mostra magnitudo e numero di morti. Il menu Livelli ha un filtro "Solo verificati" che tiene gli eventi rivisti da una persona o confermati da una seconda fonte; nessun evento è ancora rivisto a mano, quindi per ora tiene solo i terremoti trovati sia in Wikidata sia in NOAA. La vista crediti elenca ogni dataset, font e file che l'app distribuisce. Alla chiusura di M3, sullo snapshot dell'11-12-2026, i dati contavano 17.627 eventi, 11.331 luoghi, 1.466 persone e 1.526 entità politiche in 74,4 MB, e la ricerca copriva 63.504 nomi. Il confronto affiancato di due date passa a M4.

Sotto gli elenchi, dieci fasce per regione mostrano quanti eventi ha ogni macroregione nella finestra, divisi tra certi e stimati. Gli spilli segnano gli eventi migliori di ogni regione, gli archi uniscono eventi di due regioni che le fonti collegano e che iniziano a meno di 25 anni l'uno dall'altro, e un tocco sul nome di una regione porta lì la mappa. Il pannello accanto alla mappa si apre a `clamp(380px, 28vw, 440px)`; il pulsante Espandi lo allarga sopra la mappa, fino a `min(760px, 55vw)`, e su telefono alza il foglio fino alla barra in alto.

## Tempo profondo

La timeline va dal Big Bang, 13,797 miliardi di anni fa, a oggi, e la mappa cambia renderer a seconda dell'era. Una tabella in `app/src/map/renderers.ts` decide quale renderer gira per una data; i confini sono quelli che disegna la timeline.

| Intervallo | Renderer |
|---|---|
| Dal Big Bang a 4,54 Ga (formazione della Terra) | **Vista cosmologica.** Nessuna mappa. Una scena costruita sui parametri cosmologici di Planck 2018 (Tabella 2) con quattro momenti: il Big Bang, la ricombinazione, la reionizzazione e oggi. Un tempo derivato da un redshift è segnato come derivato, con formula e fonti. Una sola immagine, l'Hubble Ultra Deep Field (CC BY 4.0). |
| Da 4,54 Ga a 1 Ga | **Mare schematico.** Nessuna terra disegnata, e una scheda dice che nessun modello delle placche arriva così lontano. Non si disegnano nomi di cratoni, perché non esiste una fonte con licenza. |
| Da 1 Ga a 300 ka | **Paleogeografia.** La più vicina di 126 slice: 51 da 0 a 250 Ma ogni 5 Ma (Müller et al. 2019) e 75 da 260 a 1000 Ma ogni 10 Ma (Merdith et al. 2021). Entrambi i modelli sono CC BY 4.0. Le slice mostrano **le coste di oggi spostate dal modello delle placche, non coste antiche**, e la mappa lo dice. Le slice pesano 8,85 MB. |
| Da 300 ka al 3400 a.C. | **Preistoria.** Le coste di oggi e nessuna entità politica, con una nota che dice che le fonti non registrano confini politici per il periodo. |
| Dal 3400 a.C. a oggi | **Confini politici** (Cliopatria), come prima. |

La barra della scala dei tempi sotto la timeline legge gli intervalli geologici: eoni, ere, periodi, epoche ed età di Macrostrat (CC BY 4.0; 171 intervalli nella copia nel repository) e l'Adeano dall'ICS International Chronostratigraphic Chart (v2026/06, CC BY 4.0, solo i fatti: la carta in sé non viene ridistribuita).

L'interruttore **Fossili (PBDB)** nei Livelli è spento di default. Disegna i conteggi delle collezioni di fossili del Paleobiology Database (CC0) in celle esagonali di circa 3 gradi, sopra la slice di paleogeografia, per le date di 538,8 Ma fa o più recenti. Ogni collezione è datata allo stadio che copre la maggior parte del suo intervallo di età (il più antico in caso di parità), e la sua posizione è ricalcolata con lo stesso modello delle placche della slice, così i fossili stanno sulle coste disegnate. Il 36,1% delle collezioni collocate copre più di uno stadio, quindi lo schermo dice "datata a questo stadio". Sui dati veri il file ha 180 insiemi di celle, 40.906 celle in tutto, in 469.781 B, sotto un tetto di 1,5 MB.

Il pannello del tempo profondo nomina i primi fossili noti di gruppi di esseri viventi (phyla e classi) per lo stadio della data, dalle occorrenze più antiche di PBDB, e la timeline segna le estinzioni di massa da Wikidata. Sulla mappa ogni gruppo ha un piccolo punto nella sua occorrenza più antica, spostato dalla build sulla slice sullo schermo. Il punto dice "il fossile più antico nel database", mai "dove il gruppo è nato".

Fonti: la tabella delle ere è nel design 3.53, 3.59 e 3.60; la vista cosmologica in 3.61 e 3.62; le slice in 3.57; i fossili in 3.63, 3.64, 3.66 e 3.67, tutto in [`docs/diorama/design.md`](docs/diorama/design.md). Le fonti e le licenze sono nella tabella in Dati sotto e nella vista dei crediti.

## Immagini e vita quotidiana

Il pannello di dettaglio mostra fino a quattro immagini libere di un elemento: fino a tre foto di Wikidata (P18), poi uno stemma (P94) e una mappa di localizzazione (P242). Il refresh chiede all'API di Wikimedia Commons licenza e autore di ogni file, e tiene solo i file sotto CC0, pubblico dominio, CC BY o CC BY-SA (qualsiasi versione) che indicano un autore. Ogni file tenuto viene ridotto a un WebP da 320 px e uno da 960 px e servito con i dati: il browser non carica mai un'immagine da Commons. Una galleria mostra le immagini e una lightbox apre la copia grande. Tutte le immagini insieme restano sotto 1,5 GB (`MEDIA_CAP`).

La vista di una persona mostra un ritratto (P18) con le stesse regole, più una regola di privacy: solo persone con almeno 20 sitelink, morte almeno 25 anni prima dello snapshot.

Sotto ogni immagine il pannello mostra l'autore, la licenza (con link alla pagina Creative Commons) e un link alla pagina del file su Commons, e la vista dei crediti elenca le immagini come artefatto a sé. L'autore è testo semplice preso da Commons, mai reso come HTML. Un'immagine che non si carica toglie la sua figura.

"Come si vestivano" mostra abiti, tessuti e gioielli dalle collezioni open access del Metropolitan Museum of Art e del Cleveland Museum of Art, per la macroregione al centro della mappa e l'epoca della data. Si usano solo oggetti CC0. Una regione ed epoca con meno di 3 oggetti non mostra nulla. Le immagini restano sotto 200 MB.

## Movimenti e percorsi

Il livello **Movimenti** disegna tre cose. Da Wikidata, un viaggio è una linea tratteggiata tra la partenza e la destinazione registrate di una spedizione: le fonti non danno la rotta. Una fondazione monastica è una linea di punti da una casa madre alla sua casa figlia, disegnata per 100 anni dall'anno di fondazione (138, quasi tutte del XII e XIII secolo). Unisce i due luoghi e non mostra un percorso. Dal registro Dutch-Asiatic Shipping (CC BY 4.0), i viaggi della Compagnia olandese delle Indie orientali, dal 1595 al 1795, sono fasce tra due porti, più larghe nei decenni con più viaggi: 6.136 degli 8.189 del registro. La fascia non è la rotta seguita, ed è una sola compagnia olandese, non tutto il commercio con l'Asia. Il livello **Strade romane** disegna la rete di Itiner-e (CC BY 4.0, 14.438 tratti). Ogni strada è continua, a tratti lunghi o a tratti corti secondo il grado della fonte (certa, congetturata, ipotetica), ed è disegnata negli anni che la fonte le dà, o nell'intero arco del dataset (circa dal 300 a.C. al 300 d.C.) quando non ne dà; il pannello dice quale caso è.

Un **percorso guidato** è un breve cammino di al massimo 12 passi tra eventi già presenti nei dati. Ogni passo imposta data, finestra e inquadratura, apre un evento e mostra una nota con la sua fonte. La scheda dice quanto sono sicure le fonti della data, del record e dei confini, calcolato dai dati. Gli anni dei passi sono segnati sulla timeline. Un percorso è un file JSON in `journeys/`, e la build fallisce se un passo nomina un record non pubblicato o una data fuori dal suo evento. Il primo è "L'Iberia raggiunge le Americhe e l'Asia, 1494-1521". Si apre dal menu Percorsi; un link conserva il passo come `j=<id>.<passo>`.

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
| [Wikidata](https://www.wikidata.org/) | Eventi, luoghi e nomi in molte lingue; estinzioni di massa | CC0 |
| [Wikidata](https://www.wikidata.org/), spedizioni | Partenza, destinazione e date dei viaggi; la linea tra i due punti la traccia DIORAMA | CC0 |
| [Dutch-Asiatic Shipping](https://doi.org/10.34894/RJ7UEA), dataset arricchito (Huygens Institute) | Viaggi della Compagnia olandese delle Indie orientali, contati per coppia di porti e decennio; le linee sono tracciate da DIORAMA | CC BY 4.0 |
| [Luoghi GLOBALISE](https://doi.org/10.34894/UFFFNO) (Huygens Institute) e porti di Wikidata | I punti dei porti di quei viaggi | CC BY 4.0, CC0 |
| [Wikidata](https://www.wikidata.org/), case madri | Monasteri, la loro casa madre e l'anno di fondazione; la linea tra le due case la traccia DIORAMA | CC0 |
| [Itiner-e](https://zenodo.org/records/17122148) v1.3 | Strade romane | CC BY 4.0 |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) da una build giornaliera di [Protomaps](https://docs.protomaps.com/basemaps/downloads) | Il riferimento moderno della città di Milano | ODbL 1.0 |
| NOAA NCEI Significant Earthquake Database | Terremoti come eventi | Pubblico dominio |
| Modello delle placche di [Müller et al. (2019)](https://doi.org/10.5281/zenodo.11601026), v3.0 | Slice di paleogeografia da 0 a 250 Ma | CC BY 4.0 |
| Modello delle placche di [Merdith et al. (2021)](https://doi.org/10.5281/zenodo.13635864), v1.2.4 | Slice di paleogeografia da 260 Ma a 1 Ga | CC BY 4.0 |
| Intervalli della scala dei tempi geologici di [Macrostrat](https://macrostrat.org/) | La barra della scala dei tempi, ere e stadi | CC BY 4.0 |
| [ICS International Chronostratigraphic Chart](https://stratigraphy.org/chart) v2026/06 | L'Adeano (solo i fatti; la carta non viene ridistribuita) | CC BY 4.0 |
| Collezioni del [Paleobiology Database](https://paleobiodb.org/) | Conteggi di fossili per stadio e cella | CC0 |
| Taxa e ritrovamenti più antichi del [Paleobiology Database](https://paleobiodb.org/) | Primi fossili noti di gruppi di esseri viventi (phyla e classi), per stadio | CC0 |
| [Planck 2018 results. VI](https://doi.org/10.1051/0004-6361/201833910), Tabella 2 | La vista cosmologica | Valori misurati pubblicati e citati, nessuna licenza dichiarata |
| [Hubble Ultra Deep Field 2004](https://esahubble.org/images/heic0406a/) (heic0406a) | La vista cosmologica | CC BY 4.0 |
| Immagini di [Wikimedia Commons](https://commons.wikimedia.org/) | Foto, stemmi e mappe di localizzazione degli elementi; ritratti delle persone | Per file: CC0, pubblico dominio, CC BY o CC BY-SA, con l'autore indicato |
| Open access del [Met](https://github.com/metmuseum/openaccess) e del [Cleveland Museum of Art](https://openaccess-api.clevelandart.org/) | Come si vestivano | CC0 (si usano solo oggetti CC0) |

Cliopatria è descritto in Bennett et al. (2025), *Scientific Data* 12, 247, <https://doi.org/10.1038/s41597-025-04516-9>.

I dati grezzi sono pubblicati come snapshot versionato e con checksum (una release GitHub con tag `data-<versione>`, dove la versione è una data con un suffisso facoltativo per un secondo snapshot dello stesso giorno, come `data-2026-12-22b`; la più recente è `data-2026-12-26`). La build lo scarica, verifica il checksum e poi procede **offline**, così gli stessi input danno sempre gli stessi output. Il sito serve da R2 una versione dei dati pubblicata, indicata da `DATA_VERSION` in `wrangler.toml`. Altre fonti (OpenHistoricalMap, Historical Basemaps, CShapes e altre) sono state valutate per licenza, copertura e qualità: i risultati sono in [`docs/research/`](docs/research/). Le fonti i cui termini non permettono la ridistribuzione, o non sono ancora verificati, non vengono distribuite.

## Come è costruito

- Un **sito statico**, senza backend operativo. Usa React, TypeScript, Vite, scale D3 per la timeline e, per la mappa, MapLibre GL JS (globo e mappa piana) con tile vettoriali PMTiles.
- Un **motore spazio-temporale** indipendente dall'interfaccia e con test propri: intersezione di tempo e area, indice spaziale, ranking, clustering, limiti di densità, dettaglio progressivo, cache.
- Un **modello del tempo** che non usa `Date` di JavaScript: un anno astronomico come numero in virgola mobile, con precisione dichiarata, valido dal Big Bang a oggi, con formattazione a.C./d.C. e geologica per lingua.
- Una **pipeline dati ripetibile** in Python: acquisizione, normalizzazione, validazione, deduplicazione, georeferenziazione, pubblicazione.
- Il sito gira su Cloudflare Pages su <https://diorama.chscq.info>, con i dati in un bucket R2 privato. Vedi [`docs/DEPLOY-CLOUDFLARE.it.md`](docs/DEPLOY-CLOUDFLARE.it.md) e [`docs/COSTS.it.md`](docs/COSTS.it.md).
- Un vecchio deploy su Vercel (`https://diorama-theta.vercel.app`) è in pausa dal 2026-12-23 e risponde 503. Non è l'host e non riceve dati nuovi.
- L'architettura è descritta in [`ARCHITECTURE.md`](ARCHITECTURE.md) (in inglese).

### Struttura del repository

| Percorso | Contenuto |
|---|---|
| `app/` | L'applicazione web |
| `packages/time` | Il modello del tempo e la sua formattazione |
| `packages/schema` | Record dati e identificatori condivisi (validazione in TypeScript e Python) |
| `packages/engine` | Il motore spazio-temporale: query per tempo e area, ranking, griglia di densità, limite di 14 marcatori |
| `pipeline/` | La pipeline dati (Python) |
| `functions/` | La Pages Function di Cloudflare che serve `/data/*` da R2 |
| `journeys/` | I percorsi guidati, un file JSON ciascuno |
| `scripts/` | Controlli della build, lo script di pubblicazione su R2, server per i test |
| `data/` | Il file di lock dello snapshot dei dati e piccoli snapshot committati (`cosmos/`, `flows/`, `roads/`, `review/`) |
| `fixtures/` | Piccole fixture di dati reali per i test offline |
| `docs/` | Progetto, decisioni di gate e ricerca |

## Per iniziare

Requisiti: Node 24 (vedi `.nvmrc`) e Python 3.14 (vedi `pipeline/.python-version`).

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
| `npm run data:dress` | Raccoglie i dati sugli abiti dalle collezioni del Met e di Cleveland |
| `npm run schema:emit` | Rigenera gli schemi JSON usati da Python |

La build dei dati richiede Node 24 o 25 (engines >=24 <26) oltre a Python: l'ultimo passo esegue il motore in Node su viste campione fisse per il rapporto di bilanciamento (#153). Senza Node la build fallisce e lascia l'output precedente.

Deploy: Cloudflare Pages costruisce e pubblica `main` a ogni push. Un aggiornamento dei dati è una nuova versione caricata su R2 con `scripts/publish-data-r2.mjs`, poi una pull request che cambia `DATA_VERSION`. Solo il proprietario e il coordinatore scrivono sull'account Cloudflare. Vedi [`docs/DEPLOY-CLOUDFLARE.it.md`](docs/DEPLOY-CLOUDFLARE.it.md).

## Qualità

Non c'è una CI ospitata. Il gate è `npm run verify`, gira in locale e deve essere verde prima di unire una modifica. Esegue lint (i warning sono errori), controllo dei tipi, test unitari e di contratto (Vitest, pytest), test nel browser (Playwright su profili desktop, mobile e con GPU reale, inclusi controlli di accessibilità) e la build di produzione. Vedi [`TESTING.md`](TESTING.md).

Ogni modifica è una issue, un branch e una pull request, rivista da un agente indipendente prima del merge. Le regole di processo sono in [`AGENTS.md`](AGENTS.md).

## Licenza

Il codice è rilasciato con [licenza MIT](LICENSE). Ogni dataset mantiene la propria licenza, elencata sopra. La vista crediti nell'app elenca tutte le fonti e le licenze.

### Licenze dei dati

La licenza MIT copre solo il codice. Ogni file di dati pubblicato mantiene la licenza della sua fonte: CC BY 4.0, CC0, pubblico dominio, ODbL 1.0 (l'estratto di Milano), oppure valori misurati pubblicati e citati, per i quali non si dichiara alcuna licenza (i numeri di Planck). I font sono sotto SIL Open Font License 1.1 e i pacchetti npm sotto licenze permissive (MIT, ISC, BSD), con i testi in `third-party-licenses.txt` alla radice della build.

- Nessun file di dati ha una licenza share-alike o non commerciale, e nessun file viene unito a un altro con licenza diversa. Le eccezioni share-alike sono due, ognuna in file propri: l'estratto di OpenStreetMap (sotto) e le immagini di Commons (#130, #279, #291): ognuna esce come file a sé in `media/` con autore, licenza e link alla licenza e alla sua pagina su Commons, e la licenza è CC0, pubblico dominio, CC BY o CC BY-SA, file per file. Una foto share-alike non cambia la licenza di nessun altro file. Un test fallisce se una foto pubblicata ha un'altra licenza, per esempio non commerciale.
- L'unico dato OpenStreetMap (ODbL) che la build può pubblicare è l'estratto di Milano, un file separato (`data/osm/milan.pmtiles`) offerto con licenza ODbL 1.0 insieme al suo avviso. I dati del Global Volcanism Program dello Smithsonian non sono pubblicati. Un test fallisce se un'altra fonte OpenStreetMap o ODbL, o il programma dello Smithsonian, compare in un file di lock, in `sources.json`, nell'inventario dei crediti o nel nome di un file pubblicato, o se compare una base `.pmtiles` che nessun lock nomina.
- Dove leggere l'elenco completo: la vista crediti nell'app, `sources.json` nella build e `LICENSES/ATTRIBUTION.md` in ogni release dei dati (`data-<data>`). Un test verifica che la funzione che scrive quell'avviso elenchi ogni fonte del lock; il refresh richiede la rete e nei test non viene eseguito.
- Quando una fonte lo chiede, i crediti dicono che cosa DIORAMA ha cambiato: ritaglio, semplificazione, riproiezione, maiuscole dei titoli, ridimensionamento di un'immagine.
