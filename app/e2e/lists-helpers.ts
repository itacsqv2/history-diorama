import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** The "here" and "meanwhile" lists in the browser (#154): shared by `lists.spec.ts` and journey step 7. */

export interface ShownRow {
  id: string;
  region: string;
  domain: string;
}

/** A row as the worker sent it: with its point, which the page does not print. */
export interface WireRow extends ShownRow {
  lon: number;
  lat: number;
}

export type Area = { kind: 'region'; region: string } | { kind: 'view' } | null;

/** Opens the panel from its handle, if it is closed. */
export async function openPanel(page: Page): Promise<void> {
  const toggle = page.getByTestId('panel-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/** The rows a list shows, in order, from the page. */
export function shownRows(page: Page, name: 'here' | 'meanwhile'): Promise<ShownRow[]> {
  return page.getByTestId(`list-${name}`).getByTestId('list-row').evaluateAll((els) =>
    els.map((el) => ({ id: el.getAttribute('data-id') ?? '', region: el.getAttribute('data-region') ?? '', domain: el.getAttribute('data-domain') ?? '' })),
  );
}

/** Waits until both lists show rows. */
export async function listsFilled(page: Page): Promise<void> {
  await expect(page.getByTestId('list-here').getByTestId('list-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('list-meanwhile').getByTestId('list-row').first()).toBeVisible({ timeout: 30_000 });
}

/** The lists of the last reply the page accepted, with each row's point (`window.__engine`). */
export function replyLists(page: Page): Promise<{ area: Area; region: string | null; here: WireRow[]; meanwhile: WireRow[] }> {
  return page.evaluate(() => {
    const reply = (window as unknown as { __engine?: { reply: { area: unknown; query: { region?: string | null }; here: unknown[]; meanwhile: unknown[] } | null } }).__engine?.reply;
    if (!reply) throw new Error('no reply yet');
    return { area: reply.area, region: reply.query.region ?? null, here: reply.here, meanwhile: reply.meanwhile } as never;
  });
}

/** True when the point is on the canvas and, on the globe, on the side facing the camera. */
export function onScreen(page: Page, lon: number, lat: number): Promise<boolean> {
  return page.evaluate(([x0, y0]) => {
    const map = window.__map as unknown as {
      project(p: [number, number]): { x: number; y: number };
      unproject(p: [number, number]): { lng: number; lat: number };
      getCanvas(): HTMLCanvasElement;
    };
    const { x, y } = map.project([x0, y0]);
    const c = map.getCanvas();
    if (!(x >= 0 && y >= 0 && x <= c.clientWidth && y <= c.clientHeight)) return false;
    const back = map.unproject([x, y]);
    return Math.abs(back.lat - y0) < 0.01 && Math.abs(((back.lng - x0 + 540) % 360) - 180) < 0.01;
  }, [lon, lat] as const);
}

/** The value of `name` in the page's hash, as written. */
export async function hashKey(page: Page, name: string): Promise<string | null> {
  const hash = await page.evaluate(() => window.location.hash);
  for (const part of hash.replace(/^#/, '').split('&')) if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  return null;
}

/** No serious or critical axe violation in the panel, its handle included. */
export async function axePanel(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
}

/** At most 5 "meanwhile" rows per region (AC-7). */
export function regionCounts(rows: readonly ShownRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.region] = (counts[r.region] ?? 0) + 1;
  return counts;
}
