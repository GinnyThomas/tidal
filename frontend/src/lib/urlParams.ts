// lib/urlParams.ts
//
// Reading whole-number query params (e.g. ?year=2027&month=3) from a link,
// such as an Annual view drill-down. Anything that isn't a plain whole number
// in range gives null, so the page keeps its own default.

export function intParam(params: URLSearchParams, name: string, min: number, max: number): number | null {
    const raw = params.get(name)
    // Digits only, no leading zero: "0020" is not a year someone meant
    if (raw === null || !/^[1-9]\d*$/.test(raw)) return null
    const n = Number(raw)
    return n >= min && n <= max ? n : null
}
