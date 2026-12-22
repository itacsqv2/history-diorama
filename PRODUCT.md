# DIORAMA — product spec

<!--
Requirement IDs use the format PRD-<AREA>-<NN>. Tasks reference them under
"Requirements". Keep IDs stable once a story ships; never renumber or reuse.
-->

## Problem statement

People learn history as separate lists: one country, one century, one subject at a time. They rarely see where things happened, what changed around a place over time, or what the rest of the world was doing at the same moment. Existing historical map tools either show one map per date with every border drawn as certain, or a timeline without geography. None lets a curious reader move freely through space and time and see how places, borders, people, and ideas relate.

DIORAMA is for the curious general public, students, and teachers who want to understand history intuitively through space, time, and simultaneity.

## Solution

A public, static web application that works like a world map with time as a fourth dimension.

- A full-screen map is the primary interface. A timeline is always visible at the bottom and is the main way to move through time.
- Historical borders, cities, and events change with the selected date, drawn from real, licensed datasets.
- Two independent zooms: zooming the map changes geographic detail; zooming the timeline changes temporal detail. Neither moves the other.
- Two simultaneous views of events: what is happening here, and meanwhile around the world.
- Every claim shows its source, its date precision, and how certain it is.
- The time axis spans the whole history of the universe. Each era gets a renderer that fits it: cosmological before Earth exists, geological and paleogeographic for deep time, political and cultural cartography for human history.

It is not an encyclopedia, a dashboard, or a set of article cards.

## User stories

### Map and time navigation (NAV)

- **PRD-NAV-01** As a reader, I see a world map filling most of the screen and a timeline at the bottom when I open DIORAMA.
  - Map area is at least 75% of the viewport on desktop (1440x900) and at least 60% on mobile (390x844) with panels collapsed.
- **PRD-NAV-02** As a reader, I can pan and zoom the map without changing the selected date or time window.
- **PRD-NAV-03** As a reader, I can change the date, scrub, play, or zoom the timeline without moving the map.
- **PRD-NAV-04** As a reader, I can see the selected date or epoch in a clear indicator, with the right unit for the scale (billions of years, millions of years, BCE/CE years, months, days).
- **PRD-NAV-05** As a reader, I can zoom the timeline from billions of years down to years, and to months and days where sources support it.
- **PRD-NAV-06** As a reader, I can share the current view by URL: date, time window, map center, zoom, projection, layers, and selected item. Opening the URL restores the same view.
- **PRD-NAV-07** As a reader, I can switch between a globe and a flat map.
- **PRD-NAV-08** As a reader, I can enter full-screen mode.

### Historical geography (GEO)

- **PRD-GEO-01** As a reader, I see polities (states, empires, civilizations) for the selected date as polygons from real datasets.
- **PRD-GEO-02** As a reader, I see borders update as soon as the date crosses a documented change. Borders switch from one documented state to the next; no intermediate or animated shape is ever drawn.
- **PRD-GEO-03** As a reader, I can tell administered, claimed, contested, approximate, and unknown territory apart.
- **PRD-GEO-04** As a reader, I can tell "no data" from "no polity". An area without data is never drawn as uninhabited. (Until a source distinguishes the two, both appear as one "not recorded in the sources" state; see design section 5.)
- **PRD-GEO-05** As a reader, I can select a polity and see its name, validity dates, source, and related events and places.
- **PRD-GEO-06** As a reader, I can turn layers on and off: borders, cities and settlements, events, and, as data arrives, cultural regions, trade routes, migrations, explorations, infrastructure, natural phenomena, species distribution, and paleogeography.
- **PRD-GEO-07** As a reader, I see more geometry and label detail as I zoom in (continent, polity, region, city, single place).

### Events and semantic zoom (EVT)

- **PRD-EVT-01** As a reader, I see geolocated markers for the most relevant events in view at the selected time.
- **PRD-EVT-02** As a reader, I see more and more local events as I zoom the map in, and coarser, more global events as I zoom out.
- **PRD-EVT-03** As a reader, I see events at a granularity matching the timeline zoom: eras and centuries when zoomed out, years and days when zoomed in.
- **PRD-EVT-04** As a reader, I see dense areas as clusters that never exceed a fixed visual density.
- **PRD-EVT-05** As a reader, I can open an event and read its title, description, date with precision and uncertainty, place, people and polities involved, related events, sources, and media with licenses.
- **PRD-EVT-06** As a reader, I can select a place (for example Santa Maria delle Grazie, Milan) and see its history, works made there, people involved, and sources.

### Meanwhile, around the world (MWA)

- **PRD-MWA-01** As a reader, I always see a panel "What is happening here" listing relevant events in the area I am viewing for the current time window.
- **PRD-MWA-02** As a reader, I always see a panel "Meanwhile, around the world" listing relevant contemporaneous events outside the area I am viewing.
- **PRD-MWA-03** Events in both panels cover many domains: politics, war, science, philosophy, religion, art, economy, medicine, technology, environment, and social history.
- **PRD-MWA-04** The global panel follows written, measurable balance rules across world regions and domains (see Constraints).
- **PRD-MWA-05** As a reader, I can click a global event and fly to its location while keeping the selected time.
- **PRD-MWA-06** As a reader, I can compare two or more areas side by side at the same date, in sync.

### Search (SRC)

- **PRD-SRC-01** As a reader, I can search by place, date, event, polity, and person, and jump to the result in space and time.
- **PRD-SRC-02** Search works offline from static indexes, with no server.

### Sources and trust (TRU)

- **PRD-TRU-01** As a reader, I can see the sources of every event, place, person, and geometry within two interactions.
- **PRD-TRU-02** As a reader, I can see date precision and uncertainty for every dated item.
- **PRD-TRU-03** As a reader, I can see the license and attribution for every dataset and media asset in an attributions view.
- **PRD-TRU-04** Every item has an editorial verification status. Unverified items are visibly marked or hidden.

### Deep time (DTM)

- **PRD-DTM-01** Before Earth formed (about 4.54 billion years ago), DIORAMA shows a cosmological view with no terrestrial map or coordinates.
- **PRD-DTM-02** For early Earth and geological time, DIORAMA shows geological formation and reconstructed paleogeography where real reconstructions exist.
- **PRD-DTM-03** For prehistory, DIORAMA shows paleogeography, biological evolution, and migrations from real data.
- **PRD-DTM-04** All eras share one timeline and one time model; only the renderer changes.

### Platform (PLT)

- **PRD-PLT-01** DIORAMA is smooth and usable on desktop and mobile browsers that support WebGL2.
- **PRD-PLT-02** DIORAMA is a static site with no runtime backend, LLM, or paid API.
- **PRD-PLT-03** The browser never loads the full dataset at once; it loads data for the visible area and time range.
- **PRD-PLT-04** DIORAMA meets WCAG 2.2 AA for controls, panels, and text, and the timeline is keyboard operable.
- **PRD-PLT-05** DIORAMA is ready for real publication: performance budgets met, licenses and attributions complete, security headers defined, SEO metadata, and a reproducible build.

### Languages (I18N)

- **PRD-I18N-01** As a reader, I can use the whole interface in Italian or English. I switch language from the interface. The choice is part of the shared URL. On first visit the language follows the browser (`navigator.language`): Italian for `it*`, English otherwise.
- **PRD-I18N-02** As a reader, event, place, person and polity titles and descriptions appear in my language when the source has a label in that language. Otherwise they appear in English, or else in another language the source has, with a visible marker naming that language, so I know the text is a fallback, not a translation. Items are never hidden for lacking an Italian or English label.
- **PRD-I18N-03** As a reader, polity names on the map use my language when the source has a label in that language, and otherwise use the source name. English polity names are the source names.
- **PRD-I18N-04** As a reader, dates, numbers, eras (BCE/CE, a.C./d.C.) and deep-time units (Ma, Ga, "milioni di anni fa") follow my language's conventions.

## Primary journey (acceptance reference)

1. Open DIORAMA; see the world.
2. Select the year 1500. See polities and major civilizations of the time, and major world events spread geographically.
3. Zoom to Europe. More detailed European events appear.
4. Zoom to Italy. Regional states, cities, people, and local events appear.
5. Zoom to Milan. Historical places and political, artistic, and cultural events appear.
6. Select Santa Maria delle Grazie. Read its history, the works made there, the people involved, and the sources.
7. Move the timeline from 1450 to 1550 without moving the map. See the city and its political, cultural, and social context change, within the limits of the data.
8. At any moment, see what was happening elsewhere in the world.

## Constraints

- **Real data only.** No invented borders, coordinates, events, or sources. LLMs may help acquire and classify data at build time; they are never a source of historical truth and never run at runtime.
- **Licenses.** Every dataset and media asset must have a known license compatible with public, non-commercial publication, and attribution must be shown. Share-alike and copyleft sources are used only where their obligations can be met.
- **Relevance is not popularity.** Event ranking must not rely on Wikipedia page views or a single popularity signal.
- **Global balance.** The "Meanwhile" panel and default world view follow written, measurable quotas per world region and domain, with a report generated by the data pipeline.
- **Time model.** JavaScript `Date` is not the universal time representation. One model covers cosmological, geological, BCE, and CE dates with explicit precision.
- **Cost.** Static hosting with minimal running cost. No paid service is activated without approval. No public deployment without approval.
- **Performance.** Initial load and interaction budgets are defined in the design and enforced in the local verify gate.
- **No hosted CI.** Quality gates run locally (`npm run verify`, see `AGENTS.md`).

## Implementation decisions

<!-- Filled as work proceeds. -->

## Technical decisions

See `docs/diorama/design.md` (proposed design) and `ARCHITECTURE.md` (the system as built).

## Testing decisions

See `TESTING.md`. The spatiotemporal engine has its own test suite with fixed fixtures. The primary journey is an end-to-end Playwright scenario with screenshots at each step.

## Out of scope

- User accounts, comments, or user-generated content.
- Editing data in the browser.
- Runtime AI features, chat, or generated narration.
- Native mobile apps.
- Commercial licensing of the data.
- Interpolated or animated border shapes between documented states.

## Further notes

### Technical open questions

Tracked in `docs/diorama/design.md`, section 5.

### Notes for later

- Languages beyond Italian and English, after M6.

## Changelog

- 2026-12-09: Initial spec from the project brief.
- 2026-12-09: PRD-GEO-02 drops the border crossfade (measured cost, see design 3.6); PRD-GEO-04 notes the single "not recorded" state until a source distinguishes the two.
- 2026-12-09: Added PRD-I18N-01 to 04 (Italian and English) at the owner's request; replaces the "localization after M3" note.
