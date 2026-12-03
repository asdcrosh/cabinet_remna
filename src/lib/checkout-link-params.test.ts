import { describe, expect, it } from 'vitest'
import { isCheckoutRequested, parseRequestedDevices } from './checkout-link-params'

describe('parseRequestedDevices', () => {
  const range = { min: 3, max: 10, adjustable: true }

  it('принимает целое число из диапазона тарифа', () => {
    expect(parseRequestedDevices('3', range)).toBe(3)
    expect(parseRequestedDevices('7', range)).toBe(7)
    expect(parseRequestedDevices('10', range)).toBe(10)
  })

  it('игнорирует число вне диапазона, нецелое и мусор', () => {
    for (const raw of ['2', '11', '0', '-5', '4.5', 'abc', '', ' ', '1e1', '7abc', undefined, null]) {
      expect(parseRequestedDevices(raw, range)).toBeUndefined()
    }
  })

  it('игнорирует число, если у тарифа нельзя менять устройства', () => {
    expect(parseRequestedDevices('5', { ...range, adjustable: false })).toBeUndefined()
  })
})

describe('isCheckoutRequested', () => {
  it('включается только значением 1', () => {
    expect(isCheckoutRequested('1')).toBe(true)
    for (const raw of ['0', 'true', '', undefined, null]) expect(isCheckoutRequested(raw)).toBe(false)
  })
})
