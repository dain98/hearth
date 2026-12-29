import { currencyDigits } from "./money.ts";

export type PayDetails = { paypal: string | null; venmo: string | null; zelle: string | null };
export type PayOption = { service: "PayPal" | "Venmo" | "Zelle"; url: string | null; to: string };

// From developer.paypal.com/docs/reports/reference/paypal-supported-currencies
const PAYPAL = new Set("AUD BRL CAD CNY CZK DKK EUR HKD HUF ILS JPY MYR MXN TWD NZD NOK PHP PLN GBP SGD SEK CHF THB USD".split(" "));
const PAYPAL_WHOLE = new Set(["HUF", "JPY", "TWD"]);

/** Ways to pay someone in the house currency. Venmo and Zelle only take US dollars. */
export function payOptions(to: PayDetails, amount: number, currency: string, note: string): PayOption[] {
  const plain = (amount / 10 ** currencyDigits(currency)).toFixed(PAYPAL_WHOLE.has(currency) ? 0 : currencyDigits(currency));
  const options: PayOption[] = [];
  const exact = !PAYPAL_WHOLE.has(currency) || amount % 10 ** currencyDigits(currency) === 0;
  if (to.paypal && PAYPAL.has(currency) && exact) options.push({ service: "PayPal", to: to.paypal, url: `https://paypal.me/${to.paypal}/${plain}${currency}` });
  if (currency !== "USD") return options;
  if (to.venmo) options.push({ service: "Venmo", to: to.venmo, url: `https://venmo.com/${to.venmo}?txn=pay&amount=${plain}&note=${encodeURIComponent(note)}` });
  // Zelle lives inside each bank's app and has no link that takes an amount.
  if (to.zelle) options.push({ service: "Zelle", to: to.zelle, url: null });
  return options;
}
