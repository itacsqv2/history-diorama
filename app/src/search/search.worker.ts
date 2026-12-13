/** The search worker (#155, D3): a same-origin module worker that Vite emits. All logic is in `host.ts`. */
import { createSearchHost } from './host';
import type { FromSearchWorker, ToSearchWorker } from './protocol';

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ToSearchWorker>) => void) | null;
  postMessage(message: FromSearchWorker): void;
};
const host = createSearchHost((m) => scope.postMessage(m));
scope.onmessage = (e) => host.handle(e.data);
