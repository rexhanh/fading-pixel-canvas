import './style.css'
import { createClient } from '@supabase/supabase-js'

// Publishable values: safe to ship in the browser. All writes are guarded
// by RLS and the paint() database function.
const SUPABASE_URL = 'https://vfmhowqwfiazftqhxayg.supabase.co'
const SUPABASE_KEY = 'sb_publishable_zF24RH7LPMmyPLbLkohwOA_RFHu1VdI'

const SIZE = 64
const DECAY_MS = 5 * 60 * 1000
const PAINT_INTERVAL_MS = 100
const CURSOR_INTERVAL_MS = 90
const CURSOR_TTL_MS = 4000
const PALETTE = [
  '#3ecf8e',
  '#7aa2ff',
  '#f0616d',
  '#f5a623',
  '#f7e463',
  '#c77dff',
  '#ff8fc7',
  '#ffffff',
]

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY)

// ---------- state ----------
const colors: (string | null)[] = new Array(SIZE * SIZE).fill(null)
const stamps = new Float64Array(SIZE * SIZE) // server-clock ms of last paint
let clockOffset = 0 // local clock minus server clock, estimated from live events
let offsetKnown = false
let myColor = PALETTE[Math.floor(Math.random() * PALETTE.length)]
let signedIn = false
const myId = crypto.randomUUID()
const cursors = new Map<string, { x: number; y: number; color: string; seen: number }>()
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
      b.setAttribute('role', 'radio')
      b.setAttribute('aria-label', c)
      b.setAttribute('aria-checked', String(c === myColor))
      b.onclick = () => {
        myColor = c
        renderPalette()
      }
      return b
    }),
  )
}
renderPalette()

// ---------- drawing ----------
function resize() {
  const rect = canvas.getBoundingClientRect()
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const px = Math.max(1, Math.round(rect.width * dpr))
  if (canvas.width !== px) {
    canvas.width = px
    canvas.height = px
  }
}
new ResizeObserver(resize).observe(canvas)
resize()

function roundRect(x: number, y: number, s: number, r: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, s, s, r)
}

let lastAlive = -1
function draw() {
  const w = canvas.width
  const cell = w / SIZE
  const now = serverNow()
  ctx.clearRect(0, 0, w, w)

  // faint dot grid so the empty canvas still reads as a grid
  ctx.fillStyle = 'rgba(255,255,255,0.05)'
  const dot = Math.max(1, cell * 0.08)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      ctx.fillRect(x * cell + cell / 2 - dot / 2, y * cell + cell / 2 - dot / 2, dot, dot)
    }
  }

  let alive = 0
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
    // pixels dim and shrink as they are forgotten
    const scale = 0.45 + 0.55 * Math.min(1, life * 1.4)
    const s = cell * scale
    const o = (cell - s) / 2
    ctx.globalAlpha = Math.min(1, 0.12 + life)
    ctx.fillStyle = c
    if (life > 0.85) {
      ctx.shadowColor = c
      ctx.shadowBlur = cell * 1.2 * ((life - 0.85) / 0.15)
    }
    roundRect(x * cell + o, y * cell + o, s, cell * 0.18)
    ctx.fill()
    ctx.shadowBlur = 0
  }
  ctx.globalAlpha = 1

  // other painters' cursors
  const t = Date.now()
  ctx.lineWidth = Math.max(1.5, cell * 0.14)
  for (const [id, cur] of cursors) {
    const age = t - cur.seen
    if (age > CURSOR_TTL_MS) {
      cursors.delete(id)
      continue
    }
    ctx.globalAlpha = 1 - age / CURSOR_TTL_MS
    ctx.strokeStyle = cur.color
    roundRect(cur.x * cell - 1, cur.y * cell - 1, cell + 2, cell * 0.25)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  if (hover) {
    ctx.strokeStyle = myColor
    roundRect(hover.x * cell, hover.y * cell, cell, cell * 0.2)
    ctx.stroke()
  }

  if (alive !== lastAlive) {
    lastAlive = alive
    aliveEl.textContent = String(alive)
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

function subscribePixels() {
  supabase
    .channel('pixels-db')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pixels' }, (payload) => {
      const p = payload.new as { x: number; y: number; color: string; updated_at: string }
      if (!p || p.x === undefined) return
      // Live events arrive right after commit, so the smallest gap we ever see
      // between our clock and the row's timestamp is our clock offset.
      const gap = Date.now() - Date.parse(p.updated_at)
      if (!offsetKnown || gap < clockOffset) {
        clockOffset = gap
        offsetKnown = true
      }
      applyPixel(p.x, p.y, p.color, p.updated_at)
    })
    .subscribe((state) => {
      if (state === 'SUBSCRIBED') {
        setStatus(signedIn ? 'live' : 'live (view only)', 'live')
        // catch anything painted between first load and subscription
        loadPixels().catch(() => {})
      } else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
        setStatus('reconnecting…')
      }
    })
}

// ---------- presence and cursors ----------
const room = supabase.channel('room', { config: { presence: { key: myId } } })

function subscribeRoom() {
  room
    .on('presence', { event: 'sync' }, () => {
      onlineEl.textContent = String(Math.max(1, Object.keys(room.presenceState()).length))
    })
    .on('broadcast', { event: 'cursor' }, ({ payload }) => {
      const { id, x, y, color } = payload as { id: string; x: number; y: number; color: string }
      if (id === myId) return
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= SIZE || y >= SIZE) return
      if (!/^#[0-9a-f]{6}$/i.test(color)) return
      cursors.set(id, { x, y, color, seen: Date.now() })
    })
    .subscribe((state) => {
      if (state === 'SUBSCRIBED') room.track({ at: Date.now() })
    })
}

let lastCursorSent = 0
function sendCursor(x: number, y: number) {
  const t = Date.now()
  if (t - lastCursorSent < CURSOR_INTERVAL_MS) return
  lastCursorSent = t
  room.send({ type: 'broadcast', event: 'cursor', payload: { id: myId, x, y, color: myColor } })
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

function cellAt(e: PointerEvent) {
  const rect = canvas.getBoundingClientRect()
  const x = Math.floor(((e.clientX - rect.left) / rect.width) * SIZE)
  const y = Math.floor(((e.clientY - rect.top) / rect.height) * SIZE)
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return null
  return { x, y }
}

let painting = false
let last: { x: number; y: number } | null = null

canvas.addEventListener('pointerdown', (e) => {
  const c = cellAt(e)
  if (!c) return
  painting = true
  canvas.setPointerCapture(e.pointerId)
  last = c
  requestPaint(c.x, c.y)
  sendCursor(c.x, c.y)
})

canvas.addEventListener('pointermove', (e) => {
  const c = cellAt(e)
  hover = e.pointerType === 'mouse' ? c : null
  if (!c) return
  sendCursor(c.x, c.y)
  if (painting && last && (c.x !== last.x || c.y !== last.y)) {
    paintLine(last.x, last.y, c.x, c.y)
    last = c
  }
})

const stop = () => {
  painting = false
  last = null
}
canvas.addEventListener('pointerup', stop)
canvas.addEventListener('pointercancel', stop)
canvas.addEventListener('pointerleave', () => {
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
    setStatus('could not load the canvas', 'error')
  }

  subscribePixels()
  subscribeRoom()
}
boot()
