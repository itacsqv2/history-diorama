import { expect, test, type Page } from '@playwright/test';
import { shardKey } from '@diorama/schema';

/**
 * A link pasted while the URL writer is due (#57, AC-25 watch item). Setting `location.hash` changes the
 * URL at once, but `hashchange` is a task queued behind it. A busy main thread can run the writer's
 * 150 ms timer between the two; Chrome did so in the AC-25 test under load. This test forces that order
 * with a long task, as a slow device rendering the map would, and checks that the pasted link still wins.
 * A 6x CPU throttle alone did not reproduce it in 5 runs, so it is not used.
 */

const BASILICA = 'wd:Q12512#P571';
const SMG = 'wd:Q244952#P571';
const ENCODED = (id: string) => id.replace('#', '%23');

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the ordering is the same on every project; desktop proves it');
});

async function selOf(page: Page): Promise<string | null> {
  const hash = await page.evaluate(() => window.location.hash);
  for (const part of hash.replace(/^#/, '').split('&')) if (part.startsWith('sel=')) return part.slice(4);
  return null;
}

test('a link pasted while the writer is due opens the pasted event, and the URL keeps it', async ({ page, context }) => {
  // Hold the first event's shard, so the page is armed before the first selection lands.
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let held!: () => void;
  const holding = new Promise<void>((r) => (held = r));
  await context.route(`**/data/details/${shardKey(BASILICA)}.json`, async (route) => {
    held();
    await released;
    await route.fallback();
  });
  await page.goto(`/#t=1506&s=200&lang=en&sel=${ENCODED(BASILICA)}`);
  await holding;
  await expect(page.getByTestId('event')).toBeAttached(); // the panel chunk is in (the panel is still closed); only the shard waits

  // When the first title commits, its `sel` is queued with the writer (due in 150 ms). 100 ms later the
  // reader pastes a link to another event; a long task from 20 ms to 320 ms makes both the paste and
  // the writer's timer due before the paste's `hashchange` can run.
  await page.evaluate(
    ({ next }) => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-testid="event-title"]')?.textContent !== "St. Peter's Basilica") return;
        observer.disconnect();
        setTimeout(() => (window.location.hash = next), 100);
        setTimeout(() => {
          const end = performance.now() + 300;
          while (performance.now() < end);
        }, 20);
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    },
    { next: `#t=1506&s=200&lang=en&sel=${ENCODED(SMG)}` },
  );
  release();

  await expect(page.getByTestId('event-title')).toHaveText('Santa Maria delle Grazie');
  // The URL ends on the pasted event, once the writer has written it, and keeps it past the next write.
  await expect.poll(() => selOf(page)).toBe(ENCODED(SMG));
  await page.waitForTimeout(400); // past the 150 ms writer, as `settle` in event-detail.spec.ts
  expect(await selOf(page)).toBe(ENCODED(SMG));
});
