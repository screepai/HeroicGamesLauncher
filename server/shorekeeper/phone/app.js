;(function () {
  'use strict'
  var $ = function (id) {
    return document.getElementById(id)
  }
  var el = {
    top: $('top'),
    cover: $('cover'),
    title: $('title'),
    dot: $('dot'),
    statusText: $('statusText'),
    lang: $('lang'),
    wake: $('wake'),
    chips: $('chips'),
    main: $('main'),
    credit: $('credit'),
    net: $('net'),
    toasts: $('toasts')
  }
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  // Drop the one-time token from the address bar (the server already set the cookie).
  if (location.search.indexOf('t=') !== -1 && history.replaceState)
    history.replaceState(null, '', location.pathname)

  // ---- stepId, ported from src/common/walkthroughProgress.ts ----
  function shortTextHash(text) {
    var hash = 0x811c9dc5
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i)
      hash ^= code & 0xff
      hash = Math.imul(hash, 0x01000193)
      if (code > 0xff) {
        hash ^= (code >>> 8) & 0xff
        hash = Math.imul(hash, 0x01000193)
      }
    }
    return (hash >>> 0).toString(16).padStart(8, '0')
  }
  function stepId(ri, si, step) {
    return ri + ':' + si + ':' + shortTextHash(step.text)
  }

  // ---- state ----
  var live = { active: null, recent: [] } // newest from the server
  var S = { walkthrough: null, progress: null } // guide of the active game
  var browse = null // { gameKey, title, coverUrl, walkthrough, progress } when opening a recent game
  var loaded = false,
    expired = false,
    pending = 0
  var lang = null // 'en' | 'orig'
  var revealed = {}
  var rendered = { sig: '', rows: [], nextId: null, chips: [] }
  try {
    lang = localStorage.getItem('sk_lang')
  } catch (e) {}

  function view() {
    if (browse) return browse
    if (live.active)
      return {
        gameKey: live.active.gameKey,
        title: live.active.title,
        coverUrl: live.active.coverUrl,
        walkthrough: S.walkthrough,
        progress: S.progress
      }
    return null
  }
  function hasEnglish(w) {
    return !!(w && w.english && Object.keys(w.english).length)
  }
  function curLang(w) {
    return lang || (hasEnglish(w) || (w && w.translated) ? 'en' : 'orig')
  }
  function tx(w, s) {
    return s && curLang(w) === 'en' && w.english && w.english[s]
      ? w.english[s]
      : s
  }
  function isJa(w) {
    return w.source === 'seiya-saiga' && !(curLang(w) === 'en')
  }
  function checkable(s) {
    return s.kind === 'choice' || s.kind === 'save' || s.kind === 'ending'
  }
  function routeIndex(v) {
    var w = v.walkthrough,
      n = w.routes.length
    var p = v.progress && v.progress.currentRoute
    var i =
      typeof p === 'number'
        ? p
        : !browse && live.active && typeof live.active.routeIndex === 'number'
          ? live.active.routeIndex
          : 0
    return Math.max(0, Math.min(n - 1, i))
  }
  function pinned(v) {
    return !!(v.progress && typeof v.progress.currentRoute === 'number')
  }
  function following(v) {
    return (
      !pinned(v) &&
      !browse &&
      !!live.active &&
      typeof live.active.routeIndex === 'number'
    )
  }

  // ---- tiny DOM helper ----
  function h(tag, props) {
    var n = document.createElement(tag)
    for (var k in props || {}) {
      var v = props[k]
      if (v == null || v === false) continue
      if (k === 'text') n.textContent = v
      else if (k === 'class') n.className = v
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v)
      else n.setAttribute(k, v === true ? '' : v)
    }
    add(n, Array.prototype.slice.call(arguments, 2))
    return n
  }
  function add(n, kids) {
    kids.forEach(function (c) {
      if (Array.isArray(c)) add(n, c)
      else if (c)
        n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
    })
  }
  var ICONS = {
    arrow:
      '<path d="M3 8h9M8 3.5 12.5 8 8 12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    save: '<path d="M2.5 2.5h8l3 3v8h-11z M5 2.5v3.5h5V2.5 M5 13.5V9.5h6v4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
    sun: '<circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
  }
  function icon(name, cls, box) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    s.setAttribute('viewBox', box || '0 0 16 16')
    s.setAttribute('aria-hidden', 'true')
    if (cls) s.setAttribute('class', cls)
    s.innerHTML = ICONS[name]
    return s
  }
  function toast(msg) {
    var t = h('div', { class: 'toast', text: msg })
    el.toasts.appendChild(t)
    setTimeout(function () {
      t.remove()
    }, 3800)
  }

  // ---- network ----
  function api(method, path, body) {
    return fetch(path, {
      method: method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (r) {
      if (r.status === 401) {
        expired = true
        render()
        throw new Error('auth')
      }
      if (!r.ok) throw new Error('http ' + r.status)
      return r.json()
    })
  }

  function applyState(s, fromBrowse) {
    expired = false
    var prevKey = live.active && live.active.gameKey
    live.active = s.active || null
    live.recent = s.recent || []
    if (fromBrowse) {
      browse = {
        gameKey: fromBrowse,
        walkthrough: s.walkthrough || null,
        progress: s.progress || null
      }
      var r = live.recent.filter(function (g) {
        return g.gameKey === fromBrowse
      })[0]
      browse.title = r
        ? r.title
        : s.walkthrough
          ? s.walkthrough.title
          : fromBrowse
      browse.coverUrl = r ? r.coverUrl : null
    } else {
      if (browse && live.active && live.active.gameKey === browse.gameKey)
        browse = null
      S.walkthrough = s.walkthrough || null
      if (!pending || prevKey !== (live.active && live.active.gameKey))
        S.progress = s.progress || null
    }
    loaded = true
    render()
  }
  function fetchState() {
    return api('GET', '/api/phone/state').then(function (s) {
      applyState(s)
    })
  }
  function openGame(gameKey) {
    api('GET', '/api/phone/state?gameKey=' + encodeURIComponent(gameKey))
      .then(function (s) {
        applyState(s, gameKey)
        window.scrollTo(0, 0)
      })
      .catch(function () {
        toast('Could not open that guide.')
      })
  }
  function leaveBrowse() {
    browse = null
    render()
    window.scrollTo(0, 0)
  }

  var es = null,
    retry = 0,
    retryTimer = null,
    pollTimer = null
  function netPill(on) {
    el.net.hidden = !on
  }
  function connect() {
    if (expired) return
    if (!window.EventSource) {
      if (!pollTimer) {
        pollTimer = setInterval(function () {
          if (!document.hidden && !pending) fetchState().catch(function () {})
        }, 10000)
      }
      return
    }
    if (es) {
      es.close()
      es = null
    }
    clearTimeout(retryTimer)
    es = new EventSource('/api/phone/events')
    es.addEventListener('state', function (e) {
      retry = 0
      netPill(false)
      try {
        applyState(JSON.parse(e.data))
      } catch (err) {}
    })
    es.addEventListener('ping', function () {
      retry = 0
      netPill(false)
    })
    es.onopen = function () {
      netPill(false)
    }
    es.onerror = function () {
      if (es) {
        es.close()
        es = null
      }
      netPill(true)
      fetchState()
        .then(function () {
          netPill(true)
        })
        .catch(function () {})
      retryTimer = setTimeout(
        connect,
        Math.min(15000, 1000 * Math.pow(2, retry++))
      )
    }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return
    if (!es && !expired) {
      retry = 0
      connect()
    }
    if (!pending) fetchState().catch(function () {})
    if (wakeWanted) requestWake()
  })

  // ---- actions ----
  function ensureProgress(v) {
    var p = v === browse ? browse.progress : S.progress
    if (!p) {
      p = { url: v.walkthrough.url, checked: [], updatedAt: '' }
      setProgress(v, p)
    }
    return p
  }
  function setProgress(v, merged) {
    if (v === browse) browse.progress = merged
    else S.progress = merged
  }
  function tick(v, id, on) {
    var set = ensureProgress(v).checked
    var has = set.indexOf(id) !== -1
    if (on === has) return
    if (on) set.push(id)
    else set.splice(set.indexOf(id), 1)
    pending++
    patch(true)
    api('POST', '/api/phone/progress', {
      gameKey: v.gameKey,
      url: v.walkthrough.url,
      stepId: id,
      checked: on
    })
      .then(function (merged) {
        pending--
        if (!pending && view() && view().gameKey === v.gameKey) {
          setProgress(view(), merged)
          patch(false)
          renderMeta(view(), view().walkthrough)
        }
      })
      .catch(function () {
        pending--
        var cur = ensureProgress(v).checked,
          i = cur.indexOf(id)
        if (on && i !== -1) cur.splice(i, 1)
        else if (!on && i === -1) cur.push(id)
        patch(false)
        toast("Couldn't save that tick. Check the connection.")
      })
  }
  function setRoute(v, i) {
    var p = ensureProgress(v),
      prev = p.currentRoute
    if (i == null) delete p.currentRoute
    else p.currentRoute = i
    render(true)
    pending++
    api('POST', '/api/phone/route', {
      gameKey: v.gameKey,
      url: v.walkthrough.url,
      currentRoute: i
    })
      .then(function (merged) {
        pending--
        if (!pending && view() && view().gameKey === v.gameKey) {
          setProgress(view(), merged)
          render()
        }
      })
      .catch(function () {
        pending--
        var q = ensureProgress(v)
        if (prev == null) delete q.currentRoute
        else q.currentRoute = prev
        render(true)
        toast("Couldn't change the route. Check the connection.")
      })
  }

  // ---- render ----
  function render(scroll) {
    var v = view()
    renderHeader(v)
    if (expired) {
      return showMain(
        [
          h(
            'div',
            { class: 'empty' },
            h('strong', { text: 'This link has expired' }),
            'Scan the QR code in Heroic again to reconnect.'
          )
        ],
        ''
      )
    }
    if (!loaded) return
    if (!v)
      return showMain(
        recentList(
          'Recent',
          'Nothing played yet. Start a visual novel in Heroic and its guide shows up here.'
        ),
        ''
      )
    if (!v.walkthrough) {
      var nodes = []
      if (browse) nodes.push(browseBar())
      nodes.push(
        h(
          'div',
          { class: 'empty' },
          h('strong', { text: 'No guide selected for this game' }),
          "Pick one in Heroic's Walkthrough tab."
        )
      )
      return showMain(nodes, '')
    }
    renderGuide(v, scroll)
  }
  function showMain(nodes, sig) {
    rendered.sig = sig
    rendered.rows = []
    el.chips.hidden = true
    el.main.replaceChildren.apply(el.main, nodes)
    el.credit.replaceChildren()
  }
  function browseBar() {
    var txt = live.active ? 'Back to now playing' : 'Back to recent'
    return h(
      'div',
      { class: 'meta' },
      h('button', {
        type: 'button',
        class: 'link',
        onclick: leaveBrowse,
        text: '\u2190 ' + txt
      })
    )
  }
  function recentList(label, emptyMsg) {
    var out = []
    var items = live.recent || []
    if (!items.length) {
      out.push(
        h(
          'div',
          { class: 'empty' },
          h('strong', { text: 'Nothing playing' }),
          emptyMsg
        )
      )
      return out
    }
    out.push(h('h2', { class: 'sect', text: label }))
    out.push(
      h(
        'ul',
        { class: 'recent' },
        items.map(function (g) {
          return h(
            'li',
            null,
            h(
              'button',
              {
                type: 'button',
                onclick: function () {
                  openGame(g.gameKey)
                }
              },
              g.coverUrl
                ? h('img', { src: g.coverUrl, alt: '', loading: 'lazy' })
                : h('span', { class: 'ph' }),
              h(
                'span',
                { class: 't' },
                g.title,
                h('br'),
                h('span', {
                  class: 's',
                  text: g.walkthroughKey ? 'Guide ready' : 'No guide yet'
                })
              )
            )
          )
        })
      )
    )
    return out
  }

  function renderHeader(v) {
    var a = live.active
    el.title.textContent = v ? v.title : 'Shorekeeper'
    var c = v && v.coverUrl
    if (c) {
      if (el.cover.getAttribute('src') !== c) el.cover.src = c
      el.cover.hidden = false
    } else {
      el.cover.hidden = true
      el.cover.removeAttribute('src')
    }
    el.dot.className = 'dot' + (a ? ' live' : '')
    el.statusText.textContent = expired
      ? 'Not connected'
      : !loaded
        ? 'Connecting\u2026'
        : !a
          ? 'Not playing'
          : browse && browse.gameKey !== a.gameKey
            ? 'Now playing: ' + a.title
            : 'Playing on ' + (a.device || 'your PC')
    var w = v && v.walkthrough
    el.lang.hidden = !hasEnglish(w)
    if (w)
      Array.prototype.forEach.call(el.lang.children, function (b) {
        b.setAttribute('aria-pressed', String(b.dataset.lang === curLang(w)))
      })
  }

  function renderGuide(v, scroll) {
    var w = v.walkthrough,
      ri = routeIndex(v),
      route = w.routes[ri]
    if (!route)
      return showMain(
        [
          h(
            'div',
            { class: 'empty' },
            h('strong', { text: 'This guide has no routes' })
          )
        ],
        ''
      )
    var sig = [v.gameKey, w.url, ri, curLang(w), w.routes.length].join('|')
    if (sig === rendered.sig) {
      renderMeta(v, w)
      patch(!!scroll)
      return
    }
    rendered.sig = sig
    buildChips(v, w, ri)
    rendered.rows = []
    var lj = isJa(w) ? 'ja' : null
    var list = h('ol', { class: 'steps' })
    route.steps.forEach(function (st, si) {
      var id = stepId(ri, si, st),
        txt = tx(w, st.text),
        hint = tx(w, st.hint)
      var can = checkable(st)
      var cls = 'step ' + st.kind + (can ? '' : ' label')
      var li = h('li', { class: cls })
      var row = {
        li: li,
        id: id,
        st: st,
        can: can,
        btn: null,
        body: null,
        blurred: false
      }
      if (can) {
        row.btn = h('button', {
          type: 'button',
          class: 'check',
          'aria-pressed': 'false',
          onclick: function () {
            var r = row
            tick(view(), r.id, r.btn.getAttribute('aria-pressed') !== 'true')
          }
        })
        li.appendChild(row.btn)
      }
      var inner = []
      if (st.kind === 'ending')
        inner.push(h('span', { class: 'badge', text: 'Ending' }), h('br'))
      var t = h('span', { class: 'text', lang: lj })
      if (st.kind === 'choice') t.appendChild(icon('arrow', 'glyph'))
      if (st.kind === 'save') t.appendChild(icon('save', 'glyph'))
      t.appendChild(document.createTextNode(txt))
      inner.push(t)
      if (hint) inner.push(h('span', { class: 'hint', lang: lj, text: hint }))
      if (st.kind === 'ending' || st.spoiler) {
        row.blurred = !revealed[id]
        row.body = h(
          'button',
          {
            type: 'button',
            class: 'body',
            style: 'text-align:left',
            onclick: function () {
              revealed[id] = true
              patch(false)
            }
          },
          inner
        )
      } else row.body = h('div', { class: 'body' }, inner)
      li.appendChild(row.body)
      list.appendChild(li)
      rendered.rows.push(row)
    })
    var metaBox = h('div', { id: 'metabox' })
    var nodes = []
    if (browse) nodes.push(browseBar())
    nodes.push(
      metaBox,
      h(
        'div',
        { class: 'meter', 'aria-hidden': 'true' },
        h('i', { id: 'meter' })
      ),
      list
    )
    el.main.replaceChildren.apply(el.main, nodes)
    el.credit.replaceChildren(
      'Guide from ',
      h('a', {
        href: w.url,
        target: '_blank',
        rel: 'noopener noreferrer',
        text: w.source === 'nookgaming' ? 'nookgaming.com' : 'seiya-saiga.com'
      })
    )
    rendered.nextId = undefined
    renderMeta(v, w)
    patch(true)
  }

  function buildChips(v, w, ri) {
    el.chips.hidden = w.routes.length < 2
    rendered.chips = w.routes.map(function (r, i) {
      return h('button', {
        type: 'button',
        class: 'chip',
        lang: isJa(w) ? 'ja' : null,
        text: tx(w, r.name) || 'Route ' + (i + 1),
        onclick: function () {
          var cv = view()
          if ((cv && routeIndex(cv) !== i) || (cv && !pinned(cv)))
            setRoute(cv, i)
        }
      })
    })
    el.chips.replaceChildren.apply(el.chips, rendered.chips)
  }
  function renderMeta(v, w) {
    var ri = routeIndex(v),
      box = $('metabox'),
      n = 0,
      d = 0
    rendered.chips.forEach(function (c, i) {
      c.setAttribute('aria-current', String(i === ri))
    })
    var cur = rendered.chips[ri]
    if (cur && !el.chips.hidden)
      el.chips.scrollTo({
        left: Math.max(
          0,
          cur.offsetLeft - (el.chips.clientWidth - cur.offsetWidth) / 2
        ),
        behavior: 'auto'
      })
    var done = v.progress ? v.progress.checked : []
    w.routes[ri].steps.forEach(function (s, si) {
      if (checkable(s)) {
        n++
        if (done.indexOf(stepId(ri, si, s)) !== -1) d++
      }
    })
    var kids = [
      h('span', { text: d + ' / ' + n + ' done' }),
      h('span', { class: 'grow' })
    ]
    if (following(v))
      kids.push(h('span', { class: 'tag', text: 'Following the game' }))
    else if (
      pinned(v) &&
      !browse &&
      live.active &&
      typeof live.active.routeIndex === 'number'
    )
      kids.push(
        h('button', {
          type: 'button',
          class: 'link',
          text: 'Follow game',
          onclick: function () {
            setRoute(view(), null)
          }
        })
      )
    else if (pinned(v)) kids.push(h('span', { text: 'Route pinned' }))
    box.className = 'meta'
    box.replaceChildren.apply(box, kids)
    var m = $('meter')
    if (m) m.style.width = (n ? Math.round((100 * d) / n) : 0) + '%'
  }

  // Update ticks, the "Next" marker and spoiler blur in place (keeps scroll and focus).
  function patch(scrollToNext) {
    var v = view()
    if (!v || !v.walkthrough || !rendered.rows.length) return
    var set = {}
    ;(v.progress ? v.progress.checked : []).forEach(function (x) {
      set[x] = 1
    })
    var nextId = null,
      nextRow = null
    rendered.rows.forEach(function (r) {
      if (!r.can) return
      var on = !!set[r.id]
      r.btn.setAttribute('aria-pressed', String(on))
      r.li.classList.toggle('done', on)
      if (!on && !nextRow) {
        nextRow = r
        nextId = r.id
      }
    })
    rendered.rows.forEach(function (r) {
      r.li.classList.toggle('next', r === nextRow)
      if (r.body.tagName === 'BUTTON') {
        r.blurred = !revealed[r.id]
        r.li.classList.toggle('blur', r.blurred)
        r.body.setAttribute('aria-label', r.blurred ? 'Reveal ending' : '')
        if (!r.blurred) r.body.removeAttribute('aria-label')
      }
      if (r.can)
        r.btn.setAttribute(
          'aria-label',
          (r.st.kind === 'ending' && r.blurred
            ? 'Ending'
            : r.body.textContent.replace(/^Ending/, '')
          ).trim()
        )
    })
    renderMetaCount(v)
    var changed = nextId !== rendered.nextId
    rendered.nextId = nextId
    if (scrollToNext && nextRow && changed)
      requestAnimationFrame(function () {
        nextRow.li.scrollIntoView({
          block: 'center',
          behavior: reduced ? 'auto' : 'smooth'
        })
      })
  }
  function renderMetaCount(v) {
    var w = v.walkthrough,
      ri = routeIndex(v),
      n = 0,
      d = 0,
      done = v.progress ? v.progress.checked : []
    w.routes[ri].steps.forEach(function (s, si) {
      if (checkable(s)) {
        n++
        if (done.indexOf(stepId(ri, si, s)) !== -1) d++
      }
    })
    var box = $('metabox')
    if (box && box.firstChild)
      box.firstChild.textContent = d + ' / ' + n + ' done'
    var m = $('meter')
    if (m) m.style.width = (n ? Math.round((100 * d) / n) : 0) + '%'
  }

  // ---- toggles ----
  el.lang.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-lang]')
    if (!b) return
    lang = b.dataset.lang
    try {
      localStorage.setItem('sk_lang', lang)
    } catch (err) {}
    render()
  })
  var wakeLock = null,
    wakeWanted = false
  function requestWake() {
    navigator.wakeLock
      .request('screen')
      .then(function (l) {
        wakeLock = l
        l.addEventListener('release', function () {
          wakeLock = null
        })
      })
      .catch(function () {
        wakeWanted = false
        syncWake()
      })
  }
  function syncWake() {
    el.wake.setAttribute('aria-pressed', String(wakeWanted))
    try {
      localStorage.setItem('sk_wake', wakeWanted ? '1' : '')
    } catch (e) {}
  }
  if (navigator.wakeLock && navigator.wakeLock.request) {
    el.wake.appendChild(icon('sun', '', '0 0 24 24'))
    el.wake.hidden = false
    try {
      wakeWanted = !!localStorage.getItem('sk_wake')
    } catch (e) {}
    if (wakeWanted) requestWake()
    syncWake()
    el.wake.addEventListener('click', function () {
      wakeWanted = !wakeWanted
      if (wakeWanted) requestWake()
      else if (wakeLock) wakeLock.release()
      syncWake()
    })
  }

  render()
  fetchState()
    .catch(function (e) {
      if (!expired) {
        loaded = true
        netPill(true)
        render()
      }
    })
    .then(connect)
})()
