// Types for scripts/third-party-licences.mjs, so app/vite.config.ts and the tests can import it.
import type { Plugin } from 'vite';

export interface Entry {
  name: string;
  version: string;
  licence: string;
  dir: string;
  text: string;
  notices: string[];
  inside: Set<string>;
}

export interface Software {
  file: string;
  allowed: string[];
  cut?: Record<string, string>;
  texts: Record<string, { version: string; file: string; url: string; checked: string; fact: string }>;
}

export const INVENTORY_PATH: string;
export const VIRTUAL_PACKAGES: Record<string, string>;
export function packageDirOf(file: string): string | undefined;
export function installedDir(name: string, fromDir: string): string | undefined;
export function inlinedPackages(file: string): string[];
export function unknownScriptAssets(bundle: Record<string, { type: 'chunk' | 'asset'; originalFileNames?: readonly string[] }>): string[];
export function bundledFiles(
  bundle: Record<string, { type: 'chunk'; moduleIds: readonly string[] } | { type: 'asset'; originalFileNames?: readonly string[] }>,
  root: string,
): string[];
export function collectPackages(files: readonly string[], root?: string): { dir: string; inside: Set<string> }[];
export function readEntries(found: readonly { dir: string; inside: Set<string> }[], software: Software, root?: string): Entry[];
export function licenceAllowed(expression: string, allowed: readonly string[]): boolean;
export function problems(entries: readonly Entry[], software: Software, fontPackages: readonly string[]): string[];
export function heading(entry: Entry): string;
export function render(entries: readonly Entry[]): string;
export function missingFrom(text: string, entries: readonly Entry[]): string[];
export function readInventory(path?: string): { software: Software; fontPackages: string[] };
/** The client-build plugin. `api.worker()` is the plugin for `worker.plugins`, which records each worker chunk's modules. */
export default function thirdPartyLicences(options?: { inventory?: string }): Plugin & { api: { worker(): Plugin } };
