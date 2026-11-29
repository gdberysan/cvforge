/**
 * Tells IndexNow search engines (Bing, and through it ChatGPT search and
 * Copilot; Yandex, Seznam, Naver) that Rumbo's public pages changed. Run it
 * after a deploy that changes the landing: `npx tsx scripts/indexnow.ts`.
 * The key is public by design: it is served at /<key>.txt to prove the site
 * is ours (web/landing/indexnow-key.txt, copied by scripts/web-site.ts).
 */
import { readFileSync } from 'node:fs'

const host = 'rumbo.korven.dev'
const key = readFileSync('web/landing/indexnow-key.txt', 'utf8').trim()
const urlList = [`https://${host}/`, `https://${host}/en/`, `https://${host}/app/privacidad/`]

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host, key, keyLocation: `https://${host}/${key}.txt`, urlList }),
})
console.log(`IndexNow: ${res.status} ${res.statusText}`)
if (res.status >= 300) process.exit(1)
