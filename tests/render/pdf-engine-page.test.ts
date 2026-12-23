import { afterEach, describe, expect, it, vi } from 'vitest'

const launch = vi.fn()
vi.mock('playwright', () => ({ chromium: { launch } }))

import { installedBrowserPaths, pdfEngineForPage, resetEngineProbe } from '@/lib/render/pdf'

afterEach(() => {
  vi.useRealTimers()
  launch.mockReset()
  resetEngineProbe()
})

describe('pdfEngineForPage', () => {
  it('answers from disk, launching nothing, when Chrome or Edge is installed', async () => {
    for (const platform of ['darwin', 'win32']) {
      const env = { PROGRAMFILES: 'C:\\Program Files' } as unknown as NodeJS.ProcessEnv
      const edge = installedBrowserPaths(platform, env).find((f) => /edge/i.test(f))
      expect(edge).toBeTruthy()
      expect(await pdfEngineForPage(platform, env, (f) => f === edge)).toBe(true)
    }
    expect(launch).not.toHaveBeenCalled()
  })

  it('offers the install when no engine starts', async () => {
    launch.mockRejectedValue(new Error('missing'))
    expect(await pdfEngineForPage('darwin', process.env, () => false)).toBe(false)
  })

  it('never holds the page for a browser that hangs', async () => {
    vi.useFakeTimers()
    launch.mockReturnValue(new Promise(() => {}))
    const answer = pdfEngineForPage('darwin', process.env, () => false)
    await vi.advanceTimersByTimeAsync(1500)
    expect(await answer).toBe(true)
  })
})
