// lib/formatting.ts
//
// Shared en-GB currency formatter for consistent amount display.
// Uses Intl.NumberFormat for locale-aware thousand separators and
// fixed 2 decimal places.

const gbFormatter = new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
})

/** Format a number with thousand separators (en-GB). */
export const fmtCurrency = (n: number): string => gbFormatter.format(n)

/** Format a string amount. Zero → "—", otherwise comma-formatted. */
export const fmtAmount = (amount: string): string => {
    const n = parseFloat(amount)
    return n === 0 ? '—' : fmtCurrency(n)
}

const CURRENCY_SYMBOLS: Record<string, string> = {
    GBP: '\u00a3', EUR: '\u20ac', USD: '$', CHF: 'CHF ',
    CAD: 'C$', AUD: 'A$', NZD: 'NZ$', JPY: '\u00a5',
    SEK: 'kr ', NOK: 'kr ', DKK: 'kr ',
}

/** Symbol to put before an amount, e.g. "£". Unknown codes → "XYZ ". */
export function currencySymbol(currency: string): string {
    return CURRENCY_SYMBOLS[currency] ?? `${currency} `
}

/** "£1,350.50" / "-€40.00" — symbol plus comma-formatted amount. */
export function fmtMoney(amount: number, currency: string): string {
    const sign = amount < 0 ? '-' : ''
    return `${sign}${currencySymbol(currency)}${fmtCurrency(Math.abs(amount))}`
}
