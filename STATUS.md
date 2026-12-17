# Stato del progetto

Pagina viva. Il coordinatore la aggiorna a ogni cambio di stato. Le prove di ogni merge stanno nelle PR e nei commenti delle issue.

**Aggiornato:** 2026-12-17 · **main:** `49f96ef`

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
| **M3 Meanwhile, search, trust** | **In chiusura.** Resta solo la verifica completa di chiusura (#159, PR #188). Stima: stasera. |
| M4 Enrichment | Aperta, 12 issue (entrate #158 modalità confronto e #161). Parte dopo la chiusura di M3. |
| M5, M6 | Vuote. |

## M3: percorso di chiusura

Un job pesante alla volta, perché la macchina ha poca RAM. L'ordine è questo:

| # | Lavoro | PR | Chi | Stato |
|---|---|---|---|---|
| 1 | Engine: uno slot di query per pannello mappa (#158, parte 1) | #176 | Sonnet | **Mergiata** il 2026-12-17 (`9f8a589`). Vitest 1819, e2e desktop 84 e mobile 83 verdi |
| 2 | Filtro "Solo verificati" (#156) | #180 | Sonnet | **Mergiata** il 2026-12-17 (`c3e6065`). Vitest 1845, e2e desktop 105 e mobile 105 verdi, screenshot visti dal coordinatore |
| 3 | Report di bilanciamento sulle viste sonda (#153) | #182 | Sonnet | **Mergiata** il 2026-12-17 (`fef133c`). pytest 1170 (un file alla volta per la memoria), Vitest 1852, e2e smoke verdi |
| 4 | Indagine sul calo GPU "across 1500" (#147) | #187 | Sonnet | **Mergiata** (`95dd0cd`). Il gradino da 41 a 62 ms viene da `EventLayer.keepOnTop`: a ogni cambio di era sposta un layer e causa un secondo render |
| 5 | Fix: un solo render al cambio di era (#186) | #189 | Coordinatore | **Mergiata** (`49f96ef`). Across 1500 da 63 a 49 ms (mediana di 5 run, limite 74.4). Baseline invariata |
| 6 | Modalità confronto, parte 2 (#158) | — | — | **Spostata in M4:** due mappe non stanno nei limiti GPU attuali |
| 7 | Chiusura M3 (#159): verifica completa, passo di ricerca nel journey, tabella dei criteri di accettazione | #188 | Sonnet + Coordinatore | **In corso:** verifica completa (fixture e full build). Passo di ricerca e tabella dei criteri già pronti |

## Decisioni da owner

Il coordinatore le prende con la delega dell'owner. Ognuna ha un commento sulla issue.

| Tema | Decisione | Data |
|---|---|---|
| D2, data della polity nella ricerca (#155) | Resta la versione già in main. La variante "tieni se mostrata" va in M4. | 2026-12-17 |
| Formule di licenza O1–O3 (#157) | Confermate le formule prudenti già in main. | 2026-12-17 |
| Verifica ridotta per PR, completa a fine milestone | Confermata (era già decisa il 2026-12-12). | 2026-12-17 |
| Baseline GPU AC-14 (#147) | Nessuna ribaselinatura: il fix #189 riporta across 1500 a 49 ms, sotto il limite. | 2026-12-17 |
| #161 (etichetta del report italianTitles) | Spostata in M4: non blocca la chiusura. | 2026-12-17 |
| Release dati con licenze non verificate (Cliopatria, GVP, OSM/ODbL) | Restano ferme finché ogni licenza non è verificata. | 2026-12-17 |

## Cosa resta all'owner

- Il test su un telefono vero: serve una persona fisica.

## Debiti noti

- Il drag su desktop-gpu legge 40–57 ms contro una baseline di 22, ed è rumoroso. Registrato in TESTING.md, non spiegato. Si rivede se fallisce nella verifica completa.
- Spazio dati quasi esaurito: `public/data` occupa 74.44 MB su un tetto di 80 MB, con circa 1.2 MB di margine per gli eventi. Va deciso prima della prossima release dati.
- I titoli dei segnali (P1343, P1435) appaiono solo in inglese nell'interfaccia italiana.
