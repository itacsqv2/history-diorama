import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PhotoGallery, shownImages, type PhotoRecord } from './Photo';

// The gallery is called as a function here, with the translator and `useRef` stubbed, so the test reads its `<img onError>`
// without a DOM (the repository has no DOM test environment; the browser behaviour is in app/e2e/photo.spec.ts).
vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useRef: <T,>(current: T) => ({ current }) }));

const PHOTO: PhotoRecord = {
  file: 'media/Q1757.webp',
  width: 320,
  height: 210,
  author: 'Old Pionear',
  license: 'CC-BY-SA-4.0',
  licenseName: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  page: 'https://commons.wikimedia.org/wiki/File:Helsinki.jpg',
  title: 'Helsinki.jpg',
};

type Node = ReactElement<{ children?: Node | Node[]; onError?: () => void; src?: string }>;

describe('the gallery image onError (#130, #279)', () => {
  it('reports the file that failed, so the panel removes the image instead of leaving a broken box', () => {
    const onFail = vi.fn();
    const shown = shownImages(PHOTO, undefined, 'wd:Q1757', new Set());
    const root = PhotoGallery({ shown, at: 0, name: 'Helsinki', open: false, onAt: vi.fn(), onOpen: vi.fn(), onFail }) as Node;
    const figure = (root.props.children as Node[])[0];
    const button = (figure.props.children as Node[])[0];
    const img = button.props.children as Node;
    expect(img.props.src).toBe('/data/media/Q1757.webp');
    img.props.onError!();
    expect(onFail).toHaveBeenCalledExactlyOnceWith('media/Q1757.webp');
  });

  it('leaves out a file marked as failed, and the gallery is empty when it was the only one', () => {
    expect(shownImages(PHOTO, undefined, 'wd:Q1757', new Set(['media/Q1757.webp']))).toEqual([]);
  });
});
