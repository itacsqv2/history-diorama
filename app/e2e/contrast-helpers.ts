import type { Page } from '@playwright/test';

/**
 * Text contrast inside the context panel, measured on the page as drawn.
 *
 * For each visible element with its own text, the foreground is its computed colour and the background is every
 * `background-color` from the element up to the panel, composited. Where the panel itself is not opaque (the old
 * `--paper-glass` with a blur), the map shows through, so the background is that layer over the darkest patch of the map
 * under the panel: the map is screenshotted with the panel hidden and averaged over 16 px blocks, which stands in for the
 * 8 px blur. That is the worst case a reader meets over a busy area.
 */
export interface ContrastPair {
  /** The element: tag and first class or test id. */
  key: string;
  /** A sample of its text. */
  sample: string;
  fg: string;
  bg: string;
  ratio: number;
  /** WCAG large text: at least 24 px, or 18.66 px bold. */
  large: boolean;
  /** 4.5 for body text, 3 for large text. */
  target: number;
}

type Rgb = [number, number, number];

/** The darkest 16 px block of the map under the panel, with the panel hidden. */
export async function darkestBackdrop(page: Page): Promise<Rgb> {
  const panel = page.getByTestId('panel');
  const box = (await panel.boundingBox())!;
  await panel.evaluate((el) => ((el as HTMLElement).style.visibility = 'hidden'));
  const png = await page.screenshot({ clip: box });
  await panel.evaluate((el) => ((el as HTMLElement).style.visibility = ''));
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const { data: px, width, height } = ctx.getImageData(0, 0, img.width, img.height);
    const B = 16;
    let best: [number, number, number] = [255, 255, 255];
    let bestL = Infinity;
    for (let by = 0; by + B <= height; by += B) {
      for (let bx = 0; bx + B <= width; bx += B) {
        let r = 0, g = 0, b = 0;
        for (let y = by; y < by + B; y++) {
          for (let x = bx; x < bx + B; x++) {
            const i = (y * width + x) * 4;
            r += px[i]; g += px[i + 1]; b += px[i + 2];
          }
        }
        const n = B * B;
        const mean: [number, number, number] = [r / n, g / n, b / n];
        const l = 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2];
        if (l < bestL) {
          bestL = l;
          best = mean;
        }
      }
    }
    return best.map(Math.round) as [number, number, number];
  }, png.toString('base64'));
}

/** Every text pair in the panel, the lowest ratio per element kind and colour pair. */
export function panelContrast(page: Page, backdrop: Rgb): Promise<ContrastPair[]> {
  return page.evaluate((under) => {
    type Rgba = [number, number, number, number];
    const parse = (s: string): Rgba => {
      const m = /rgba?\(([^)]+)\)/.exec(s);
      if (!m) return [0, 0, 0, 0];
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    };
    const over = (top: Rgba, bottom: [number, number, number]): [number, number, number] => [
      top[0] * top[3] + bottom[0] * (1 - top[3]),
      top[1] * top[3] + bottom[1] * (1 - top[3]),
      top[2] * top[3] + bottom[2] * (1 - top[3]),
    ];
    const lum = ([r, g, b]: [number, number, number]) => {
      const c = (v: number) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
    };
    const hex = (c: [number, number, number]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    const panel = document.querySelector<HTMLElement>('[data-testid="panel"]')!;
    const out = new Map<string, { key: string; sample: string; fg: string; bg: string; ratio: number; large: boolean; target: number }>();
    for (const el of panel.querySelectorAll<HTMLElement>('*')) {
      const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('').trim();
      if (!own || el.closest('svg, dialog, .visually-hidden')) continue;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width < 2 || r.height < 2 || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      if (cs.clipPath === 'inset(50%)' || cs.clip === 'rect(0px, 0px, 0px, 0px)') continue;
      // Only text its scroller actually shows: the nearest ancestor inside the panel that scrolls.
      let scroller: HTMLElement | null = el.parentElement;
      while (scroller && scroller !== panel && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      if (scroller && scroller !== panel) {
        const view = scroller.getBoundingClientRect();
        if (r.bottom < view.top || r.top > view.bottom) continue;
      }
      const layers: Rgba[] = [];
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] >= 1 || n === panel) break;
      }
      let bg: [number, number, number] = under;
      for (const layer of layers.reverse()) bg = over(layer, bg);
      const fgA = parse(cs.color);
      const fg = over(fgA, bg);
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(cs.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
      const tag = el.tagName.toLowerCase();
      const name = el.dataset.testid ?? [...el.classList][0] ?? '';
      const key = name ? `${tag}.${name}` : tag;
      const id = `${key}|${hex(fg)}|${hex(bg)}`;
      const prev = out.get(id);
      if (!prev || ratio < prev.ratio) out.set(id, { key, sample: own.slice(0, 32), fg: hex(fg), bg: hex(bg), ratio: Math.round(ratio * 100) / 100, large, target: large ? 3 : 4.5 });
    }
    return [...out.values()].sort((a, b) => a.ratio - b.ratio);
  }, backdrop);
}
