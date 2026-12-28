/**
 * Owner listings are free through March 31, 2027.
 *
 * The one switch for the offer: checkout, the per-account listing cap, every
 * mention on the site and the strip under the header all read it, so what we
 * advertise and what we charge cannot drift apart. When it ends, the
 * one-time fee and the regular copy come back on their own, no deploy needed.
 *
 * To extend or end the offer early, change the three dates together.
 *
 * Verified brokers list free regardless and never reach this check.
 */

/** Midnight at the end of March 31 in Hawaii, so "through March 31" holds in every US time zone. */
export const OWNER_FREE_ENDS_AT = '2027-04-01T00:00:00-10:00'

/** "through ..." wording for tight spaces, and with the year for terms-style copy. */
export const OWNER_FREE_THROUGH      = 'March 31'
export const OWNER_FREE_THROUGH_LONG = 'March 31, 2027'

export function ownerListingsFree(now: Date = new Date()): boolean {
  return now.getTime() < new Date(OWNER_FREE_ENDS_AT).getTime()
}
