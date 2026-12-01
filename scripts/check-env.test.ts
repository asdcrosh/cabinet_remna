import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const script = path.resolve(__dirname, 'check-env.mjs')

function checkEnv(env: Record<string, string>) {
  // Пустой каталог: .env проекта не подмешивается.
  const cwd = mkdtempSync(path.join(tmpdir(), 'check-env-'))
  return spawnSync(process.execPath, [script], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', NODE_ENV: 'development', DATABASE_URL: 'postgres://x', JWT_SECRET: 'local-test-jwt-secret-with-enough-length-1234567890', ...env },
  })
}

describe('check-env VPN_CONNECTION_SYNC_INTERVAL_SECONDS', () => {
  it('rejects a zero interval because the worker reads it as a positive integer', () => {
    const result = checkEnv({ VPN_CONNECTION_SYNC_INTERVAL_SECONDS: '0' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('VPN_CONNECTION_SYNC_INTERVAL_SECONDS must be a positive integer')
  })

  it('accepts a positive interval', () => {
    const result = checkEnv({ VPN_CONNECTION_SYNC_INTERVAL_SECONDS: '600' })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })
})
