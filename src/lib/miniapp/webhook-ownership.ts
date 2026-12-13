import { miniAppBotCall } from './bot-api'
import { miniAppEnabled } from './config'

type WebhookInfo = {
  url?: string
  allowed_updates?: string[]
}

const defaultAllowedUpdates = [
  'message',
  'inline_query',
  'callback_query',
  'widget_query',
  'pre_checkout_query',
  'my_chat_member',
  'chat_member',
  'business_message',
]

export async function reconcileMiniAppWebhook(force = false): Promise<boolean> {
  if (!miniAppEnabled()) return false

  const secret = process.env.TELEGRAM_MINIAPP_WEBHOOK_SECRET?.trim()
  const appUrl = process.env.APP_URL?.trim()
  if (!secret || !appUrl) throw new Error('Mini App webhook is not configured')

  const expectedUrl = new URL('/api/telegram-miniapp/webhook', appUrl)
  if (expectedUrl.protocol !== 'https:') throw new Error('Mini App webhook requires HTTPS')

  const current = await miniAppBotCall<WebhookInfo>('getWebhookInfo', {})
  if (!force && current.url === expectedUrl.href && defaultAllowedUpdates.every((update) => current.allowed_updates?.includes(update))) {
    return false
  }

  const allowedUpdates = current.allowed_updates?.length
    ? [...new Set([...current.allowed_updates, ...defaultAllowedUpdates])]
    : defaultAllowedUpdates

  const updated = await miniAppBotCall<boolean>('setWebhook', {
    url: expectedUrl.href,
    secret_token: secret,
    allowed_updates: allowedUpdates,
    drop_pending_updates: false,
  })
  if (!updated) throw new Error('Mini App webhook could not be updated')

  const verified = await miniAppBotCall<WebhookInfo>('getWebhookInfo', {})
  if (verified.url !== expectedUrl.href || !defaultAllowedUpdates.every((update) => verified.allowed_updates?.includes(update))) {
    throw new Error('Mini App webhook ownership could not be verified')
  }
  return true
}
