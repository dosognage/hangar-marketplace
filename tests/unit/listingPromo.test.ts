import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ownerListingsFree, OWNER_FREE_ENDS_AT, OWNER_FREE_THROUGH, OWNER_FREE_THROUGH_LONG } from '../../lib/listingPromo.ts'

test('owner listings are free through March 31 in every US time zone', () => {
  assert.equal(ownerListingsFree(new Date('2026-12-28T12:00:00-08:00')), true)
  assert.equal(ownerListingsFree(new Date('2027-03-31T23:59:59-07:00')), true, 'Pacific, last second')
  assert.equal(ownerListingsFree(new Date('2027-03-31T23:59:59-10:00')), true, 'Hawaii, last second')
})

test('the one-time fee returns on April 1', () => {
  assert.equal(ownerListingsFree(new Date('2027-04-01T00:00:00-10:00')), false)
  assert.equal(ownerListingsFree(new Date('2027-04-01T12:00:00-04:00')), false)
})

test('the advertised date matches the cutoff', () => {
  const lastMoment = new Date(new Date(OWNER_FREE_ENDS_AT).getTime() - 1000)
  const fmt = (o: Intl.DateTimeFormatOptions) =>
    lastMoment.toLocaleDateString('en-US', { timeZone: 'Pacific/Honolulu', month: 'long', day: 'numeric', ...o })
  assert.equal(OWNER_FREE_THROUGH, fmt({}))
  assert.equal(OWNER_FREE_THROUGH_LONG, fmt({ year: 'numeric' }))
})
