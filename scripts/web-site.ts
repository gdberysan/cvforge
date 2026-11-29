/**
 * Assembles what the host serves (runs after `next build web` and
 * scripts/web-csp.ts): the landing page at the root and the app under its
 * base path, with the host's rules for both.
 *
 *   web/site/index.html      the landing page (web/landing/index.html) + its CSP
 *   web/site/favicon.svg     the mark
 *   web/site/app/…           the static export (web/out, built with basePath /app)
 *   web/site/_headers        Cloudflare Pages / the local server
 *   web/site/_redirects      the same, for one-page-per-id rewrites
 *   web/site/vercel.json     the same rules for Vercel (rumbo.korven.dev)
 *   web/site/version.json    the desktop app's update notice, for cvforge.korven.dev
 *
 * cvforge.korven.dev is retired onto this project: every path redirects here,
 * except /version.json, which installed desktop copies read once a day. It is
 * served byte for byte from web/landing/legacy/version.json; bump it there when
 * a desktop release should be offered.
 *
 * The landing's policy is stricter than the app's: no network but the visit
 * counter (when its token is set), and scripts only by hash. Its type is served from the site itself.
 */
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildSync } from 'esbuild'
import { inlineHashes } from './web-csp'

const OUT = path.join('web', 'out')
const SITE = path.join('web', 'site')
const BASE = process.env.WEB_BASE ?? '/app'

/**
 * Visit counting on the landing pages only (never under /app/, beside the
 * key): Cloudflare Web Analytics, free, cookieless, nothing that identifies
 * a person. The privacy page says so ("privacy.none.body"). Empty env = off.
 */
// Site "rumbo.korven.dev" in Cloudflare Web Analytics (owner's account, added
// 2026-11-25). Public by design: it is in every page it counts.
export const CF_BEACON_TOKEN = process.env.CF_BEACON_TOKEN ?? '10e06069bd304462b72370e3c4db0c12'
const BEACON_SCRIPT = 'https://static.cloudflareinsights.com/beacon.min.js'
const BEACON_REPORT = 'https://cloudflareinsights.com'

export function beaconTag(token: string): string {
  return `<script type="module" src="${BEACON_SCRIPT}" data-cf-beacon='${JSON.stringify({ token })}'></script>`
}

export function landingPolicy(hashes: string[], beacon = false): string {
  return [
    "default-src 'self'",
    `script-src ${hashes.map((h) => `'sha256-${h}'`).join(' ')}${beacon ? ` ${BEACON_SCRIPT}` : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data:",
    beacon ? `connect-src ${BEACON_REPORT}` : "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/** Cloudflare's _headers, read as [path, {name: value}] rules. */
export function parseHeaders(text: string): [string, Record<string, string>][] {
  const rules: [string, Record<string, string>][] = []
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    if (!/^\s/.test(line)) rules.push([line.trim(), {}])
    else {
      const i = line.indexOf(':')
      const last = rules[rules.length - 1]
      if (last) last[1][line.slice(0, i).trim()] = line.slice(i + 1).trim()
    }
  }
  return rules
}

/** The app's paths move under the base; the catch-all keeps covering the whole site. */
export const underBase = (p: string, base = BASE) => (p === '/*' ? p : `${base}${p}`)

/**
 * "/application/*\/gaps/*" -> Vercel's "/app/application/:p1/gaps/:p2(.*)". A
 * middle "*" is one segment; the last one takes the rest, trailing slash
 * included (Vercel matches "/x/" against it; a bare ":p*" did not).
 */
export function vercelSource(pattern: string): string {
  let n = 0
  const parts = pattern
    .split('/')
    .map((seg, i, all) => (seg === '*' ? `:p${++n}${i === all.length - 1 ? '(.*)' : ''}` : seg))
  return parts.join('/')
}

/**
 * The landing's extension card. Until the Chrome Web Store has it, the card
 * shows what is true today (every block between EXTENSION markers: its
 * "coming soon" status and how to bring a posting in without it), never
 * install steps for something nobody can install yet. Once there is a store
 * page those blocks go and the steps (between EXTENSION-LIVE) appear, with
 * the store button where STORE-BUTTON stands.
 */
export function withStore(html: string, store: string, label = 'Agregar a Chrome'): string {
  const button = `<a class="btn" href="${store}" target="_blank" rel="noreferrer">${label}</a>`
  return html
    .replace(/<!--EXTENSION-->([\s\S]*?)<!--\/EXTENSION-->/g, (_, soon: string) =>
      store ? '' : soon,
    )
    .replace(/<!--EXTENSION-LIVE-->([\s\S]*?)<!--\/EXTENSION-LIVE-->/, (_, live: string) =>
      store ? live.replace('<!--STORE-BUTTON-->', button) : '',
    )
}

const SITE_URL = 'https://rumbo.korven.dev'

const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()

/** The visible common questions, read back from the page: the structured data can't drift from them. */
export function faqOf(html: string): { q: string; a: string }[] {
  const list = html.match(/<ul class="faq">([\s\S]*?)<\/ul>/)?.[1] ?? ''
  return [...list.matchAll(/<li><h3>([\s\S]*?)<\/h3><p>([\s\S]*?)<\/p><\/li>/g)].map((m) => ({
    q: textOf(m[1] ?? ''),
    a: textOf(m[2] ?? ''),
  }))
}

/**
 * What search engines and AI assistants read about the page (schema.org,
 * JSON-LD), built from the page itself: its title, description, questions
 * and film. No offer or price: "free" would be wrong, people pay the AI.
 */
export function structuredData(html: string): string {
  const lang = html.match(/<html lang="([a-z]+)"/)?.[1] ?? 'es'
  const url = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? `${SITE_URL}/`
  const title = textOf(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? 'Rumbo')
  const description = html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? ''
  const org = {
    '@type': 'Organization',
    '@id': 'https://korven.dev/#org',
    name: 'Korven',
    url: 'https://korven.dev',
  }
  const graph: Record<string, unknown>[] = [
    org,
    {
      '@type': 'Person',
      '@id': `${SITE_URL}/#maker`,
      name: 'Gerardo',
      worksFor: { '@id': org['@id'] },
    },
    {
      '@type': 'WebSite',
      '@id': `${SITE_URL}/#website`,
      url: `${SITE_URL}/`,
      name: 'Rumbo',
      inLanguage: ['es', 'en'],
      publisher: { '@id': org['@id'] },
    },
    {
      '@type': 'WebApplication',
      '@id': `${SITE_URL}/#app`,
      name: 'Rumbo',
      url: `${SITE_URL}/app/`,
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web browser',
      browserRequirements: 'Requires JavaScript',
      description,
      inLanguage: ['es', 'en'],
      creator: { '@id': `${SITE_URL}/#maker` },
      publisher: { '@id': org['@id'] },
      sameAs: ['https://github.com/gdberysan/cvforge'],
    },
    {
      '@type': 'WebPage',
      '@id': `${url}#page`,
      url,
      name: title,
      description,
      inLanguage: lang,
      isPartOf: { '@id': `${SITE_URL}/#website` },
      about: { '@id': `${SITE_URL}/#app` },
      primaryImageOfPage: html.match(/<meta property="og:image" content="([^"]+)"/)?.[1],
    },
  ]
  const faq = faqOf(html)
  if (faq.length)
    graph.push({
      '@type': 'FAQPage',
      '@id': `${url}#faq`,
      inLanguage: lang,
      isPartOf: { '@id': `${url}#page` },
      mainEntity: faq.map(({ q, a }) => ({
        '@type': 'Question',
        name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    })
  const video = html.match(/<video[^>]*>/)?.[0]
  if (video) {
    const attr = (n: string) => video.match(new RegExp(`\\s${n}="([^"]*)"`))?.[1] ?? ''
    graph.push({
      '@type': 'VideoObject',
      '@id': `${url}#film`,
      name: lang === 'es' ? 'Rumbo en 33 segundos' : 'Rumbo in 33 seconds',
      description: attr('aria-label'),
      thumbnailUrl: `${SITE_URL}${attr('poster')}`,
      contentUrl: `${SITE_URL}${attr('src')}`,
      uploadDate: '2026-11-26',
      duration: 'PT33S',
      // The film is in Spanish on both pages (the English one says so).
      inLanguage: 'es',
    })
  }
  // "<" escaped: a value can never close the script element.
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(
    /</g,
    '\\u003c',
  )
  return `<script type="application/ld+json">${json}</script>`
}

/** The app is for people, not search results: everything under it but the privacy page says noindex. */
export const APP_NOINDEX = {
  source: '/app/((?!privacidad/).*)',
  headers: [{ key: 'X-Robots-Tag', value: 'noindex' }],
}

/** A landing page as served: the store button filled in, its own CSP first in <head>. */
function landingPage(file: string, store: string, label?: string): string {
  const beacon = /^[0-9a-f]{32}$/.test(CF_BEACON_TOKEN)
  let html = withStore(readFileSync(file, 'utf8'), store, label)
  html = html.replace('</head>', `${structuredData(html)}\n</head>`)
  if (beacon) html = html.replace('</body>', `${beaconTag(CF_BEACON_TOKEN)}\n</body>`)
  const meta = `<meta http-equiv="Content-Security-Policy" content="${landingPolicy(inlineHashes(html), beacon)}">`
  return html.replace('<head>', `<head>\n${meta}`)
}

/** The retired address: everything to Rumbo, except the update notice. */
export const LEGACY_HOST = 'cvforge.korven.dev'
export const LEGACY_REDIRECT = {
  source: '/((?!version\\.json$).*)',
  has: [{ type: 'host', value: LEGACY_HOST }],
  destination: 'https://rumbo.korven.dev/',
  permanent: true,
}
/** The free trial's routes: the app's SDK posts to /trial/v1/messages. */
export const TRIAL_REWRITES = [
  { source: '/trial/start{/}?', destination: '/api/trial?op=start' },
  { source: '/trial/status{/}?', destination: '/api/trial?op=status' },
  { source: '/trial/v1/messages{/}?', destination: '/api/trial?op=messages' },
  { source: '/trial/ops{/}?', destination: '/api/trial?op=ops' },
]
const LEGACY_HEADERS = [
  { key: 'Access-Control-Allow-Origin', value: '*' },
  { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
]

if (process.argv[1]?.endsWith('web-site.ts')) {
  rmSync(SITE, { recursive: true, force: true })
  mkdirSync(SITE, { recursive: true })
  cpSync(OUT, path.join(SITE, BASE.replace(/^\//, '')), { recursive: true })

  // The landing in Spanish at the root and in English at /en/; one stylesheet.
  // The extension's store page, once approved: until then each says it is coming.
  const store = process.env.RUMBO_EXTENSION_URL ?? ''
  writeFileSync(
    path.join(SITE, 'index.html'),
    landingPage(path.join('web', 'landing', 'index.html'), store),
  )
  mkdirSync(path.join(SITE, 'en'), { recursive: true })
  writeFileSync(
    path.join(SITE, 'en', 'index.html'),
    landingPage(path.join('web', 'landing', 'en', 'index.html'), store, 'Add to Chrome'),
  )
  copyFileSync(path.join('web', 'landing', 'landing.css'), path.join(SITE, 'landing.css'))
  copyFileSync(path.join('web', 'app', 'icon.svg'), path.join(SITE, 'favicon.svg'))
  // For search engines and AI assistants: what to crawl, which pages exist, a plain summary.
  for (const f of ['robots.txt', 'sitemap.xml', 'llms.txt'])
    copyFileSync(path.join('web', 'landing', f), path.join(SITE, f))
  // IndexNow (Bing, which ChatGPT search and Copilot read; Yandex, Seznam…): the key
  // proves the site is ours when scripts/indexnow.ts announces changed pages.
  const indexNowKey = readFileSync(path.join('web', 'landing', 'indexnow-key.txt'), 'utf8').trim()
  writeFileSync(path.join(SITE, `${indexNowKey}.txt`), indexNowKey)
  // The link preview LinkedIn and others show (og:image on each landing).
  for (const og of ['og.jpg', 'og-en.jpg'])
    copyFileSync(path.join('web', 'landing', og), path.join(SITE, og))
  cpSync(path.join('web', 'landing', 'fonts'), path.join(SITE, 'fonts'), { recursive: true })
  // The 24-second film on the Spanish landing (dist/marketing/autoplay/source).
  cpSync(path.join('web', 'landing', 'video'), path.join(SITE, 'video'), { recursive: true })
  copyFileSync(
    path.join('web', 'landing', 'legacy', 'version.json'),
    path.join(SITE, 'version.json'),
  )

  const headers = parseHeaders(readFileSync(path.join(OUT, '_headers'), 'utf8')).map(
    ([p, h]) => [underBase(p), h] as const,
  )
  writeFileSync(
    path.join(SITE, '_headers'),
    `# Generated by scripts/web-site.ts.\n${headers
      .map(
        ([p, h]) =>
          `${p}\n${Object.entries(h)
            .map(([k, v]) => `  ${k}: ${v}`)
            .join('\n')}`,
      )
      .join('\n\n')}\n`,
  )
  const redirects = readFileSync(path.join(OUT, '_redirects'), 'utf8')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.trim().split(/\s+/))
    .map(([from = '', to = '', code = '200']) => [`${BASE}${from}`, `${BASE}${to}`, code] as const)
  writeFileSync(
    path.join(SITE, '_redirects'),
    `# Generated by scripts/web-site.ts.\n${redirects.map((r) => r.join('  ')).join('\n')}\n`,
  )

  // The free trial's one server function (web/trial): bundled to a single
  // file with no dependencies, so Vercel runs it as-is.
  mkdirSync(path.join(SITE, 'api'), { recursive: true })
  buildSync({
    entryPoints: [path.join('web', 'trial', 'vercel-entry.ts')],
    outfile: path.join(SITE, 'api', 'trial.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'warning',
  })

  writeFileSync(
    path.join(SITE, 'vercel.json'),
    `${JSON.stringify(
      {
        $schema: 'https://openapi.vercel.sh/vercel.json',
        trailingSlash: true,
        headers: [
          ...headers.map(([p, h]) => ({
            source: p === '/*' ? '/(.*)' : p.replace(/\*$/, '(.*)'),
            headers: Object.entries(h).map(([key, value]) => ({ key, value })),
          })),
          { source: '/version.json', headers: LEGACY_HEADERS },
          APP_NOINDEX,
        ],
        redirects: [LEGACY_REDIRECT],
        functions: { 'api/trial.mjs': { maxDuration: 800 } },
        rewrites: [
          ...TRIAL_REWRITES,
          ...redirects.map(([from, to]) => ({ source: vercelSource(from), destination: to })),
        ],
      },
      null,
      2,
    )}\n`,
  )
  console.log(`site: landing + ${BASE}/ -> ${SITE}`)
}
