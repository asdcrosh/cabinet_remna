import { logError, logInfo, logWarn } from './logger'

let registered = false

// Клиент закрыл соединение посреди запроса (Node: «aborted», ECONNRESET).
// Это не сбой сервера: процесс должен жить дальше.
export function isClientAbortError(error: unknown): boolean {
  return error instanceof Error
    && error.message === 'aborted'
    && (error as NodeJS.ErrnoException).code === 'ECONNRESET'
}

export function registerServerLogging() {
  if (registered) return
  registered = true

  logInfo('app.boot', {
    nodeEnv: process.env.NODE_ENV,
    requestLogs: process.env.APP_REQUEST_LOGS || 'false',
    logLevel: process.env.APP_LOG_LEVEL || null,
  })

  process.on('unhandledRejection', (reason) => {
    logError('process.unhandled_rejection', reason)
  })

  process.on('uncaughtException', (error) => {
    if (isClientAbortError(error)) {
      logWarn('process.client_aborted', { message: error.message })
      return
    }
    logError('process.uncaught_exception', error)
    process.exit(1)
  })
}
