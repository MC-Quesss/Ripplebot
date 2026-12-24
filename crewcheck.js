// Crew check: one bot asks another how it is, over /tell, and a script answers.
//
// The keeper (DREAM_KEEPER, the bot whose machine holds the journal) whispers a
// query; the bot asked builds the report from its own state and its own
// bot.log, and whispers it back a line at a time. No model call on either side,
// so a bot answers in any brain mode, and in the middle of a stuck routine.
//
// Wire format (account names, never nicknames):
//   query  "dq1 <id> <type> [words]"
//   reply  "dr1 <id> <i>/<n> <text>"
//
// A query only reads: it never moves the bot or changes a setting. Replies go
// to the keeper's account whoever asked. Log lines come from LOG_GROUPS, which
// names working kinds only (never chat or whispers), and the name of anyone
// who is not crew is replaced with "a player".
//
// Everything the reports need from the bot comes in through `d` (see bot.js,
// "Crew check").

const QUERY_RE = /^dq1\s+([a-z0-9]{2,8})\s+([a-z]+)(?:\s+(.+))?$/
const REPLY_RE = /^dr1\s+([a-z0-9]{2,8})\s+(\d+)\/(\d+)\s+(.+)$/
const WIRE_RE = / d[qr]1 / // a crew-check line inside a raw server message

const TEXT_MAX = 190 // the chat limit is 256, with room for the /tell and the tag
const REPLY_GAP_MS = 1200 // between two reply lines
const LINES_MAX = 16 // per report
const QUEUE_MAX = 48
const FIRST_WAIT_MS = 10_000 // no line by then: no answer
const NEXT_WAIT_MS = 10_000 // silence that ends a half-told report
const SAMPLE_MS = 2000
const LOG_TAIL_BYTES = 2 * 1024 * 1024

const LOG_GROUPS = {
  doors: ['go-inside', 'go-inside-error', 'come-inside', 'go-outside', 'enter-pen', 'leave-pen', 'go-into-pen', 'go-out-of-pen', 'pen', 'pen-door', 'pen-plate', 'exit-first', 'reset-to-side', 'cabin', 'bee-cabin'],
  moves: ['pathTo', 'pathfind', 'pathfinder', 'route', 'walk_until', 'farm-path', 'go-to-field', 'library-wander', 'voyage', 'vehicle', 'exit-boat', 'exit-boat-error', 'boat-pilot', 'gangplank', 'gangplank-error', 'tread-water', 'idle-boating'],
  sleep: ['auto-sleep', 'sleep', 'night-watch', 'bee-cabin'],
  safety: ['hurt', 'death', 'hostile-watchdog', 'food-safety', 'auto-eat', 'restock'],
  work: ['task', 'books', 'sustain', 'sustain-error', 'sustain-hopper', 'sustain-bake', 'harvest-rc', 'harvest-potato', 'harvest-potato-rc', 'harvest-potato-rc-error', 'bake-potato', 'bake-potato-error', 'collect-bake', 'bees', 'bee-chores', 'reinas', 'coffee', 'coffee-error', 'stash', 'stash-all', 'stash-all-error', 'trash', 'shear', 'shear-error'],
  errors: ['uncaught', 'unhandled-reject', 'error', 'end', 'kicked', 'memory-warn', 'go-inside-error', 'sustain-error', 'coffee-error', 'shear-error', 'stash-all-error', 'bake-potato-error', 'harvest-potato-rc-error', 'exit-boat-error', 'gangplank-error'],
}
const LOG_KINDS = new Set(Object.values(LOG_GROUPS).flat())
const LOG_LINE_RE = /^(\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)\.\d+Z) \[([\w-]+)\] (.*)$/

// Steps that went as they should, by the thousand: left out, so a report shows what did not.
const ROUTINE_RE = /^trace .*: OK |^\(?pre-walk pos=/

const clean = text => String(text).replace(/[\u0000-\u001f\u00a7]/g, ' ').replace(/\s+/g, ' ').trim()

// A report line too long for one whisper is split, at a comma or a space where it can be.
function wrap (text, max = TEXT_MAX) {
  const out = []
  let rest = clean(text)
  while (rest.length > max) {
    let cut = rest.lastIndexOf(', ', max - 1) + 1
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max)
    if (cut < max / 2) cut = max
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out
}

function ago (ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 90) return `${s}s`
  const m = Math.round(s / 60)
  return m < 90 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

const xyz = (p, digits = 1) => p ? `(${p.x.toFixed(digits)}, ${p.y.toFixed(digits)}, ${p.z.toFixed(digits)})` : 'nowhere known'

// The working lines of a log, newest last. `what` is a group, a kind, or empty
// for all of them; repeats in a row become one line with a count.
function pickLogLines (raw, { what = '', minutes = 10, max = 12, now = Date.now() } = {}) {
  const kinds = LOG_GROUPS[what] ? new Set(LOG_GROUPS[what]) : what ? new Set([what]) : LOG_KINDS
  const since = now - minutes * 60_000
  const out = []
  for (const line of String(raw).split('\n')) {
    const m = LOG_LINE_RE.exec(line)
    if (!m || !LOG_KINDS.has(m[3]) || !kinds.has(m[3]) || ROUTINE_RE.test(m[4]) || Date.parse(m[1]) < since) continue
    const last = out[out.length - 1]
    if (last && last.kind === m[3] && last.text === m[4]) { last.count++; last.at = m[2]; continue }
    out.push({ at: m[2], kind: m[3], text: m[4], count: 1 })
  }
  return out.slice(-max).map(e => `${e.at} ${e.kind}: ${e.text}${e.count > 1 ? ` (x${e.count})` : ''}`)
}

function createCrewCheck (d) {
  const startedAt = Date.now()
  const pending = new Map() // id -> query this bot is waiting on
  const queue = [] // reply lines waiting to be whispered
  const samples = [] // { at, age } for the tick rate
  let still = null // { x, y, z, since }: where the bot has stood, and from when
  let sentAt = 0

  // Names of people never leave the machine.
  function redact (text) {
    let t = String(text)
    for (const name of d.playerNames()) {
      if (name) t = t.replace(new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'gi'), 'a player')
    }
    return t
  }

  function sample () {
    const now = Date.now()
    const p = d.position()
    if (p && (!still || Math.hypot(p.x - still.x, p.y - still.y, p.z - still.z) > 0.5)) still = { x: p.x, y: p.y, z: p.z, since: now }
    const age = d.worldAge()
    if (Number.isFinite(age)) {
      samples.push({ at: now, age })
      while (samples.length > 31) samples.shift()
    }
  }
  function tps () {
    const a = samples[0]
    const b = samples[samples.length - 1]
    if (!a || b.at - a.at < 20_000 || b.age < a.age) return null
    return (b.age - a.age) / ((b.at - a.at) / 1000)
  }
  const stillFor = () => still ? ago(Date.now() - still.since) : 'unknown'

  function taskText () {
    const t = d.task()
    if (!t.task) return 'no task'
    return `task ${t.task}${t.detail ? ` (${typeof t.detail === 'string' ? t.detail : JSON.stringify(t.detail)})` : ''}, ${ago(t.elapsed_ms)}${t.sleeping ? ', sleeping through it' : ''}`
  }

  const REPORTS = {
    status () {
      const v = d.vitals()
      return [
        `${d.region() || 'somewhere'} ${xyz(d.position())}, still for ${stillFor()}. HP ${v.health}/20, food ${v.food}/20, deaths ${v.deaths}${v.asleep ? ', asleep' : ''}`,
        `${taskText()}; ${d.duties()}`,
        `brain ${d.brain()}, up ${ago(Date.now() - startedAt)}, code ${d.code}`,
      ]
    },
    async stuck () {
      const m = d.motion()
      return [
        `${d.region() || 'somewhere'} ${xyz(d.position(), 2)}, facing ${m.facing}, still for ${stillFor()}${m.drift ? `; the server last corrected me ${Math.round(m.drift.ageMs / 1000)}s ago, at ${xyz(m.drift, 2)}` : ''}`,
        `${taskText()}; ${m.goal ? `walking to ${m.goal}, ${m.moving ? 'moving' : 'not moving'}` : 'no path goal'}; keys held: ${m.keys || 'none'}${m.blocked ? '; pushing against something' : ''}${m.water ? '; in water' : ''}`,
        `standing on ${m.below}, feet in ${m.feet}, head in ${m.head}; ${m.doors}`,
        ...await logLines('doors', 15, 5),
        ...(await logLines('moves', 5, 4)),
      ]
    },
    async log (words) {
      const what = words.find(w => /[a-z]/i.test(w)) || ''
      const minutes = Math.min(720, Number(words.find(w => /^\d+$/.test(w))) || 10)
      if (what && !LOG_GROUPS[what] && !LOG_KINDS.has(what)) return [`no log called ${what}. Try: ${Object.keys(LOG_GROUPS).join(', ')}`]
      const lines = await logLines(what, minutes, 12)
      return lines.length ? lines : [`nothing${what ? ` under ${what}` : ''} in the last ${minutes}m`]
    },
    pack () {
      const p = d.pack()
      return [`${p.free} slots free, holding ${p.held}, wearing ${p.head} on my head`, `carrying ${p.carrying}`]
    },
    async health () {
      const m = d.memory()
      const rate = tps()
      const errors = await logLines('errors', 60, 4)
      return [
        `up ${ago(Date.now() - startedAt)}, code ${d.code}, heap ${m.heap}MB, rss ${m.rss}MB, server ${rate === null ? 'tick rate not measured yet' : `${rate.toFixed(1)} ticks a second`}, ping ${m.ping}ms`,
        ...(errors.length ? errors : ['no errors in the last hour']),
      ]
    },
  }

  async function logLines (what, minutes, max) {
    try { return pickLogLines(await d.readLogTail(LOG_TAIL_BYTES), { what, minutes, max }) } catch (e) { return [`could not read my log: ${e.message}`] }
  }

  async function report (type, words = []) {
    const make = Object.hasOwn(REPORTS, type) ? REPORTS[type] : null
    if (!make) return [`I do not know "${type}". Try: ${Object.keys(REPORTS).join(', ')}`]
    try {
      return (await make(words)).flatMap(l => wrap(redact(l))).slice(0, LINES_MAX)
    } catch (e) {
      return wrap(redact(`the ${type} report failed: ${e.message}`))
    }
  }

  async function answer (id, type, words) {
    const lines = await report(type, words)
    if (queue.length + lines.length > QUEUE_MAX) { d.log(`query ${id} dropped: ${queue.length} lines still waiting`); return }
    lines.forEach((text, i) => queue.push(`dr1 ${id} ${i + 1}/${lines.length} ${text}`))
  }

  // One waiting line at a time. Called on a timer.
  function flush () {
    if (!queue.length || Date.now() - sentAt < REPLY_GAP_MS) return
    const keeper = d.keeperOnline()
    if (!keeper) { queue.length = 0; return }
    sentAt = Date.now()
    d.tell(keeper, queue.shift())
  }

  // Returns true when the whisper was a crew-check line, answered or refused.
  function receive (username, message) {
    const text = clean(message)
    const q = QUERY_RE.exec(text)
    if (q) {
      if (d.isKeeper() || !d.isCrew(username)) { d.log(`refused a query from ${d.isCrew(username) ? username : 'a player'}`); return true }
      d.log(`${username} asks: ${q[2]}${q[3] ? ` ${q[3]}` : ''}`)
      answer(q[1], q[2], q[3] ? q[3].split(' ') : []).catch(e => d.log(`answer failed: ${e.message}`))
      return true
    }
    const r = REPLY_RE.exec(text)
    if (!r) return false
    const p = pending.get(r[1])
    if (!p || !d.sameBot(username, p.to)) return true // late, or not ours
    const i = Number(r[2])
    const n = Number(r[3])
    if (i < 1 || i > n || n > LINES_MAX) return true
    p.total = n
    p.lines[i - 1] = r[4]
    d.log(`${p.name} ${i}/${n}: ${r[4]}`)
    if (p.lines.filter(Boolean).length === n) p.finish()
    else p.wait(NEXT_WAIT_MS)
    return true
  }

  // The keeper's side. Resolves with what came back, whole or not.
  function ask (name, type = 'status', words = []) {
    if (!d.isKeeper()) return Promise.resolve({ name, ok: false, error: 'only the keeper asks; use to:"me" here' })
    if (!Object.hasOwn(REPORTS, type)) return Promise.resolve({ name, ok: false, error: `unknown type: ${type}`, types: Object.keys(REPORTS) })
    const to = d.account(name)
    if (!to) return Promise.resolve({ name, ok: false, error: 'not online' })
    if (!d.isCrew(to)) return Promise.resolve({ name, ok: false, error: 'not one of the crew' })
    let id
    do { id = Math.random().toString(36).slice(2, 6) } while (id.length < 4 || pending.has(id))
    return new Promise(resolve => {
      let timer = null
      const p = {
        to,
        name,
        lines: [],
        total: null,
        wait (ms) { clearTimeout(timer); timer = setTimeout(() => p.finish(), ms) },
        finish () {
          clearTimeout(timer)
          pending.delete(id)
          const lines = p.lines.filter(Boolean)
          const missing = p.total === null ? 0 : p.total - lines.length
          if (!lines.length) { d.log(`${name}: no answer`); resolve({ name, ok: false, error: 'no answer (stopped, frozen, or on code without crew check)' }) } else resolve({ name, ok: true, lines, ...(missing ? { missing } : {}) })
        },
      }
      pending.set(id, p)
      p.wait(FIRST_WAIT_MS)
      d.log(`asking ${name}: ${[type, ...words].join(' ')}`)
      d.tell(to, `dq1 ${id} ${[type, ...words].join(' ')}`)
    })
  }

  return { receive, ask, report, flush, sample, types: Object.keys(REPORTS), groups: Object.keys(LOG_GROUPS), SAMPLE_MS }
}

module.exports = { createCrewCheck, pickLogLines, wrap, WIRE_RE, LOG_KINDS }
