import { handleData, type CacheLike, type Env } from '../_lib/data.ts';

/** The Workers runtime's default cache; the type is declared here because the project carries no Workers types. */
declare const caches: { default: CacheLike };

/** `/data/*` is the only route (`app/public/_routes.json`): static files never reach this Function. */
export const onRequest = (context: { request: Request; env: Env; waitUntil(promise: Promise<unknown>): void }): Promise<Response> =>
  handleData(context.request, context.env, { cache: caches.default, waitUntil: (p) => context.waitUntil(p) });
