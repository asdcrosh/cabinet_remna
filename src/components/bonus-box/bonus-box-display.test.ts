import { describe, expect, it } from 'vitest'
import { prizeLabel, prizeRequiresSubscription } from './bonus-box-display'
import type { BonusBoxPrizeView } from './bonus-box-types'

const devicePrize = { type: 'DEVICE_SLOT_DAYS', value: 7 } as BonusBoxPrizeView

describe('temporary device prize display', () => {
  it('names the extra device and its days', () => {
    expect(prizeLabel(devicePrize)).toBe('+1 устройство на 7 дн.')
  })

  it('needs a subscription and Remnawave sync', () => {
    expect(prizeRequiresSubscription(devicePrize)).toBe(true)
  })
})

describe('discount prize display', () => {
  it('says renewal for paying users and purchase for non-paying', () => {
    expect(prizeLabel({ type: 'NEXT_PURCHASE_DISCOUNT', value: 15, audience: 'PAYING' } as BonusBoxPrizeView))
      .toBe('−15% на продление')
    expect(prizeLabel({ type: 'NEXT_PURCHASE_DISCOUNT', value: 15, audience: 'ALL' } as BonusBoxPrizeView))
      .toBe('−15% на продление')
    expect(prizeLabel({ type: 'NEXT_PURCHASE_DISCOUNT', value: 15, audience: 'NON_PAYING' } as BonusBoxPrizeView))
      .toBe('−15% на покупку')
  })
})
