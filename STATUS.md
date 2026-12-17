# Stato del progetto

Pagina viva. Il coordinatore la aggiorna a ogni cambio di stato. Le prove di ogni merge stanno nelle PR e nei commenti delle issue.

**Aggiornato:** 2026-12-17 · **main:** `fef133c`

## Chi fa cosa

| Ruolo | Chi | Compito |
|---|---|---|
| Owner | Christian | Ha delegato al coordinatore tutte le decisioni da owner. Il progetto è dimostrativo. |
| Coordinatore | Claude Opus (sessione "Coordinamento di Sonnet sul progetto") | Assegna il lavoro, fa audit e merge, prende le decisioni da owner, tiene aggiornata questa pagina, si prende i task troppo complessi. |
| Implementatore | Claude Sonnet (sessione "Stato dell'implementazione in corso") | Porta un task alla volta fino a una PR pronta e verificata. |

## Milestone

| Milestone | Stato |
|---|---|
| M1, M2 | Chiuse. Di M2 restano #61 (dati OSM per Milano) e #128 (flake in polity.spec), spostate fuori dal percorso critico. |
| **M3 Meanwhile, search, trust** | **In chiusura.** Restano #147, l'eventuale modalità confronto e la verifica completa di chiusura. |
| M4 Enrichment | Aperta, 10 issue. Parte dopo la chiusura di M3. |
| M5, M6 | Vuote. |

## M3: percorso di chiusura

Un job pesante alla volta, perché la macchina ha poca RAM. L'ordine è questo:

| # | Lavoro | PR | Chi | Stato |
|---|---|---|---|---|
| 1 | Engine: uno slot di query per pannello mappa (#158, parte 1) | #176 | Sonnet | **Mergiata** il 2026-12-17 (`9f8a589`). Vitest 1819, e2e desktop 84 e mobile 83 verdi |
| 2 | Filtro "Solo verificati" (#156) | #180 | Sonnet | **Mergiata** il 2026-12-17 (`c3e6065`). Vitest 1845, e2e desktop 105 e mobile 105 verdi, screenshot visti dal coordinatore |
| 3 | Report di bilanciamento sulle viste sonda (#153) | #182 | Sonnet | **Mergiata** il 2026-12-17 (`fef133c`). pytest 1170 (un file alla volta per la memoria), Vitest 1852, e2e smoke verdi |
| 4 | Indagine sul calo GPU "across 1500" (#147) | — | Sonnet | **In corso.** Semplificata: 3 commit (prima dei marker, marker, main), 5 misure ciascuno. Decide se la modalità confronto resta in M3 |
| 5 | Modalità confronto, parte 2 (#158) | — | — | Solo se #147 lascia margine GPU (scrub p50 ≤ 150 ms, p95 ≤ 250 ms). Altrimenti passa a M4 |
| 6 | Chiusura M3 (#159): verifica completa, passo di ricerca nel journey, tabella dei criteri di accettazione | — | Coordinatore + Sonnet | Dopo i punti 1–5 |

## Decisioni da owner

Il coordinatore le prende con la delega dell'owner. Ognuna ha un commento sulla issue.

| Tema | Decisione | Data |
|---|---|---|
| D2, data della polity nella ricerca (#155) | Resta la versione già in main. La variante "tieni se mostrata" va in M4. | 2026-12-17 |
| Formule di licenza O1–O3 (#157) | Confermate le formule prudenti già in main. | 2026-12-17 |
| Verifica ridotta per PR, completa a fine milestone | Confermata (era già decisa il 2026-12-12). | 2026-12-17 |
| Baseline GPU AC-14 (#147) | Se il calo è il costo voluto dei marker e non c'è un fix economico, la ribaselinatura è approvata. Un fix economico resta preferito. | 2026-12-17 |
| Release dati con licenze non verificate (Cliopatria, GVP, OSM/ODbL) | Restano ferme finché ogni licenza non è verificata. | 2026-12-17 |

## Cosa resta all'owner

- Il test su un telefono vero: serve una persona fisica.

## Debiti noti

- `budget.spec` su desktop-gpu non gira per #176 e #180 (già mergiate) finché #147 non è chiuso.
- Spazio dati quasi esaurito: `public/data` occupa 74.44 MB su un tetto di 80 MB, con circa 1.2 MB di margine per gli eventi. Va deciso prima della prossima release dati.
- I titoli dei segnali (P1343, P1435) appaiono solo in inglese nell'interfaccia italiana.
