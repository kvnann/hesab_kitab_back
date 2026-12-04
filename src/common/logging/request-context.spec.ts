import type { IncomingMessage } from 'http';
import { describe, expect, it } from 'vitest';
import { clientLabel, pathOf, requestIdFor } from './request-context';

const req = (headers: Record<string, string | string[]>): IncomingMessage =>
  ({ headers }) as unknown as IncomingMessage;

describe('request context helpers', () => {
  it('keeps a well-formed request id from the app', () => {
    expect(requestIdFor(req({ 'x-request-id': 'abc-123_def.9' }))).toBe('abc-123_def.9');
  });

  it('replaces missing, short, long or unsafe request ids', () => {
    const uuid = /^[0-9a-f-]{36}$/;
    expect(requestIdFor(req({}))).toMatch(uuid);
    expect(requestIdFor(req({ 'x-request-id': 'short' }))).toMatch(uuid);
    expect(requestIdFor(req({ 'x-request-id': 'x'.repeat(65) }))).toMatch(uuid);
    expect(requestIdFor(req({ 'x-request-id': 'line\nbreak-injected' }))).toMatch(uuid);
  });

  it('accepts only short plain client labels', () => {
    expect(clientLabel(req({ 'x-app-version': '1.4.0 (12)' }), 'x-app-version')).toBe(
      '1.4.0 (12)',
    );
    expect(clientLabel(req({ 'x-platform': '<script>' }), 'x-platform')).toBeNull();
    expect(clientLabel(req({}), 'x-platform')).toBeNull();
  });

  it('drops the query string from paths', () => {
    expect(pathOf('/api/v1/transactions?search=Əli')).toBe('/api/v1/transactions');
  });
});
