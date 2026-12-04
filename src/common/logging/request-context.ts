import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import type { IncomingMessage } from 'http';

/**
 * What we know about the request currently being served. It follows the request
 * through every await (AsyncLocalStorage), so log lines and the database audit
 * trail can say which request, user and app build caused them.
 */
export interface RequestContext {
  requestId: string;
  method: string;
  path: string;
  ip: string | null;
  userId: string | null;
  appVersion: string | null;
  platform: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();
const byRequest = new WeakMap<IncomingMessage, RequestContext>();

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;
const CLIENT_LABEL_PATTERN = /^[A-Za-z0-9 ._()+-]{1,40}$/;

function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first : null;
}

/**
 * Reuses the app's `X-Request-Id` when it is well formed, so a failure the app
 * reports can be matched to the server's log line. Anything else gets a fresh id:
 * a header is client input and must not be able to inject text into the logs.
 */
export function requestIdFor(req: IncomingMessage): string {
  const incoming = header(req, 'x-request-id');
  return incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
}

export function clientLabel(req: IncomingMessage, name: string): string | null {
  const value = header(req, name);
  return value && CLIENT_LABEL_PATTERN.test(value) ? value : null;
}

export function pathOf(url: string | undefined): string {
  return (url ?? '').split('?')[0].slice(0, 200);
}

export function runWithContext<T>(
  req: IncomingMessage,
  context: RequestContext,
  fn: () => T,
): T {
  byRequest.set(req, context);
  return storage.run(context, fn);
}

/** The context of a request, for code that runs outside its async scope (response events). */
export function contextOf(req: IncomingMessage): RequestContext | undefined {
  return byRequest.get(req);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

export function setContextUser(userId: string): void {
  const context = storage.getStore();
  if (context) context.userId = userId;
}
