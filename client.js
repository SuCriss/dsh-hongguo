/**
 * Client half of the hongguo-drama bundle.
 *
 * The panel lives in the right column as a sidebar tab (`sidebarRightTabs` + the keyed
 * `sidebar.right.pane.tab`), so watching a drama never takes over the conversation.
 * A panel icon in the sidebar's upper list opens that tab and hands the centre back to
 * the running conversation. All data comes from this package's Host half through
 * `/hongguo-drama/api`.
 */
window.__ModuleLoader__.load({
  id: 'hongguo-drama',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const KIND = 'hongguo-drama'
    const API = '/hongguo-drama/api'

    /** Responses stay warm in the panel so switching tabs or going back is instant. */
    const CLIENT_TTL = 90 * 1000
    const CLIENT_CACHE_LIMIT = 200
    const clientCache = new Map()

    function getJson(path, ttl = CLIENT_TTL, validate) {
      const now = Date.now()
      const hit = clientCache.get(path)
      if (hit && now - hit.at < ttl) return hit.value
      if (clientCache.size >= CLIENT_CACHE_LIMIT) {
        let oldestKey = null
        let oldestAt = Infinity
        for (const [key, entry] of clientCache) {
          if (entry.at < oldestAt) {
            oldestAt = entry.at
            oldestKey = key
          }
        }
        if (oldestKey !== null) clientCache.delete(oldestKey)
      }
      const pending = fetch(API + path).then(async (response) => {
        const payload = await response.json().catch(() => null)
        if (!response.ok) throw new Error(payload?.error ?? 'HTTP ' + response.status)
        if (!payload || (validate && !validate(payload))) throw new Error('返回数据格式异常')
        return payload
      })
      clientCache.set(path, { at: now, value: pending })
      pending.catch(() => {
        if (clientCache.get(path)?.value === pending) clientCache.delete(path)
      })
      return pending
    }

    // --------------------------------------------------------------- history --
    // One row per series: the last episode watched, where it stopped, and how far
    // through the series that is. Local to this browser profile.
    const HISTORY_KEY = 'hongguo-drama:history'
    const HISTORY_LIMIT = 100

    function readHistory() {
      try {
        const raw = localStorage.getItem(HISTORY_KEY)
        const list = raw ? JSON.parse(raw) : []
        return Array.isArray(list) ? list.filter((entry) => entry && entry.seriesId) : []
      } catch {
        return []
      }
    }

    function writeHistory(list) {
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_LIMIT)))
      } catch {
        /* Storage unavailable: history stays in memory for this panel. */
      }
    }

    /** Newest first, one entry per series. */
    function mergeHistory(list, record) {
      return [record].concat(list.filter((entry) => entry.seriesId !== record.seriesId)).slice(0, HISTORY_LIMIT)
    }

    function minutesOf(seconds) {
      const total = Math.max(0, Math.round(Number(seconds) || 0))
      return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0')
    }

    const CSS = `
.hg-root{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.hg-head{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.hg-title{font-size:13px;font-weight:600;letter-spacing:.2px;display:flex;align-items:baseline;gap:6px}
.hg-title small{font-weight:400;color:var(--dsw-alias-label-secondary);font-size:11px}
.hg-form{display:flex;gap:6px}
.hg-input{flex:1;min-width:0;height:30px;padding:0 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12.5px;outline:none}
.hg-input:focus{border-color:var(--dsw-alias-brand-primary)}
.hg-btn{height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12.5px;cursor:pointer;white-space:nowrap}
.hg-btn:hover{border-color:var(--dsw-alias-border-l2)}
.hg-btn[data-primary="1"]{background:var(--dsw-alias-brand-primary);border-color:transparent;color:#fff}
.hg-body{flex:1;min-height:0;overflow:auto;padding:10px 12px 20px}
.hg-tabs{display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap}
.hg-tab{height:26px;padding:0 10px;border-radius:13px;border:1px solid var(--dsw-alias-border-l1);
  background:transparent;color:var(--dsw-alias-label-secondary);font-size:11.5px;cursor:pointer}
.hg-tab[data-active="1"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.hg-subs{display:flex;gap:7px 8px;margin:-2px 0 10px;padding:0 2px 2px 2px;flex-wrap:wrap;
  max-height:58px;overflow-y:auto}
.hg-sub{border:none;background:none;padding:0;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap}
.hg-sub:hover{color:var(--dsw-alias-label-primary)}
.hg-sub[data-active="1"]{color:var(--dsw-alias-brand-primary);font-weight:600}
.hg-more{display:flex;justify-content:center;margin-top:14px}
.hg-more .hg-btn[disabled]{opacity:.55;cursor:default}
.hg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:10px}
.hg-card{display:flex;flex-direction:column;gap:5px;cursor:pointer;background:none;border:none;padding:0;text-align:left;color:inherit}
.hg-cover{position:relative;width:100%;aspect-ratio:3/4;border-radius:9px;overflow:hidden;background:var(--dsw-alias-bg-layer-2)}
.hg-cover img{width:100%;height:100%;object-fit:cover;display:block}
.hg-badge{position:absolute;right:5px;bottom:5px;padding:1px 5px;border-radius:5px;font-size:10px;
  background:rgba(0,0,0,.62);color:#fff}
.hg-cname{font-size:12px;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.hg-cmeta{font-size:10.5px;color:var(--dsw-alias-label-secondary);line-height:1.4;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hg-empty{padding:40px 0;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12.5px}
.hg-err{color:var(--dsw-alias-state-error-primary);font-size:12.5px;padding:12px 0}
.hg-back{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;margin-bottom:10px;
  border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:transparent;
  color:var(--dsw-alias-label-secondary);font-size:11.5px;cursor:pointer}
.hg-back:hover{color:var(--dsw-alias-label-primary)}
.hg-detail{display:flex;gap:12px;margin-bottom:12px}
.hg-detail .hg-cover{width:104px;flex:none}
.hg-dmeta{min-width:0;display:flex;flex-direction:column;gap:6px}
.hg-dtitle{font-size:14px;font-weight:600;line-height:1.35}
.hg-tags{display:flex;gap:5px;flex-wrap:wrap}
.hg-tag{font-size:10.5px;padding:1px 7px;border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.hg-intro{font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);max-height:86px;overflow:auto}
.hg-sec{font-size:12px;font-weight:600;margin:14px 0 8px}
.hg-eps{display:grid;grid-template-columns:repeat(auto-fill,minmax(54px,1fr));gap:6px}
.hg-eps-tall{max-height:208px;overflow:auto;padding-right:3px}
.hg-ep{height:30px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);font-size:11.5px;cursor:pointer;padding:0 2px;overflow:hidden}
.hg-ep[data-playable="0"]{color:var(--dsw-alias-state-idle-primary);background:transparent}
.hg-ep[data-current="1"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.hg-expand{width:100%;height:26px;margin-top:7px;border-radius:7px;border:1px dashed var(--dsw-alias-border-l1);
  background:transparent;color:var(--dsw-alias-label-secondary);font-size:11.5px;cursor:pointer}
.hg-expand:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.hg-stage{background:#000;border-radius:10px;overflow:hidden;margin:0 auto;width:100%;display:flex;justify-content:center;position:relative}
.hg-stage video{display:block;width:100%;max-height:60vh;background:#000;object-fit:contain}
.hg-dmlayer{position:absolute;inset:0 0 44px 0;overflow:hidden;pointer-events:none;z-index:1}
.hg-dm{position:absolute;left:100%;white-space:nowrap;font-size:13px;line-height:1.4;color:#fff;
  text-shadow:0 1px 2px rgba(0,0,0,.85);will-change:transform;animation:hg-dm-move 9s linear forwards}
@keyframes hg-dm-move{from{transform:translateX(0)}to{transform:translateX(calc(-100vw - 100%))}}
video::-webkit-media-controls-panel{z-index:2}
.hg-lock{font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);padding:8px 10px;
  border-radius:9px;background:var(--dsw-alias-bg-layer-2);margin-bottom:6px}
.hg-health{display:flex;align-items:center;gap:8px;padding:8px 12px;font-size:11.5px;line-height:1.5;
  color:var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-bg-layer-2);
  border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.hg-health span{flex:1;min-width:0}
.hg-healthbtn{height:24px;padding:0 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);
  background:transparent;color:var(--dsw-alias-label-primary);font-size:11px;cursor:pointer;white-space:nowrap}
.hg-healthbtn:hover{border-color:var(--dsw-alias-border-l2)}
.hg-playbar{display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap}
.hg-playbar .hg-cmeta{flex:1;min-width:0}
.hg-defsel{height:24px;padding:0 4px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:11px;cursor:pointer}
.hg-toggle{height:24px;padding:0 9px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);
  background:transparent;color:var(--dsw-alias-label-secondary);font-size:11px;cursor:pointer;white-space:nowrap}
.hg-toggle:hover{color:var(--dsw-alias-label-primary)}
.hg-toggle[data-on="1"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.hg-hist{margin-bottom:12px}
.hg-histhead{display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:12px;font-weight:600}
.hg-histmore{margin-left:auto;border:none;background:none;color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:400;cursor:pointer}
.hg-histmore:hover{color:var(--dsw-alias-label-primary)}
.hg-histclear{border:none;background:none;color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:400;cursor:pointer}
.hg-histclear:hover{color:var(--dsw-alias-label-primary)}
.hg-histrow{display:flex;gap:8px;overflow-x:auto;padding-bottom:4px}
.hg-histitem{flex:none;width:92px;background:none;border:none;padding:0;text-align:left;cursor:pointer;color:inherit}
.hg-histitem .hg-cover{aspect-ratio:3/4}
.hg-histprog{height:3px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);margin-top:4px;overflow:hidden}
.hg-histprog i{display:block;height:100%;background:var(--dsw-alias-brand-primary)}
.hg-hlist{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:10px}
.hg-hitem{position:relative}
.hg-hitem .hg-histitem{width:100%}
.hg-del{position:absolute;right:2px;top:2px;width:18px;height:18px;padding:0;border-radius:9px;border:none;
  background:rgba(0,0,0,.62);color:#fff;font-size:11px;line-height:18px;text-align:center;cursor:pointer;opacity:0}
.hg-hitem:hover .hg-del{opacity:1}
.hg-switch{display:flex;gap:6px;padding:8px 12px 0;flex:none}
.hg-switchbtn{flex:1;height:32px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12.5px;cursor:pointer}
.hg-switchbtn:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.hg-switchbtn[data-active="1"]{background:var(--dsw-alias-brand-primary);border-color:transparent;color:#fff;font-weight:600}
`

    function Icon(props) {
      const size = props?.size ?? 20
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          'aria-hidden': true,
          style: { display: 'block', flex: 'none' },
        },
        h('rect', {
          x: 2.4,
          y: 4.4,
          width: 13.4,
          height: 15.2,
          rx: 3,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          opacity: props?.active ? 1 : 0.82,
        }),
        h('path', {
          d: 'M7.2 9.5h3.4M7.2 12.5h3.4M7.2 15.5h2.1',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          opacity: 0.85,
        }),
        h('circle', { cx: 18.3, cy: 8.5, r: 3, fill: 'currentColor', opacity: props?.active ? 1 : 0.7 }),
        h('path', {
          d: 'M12.8 17.4 20.5 20.8l-2.3-4.1',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinejoin: 'round',
          opacity: 0.75,
        }),
      )
    }

    /** Episodes are folded to a few rows; some series run past nine hundred. */
    const EPISODE_PREVIEW = 24

    function EpisodeGrid(props) {
      const { episodes, current, onPick } = props
      const [expanded, setExpanded] = useState(false)
      const many = episodes.length > EPISODE_PREVIEW
      const shown = expanded || !many ? episodes : episodes.slice(0, EPISODE_PREVIEW)

      return h(
        'div',
        null,
        h(
          'div',
          { className: expanded ? 'hg-eps hg-eps-tall' : 'hg-eps' },
          shown.map((episode, index) =>
            h(
              'button',
              {
                key: episode.id,
                type: 'button',
                className: 'hg-ep',
                'data-current': current === index ? '1' : '0',
                title: episode.title,
                onClick: () => onPick(index),
              },
              String(index + 1),
            ),
          ),
        ),
        many
          ? h(
              'button',
              { className: 'hg-expand', type: 'button', onClick: () => setExpanded((v) => !v) },
              expanded ? '收起' : '展开全部 ' + episodes.length + ' 集',
            )
          : null,
      )
    }

    const coverUrl = (id) => API + '/cover?series_id=' + encodeURIComponent(id)

    function Cover(props) {
      const { id, label } = props
      const proxied = id ? coverUrl(id) : null
      return h(
        'div',
        { className: 'hg-cover' },
        proxied ? h('img', { src: proxied, alt: '', loading: 'lazy' }) : null,
        label ? h('span', { className: 'hg-badge' }, label) : null,
      )
    }

    function Card(props) {
      const { item, onOpen } = props
      return h(
        'button',
        { className: 'hg-card', type: 'button', onClick: () => onOpen(item) },
        h(Cover, { id: item.hasCover && item.seriesId, label: item.episodeLabel || null }),
        h('div', { className: 'hg-cname', title: item.title }, item.title),
        h(
          'div',
          { className: 'hg-cmeta' },
          (item.rank ? item.rank + '. ' : '') + (item.hot || item.tags.slice(0, 2).join(' · ')),
        ),
      )
    }

    /** Top-level sources: the crawler ranking boards plus the four category listings. */
    const SOURCES = [
      { id: 'rank', name: '热播' },
      { id: 'real-drama', name: '真人剧' },
      { id: 'comic-drama', name: '漫剧' },
      { id: 'ai-drama', name: 'AI 剧' },
      { id: 'comic', name: '漫画' },
    ]

    /** The four ranking boards, each twenty rows over five pages. */
    const RANKS = [
      { key: 'hot-drama', name: '总榜' },
      { key: 'hot-real-drama', name: '真人' },
      { key: 'hot-comic-drama', name: '漫剧' },
      { key: 'hot-ai-drama', name: 'AI' },
    ]

    const listUrl = (source, sub, page) =>
      source === 'rank'
        ? '/rank?key=' + encodeURIComponent(sub || 'hot-drama') + '&page=' + page
        : '/browse?type=' + encodeURIComponent(source) +
          (sub ? '&tag=' + encodeURIComponent(sub) : '') +
          '&page=' + page

    /** The chips shown under a source: ranking boards, or the category's genre filter. */
    const subItemsOf = (source, categories) => {
      if (source === 'rank') return RANKS
      const group = categories[source]?.[0]
      if (!group) return []
      return [{ key: '', name: '全部' }].concat(
        group.items.map((item) => ({ key: item.slug, name: item.name })),
      )
    }

    /** One "continue watching" card: resume at the recorded episode and second. */
    function HistoryCard(props) {
      const { entry, onResume } = props
      const ratio = entry.duration > 0 ? Math.min(1, (Number(entry.position) || 0) / entry.duration) : 0
      return h(
        'button',
        { className: 'hg-histitem', type: 'button', title: entry.title, onClick: () => onResume(entry) },
        h(Cover, { id: entry.seriesId, label: '第 ' + (entry.index + 1) + ' 集' }),
        h('div', { className: 'hg-cname' }, entry.title),
        h('div', { className: 'hg-histprog' }, h('i', { style: { width: Math.round(ratio * 100) + '%' } })),
        h(
          'div',
          { className: 'hg-cmeta' },
          '第 ' + (entry.index + 1) + '/' + entry.count + ' 集' + (ratio > 0 ? ' · ' + minutesOf(entry.position) : ''),
        ),
      )
    }

    /** Full watch history: everything kept, newest first, one row per series. */
    function HistoryView(props) {
      const { history, onResume, onRemove, onClear } = props
      return h(
        'div',
        null,
        h(
          'div',
          { className: 'hg-histhead', style: { marginBottom: 10 } },
          h('span', null, '观看历史 · 共 ' + history.length + ' 部'),
          history.length > 0
            ? h('button', { className: 'hg-histmore', type: 'button', onClick: onClear }, '清空全部')
            : null,
        ),
        history.length === 0
          ? h('div', { className: 'hg-empty' }, '还没有观看记录，回榜单挑一部吧。')
          : h(
              'div',
              { className: 'hg-hlist' },
              history.map((entry) =>
                h(
                  'div',
                  { key: entry.seriesId, className: 'hg-hitem' },
                  h(HistoryCard, { entry, onResume }),
                  h(
                    'button',
                    {
                      className: 'hg-del',
                      type: 'button',
                      title: '从历史中删除',
                      onClick: () => onRemove(entry.seriesId),
                    },
                    '×',
                  ),
                ),
              ),
            ),
      )
    }

    function Home(props) {
      const { onOpen } = props
      const [source, setSource] = useState('rank')
      const [sub, setSub] = useState('hot-drama')
      const [categories, setCategories] = useState({})
      const [items, setItems] = useState([])
      const [page, setPage] = useState(1)
      const [hasMore, setHasMore] = useState(false)
      const [loading, setLoading] = useState(true)
      const [moreLoading, setMoreLoading] = useState(false)
      const [error, setError] = useState('')

      // Genre chips come from the category page's own filter panel.
      useEffect(() => {
        if (source === 'rank' || categories[source]) return
        let live = true
        getJson('/categories?type=' + encodeURIComponent(source))
          .then((payload) => {
            if (live) setCategories((prev) => ({ ...prev, [source]: payload.groups ?? [] }))
          })
          .catch(() => {})
        return () => {
          live = false
        }
      }, [source, categories])

      const selection = useRef(null)
      const selectList = (nextSource, nextSub) => {
        if (source === nextSource && sub === nextSub) return
        selection.current = null
        setMoreLoading(false)
        setLoading(true)
        setSource(nextSource)
        setSub(nextSub)
      }

      useEffect(() => {
        let live = true
        setLoading(true)
        setError('')
        setItems([])
        setPage(1)
        setHasMore(false)
        const current = { more: false }
        selection.current = current
        const active = () => live && selection.current === current
        getJson(listUrl(source, sub, 1))
          .then((payload) => {
            if (!active()) return
            setItems(payload.items ?? [])
            setHasMore(Boolean(payload.hasMore))
          })
          .catch((cause) => active() && setError(String(cause?.message ?? cause)))
          .finally(() => active() && setLoading(false))
        return () => {
          live = false
          if (selection.current === current) selection.current = null
        }
      }, [source, sub])

      const loadMore = useCallback(() => {
        const current = selection.current
        if (!current || current.more) return
        current.more = true
        const active = () => selection.current === current
        const next = page + 1
        setMoreLoading(true)
        setError('')
        getJson(listUrl(source, sub, next))
          .then((payload) => {
            if (!active()) return
            setItems((prev) => prev.concat(payload.items ?? []))
            setHasMore(Boolean(payload.hasMore))
            setPage(next)
          })
          .catch((cause) => active() && setError(String(cause?.message ?? cause)))
          .finally(() => {
            if (!active()) return
            current.more = false
            setMoreLoading(false)
          })
      }, [page, source, sub])

      const subItems = subItemsOf(source, categories)

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'hg-tabs' },
          SOURCES.map((each) =>
            h(
              'button',
              {
                key: each.id,
                type: 'button',
                className: 'hg-tab',
                'data-active': source === each.id ? '1' : '0',
                onClick: () => selectList(each.id, each.id === 'rank' ? 'hot-drama' : ''),
              },
              each.name,
            ),
          ),
        ),
        subItems.length > 1
          ? h(
              'div',
              { className: 'hg-subs' },
              subItems.map((each) =>
                h(
                  'button',
                  {
                    key: each.key || 'all',
                    type: 'button',
                    className: 'hg-sub',
                    'data-active': sub === each.key ? '1' : '0',
                    onClick: () => selectList(source, each.key),
                  },
                  each.name,
                ),
              ),
            )
          : null,
        error ? h('div', { className: 'hg-err' }, '加载失败：' + error) : null,
        loading
          ? h('div', { className: 'hg-empty' }, '正在加载…')
          : h(
              'div',
              { className: 'hg-grid' },
              items.map((item) => h(Card, { key: item.seriesId, item, onOpen })),
            ),
        !loading && items.length
          ? h(
              'div',
              { className: 'hg-more' },
              h(
                'button',
                {
                  className: 'hg-btn',
                  type: 'button',
                  disabled: !hasMore || moreLoading,
                  onClick: loadMore,
                },
                moreLoading ? '加载中…' : hasMore ? (error ? '重试加载更多' : '加载更多') : '没有更多了',
              ),
            )
          : null,
      )
    }

    function Search(props) {
      const { query, onOpen } = props
      const [moreError, setMoreError] = useState('')
      const moreRequest = useRef(null)
      const [state, setState] = useState({ items: [], hasMore: false, total: 0 })
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      const [page, setPage] = useState(1)
      const [moreLoading, setMoreLoading] = useState(false)

      useEffect(() => {
        let live = true
        setLoading(true)
        setPage(1)
        getJson('/search?q=' + encodeURIComponent(query) + '&page=1')
          .then((payload) => {
            if (!live) return
            setState(payload)
            setError('')
          })
          .catch((cause) => live && setError(String(cause?.message ?? cause)))
          .finally(() => live && setLoading(false))
        return () => {
          live = false
          moreRequest.current = null
        }
      }, [query])

      const more = useCallback(() => {
        if (moreRequest.current) return
        const next = page + 1
        setMoreLoading(true)
        setMoreError('')
        const request = getJson('/search?q=' + encodeURIComponent(query) + '&page=' + next)
        moreRequest.current = request
        const active = () => moreRequest.current === request
        request.then((payload) => {
            if (!active()) return
            setState((prev) => ({
              items: prev.items.concat(payload.items ?? []),
              hasMore: Boolean(payload.hasMore),
              total: payload.total ?? prev.total,
            }))
            setPage(next)
          })
          .catch((cause) => active() && setMoreError(String(cause?.message ?? cause)))
          .finally(() => {
            if (!active()) return
            moreRequest.current = null
            setMoreLoading(false)
          })
      }, [page, query])

      if (loading) return h('div', { className: 'hg-empty' }, '正在搜索「' + query + '」…')
      if (error) return h('div', { className: 'hg-err' }, '搜索失败：' + error)
      if (state.items.length === 0) return h('div', { className: 'hg-empty' }, '没有找到相关短剧')

      return h(
        'div',
        null,
        h('div', { className: 'hg-cmeta' }, '共 ' + state.total + ' 个结果'),
        h(
          'div',
          { className: 'hg-grid', style: { marginTop: 10 } },
          state.items.map((item) => h(Card, { key: item.seriesId, item, onOpen })),
        ),
        moreError ? h('div', { className: 'hg-err', role: 'status' }, '加载更多失败：' + moreError) : null,
        state.hasMore
          ? h(
              'div',
              { style: { textAlign: 'center', marginTop: 14 } },
              h(
                'button',
                {
                  className: 'hg-btn',
                  type: 'button',
                  disabled: moreLoading,
                  onClick: more,
                },
                moreLoading ? '加载中…' : moreError ? '重试加载更多' : '加载更多',
              ),
            )
          : null,
      )
    }

    function Detail(props) {
      const { seriesId, onPlay, onBack, resume } = props
      const [series, setSeries] = useState(null)
      const [episodeState, setEpisodeState] = useState({ status: 'loading', items: [] })
      const [episodeAttempt, setEpisodeAttempt] = useState(0)
      const episodes = episodeState.items
      const [error, setError] = useState('')
      const resumed = useRef(false)

      useEffect(() => {
        let live = true
        setSeries(null)
        setError('')
        getJson('/detail?series_id=' + encodeURIComponent(seriesId))
          .then((payload) => {
            if (live) setSeries(payload.series)
          })
          .catch((cause) => live && setError(String(cause?.message ?? cause)))
        return () => { live = false }
      }, [seriesId])

      useEffect(() => {
        let live = true
        setEpisodeState({ status: 'loading', items: [] })
        const path = '/episodes?series_id=' + encodeURIComponent(seriesId)
        getJson(path, CLIENT_TTL, (payload) => Array.isArray(payload.items))
          .then((payload) => {
            if (!live) return
            setEpisodeState({ status: 'ready', items: payload.items })
          })
          .catch((cause) => {
            if (live) setEpisodeState({ status: 'error', items: [], error: String(cause?.message ?? cause) })
          })
        return () => {
          live = false
        }
      }, [seriesId, episodeAttempt])

      // Coming from 继续观看: jump straight to the recorded episode and second.
      useEffect(() => {
        if (!resume || resumed.current) return
        if (!series || episodes.length === 0) return
        resumed.current = true
        const fallback = Math.min(Math.max(Math.trunc(Number(resume.index) || 0), 0), episodes.length - 1)
        const matched = resume.episodeId == null ? -1 : episodes.findIndex((item) => item.id === String(resume.episodeId))
        const time = resume.episodeId == null || matched >= 0 ? Number(resume.time) || 0 : 0
        onPlay(series, episodes, matched >= 0 ? matched : fallback, time)
      }, [resume, series, episodes, onPlay])

      if (error) return h('div', { className: 'hg-err' }, '加载失败：' + error)
      if (!series) return h('div', { className: 'hg-empty' }, '正在加载剧集…')

      return h(
        'div',
        null,
        h('button', { className: 'hg-back', type: 'button', onClick: onBack }, '← 返回'),
        h(
          'div',
          { className: 'hg-detail' },
          h(Cover, { id: series.hasCover && series.seriesId }),
          h(
            'div',
            { className: 'hg-dmeta' },
            h('div', { className: 'hg-dtitle' }, series.title),
            h('div', { className: 'hg-cmeta' }, series.episodeLabel || series.episodeCount + ' 集'),
            series.tags.length
              ? h(
                  'div',
                  { className: 'hg-tags' },
                  series.tags.map((tag) => h('span', { key: tag, className: 'hg-tag' }, tag)),
                )
              : null,
            series.intro ? h('div', { className: 'hg-intro' }, series.intro) : null,
          ),
        ),
        h(
          'div',
          { className: 'hg-sec' },
          episodes.length ? '选集 · 共 ' + episodes.length + ' 集' : '选集',
        ),
        episodeState.status === 'loading'
          ? h('div', { className: 'hg-cmeta', role: 'status' }, '正在获取分集…')
          : episodeState.status === 'error'
            ? h('div', null,
                h('div', { className: 'hg-err', role: 'status' }, '分集加载失败：' + episodeState.error),
                h('button', {
                  className: 'hg-btn',
                  type: 'button',
                  onClick: () => setEpisodeAttempt((attempt) => attempt + 1),
                }, '重试分集'),
              )
            : episodes.length === 0
              ? h('div', { className: 'hg-cmeta', role: 'status' }, '暂无分集')
              : h(EpisodeGrid, { episodes, onPick: (index) => onPlay(series, episodes, index) }),
      )
    }

    /** Auto-advance preference outlives the panel; default on. */
    const AUTONEXT_KEY = 'hongguo-drama:autonext'

    function readAutoNext() {
      try {
        return localStorage.getItem(AUTONEXT_KEY) !== '0'
      } catch {
        return true
      }
    }

    /** Last chosen definition outlives the panel; default 360p. */
    const DEFINITION_KEY = 'hongguo-drama:definition'

    function readDefinition() {
      try {
        return localStorage.getItem(DEFINITION_KEY) || '360p'
      } catch {
        return '360p'
      }
    }

    /** Danmaku preference outlives the panel; default on. */
    const DANMAKU_KEY = 'hongguo-drama:danmaku'

    function readDanmakuPref() {
      try {
        return localStorage.getItem(DANMAKU_KEY) !== '0'
      } catch {
        return true
      }
    }

    /**
     * Scrolling comment overlay. Pages come from the Host in 30s play-time segments;
     * a rAF loop spawns each comment once when the playhead reaches its offset.
     * Lanes are reused round-robin; overflow comments are dropped, never queued.
     */
    function DanmakuLayer(props) {
      const { seriesId, episodeId, videoRef, enabled } = props
      const layerRef = useRef(null)
      const pool = useRef(new Map())       // id -> {text, offsetMs}
      const spawned = useRef(new Set())
      const fetching = useRef(false)
      const cursor = useRef('')
      const hasMore = useRef(true)
      const lastFetchAt = useRef(-1e9)

      // Reset per episode.
      useEffect(() => {
        pool.current = new Map()
        spawned.current = new Set()
        cursor.current = ''
        hasMore.current = true
        lastFetchAt.current = -1e9
        const layer = layerRef.current
        if (layer) layer.textContent = ''
      }, [episodeId])

      // Fetch the segment covering the playhead (and one lookahead via has_more).
      useEffect(() => {
        if (!enabled || !episodeId) return undefined
        let live = true
        const tick = () => {
          const video = videoRef.current
          if (!video || video.paused || fetching.current || !hasMore.current) return
          const nowMs = video.currentTime * 1000
          if (nowMs - lastFetchAt.current < 25000 && lastFetchAt.current >= 0) return
          fetching.current = true
          lastFetchAt.current = nowMs
          const query = cursor.current
            ? '&cursor=' + encodeURIComponent(cursor.current)
            : '&start_ms=' + Math.max(0, Math.trunc(nowMs))
          getJson('/danmaku?series_id=' + seriesId + '&episode_id=' + episodeId + query, 10 * 60 * 1000)
            .then((page) => {
              if (!live) return
              for (const item of page.items ?? []) {
                if (!pool.current.has(item.id)) pool.current.set(item.id, item)
              }
              cursor.current = page.cursor ?? ''
              hasMore.current = Boolean(page.hasMore && page.cursor)
            })
            .catch(() => { hasMore.current = false })
            .finally(() => { fetching.current = false })
        }
        const timer = setInterval(tick, 1000)
        return () => { live = false; clearInterval(timer) }
      }, [enabled, episodeId, seriesId, videoRef])

      // Spawn loop: move nothing (CSS animation does), only append due comments.
      useEffect(() => {
        if (!enabled) {
          const layer = layerRef.current
          if (layer) layer.textContent = ''
          return undefined
        }
        let raf = 0
        let lane = 0
        const LANES = 6
        const spawn = () => {
          raf = requestAnimationFrame(spawn)
          const video = videoRef.current
          const layer = layerRef.current
          if (!video || !layer || video.paused || video.readyState < 2) return
          const nowMs = video.currentTime * 1000
          for (const item of pool.current.values()) {
            if (spawned.current.has(item.id)) continue
            if (item.offsetMs > nowMs || nowMs - item.offsetMs > 4000) {
              if (item.offsetMs <= nowMs) spawned.current.add(item.id) // stale: skip
              continue
            }
            spawned.current.add(item.id)
            const el = document.createElement('span')
            el.className = 'hg-dm'
            el.textContent = item.text
            el.style.top = (4 + (lane % LANES) * 13) + '%'
            lane += 1
            el.addEventListener('animationend', () => el.remove(), { once: true })
            layer.appendChild(el)
            if (layer.childElementCount > 40) layer.firstElementChild?.remove()
          }
        }
        raf = requestAnimationFrame(spawn)
        return () => cancelAnimationFrame(raf)
      }, [enabled, episodeId, videoRef])

      return h('div', { ref: layerRef, className: 'hg-dmlayer', 'aria-hidden': true })
    }

    function Player(props) {
      const { series, episodes, index, onSelect, onBack, startTime, onProgress } = props
      const [failed, setFailed] = useState(false)
      const [autoNext, setAutoNext] = useState(readAutoNext)
      const [finished, setFinished] = useState(false)
      const [definition, setDefinition] = useState(readDefinition)
      const [definitions, setDefinitions] = useState([])
      const [readySource, setReadySource] = useState('')
      const [danmakuOn, setDanmakuOn] = useState(readDanmakuPref)
      const episode = episodes[index]
      const hasNext = index + 1 < episodes.length
      const videoRef = useRef(null)
      const source = episode ? API + '/media?episode_id=' + encodeURIComponent(episode.id) +
        '&definition=' + encodeURIComponent(definition) : ''
      const transition = useRef(null)
      const qualityIntent = useRef(null)
      const lastSaved = useRef(0)

      useEffect(() => {
        setFailed(false)
        setFinished(false)
      }, [episode?.id, definition])

      useEffect(() => {
        if (!episode) return
        let live = true
        setDefinitions([])
        getJson('/streams?episode_id=' + episode.id, 60 * 1000)
          .then((payload) => {
            if (live) setDefinitions(payload.definitions ?? [])
          })
          .catch(() => {})
        return () => {
          live = false
        }
      }, [episode?.id])

      function pickDefinition(next) {
        if (next === definition || !episode) return
        const video = videoRef.current
        const pending = transition.current
        const intent = qualityIntent.current ?? pending
        qualityIntent.current = {
          episodeId: episode.id,
          time: intent?.episodeId === episode.id ? intent.time : (video?.currentTime ?? 0),
          play: intent?.episodeId === episode.id ? intent.play : Boolean(video && !video.paused && !video.ended),
        }
        try {
          localStorage.setItem(DEFINITION_KEY, next)
        } catch {
          /* The choice still lasts for this panel. */
        }
        setDefinition(next)
      }

      const toggleAutoNext = useCallback(() => {
        setAutoNext((value) => {
          const next = !value
          try {
            localStorage.setItem(AUTONEXT_KEY, next ? '1' : '0')
          } catch {
            /* Private mode: the choice lasts for this panel only. */
          }
          return next
        })
      }, [])

      const toggleDanmaku = useCallback(() => {
        setDanmakuOn((value) => {
          const next = !value
          try {
            localStorage.setItem(DANMAKU_KEY, next ? '1' : '0')
          } catch {
            /* Private mode: the choice lasts for this panel only. */
          }
          return next
        })
      }, [])

      /** Roll into the next episode; the same <video> element is re-pointed. */
      const handleEnded = useCallback(() => {
        setFinished(true)
        if (!autoNext || !hasNext) return
        onSelect(series, episodes, index + 1)
      }, [autoNext, hasNext, onSelect, series, episodes, index])

      // Keep the video element mounted so changing sources preserves native controls and fullscreen.
      useEffect(() => {
        const video = videoRef.current
        if (!video || !source) return
        const intent = qualityIntent.current
        qualityIntent.current = null
        const next = intent?.episodeId === episode.id ? intent : { time: startTime, play: true }
        transition.current = { episodeId: episode.id, source, time: next.time, play: next.play }
        lastSaved.current = 0
        setReadySource('')
        video.src = source
      }, [source, episode?.id, startTime])

      function handleLoadedMetadata(event) {
        const video = event.currentTarget
        const pending = transition.current
        if (pending?.source !== source || video.currentSrc !== video.src) return
        const time = Number(pending.time) || 0
        if (time > 0 && Number.isFinite(video.duration) && video.duration > 0) {
          try {
            video.currentTime = Math.min(time, Math.max(0, video.duration - 0.25))
          } catch {
            /* The browser may reject seeking before the media is ready. */
          }
        }
        transition.current = null
        setReadySource(source)
        if (pending.play) video.play().catch(() => {})
        else video.pause()
      }

      /** Write the watch position at most every 5s, and immediately on pause. */
      const saveProgress = useCallback(
        (event) => {
          if (!onProgress || !episode) return
          const video = event.currentTarget
          if (transition.current || !video.currentSrc || video.currentSrc !== video.src || video.readyState < 1 || !Number.isFinite(video.currentTime)) return
          const now = Date.now()
          if (event.type === 'timeupdate' && now - lastSaved.current < 5000) return
          lastSaved.current = now
          onProgress({
            seriesId: series.seriesId,
            title: series.title,
            cover: series.cover,
            index,
            episodeId: episode.id,
            count: episodes.length,
            position: video.currentTime,
            duration: Number.isFinite(video.duration) ? video.duration : 0,
          })
        },
        [onProgress, series, index, episode, episodes.length],
      )

      if (!episode) return h('div', { className: 'hg-empty' }, '正在获取分集…')

      return h(
        'div',
        null,
        h('button', { className: 'hg-back', type: 'button', onClick: onBack }, '← 返回剧集'),
        h(
          'div',
          { className: 'hg-playbar' },
          h('span', { className: 'hg-cmeta' }, series.title + ' · 第 ' + (index + 1) + ' / ' + episodes.length + ' 集'),
          definitions.length > 1
            ? h(
                'select',
                {
                  className: 'hg-defsel',
                  value: definition,
                  onChange: (event) => pickDefinition(event.target.value),
                  title: '清晰度',
                },
                definitions.map((def) => h('option', { key: def, value: def }, def)),
              )
            : null,
          h(
            'button',
            {
              className: 'hg-toggle',
              type: 'button',
              'data-on': danmakuOn ? '1' : '0',
              onClick: toggleDanmaku,
              title: '弹幕开关',
            },
            danmakuOn ? '弹幕：开' : '弹幕：关',
          ),
          h(
            'button',
            {
              className: 'hg-toggle',
              type: 'button',
              'data-on': autoNext ? '1' : '0',
              onClick: toggleAutoNext,
              title: '播完自动播放下一集',
            },
            autoNext ? '连播：开' : '连播：关',
          ),
        ),
        h(
          'div',
          { className: 'hg-stage' },
          h('video', {
            ref: videoRef,
            controls: readySource === source,
            preload: 'metadata',
            playsInline: true,
            poster: series.hasCover ? coverUrl(series.seriesId) : undefined,
            onError: () => setFailed(true),
            onEnded: handleEnded,
            onLoadedMetadata: handleLoadedMetadata,
            onTimeUpdate: saveProgress,
            onPause: saveProgress,
          }),
          h(DanmakuLayer, {
            seriesId: series.seriesId,
            episodeId: episode.id,
            videoRef,
            enabled: danmakuOn && readySource === source,
          }),
        ),
        readySource !== source && !failed
          ? h('div', { className: 'hg-lock', role: 'status' }, '正在加载片源…')
          : null,
        failed
          ? h(
              'div',
              { className: 'hg-lock', style: { marginTop: 8 } },
              '这一集没能解出片源，换一集试试（首次播放需要解密，约几秒）。',
            )
          : null,
        finished && !hasNext
          ? h('div', { className: 'hg-lock', style: { marginTop: 8 } }, '已经是最后一集了。')
          : null,
        finished && hasNext && !autoNext
          ? h('div', { className: 'hg-lock', style: { marginTop: 8 } }, '连播已关闭：点右上「连播：关」开启，或直接选集。')
          : null,
        h('div', { className: 'hg-sec' }, '选集 · 共 ' + episodes.length + ' 集'),
        h(EpisodeGrid, {
          episodes,
          current: index,
          onPick: (at) => { if (at !== index) onSelect(series, episodes, at) },
        }),
      )
    }

    function Panel() {
      const [route, setRoute] = useState({ name: 'home' })
      const [query, setQuery] = useState('')
      const [draft, setDraft] = useState('')
      const [history, setHistory] = useState(readHistory)
      const [health, setHealth] = useState(null)

      // One health read per panel mount; the Host probes on activation.
      useEffect(() => {
        let live = true
        getJson('/health', 60 * 1000)
          .then((payload) => { if (live) setHealth(payload) })
          .catch(() => {})
        return () => { live = false }
      }, [])

      const recheckHealth = useCallback(() => {
        setHealth(null)
        getJson('/health?probe=1', 0)
          .then((payload) => setHealth(payload))
          .catch(() => setHealth({ state: 'degraded', detail: '健康检查请求失败' }))
      }, [])

      const openSeries = useCallback((item) => {
        setRoute((prev) => ({
          name: 'detail',
          seriesId: item.seriesId,
          from: prev.name === 'detail' || prev.name === 'player' ? prev.from ?? 'home' : prev.name,
        }))
      }, [])
      const openEpisode = useCallback((series, episodes, index, startTime) => {
        setRoute((prev) => ({
          name: 'player',
          series,
          episodes,
          index,
          startTime: Number(startTime) || 0,
          from: prev.from ?? 'home',
        }))
      }, [])
      /** 继续观看: open the series, then let Detail jump to the saved episode. */
      const resumeEntry = useCallback((entry) => {
        setRoute((prev) => ({
          name: 'detail',
          seriesId: entry.seriesId,
          resume: { episodeId: entry.episodeId, index: entry.index, time: entry.position },
          from: prev.name === 'history' ? 'history' : 'home',
        }))
      }, [])
      const remember = useCallback((record) => {
        const next = mergeHistory(readHistory(), record)
        writeHistory(next)
        setHistory(next)
      }, [])
      const clearHistory = useCallback(() => {
        writeHistory([])
        setHistory([])
      }, [])
      const removeEntry = useCallback((seriesId) => {
        const next = readHistory().filter((entry) => entry.seriesId !== seriesId)
        writeHistory(next)
        setHistory(next)
      }, [])
      const submit = useCallback(
        (event) => {
          event.preventDefault()
          const next = draft.trim()
          if (next === '') return
          setQuery(next)
          setRoute({ name: 'search' })
        },
        [draft],
      )

      return h(
        'section',
        { className: 'hg-root' },
        // Rendered as a React element so unmounting removes the rules with the panel.
        h('style', { 'data-hongguo-drama': '' }, CSS),
        health && (health.state === 'broken' || health.state === 'degraded')
          ? h(
              'div',
              { className: 'hg-health', role: 'alert' },
              h(
                'span',
                null,
                health.state === 'broken'
                  ? '片源接口可能已升级，当前版本取不到播放地址。请更新插件（dsh plugin add github:SuCriss/dsh-hongguo）。'
                  : '片源服务暂时异常：' + (health.detail || '未知原因'),
              ),
              h('button', { className: 'hg-healthbtn', type: 'button', onClick: recheckHealth }, '重新检测'),
            )
          : null,
        h(
          'header',
          { className: 'hg-head' },
          h('div', { className: 'hg-title' }, '红果短剧', h('small', null, '边聊边看')),
          h(
            'form',
            { className: 'hg-form', onSubmit: submit },
            h('input', {
              className: 'hg-input',
              value: draft,
              placeholder: '搜剧名：重生 / 太奶奶 / 战神',
              onChange: (event) => setDraft(event.target.value),
            }),
            h('button', { className: 'hg-btn', type: 'submit', 'data-primary': '1' }, '搜索'),
          ),
        ),
        route.name === 'home' || route.name === 'history'
          ? h(
              'div',
              { className: 'hg-switch' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'hg-switchbtn',
                  'data-active': route.name === 'home' ? '1' : '0',
                  onClick: () => setRoute({ name: 'home' }),
                },
                '发现',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'hg-switchbtn',
                  'data-active': route.name === 'history' ? '1' : '0',
                  onClick: () => setRoute({ name: 'history' }),
                },
                '观看历史' + (history.length ? ' · ' + history.length : ''),
              ),
            )
          : null,
        h(
          'div',
          { className: 'hg-body' },
          route.name === 'history'
            ? h(HistoryView, { history, onResume: resumeEntry, onRemove: removeEntry, onClear: clearHistory })
            : route.name === 'search'
              ? h(Search, { key: query, query, onOpen: openSeries })
              : route.name === 'detail'
                ? h(Detail, {
                    key: route.seriesId,
                    seriesId: route.seriesId,
                    resume: route.resume ?? null,
                    onPlay: openEpisode,
                    onBack: () => setRoute({ name: route.from ?? 'home' }),
                  })
                : route.name === 'player'
                  ? h(Player, {
                      series: route.series,
                      episodes: route.episodes ?? [],
                      index: route.index,
                      startTime: route.startTime ?? 0,
                      onProgress: remember,
                      onSelect: openEpisode,
                      onBack: () => setRoute({ name: 'detail', seriesId: route.series.seriesId, from: route.from }),
                    })
                  : h(Home, { onOpen: openSeries }),
        ),
      )
    }

    /** Chip title for the right column tab. */
    function TabTitle() {
      return h('span', null, '红果短剧')
    }

    /**
     * The panel-list icon is rendered by the sidebar and only receives `{ size, active }`;
     * its click dispatches this package's `main` key. This seat opens the right-column tab
     * and, when that succeeded, hands the centre back to the conversation.
     *
     * It renders the full viewer rather than a placeholder: if the right column cannot be
     * opened — or the hand-back is unavailable — the click still lands on a working page
     * instead of an empty one.
     */
    function Launcher(props) {
      const { onOpen, onHandBack } = props
      const fired = useRef(false)

      useEffect(() => {
        if (fired.current) return
        fired.current = true
        // Selecting this panel displaced the Conversation, and the right column refuses to
        // open a tab without a Session surface. Hand the centre back first, then open on a
        // later tick from the plugin's own timer, which survives this unmount.
        try {
          onHandBack()
        } catch {
          /* No layout service; the schedule below still runs. */
        }
        try {
          onOpen()
        } catch {
          /* Nothing to show here: the centre is already back on the conversation. */
        }
      }, [onOpen, onHandBack])

      return h(Panel, null)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // `sidebarRight` is only visible inside an inject scope, so keep that scope's context.
        let sidebarScope = null
        ctx.effect(() => {
          const handle = ctx.inject(['sidebarRight'], (scoped) => {
            sidebarScope = scoped
          })
          return () => {
            sidebarScope = null
            handle?.dispose?.()
          }
        })

        /**
         * Activate this tab. The sidebar exposes `sidebarRight` on its own context rather
         * than a plugin's root context, so fall back the way the shipped plugin does: find
         * the chip carrying this tab's title and click it.
         */
        const clickOwnChip = () => {
          try {
            const chips = document.querySelectorAll('[role="tab"]')
            for (const chip of chips) {
              const text = (chip.textContent || '').trim()
              const label = chip.getAttribute ? chip.getAttribute('aria-label') || '' : ''
              if (text === '红果短剧' || label === '红果短剧') {
                if (chip.getAttribute('aria-selected') !== 'true') chip.click()
                return true
              }
            }
          } catch {
            /* No chip in the document yet. */
          }
          return false
        }

        const expandRightbar = () => {
          try {
            const layout = ctx.get('layout')
            if (layout && typeof layout.openRightbar === 'function') {
              layout.openRightbar(true, false)
              return true
            }
          } catch {
            /* Presentation service unavailable. */
          }
          return false
        }

        let pendingOpen = null
        ctx.effect(() => () => {
          if (pendingOpen !== null) {
            clearTimeout(pendingOpen)
            pendingOpen = null
          }
        })

        const openTabNow = () => {
          for (const host of [sidebarScope, ctx]) {
            if (!host) continue
            try {
              const controller = host.get('sidebarRight')
              if (controller && typeof controller.openTab === 'function') {
                controller.openTab(KIND)
                return true
              }
            } catch {
              // The right column has no Session surface yet; the fallback below handles it.
            }
          }
          return false
        }

        /**
         * Opening a tab requires a mounted Session surface, and the panel-list entry has
         * just displaced it. This timer belongs to the plugin, so it still fires after the
         * launcher unmounts and the Conversation is back in the centre.
         */
        const scheduleOpen = () => {
          if (pendingOpen !== null) clearTimeout(pendingOpen)
          const attempt = (delay, retriesLeft) => {
            pendingOpen = setTimeout(() => {
              pendingOpen = null
              let opened = false
              try {
                opened = openTabNow()
              } catch {
                opened = false
              }
              if (opened) return
              if (retriesLeft > 0) {
                attempt(260, retriesLeft - 1)
                return
              }
              expandRightbar()
              clickOwnChip()
            }, delay)
          }
          attempt(120, 2)
        }

        const handBackToConversation = () => {
          const layout = ctx.get('layout')
          if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null)
        }

        // Right column tab: registered through the right Sidebar's own tab registry, then
        // given its body and chip through the keyed slots that registry dispatches.
        ctx.effect(() => {
          const handle = ctx.inject(['sidebarRightTabs'], (scoped) => {
            const disposers = []
            const tabs = scoped.sidebarRightTabs
            if (!tabs || typeof tabs.register !== 'function') return
            try {
              disposers.push(
                tabs.register({
                  id: KIND,
                  kind: KIND,
                  title: () => '红果短剧',
                  guide: [
                    {
                      order: 30,
                      title: () => '红果短剧',
                      description: () => '搜索短剧、看热播榜并直接播放，不打断当前会话。',
                      icon: Icon,
                    },
                  ],
                }),
              )
              disposers.push(
                scoped.slots.inject('sidebar.right.pane.tab', () =>
                  scoped.slots.register({ name: 'sidebar.right.pane.tab', key: KIND }, Panel),
                ),
              )
              disposers.push(
                scoped.slots.inject('sidebar.right.pane.tab.title', () =>
                  scoped.slots.register({ name: 'sidebar.right.pane.tab.title', key: KIND }, TabTitle),
                ),
              )
            } catch {
              for (const dispose of disposers) dispose()
              return
            }
            return () => {
              for (const dispose of disposers) dispose()
            }
          })
          return () => {
            handle?.dispose?.()
          }
        })

        // Global panel icon in the sidebar's upper list, beside the other panels.
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: KIND, order: 40, label: '红果短剧' },
            Icon,
          ),
        )

        // The panel that icon addresses; it only borrows the centre for one frame.
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: KIND }, () =>
            h(Launcher, { onOpen: scheduleOpen, onHandBack: handBackToConversation }),
          ),
        )
      },
    }
  },
})
