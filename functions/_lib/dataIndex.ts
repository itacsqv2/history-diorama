/**
 * The index of a data version (issue #306): which R2 object holds each file. A version shares unchanged files with older
 * versions, so a file may live in another version's folder, and only the index says where.
 *
 * `index/<version>/<00..ff>.json` holds `{ "<path>": "<R2 key>" }`. A hash of the path picks the file, so a lookup parses
 * about 1/256 of the paths. All 256 files always exist: a missing one means the version is not published.
 *
 * The Function reads the index; `scripts/publish-data-r2.mjs` and `scripts/pages-dev.mjs` write it with `indexFiles`. Node
 * runs this file as it is, so it uses only types that can be stripped.
 */

export const SHARDS = 256;

/** FNV-1a (32 bits) of the UTF-8 path, folded to one byte, as two hex digits. */
export function shardOf(path: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(path)) hash = Math.imul(hash ^ byte, 0x01000193);
  return ((hash ^ (hash >>> 8) ^ (hash >>> 16) ^ (hash >>> 24)) & 0xff).toString(16).padStart(2, '0');
}

export function indexKey(version: string, shard: string): string {
  return `index/${version}/${shard}.json`;
}

/** The 256 index files of a version, from `{ "<path>": "<R2 key>" }`. */
export function indexFiles(version: string, keys: Readonly<Record<string, string>>): { key: string; text: string }[] {
  const shards = Array.from({ length: SHARDS }, (): [string, string][] => []);
  for (const path of Object.keys(keys).sort()) shards[parseInt(shardOf(path), 16)]!.push([path, keys[path]!]);
  return shards.map((entries, i) => ({
    key: indexKey(version, i.toString(16).padStart(2, '0')),
    text: JSON.stringify(Object.fromEntries(entries)),
  }));
}
