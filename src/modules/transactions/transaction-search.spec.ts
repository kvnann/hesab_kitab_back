import { describe, expect, it } from 'vitest';
import { foldSearchText, parseSearch } from './transaction-search';

describe('transaction search', () => {
  it('folds Azerbaijani letters', () => {
    expect(foldSearchText('Əli Şükürov İsmayıl Çiçək Öz Ağa')).toBe(
      'eli sukurov ismayil cicek oz aga',
    );
  });

  it('splits words, keeps alternatives and normalizes amounts', () => {
    expect(parseSearch('  Əli  13291,50$ dekabr|-12- ')).toEqual([
      ['%eli%'],
      ['%13291.50%'],
      ['%dekabr%', '%-12-%'],
    ]);
  });

  it('escapes LIKE wildcards and drops empty words', () => {
    expect(parseSearch('50% a_b $')).toEqual([['%50\\%%'], ['%a\\_b%']]);
  });
});
