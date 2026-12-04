import { describe, expect, it } from 'vitest'
import { prizeValueLabel, scoreOpening } from './bonus-box-overview'

describe('temporary device prize labels', () => {
  it('names the extra device and its days', () => {
    expect(prizeValueLabel({ type: 'DEVICE_SLOT_DAYS', value: 7 })).toBe('+1 устройство на 7 дн.')
  })

  it('scores the prize above an empty one of the same rarity', () => {
    expect(scoreOpening({ type: 'DEVICE_SLOT_DAYS', value: 7, rarity: 'COMMON' }))
      .toBeGreaterThan(scoreOpening({ type: 'NO_PRIZE', value: 0, rarity: 'COMMON' }))
  })
})

describe('discount prize labels', () => {
  it('says renewal for paying prizes and purchase for non-paying ones', () => {
    expect(prizeValueLabel({ type: 'NEXT_PURCHASE_DISCOUNT', value: 15, audience: 'PAYING' })).toBe('−15% на продление')
    expect(prizeValueLabel({ type: 'NEXT_PURCHASE_DISCOUNT', value: 15, audience: 'NON_PAYING' })).toBe('−15% на покупку')
  })
})
