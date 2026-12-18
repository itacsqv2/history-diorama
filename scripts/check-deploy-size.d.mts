export const DEPLOY_CAP: number;
export const APP_RESERVE: number;
export function folderBytes(folder: string): number;
export function measure(dist: string): { app: number; data: number; total: number };
export function failures(sizes: { app: number; total: number }, deployCap?: number, appReserve?: number): string[];
