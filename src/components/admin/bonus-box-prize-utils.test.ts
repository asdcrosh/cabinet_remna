import { describe, expect, it } from 'vitest'
import { formatPrizeChance } from './bonus-box-prize-utils'

describe('formatPrizeChance', () => {
  it('shows the own-pool chance for a single-audience prize', () => {
    expect(formatPrizeChance({ audience: 'PAYING', chanceByAudience: { PAYING: 0.75, NON_PAYING: 0 } })).toBe('75.0%')
    expect(formatPrizeChance({ audience: 'NON_PAYING', chanceByAudience: { PAYING: 0, NON_PAYING: 0.5 } })).toBe('50.0%')
  })

  it('shows both pools for an ALL prize', () => {
    expect(formatPrizeChance({ audience: 'ALL', chanceByAudience: { PAYING: 0.25, NON_PAYING: 0.5 } }))
      .toBe('платящим 25.0% · без оплаты 50.0%')
  })
})
