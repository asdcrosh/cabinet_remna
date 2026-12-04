import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}))

import { isClientAbortError, registerServerLogging } from './server-logging'
import { logError, logWarn } from './logger'

function clientAbort() {
  return Object.assign(new Error('aborted'), { code: 'ECONNRESET' })
}

describe('isClientAbortError', () => {
  it('recognises a client that closed the connection mid-request', () => {
    expect(isClientAbortError(clientAbort())).toBe(true)
  })

  it('does not treat other errors as client aborts', () => {
    expect(isClientAbortError(new Error('aborted'))).toBe(false)
    expect(isClientAbortError(Object.assign(new Error('boom'), { code: 'ECONNRESET' }))).toBe(false)
    expect(isClientAbortError(new TypeError('x is undefined'))).toBe(false)
    expect(isClientAbortError('aborted')).toBe(false)
  })
})

describe('registerServerLogging uncaughtException handler', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function captureUncaughtHandler() {
    const handlers = new Map<string, (arg: unknown) => void>()
    vi.spyOn(process, 'on').mockImplementation(((event: string, handler: (arg: unknown) => void) => {
      handlers.set(event, handler)
      return process
    }) as typeof process.on)
    registerServerLogging()
    const handler = handlers.get('uncaughtException')
    if (!handler) throw new Error('uncaughtException handler not registered')
    return handler
  }

  it('keeps the server running when a client aborts a request, and exits on real errors', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const handler = captureUncaughtHandler()

    handler(clientAbort())
    expect(exit).not.toHaveBeenCalled()
    expect(logWarn).toHaveBeenCalledWith('process.client_aborted', expect.any(Object))

    handler(new Error('real failure'))
    expect(logError).toHaveBeenCalledWith('process.uncaught_exception', expect.any(Error))
    expect(exit).toHaveBeenCalledWith(1)
  })
})
