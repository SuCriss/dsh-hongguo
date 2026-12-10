/**
 * Host half of the hongguo-drama bundle.
 *
 * Two sources feed the panel:
 *   - the public web pages, for browsing, ranking and search (one origin, no CORS);
 *   - the openhongguo SDK, for every episode's playback model, which the web pages only
 *     publish for the first few episodes.
 *
 * Protected episodes are CENC (cenc-aes-ctr) HEVC. They are decrypted here with the
 * content key the SDK resolves and cached as plain MP4, so the browser never needs a key
 * and the page only sees same-origin URLs.
 */
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
// Vendored so the bundle carries no install-time dependency; see vendor/openhongguo.
import { createClient } from './vendor/openhongguo/index.js'
import { decryptInPlace } from './cenc.js'

const ORIGIN = 'https://hongguoduanju.com'
const ROUTE = '/hongguo-drama/api'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export const inject = ['webServer']

/** Category listings the site exposes, and the page size it serves for each. */
const CATEGORY_TYPES = new Set(['real-drama', 'comic-drama', 'ai-drama', 'comic'])
const PER_CATEGORY_PAGE = 24

/**
 * Ranking boards. The site only renders `rankList` into its SSR payload for crawler user
 * agents, so these calls reuse a crawler identity; a normal browser UA gets `content: {}`.
 */
const RANK_SLUGS = new Set(['hot-drama', 'hot-real-drama', 'hot-comic-drama', 'hot-ai-drama'])
const CRAWLER_UA =
  'Mozilla/5.0 (compatible; Bingbot/2.0; +http://www.bing.com/bingbot.htm)'
const PER_RANK_PAGE = 20

/** Fetch one hongguo URL as text, with the headers its SSR endpoints expect. */
async function fetchText(path) {
  const response = await fetch(ORIGIN + path, {
    headers: { 'user-agent': UA, referer: ORIGIN + '/' },
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error(`hongguo ${path} answered ${response.status}`)
  return response.text()
}

/** Fetch one URL as text, keeping the status so a paged list can tell "no more" from a failure. */
async function fetchTextStatus(path, userAgent) {
  const response = await fetch(ORIGIN + path, {
    headers: { 'user-agent': userAgent ?? UA, referer: ORIGIN + '/' },
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) return { ok: false, status: response.status, text: '' }
  return { ok: true, status: response.status, text: await response.text() }
}

/**
 * Read one JSON value that follows `"key":` inside an SSR document.
 * The value is located by bracket matching, so it is independent of the surrounding
 * `window.X = {...}` assignment and of any unescaped `\u002F` in the payload.
 */
function extractJson(text, key) {
  const marker = '"' + key + '":'
  const at = text.indexOf(marker)
  if (at < 0) return undefined
  let start = at + marker.length
  while (start < text.length && text[start] !== '{' && text[start] !== '[') start += 1
  if (start >= text.length) return undefined

  const stack = []
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') stack.push(ch)
    else if (ch === '}' || ch === ']') {
      stack.pop()
      if (stack.length === 0) return JSON.parse(text.slice(start, i + 1))
    }
  }
  return undefined
}

/** How long each loader result stays warm; boards and listings move slowly. */
const TTL = {
  rank: 5 * 60 * 1000,
  list: 5 * 60 * 1000,
  search: 3 * 60 * 1000,
  detail: 10 * 60 * 1000,
}

/** Mobile identity the media CDN accepts; the desktop UA is refused on some edges. */
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 okhttp/3.12.13'

const DATA_DIR = join(homedir(), '.dsh', 'hongguo-drama')
const MEDIA_DIR = join(DATA_DIR, 'media')
const COVER_DIR = join(DATA_DIR, 'covers')

/**
 * Row config, resolved once per activation. Plain-field validation with clamping —
 * a wrong type or an out-of-range value falls back to the default instead of
 * failing activation, so a hand-edited patch can never brick the panel.
 */
const SETTINGS_DEFAULTS = {
  mediaKeep: 40,          // decrypted episodes kept on disk
  mediaMaxMB: 2048,       // total size cap for the media cache
  coverKeep: 800,         // cover images kept on disk
  listTtlSec: 300,        // rank / browse / categories cache lifetime
  detailTtlSec: 600,      // detail / episodes cache lifetime
  searchTtlSec: 180,      // search cache lifetime
  danmaku: true,          // serve the /danmaku endpoint
  healthCheck: true,      // probe playback once on activation
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), min), max) : fallback
}

let settings = { ...SETTINGS_DEFAULTS }
let MEDIA_KEEP = settings.mediaKeep
let MEDIA_MAX_BYTES = settings.mediaMaxMB * 1024 * 1024
let COVER_KEEP = settings.coverKeep

function resolveSettings(raw) {
  const d = SETTINGS_DEFAULTS
  const input = raw && typeof raw === 'object' ? raw : {}
  settings = {
    mediaKeep: clampInt(input.mediaKeep, 1, 500, d.mediaKeep),
    mediaMaxMB: clampInt(input.mediaMaxMB, 64, 51200, d.mediaMaxMB),
    coverKeep: clampInt(input.coverKeep, 0, 10000, d.coverKeep),
    listTtlSec: clampInt(input.listTtlSec, 10, 3600, d.listTtlSec),
    detailTtlSec: clampInt(input.detailTtlSec, 10, 7200, d.detailTtlSec),
    searchTtlSec: clampInt(input.searchTtlSec, 10, 3600, d.searchTtlSec),
    danmaku: typeof input.danmaku === 'boolean' ? input.danmaku : d.danmaku,
    healthCheck: typeof input.healthCheck === 'boolean' ? input.healthCheck : d.healthCheck,
  }
  MEDIA_KEEP = settings.mediaKeep
  MEDIA_MAX_BYTES = settings.mediaMaxMB * 1024 * 1024
  COVER_KEEP = settings.coverKeep
  TTL.rank = settings.listTtlSec * 1000
  TTL.list = settings.listTtlSec * 1000
  TTL.search = settings.searchTtlSec * 1000
  TTL.detail = settings.detailTtlSec * 1000
}

const CACHE_LIMIT = 240
const cache = new Map()
const inflight = new Map()

/** Drop the oldest entries once the table outgrows its limit. */
function pruneCache() {
  if (cache.size <= CACHE_LIMIT) return
  const ordered = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)
  for (let i = 0; i < ordered.length - CACHE_LIMIT; i += 1) cache.delete(ordered[i][0])
}

/**
 * Serve a loader result from memory for `ttlMs`, and share one pending promise between
 * concurrent callers so a burst of identical requests reaches the site once.
 */
async function cached(key, ttlMs, produce) {
  const entry = cache.get(key)
  if (entry) {
    if (Date.now() - entry.at < ttlMs) return entry.value
    cache.delete(key)
  }
  const pending = inflight.get(key)
  if (pending) return pending
  const promise = (async () => {
    try {
      const value = await produce()
      cache.set(key, { at: Date.now(), value })
      pruneCache()
      return value
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, promise)
  return promise
}

const coverSources = new Map()
const SERIES_ID = /^[0-9]{1,32}$/

/** Only URLs published in known catalog fields are eligible for proxying. */
function rememberCover(seriesId, source) {
  const url = validatedCoverUrl(source)
  if (!SERIES_ID.test(seriesId) || !url) return false
  coverSources.delete(seriesId)
  coverSources.set(seriesId, url.href)
  if (coverSources.size > 2048) coverSources.delete(coverSources.keys().next().value)
  return true
}

/** Project one series record onto what the panel renders. */
function shapeSeries(record) {
  if (!record) return null
  const seriesId = String(record.series_id ?? '')
  return {
    seriesId,
    hasCover: rememberCover(seriesId, record.series_cover),
    title: record.series_name ?? record.series_title ?? '',
    cover: record.series_cover ?? '',
    intro: record.series_intro ?? '',
    tags: Array.isArray(record.tags)
      ? record.tags
      : Array.isArray(record.category_list)
        ? record.category_list.map((entry) => entry.name)
        : [],
    episodeCount: Number(record.episode_cnt ?? 0),
    episodeLabel: record.episode_right_text ?? '',
    hot: record.hot_score_data?.text ?? '',
  }
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/** Homepage carousels are superseded by `/rank` crawler boards; kept off the wire. */

async function loadSearch(query, page) {
  const path =
    '/api/search/result/?query=' + encodeURIComponent(query) + '&page_num=' + page
  const payload = JSON.parse(await fetchText(path))
  const items = (payload.searchList ?? [])
    .map((entry) => entry.video_data)
    .filter(Boolean)
    .map(shapeSeries)
    .filter((series) => series && series.seriesId)
  return { items, hasMore: Boolean(payload.hasMore), total: payload.totalCount ?? items.length }
}

async function loadDetail(seriesId) {
  const html = await fetchText('/detail?series_id=' + encodeURIComponent(seriesId))
  const series = shapeSeries(extractJson(html, 'seriesDetail'))
  if (!series) throw new Error('series not found')
  return { series }
}

/** A tag slug is used as a path segment, so hold it to the shape the site emits. */
const TAG_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/

/**
 * The filter panel a category page renders: one row of genre chips. The site exposes
 * these only inside the SSR payload as `selectorList`, so the panel is read from there
 * and the chips are addressed by slug, for example `/category/real-drama/romance`.
 */
async function loadCategories(type) {
  if (!CATEGORY_TYPES.has(type)) throw new Error('unknown category ' + type)
  const html = await fetchText('/category/' + type)
  const rows = extractJson(html, 'selectorList') ?? []
  const groups = rows.map((row) => ({
    id: String(row.row_id ?? ''),
    name: row.row_name ?? '',
    items: (row.items ?? [])
      .filter((item) => TAG_SLUG.test(String(item.selector_item_id ?? '')))
      .map((item) => ({ slug: String(item.selector_item_id), name: item.show_name ?? '' })),
  }))
  return { groups: groups.filter((group) => group.items.length > 0) }
}

/**
 * One page of a category listing, optionally narrowed to a genre chip. The homepage only
 * ships nine cards per ranking; `/category/<type>[/<tag>]?page=N` carries 24 per page and
 * runs to roughly 800 series.
 */
async function loadBrowse(type, page, tag) {
  if (!CATEGORY_TYPES.has(type)) throw new Error('unknown category ' + type)
  const slug = tag ? String(tag) : ''
  if (slug !== '' && !TAG_SLUG.test(slug)) throw new Error('bad tag ' + slug)
  const path = '/category/' + type + (slug ? '/' + slug : '') + '?page=' + page
  const result = await fetchTextStatus(path)
  if (!result.ok) {
    if (result.status === 404) return { items: [], hasMore: false, page, tag: slug }
    throw new Error('hongguo category answered ' + result.status)
  }
  const list = extractJson(result.text, 'recommendList') ?? []
  const items = list.map(shapeSeries).filter((series) => series && series.seriesId)
  return { items, hasMore: items.length >= PER_CATEGORY_PAGE, page, tag: slug }
}

/** Project one ranking row onto what the panel renders. */
function shapeRankRow(row) {
  const seriesId = String(row.seriesId ?? row.id ?? '')
  return {
    seriesId,
    hasCover: rememberCover(seriesId, row.cover),
    title: row.title ?? '',
    cover: row.cover ?? '',
    intro: row.description ?? '',
    tags: Array.isArray(row.tags) ? row.tags : [],
    episodeCount: Number(row.episodeCount ?? 0),
    episodeLabel: row.episodeCount ? '全' + row.episodeCount + '集' : '',
    hot: row.heatText || row.scoreText || row.favoriteText || '',
    rank: Number(row.rank ?? 0),
  }
}

/** One page of a ranking board; each board runs five pages of twenty. */
async function loadRank(slug, page) {
  if (!RANK_SLUGS.has(slug)) throw new Error('unknown rank ' + slug)
  const result = await fetchTextStatus('/rank/' + slug + '?page=' + page, CRAWLER_UA)
  if (!result.ok) {
    if (result.status === 404) return { items: [], hasMore: false, page, totalPages: 0 }
    throw new Error('hongguo rank answered ' + result.status)
  }
  const loader = extractJson(result.text, 'loaderData') ?? {}
  const entry = Object.entries(loader).find(([key]) => key.includes('/page'))?.[1]
  const content = entry?.content ?? {}
  const rows = Array.isArray(content.rankList) ? content.rankList : []
  const totalPages = Number(content.pagination?.totalPages ?? 0)
  const items = rows.map(shapeRankRow).filter((series) => series.seriesId)
  return {
    items,
    hasMore: totalPages > page || items.length >= PER_RANK_PAGE,
    page,
    totalPages,
  }
}

// ------------------------------------------------------------------ SDK playback

let sdkPromise = null

/** One anonymous device client for the whole Host process. */
function sdk() {
  if (!sdkPromise) {
    sdkPromise = createClient({
      profile: join(DATA_DIR, 'device.json'),
      log: () => {},
    }).catch((error) => {
      sdkPromise = null
      throw error
    })
  }
  return sdkPromise
}

/** Device errors the SDK says a fresh anonymous device may clear. */
const DEVICE_RETRY_CODES = new Set(['ANONYMOUS_LIMITED', 'DEVICE_REJECTED'])
/** Transient service errors worth one short retry before surfacing. */
const TRANSIENT_CODES = new Set(['RATE_LIMITED'])

/**
 * Resolve a playback model. An empty or rejected anonymous device gets one swap;
 * a rate limit gets one brief wait; anything else surfaces untouched.
 */
async function resolvePlaybackModel(episodeId) {
  const client = await sdk()
  let result = null
  try {
    result = await client.resolvePlayback(episodeId)
  } catch (error) {
    if (!DEVICE_RETRY_CODES.has(error?.code)) throw error
    await client.resetDevice()
    result = await client.resolvePlayback(episodeId)
  }
  if (!result?.playback?.streams?.length) {
    await client.resetDevice()
    result = await client.resolvePlayback(episodeId)
  }
  if (!result?.playback?.streams?.length) throw new Error('no playable stream')
  return result
}

/** One brief pause before retrying a rate-limited request. */
async function retryResolve(episodeId) {
  try {
    return await resolvePlaybackModel(episodeId)
  } catch (error) {
    if (!TRANSIENT_CODES.has(error?.code)) throw error
    await new Promise((resolve) => setTimeout(resolve, 1200))
    return resolvePlaybackModel(episodeId)
  }
}

// ------------------------------------------------------------------ health probe

/**
 * The service has twice tightened its request signing and silently emptied the
 * playback response for outdated SDKs. Probe one real episode so the panel can
 * say "the source interface changed, update the plugin" instead of failing every
 * episode with an opaque error.
 */
const health = { state: 'unknown', detail: '', checkedAt: 0 }
let healthProbe = null

function notePlaybackOutcome(ok, error) {
  if (ok) {
    if (health.state !== 'ok') {
      health.state = 'ok'
      health.detail = ''
      health.checkedAt = Date.now()
    }
    return
  }
  const code = String(error?.code ?? '')
  const message = String(error?.message ?? error ?? '')
  // Only signature-shaped failures condemn the SDK; per-episode errors do not.
  if (code === 'ANONYMOUS_LIMITED' || /anonymous response was empty/i.test(message)) {
    health.state = 'broken'
    health.detail = message.slice(0, 200)
    health.checkedAt = Date.now()
  }
}

async function probeHealth() {
  if (healthProbe) return healthProbe
  healthProbe = (async () => {
    try {
      const page = await (await sdk()).search('重生')
      const seriesId = page.items?.[0]?.id
      if (!seriesId) throw new Error('probe search returned no series')
      const episodes = await (await sdk()).listEpisodes(String(seriesId))
      const episodeId = episodes.items?.[0]?.id
      if (!episodeId) throw new Error('probe series has no episodes')
      await resolvePlaybackModel(String(episodeId))
      notePlaybackOutcome(true)
    } catch (error) {
      notePlaybackOutcome(false, error)
      if (health.state !== 'broken') {
        health.state = 'degraded'
        health.detail = String(error?.message ?? error).slice(0, 200)
        health.checkedAt = Date.now()
      }
    } finally {
      healthProbe = null
    }
    return health
  })()
  return healthProbe
}

/** Prefer 360p: it is the smallest rendition that stays readable at sidebar width. */
function pickStream(streams, definition) {
  return (
    streams.find((s) => s.definition === definition) ??
    streams.find((s) => s.definition === '360p') ??
    streams[0]
  )
}

/** The definitions the SDK exposes for one episode, best first for a sidebar. */
function listDefinitions(streams) {
  const seen = []
  const priority = ['360p', '480p', '720p', '1080p']
  const rest = streams.filter((s) => !priority.includes(s.definition))
  for (const def of [...priority, ...rest.map((s) => s.definition)]) {
    const stream = streams.find((s) => s.definition === def)
    if (stream && !seen.includes(def)) seen.push(def)
  }
  return seen
}

const COVER_LIMIT = 2 * 1024 * 1024
const COVER_HOST = /^(?:p\d+-(?:novel(?:-seo|-sign)?\.byteimg\.com|reading-sign\.fqnovelpic\.com)|novel\d+\.ugurl\.cn)$/

function validatedCoverUrl(source) {
  if (typeof source !== 'string' || source.length > 4096) return null
  try {
    const url = new URL(source)
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      COVER_HOST.test(url.hostname) ? url : null
  } catch {
    return null
  }
}

function imageType(bytes) {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (['ftypavif', 'ftypavis'].includes(bytes.toString('ascii', 4, 12))) return 'image/avif'
  return null
}

async function ensureCover(rawUrl) {
  const url = validatedCoverUrl(rawUrl)
  if (!url) throw new Error('invalid cover source')
  const digest = createHash('sha256').update(url.href).digest('hex')

  return cached('cover:' + digest, 0, async () => {
    await mkdir(COVER_DIR, { recursive: true })
    const types = ['jpeg', 'png', 'webp', 'gif', 'avif']
    for (const type of types) {
      const file = join(COVER_DIR, digest + '.' + type)
      const info = await stat(file).catch(() => null)
      if (info?.isFile() && info.size > 0 && info.size <= COVER_LIMIT) return { file, contentType: 'image/' + type }
    }
    const response = await fetch(url, {
      headers: { 'user-agent': UA, referer: ORIGIN + '/', accept: 'image/*' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok || Number(response.headers.get('content-length')) > COVER_LIMIT) {
      await response.body?.cancel()
      throw new Error('cover response rejected')
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body ?? []) {
      size += chunk.length
      if (size > COVER_LIMIT) throw new Error('cover exceeds size limit')
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks, size)
    const contentType = imageType(bytes)
    if (!contentType) throw new Error('unsupported cover format')
    const file = join(COVER_DIR, digest + '.' + contentType.slice(6))
    const temp = file + '.part'
    try {
      await writeFile(temp, bytes)
      await rename(temp, file)
      pruneCovers().catch(() => {})
      return { file, contentType }
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
  })
}

/** Keep the newest N cover images and drop the rest. */
async function pruneCovers() {
  try {
    const names = await readdir(COVER_DIR)
    if (names.length <= COVER_KEEP) return
    const entries = []
    for (const name of names) {
      const info = await stat(join(COVER_DIR, name)).catch(() => null)
      if (info) entries.push({ name, at: info.mtimeMs })
    }
    entries.sort((a, b) => b.at - a.at)
    for (const entry of entries.slice(COVER_KEEP)) {
      await rm(join(COVER_DIR, entry.name), { force: true }).catch(() => {})
    }
  } catch {
    /* Nothing cached yet. */
  }
}

const mediaPending = new Map()
const mediaReaders = new Map()
const mediaEvictions = new Map()
let mediaPrune = Promise.resolve()
let deferredMediaPrune = false

function scheduleMediaPrune() {
  mediaPrune = mediaPrune.then(pruneMedia).catch(() => {})
}

async function pruneMedia() {
  deferredMediaPrune = false
  const names = await readdir(MEDIA_DIR)
  const entries = []
  for (const name of names) {
    if (!/^\d{1,32}-\d{3,4}p\.mp4$/.test(name)) continue
    const file = join(MEDIA_DIR, name)
    const info = await stat(file).catch(() => null)
    if (info?.isFile()) entries.push({ file, at: info.mtimeMs, size: info.size })
  }
  entries.sort((a, b) => a.at - b.at)
  let total = entries.reduce((sum, entry) => sum + entry.size, 0)
  let count = entries.length
  for (const entry of entries) {
    if (count <= MEDIA_KEEP && total <= MEDIA_MAX_BYTES) break
    if (mediaReaders.has(entry.file)) {
      deferredMediaPrune = true
      continue
    }
    const eviction = rm(entry.file, { force: true })
    mediaEvictions.set(entry.file, eviction)
    try {
      await eviction
      count--
      total -= entry.size
    } catch {
      // Retry on the next cleanup if the file is locked by another process.
    } finally {
      mediaEvictions.delete(entry.file)
    }
  }
}

/**
 * Produce one decrypted, playable MP4 for an episode and return its path.
 * The content key stays in this process; the page only ever sees this Host's URL.
 */
async function ensureMedia(file, episodeId, def) {
  const ongoing = mediaPending.get(file)
  if (ongoing) return ongoing
  const produce = (async () => {
    const existing = await stat(file).catch(() => null)
    if (existing?.isFile() && existing.size > 0) return
    await mkdir(MEDIA_DIR, { recursive: true })
    const temp = file + '.part'
    try {
      const { playback, contentKey } = await retryResolve(episodeId)
      notePlaybackOutcome(true)
      const stream = pickStream(playback.streams, def)
      const response = await fetch(stream.url, {
        headers: { 'user-agent': MOBILE_UA },
        signal: AbortSignal.timeout(90000),
      })
      if (!response.ok) throw new Error('media fetch answered ' + response.status)
      const raw = Buffer.from(await response.arrayBuffer())

      let output = raw
      if (playback.protected) {
        if (!contentKey?.key) {
          throw new Error('content key unavailable: ' + (contentKey?.error?.code ?? 'unknown'))
        }
        output = decryptInPlace(raw, contentKey.key).buffer
      }

      await writeFile(temp, output)
      await rename(temp, file)
      scheduleMediaPrune()
    } catch (error) {
      notePlaybackOutcome(false, error)
      // Never leave a half-written file behind.
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
  })()
  mediaPending.set(file, produce)
  try {
    await produce
  } finally {
    mediaPending.delete(file)
  }
}

/** Ignore malformed, unsupported or multi-range requests. */
function mediaRange(value, size) {
  const match = typeof value === 'string' ? /^bytes=(\d*)-(\d*)$/i.exec(value.trim()) : null
  if (!match || (!match[1] && !match[2])) return null
  if (!match[1]) {
    const length = Number(match[2])
    return length > 0 && size > 0 ? { start: Math.max(0, size - length), end: size - 1 } : false
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start <= end ? { start, end } : false
}

async function serveMedia(request, response, episodeId, definition) {
  const def = definition || '360p'
  if (!/^[0-9]{1,32}$/.test(episodeId) || !/^[0-9]{3,4}p$/.test(def)) {
    return sendJson(response, 400, { error: 'invalid media parameters' })
  }
  const method = request.method ?? 'GET'
  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' })
    return response.end()
  }
  const file = join(MEDIA_DIR, episodeId + '-' + def + '.mp4')
  mediaReaders.set(file, (mediaReaders.get(file) ?? 0) + 1)
  let handle
  try {
    await mediaEvictions.get(file)?.catch(() => {})
    await ensureMedia(file, episodeId, def)
    if (response.destroyed) return
    handle = await open(file, 'r')
    const info = await handle.stat()
    const now = new Date()
    await utimes(file, now, now).catch(() => {})
    const range = method === 'GET' && !request.headers['if-range'] ? mediaRange(request.headers.range, info.size) : null
    if (range === false) {
      response.writeHead(416, { 'content-range': 'bytes */' + info.size, 'accept-ranges': 'bytes' })
      return response.end()
    }
    const headers = {
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=3600',
      'content-length': range ? range.end - range.start + 1 : info.size,
    }
    if (range) headers['content-range'] = `bytes ${range.start}-${range.end}/${info.size}`
    response.writeHead(range ? 206 : 200, headers)
    if (method === 'HEAD') return response.end()
    await pipeline(handle.createReadStream(range ?? {}), response)
  } finally {
    await handle?.close().catch(() => {})
    const remaining = mediaReaders.get(file) - 1
    if (remaining) mediaReaders.set(file, remaining)
    else {
      mediaReaders.delete(file)
      if (deferredMediaPrune) scheduleMediaPrune()
    }
  }
}

/** The definitions the SDK exposes for one episode. */
async function loadStreams(episodeId) {
  if (!/^[0-9]{1,32}$/.test(String(episodeId))) throw new Error('bad episode id')
  const { playback } = await retryResolve(episodeId)
  notePlaybackOutcome(true)
  return { definitions: listDefinitions(playback.streams ?? []) }
}

/** One page of danmaku for an episode, addressed by play position or cursor. */
async function loadDanmaku(seriesId, episodeId, startMs, cursor) {
  if (!settings.danmaku) throw new Error('danmaku disabled by config')
  if (!/^[0-9]{1,32}$/.test(String(seriesId)) || !/^[0-9]{1,32}$/.test(String(episodeId))) {
    throw new Error('bad danmaku parameters')
  }
  const client = await sdk()
  const options = cursor
    ? { cursor: String(cursor).slice(0, 512) }
    : { startMs: Math.max(0, Math.trunc(Number(startMs) || 0)) }
  const page = await client.listDanmaku(String(seriesId), String(episodeId), options)
  return {
    items: (page.items ?? []).map((item) => ({
      id: String(item.id),
      text: String(item.text ?? '').slice(0, 200),
      offsetMs: Number(item.offset_ms ?? 0),
      likes: Number(item.likes ?? 0),
    })),
    startMs: Number(page.start_ms ?? 0),
    endMs: Number(page.end_ms ?? 0),
    hasMore: Boolean(page.has_more),
    cursor: page.cursor ?? '',
  }
}

/** Every episode of a series, with the ids the player needs. */
async function loadEpisodes(seriesId) {
  if (!/^[0-9]{1,32}$/.test(String(seriesId))) throw new Error('bad series id')
  const client = await sdk()
  const page = await client.listEpisodes(seriesId)
  const items = (page.items ?? []).map((episode, index) => ({
    index: index + 1,
    id: String(episode.id),
    title: episode.title || '第 ' + (index + 1) + ' 集',
    duration: Number(episode.duration ?? 0),
  }))
  return { items, total: items.length }
}

async function route(request, response) {
  const url = new URL(request.url ?? ROUTE, 'http://localhost')
  const path = url.pathname.slice(ROUTE.length)
  try {
    if (path === '/home') {
      return sendJson(response, 200, { sections: [] })
    }
    if (path === '/search') {
      const query = (url.searchParams.get('q') ?? '').trim()
      if (query === '') return sendJson(response, 200, { items: [], hasMore: false, total: 0 })
      const page = Math.max(Number(url.searchParams.get('page') ?? 1) || 1, 1)
      return sendJson(
        response,
        200,
        await cached('search:' + query + ':' + page, TTL.search, () => loadSearch(query, page)),
      )
    }
    if (path === '/detail') {
      const seriesId = url.searchParams.get('series_id') ?? ''
      return sendJson(
        response,
        200,
        await cached('detail:' + seriesId, TTL.detail, () => loadDetail(seriesId)),
      )
    }
    if (path === '/categories') {
      const type = url.searchParams.get('type') ?? ''
      return sendJson(
        response,
        200,
        await cached('categories:' + type, TTL.detail, () => loadCategories(type)),
      )
    }
    if (path === '/browse') {
      const page = Math.max(Number(url.searchParams.get('page') ?? 1) || 1, 1)
      const type = url.searchParams.get('type') ?? ''
      const tag = url.searchParams.get('tag') ?? ''
      return sendJson(
        response,
        200,
        await cached('browse:' + type + ':' + tag + ':' + page, TTL.list, () =>
          loadBrowse(type, page, tag),
        ),
      )
    }
    if (path === '/rank') {
      const page = Math.max(Number(url.searchParams.get('page') ?? 1) || 1, 1)
      const key = url.searchParams.get('key') ?? ''
      return sendJson(
        response,
        200,
        await cached('rank:' + key + ':' + page, TTL.list, () => loadRank(key, page)),
      )
    }
    if (path === '/playable') {
      return sendJson(response, 200, { episodes: [] })
    }
    if (path === '/episodes') {
      const seriesId = url.searchParams.get('series_id') ?? url.searchParams.get('seriesId') ?? ''
      return sendJson(
        response,
        200,
        await cached('episodes:' + seriesId, TTL.detail, () => loadEpisodes(seriesId)),
      )
    }
    if (path === '/media') {
      const episodeId = url.searchParams.get('episode_id') ?? url.searchParams.get('episodeId') ?? ''
      const definition = url.searchParams.get('definition') ?? ''
      return await serveMedia(request, response, episodeId, definition)
    }
    if (path === '/streams') {
      const episodeId = url.searchParams.get('episode_id') ?? url.searchParams.get('episodeId') ?? ''
      return sendJson(response, 200, await loadStreams(episodeId))
    }
    if (path === '/danmaku') {
      const seriesId = url.searchParams.get('series_id') ?? ''
      const episodeId = url.searchParams.get('episode_id') ?? ''
      const startMs = url.searchParams.get('start_ms') ?? '0'
      const cursor = url.searchParams.get('cursor') ?? ''
      const key = 'danmaku:' + episodeId + ':' + (cursor || Math.floor(Number(startMs) / 30000))
      return sendJson(response, 200, await cached(key, TTL.detail, () =>
        loadDanmaku(seriesId, episodeId, startMs, cursor),
      ))
    }
    if (path === '/health') {
      // ?probe=1 forces a fresh probe; otherwise report the last known state.
      if (url.searchParams.get('probe') === '1' || health.state === 'unknown') {
        await probeHealth()
      }
      return sendJson(response, 200, { ...health, settings: {
        mediaKeep: settings.mediaKeep,
        mediaMaxMB: settings.mediaMaxMB,
        danmaku: settings.danmaku,
      } })
    }
    if (path === '/cover') {
      const seriesId = url.searchParams.get('series_id') ?? ''
      if (!SERIES_ID.test(seriesId)) return sendJson(response, 400, { error: 'invalid series id' })
      let source = coverSources.get(seriesId)
      if (!source) {
        const { series } = await cached('detail:' + seriesId, TTL.detail, () => loadDetail(seriesId))
        if (series.seriesId === seriesId && rememberCover(seriesId, series.cover)) source = coverSources.get(seriesId)
      }
      if (!source) return sendJson(response, 404, { error: 'cover unavailable' })
      const { file, contentType } = await ensureCover(source)
      const info = await stat(file)
      response.writeHead(200, {
        'content-type': contentType,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, max-age=86400',
        'content-length': info.size,
      })
      createReadStream(file).pipe(response)
      return
    }
    return sendJson(response, 404, { error: 'unknown endpoint ' + path })
  } catch (error) {
    if (response.destroyed) return
    if (response.headersSent) return response.destroy(error)
    return sendJson(response, 502, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx, config) {
  resolveSettings(config)
  ctx.effect(() =>
    ctx.webServer.register({ kind: 'prefix', path: ROUTE, handler: route }),
  )
  if (settings.healthCheck) {
    // Fire-and-forget: the panel reads /health; activation never waits on the network.
    ctx.effect(() => {
      const timer = setTimeout(() => { probeHealth().catch(() => {}) }, 1500)
      return () => clearTimeout(timer)
    })
  }
}
