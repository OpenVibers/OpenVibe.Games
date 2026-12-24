/**
 * Campaign attribution for the casual games (plan T22): which ad source and campaign a save is counted under. The
 * page and the server both decide with this one rule, so a browser that asks not to be tracked (Global Privacy
 * Control or Do Not Track) is never attributed to a campaign, whichever side reads the signal.
 */

/** An ad link's `src` or `c`: a short tag of letters, digits, `-` and `_`. */
const TAG = /^[A-Za-z0-9_-]{1,32}$/

export interface Attribution {
  source: string | null
  campaign: string | null
}

/** The source and campaign to keep for a visit: none when the browser opted out, and only well-formed tags. */
export function campaignOf(input: { src?: unknown; c?: unknown }, optedOut: boolean): Attribution {
  if (optedOut) return { source: null, campaign: null }
  const tag = (v: unknown) => (typeof v === 'string' && TAG.test(v) ? v.toLowerCase() : null)
  return { source: tag(input.src), campaign: tag(input.c) }
}

/**
 * True when request headers carry an opt-out: `Sec-GPC: 1` or `DNT: 1`. A header sent on two lines reaches the
 * server joined with commas (`1, 1`), the same field by HTTP's rules, so each comma-separated value counts.
 */
export function headersOptOut(headers: Record<string, string | string[] | undefined>): boolean {
  const on = (v: string | string[] | undefined) =>
    (Array.isArray(v) ? v : [v]).some(
      (x) => typeof x === 'string' && x.split(',').some((part) => part.trim() === '1'),
    )
  return on(headers['sec-gpc']) || on(headers.dnt)
}
