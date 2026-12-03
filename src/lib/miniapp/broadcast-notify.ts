import { escapeTelegramHtml as escape } from '@/lib/telegram-format'
import { miniAppBotCall } from './bot-api'
import { miniAppEnabled } from './config'

// Рассылка с кнопкой в раздел бота: обычный pipeline умеет только url-кнопки,
// поэтому такие кампании уходят через миниапп-бота с callback_data. Без фото —
// rich-сообщением, с фото — sendPhoto: rich-разметка не принимает file_id.
// Текст приходит уже отрендеренным (renderTelegramCustomEmoji).
export async function sendBroadcastBotMessage(telegramId: number, input: {
  text: string
  imageUrl?: string
  imageFileId?: string
  buttons: Array<{ label: string; data?: string; url?: string }>
}) {
  if (!miniAppEnabled()) return false
  // Каждая кнопка — отдельной строкой; ссылка или действие в боте.
  const inlineKeyboard = input.buttons.map((button) => [button.url
    ? { text: button.label, url: button.url, style: 'success' }
    : { text: button.label, callback_data: button.data, style: 'success' }])
  const richButtons = input.buttons.map((button) => `<tg-button-row>${button.url
    ? `<tg-button type="url" style="success" url="${escape(button.url)}">${escape(button.label)}</tg-button>`
    : `<tg-button type="callback_data" style="success" data="${escape(button.data ?? '')}">${escape(button.label)}</tg-button>`}</tg-button-row>`).join('')
  try {
    if (input.imageFileId) {
      await miniAppBotCall('sendPhoto', {
        chat_id: telegramId,
        photo: input.imageFileId,
        caption: input.text.slice(0, 1000),
        parse_mode: 'HTML',
        protect_content: true,
        reply_markup: {
          inline_keyboard: inlineKeyboard,
        },
      })
      return true
    }
    const html = [
      ...(input.imageUrl && /^https:\/\//.test(input.imageUrl) ? [`<img src="${escape(input.imageUrl)}">`] : []),
      `<p>${input.text.replace(/\n{2,}/g, '<br><br>').replace(/\n/g, '<br>')}</p>`,
      richButtons,
    ].join('')
    await miniAppBotCall('sendRichMessage', { chat_id: telegramId, rich_message: { html }, protect_content: true })
    return true
  } catch {
    return false
  }
}
