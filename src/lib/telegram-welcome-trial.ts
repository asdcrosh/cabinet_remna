import { logWarn } from '@/lib/logger'
import {
  AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS,
  grantWelcomeTrial,
  notifyWelcomeTrialReady,
  welcomeTrialDurationDays,
  welcomeTrialReadyText,
} from '@/lib/welcome-trial'

// Автовыдача пробного при входе через Telegram: /start в боте и вход в мини-приложение.
// null — пробный не выдан; иначе notice с текстом «VPN готов» для экрана «Подключение».
// Сбой выдачи или уведомления не ломает вход.
export async function grantTelegramWelcomeTrial(
  userId: string,
  channel: 'BOT' | 'MINIAPP',
  logEvent: string
): Promise<{ notice?: string } | null> {
  let issued: { notice?: string } | null = null
  try {
    const trial = await grantWelcomeTrial({
      userId,
      channel,
      maxAccountAgeDays: AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS,
    })
    if (trial.status === 'ineligible') return null
    issued = {}
    const durationDays = await welcomeTrialDurationDays(trial)
    if (durationDays) {
      const { title, body } = welcomeTrialReadyText(durationDays)
      issued.notice = `${title}. ${body}`
    }
    await notifyWelcomeTrialReady(userId, trial)
  } catch (error) {
    logWarn(logEvent, {
      userId,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }
  return issued
}
