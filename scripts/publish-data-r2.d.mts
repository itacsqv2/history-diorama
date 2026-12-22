export const BUCKET: string;
export const JURISDICTION: string;
export const STORAGE_CAP: number;
export const KEEP_VERSIONS: number;
export const CONCURRENCY: number;
export const ATTEMPTS: number;
export const BATCH_SIZE: number;
export const BULK_CONCURRENCY: number;
export const BULK_REQUESTS_PER_WINDOW: number;
export const BULK_WINDOW_MINUTES: number;
export interface Manifest {
  version: string;
  files: Record<string, { size: number; sha256: string; from?: string }>;
}
export interface Plan {
  uploads: string[];
  skipped: string[];
  shared: string[];
  uploadBytes: number;
  sharedBytes: number;
  projectedBytes: number;
  manifest: Manifest;
  keep: string[];
  retire: string[];
  problems: string[];
}
export type Source = { path: string } | { text: string };
export type PutMany = (items: { key: string; path: string }[], contentType: string) => Promise<void>;
export type Put = (key: string, source: Source, contentType: string) => Promise<void>;
export function contentTypeFor(rel: string): string;
export function isVersionName(name: string): boolean;
export function refusal(sourcesText: string | null): string | null;
export function listFiles(root: string): string[];
export function buildManifest(root: string, version: string): Promise<Manifest>;
export function manifestBytes(manifest: Manifest): number;
export function parseSize(text: unknown): number | null;
export function plan(args: {
  local: Manifest;
  remote: Manifest | null;
  base?: Manifest | null;
  present?: Set<string>;
  bucketBytes: number;
  versions: string[];
  storageCap?: number;
  keepVersions?: number;
}): Plan;
export function indexAfter(versions: string[], version: string): { versions: string[] };
export function deleteCommands(retire: string[], manifests: Record<string, Manifest | null>, kept?: Manifest[]): string[];
export function chooseBase(versions: string[], version: string, wanted: string | undefined, manifests: Record<string, Manifest | null>): string | null;
export function probePresent(args: {
  rels: string[];
  manifest: Manifest;
  base: string;
  fetchFn?: typeof fetch;
  concurrency?: number;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (done: number, total: number) => void;
}): Promise<Set<string>>;
export function estimateMinutes(fileCount: number): number;
export function batches(rels: string[], size?: number): { contentType: string; rels: string[] }[];
export function switchSteps(version: string): string[];
export function publish(args: {
  plan: Plan;
  local: Manifest;
  root: string;
  versions: string[];
  put: Put;
  putMany?: PutMany;
  batchSize?: number;
  sleep?: (ms: number) => Promise<void>;
  concurrency?: number;
  attempts?: number;
  onProgress?: (done: number, total: number) => void;
}): Promise<{ ok: boolean; failures: { rel: string; message: string }[] }>;
export const WRANGLER_VERSION: string;
export function verifyServed(args: {
  manifest: Manifest;
  base: string;
  fetchFn?: typeof fetch;
  sample?: number;
  concurrency?: number;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<string[]>;
export const VERIFY_ATTEMPTS: number;
