import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PhotoFigure, type PhotoRecord } from './Photo';

// The figure is called as a function here, with the translator stubbed, so the test reads its `<img onError>` without a DOM.
vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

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

describe('PhotoFigure onError (#130)', () => {
  it('reports the file that failed, so the panel removes the figure instead of leaving a broken box', () => {
    const onFail = vi.fn();
    const figure = PhotoFigure({ photo: PHOTO, name: 'Helsinki', id: 'wd:Q1757', failed: null, onFail }) as ReactElement<{
      children: ReactElement<{ onError: () => void; src: string }>[];
    }>;
    const img = figure.props.children[0];
    expect(img.props.src).toBe('/data/media/Q1757.webp');
    img.props.onError();
    expect(onFail).toHaveBeenCalledExactlyOnceWith('media/Q1757.webp');
  });

  it('returns null once that file is marked as failed', () => {
    expect(PhotoFigure({ photo: PHOTO, name: 'Helsinki', id: 'wd:Q1757', failed: 'media/Q1757.webp', onFail: vi.fn() })).toBeNull();
  });
});
