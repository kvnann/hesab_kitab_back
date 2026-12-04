import type { IncomingMessage } from 'http';

export interface RequestError {
  status: number;
  message: string;
}

const errors = new WeakMap<IncomingMessage, RequestError>();

/** Lets the exception filter hand the error text to the request's completion log line. */
export function rememberRequestError(req: IncomingMessage, error: RequestError): void {
  errors.set(req, error);
}

export function requestErrorOf(req: IncomingMessage): RequestError | undefined {
  return errors.get(req);
}
