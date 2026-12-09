import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import appPackage from '../package.json';

/**
 * Carried over from the #37 review (issue #11). The style tests validate the map style with the dev
 * copy of `@maplibre/maplibre-gl-style-spec`. They prove something about the shipped map only if
 * MapLibre resolves the very same copy, and both stay put until someone upgrades them on purpose.
 */

const require = createRequire(import.meta.url);
const versionOf = (packageJson: string) => (JSON.parse(readFileSync(packageJson, 'utf-8')) as { version: string }).version;

describe('MapLibre and its style spec', () => {
  it('are pinned to exact versions', () => {
    expect(appPackage.dependencies['maplibre-gl']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(appPackage.devDependencies['@maplibre/maplibre-gl-style-spec']).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('the style spec the tests use is the one MapLibre resolves, at the pinned versions', () => {
    const maplibreDir = dirname(require.resolve('maplibre-gl/package.json'));
    const fromMaplibre = createRequire(join(maplibreDir, 'package.json')).resolve('@maplibre/maplibre-gl-style-spec/package.json');
    const fromTests = require.resolve('@maplibre/maplibre-gl-style-spec/package.json');
    expect(fromMaplibre).toBe(fromTests);
    expect(versionOf(join(maplibreDir, 'package.json'))).toBe(appPackage.dependencies['maplibre-gl']);
    expect(versionOf(fromTests)).toBe(appPackage.devDependencies['@maplibre/maplibre-gl-style-spec']);
  });
});
