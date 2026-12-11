import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLACE_TILE_MIN_ZOOM } from '@diorama/schema';
import { validateDocument, validatePlaceTileProperties } from '@diorama/schema/validate';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import { describe, expect, it } from 'vitest';

// `npm run data:fixtures` (run by verify before Vitest) writes the pipeline's output here.
const DATA = join(import.meta.dirname, '..', 'public', 'data');

function read(path: string): unknown {
  const file = join(DATA, path);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is missing or not JSON: run \`npm run data:fixtures\` first`);
  }
}

/** A PMTiles source over a local file, read once. */
function fileSource(path: string): Source {
  const bytes = readFileSync(path);
  return {
    getKey: () => path,
    getBytes: async (offset: number, length: number): Promise<RangeResponse> => {
      const slice = bytes.subarray(offset, offset + length);
      return { data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) as ArrayBuffer };
    },
  };
}

type Value = string | number | boolean;

/**
 * The feature properties of each layer of a Mapbox Vector Tile (spec 2.1), decoded with a minimal protobuf
 * reader: the test needs properties only, and the repository has no tile decoder of its own.
 */
function decodeProperties(tile: Uint8Array): Record<string, Record<string, Value>[]> {
  const view = new DataView(tile.buffer, tile.byteOffset, tile.byteLength);
  type Field = { field: number; value: number; start: number; end: number };
  const varint = (pos: number): [number, number] => {
    let result = 0;
    for (let shift = 1; ; shift *= 128) {
      const b = tile[pos++]!;
      result += (b & 0x7f) * shift;
      if (b < 0x80) return [result, pos];
    }
  };
  const fields = (start: number, end: number): Field[] => {
    const out: Field[] = [];
    for (let pos = start; pos < end;) {
      const [key, next] = varint(pos);
      const field = Math.floor(key / 8);
      const wire = key % 8;
      pos = next;
      if (wire === 0) {
        const [v, after] = varint(pos);
        out.push({ field, value: v, start: pos, end: after });
        pos = after;
      } else if (wire === 1) {
        out.push({ field, value: view.getFloat64(pos, true), start: pos, end: pos + 8 });
        pos += 8;
      } else if (wire === 5) {
        out.push({ field, value: view.getFloat32(pos, true), start: pos, end: pos + 4 });
        pos += 4;
      } else if (wire === 2) {
        const [n, after] = varint(pos);
        out.push({ field, value: n, start: after, end: after + n });
        pos = after + n;
      } else throw new Error(`unsupported wire type ${wire}`);
    }
    return out;
  };
  const text = (f: Field) => new TextDecoder().decode(tile.subarray(f.start, f.end));
  const packed = (f: Field): number[] => {
    const out: number[] = [];
    for (let pos = f.start; pos < f.end;) {
      const [v, next] = varint(pos);
      out.push(v);
      pos = next;
    }
    return out;
  };
  const value = (f: Field): Value => {
    const [v] = fields(f.start, f.end);
    if (!v) throw new Error('empty tile value');
    if (v.field === 1) return text(v);
    if (v.field >= 2 && v.field <= 5) return v.value; // float, double, int64, uint64
    if (v.field === 6) return v.value % 2 === 0 ? v.value / 2 : -(v.value + 1) / 2; // sint64, zigzag
    if (v.field === 7) return v.value === 1;
    throw new Error(`unknown tile value field ${v.field}`);
  };
  const layers: Record<string, Record<string, Value>[]> = {};
  for (const layer of fields(0, tile.length).filter((f) => f.field === 3)) {
    const parts = fields(layer.start, layer.end);
    const name = text(parts.find((p) => p.field === 1)!);
    const keys = parts.filter((p) => p.field === 3).map(text);
    const values = parts.filter((p) => p.field === 4).map(value);
    layers[name] = parts.filter((p) => p.field === 2).map((feature) => {
      const tags = fields(feature.start, feature.end).find((p) => p.field === 2);
      const ids = tags ? packed(tags) : [];
      const props: Record<string, Value> = {};
      for (let i = 0; i < ids.length; i += 2) props[keys[ids[i]!]!] = values[ids[i + 1]!]!;
      return props;
    });
  }
  return layers;
}

/** The zoom-`z` tile that holds `[lon, lat]` (Web Mercator, as GDAL tiles it). */
function tileOf([lon, lat]: [number, number], z: number): [number, number] {
  const n = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n)];
}

type PlaceDetail = { id: string; kind: string; record: { point: { coordinates: [number, number] } } };

describe('places.pmtiles and redirects.json from the pipeline (#53 PR 3, #48 contracts)', () => {
  it('redirects.json is a Redirect envelope the TypeScript validator accepts', () => {
    const doc = read('redirects.json') as { kind: string };
    expect(doc.kind).toBe('Redirect');
    expect(validateDocument(doc)).toEqual([]);
  });

  it('holds every published place in its zoom-11 tile, with properties the TypeScript validator accepts', async () => {
    const archive = new PMTiles(fileSource(join(DATA, 'places.pmtiles')));
    const header = await archive.getHeader();
    expect([header.minZoom, header.maxZoom]).toEqual([PLACE_TILE_MIN_ZOOM, PLACE_TILE_MIN_ZOOM]);
    const places = readdirSync(join(DATA, 'details'))
      .flatMap((name) => (read(`details/${name}`) as { records: PlaceDetail[] }).records)
      .filter((d) => d.kind === 'place');
    expect(places.length).toBeGreaterThan(0);
    const decoded = new Map<string, Record<string, Value>[]>();
    for (const place of places) {
      const [x, y] = tileOf(place.record.point.coordinates, PLACE_TILE_MIN_ZOOM);
      const key = `${x}/${y}`;
      if (!decoded.has(key)) {
        const tile = await archive.getZxy(PLACE_TILE_MIN_ZOOM, x, y);
        expect(tile, `tile 11/${key}`).toBeDefined();
        decoded.set(key, decodeProperties(new Uint8Array(tile!.data)).places ?? []);
      }
      const feature = decoded.get(key)!.find((p) => p.id === place.id);
      expect(feature, place.id).toBeDefined();
      expect(validatePlaceTileProperties(feature), place.id).toEqual([]);
    }
    const [x, y] = tileOf(places[0]!.record.point.coordinates, PLACE_TILE_MIN_ZOOM - 1);
    expect(await archive.getZxy(PLACE_TILE_MIN_ZOOM - 1, x, y)).toBeUndefined(); // zoom 11 only
  }, 30_000); // decodes every place tile: about 1.4 s alone, over 4 s under the full parallel suite
});
