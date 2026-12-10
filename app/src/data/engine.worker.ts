/** The engine worker (#56): a same-origin module worker that Vite emits. All logic is in `host.ts`. */
import { fetchJsonFrom } from './fetchJson';
import { EngineHost } from './host';
import type { FromWorker, ToWorker } from './protocol';

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker): void;
};
const host = new EngineHost({ fetchFor: fetchJsonFrom, post: (m) => scope.postMessage(m) });
scope.onmessage = (e) => host.handle(e.data);
