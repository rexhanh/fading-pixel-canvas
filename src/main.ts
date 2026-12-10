import './style.css'
import { createClient } from '@supabase/supabase-js'

// Publishable values: safe to ship in the browser. All writes are guarded
// by RLS and the paint() database function.
const SUPABASE_URL = 'https://vfmhowqwfiazftqhxayg.supabase.co'
const SUPABASE_KEY = 'sb_publishable_zF24RH7LPMmyPLbLkohwOA_RFHu1VdI'

const SIZE = 160
const DECAY_MS = 5 * 60 * 1000
const PAINT_INTERVAL_MS = 100
const CURSOR_INTERVAL_MS = 90
const CURSOR_TTL_MS = 6000
const MAX_CURSORS = 10
const NAMES = ['Fox', 'Owl', 'Otter', 'Lynx', 'Wren', 'Koi', 'Moth', 'Hare', 'Crow', 'Newt', 'Seal', 'Yak', 'Ibis', 'Mole', 'Puma', 'Swan']
const PALETTE = ['#3ecf8e', '#7aa2ff', '#f0616d', '#f5a623', '#f7e463', '#c77dff', '#ff8fc7', '#ffffff']
const COLOR_NAMES = ['Green', 'Blue', 'Red', 'Orange', 'Yellow', 'Purple', 'Pink', 'White']
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const fmt = new Intl.NumberFormat()

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY)

// ---------- state ----------
const colors: (string | null)[] = new Array(SIZE * SIZE).fill(null)
const stamps = new Float64Array(SIZE * SIZE) // server-clock ms of last paint
let clockOffset = 0 // local clock minus server clock, estimated from live events
let offsetKnown = false
let myColor = PALETTE[Math.floor(Math.random() * PALETTE.length)]
let signedIn = false
const myId = crypto.randomUUID()
const myName = NAMES[Math.floor(Math.random() * NAMES.length)]
type Cursor = {
  x: number // where they are now (cell)
  y: number
  dx: number // where we draw them (eased toward x, y)
  dy: number
  color: string
  name: string
  painting: boolean
  seen: number
}
const cursors = new Map<string, Cursor>()
let hover: { x: number; y: number } | null = null

const serverNow = () => Date.now() - clockOffset
const idx = (x: number, y: number) => y * SIZE + x

// ---------- dom ----------
const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!
const ctx = canvas.getContext('2d')!
const onlineEl = document.querySelector<HTMLElement>('#online')!
const aliveEl = document.querySelector<HTMLElement>('#alive')!
const statusEl = document.querySelector<HTMLElement>('#status')!
const hintEl = document.querySelector<HTMLElement>('#hint')!
const paletteEl = document.querySelector<HTMLElement>('#palette')!

function setStatus(text: string, kind: '' | 'live' | 'error' = '') {
  statusEl.textContent = text
  statusEl.className = `status ${kind}`.trim()
}

function renderPalette() {
  paletteEl.replaceChildren(
    ...PALETTE.map((c) => {
      const b = document.createElement('button')
      b.className = 'swatch'
      b.style.background = c
      b.type = 'button'
      b.title = COLOR_NAMES[PALETTE.indexOf(c)]
      b.setAttribute('aria-label', COLOR_NAMES[PALETTE.indexOf(c)])
      b.setAttribute('aria-pressed', String(c === myColor))
      b.onclick = () => {
        myColor = c
        renderPalette()
      }
      return b
    }),
  )
}
renderPalette()

// ---------- view (full screen, pan and zoom) ----------
// Everything here is in device pixels. view.s is the size of one cell;
// (view.ox, view.oy) is the top-left corner of the board on screen.
const headerEl = document.querySelector<HTMLElement>('.top')!
const toolbarEl = document.querySelector<HTMLElement>('.toolbar')!
const zoomInBtn = document.querySelector<HTMLButtonElement>('#zoomIn')!
const zoomOutBtn = document.querySelector<HTMLButtonElement>('#zoomOut')!
const zoomFitBtn = document.querySelector<HTMLButtonElement>('#zoomFit')!
const moveBtn = document.querySelector<HTMLButtonElement>('#moveBtn')!

let dpr = 1
const view = { s: 4, ox: 0, oy: 0 }
let fitted = true // showing the whole board
let topReserve = 0 // space taken by the header and the toolbar, measured on resize
let bottomReserve = 0
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function fitScale() {
  const availW = canvas.width - 24 * dpr
  const availH = canvas.height - topReserve - bottomReserve
  return Math.max(1, Math.min(availW, availH) / SIZE)
}

function updateZoomUi() {
  zoomOutBtn.disabled = fitted
  zoomFitBtn.disabled = fitted
  zoomInBtn.disabled = view.s >= 48 * dpr
}

function fit() {
  view.s = fitScale()
  const board = SIZE * view.s
  view.ox = (canvas.width - board) / 2
  view.oy = topReserve + (canvas.height - topReserve - bottomReserve - board) / 2
  fitted = true
  updateZoomUi()
}

function clampView() {
  const board = SIZE * view.s
  view.ox = clamp(view.ox, canvas.width / 2 - board, canvas.width / 2)
  view.oy = clamp(view.oy, canvas.height / 2 - board, canvas.height / 2)
}

function zoomAt(cx: number, cy: number, factor: number) {
  const min = fitScale()
  const next = clamp(view.s * factor, min, 48 * dpr)
  if (next <= min * 1.001) return fit()
  view.ox = cx - ((cx - view.ox) * next) / view.s
  view.oy = cy - ((cy - view.oy) * next) / view.s
  view.s = next
  fitted = false
  clampView()
  updateZoomUi()
}

function panBy(dx: number, dy: number) {
  if (fitted) return
  view.ox += dx
  view.oy += dy
  clampView()
}

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr))
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  topReserve = (headerEl.getBoundingClientRect().bottom + 10) * dpr
  bottomReserve = (window.innerHeight - toolbarEl.getBoundingClientRect().top + 10) * dpr
  if (fitted) fit()
  else clampView()
}
const ro = new ResizeObserver(resize)
ro.observe(canvas)
ro.observe(headerEl)
ro.observe(toolbarEl)
resize()

const centerX = () => canvas.width / 2
const centerY = () => topReserve + (canvas.height - topReserve - bottomReserve) / 2
zoomInBtn.onclick = () => zoomAt(centerX(), centerY(), 1.6)
zoomOutBtn.onclick = () => zoomAt(centerX(), centerY(), 1 / 1.6)
zoomFitBtn.onclick = () => fit()

// ---------- drawing ----------
let lastAlive = -1
function draw() {
  const W = canvas.width
  const H = canvas.height
  const cell = view.s
  const { ox, oy } = view
  const board = SIZE * cell
  const now = serverNow()
  ctx.clearRect(0, 0, W, H)

  // the board itself
  ctx.fillStyle = '#13131b'
  ctx.strokeStyle = '#2a2a37'
  ctx.lineWidth = dpr
  ctx.beginPath()
  ctx.roundRect(ox, oy, board, board, Math.min(10 * dpr, cell * 2))
  ctx.fill()
  ctx.stroke()

  // cells currently on screen
  const x0 = Math.max(0, Math.floor(-ox / cell))
  const x1 = Math.min(SIZE - 1, Math.floor((W - ox) / cell))
  const y0 = Math.max(0, Math.floor(-oy / cell))
  const y1 = Math.min(SIZE - 1, Math.floor((H - oy) / cell))

  // grid lines appear once you are zoomed in far enough to use them
  if (cell >= 7 * dpr) {
    ctx.strokeStyle = 'rgba(255,255,255,0.055)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = x0; x <= x1 + 1; x++) {
      const px = Math.round(ox + x * cell) + 0.5
      ctx.moveTo(px, Math.max(oy, 0))
      ctx.lineTo(px, Math.min(oy + board, H))
    }
    for (let y = y0; y <= y1 + 1; y++) {
      const py = Math.round(oy + y * cell) + 0.5
      ctx.moveTo(Math.max(ox, 0), py)
      ctx.lineTo(Math.min(ox + board, W), py)
    }
    ctx.stroke()
  }

  let alive = 0
  let glowBudget = 250
  for (let i = 0; i < colors.length; i++) {
    const c = colors[i]
    if (!c) continue
    const life = 1 - (now - stamps[i]) / DECAY_MS
    if (life <= 0) {
      colors[i] = null
      continue
    }
    alive++
    const x = i % SIZE
    const y = (i - x) / SIZE
    if (x < x0 || x > x1 || y < y0 || y > y1) continue
    // pixels dim and shrink as they are forgotten
    const scale = 0.5 + 0.5 * Math.min(1, life * 1.4)
    const s = cell * scale
    const o = (cell - s) / 2
    ctx.globalAlpha = Math.min(1, 0.12 + life)
    ctx.fillStyle = c
    // fresh pixels glow for their first few seconds (capped per frame to stay smooth)
    const glow = life > 0.97 && glowBudget > 0
    if (glow) {
      glowBudget--
      ctx.shadowColor = c
      ctx.shadowBlur = Math.max(4, cell * 1.6) * ((life - 0.97) / 0.03)
    }
    ctx.fillRect(ox + x * cell + o, oy + y * cell + o, s, s)
    if (glow) ctx.shadowBlur = 0
  }
  ctx.globalAlpha = 1

  // other painters: the 10 most recently active, each with a name tag
  const t = Date.now()
  const active = [...cursors.entries()]
    .filter(([id, cur]) => {
      if (t - cur.seen <= CURSOR_TTL_MS) return true
      cursors.delete(id)
      return false
    })
    .sort((a, b) => b[1].seen - a[1].seen)
    .slice(0, MAX_CURSORS)
  const fontPx = Math.round(12 * dpr)
  ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, sans-serif`
  ctx.textBaseline = 'middle'
  for (const [, cur] of active) {
    const ease = reduceMotion ? 1 : 0.3
    cur.dx += (cur.x - cur.dx) * ease
    cur.dy += (cur.y - cur.dy) * ease
    const age = t - cur.seen
    const fade = Math.min(1, (CURSOR_TTL_MS - age) / 1500)
    const ring = Math.max(cell, 9 * dpr)
    const cx = ox + cur.dx * cell + cell / 2 - ring / 2
    const cy = oy + cur.dy * cell + cell / 2 - ring / 2
    ctx.globalAlpha = fade

    // ring around the cell; it pulses while they are painting
    const grow = cur.painting ? ring * (reduceMotion ? 0.35 : 0.35 + 0.25 * Math.sin(t / 110)) : 0
    ctx.lineWidth = Math.max(1.5 * dpr, ring * 0.12)
    ctx.strokeStyle = cur.color
    if (cur.painting) {
      ctx.shadowColor = cur.color
      ctx.shadowBlur = ring * 1.5
    }
    ctx.beginPath()
    ctx.roundRect(cx - grow, cy - grow, ring + grow * 2, ring + grow * 2, ring * 0.3)
    ctx.stroke()
    ctx.shadowBlur = 0

    // name tag, flipped to stay on screen
    const label = cur.painting ? `${cur.name} is painting` : cur.name
    const padX = fontPx * 0.5
    const tw = ctx.measureText(label).width + padX * 2
    const th = fontPx * 1.6
    let lx = cx + ring + 4 * dpr
    let ly = cy + ring + 4 * dpr
    if (lx + tw > W) lx = cx - 4 * dpr - tw
    if (ly + th > H) ly = cy - 4 * dpr - th
    ctx.fillStyle = cur.color
    ctx.beginPath()
    ctx.roundRect(lx, ly, tw, th, th / 2)
    ctx.fill()
    ctx.fillStyle = '#0b0b10'
    ctx.fillText(label, lx + padX, ly + th / 2 + 0.5)
  }
  ctx.globalAlpha = 1

  // ghost preview of a picture stamp under the mouse
  if (armed && hover) {
    const sx = hover.x - Math.floor(armed.w / 2)
    const sy = hover.y - Math.floor(armed.h / 2)
    ctx.globalAlpha = 0.65
    for (let j = 0; j < armed.cells.length; j++) {
      const c = armed.cells[j]
      if (!c) continue
      const gx = sx + (j % armed.w)
      const gy = sy + Math.floor(j / armed.w)
      if (gx < 0 || gy < 0 || gx >= SIZE || gy >= SIZE) continue
      ctx.fillStyle = c
      ctx.fillRect(ox + gx * cell, oy + gy * cell, cell + 0.5, cell + 0.5)
    }
    ctx.globalAlpha = 1
  }

  if (hover && !armed && !panMode) {
    const box = Math.max(cell, 8 * dpr)
    ctx.lineWidth = Math.max(1.5 * dpr, box * 0.1)
    ctx.strokeStyle = myColor
    ctx.beginPath()
    ctx.roundRect(
      ox + hover.x * cell + cell / 2 - box / 2,
      oy + hover.y * cell + cell / 2 - box / 2,
      box,
      box,
      box * 0.2,
    )
    ctx.stroke()
  }

  if (alive !== lastAlive) {
    lastAlive = alive
    aliveEl.textContent = fmt.format(alive)
    hintEl.classList.toggle('hidden', alive > 0)
  }
  requestAnimationFrame(draw)
}
requestAnimationFrame(draw)

// ---------- data ----------
function applyPixel(x: number, y: number, color: string, updatedAt: string) {
  const ts = Date.parse(updatedAt)
  const i = idx(x, y)
  if (ts < stamps[i]) return // ignore anything older than what we already show
  colors[i] = color
  stamps[i] = ts
}

async function loadPixels() {
  const since = new Date(Date.now() - DECAY_MS - 60_000).toISOString()
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('pixels')
      .select('x,y,color,updated_at')
      .gt('updated_at', since)
      .order('y')
      .order('x')
      .range(from, from + 999)
    if (error) throw error
    for (const p of data) applyPixel(p.x, p.y, p.color, p.updated_at)
    if (data.length < 1000) break
  }
}

// Live events arrive right after commit, so the smallest gap we ever see
// between our clock and an event's timestamp is our clock offset.
function syncClock(serverMs: number) {
  const gap = Date.now() - serverMs
  if (!offsetKnown || gap < clockOffset) {
    clockOffset = gap
    offsetKnown = true
  }
}

function setCell(x: number, y: number, color: string, ts: number) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return
  const i = idx(x, y)
  if (ts < stamps[i]) return
  colors[i] = color
  stamps[i] = ts
}

// The database sends these itself (realtime.send inside paint() and stamp()):
// one message per pixel and a single message for a whole stamp.
// The topic is private, so browsers can listen but cannot send to it.
function subscribePixels() {
  supabase
    .channel('canvas', { config: { private: true } })
    .on('broadcast', { event: 'pixel' }, ({ payload }) => {
      const p = payload as { x: number; y: number; c: string; t: number }
      syncClock(p.t)
      setCell(p.x, p.y, p.c, p.t)
    })
    .on('broadcast', { event: 'stamp' }, ({ payload }) => {
      const p = payload as { x: number; y: number; w: number; cells: (string | null)[]; t: number }
      syncClock(p.t)
      p.cells.forEach((c, j) => {
        if (c) setCell(p.x + (j % p.w), p.y + Math.floor(j / p.w), c.toLowerCase(), p.t)
      })
    })
    .subscribe((state) => {
      if (state === 'SUBSCRIBED') {
        setStatus(signedIn ? 'Live' : 'Live (view only)', 'live')
        // catch anything painted between first load and subscription
        loadPixels().catch(() => {})
      } else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
        setStatus('Reconnecting…')
      }
    })
}

// ---------- presence and cursors ----------
const room = supabase.channel('room', { config: { presence: { key: myId } } })

function subscribeRoom() {
  room
    .on('presence', { event: 'sync' }, () => {
      onlineEl.textContent = fmt.format(Math.max(1, Object.keys(room.presenceState()).length))
    })
    .on('broadcast', { event: 'cursor' }, ({ payload }) => {
      const { id, x, y, color, name, painting } = payload as {
        id: string
        x: number
        y: number
        color: string
        name: string
        painting: boolean
      }
      if (typeof id !== 'string' || id === myId) return
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= SIZE || y >= SIZE) return
      if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return
      const safeName = typeof name === 'string' && /^[A-Za-z]{2,8}$/.test(name) ? name : 'Guest'
      const cur = cursors.get(id)
      if (cur) {
        Object.assign(cur, { x, y, color, name: safeName, painting: painting === true, seen: Date.now() })
      } else {
        if (cursors.size > 200) return // ignore floods
        cursors.set(id, { x, y, dx: x, dy: y, color, name: safeName, painting: painting === true, seen: Date.now() })
      }
    })
    .subscribe((state) => {
      if (state === 'SUBSCRIBED') room.track({ at: Date.now() })
    })
}

let lastCursorSent = 0
function sendCursor(x: number, y: number, painting: boolean, force = false) {
  const t = Date.now()
  if (!force && t - lastCursorSent < CURSOR_INTERVAL_MS) return
  lastCursorSent = t
  room.send({
    type: 'broadcast',
    event: 'cursor',
    payload: { id: myId, x, y, color: myColor, name: myName, painting },
  })
}

// ---------- painting ----------
// Cells show up instantly on your own screen, then drain to the database
// one at a time at the pace the server-side cooldown allows.
const MAX_QUEUE = 300
const queue: { x: number; y: number; color: string; prevColor: string | null; prevStamp: number; stamp: number }[] = []
let draining = false

function requestPaint(x: number, y: number) {
  if (!signedIn || queue.length >= MAX_QUEUE) return
  const i = idx(x, y)
  const stamp = serverNow()
  queue.push({ x, y, color: myColor, prevColor: colors[i], prevStamp: stamps[i], stamp })
  colors[i] = myColor
  stamps[i] = stamp
  if (!draining) drain()
}

async function drain() {
  draining = true
  while (queue.length) {
    const job = queue[0]
    const started = Date.now()
    const { error } = await supabase.rpc('paint', { px: job.x, py: job.y, pcolor: job.color })
    if (error && /cooldown/.test(error.message)) {
      await new Promise((r) => setTimeout(r, PAINT_INTERVAL_MS))
      continue // try the same cell again
    }
    queue.shift()
    const i = idx(job.x, job.y)
    if (error && stamps[i] === job.stamp) {
      // refused for another reason: put back what was there
      colors[i] = job.prevColor
      stamps[i] = job.prevStamp
    }
    const wait = PAINT_INTERVAL_MS - (Date.now() - started)
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  }
  draining = false
}

// Fill in every cell between two points so a fast drag leaves a solid line.
function paintLine(x0: number, y0: number, x1: number, y1: number) {
  const dx = Math.abs(x1 - x0)
  const dy = Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx - dy
  let x = x0
  let y = y0
  while (x !== x1 || y !== y1) {
    const e2 = 2 * err
    if (e2 > -dy) {
      err -= dy
      x += sx
    }
    if (e2 < dx) {
      err += dx
      y += sy
    }
    requestPaint(x, y)
  }
}

// ---------- picture stamps ----------
// The picture is shrunk in the browser and never uploaded; only the
// resulting grid of colours is sent, in a single stamp() call.
const STAMP_MAX = 48
const STAMP_COOLDOWN_MS = 20_000
type Stamp = { w: number; h: number; cells: (string | null)[] }
let armed: Stamp | null = null
let stampReadyAt = 0

const stampBtn = document.querySelector<HTMLButtonElement>('#stampBtn')!
const fileInput = document.querySelector<HTMLInputElement>('#file')!
const stampMsg = document.querySelector<HTMLElement>('#stampMsg')!
const hex2 = (n: number) => n.toString(16).padStart(2, '0')

async function pixelate(file: File): Promise<Stamp> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const k = Math.min(1, STAMP_MAX / Math.max(bmp.width, bmp.height))
  const w = Math.max(1, Math.round(bmp.width * k))
  const h = Math.max(1, Math.round(bmp.height * k))
  const off = document.createElement('canvas')
  off.width = w
  off.height = h
  const c = off.getContext('2d', { willReadFrequently: true })!
  c.imageSmoothingEnabled = true
  c.imageSmoothingQuality = 'high'
  c.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const d = c.getImageData(0, 0, w, h).data
  const cells: (string | null)[] = []
  for (let i = 0; i < w * h; i++) {
    cells.push(d[i * 4 + 3] < 128 ? null : `#${hex2(d[i * 4])}${hex2(d[i * 4 + 1])}${hex2(d[i * 4 + 2])}`)
  }
  return { w, h, cells }
}

function refreshStampUi() {
  const left = Math.ceil((stampReadyAt - Date.now()) / 1000)
  stampBtn.classList.toggle('armed', armed !== null)
  if (armed) {
    stampBtn.disabled = false
    stampBtn.textContent = 'Cancel Stamp'
  } else if (left > 0) {
    stampBtn.disabled = true
    stampBtn.textContent = `Stamp Again in ${left}s`
  } else {
    stampBtn.disabled = false
    stampBtn.textContent = 'Stamp a Picture'
  }
}
setInterval(refreshStampUi, 500)

function disarm(message = '') {
  armed = null
  stampMsg.textContent = message
  refreshStampUi()
}

stampBtn.onclick = () => {
  if (armed) return disarm()
  if (!signedIn) {
    stampMsg.textContent = 'Sign-in failed, so this page is view only. Reload to try again.'
    return
  }
  fileInput.click()
}

fileInput.onchange = async () => {
  const file = fileInput.files?.[0]
  fileInput.value = ''
  if (!file) return
  try {
    armed = await pixelate(file)
    if (!armed.cells.some((c) => c)) return disarm('That picture is fully transparent.')
    stampMsg.textContent = `${armed.w}×${armed.h} stamp ready. Tap the canvas to place it, or press Esc to cancel.`
  } catch {
    disarm('Could not read that picture. Try a PNG or JPEG.')
  }
  refreshStampUi()
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && armed) disarm()
})

async function placeStamp(cx: number, cy: number) {
  const st = armed
  if (!st) return
  const ox = cx - Math.floor(st.w / 2)
  const oy = cy - Math.floor(st.h / 2)
  disarm('Stamping…')

  // show it immediately, remembering what was underneath
  const stamp = serverNow()
  const undo: { i: number; color: string | null; stamp: number }[] = []
  st.cells.forEach((c, j) => {
    const x = ox + (j % st.w)
    const y = oy + Math.floor(j / st.w)
    if (!c || x < 0 || y < 0 || x >= SIZE || y >= SIZE) return
    const i = idx(x, y)
    undo.push({ i, color: colors[i], stamp: stamps[i] })
    colors[i] = c
    stamps[i] = stamp
  })

  const { error } = await supabase.rpc('stamp', { px: ox, py: oy, w: st.w, cells: st.cells })
  if (error) {
    for (const u of undo) {
      if (stamps[u.i] === stamp) {
        colors[u.i] = u.color
        stamps[u.i] = u.stamp
      }
    }
    const cooling = /cooldown/.test(error.message)
    if (cooling) stampReadyAt = Date.now() + STAMP_COOLDOWN_MS
    stampMsg.textContent = cooling ? 'One stamp every 20 seconds.' : 'That stamp was refused. Pick the picture again to retry.'
  } else {
    stampReadyAt = Date.now() + STAMP_COOLDOWN_MS
    stampMsg.textContent = ''
  }
  refreshStampUi()
}

function cellAt(e: { clientX: number; clientY: number }) {
  const rect = canvas.getBoundingClientRect()
  const x = Math.floor(((e.clientX - rect.left) * dpr - view.ox) / view.s)
  const y = Math.floor(((e.clientY - rect.top) * dpr - view.oy) / view.s)
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return null
  return { x, y }
}

// One finger or the left mouse button paints. Two fingers pinch and pan.
// The Move button, or the right/middle mouse button, drags the view.
let painting = false
let last: { x: number; y: number } | null = null
let panMode = false
let panning: { x: number; y: number } | null = null
let pinch: { d: number; mx: number; my: number } | null = null
const pointers = new Map<number, { x: number; y: number }>()

function setPanMode(on: boolean) {
  panMode = on
  moveBtn.setAttribute('aria-pressed', String(on))
  canvas.style.cursor = on ? 'grab' : 'crosshair'
}
moveBtn.onclick = () => setPanMode(!panMode)

function pinchState() {
  const [a, b] = [...pointers.values()]
  return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }
}

const stop = () => {
  if (painting && last) sendCursor(last.x, last.y, false, true)
  painting = false
  last = null
}

canvas.addEventListener('pointerdown', (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  canvas.setPointerCapture(e.pointerId)
  if (pointers.size === 2) {
    stop()
    panning = null
    pinch = pinchState()
    return
  }
  if (pointers.size > 2) return

  if (panMode || e.button === 1 || e.button === 2) {
    panning = { x: e.clientX, y: e.clientY }
    canvas.style.cursor = 'grabbing'
    return
  }

  const c = cellAt(e)
  if (!c) return
  if (armed) {
    placeStamp(c.x, c.y)
    sendCursor(c.x, c.y, true, true)
    return
  }
  painting = true
  last = c
  requestPaint(c.x, c.y)
  sendCursor(c.x, c.y, true, true)
})

canvas.addEventListener('pointermove', (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

  if (pinch && pointers.size === 2) {
    const next = pinchState()
    const rect = canvas.getBoundingClientRect()
    zoomAt((next.mx - rect.left) * dpr, (next.my - rect.top) * dpr, next.d / pinch.d)
    panBy((next.mx - pinch.mx) * dpr, (next.my - pinch.my) * dpr)
    pinch = next
    return
  }

  if (panning) {
    panBy((e.clientX - panning.x) * dpr, (e.clientY - panning.y) * dpr)
    panning = { x: e.clientX, y: e.clientY }
    return
  }

  const c = cellAt(e)
  hover = e.pointerType === 'mouse' ? c : null
  if (!c) return
  sendCursor(c.x, c.y, painting)
  if (painting && last && (c.x !== last.x || c.y !== last.y)) {
    paintLine(last.x, last.y, c.x, c.y)
    last = c
  }
})

const release = (e: PointerEvent) => {
  pointers.delete(e.pointerId)
  if (pointers.size < 2) pinch = null
  if (panning) {
    panning = null
    canvas.style.cursor = panMode ? 'grab' : 'crosshair'
  }
  stop()
}
canvas.addEventListener('pointerup', release)
canvas.addEventListener('pointercancel', release)
canvas.addEventListener('pointerleave', () => {
  hover = null
})
canvas.addEventListener('contextmenu', (e) => e.preventDefault())

// Scroll wheel or trackpad pinch zooms toward the pointer.
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    const rect = canvas.getBoundingClientRect()
    const speed = e.ctrlKey ? 0.012 : 0.0018
    const delta = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY
    zoomAt((e.clientX - rect.left) * dpr, (e.clientY - rect.top) * dpr, Math.exp(-delta * speed))
  },
  { passive: false },
)

// ---------- keyboard painting ----------
// Arrow keys move a cell cursor (Shift moves 5), Space or Enter paints or stamps.
let kb = { x: Math.floor(SIZE / 2), y: Math.floor(SIZE / 2) }
canvas.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 5 : 1
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  }
  if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '0') {
    const cx = view.ox + (kb.x + 0.5) * view.s
    const cy = view.oy + (kb.y + 0.5) * view.s
    if (e.key === '0') fit()
    else zoomAt(cx, cy, e.key === '-' ? 1 / 1.6 : 1.6)
    e.preventDefault()
    return
  }
  const move = moves[e.key]
  if (move) {
    kb = {
      x: Math.min(SIZE - 1, Math.max(0, kb.x + move[0])),
      y: Math.min(SIZE - 1, Math.max(0, kb.y + move[1])),
    }
    // keep the keyboard cursor in view when zoomed in
    const sx = view.ox + (kb.x + 0.5) * view.s
    const sy = view.oy + (kb.y + 0.5) * view.s
    if (sx < 0 || sx > canvas.width || sy < topReserve || sy > canvas.height - bottomReserve) {
      panBy(centerX() - sx, centerY() - sy)
    }
    hover = kb
    sendCursor(kb.x, kb.y, false)
    e.preventDefault()
  } else if (e.key === ' ' || e.key === 'Enter') {
    hover = kb
    if (armed) placeStamp(kb.x, kb.y)
    else requestPaint(kb.x, kb.y)
    sendCursor(kb.x, kb.y, true, true)
    e.preventDefault()
  }
})
canvas.addEventListener('focus', () => {
  if (canvas.matches(':focus-visible')) hover = kb
})
canvas.addEventListener('blur', () => {
  hover = null
})

// ---------- boot ----------
async function boot() {
  const { data } = await supabase.auth.getSession()
  if (data.session) {
    signedIn = true
  } else {
    const { error } = await supabase.auth.signInAnonymously()
    signedIn = !error
    if (error) console.warn('Anonymous sign-in failed:', error.message)
  }

  try {
    await loadPixels()
  } catch (err) {
    console.error(err)
    setStatus('Could not load the canvas. Reload to retry.', 'error')
  }

  subscribePixels()
  subscribeRoom()
}
boot()
