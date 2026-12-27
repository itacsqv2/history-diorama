import { readdirSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import withCitation from '../src/credits/fixtures/sources-with-citation.json' with { type: 'json' };
import inventory from '../src/credits/inventory.json' with { type: 'json' };

/** Issue #14, AC-15: the credits view and the map's compact attribution line. */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };
const SOURCES_URL = '**/data/sources.json';
const CITATION = 'Bennett et al. (2025), Scientific Data 12, 247, https://doi.org/10.1038/s41597-025-04516-9';
/** In `sources.json` order, by source ID. */
const DATASETS = ['The Cleveland Museum of Art, Open Access: textiles, lace, jewellery and portraits',
  'Cliopatria, Seshat Global History Databank',
  'Wikimedia Commons photos of places and events (thumbnails, authors and licences)',
  'Dutch-Asiatic Shipping (DAS) – Enriched Dataset',
  'GLOBALISE - Places in the Dutch East India Company Archives (1602-1799)',
  'GPlates plate model of Merdith et al. (2021), global coastlines and rotations',
  'GPlates plate model of Müller et al. (2019), global coastlines and rotations',
  'ICS International Chronostratigraphic Chart',
  'Hubble Ultra Deep Field 2004 (heic0406a)',
  'A High-Resolution Dataset of Roads of the Roman Empire: Itiner-e static version 2024',
  'Macrostrat geologic time scale intervals (international eons, eras, periods, epochs, ages)',
  'The Metropolitan Museum of Art, Open Access: clothing, textiles, jewellery and portraits',
  'Natural Earth 1:50m physical vectors (land, lakes, rivers) and 1:110m admin-0 countries',
  'NCEI/WDS Global Significant Earthquake Database',
  'Paleobiology Database, collections of fossil occurrences',
  'Planck 2018 results. VI. Cosmological parameters (Table 2)',
  'Wikidata events, places and people, and labels and sitelinks of the Cliopatria items',
  'Wikidata expeditions with a recorded start and destination',
  'Wikidata coordinates of places of the Dutch-Asiatic Shipping register',
  'Wikidata monasteries with a recorded mother house'];
/** NCEI's requested citation (design 3.2), dated with the snapshot's retrieval date (#52). */
const NOAA_CITATION = new RegExp('^National Geophysical Data Center / World Data Service \\(NGDC/WDS\\): NCEI/WDS Global '
  + 'Significant Earthquake Database\\. NOAA National Centers for Environmental Information\\. doi:10\\.7289/V5TD9V7K '
  + '\\(accessed \\d{4}-\\d{2}-\\d{2}\\)$');
const NOAA_LICENCE = 'https://www.ncei.noaa.gov/sites/default/files/2023-12/NCEI%20PD-10-2-02%20-%20Open%20Data%20Policy%20Signed.pdf';
const FONTS = ['Cormorant Garamond', 'Inter'];
/** The curated ranking signals (#157), from the bundled inventory. */
const SIGNALS = inventory.signals.map((s) => s.title);
/** What the fixture build changed in Cliopatria, in order (issue #34; `era.CHANGES` after the fixture cut). */
const CLIOPATRIA_CHANGES = ['fixture_cut', 'bce_to_astronomical', 'make_valid', 'duplicate_aggregates_dropped', 'label_points', 'rounded', 'clipped_to_eras',
  'tiled', 'simplified'];

/** No serious or critical axe violation, with `target-size` (WCAG 2.2 SC 2.5.8) on, as in timeline.spec.ts. */
async function expectNoSeriousA11yViolations(page: Page, include?: string) {
  let builder = new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } });
  if (include) builder = builder.include(include);
  const { violations } = await builder.analyze();
  const serious = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

function shot(page: Page, info: TestInfo, name: string) {
  return page.screenshot({ path: `test-results/shots/credits-${name}-${info.project.name}.png` });
}

function serveSources(page: Page, doc: unknown) {
  return page.route(SOURCES_URL, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(doc) }));
}

for (const lang of ['en', 'it'] as const) {
  test(`opens from the top bar by keyboard and lists every dataset and font with its licence (${lang})`, async ({ page }, info) => {
    const c = catalogues[lang];
    await page.goto(`/#lang=${lang}`);
    await expectNoSeriousA11yViolations(page, '.topbar');

    const opener = page.getByRole('banner').getByRole('button', { name: c['credits.open'] });
    await opener.focus();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: c['credits.title'] });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('credits-privacy')).toHaveText(c['credits.privacy']);
    await expect(dialog.getByRole('heading', { name: c['credits.data'], level: 3 })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: c['credits.fonts'], level: 3 })).toBeVisible();
    // Each section is a region named by its h3, so the NOAA dataset and the NOAA signal, which share a title,
    // sit under different headings (#157).
    const data = dialog.getByRole('region', { name: c['credits.data'] });
    const fonts = dialog.getByRole('region', { name: c['credits.fonts'] });
    await expect(data.getByRole('heading', { level: 4 })).toHaveText(DATASETS);
    await expect(fonts.getByRole('heading', { level: 4 })).toHaveText(FONTS);
    await expect(dialog.getByRole('heading', { level: 4 })).toHaveCount(DATASETS.length + SIGNALS.length + FONTS.length);

    // Every entry links to its licence and its source; every link is https and opens safely.
    for (const id of ['src:cliopatria', 'src:naturalearth', 'src:wikidata', 'src:noaa-ncei-earthquakes', 'src:macrostrat-intervals',
      'src:ics-chart', 'src:planck-2018-vi', 'src:img-hudf-2004', 'font:cormorant-garamond',
      'font:inter']) {
      await expect(dialog.getByTestId(`credit-${id}`).getByRole('link')).toHaveCount(2);
    }
    await expect(dialog.getByRole('link', { name: 'CC BY 4.0' }).first()).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');
    // External links are https; the one same-origin link is the third-party licences file (#38).
    const software = dialog.getByTestId('credits-software-link');
    await expect(software).toHaveAttribute('href', `/${inventory.software.file}`);
    for (const link of await dialog.getByRole('link').all()) {
      if ((await link.getAttribute('data-testid')) !== 'credits-software-link') {
        await expect(link).toHaveAttribute('href', /^https:\/\//);
      }
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      await expect(link).toHaveAttribute('target', '_blank');
    }
    // The fixture build lists its changes as codes, shown in the interface language (design 3.4, #34).
    const changes = dialog.getByTestId('credit-src:cliopatria').getByTestId('credit-changes');
    await expect(changes.getByRole('listitem')).toHaveText(CLIOPATRIA_CHANGES.map((code) => c[`credits.change.${code}`]));
    await expect(changes).not.toHaveAttribute('lang');
    await expect(dialog.getByTestId('credit-src:naturalearth').getByTestId('credit-changes').getByRole('listitem'))
      .toHaveText([c['credits.change.fixture_cut'], c['credits.change.generalised']]);
    // The Met and Cleveland (#280): CC0, linked to the licence, with the note on the scaled copies and the clothing artifact.
    for (const id of ['src:met-open-access', 'src:cleveland-open-access']) {
      const museum = dialog.getByTestId(`credit-${id}`);
      await expect(museum.getByRole('link', { name: 'CC0 1.0' })).toHaveAttribute('href', 'https://creativecommons.org/publicdomain/zero/1.0/');
      await expect(museum.getByTestId('credit-changes').getByRole('listitem'))
        .toHaveText([c['credits.change.fixture_cut'], c['credits.change.object_images_resized']]);
      await expect(museum.getByTestId('credit-uses').getByRole('listitem')).toHaveText([c['credits.artifact.dress']]);
    }
    await expect(dialog.getByTestId('credit-modified')).toHaveCount(0);
    // Cliopatria (#29) and NOAA NCEI (#52) have a citation; the others have none.
    await expect(dialog.getByTestId('credit-src:naturalearth').getByTestId('credit-citation')).toHaveCount(0);
    await expect(dialog.getByTestId('credit-src:wikidata').getByTestId('credit-citation')).toHaveCount(0);
    await expect(dialog.getByTestId('credit-src:cliopatria').getByTestId('credit-citation')).toHaveText(CITATION);
    // NOAA NCEI earthquakes (#52, AC-15): public domain, linked to NCEI's Open Data Policy, with NCEI's citation
    // and NOAA's no-warranty sentence.
    const noaa = dialog.getByTestId('credit-src:noaa-ncei-earthquakes');
    await expect(noaa.getByTestId('credit-citation')).toHaveText(NOAA_CITATION);
    await expect(noaa.getByRole('link', { name: 'Public domain' })).toHaveAttribute('href', NOAA_LICENCE);
    await expect(noaa).toContainText('NOAA makes no warranty, expressed or implied');
    // DIORAMA re-cases NOAA's place names (#117), so the record says so after the fixture code.
    await expect(noaa.getByTestId('credit-changes').getByRole('listitem')).toHaveText([
      c['credits.change.fixture_cut'], c['credits.change.titles_recased'],
    ]);
    // What each source is used for (#157), in the interface language; NOAA feeds four artifacts.
    const uses = (id: string) => dialog.getByTestId(`credit-${id}`).getByTestId('credit-uses').getByRole('listitem');
    await expect(uses('src:noaa-ncei-earthquakes')).toHaveText(
      ['events', 'details', 'search', 'redirects'].map((a) => c[`credits.artifact.${a}`]));
    await expect(uses('src:naturalearth')).toHaveText([c['credits.artifact.basemap'], c['credits.artifact.regions']]);
    await expect(uses('src:cliopatria')).toHaveText(
      ['borders', 'details', 'search'].map((a) => c[`credits.artifact.${a}`]));
    // The cosmology table (#196): each source is credited for it, the image with the CC BY 4.0 link and the note
    // that it was resized (real data, so no fixture note), the Planck values with the note that their times are derived.
    await expect(uses('src:planck-2018-vi')).toHaveText([c['credits.artifact.cosmos']]);
    await expect(uses('src:img-hudf-2004')).toHaveText([c['credits.artifact.cosmos']]);
    await expect(dialog.getByTestId('credit-src:img-hudf-2004').getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute(
      'href', 'https://creativecommons.org/licenses/by/4.0/');
    await expect(dialog.getByTestId('credit-src:img-hudf-2004').getByTestId('credit-changes').getByRole('listitem')).toHaveText([
      c['credits.change.image_resized']]);
    // The photo thumbnails are scaled copies, and CC BY asks for a change to be said (#211).
    await expect(dialog.getByTestId('credit-src:commons').getByTestId('credit-changes').getByRole('listitem')).toHaveText([
      c['credits.change.fixture_cut'], c['credits.change.photo_resized']]);
    await expect(dialog.getByTestId('credit-src:planck-2018-vi').getByTestId('credit-changes').getByRole('listitem')).toHaveText([
      c['credits.change.cosmic_time_derived']]);
    await expect(uses('src:wikidata')).toHaveCount(9);
    await expect(uses('src:wikidata').last()).toHaveText(c['credits.note.wikipediaRevisions']);
    await expect(dialog.getByTestId('credit-uses').first()).not.toHaveAttribute('lang');
    // The curated ranking signals (#157): each with its licence, its page and what it changes, in the interface language.
    const signals = dialog.getByRole('region', { name: c['credits.signals'] });
    await expect(signals).toHaveAttribute('data-testid', 'credits-signals');
    await expect(signals.getByRole('heading', { name: c['credits.signals'], level: 3 })).toBeVisible();
    // The same NOAA title under two headings: Data for the source, Ranking signals for the signal.
    const noaaTitle = 'NCEI/WDS Global Significant Earthquake Database';
    await expect(data.getByRole('heading', { name: noaaTitle, level: 4 })).toHaveCount(1);
    await expect(signals.getByRole('heading', { name: noaaTitle, level: 4 })).toHaveCount(1);
    await expect(signals.getByText(c['credits.signalsIntro'], { exact: true })).toBeVisible();
    await expect(signals.getByRole('heading', { level: 4 })).toHaveText(SIGNALS);
    for (const s of inventory.signals) {
      const entry = signals.getByTestId(`credit-signal:${s.id}`);
      await expect(entry.getByRole('link')).toHaveCount(2);
      await expect(entry.getByRole('link', { name: s.url })).toHaveAttribute('href', s.url);
      await expect(entry.getByTestId('credit-how')).toHaveText(c[`credits.signal.${s.id}`]);
      await expect(entry.getByText(c['credits.via'], { exact: true })).toBeVisible();
      await expect(entry.getByText(s.viaName, { exact: true })).toHaveAttribute('lang', 'en');
      await expect(entry.getByTestId('credit-uses')).toHaveCount(0);
    }
    await expect(signals.getByTestId('credit-signal:P1435').getByRole('link', { name: 'CC0 1.0' })).toBeVisible();
    // The fixtures hold no OpenStreetMap data (#61), so their `sources.json` has no `src:osm-protomaps` and the
    // credits list no OpenStreetMap source; the map credits it only while the reference shows.
    await expect(dialog.getByTestId('credit-src:osm-protomaps')).toHaveCount(0);
    await expect(dialog).not.toContainText('OpenStreetMap');
    // Source text is never translated and is marked as English (WCAG 3.1.2).
    await expect(dialog.getByRole('heading', { name: 'Inter', level: 4, exact: true })).toHaveAttribute('lang', 'en');

    await expectNoSeriousA11yViolations(page, '[data-testid="credits"]');
    await shot(page, info, lang);
    await changes.scrollIntoViewIfNeeded();
    await shot(page, info, `${lang}-changes`);
    await noaa.scrollIntoViewIfNeeded();
    await shot(page, info, `${lang}-noaa`);
    // The Paleobiology Database entry (CC0) and the one that says what DIORAMA changed in it (#202).
    const pbdb = dialog.getByTestId('credit-src:pbdb');
    await expect(pbdb.getByTestId('credit-changes').getByRole('listitem')).toHaveText([
      c['credits.change.fixture_cut'], c['credits.change.occurrences_binned'], c['credits.change.first_appearance_derived']]);
    await pbdb.scrollIntoViewIfNeeded();
    await shot(page, info, `${lang}-pbdb`);
    await signals.scrollIntoViewIfNeeded();
    await shot(page, info, `${lang}-signals`);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test(`links to the third-party software licences, which open as text (#38) (${lang})`, async ({ page }, info) => {
    const c = catalogues[lang];
    await page.goto(`/#lang=${lang}`);
    await page.getByTestId('credits-open').click();
    const dialog = page.getByRole('dialog', { name: c['credits.title'] });
    await expect(dialog.getByRole('heading', { name: c['credits.software'], level: 3 })).toBeVisible();
    await expect(dialog.getByText(c['credits.softwareIntro'], { exact: true })).toBeVisible();
    const link = dialog.getByRole('link', { name: c['credits.softwareLink'] });
    await expect(link).toHaveAttribute('href', `/${inventory.software.file}`);
    await link.scrollIntoViewIfNeeded();
    await expect(link).toBeInViewport();
    await expectNoSeriousA11yViolations(page, '[data-testid="credits"]');
    await shot(page, info, `software-${lang}`);

    const [notices] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await notices.waitForLoadState();
    expect(new URL(notices.url()).pathname).toBe(`/${inventory.software.file}`);
    const text = await notices.locator('body').innerText();
    expect(text).toMatch(/^DIORAMA: third-party software/);
    for (const name of ['maplibre-gl', 'pmtiles', 'react', 'react-dom', 'd3-zoom', 'earcut']) {
      expect(text, name).toMatch(new RegExp(`^${name} \\d+\\.\\d+\\.\\d+$`, 'm'));
    }
    await notices.close();
  });

  test(`shows the citation when sources.json has one (#29) (${lang})`, async ({ page }, info) => {
    const c = catalogues[lang];
    await serveSources(page, withCitation);
    await page.goto(`/#lang=${lang}`);
    await page.getByTestId('credits-open').click();
    const dialog = page.getByRole('dialog', { name: c['credits.title'] });
    const cited = dialog.getByTestId('credit-src:cliopatria');
    await expect(cited.getByTestId('credit-citation')).toHaveText(CITATION);
    await expect(cited.getByText(c['credits.citation'], { exact: true })).toBeVisible();
    await expect(dialog.getByTestId('credit-citation')).toHaveCount(1);
    await shot(page, info, `${lang}-citation`);

    await dialog.getByRole('button', { name: c['credits.close'] }).click();
    await expect(dialog).toBeHidden();
  });
}

test('a record without known change codes falls back to its legacy English note (#34)', async ({ page }) => {
  const [clio, ...rest] = withCitation.records;
  const legacy = { ...clio, changes: ['reprojected'], modified: 'Legacy note in English' };
  await serveSources(page, { ...withCitation, records: [legacy, ...rest] });
  await page.goto('/#t=1500&lang=it');
  await page.getByTestId('credits-open').click();
  const entry = page.getByRole('dialog', { name: it['credits.title'] }).getByTestId('credit-src:cliopatria');
  await expect(entry.getByTestId('credit-modified')).toHaveText('Legacy note in English');
  await expect(entry.getByTestId('credit-modified')).toHaveAttribute('lang', 'en');
  await expect(entry.getByTestId('credit-changes')).toHaveCount(0);
});

test('the compact attribution line names Cliopatria and opens the credits', async ({ page }, info) => {
  await page.goto('/#t=1500&lang=en');
  const line = page.getByTestId('map-attribution');
  await expect(line).toBeVisible();
  await expect(line).toContainText('Cliopatria (CC BY 4.0)');
  await expect(line).toContainText('NOAA NCEI'); // #157, D3
  await expectNoSeriousA11yViolations(page, '[data-testid="map-attribution"]');
  await shot(page, info, 'attribution-en');
  await line.getByRole('button', { name: en['credits.open'] }).click();
  await expect(page.getByRole('dialog', { name: en['credits.title'] })).toBeVisible();
});

test('source text renders as text, never as HTML', async ({ page }) => {
  const markup = '<img src=x data-injected=1> <b>bold</b>';
  const doc = { ...withCitation, records: withCitation.records.map((r) => ({ ...r, attribution: markup, citation: markup })) };
  await serveSources(page, doc);
  await page.goto('/#t=1500&lang=en');
  await page.getByTestId('credits-open').click();
  const dialog = page.getByRole('dialog', { name: en['credits.title'] });
  await expect(dialog.getByText(markup, { exact: true }).first()).toBeVisible();
  await expect(dialog.locator('img, b, [data-injected]')).toHaveCount(0);
});

test('when sources.json cannot load, the fonts stay listed and Retry loads the data credits', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(SOURCES_URL, (route) => route.abort());
  await page.goto('/#t=1500&lang=it');
  await page.getByTestId('credits-open').click();
  const dialog = page.getByRole('dialog', { name: it['credits.title'] });

  await expect(dialog.getByRole('alert')).toContainText(it['credits.error']);
  await expect(dialog.getByRole('heading', { name: 'Inter', level: 4, exact: true })).toBeVisible();
  // The ranking signals come from the bundled inventory too, so they stay listed (#157).
  await expect(dialog.getByTestId('credits-signals').getByRole('heading', { level: 4 })).toHaveText(SIGNALS);
  await expect(dialog.getByRole('heading', { name: DATASETS[0], level: 4 })).toHaveCount(0);
  await shot(page, info, 'it-load-failed');

  await page.unrouteAll();
  await dialog.getByRole('button', { name: it['credits.retry'] }).click();
  await expect(dialog.getByRole('heading', { name: DATASETS[0], level: 4 })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('reopening the credits after a failed load starts again from loading', async ({ page }) => {
  await page.route(SOURCES_URL, (route) => route.abort());
  await page.goto('/#t=1500&lang=en');
  const opener = page.getByTestId('credits-open');
  await opener.click();
  const dialog = page.getByRole('dialog', { name: en['credits.title'] });
  await expect(dialog.getByRole('alert')).toContainText(en['credits.error']);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Hold the next request, so the state between reopening and the answer is observable.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.unrouteAll();
  await page.route(SOURCES_URL, async (route) => {
    await held;
    await route.continue();
  });
  await opener.click();
  await expect(dialog.getByRole('status')).toHaveText(en['credits.loading']);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  release();
  await expect(dialog.getByRole('heading', { name: DATASETS[0], level: 4 })).toBeVisible();
  await expect(dialog.getByRole('status')).toHaveCount(0);
});

/** Glob on a file name, `*` matching any run of characters (inventory font patterns). */
function matchesName(name: string, pattern: string): boolean {
  const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(name);
}

test('every font file in the build matches a shipped font of the inventory (AC-15)', async () => {
  const info = test.info();
  test.skip(info.project.name !== 'desktop', 'checks the build output once');
  const patterns = inventory.fonts.filter((f) => f.status === 'shipped').flatMap((f) => f.files);
  expect(matchesName('inter-latin-400-normal-AbC123.woff2', 'inter-*.woff2')).toBe(true);
  expect(matchesName('roboto-latin-400-normal-AbC123.woff2', 'inter-*.woff2')).toBe(false);
  // Playwright's web server built app/dist before the tests started (playwright.config.ts).
  const fonts = readdirSync('app/dist/assets').filter((f) => /\.(woff2?|ttf|otf)$/.test(f));
  expect(fonts.length).toBeGreaterThan(0);
  expect(fonts.filter((f) => !patterns.some((p) => matchesName(f, p)))).toEqual([]);
});
