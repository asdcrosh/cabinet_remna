import { describe, expect, it } from 'vitest'
import { buildAccessTypePatch, buildPlanAccessFields, toDateInputValue } from './access-type-model'

const freeUntil = new Date(2027, 0, 31, 23, 59, 59).toISOString()
const free = { accessType: 'FREE' as const, accessReason: 'Друзья', accessUntil: freeUntil }
const test = { accessType: 'TEST' as const, accessReason: 'Проверка', accessUntil: null }
const paid = { accessType: 'PAID' as const, accessReason: null, accessUntil: null }

describe('toDateInputValue', () => {
  it('formats a stored date as a local date input value', () => {
    expect(toDateInputValue(freeUntil)).toBe('2027-01-31')
    expect(toDateInputValue(null)).toBe('')
  })
})

describe('buildPlanAccessFields', () => {
  it('sends nothing when the admin keeps the prefilled free access', () => {
    expect(buildPlanAccessFields(free, {
      accessType: 'FREE', reason: 'Друзья', until: '2027-01-31', recordPayment: false,
    })).toEqual({})
  })

  it('sends nothing when the admin keeps the prefilled test access', () => {
    expect(buildPlanAccessFields(test, {
      accessType: 'TEST', reason: 'Проверка', until: '', recordPayment: false,
    })).toEqual({})
  })

  it('sends nothing for a paid subscription left as paid', () => {
    expect(buildPlanAccessFields(paid, {
      accessType: 'PAID', reason: '', until: '', recordPayment: false,
    })).toEqual({})
  })

  it('sends the whole access state when the admin changes the reason and keeps the exact until', () => {
    expect(buildPlanAccessFields(free, {
      accessType: 'FREE', reason: 'Семья', until: '2027-01-31', recordPayment: false,
    })).toEqual({ accessType: 'FREE', accessReason: 'Семья', accessUntil: freeUntil })
  })

  it('sends the new type when the admin switches free to paid', () => {
    expect(buildPlanAccessFields(free, {
      accessType: 'PAID', reason: 'Друзья', until: '2027-01-31', recordPayment: false,
    })).toEqual({ accessType: 'PAID', accessReason: undefined, accessUntil: undefined })
  })

  it('sends a new end-of-day until date', () => {
    expect(buildPlanAccessFields(paid, {
      accessType: 'FREE', reason: '', until: '2027-02-28', recordPayment: false,
    })).toEqual({
      accessType: 'FREE',
      accessReason: undefined,
      accessUntil: new Date(2027, 1, 28, 23, 59, 59).toISOString(),
    })
  })
})

describe('buildAccessTypePatch', () => {
  it('keeps the stored until date when only the reason changes', () => {
    expect(buildAccessTypePatch(free, { accessType: 'FREE', reason: 'Семья', until: '2027-01-31' }))
      .toEqual({ accessType: 'FREE', accessReason: 'Семья', accessUntil: undefined })
  })

  it('clears the until date when the admin empties it', () => {
    expect(buildAccessTypePatch(free, { accessType: 'FREE', reason: 'Друзья', until: '' }))
      .toEqual({ accessType: 'FREE', accessReason: 'Друзья', accessUntil: null })
  })

  it('clears the reason and until date when switching to paid', () => {
    expect(buildAccessTypePatch(free, { accessType: 'PAID', reason: 'Друзья', until: '2027-01-31' }))
      .toEqual({ accessType: 'PAID', accessReason: null, accessUntil: null })
  })

  it('sends a new end-of-day until date', () => {
    expect(buildAccessTypePatch(free, { accessType: 'FREE', reason: 'Друзья', until: '2027-03-01' }))
      .toEqual({
        accessType: 'FREE',
        accessReason: 'Друзья',
        accessUntil: new Date(2027, 2, 1, 23, 59, 59).toISOString(),
      })
  })
})
