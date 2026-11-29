import { describe, expect, it } from 'vitest'
import {
  APP_NOINDEX,
  beaconTag,
  faqOf,
  LEGACY_REDIRECT,
  landingPolicy,
  parseHeaders,
  structuredData,
  underBase,
  vercelSource,
  withStore,
} from '@/scripts/web-site'

describe('the host rules for rumbo.korven.dev', () => {
  it('rewrite every id to the one built page, trailing slash included', () => {
    expect(vercelSource('/app/application/*/gaps/*')).toBe('/app/application/:p1/gaps/:p2(.*)')
    expect(vercelSource('/app/application/*')).toBe('/app/application/:p1(.*)')
  })

  it('move the app paths under the base and keep the catch-all', () => {
    expect(underBase('/worker/*')).toBe('/app/worker/*')
    expect(underBase('/*')).toBe('/*')
  })

  it('read Cloudflare _headers into rules', () => {
    expect(parseHeaders('/*\n  X-A: 1\n\n/sw.js\n  X-B: 2\n')).toEqual([
      ['/*', { 'X-A': '1' }],
      ['/sw.js', { 'X-B': '2' }],
    ])
  })

  it('let the landing reach nothing outside the site', () => {
    const policy = landingPolicy(['abc'])
    expect(policy).toContain("connect-src 'none'")
    expect(policy).toContain("font-src 'self'")
    expect(policy).not.toMatch(/googleapis|gstatic/)
  })

  it('let the visit counter reach only its own two Cloudflare hosts', () => {
    const policy = landingPolicy(['abc'], true)
    expect(policy).toContain('connect-src https://cloudflareinsights.com;')
    expect(policy).toMatch(
      /script-src 'sha256-abc' https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js;/,
    )
    expect(beaconTag('a'.repeat(32))).toContain(`data-cf-beacon='{"token":"${'a'.repeat(32)}"}'`)
  })

  it('send the retired address to Rumbo, except the desktop update notice', () => {
    const re = new RegExp(`^${LEGACY_REDIRECT.source}$`)
    expect(re.test('/')).toBe(true)
    expect(re.test('/pipeline')).toBe(true)
    expect(re.test('/version.json')).toBe(false)
    expect(LEGACY_REDIRECT.has).toEqual([{ type: 'host', value: 'cvforge.korven.dev' }])
  })

  const card =
    '<h3>x</h3><!--EXTENSION--><p class="soon-tag">Muy pronto</p><!--/EXTENSION-->' +
    '<!--EXTENSION--><p>Mientras tanto: pégala en Analizar.</p><!--/EXTENSION-->' +
    '<!--EXTENSION-LIVE--><ol><li>Agrega Rumbo a Chrome.</li></ol><!--STORE-BUTTON--><!--/EXTENSION-LIVE-->'

  it('show no install steps until the store has the extension', () => {
    expect(withStore(card, '')).toBe(
      '<h3>x</h3><p class="soon-tag">Muy pronto</p><p>Mientras tanto: pégala en Analizar.</p>',
    )
  })

  it('swap the status for the steps and a store link once it is there', () => {
    const live = withStore(card, 'https://chromewebstore.google.com/detail/rumbo/abc')
    expect(live).toContain('<li>Agrega Rumbo a Chrome.</li>')
    expect(live).toContain('href="https://chromewebstore.google.com/detail/rumbo/abc"')
    expect(live).not.toContain('Muy pronto')
    expect(live).not.toContain('Mientras tanto')
    expect(live).not.toContain('<!--')
  })

  it('label the store button in the page language', () => {
    expect(withStore(card, 'https://x', 'Add to Chrome')).toContain('>Add to Chrome</a>')
  })

  it('keep both landing pages wired for that swap', async () => {
    const { readFileSync } = await import('node:fs')
    for (const [page, step] of [
      ['web/landing/index.html', 'Agrega Rumbo a Chrome.'],
      ['web/landing/en/index.html', 'Add Rumbo to Chrome.'],
    ]) {
      const html = readFileSync(page, 'utf8')
      expect(html).toContain(step)
      expect(withStore(html, '')).not.toContain(step)
      expect(withStore(html, 'https://x')).toContain(step)
      expect(withStore(html, 'https://x')).toContain('href="https://x"')
    }
  })
})

describe('the landing pages as a shared link', () => {
  it('give LinkedIn a large preview image that exists, in each language', async () => {
    const { existsSync, readFileSync } = await import('node:fs')
    for (const [page, img] of [
      ['web/landing/index.html', 'og.jpg'],
      ['web/landing/en/index.html', 'og-en.jpg'],
    ]) {
      const html = readFileSync(page, 'utf8')
      expect(html).toContain(`<meta property="og:image" content="https://rumbo.korven.dev/${img}">`)
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image">')
      expect(existsSync(`web/landing/${img}`)).toBe(true)
      // Users pay the AI they use: only the trial is free.
      expect(html).not.toMatch(/content="[^"]*\b(Gratis|Free)\.(\s|")/)
    }
  })
})

describe('the landing pages for search engines and AI assistants', () => {
  it('describe each page in structured data built from what the page shows', async () => {
    const { readFileSync } = await import('node:fs')
    for (const [page, url] of [
      ['web/landing/index.html', 'https://rumbo.korven.dev/'],
      ['web/landing/en/index.html', 'https://rumbo.korven.dev/en/'],
    ]) {
      const html = readFileSync(page, 'utf8')
      expect(html).toContain(`<link rel="canonical" href="${url}">`)
      const faq = faqOf(html)
      expect(faq.length).toBeGreaterThanOrEqual(5)
      const tag = structuredData(html)
      const data = JSON.parse(
        tag.replace(/^<script type="application\/ld\+json">|<\/script>$/g, ''),
      )
      const types = data['@graph'].map((n: { '@type': string }) => n['@type'])
      expect(types).toEqual(
        expect.arrayContaining(['WebSite', 'WebApplication', 'WebPage', 'FAQPage']),
      )
      const asked = data['@graph'].find((n: { '@type': string }) => n['@type'] === 'FAQPage')
      expect(asked.mainEntity.map((q: { name: string }) => q.name)).toEqual(faq.map((f) => f.q))
      // People pay the AI they use: no offer, no price, no "free".
      expect(tag).not.toMatch(/"offers"|"price"/)
    }
  })

  it('keep a value from closing the script element', () => {
    const html =
      '<html lang="es"><title>a</title><ul class="faq"><li><h3>¿x?</h3><p>a </script> b</p></li></ul>'
    expect(structuredData(html)).not.toContain('</script> b')
  })

  it('keep the app out of search results, but not its privacy page', () => {
    const re = new RegExp(`^${APP_NOINDEX.source}$`)
    expect(re.test('/app/')).toBe(true)
    expect(re.test('/app/settings/')).toBe(true)
    expect(re.test('/app/privacidad/')).toBe(false)
  })

  it('point crawlers at the sitemap without hiding the app from them', async () => {
    const { readFileSync } = await import('node:fs')
    const robots = readFileSync('web/landing/robots.txt', 'utf8')
    expect(robots).toContain('Sitemap: https://rumbo.korven.dev/sitemap.xml')
    // A Disallow would stop crawlers from ever reading the app's noindex.
    expect(robots).not.toMatch(/^Disallow: \/app\//m)
    expect(readFileSync('web/landing/llms.txt', 'utf8')).not.toMatch(/\bfree\b(?!-)/i)
  })
})
