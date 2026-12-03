const FOLD_FROM = 'ƏəÜüÖöĞğŞşÇçİıI';
const FOLD_TO = 'eeuuooggsscciii';

/** Folds Azerbaijani letters to their ASCII look-alikes and lowercases. */
export function foldSearchText(value: string): string {
  let out = '';
  for (const char of value.normalize('NFC')) {
    const index = FOLD_FROM.indexOf(char);
    out += index >= 0 ? FOLD_TO[index] : char;
  }
  return out.normalize('NFD').replace(/̇/g, '').normalize('NFC').toLowerCase();
}

/** SQL twin of `foldSearchText`, applied to a column expression. */
export function foldSql(expression: string): string {
  return `lower(translate(${expression}, '${FOLD_FROM}', '${FOLD_TO}'))`;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Splits a query into words; every word must match. A word may carry
 * `|`-separated alternatives (the app expands month names into `-MM-`).
 * Decimal commas become dots and currency signs are dropped so amounts match.
 */
export function parseSearch(query: string): string[][] {
  return query
    .trim()
    .split(/\s+/)
    .map((word) =>
      word
        .split('|')
        .map((alternative) =>
          foldSearchText(alternative.replace(/(\d),(\d)/g, '$1.$2').replace(/[$₼€]/g, '')),
        )
        .filter((alternative) => alternative.length > 0)
        .map((alternative) => `%${escapeLike(alternative)}%`),
    )
    .filter((alternatives) => alternatives.length > 0)
    .slice(0, 8);
}

export const TRANSACTION_SEARCH_HAYSTACK = `concat_ws(' ',
  ${foldSql("coalesce(contact.name, '')")},
  ${foldSql("coalesce(transaction.description, '')")},
  ${foldSql("replace(coalesce(wagon.name, ''), ' ', '')")},
  transaction.amount::text,
  transaction.date::text,
  to_char(transaction.date, 'DD.MM.YYYY'),
  to_char(transaction.date, 'FMDD.FMMM.YYYY')
)`;
