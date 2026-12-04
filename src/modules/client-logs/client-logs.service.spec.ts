import { describe, expect, it } from 'vitest';
import { sanitizeDetails } from './client-logs.service';

describe('sanitizeDetails', () => {
  it('keeps flat primitive values', () => {
    expect(sanitizeDetails({ status: 500, kind: 'wagon', retry: false, id: null })).toEqual({
      status: 500,
      kind: 'wagon',
      retry: false,
      id: null,
    });
  });

  it('drops objects, arrays, non-finite numbers and odd keys', () => {
    expect(
      sanitizeDetails({
        nested: { a: 1 },
        list: [1],
        nan: Number.NaN,
        'bad key': 'x',
        ['k'.repeat(41)]: 'x',
      }),
    ).toEqual({});
  });

  it('truncates long strings and caps the number of keys', () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(sanitizeDetails(many))).toHaveLength(20);
    expect(sanitizeDetails({ text: 'a'.repeat(1000) }).text).toHaveLength(300);
  });

  it('handles a missing details object', () => {
    expect(sanitizeDetails(undefined)).toEqual({});
  });
});
