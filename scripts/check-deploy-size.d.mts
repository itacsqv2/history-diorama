export const DEPLOY_CAP: number;
export const APP_RESERVE: number;
export function folderBytes(folder: string): number;
export function measure(dist: string): { app: number; data: number; total: number };
export function failures(sizes: { app: number; total: number }, deployCap?: number, appReserve?: number): string[];
export const PAGES_MAX_FILES: number;
export const PAGES_MAX_FILE_BYTES: number;
export const R2_VERSION_CAP: number;
export const R2_VERSION_WARN: number;
export const TARGETS: string[];
export function fileStats(folder: string): { files: number; largest: { bytes: number; path: string } };
export function pagesFailures(
  sizes: { app: number; files: number; largest: { bytes: number; path: string } },
  limits?: { maxFiles?: number; maxFileBytes?: number; appReserve?: number },
): string[];
export function r2Result(data: number, cap?: number, warn?: number): { failures: string[]; warnings: string[] };
export function runTarget(target: string, dist: string): { line: string; problems: string[]; warnings: string[] };
export function parseArgs(argv: string[]): { dist: string; targets: string[] };
