import Big from 'big.js';

Big.RM = Big.roundHalfUp;

export function money(value: number | string | Big): number {
  return Number(new Big(value).round(2).toString());
}

function product(volume: number | string, price: number | string): Big {
  return new Big(volume).times(new Big(price));
}

/** Buy side: the exact volume × price, always rounded down to a whole unit. */
export function buyTotal(volume: number | string, price: number | string): number {
  return Number(product(volume, price).round(0, Big.roundDown).toString());
}

/** Sell side: the exact volume × price, rounded half-up to a whole unit. */
export function sellTotal(volume: number | string, price: number | string): number {
  return Number(product(volume, price).round(0, Big.roundHalfUp).toString());
}

export function add(a: number | string, b: number | string): number {
  return money(new Big(a).plus(new Big(b)));
}

export function sub(a: number | string, b: number | string): number {
  return money(new Big(a).minus(new Big(b)));
}

export function convert(
  amount: number | string,
  rate: number | string,
  direction: 'toPrimary' | 'toSecondary',
): number {
  const big = new Big(amount);
  return direction === 'toSecondary'
    ? money(big.times(new Big(rate)))
    : money(big.div(new Big(rate)));
}
