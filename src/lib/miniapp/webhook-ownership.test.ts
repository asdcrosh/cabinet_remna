import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reconcileMiniAppWebhook } from './webhook-ownership'
import { miniAppBotCall } from './bot-api'

vi.mock('./bot-api', () => ({ miniAppBotCall: vi.fn() }))

const botCall = vi.mocked(miniAppBotCall)
const cabinetUrl = 'https://cabinet.example.test/api/telegram-miniapp/webhook'

describe('Telegram webhook ownership', () => {
  beforeEach(() => {
    vi.stubEnv('TELEGRAM_MINIAPP_ENABLED', 'true')
    vi.stubEnv('APP_URL', 'https://cabinet.example.test')
    vi.stubEnv('TELEGRAM_MINIAPP_WEBHOOK_SECRET', 'webhook-secret')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('restores Cabinet after the legacy bot takes the webhook and retains queued updates', async () => {
    botCall
      .mockResolvedValueOnce({ url: 'https://legacy.example.test/api/v1/telegram', allowed_updates: ['message', 'callback_query'] })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ url: cabinetUrl, allowed_updates: ['message', 'inline_query', 'callback_query', 'widget_query', 'pre_checkout_query', 'my_chat_member', 'chat_member', 'business_message'] })

    expect(await reconcileMiniAppWebhook()).toBe(true)
    expect(botCall).toHaveBeenNthCalledWith(2, 'setWebhook', {
      url: cabinetUrl,
      secret_token: 'webhook-secret',
      allowed_updates: ['message', 'callback_query', 'inline_query', 'widget_query', 'pre_checkout_query', 'my_chat_member', 'chat_member', 'business_message'],
      drop_pending_updates: false,
    })
  })

  it('does not re-register an already correct webhook', async () => {
    botCall.mockResolvedValueOnce({ url: cabinetUrl, allowed_updates: ['message', 'inline_query', 'callback_query', 'widget_query', 'pre_checkout_query', 'my_chat_member', 'chat_member', 'business_message'] })
    expect(await reconcileMiniAppWebhook()).toBe(false)
    expect(botCall).toHaveBeenCalledTimes(1)
  })

  it('repairs a webhook that cannot receive Stars checkout events', async () => {
    botCall
      .mockResolvedValueOnce({ url: cabinetUrl, allowed_updates: ['message'] })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ url: cabinetUrl, allowed_updates: ['message', 'inline_query', 'callback_query', 'widget_query', 'pre_checkout_query', 'my_chat_member', 'chat_member', 'business_message'] })
    expect(await reconcileMiniAppWebhook()).toBe(true)
  })

  it('stays idle when the Mini App is disabled', async () => {
    vi.stubEnv('TELEGRAM_MINIAPP_ENABLED', 'false')
    expect(await reconcileMiniAppWebhook()).toBe(false)
    expect(botCall).not.toHaveBeenCalled()
  })

  it('re-registers the configured secret when the worker restarts', async () => {
    botCall
      .mockResolvedValueOnce({ url: cabinetUrl, allowed_updates: ['message', 'inline_query', 'callback_query', 'widget_query', 'pre_checkout_query', 'my_chat_member', 'chat_member', 'business_message'] })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ url: cabinetUrl, allowed_updates: ['message', 'inline_query', 'callback_query', 'widget_query', 'pre_checkout_query', 'my_chat_member', 'chat_member', 'business_message'] })
    expect(await reconcileMiniAppWebhook(true)).toBe(true)
    expect(botCall).toHaveBeenCalledWith('setWebhook', expect.objectContaining({ secret_token: 'webhook-secret' }))
  })
})
