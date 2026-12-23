import { existsSync } from 'node:fs'

/**
 * Playwright is loaded lazily: importing this module must never require a
 * browser runtime to be present. The export routes import `buildFilename`
 * from here, and a host with no usable engine (a serverless function, a
 * machine with no browser at all) must still serve DOCX, plain text, and
 * the print fallback.
 *
 * The engine ladder: the user's own Chrome, then their Edge (present on
 * every Windows machine), then Playwright's downloaded Chromium if one was
 * ever installed. Driving an installed browser means one-click PDF with no
 * 150MB download for nearly everyone — and the document is still printed
 * from the same HTML the studio previews, so preview and output cannot
 * drift.
 */
const ENGINE_LADDER: (string | undefined)[] = ['chrome', 'msedge', undefined]

/**
 * The channel that worked, probed once per process. null = none of them.
 * On globalThis, not module scope: the export route, the Ajustes page and
 * the settings action that resets this each live in their own module
 * registry, and a module-level cache reset from one is untouched in the
 * others — the user installs Chromium, the card hides, and the export
 * keeps answering 503 until a restart.
 */
type Browser = Awaited<ReturnType<typeof import('playwright')['chromium']['launch']>>

const globalForPdf = globalThis as unknown as {
  __cvforgePdfEngine?: Promise<string | undefined | null> | null
  /** One warm browser shared by every export, closed after IDLE_CLOSE_MS. */
  __cvforgePdfBrowser?: Promise<Browser> | null
  __cvforgePdfIdle?: ReturnType<typeof setTimeout>
  /** Tail of the render queue: exports run one at a time. */
  __cvforgePdfQueue?: Promise<unknown>
}

/** A browser idle this long is closed; the next export launches a new one. */
const IDLE_CLOSE_MS = 60_000

/** Never longer than this for one document: a hung browser must not pin the request. */
const PDF_TIMEOUT_MS = 60_000

async function probeEngine(): Promise<string | undefined | null> {
  const { chromium } = await import('playwright')
  for (const channel of ENGINE_LADDER) {
    try {
      const browser = await chromium.launch(channel ? { channel } : {})
      await browser.close()
      return channel
    } catch {
      // This rung is missing; try the next one.
    }
  }
  return null
}

function resolvedEngine(): Promise<string | undefined | null> {
  globalForPdf.__cvforgePdfEngine ??= probeEngine().catch(() => null)
  return globalForPdf.__cvforgePdfEngine
}

export async function isPdfEngineAvailable(): Promise<boolean> {
  return (await resolvedEngine()) !== null
}

/** Where Chrome and Edge install themselves, per system. */
export function installedBrowserPaths(platform: string, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]
  }
  if (platform === 'win32') {
    return [env.LOCALAPPDATA, env.PROGRAMFILES, env['PROGRAMFILES(X86)']].flatMap((base) =>
      base
        ? [
            `${base}\\Google\\Chrome\\Application\\chrome.exe`,
            `${base}\\Microsoft\\Edge\\Application\\msedge.exe`,
          ]
        : [],
    )
  }
  return ['/opt/google/chrome/chrome', '/opt/microsoft/msedge/msedge']
}

/** How long a page may wait to learn whether an engine exists. */
const PAGE_WAIT_MS = 1500

/**
 * For a page that only decides whether to offer the install. The full probe
 * launches a whole browser, which on a busy or just-started computer held
 * Ajustes blank for over 20 s (seen on a clean Mac, 2026-12-23). An installed
 * browser is answered from disk; otherwise the page waits a moment and, still
 * unsure, offers nothing. The next visit has the answer.
 * The platform is an argument: the bundler folds a comparison with
 * process.platform to the machine that builds.
 */
export async function pdfEngineForPage(
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = existsSync,
): Promise<boolean> {
  if (installedBrowserPaths(platform, env).some((file) => exists(file))) return true
  let timer: ReturnType<typeof setTimeout> | undefined
  const unsure = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), PAGE_WAIT_MS)
  })
  return Promise.race([isPdfEngineAvailable(), unsure]).finally(() => clearTimeout(timer))
}

/** A fresh Chromium install becomes visible without restarting the server. */
export function resetEngineProbe(): void {
  globalForPdf.__cvforgePdfEngine = null
}

/**
 * Prints the same HTML the studio previews. When no engine exists the caller
 * falls back to the browser's own print dialog against that identical
 * template — different button, same document.
 */
export function renderPdf(html: string): Promise<Buffer> {
  // One at a time. Every export used to launch its own browser with no cap,
  // so the Studio preview plus a download — or a few quick clicks — ran
  // several full browsers at once on the buyer's laptop.
  const run = (globalForPdf.__cvforgePdfQueue ?? Promise.resolve()).then(() => renderOne(html))
  globalForPdf.__cvforgePdfQueue = run.catch(() => undefined)
  return run
}

async function warmBrowser(): Promise<Browser> {
  const existing = globalForPdf.__cvforgePdfBrowser
  if (existing) {
    const browser = await existing.catch(() => null)
    if (browser?.isConnected()) return browser
  }
  const channel = await resolvedEngine()
  if (channel === null) throw new Error('no PDF engine available')
  const { chromium } = await import('playwright')
  const launching = chromium.launch(channel ? { channel } : {})
  globalForPdf.__cvforgePdfBrowser = launching
  try {
    return await launching
  } catch (error) {
    // The engine that once answered the probe is gone (an update in
    // progress, an uninstall). Forget it, so the next request re-probes and
    // the route can fall back to the print dialog instead of a 500.
    globalForPdf.__cvforgePdfBrowser = null
    resetEngineProbe()
    throw error
  }
}

async function closeBrowser(): Promise<void> {
  const pending = globalForPdf.__cvforgePdfBrowser
  globalForPdf.__cvforgePdfBrowser = null
  const browser = await pending?.catch(() => null)
  await browser?.close().catch(() => undefined)
}

async function renderOne(html: string): Promise<Buffer> {
  clearTimeout(globalForPdf.__cvforgePdfIdle)
  const browser = await warmBrowser()
  let timer: ReturnType<typeof setTimeout> | undefined
  let wedged = false
  const page = await browser.newPage()
  try {
    await page.setContent(html, { waitUntil: 'load' })
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        wedged = true
        reject(new Error('PDF render timed out'))
      }, PDF_TIMEOUT_MS)
    })
    return await Promise.race([
      page.pdf({
        format: 'A4',
        printBackground: false,
        margin: { top: '16mm', bottom: '16mm', left: '15mm', right: '15mm' },
      }),
      timeout,
    ])
  } finally {
    clearTimeout(timer)
    if (wedged) {
      // A browser that hung once is not trusted with the next document, and
      // a polite page.close() on it could hang too: close it outright.
      await closeBrowser()
    } else {
      await page.close().catch(() => undefined)
      globalForPdf.__cvforgePdfIdle = setTimeout(() => void closeBrowser(), IDLE_CLOSE_MS)
      // Never what keeps the process alive: quitting Rumbo must not wait a minute.
      globalForPdf.__cvforgePdfIdle.unref?.()
    }
  }
}

// Lives in its own module so a DOCX export (and the browser edition) can
// name a file without loading the PDF engine.
export { buildFilename } from './filename'
