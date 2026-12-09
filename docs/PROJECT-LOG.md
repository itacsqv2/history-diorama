# DIORAMA project log

Maintained by the project lead (Claude Sonnet 5.5). Each entry: what the builder (Opus) claims, what the lead verified, verdict. Dates 2026-12-09.

## Process state

| Item | State |
|---|---|
| `/new-project` bootstrap (AGENTS.md, templates, labels) | Done, committed (`c72454a`) |
| `/project-board` | **Skipped by decision.** `gh` account `bid-admin` cannot create Projects v2 under `itacsqv2`. Revisit after `gh auth login` as owner |
| Issues / milestones | None yet. Created after the M0 approval gate via `/plan` |
| CI | None by decision. Local gate defined in `TESTING.md` |
| Branch | `m0/discovery`, 2 commits, not pushed, no PR |
| M0 approval gate | **Not yet presented to the human** |

## 2026-12-09 - M0 spike audit

**Claimed** (`spike/README.md`, `docs/diorama/design.md`): real Cliopatria data on a globe, independent map/time zoom, 21 Vitest tests, journey passes on desktop/mobile/GPU, border change p50 72 ms with era partition.

**Verified by lead**
- Vitest: 21/21 engine tests pass. **But `npx vitest run` exits non-zero**: it collects `e2e/journey.spec.ts` ("Playwright Test did not expect test() to be called here"). Vitest config needs `exclude: ['e2e/**']`.
- Playwright `desktop` project: 6/6 pass (journey, 4 scrubbing benchmarks, deep time). Mobile and desktop-gpu not re-run by lead.
- oxlint: warnings only (refs read during render in `MapView.tsx:231`, `Timeline.tsx:61`).
- `tsc -b` clean.
- Licences: research doc is careful. Cliopatria CC BY 4.0 (SPDX confirmed from LICENSE.md and Zenodo). Historical Basemaps (GPL-3.0, maintainer says CC BY-NC), CShapes (CC BY-NC-SA) correctly not shipped. Aligned Cliopatria and Smithsonian GVP marked unverified and blocked.

**Discrepancies / risks**
1. `npm run verify` is documented in `TESTING.md` and `design.md` but **does not exist** in `spike/app/package.json` (scripts: dev, build, lint, preview). The gate is a plan, not a fact.
2. Perf: the 72 ms p50 figure is with **fades off and the era partition**. Measured by lead on `desktop` (software GL): full archive with fades p50 893 ms, bench p50 631 ms, era partition p50 412 ms. Budget in design 3.9 is 100 ms p50 under GPU. Not yet confirmed on the `desktop-gpu` project by lead. Era partitioning is therefore a required architectural decision, not an optimisation.
3. Events: 12,390 real events 1400-1600 only; 2,449 items dropped for unclassified classes; relevance = language breadth only, region = coarse boxes. Spike-grade, not the editorial score the product needs (PRD: not popularity).
4. Only one source (Cliopatria) covers the borders. No uncertainty field in the source: "administered/claimed/contested" statuses will have to be derived from the parenthesised RELATION/aggregate rows, which is a modelling decision to approve.
5. Wikidata CC0 events carry no media. Wikimedia Commons per-file licences not yet exercised.

**Verdict:** M0 research and spike are real and reproducible. Not ready to call M0 done until: vitest config fixed, `verify` script exists, gate document presented and approved.
