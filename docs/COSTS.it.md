# Costi e limiti su Cloudflare

> English: [COSTS.md](COSTS.md)

DIORAMA su Cloudflare costa 0 al mese, e il progetto non può generare costi senza una modifica che il proprietario fa a mano. Questa pagina spiega perché, con i numeri su cui si basa, ed elenca cosa romperebbe questa garanzia.

Il sito è `https://diorama.chscq.info`, un dominio personalizzato del progetto Cloudflare Pages, che risponde anche su `https://diorama-7qy.pages.dev`. I due indirizzi consumano le stesse soglie gratuite. I dati stanno in un bucket R2 privato, `diorama-bucket` (UE), letto solo da una Pages Function tramite il suo binding. Ogni richiesta con percorso che inizia per `/data/` passa da quella Function. La shell dell'app (HTML, JS, CSS, font) è servita come asset statici di Pages.

## Cosa è gratuito e il limite che conta

| Parte | Quota gratuita | Fonte |
|---|---|---|
| Richieste statiche di Pages | Gratuite e illimitate, nei piani free e a pagamento | [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) |
| Pages Functions | Contano sulla quota Workers Free: 100.000 richieste al giorno, azzerate a mezzanotte UTC | [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) |
| Oltre il limite delle Functions | I Workers restituiscono l'errore 1027 (fail closed), senza addebito | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Spazio R2 | 10 GB-mese | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 Class A (scritture, elenchi) | 1 milione al mese | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 Class B (letture, `GetObject`) | 10 milioni al mese | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |
| Egress R2 | Gratuito | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) |

Oltre la quota gratuita di R2, la Class B costa 0,36 $ al milione e lo spazio 0,0185 $ per GB-mese ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). L'uso normale non ci arriva.

La pagina dei limiti dei Workers documenta l'errore 1027 per i Workers. La pagina prezzi di Pages dice che le Pages Functions contano sulla stessa quota Workers Free, ma non ripete l'errore. Il caso Pages va letto come lo stesso comportamento. Il proprietario può confermarlo a sito attivo, in Functions Metrics (vedi "Cosa fa il proprietario").

## Richieste per visita, misurate

Lo spec `app/e2e/requests-per-visit.spec.ts` conta le richieste il cui percorso inizia per `/data/`, sui dati completi (`npm run data`, `fixture_cut` a 0, 84 MB). La tabella sotto è misurata sui dati del 2026-12-19 e non è stata più rimisurata. Le versioni successive aggiungono gallerie, ritratti, viaggi, strade romane, percorsi e abiti, e `2026-12-26` la mappa moderna di Milano, che possono aggiungere richieste a una visita. Rilancia lo spec sui dati attuali prima di contare sui numeri delle visite. È opt-in, quindi la normale esecuzione e2e non cambia:

```
npm run data
DIORAMA_MEASURE_REQUESTS=1 npx playwright test app/e2e/requests-per-visit.spec.ts --project=desktop --project=mobile
npm run data:fixtures
```

Ogni visita gira tre volte su un contesto browser nuovo (cache vuota), sull'host statico con gzip e con gli header di cache di `vercel.json`. Le richieste del worker del motore sono contate. I byte sono le dimensioni dei corpi delle risposte sul filo. I conteggi sono identici nelle tre esecuzioni, quindi la mediana coincide con il massimo.

- **Percorso**: il percorso di PRODUCT.md in un solo caricamento: mondo al 1500, Europa, Italia, Milano, ricerca di Santa Maria delle Grazie, dal 1450 al 1550, la lista "Nel frattempo", tempo profondo a 270 Ma e ritorno al 1500.
- **Telefono**: apri, scorri la linea del tempo, tocca un evento (un clic su desktop).
- **Tempo profondo**: apri, poi 270 Ma, 66 Ma, 540 Ma e 9 Ga.

| Visita | Schermo | Richieste `/data/` (mediana = massimo) | di cui JSON | di cui `.pmtiles` | Byte | Visite al giorno sotto 100.000 |
|---|---|---|---|---|---|---|
| Percorso | desktop | 146 | 33 | 109 | 3,5 MB | 684 |
| Percorso | mobile | 98 | 33 | 61 | 3,1 MB | 1.020 |
| Telefono | desktop | 72 | 19 | 49 | 2,7 MB | 1.388 |
| Telefono | mobile | 47 | 19 | 24 | 2,4 MB | 2.127 |
| Tempo profondo | desktop | 52 | 26 | 21 | 2,4 MB | 1.923 |
| Tempo profondo | mobile | 41 | 26 | 10 | 2,2 MB | 2.439 |

Le visite al giorno sono `floor(100.000 / richieste)`. Alcune richieste ripetono lo stesso intervallo di un archivio (per esempio 146 richieste, 104 distinte nel percorso su desktop), quindi i conteggi sono dalla parte della sicurezza. L'archivio sintetico di riferimento OpenStreetMap per Milano non è pubblicato, quindi le sue richieste a intervalli non sono in tabella. Vanno aggiunte se uscirà.

Come leggere la tabella:

- La visita scriptata più pesante, il percorso completo su desktop, fa 146 richieste. È sotto le 300 fissate dal piano come soglia per un intervento, quindi non si propone alcuna modifica.
- Nel caso peggiore sono circa 680 visite così al giorno. Un mix di visite più leggere dà da 1.000 a 2.400 al giorno. Sono visite che partono con la cache vuota; chi torna trova il JSON nella cache del browser per 5 minuti (`max-age=300`) e gli archivi per 24 ore.
- Sopra il limite la Function fallisce (fail closed) fino a fine giornata UTC. La shell dell'app si carica comunque, perché è statica, ma la mappa resta senza dati fino a mezzanotte UTC.

## Perché il conto mensile resta a 0

1. Le richieste statiche sono gratuite e illimitate, quindi la shell dell'app non costa mai nulla.
2. La Function non può superare 100.000 richieste al giorno senza fallire, e una richiesta fallita non viene addebitata nel piano gratuito. Il limite è un tetto, non un contatore.
3. Una richiesta alla Function che non trova il file nella cache edge fa un'operazione Class B per il file. Ne fa al più altre tre: un file di indice quando non è né in memoria né nella cache (#306), un controllo per l'header `If-Range`, e una lettura dell'archivio intero per scaldare la cache. Una media fino a tre operazioni per richiesta resta gratuita anche al tetto: 100.000 × 31 × 3 = 9,3 milioni al mese, sotto i 10 milioni gratuiti. Tutte e quattro a ogni richiesta per un mese sarebbero 12,4 milioni, circa 0,86 $ oltre la soglia gratuita. Le visite normali non ci arrivano: un file trovato nella cache edge non legge nulla, e un file di indice si legge una volta e poi si conserva.
4. Le operazioni Class A avvengono solo quando il proprietario carica i dati con `scripts/publish-data-r2.mjs`. I dati `2026-12-26c` hanno 14.281 file, e una versione carica solo i file nuovi e cambiati più 256 file di indice: questa ha scritto 5 file e l'indice. Un rilascio senza nulla da condividere scrive circa 14.500 oggetti, molto sotto 1 milione.
5. L'egress di R2 è gratuito, quindi i byte in tabella non costano nulla.
6. I dati `2026-12-26c` pesano 694 MB, di cui 23,7 MB di file nuovi. Il 2026-12-28 il bucket tiene `2026-12-26`, `2026-12-26b` e `2026-12-26c`, tutte con manifest; `2026-12-22` e `2026-12-22b` sono ritirate e i file usati solo da loro sono stati cancellati quel giorno (688 MB). Le versioni tenute usano ancora circa 618 MB in `v/2026-12-22b/`. Contiene anche file che nessun manifest nomina, come i video della guida (circa 36 MB) e file residui di `2026-12-19`, che una pulizia successiva può cancellare. In tutto sono circa 0,85 GB, contro 10 GB gratuiti e il tetto di 3 GB del proprietario (`STORAGE_CAP` nello script di pubblicazione, che tiene le tre versioni più recenti).

## Cosa lo romperebbe

- **Un bucket pubblico, o un URL `r2.dev`.** I lettori andrebbero direttamente su R2, senza il tetto di 100.000 al giorno. Il solo limite sarebbe la quota gratuita Class B, oltre la quale ogni milione di letture costa 0,36 $. Il bucket resta privato e letto solo dal binding della Function.
- **Un piano Workers a pagamento.** Il tetto giornaliero sparisce e le richieste delle Functions si pagano oltre la quota inclusa. Non cambiare piano senza rifare questa pagina.
- **Un dominio personalizzato con prodotti aggiuntivi** (Argo, Load Balancing, un piano di zona a pagamento). Si fatturano a parte.
- **Crescita dei dati.** Più di 10 GB di spazio, o un rilascio che scrive più di 1 milione di oggetti in un mese.
- **Una modifica che rende una visita molto più pesante**, per esempio una chiamata alla Function per ogni tile di un nuovo livello. Rilancia lo spec e aggiorna la tabella. Se una visita supera 300 richieste, servi i JSON piccoli come asset statici di Pages (gratuiti, senza chiamata alla Function) oppure crea chunk più grandi, così una vista richiede meno richieste.

## Cosa fa il proprietario

1. **Controlla l'uso delle Functions.** Dashboard Cloudflare, Workers & Pages, il progetto, Functions Metrics ([doc](https://developers.cloudflare.com/pages/functions/metrics/)). Mostra richieste totali, riuscite e in errore. Un aumento degli errori verso fine giornata UTC indica che il tetto è stato raggiunto.
2. **Controlla R2.** R2 object storage, Overview, il bucket, scheda Metrics ([doc](https://developers.cloudflare.com/r2/platform/metrics-analytics/)). Mostra operazioni e spazio.
3. **Imposta una notifica Usage Based Billing, se l'account lo consente.** Notifications, aggiungi, tipo Billable Usage. L'elenco delle notifiche dice che è inclusa nei piani Professional o superiori e solo per account pay-as-you-go ([elenco notifiche](https://developers.cloudflare.com/notifications/notification-available/), [Usage Based Billing](https://developers.cloudflare.com/billing/usage-based-billing/)). Un account gratuito probabilmente non può usarla. Il proprietario verifica nella dashboard.
4. **Tieni il bucket privato.** Verifica che il Public Development URL (`r2.dev`) del bucket sia spento e che non ci sia alcun dominio personalizzato collegato.

Tutti i numeri sono stati letti su developers.cloudflare.com il 21-12-2026. I conteggi delle richieste vengono dallo spec sopra, sul commit della PR che lo ha aggiunto.
