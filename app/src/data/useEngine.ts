import { useEffect } from 'react';
import { DATA_ROOT } from '../map/eras';
import { startEngine } from './client';
import type { EventQuery, Reply } from './protocol';

declare global {
  interface Window {
    /**
     * Handle for browser tests (TESTING.md): sends a query to the engine worker and reads the last
     * reply the page applied. #56 PR 2 sends the map's own queries and draws the markers.
     */
    readonly __engine?: {
      query(query: EventQuery): number;
      readonly sent: number;
      readonly reply: Reply | null;
      readonly workerFailed: boolean;
    };
  }
}

/**
 * Starts the engine worker once the map has loaded, so its index request never competes with the first
 * map, and stops it on unmount. Only the lazy map chunk imports this, so the worker adds nothing to the
 * initial JS.
 */
export function useEngine(ready: boolean): void {
  useEffect(() => {
    if (!ready) return;
    let reply: Reply | null = null;
    const client = startEngine(DATA_ROOT, (r) => {
      reply = r;
    });
    const handle = {
      query: (q: EventQuery) => client.query(q),
      get sent() {
        return client.sent;
      },
      get reply() {
        return reply;
      },
      get workerFailed() {
        return client.workerFailed;
      },
    };
    Object.defineProperty(window, '__engine', { value: handle, configurable: true, writable: false });
    return () => {
      if (window.__engine === handle) Reflect.deleteProperty(window, '__engine');
      client.dispose();
    };
  }, [ready]);
}
