export const SUPPORTED_CURRENCIES = [
  'MYR',
  'USD',
  'SGD',
  'EUR',
  'GBP',
  'AUD',
  'THB',
  'IDR',
  'JPY',
] as const;

// Approximate fallback rates: 1 <CURRENCY> = X MYR
const FALLBACK_TO_MYR: Record<string, number> = {
  MYR: 1,
  USD: 4.45,
  SGD: 3.31,
  EUR: 4.82,
  GBP: 5.65,
  AUD: 2.88,
  THB: 0.13,
  IDR: 0.00028,
  JPY: 0.029,
};

/**
 * Fetches live FX rates relative to `baseCurrency` (how many units of `baseCurrency`
 * equal 1 unit of each foreign currency). Falls back to built-in rates if offline.
 */
export async function fetchRatesToBase(
  baseCurrency = 'MYR',
): Promise<Record<string, number>> {
  const base = baseCurrency.toUpperCase();
  const fallback: Record<string, number> = { [base]: 1 };
  const baseInMyr = FALLBACK_TO_MYR[base] ?? 1;
  for (const [cur, myrRate] of Object.entries(FALLBACK_TO_MYR)) {
    fallback[cur] = myrRate / baseInMyr;
  }

  try {
    const res = await fetch(`https://open.er-api.com/v6/latest/${base}`);
    if (!res.ok) return fallback;
    const json = (await res.json()) as {
      result?: string;
      rates?: Record<string, number>;
    };
    if (json.result !== 'success' || !json.rates) return fallback;

    // open.er-api returns 1 BASE = R * FOREIGN, so 1 FOREIGN = (1 / R) * BASE
    const ratesToBase: Record<string, number> = { ...fallback, [base]: 1 };
    for (const [cur, rateFromBase] of Object.entries(json.rates)) {
      if (rateFromBase > 0) {
        ratesToBase[cur] = 1 / rateFromBase;
      }
    }
    return ratesToBase;
  } catch {
    return fallback;
  }
}

export function convertCents(
  amountCents: number,
  fromCurrency: string,
  baseCurrency: string,
  ratesToBase: Record<string, number>,
): number {
  const from = fromCurrency.toUpperCase();
  const base = baseCurrency.toUpperCase();
  if (from === base) return amountCents;
  const rate = ratesToBase[from] ?? 1;
  return Math.round(amountCents * rate);
}

export function formatMoney(cents: number, currency = 'MYR'): string {
  return `${currency.toUpperCase()} ${(cents / 100).toFixed(2)}`;
}
