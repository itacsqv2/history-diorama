import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { standin } from '../../data/standins';
import { Photo } from '../Photo';
import { EventFacts } from './EventDetails';

// EventFacts is called as a function, with the translator, the item store and `useEffect` stubbed, so the test reads the
// keys of the children it returns without a DOM (the repository has no DOM test environment; the browser behaviour is in
// app/e2e/journey-photo.spec.ts).
vi.mock('../../i18n/I18n', () => ({ useI18n: () => ({ lang: 'en', t: (key: string) => key }) }));
vi.mock('./store', async (original) => ({ ...(await original<typeof import('./store')>()), useItemStore: () => ({ link: () => {} }) }));
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useEffect: () => {} }));

type Rec = Record<string, unknown> & { id: string };
type Facts = Parameters<typeof EventFacts>[0];
const record = (standin('events/long-1000-1500.json') as { records: Rec[] }).records.find((r) => r.id === 'wd:Q244952#P571')!;

/** The top-level children EventFacts returns for an event with the ID `id`. */
function children(id: string): ReactElement[] {
  const facts = EventFacts({ record: { ...record, id } as unknown as Facts['record'], related: [], focusTitle: () => {} }) as ReactElement<{ children: ReactElement[] }>;
  return facts.props.children.filter(Boolean);
}

describe('the event facts keys (#325)', () => {
  it('gives every keyed child its own key, so React drops the photo of the event before', () => {
    const keys = children('wd:Q1489').map((c) => c.key).filter((k) => k !== null);
    expect(keys.length).toBeGreaterThanOrEqual(2);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keys the photo on the record, so a new event mounts a new gallery', () => {
    const photoKey = (id: string) => children(id).find((c) => c.type === Photo)?.key;
    expect(photoKey('wd:Q1489')).toBeDefined();
    expect(photoKey('wd:Q1489')).not.toBe(photoKey('wd:Q180897'));
  });
});
