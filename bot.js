require('dotenv').config()
const fs = require('fs')
const net = require('net')
const path = require('path')
const readline = require('readline')
const mineflayer = require('mineflayer')
const mc = require('minecraft-protocol')
const { forgeHandshake } = require('minecraft-protocol-forge')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const Vec3 = require('vec3').Vec3
const { loader: autoEat } = require('mineflayer-auto-eat')
const llm = require('./llm')

if (!process.env.MC_HOST) { console.error('[error] MC_HOST not set in .env'); process.exit(1) }
if (!process.env.MC_USERNAME) { console.error('[error] MC_USERNAME not set in .env'); process.exit(1) }

const host = process.env.MC_HOST
const port = parseInt(process.env.MC_PORT || '25565', 10)
const auth = process.env.MC_AUTH || 'offline'
const version = process.env.MC_VERSION || '1.12.2'
const useForge = process.env.MC_FORGE === 'true'
const ctrlPort = parseInt(process.env.BOT_CTRL_PORT || '25580', 10)
const logPath = path.join(__dirname, 'bot.log')

// Single bounded log file — no archives. When bot.log passes LOG_MAX_BYTES it is
// trimmed to its last LOG_KEEP_BYTES (older lines dropped) so the most recent
// history survives. bot.js is the only writer (launched as plain `node bot.js`,
// no shell redirect), so the Node stream owns the file and can rewrite it safely.
const LOG_MAX_BYTES = 50 * 1024 * 1024  // trim once bot.log passes 50 MB
const LOG_KEEP_BYTES = 10 * 1024 * 1024 // ... keeping the last 10 MB

// Rewrite bot.log to its last ~LOG_KEEP_BYTES, dropping a partial leading line
// so the file starts on a clean record. Must run with the stream closed.
// Returns the size of the retained tail (0 on any failure → empty file).
function trimLogTail () {
  let fd = null
  try {
    const sz = fs.statSync(logPath).size
    const keep = Math.min(LOG_KEEP_BYTES, sz)
    const buf = Buffer.allocUnsafe(keep)
    fd = fs.openSync(logPath, 'r')
    fs.readSync(fd, buf, 0, keep, sz - keep)
    fs.closeSync(fd); fd = null
    const nl = buf.indexOf(0x0a) // first newline; drop the partial line before it
    const tail = buf.subarray(nl === -1 ? 0 : nl + 1)
    fs.writeFileSync(logPath, tail)
    return tail.length
  } catch {
    if (fd !== null) { try { fs.closeSync(fd) } catch {} }
    try { fs.writeFileSync(logPath, '') } catch {}
    return 0
  }
}

// Trim a leftover oversized log on startup, then append going forward.
let logBytes = 0
try {
  logBytes = fs.statSync(logPath).size
  if (logBytes >= LOG_MAX_BYTES) logBytes = trimLogTail()
} catch {}

let logStream = fs.createWriteStream(logPath, { flags: 'a' })

function logEvent (kind, msg) {
  const line = `${new Date().toISOString()} [${kind}] ${msg}\n`
  process.stdout.write(line)
  logStream.write(line)
  logBytes += Buffer.byteLength(line)
  if (logBytes >= LOG_MAX_BYTES) {
    logStream.end()
    logBytes = trimLogTail()
    logStream = fs.createWriteStream(logPath, { flags: 'a' })
    const marker = `${new Date().toISOString()} [log] trimmed to last ${LOG_KEEP_BYTES} bytes\n`
    logStream.write(marker)
    logBytes += Buffer.byteLength(marker)
  }
}

let forgeMods = []
if (useForge) {
  const modsPath = path.join(__dirname, 'data', 'mods.json')
  if (!fs.existsSync(modsPath)) {
    console.error(`[error] ${modsPath} not found. Run 'node ping.js' first.`)
    process.exit(1)
  }
  forgeMods = JSON.parse(fs.readFileSync(modsPath, 'utf8'))
  logEvent('forge', `loaded ${forgeMods.length} mods from mods.json`)
}

// --- Error resilience for modded 1.12.2 Forge servers ---
// 1. Suppress harmless zlib "problem inflating" warnings from minecraft-protocol's
//    decompression layer. These are cosmetic — not crashes — but noisy.
const origError = console.error
console.error = (...args) => {
  if (typeof args[0] === 'string' && args[0].startsWith('problem inflating')) return
  origError.apply(console, args)
}
// 2. Safety nets for anything that slips past the FullPacketParser patch below
//    (e.g. async rejects in plugin code, modded packets on other code paths).
process.on('uncaughtException', (err) => {
  logEvent('uncaught', err.message)
})
process.on('unhandledRejection', (err) => {
  logEvent('unhandled-reject', err?.message || String(err))
})

logEvent('connect', `${host}:${port} auth=${auth} version=${version} forge=${useForge}`)

const clientOpts = {
  host,
  port,
  username: process.env.MC_USERNAME,
  auth,
  version,
  hideErrors: true,
  onMsaCode: (data) => {
    logEvent('msa', `Visit ${data.verification_uri} and enter code: ${data.user_code}`)
  },
}

const client = mc.createClient(clientOpts)
if (useForge) forgeHandshake(client, { forgeMods })

// 3. THE REAL FIX: On modded 1.12.2, entity_metadata packets contain data that
//    mineflayer's entities plugin can't handle (throws TypeError). The error
//    propagates back through push() into _transform and destroys the deserializer
//    stream in Node 18+. Wrapping _transform catches errors from both protodef
//    parsing AND downstream listeners triggered by push().
const { FullPacketParser } = require('protodef/src/serializer')
const _origTransform = FullPacketParser.prototype._transform
FullPacketParser.prototype._transform = function (chunk, enc, cb) {
  try {
    _origTransform.call(this, chunk, enc, cb)
  } catch (e) {
    cb()
  }
}

// Track real position from raw protocol packets — mineflayer's state gets stuck
// on heavily-modded 1.12.2 servers, so we shadow it here.
const rawState = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, onGround: true, spawned: false }

client.on('position', (packet) => {
  rawState.x = packet.x
  rawState.y = packet.y
  rawState.z = packet.z
  rawState.yaw = packet.yaw * Math.PI / 180
  rawState.pitch = packet.pitch * Math.PI / 180
  if (!rawState.spawned) {
    rawState.spawned = true
    logEvent('rawspawn', `${packet.x.toFixed(1)}, ${packet.y.toFixed(1)}, ${packet.z.toFixed(1)}`)
  }
  // 1.12.2 requires teleport_confirm; mineflayer handles this itself, so don't double-send.
})
// Let mineflayer handle keep_alive — it already does.
// Let mineflayer handle periodic position updates via bot.physics — don't duplicate.

// Diagnostic: raw clientbound open_window / close_window. mineflayer's high-level
// `windowOpen` event does NOT fire for some modded GUIs (the crafting table among
// them — see journal/observations). Tapping the raw packet reveals the server's
// window id and type so the grid can be driven via raw window_click if mineflayer
// won't surface it as bot.currentWindow.
// Real vanilla windows are short-lived. Keep only a tiny, TTL-pruned memory of
// them so the Forge-GUI adoption shim can distinguish vanilla windows from
// orphaned modded windows without accumulating window IDs forever.
const REAL_WINDOW_ID_TTL_MS = 10_000
const realOpenWindowIds = new Map() // windowId -> timestamp first seen from server
function pruneRealOpenWindowIds () {
  const cutoff = Date.now() - REAL_WINDOW_ID_TTL_MS
  for (const [wid, ts] of realOpenWindowIds) {
    if (ts < cutoff) realOpenWindowIds.delete(wid)
  }
}
function markRealOpenWindow (wid) {
  if (wid === undefined || wid === null) return
  pruneRealOpenWindowIds()
  realOpenWindowIds.set(wid, Date.now())
}
function isRecentRealOpenWindow (wid) {
  pruneRealOpenWindowIds()
  return realOpenWindowIds.has(wid)
}
client.on('open_window', (packet) => {
  // Synthetic opens are generated below for Forge GUIs. Do not count them as
  // "real" server open_window packets, or this set becomes both misleading and
  // slowly unbounded during repeated bench/hopper work.
  if (packet && !packet.__synthetic) {
    markRealOpenWindow(packet.windowId)
    try { logEvent('open_window', JSON.stringify(packet)) } catch (_) { logEvent('open_window', 'unserializable open_window packet') }
  }
})
client.on('close_window', (packet) => {
  if (packet && packet.windowId !== undefined) realOpenWindowIds.delete(packet.windowId)
  logEvent('close_window', `id=${packet && packet.windowId}`)
})
// Forge mod GUIs (e.g. the ProjectRed Project Bench) open via an FML network
// packet, not the vanilla open_window mineflayer listens for — so mineflayer
// never creates a window object and bot.currentWindow stays null, even though
// the server HAS opened a real container for us (it sends window_items for the
// new windowId, which mineflayer stashes while it waits for an open_window that
// never arrives). We adopt that orphaned window by synthesizing the open_window
// mineflayer expects; it then populates from the stashed window_items and fires
// windowOpen. Vanilla containers (chest/furnace/hopper) get a real open_window,
// so we skip those — tracked via realOpenWindowIds to avoid phantom windows when
// a vanilla container opens and closes before setImmediate fires.
client.on('window_items', (packet) => {
  if (!packet || !packet.windowId) return
  const wid = packet.windowId
  const containerSlots = packet.items.length - 36
  if (containerSlots <= 0) return
  // Defer one tick so mineflayer's own window_items handler stashes the packet
  // first; then our synthetic open_window triggers immediate population.
  setImmediate(() => {
    if (isRecentRealOpenWindow(wid)) return // vanilla container — real open_window handled it
    if (bot.currentWindow && bot.currentWindow.id === wid) return
    client.emit('open_window', {
      __synthetic: true,
      windowId: wid,
      inventoryType: 'minecraft:container',
      windowTitle: '{"text":"Modded GUI"}',
      slotCount: containerSlots
    })
    logEvent('modded-gui', `adopted Forge window id=${wid} containerSlots=${containerSlots}`)
  })
})

const bot = mineflayer.createBot({ ...clientOpts, client })
bot.loadPlugin(pathfinder)
bot.loadPlugin(autoEat)

// Every chest the bot opens is a look inside it: its contents go to the heath
// ledger when the window closes, whichever routine opened it. A label set on
// the window (withContainer) names it.
bot.once('spawn', () => {
  const openContainerRaw = bot.openContainer
  const openAndRecord = async (target, ...rest) => {
    const win = await openContainerRaw(target, ...rest)
    if (target && typeof target.getProperties === 'function' && /chest/.test(target.name || '')) {
      win.once('close', () => {
        try { heathRecordContainer(target, win, win.heathLabel || null) } catch (e) { logEvent('heath', `container record failed: ${e.message}`) }
      })
      try { auditKitchenDiscs(target, win) } catch (e) { logEvent('jukebox', `disc audit failed: ${e.message}`) }
    }
    return win
  }
  bot.openContainer = openAndRecord
  bot.openChest = openAndRecord
})

// Custom web view + control bar at http://localhost:3007. We own the page and
// the render loop (instead of prismarine-viewer's bundled `mineflayer` helper)
// so the page can carry buttons that drive the bot and a live camera toggle.
// Guarded so a missing/unbuilt `canvas` native dep can't take down the whole
// bot — the viewer is a debug aid, not core functionality.
bot.once('spawn', () => {
  try {
    startViewer(bot, 3007)
  } catch (err) {
    logEvent('viewer', `viewer disabled: ${err.message}`)
  }
})

// Page served at '/'. The viewer's bundle (index.js) creates its own full-screen
// canvas and appends it to <body>; our control bar sits on top via fixed
// positioning. Buttons POST to /cmd (reusing the TCP control dispatcher) or
// /camera (live first/third-person toggle, read by the render loop below).
const VIEWER_HTML = `<!DOCTYPE html>
<html><head><title>Ripplebot Viewer</title><style>
  html,body{height:100%;margin:0;padding:0;overflow:hidden}
  canvas{height:100%;width:100%}
  #bar{position:fixed;top:8px;left:8px;z-index:10;display:flex;gap:6px;flex-wrap:wrap;
       font-family:system-ui,sans-serif}
  #bar button,#bar input{font-size:13px;padding:6px 10px;border:0;border-radius:6px;
       background:rgba(0,0,0,.6);color:#fff;cursor:pointer}
  #bar input{cursor:text;width:180px}
  #bar button:hover{background:rgba(0,0,0,.8)}
  #status{position:fixed;bottom:8px;left:8px;z-index:10;color:#fff;font-family:monospace;
       font-size:12px;background:rgba(0,0,0,.5);padding:4px 8px;border-radius:4px}
</style></head><body>
  <div id="bar">
    <button id="cam">Camera: 1st person</button>
    <button id="look">Look around</button>
    <button id="inside">Go inside</button>
    <button id="outside">Go outside</button>
    <input id="say" placeholder="say something…"/>
    <button id="send">Send</button>
  </div>
  <div id="status">connecting…</div>
  <script src="index.js"></script>
  <script>
    const post=(u,b)=>fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(b||{})}).then(r=>r.json());
    const cmd=(action,args)=>post('/cmd',{action,args});
    let firstPerson=true;
    const camBtn=document.getElementById('cam');
    const setCamLabel=()=>{camBtn.textContent='Camera: '+(firstPerson?'1st':'3rd')+' person';};
    // Read current mode from the server so the label is right after a reload.
    fetch('/camera').then(r=>r.json()).then(d=>{if(d&&'firstPerson'in d){firstPerson=d.firstPerson;setCamLabel();}}).catch(()=>{});
    // The frontend only applies the camera mode on connect, so reload after toggling.
    camBtn.onclick=async()=>{await post('/camera',{firstPerson:!firstPerson});location.reload();};
    document.getElementById('look').onclick=()=>{let y=0;
      const id=setInterval(()=>{cmd('look',{yaw:y,pitch:0});y+=Math.PI/4;
        if(y>2*Math.PI+0.1)clearInterval(id);},250);};
    document.getElementById('inside').onclick=()=>cmd('come_inside');
    document.getElementById('outside').onclick=()=>cmd('go_outside');
    const st=document.getElementById('status');
    const say=document.getElementById('say');
    const sendSay=()=>{const m=say.value.trim();if(!m)return;
      cmd('say',{message:m}).then(r=>{st.textContent=(r&&r.ok)?('sent: '+m):'say failed';say.value='';});};
    document.getElementById('send').onclick=sendSay;
    // stopPropagation so typing doesn't leak to the viewer's keyboard controls,
    // and so the bundle can't swallow the Enter key before we see it.
    say.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter')sendSay();});
    say.addEventListener('keyup',e=>e.stopPropagation());
    setInterval(async()=>{try{const p=await cmd('pos');if(p.ok&&document.activeElement!==say)
      st.textContent='('+p.x+', '+p.y+', '+p.z+')  HP '+p.health+'  food '+p.food+'  deaths '+p.deaths;
      }catch(e){st.textContent='disconnected';}},2000);
  </script>
</body></html>`

// Camera mode is mutable so the /camera button flips it live (no restart).
let viewerFirstPerson = true

// Minimal re-implementation of prismarine-viewer's mineflayer mode using the
// module's exported WorldView (the same API the bundled helper uses). The
// rendering path mirrors node_modules/prismarine-viewer/lib/mineflayer.js; we
// add our own '/', '/cmd', and '/camera' routes.
function startViewer (bot, port) {
  const path = require('path')
  const express = require('express')
  const compression = require('compression')
  const { WorldView } = require('prismarine-viewer/viewer')
  const viewerPublic = path.join(require.resolve('prismarine-viewer/package.json'), '..', 'public')

  const app = express()
  app.use(compression())
  app.use(express.json())
  app.get('/', (req, res) => res.type('html').send(VIEWER_HTML)) // our page wins at '/'
  app.post('/cmd', async (req, res) => {
    try { res.json(await handleCommand(req.body || {})) } // reuse the TCP dispatcher
    catch (e) { res.json({ ok: false, error: e.message }) }
  })
  app.get('/camera', (req, res) => res.json({ ok: true, firstPerson: viewerFirstPerson }))
  app.post('/camera', (req, res) => {
    viewerFirstPerson = !!(req.body && req.body.firstPerson)
    logEvent('viewer', `camera -> ${viewerFirstPerson ? 'first' : 'third'} person`)
    res.json({ ok: true, firstPerson: viewerFirstPerson })
  })
  app.use('/', express.static(viewerPublic)) // bundle + textures fall through to here

  const http = require('http').createServer(app)
  const io = require('socket.io')(http, { path: '/socket.io' })
  io.on('connection', (socket) => {
    socket.emit('version', bot.version)
    const worldView = new WorldView(bot.world, 6, bot.entity.position, socket)
    worldView.init(bot.entity.position)
    function botPosition () {
      const packet = { pos: bot.entity.position, yaw: bot.entity.yaw, addMesh: true }
      if (viewerFirstPerson) packet.pitch = bot.entity.pitch
      socket.emit('position', packet)
      worldView.updatePosition(bot.entity.position)
    }
    bot.on('move', botPosition)
    worldView.listenToBot(bot)
    socket.on('disconnect', () => {
      bot.removeListener('move', botPosition)
      worldView.removeListenersFromBot(bot)
    })
  })
  http.listen(port, () => logEvent('viewer', `viewer + controls on http://localhost:${port}`))
}

// Patch: mineflayer-auto-eat leaks entity_status + updateSlot listeners on eat
// timeout — the setTimeout rejects the promise but never removes the listeners.
// Over many sustain cycles this triggers MaxListenersExceededWarning.
if (bot.autoEat) {
  const origBuild = bot.autoEat.buildEatingListener.bind(bot.autoEat)
  bot.autoEat.buildEatingListener = function (relevantItem, timeout) {
    return new Promise((res, rej) => {
      const eatingListener = (packet) => {
        if (packet.entityId === bot.entity.id && packet.entityStatus === 9) {
          clearTimeout(timer)
          bot._client.off('entity_status', eatingListener)
          bot.inventory.off('updateSlot', itemListener)
          res()
        }
      }
      const itemListener = (slot, oldItem, newItem) => {
        if (oldItem?.slot === relevantItem.slot && newItem?.type !== relevantItem.type) {
          clearTimeout(timer)
          bot._client.off('entity_status', eatingListener)
          bot.inventory.off('updateSlot', itemListener)
          rej(new Error(`Item switched early to: ${newItem?.name}!\nItem: ${newItem}`))
        }
      }
      bot._client.on('entity_status', eatingListener)
      bot.inventory.on('updateSlot', itemListener)
      this._rejectionBinding = (error) => {
        clearTimeout(timer)
        bot._client.off('entity_status', eatingListener)
        bot.inventory.off('updateSlot', itemListener)
        rej(error)
      }
      const timer = setTimeout(() => {
        bot._client.off('entity_status', eatingListener)
        bot.inventory.off('updateSlot', itemListener)
        rej(new Error(`Eating timed out with a time of ${timeout} milliseconds!`))
      }, timeout)
    })
  }
}

// Cross-bot phrase de-duplication. Each bot remembers exact-ish lines it hears
// in chat, then avoids picking that same phrase as its immediate next random
// line. Because every bot hears the shared chat, this suppresses echo-chamber
// repeats without any external coordination service.
const RECENT_CHAT_PHRASE_TTL_MS = 5 * 60 * 1000
const recentChatPhrases = new Map() // normalized phrase -> last seen timestamp
function normalizeChatPhrase (text) {
  return String(text || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/^\s*<[^>]+>\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}
function pruneRecentChatPhrases () {
  const cutoff = Date.now() - RECENT_CHAT_PHRASE_TTL_MS
  for (const [phrase, ts] of recentChatPhrases) {
    if (ts < cutoff) recentChatPhrases.delete(phrase)
  }
}
function rememberChatPhrase (text) {
  const phrase = normalizeChatPhrase(text)
  if (!phrase || phrase.length < 4) return
  pruneRecentChatPhrases()
  recentChatPhrases.set(phrase, Date.now())
}
function wasPhraseRecentlyHeard (text) {
  pruneRecentChatPhrases()
  return recentChatPhrases.has(normalizeChatPhrase(text))
}
function pickAvoidingRecentPhrase (items, toPhrase = x => x) {
  const cleanItems = Array.isArray(items) ? items.filter(Boolean) : []
  if (!cleanItems.length) return undefined
  const available = cleanItems.filter(item => !wasPhraseRecentlyHeard(toPhrase(item)))
  const pool = available.length ? available : cleanItems
  const picked = pool[Math.floor(Math.random() * pool.length)]
  if (!picked) return undefined
  rememberChatPhrase(toPhrase(picked))
  return picked
}
// Modded block type ids (stable per this world's Forge registry) that bots must
// never walk into — see the solid-collision patch in the getBlock override.
// 1079 = mud bricks (Dad's floor east of the river; read as air until added, 2026-09-28).
// 622 = apiary, 623 = bee house (Dad's bee cross on spruce planks by the lighthouse,
// centre (-404, 68, 256); Dad named them 2026-09-29). 1095 = modded fir. Roz
// suffocated at (-404, 68/69, 261) with fir at her feet and an apiary at her head.
// 1306 = the bee cabin's window glass, 1085 = the tall column just behind it at
// (-403, 66–69, 233) (2026-10-05: read as walk-through, so the pathfinder could
// have routed through the windows; the door is the only way in or out).
// 383 = two-tall block at the bee cross SE corner (-399, 68–69, 261), where
// Dad planted a larch 2026-10-08: read as walk-through, so the pathfinder
// routed the south→east bee-house leg through it and she stuck there every
// round. Also under the rooftop-garden farmland, so solid there too.
// 388 = larch log, 587 = larch leaves: by 2026-10-09 that larch had grown into
// a tree (trunk at (-399, 68–70, 261), canopy at y 70). The new ids read as
// walk-through, keeper round 7 walked Roz into the trunk, and she suffocated.
// 688 = the NE corner trunk at (-399, 68–71, 251), whose 587 leaves reach the
// ground. The SW trunk reads 383 and the NW trunk 388 (all four probed 2026-10-09).
// 690 = the 2x2 cedar trunk SE of the meadow bee cross (-299…-298, 63–71,
// 535–536), with 587 leaves. Read as walk-through: Roz suffocated walking into
// it 2026-10-27. 1086 = purple-tree trunk, 1091 = its leaves: the SE tree of
// the meadow bee cross (-298, 63–68, 545), which Muse's bee rung kept walking
// into the same morning, and Dad's new landscaping west of the port path
// (trunks at (-259, 63–66, 520) and (-259, 63–66, 526)).
// 4037 = the wall along the east side of the Library's front steps (x -354).
// Read as air, it is walked into at head height. 2301 = the Library lobby
// floor (y 65): read as air, a bot walking on it keeps falling and is pulled
// back up, so it crawls. 2351 = living rock (Botania), the Library floor
// past the lobby; same crawl. 3273 = chiseled terracotta (Chisel), a full
// cube: the Library chimney, its inner walls and the stair landing floor.
const SOLID_MODDED_TYPES = new Set([3995, 1458, 1059, 1069, 1079, 622, 623, 1095, 1306, 1085, 383, 388, 587, 688, 690, 1086, 1091, 366, 4037, 2301, 2351, 3273]) // 366: grape vine/trellis at the lighthouse vineyard, -8 HP at head height (2026-10-30)
// Modded slabs — walk on them like oak slabs (half-block collision; metadata
// bit 8 = top half, as in vanilla). 1744 = modded-tree plank slabs, the
// Bleu de Paris gangplank.
const SLAB_MODDED_TYPES = new Set([1744])
// Modded ground blocks shorter than a full block, like vanilla grass path:
// type -> top height. 1058 = silty grass block (ice cove SW of the lighthouse,
// 2026-09-29). Roz stood at y≈65.94 on it = 15/16 tall. As full-solid she was
// embedded 0.06 and couldn't move; with no collision she sank into it.
const SHORT_MODDED_TYPES = new Map([[1058, 15 / 16]])
// Modded stairs — vanilla stair shapes (bottom slab + raised half on the
// ascending side; metadata 0-3 = ascends E/W/S/N, bit 4 = upside down).
// 516 = citrus-wood stairs, bee-cove shore: with no shape
// Roz hung on the edge half up, half down, and the pathfinder walked around.
// 4038 = the Library's front steps (x -357…-355, z 482–483, ascend south).
// Read as a full block, a bot standing on the lower half is embedded and frozen.
// 502 = the Library's steps down from the living-rock floor to the concrete
// (x -351, z 499–501, ascend west).
const STAIR_MODDED_TYPES = new Set([516, 4038, 502])
function isShapedModded (type) {
  return SOLID_MODDED_TYPES.has(type) || SHORT_MODDED_TYPES.has(type) ||
    SLAB_MODDED_TYPES.has(type) || STAIR_MODDED_TYPES.has(type)
}

// ── Unnamed modded blocks: solid unless shown passable ───────────────────
// An unnamed block in none of the lists above is treated as a full solid
// cube. Read wrongly as solid, a block only makes the pathfinder go round or
// stop; read wrongly as air, it is walked into at head height (suffocation)
// or sunk into as a floor (the crawl). So "solid" is the safer guess.
//
// A type becomes passable when a body is seen standing inside it: the
// server let it be there, so it has no collision. A body counts when its
// feet are at a whole-block height (on the ground, not up on a slab or stair)
// and the block holds its feet or head. Two different players or mobs must be
// seen inside the type, to rule out one that is glitched into a wall. The bot's own body counts at once: the server put it there,
// and until the type is learned the bot is frozen inside a "solid" block.
// The hand-made lists above always win. Learned types persist in
// PASSABLE_TYPES_FILE; ctl `collision` lists, adds, forgets and surveys.
//
// Seed types:
// 3994 = coffee plant (the coffee field).
// 3855 = clover, low patches on the roof garden, the hillside and around the
//        Library; a bot walks under it at the Library's front steps.
// 4029 = a block whose shape differs everywhere it is used: the ocean
//        cabin's invisible walls, part of the cabin corridor, the igloo stairs
//        and the Library stair railings. One type-wide shape cannot fit
//        all of these, so it stays walk-through and the cabin procedures handle it.
// 571  = the farm house door (modded, facing west). A cube would shut it even
//        when open; the door procedures are built around it being walk-through
//        and open it by its metadata.
const SEED_PASSABLE_MODDED_TYPES = new Set([3994, 3855, 4029, 571])
// Entities that pass through walls, so being inside a block proves nothing.
const NOCLIP_ENTITY_NAMES = new Set(['vex'])
const PASSABLE_TYPES_FILE = path.join(__dirname, 'data', 'passable-types.json')
const learnedPassable = new Map() // type -> { via, at, when }
try {
  const saved = JSON.parse(fs.readFileSync(PASSABLE_TYPES_FILE, 'utf8'))
  for (const [k, v] of Object.entries(saved.types || {})) learnedPassable.set(Number(k), v)
} catch (e) { /* no file yet */ }
const passableSightings = new Map() // type -> Map(entity id -> { who, at }), until learned

function isPassableModded (type) {
  return SEED_PASSABLE_MODDED_TYPES.has(type) || learnedPassable.has(type)
}
function savePassableTypes () {
  try {
    fs.writeFileSync(PASSABLE_TYPES_FILE, JSON.stringify({ types: Object.fromEntries(learnedPassable) }, null, 2) + '\n')
  } catch (e) { logEvent('collision', `could not save ${PASSABLE_TYPES_FILE}: ${e.message}`) }
}
function learnPassable (type, via, at) {
  if (learnedPassable.has(type) || isShapedModded(type)) return false
  learnedPassable.set(type, { via, at, when: new Date().toISOString() })
  passableSightings.delete(type)
  savePassableTypes()
  logEvent('collision', `learned type ${type} is passable — ${via} stood inside it at ${at}`)
  return true
}
function notePassableSighting (block, entityId, who, self) {
  const at = `${block.position.x}, ${block.position.y}, ${block.position.z}`
  if (self) return learnPassable(block.type, who, at)
  let seen = passableSightings.get(block.type)
  if (!seen) { seen = new Map(); passableSightings.set(block.type, seen) }
  seen.set(entityId, { who, at })
  if (seen.size < 2) return false
  const all = [...seen.values()]
  return learnPassable(block.type, all.map(s => s.who).join(' + '), all.map(s => s.at).join(' and '))
}
// Check every body near the bot for an unnamed block it is standing inside.
function learnPassableFromBodies () {
  if (!bot.entity?.position || !bot.world) return
  const bodies = []
  if (!bot.vehicle) bodies.push({ e: bot.entity, self: true, who: 'I' })
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position || e.vehicle) continue
    if (e.type !== 'player' && e.type !== 'mob') continue
    if (NOCLIP_ENTITY_NAMES.has(e.name)) continue
    if (e.position.distanceTo(bot.entity.position) > 48) continue
    bodies.push({ e, self: false, who: e.username || e.name || `entity ${e.id}` })
  }
  for (const { e, self, who } of bodies) {
    const p = e.position
    if (p.y - Math.floor(p.y) > 0.02) continue
    const ys = [Math.floor(p.y)]
    if ((e.height ?? 1.8) > 1.05) ys.push(Math.floor(p.y) + 1)
    for (const y of ys) {
      const b = bot.blockAt(new Vec3(Math.floor(p.x), y, Math.floor(p.z)))
      if (!b || b.name || b.type === 0) continue
      if (isPassableModded(b.type) || isShapedModded(b.type)) continue
      notePassableSighting(b, e.id, who, self)
    }
  }
}

function stairShapes (meta) {
  const top = (meta & 4) !== 0
  const slab = top ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1]
  const y0 = top ? 0 : 0.5
  const y1 = top ? 0.5 : 1
  const half = [
    [0.5, y0, 0, 1, y1, 1], // ascends east
    [0, y0, 0, 0.5, y1, 1], // ascends west
    [0, y0, 0.5, 1, y1, 1], // ascends south
    [0, y0, 0, 1, y1, 0.5], // ascends north
  ][meta & 3]
  return [slab, half]
}

bot.once('spawn', () => {
  const mcData = require('minecraft-data')(bot.version)
  const mvts = new Movements(bot, mcData)
  mvts.canDig = false // don't let the bot dig through modded blocks it can't identify
  mvts.allow1by1towers = false
  mvts.allowParkour = false
  mvts.scafoldingBlocks = [] // don't let pathfinder place blocks to bridge/tower
  mvts.canOpenDoors = true // let pathfinder open/cross doors
  // Make sure spruce door is in the openable set
  const doorIds = Object.values(mcData.blocksByName).filter(b => /door/.test(b.name) && !/iron/.test(b.name)).map(b => b.id)
  doorIds.forEach(id => mvts.openable.add(id))
  // Snowfall leaves 1-layer snow (no collision) over the bee cove. Its
  // minecraft-data boundingBox is 'block', so the pathfinder read every
  // snowed tile as a full block one higher than the ground: the birch drop
  // sweep could not step up to the trunk and lost whole trees' logs
  // (2026-10-08). Treat it like carpet — safe to stand in.
  if (mcData.blocksByName.snow_layer) mvts.carpets.add(mcData.blocksByName.snow_layer.id)

  // Modded blocks report empty names on this Forge 1.12.2 server. Unknown
  // ones read as solid cubes in getBlock below, so the planner already
  // treats them as walls; known-solid types are also priced out here in case a
  // shape slips through. Passable types (plants, clover) get a soft cost, so
  // the pathfinder prefers air but CAN route through them.
  mvts.exclusionAreasStep.push((block) => {
    if (!block || !block.position || block.name) return 0
    if (SOLID_MODDED_TYPES.has(block.type)) return Infinity
    if (SLAB_MODDED_TYPES.has(block.type) || SHORT_MODDED_TYPES.has(block.type) || STAIR_MODDED_TYPES.has(block.type)) return 0
    if (isPassableModded(block.type)) return 3
    return 0
  })

  bot.pathfinder.setMovements(mvts)
  setInterval(() => {
    try { learnPassableFromBodies() } catch (e) { logEvent('collision', `learn check failed: ${e.message}`) }
  }, 1000)

  // Empty-name modded blocks get the shape their type is known to have:
  // solid, short, slab or stair from the hand-made lists; none for passable
  // types (seeded or learned, see SEED_PASSABLE_MODDED_TYPES); a full solid
  // cube for everything still unknown.
  const _origGetBlock = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = _origGetBlock(pos)
    if (b && !b.name) {
      if (SOLID_MODDED_TYPES.has(b.type)) {
        b.boundingBox = 'block'
        b.shapes = [[0, 0, 0, 1, 1, 1]]
      } else if (SHORT_MODDED_TYPES.has(b.type)) {
        b.boundingBox = 'block'
        b.shapes = [[0, 0, 0, 1, SHORT_MODDED_TYPES.get(b.type), 1]]
      } else if (SLAB_MODDED_TYPES.has(b.type)) {
        b.boundingBox = 'block'
        b.shapes = (b.metadata & 8) ? [[0, 0.5, 0, 1, 1, 1]] : [[0, 0, 0, 1, 0.5, 1]]
      } else if (STAIR_MODDED_TYPES.has(b.type)) {
        b.boundingBox = 'block'
        b.shapes = stairShapes(b.metadata)
      } else if (isPassableModded(b.type)) {
        b.boundingBox = 'empty'
        b.shapes = []
      } else {
        b.boundingBox = 'block'
        b.shapes = [[0, 0, 0, 1, 1, 1]]
      }
    }
    // Lily-pad-covered water: make the water block appear solid so the
    // pathfinder treats it as walkable ground (lily pads are thin enough
    // to be classified as carpet/empty, leaving water exposed).
    if (b && b.name === 'water') {
      const above = _origGetBlock(pos.offset(0, 1, 0))
      if (above && above.name === 'waterlily') {
        b.boundingBox = 'block'
        b.shapes = [[0, 0, 0, 1, 1, 1]]
      }
    }
    return b
  }

  bot.on('physicsTick', () => {
    if (!bot.entity || !bot.controlState.jump) return
    const below = bot.blockAt(bot.entity.position.offset(0, -0.5, 0))
    if (below && below.name === 'farmland') bot.setControlState('jump', false)
  })

  logEvent('pathfinder', 'ready')
  // Auto-eat config: eat whenever not full, prefer saturation-richest food
  if (bot.autoEat) {
    bot.autoEat.setOpts({
      priority: 'saturation',
      minHunger: 20,
      bannedFood: [],
    })
    bot.autoEat.enableAuto()
    bot.on('autoeat_started', (item) => logEvent('auto-eat', `eating ${item?.name ?? 'food'}`))
    bot.on('autoeat_finished', () => { logEvent('auto-eat', 'done'); bot.unequip('hand').catch(() => {}) })
    logEvent('auto-eat', 'enabled (start at food<=14)')
  }
  if (NICKNAME) {
    sendCommand(`/nick ${NICKNAME}`)
    logEvent('nick', `set nickname to ${NICKNAME}`)
  }
  if (PERSONA === 'private') {
    const poseOn = () => { if (!bot.vehicle) client.write('entity_action', { entityId: bot.entity.id, actionId: 0, jumpBoost: 0 }) }
    const poseOff = () => client.write('entity_action', { entityId: bot.entity.id, actionId: 1, jumpBoost: 0 })
    bot._privatePoseOff = poseOff
    bot._privatePoseOn = poseOn
    poseOn()
    const _nativeClear = bot.clearControlStates.bind(bot)
    bot.clearControlStates = () => { _nativeClear(); poseOn() }
    for (const evt of ['goal_reached', 'path_reset', 'goal_updated']) {
      bot.on(evt, poseOn)
    }
    bot.on('dismount', () => setTimeout(poseOn, 800))
    for (const method of ['activateBlock', 'openBlock']) {
      const _native = bot[method].bind(bot)
      bot[method] = async (...args) => {
        poseOff()
        try { return await _native(...args) } finally { poseOn() }
      }
    }
    for (const method of ['activateEntity', 'activateEntityAt']) {
      const _native = bot[method].bind(bot)
      bot[method] = async (...args) => {
        poseOff()
        const result = await _native(...args)
        await sleep(600)
        if (!bot.vehicle) poseOn()
        return result
      }
    }
    logEvent('private', 'permanent crouch enabled (pose-only, full speed)')
  }
  startAutoSleep()
  startPenPlateGuard()
  startWheatReadyWatcher()
  startIdleWanderTimer()
  startAmbientActionTimer()
  setInterval(checkVehicleStateChange, 2000)
  startSquirrelWatcher()
  startMemoryWatchdog()
})

// Auto-sleep: if it's bedtime and bot is inside the house, walk to bed and sleep.
// Controlled by autoSleepEnabled (on by default). Disable via {"action":"auto_sleep","args":{"enabled":false}}.
let autoSleepEnabled = true
let autoSleepBusy = false
// Latch so the "away from home, not sleeping" notice logs once per trip instead
// of every 5s tick all night. Cleared when the bot is back inside HOME_RADIUS.
let autoSleepAwayLogged = false
let wasSleeping = false

// Night watch: sleeping through the night is the default, but a player can ask
// the bot to stay up for one night. At bedtime it then goes to its bed as usual
// and stands beside it instead of lying down, turning its head to keep a
// lookout. The hostile watchdog clears anything within 16 blocks as always.
// The watch covers the night of nightWatch.day and ends at sunrise, or sooner
// when someone sends the bot to bed.
const nightWatch = { day: null, by: null, posted: false, kills: 0, scan: 0 }
const NIGHT_WATCH_YAWS = [0, -Math.PI / 2, Math.PI, Math.PI / 2] // N, E, S, W
function nightWatchOn () {
  return nightWatch.day != null && bot.time?.day === nightWatch.day
}
function startNightWatch (by = null) {
  const day = bot.time?.day
  if (typeof day !== 'number') return { ok: false, error: 'time unknown' }
  Object.assign(nightWatch, { day, by, posted: false, kills: 0, scan: 0 })
  if (bot.isSleeping) bot.wake().catch(e => logEvent('night-watch', `wake failed: ${e.message}`))
  logEvent('night-watch', `staying up the night of day ${day}${by ? ` (asked by ${by})` : ''}`)
  return { ok: true, day }
}
function endNightWatch (why) {
  if (nightWatch.day == null) return false
  logEvent('night-watch', `ended: ${why} (${nightWatch.kills} hostiles cleared)`)
  nightWatch.day = null
  nightWatch.by = null
  nightWatch.posted = false
  return true
}
function nightWatchStatus () {
  return { ok: true, on: nightWatchOn(), day: nightWatch.day, by: nightWatch.by, posted: nightWatch.posted, kills: nightWatch.kills }
}
// Called every auto-sleep tick: once the watched night is over, stand down and
// say how it went.
function tryEndNightWatch () {
  if (nightWatch.day == null || nightWatchOn()) return
  const kills = nightWatch.kills
  const posted = nightWatch.posted
  endNightWatch('sunrise')
  if (posted) say(kills ? `Morning. I kept watch all night and cleared ${kills} hostile ${kills === 1 ? 'mob' : 'mobs'}.` : 'Morning. I kept watch all night. It was quiet.')
}
// At bedtime with a watch on: walk to the bed once, then keep a lookout.
async function keepNightWatch (place) {
  if (!nightWatch.posted) {
    const reached = await goToBedside(place)
    if (reached === null) return // not free to walk yet; try on the next tick
    nightWatch.posted = true
    logEvent('night-watch', `${reached ? 'on watch by the bed' : 'could not reach the bed — on watch here'} at ${posStr(bot.entity.position)}${place ? ` (${place.name})` : ''}`)
  }
  const near = hostilesNearby(24)
  if (near.length) {
    const p = near[0].position
    await bot.lookAt(p.offset(0, (near[0].height || 1.6) * 0.8, 0), false).catch(() => {})
    return
  }
  nightWatch.scan = (nightWatch.scan + 1) % NIGHT_WATCH_YAWS.length
  await bot.look(NIGHT_WATCH_YAWS[nightWatch.scan], 0, false).catch(() => {})
}
// Walks to the bed of a known sleep place without lying down. Returns true at
// the bed, false when the walk failed, null when it should be tried later.
async function goToBedside (place) {
  if (!place) return false
  if (place.name === 'bee-cabin') return beeCabinToBedside()
  if (place.name === 'office') {
    if (officeZone() !== 'three') return false
    return await pathTo(OFFICE.bedApproach, 1, 10000).then(r => r !== false).catch(() => false)
  }
  if (place.name === 'cabin') {
    if (!insideCabinBedroom()) await cabinDockToBedroom()
    return insideCabinBedroom()
  }
  if (place.name === 'farm') {
    if (!insideHouse()) {
      try { await runGoInside({ stillWanted: isBedtime }) } catch (e) {
        logEvent('night-watch', `couldn't get inside: ${e.message}`)
        return false
      }
      if (!insideHouse()) return false
    }
    return await pathTo(BED_APPROACH, 1, 10000).then(r => r !== false).catch(() => false)
  }
  return false
}

// Story time: a bot requests a story before bed; auto-sleep suppressed until it ends.
let storyTimeActive = false
let storyTimeStartedAt = 0
// Any story-time signal (request, call-inside, gather-round) marks tonight as
// story night — the bedtime record stands down (mutually exclusive events).
let storyNightDay = -1
let lastStoryRequestDay = -1
const STORY_REQUEST_CHANCE = 0.25
// Request fires around sunset so the telling carries INTO the night:
// better to start late and end with everyone ready to drop into
// bed than to finish early and stand around waiting for sleep to unlock.
// With the ~60s gather wait, the ask lands near bedtime (12500) and the tale
// itself runs in the dark; auto-sleep resumes 5s after the end marker.
const STORY_PRE_BEDTIME_START = 11300
const STORY_PRE_BEDTIME_END = 12400
// 7-beat tales: generation (up to 60s) + 7 lines at ~5s spacing needs headroom.
const STORY_TIMEOUT_MS = 180_000
const BED_POS = { x: -268, y: 65, z: 569 }
const BED_APPROACH = { x: -268, y: 65, z: 570 }
// Backup bed — to Roz's left when approaching from z=570 facing north.
// Used when the primary bed is occupied by another player.
const BED_POS_LEFT = { x: -269, y: 65, z: 569 }
const BED_APPROACH_LEFT = { x: -269, y: 65, z: 570 }
// Third bed — to Roz's right (next to the kitchen chest). Third sleep choice,
// used when both the primary and left beds are occupied. Added 2026-05-30.
const BED_POS_RIGHT = { x: -267, y: 65, z: 569 }
const BED_APPROACH_RIGHT = { x: -267, y: 65, z: 570 }
// In the house if x in [-271, -264] and z in [568, 575] at y=65 — rough bounding box.
function insideHouse () {
  const p = bot.entity?.position
  if (!p) return false
  return p.x >= -271 && p.x <= -264 && p.z >= 568 && p.z <= 575 && p.y >= 64 && p.y <= 66
}
// ── Ocean cabin (new home) ──────────────────────────────────────────────────
// The ocean cabin is connected to the farm by a river boat route. The bedroom
// has a 1-block-wide corridor made of invisible modded walls. Pathfinder cannot
// see these walls. The ONLY way in and out is the corridor at block x=-122
// (player x≈-121.5). NEVER pathfind directly through the bedroom walls.
const CABIN_DOCK = { x: -127, y: 63, z: 348 }
const CABIN_STAIRS_BOTTOM = { x: -131, y: 63, z: 317 }
const CABIN_STAIRS_TOP = { x: -125, y: 66, z: 318 }
const CABIN_CORRIDOR_X = -122
const CABIN_CORRIDOR_OUTSIDE = { x: -122, y: 66, z: 317.5 }
const CABIN_CORRIDOR_INSIDE = { x: -122, y: 66, z: 323.5 }
const CABIN_BED = { x: -128, y: 66, z: 324 }
// Two beds side by side (heads at x=-128); players often take one (2026-09-27).
const CABIN_BEDS = [CABIN_BED, { x: -128, y: 66, z: 323 }]
function insideCabinBedroom () {
  const p = bot.entity?.position
  if (!p) return false
  return p.x >= -130 && p.x <= -120 && p.z >= 320 && p.z <= 328 && p.y >= 65 && p.y <= 68
}
function nearCabin () {
  const p = bot.entity?.position
  if (!p) return false
  return p.x >= -135 && p.x <= -115 && p.z >= 310 && p.z <= 355 && p.y >= 62 && p.y <= 70
}
function cabinPatchCorridorCollision () {
  const orig = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = orig(pos)
    if (b && b.type === 4029) {
      const bx = Math.floor(pos.x)
      const bz = Math.floor(pos.z)
      if (bx >= -124 && bx <= -120 && bz >= 317 && bz <= 325 &&
          pos.y >= 65 && pos.y <= 68) {
        b.shapes = []
      }
    }
    return b
  }
  return () => { bot.world.getBlock = orig }
}
async function cabinEnterBedroom () {
  logEvent('cabin', 'entering bedroom via corridor')
  cabinTraversalBusy = true
  try {
    suppressLookAt(15000)
    await pathTo(CABIN_CORRIDOR_OUTSIDE, 2, 10000)
    logEvent('cabin', 'at outside orientation, patching corridor collision')
    const restore = cabinPatchCorridorCollision()
    try {
      await faceYaw(-Math.PI / 2) // east to lock onto corridor x
      await walkUntilAxis({ axis: 'x', target: CABIN_CORRIDOR_X, direction: 'gte', maxMs: 5000 })
      logEvent('cabin', 'on corridor line, entering corridor')
      await faceYaw(Math.PI) // south through the corridor
      await walkUntilAxis({ axis: 'z', target: CABIN_CORRIDOR_INSIDE.z, direction: 'gte', maxMs: 10000, maintainYaw: Math.PI })
      logEvent('cabin', 'at inside orientation, walking to bed')
      await faceYaw(Math.PI / 2) // west to the bed
      await walkUntilAxis({ axis: 'x', target: CABIN_BED.x, direction: 'lte', maxMs: 5000 })
    } finally { restore() }
    logEvent('cabin', 'reached bedroom')
  } finally { cabinTraversalBusy = false }
}
let cabinTraversalBusy = false
async function cabinExitBedroom () {
  logEvent('cabin', 'exiting bedroom via corridor')
  suppressLookAt(15000)
  const restore = cabinPatchCorridorCollision()
  try {
    await faceYaw(-Math.PI / 2) // east to corridor line
    await walkUntilAxis({ axis: 'x', target: CABIN_CORRIDOR_X, direction: 'gte', maxMs: 5000 })
    await faceYaw(0) // north through corridor
    await walkUntilAxis({ axis: 'z', target: CABIN_CORRIDOR_OUTSIDE.z, direction: 'lte', maxMs: 10000, maintainYaw: 0 })
  } finally { restore() }
  // Keep walking north past the wall line before the pathfinder turns —
  // turning too early clips the invisible modded walls.
  await walkUntilAxis({ axis: 'z', target: 314, direction: 'lte', maxMs: 5000, maintainYaw: 0 })
  logEvent('cabin', 'cleared corridor, at outside orientation')
  await pathTo(CABIN_STAIRS_BOTTOM, 2, 10000)
  logEvent('cabin', 'exited bedroom')
}
async function cabinBedroomToDock () {
  await cabinExitBedroom()
  logEvent('cabin', 'heading to dock')
  await pathTo(CABIN_DOCK, 2, 15000)
  logEvent('cabin', 'at dock')
}
async function cabinDockToBedroom () {
  logEvent('cabin', 'heading from dock to bedroom')
  await pathTo(CABIN_STAIRS_BOTTOM, 2, 10000)
  await cabinEnterBedroom()
}
async function cabinSleep () {
  if (!insideCabinBedroom()) await cabinDockToBedroom()
  let found = false
  for (const b of CABIN_BEDS) {
    const bed = bot.blockAt(new Vec3(b.x, b.y, b.z))
    if (!bed || bed.name !== 'bed') continue
    found = true
    if (bed.metadata & 0x4) { logEvent('cabin', `bed at ${posStr(b)} is occupied — trying the next`); continue }
    try { await bot.activateBlock(bed) } catch (e) {
      logEvent('cabin', `bed activate failed at ${posStr(b)}: ${e.message}`)
    }
    await sleep(1000)
    if (bot.isSleeping) { logEvent('cabin', `sleeping in cabin bed at ${posStr(b)}`); return }
  }
  logEvent('cabin', found ? 'no cabin bed resulted in sleep' : 'no bed block found at expected positions')
}

// ── Bleu de Paris gangplank (Dad's river yacht, east bank) ─────────────────
// A fixed corridor like the cabin bedroom: the only safe way
// on or off the yacht is straight along the gangplank at block z=537. The
// gangplank is modded plank slabs (SLAB_MODDED_TYPES, 1744) over open water,
// the shore pad sits on mud bricks (1079). See journal/procedures/gangplank-bleu-de-paris.md.
const GANGPLANK_SHORE = { x: -222, y: 64, z: 537 } // shore side of the gangplank (Dad's pad)
const GANGPLANK_BOAT = { x: -229, y: 64, z: 537 }  // first deck block (Dad's on-boat pad)
const GANGPLANK_LINE_Z = 537.5
// Deck extent is only partly mapped — x -233…-229 at the gangplank, stern ~z 540–542.
// x < -228 = block -229 and west: the on-boat pad block starts at x=-228.0, and
// a bot standing on it reads x≈-228.5 (the old -228.6 edge missed it, 2026-09-28,
// and she walked off the side instead of down the gangplank).
function bleuContainsXZ (x, z) {
  return x >= -234 && x < -228 && z >= 525 && z <= 543
}
function onBleu () {
  const p = bot.entity?.position
  if (!p) return false
  return bleuContainsXZ(p.x, p.z) && p.y >= 63.5 && p.y <= 68
}
let gangplankBusy = false
async function gangplankCross (toBoat) {
  const label = toBoat ? 'boarding the Bleu de Paris' : 'leaving the Bleu de Paris'
  const [from, to, yaw, dir] = toBoat
    ? [GANGPLANK_SHORE, GANGPLANK_BOAT, Math.PI / 2, 'lte']   // west
    : [GANGPLANK_BOAT, GANGPLANK_SHORE, -Math.PI / 2, 'gte']  // east
  logEvent('gangplank', `${label}`)
  gangplankBusy = true
  try {
    suppressLookAt(15000)
    // pathTo returns as soon as the pathfinder pauses between path segments,
    // which on the long swim from the farm happens well short of the pad
    // (2026-09-28: gave up 6 blocks out). Re-issue until actually there.
    const atFrom = () => {
      const p = bot.entity.position
      return Math.abs(p.x - (from.x + 0.5)) <= 1.2 && Math.abs(p.z - GANGPLANK_LINE_Z) <= 1.2
    }
    for (let i = 0; i < 6 && !atFrom(); i++) await pathTo(from, 0, toBoat ? 30000 : 10000)
    const p0 = bot.entity.position
    if (!atFrom()) {
      throw new Error(`not at the ${toBoat ? 'shore' : 'deck'} end of the gangplank (at ${posStr(p0)})`)
    }
    await faceYaw(yaw)
    const r = await walkUntilAxis({ axis: 'x', target: to.x + 0.5, direction: dir, maxMs: 8000, maintainYaw: yaw })
    if (r.y < 63.5) throw new Error(`fell off the gangplank at ${r.x}, ${r.y}, ${r.z}`)
    if (!r.reached) throw new Error(`did not reach the ${toBoat ? 'deck' : 'shore'} end (stopped at ${r.x}, ${r.y}, ${r.z})`)
    logEvent('gangplank', `${toBoat ? 'aboard' : 'ashore'} at ${posStr(bot.entity.position)}`)
    return { ok: true, pos: { x: r.x, y: r.y, z: r.z } }
  } finally { gangplankBusy = false }
}
const gangplankBoard = () => gangplankCross(true)
const gangplankLeave = () => gangplankCross(false)

function penContainsXZ (x, z) {
  return x >= -282 && x <= -274 && z >= 575 && z <= 578
}
function inPen () {
  const p = bot.entity?.position
  if (!p) return false
  return penContainsXZ(p.x, p.z) && p.y >= 63 && p.y <= 65
}
async function ensureInsideHouse () {
  // In a boat, position is stale and pathTo can't move us — get out first
  // (Muse, 2026-09-28: "stash everything" from the pond failed at the chest).
  // Not landing is fine: runGoInside will swim to shore.
  if (bot.vehicle) await disembark()
  if (inPen()) await runGoOutOfPen()
  if (!insideHouse()) await runGoInside()
  if (!insideHouse()) throw new Error('failed to get inside house')
}
function isBedtime () {
  const t = bot.time?.timeOfDay
  return typeof t === 'number' && t >= 12500 && t <= 23500
}
async function tryAutoSleep () {
  tryEndNightWatch()
  if (!autoSleepEnabled || autoSleepBusy) return
  if (bot.isSleeping) return
  if (storyTimeActive) return
  // Never run to bed mid-RPS-match — matches are bounded by timeout ladders
  // and the 10-round cap, so sleep resumes minutes later at worst.
  if (rpsCurrentRival) return
  if (!isBedtime()) return
  if (recordOnGround()) {
    if (!recordGroundSleepLogged) {
      recordGroundSleepLogged = true
      logEvent('auto-sleep', `holding bedtime: "${recordInfo(recordDuty.record).title}" is on the ground and comes first`)
    }
    return
  }
  recordGroundSleepLogged = false
  if (followTarget) {
    impulseExpressive('bedtime_suggest',
      `Night is falling and you are still out, following ${followTarget}. Gently suggest heading somewhere safe for the night.`
    ).catch(() => {})
    return
  }
  if (goInsideBusy || taskBusy() || penTraversalBusy) return
  // Keeping bees she may be at the cross but past the cabin's sleep radius
  // (the birches): that still means the bee cabin, and beeCabinSleep walks
  // her to the door (2026-11-16).
  const place = sleepPlaceHere() ||
    ((beeState.active || brainMode !== 'helm') && nearBeeCross() ? SLEEP_PLACES.find(s => s.name === 'bee-cabin') : null)
  // Helm mode: auto-sleep stays on, but ONLY within the
  // radius of a known sleep place. Anywhere else the operator decides.
  if (brainMode === 'helm' && !place) {
    if (!autoSleepAwayLogged) {
      autoSleepAwayLogged = true
      logEvent('auto-sleep', 'helm: bedtime but not near a known sleep place — operator decides')
    }
    return
  }
  // Asked to stay up tonight: to the bed, but stand watch beside it.
  if (nightWatchOn()) {
    autoSleepBusy = true
    try {
      await keepNightWatch(place)
    } catch (e) {
      logEvent('night-watch', `error: ${e.message}`)
    } finally {
      autoSleepBusy = false
    }
    return
  }
  // Near a known place other than the farm (cabin, igloo)? Sleep there
  // instead of trying to walk home.
  if (place && place.name !== 'farm') {
    autoSleepAwayLogged = false
    autoSleepBusy = true
    try {
      await place.sleep()
    } catch (e) {
      logEvent('auto-sleep', `${place.name} sleep failed: ${e.message}`)
    } finally {
      autoSleepBusy = false
    }
    return
  }
  // Away from home, do not sleep and do NOT walk back.
  // The taskBusy() check above already protects the walk
  // itself, but once a walk_route to the igloo ENDS, bedtime used to fire here
  // and runGoInside() brute-forced a 235-block manual trek home, cutting across
  // the modded lights by the sheep pen. Stay put instead; the way home is
  // walk_route in reverse ("come home"), which crosses the roof garden and
  // comes down to the field from the north.
  const sleepHomeDist = distanceFromHome()
  if (sleepHomeDist > HOME_RADIUS) {
    if (!autoSleepAwayLogged) {
      autoSleepAwayLogged = true
      logEvent('auto-sleep', `${sleepHomeDist.toFixed(0)}b from home — no sleep, staying put (say "come home" to walk the route back)`)
    }
    return
  }
  autoSleepAwayLogged = false
  // Aboard the Bleu de Paris, stay aboard — never run home across the river.
  // The operator or a player decides where to sleep.
  if (onBleu()) {
    if (!autoSleepBleuLogged) {
      autoSleepBleuLogged = true
      logEvent('auto-sleep', 'bedtime aboard the Bleu de Paris — staying aboard, not walking home')
    }
    return
  }
  autoSleepBleuLogged = false
  // Busy from here, not just around goToBed: the walk inside and the wait for
  // the others both await, and the 5s interval would otherwise start a second,
  // third... tryAutoSleep that all hit the beds at once (2026-09-26).
  autoSleepBusy = true
  try {
    await farmAutoSleep()
  } finally {
    autoSleepBusy = false
  }
}

let autoSleepBleuLogged = false
async function farmAutoSleep () {
  if (!insideHouse()) {
    logEvent('auto-sleep', 'bedtime but outside — heading in first')
    try { await runGoInside({ stillWanted: isBedtime }) } catch (e) {
      logEvent('auto-sleep', `couldn't get inside: ${e.message}`)
      return
    }
    if (!insideHouse()) return
    // The walk home can outlast the night: if enough others slept it off on
    // the way, the sun is up and the beds will refuse (2026-09-28, twice).
    if (!isBedtime()) { logEvent('auto-sleep', 'morning came while walking home — not going to bed'); return }
  }
  if (PERSONA === 'roz') {
    const otherBots = Object.entries(bot.players)
      .filter(([n]) => n !== bot.username && looksLikeBot(n))
    if (otherBots.length > 0) {
      const nearBed = (e) => e && Math.abs(e.position.x - (-268)) <= 2
        && Math.abs(e.position.y - 65) < 1 && Math.abs(e.position.z - 569) <= 1.5
      const allSettled = () => otherBots.every(([, p]) => !p.entity || nearBed(p.entity))
      if (!allSettled()) {
        logEvent('auto-sleep', 'waiting for the others to settle in first')
        for (let i = 0; i < 6; i++) {
          await new Promise(r => setTimeout(r, 5000))
          if (!isBedtime() || storyTimeActive || bot.isSleeping) return
          if (allSettled()) break
        }
      }
    }
  }
  if (!isBedtime() || bot.isSleeping) return
  try {
    logEvent('auto-sleep', 'bedtime detected, heading to bed')
    await goToBed('auto-sleep')
  } catch (e) {
    logEvent('auto-sleep', `error: ${e.message}`)
  }
}

const FARM_BEDS = [
  { label: 'primary', pos: BED_POS, approach: BED_APPROACH },
  { label: 'left', pos: BED_POS_LEFT, approach: BED_APPROACH_LEFT },
  { label: 'right', pos: BED_POS_RIGHT, approach: BED_APPROACH_RIGHT },
]
async function goToBed (tag = 'sleep') {
  for (const b of FARM_BEDS) {
    if (bot.isSleeping) break
    if (storyTimeActive) {
      logEvent(tag, 'story in progress — deferring bedtime')
      bot.pathfinder.setGoal(null)
      break
    }
    await pathTo(b.approach, 1, 10000)
    if (storyTimeActive) break
    const bed = bot.blockAt(new Vec3(b.pos.x, b.pos.y, b.pos.z))
    if (!bed) continue
    try {
      await bot.activateBlock(bed)
    } catch (e) {
      logEvent(tag, `${b.label} bed activate failed: ${e.message}`)
      continue
    }
    await new Promise(r => setTimeout(r, 1000))
    if (bot.isSleeping) {
      logEvent(tag, `in ${b.label} bed`)
      wasSleeping = true
      break
    }
    logEvent(tag, `${b.label} bed not entered — trying next`)
  }
}
// The igloo by the frozen lake, ~235 blocks SSW of the farm (journal/places/igloo.md).
// Two double beds on the snow floor; either half of a bed activates it. The
// beds were observed from outside (2026-07-29) but never slept in — unproven.
const IGLOO_BEDS = [
  { label: 'igloo north', pos: { x: -322, y: 64, z: 800 } },
  { label: 'igloo south', pos: { x: -322, y: 64, z: 801 } },
]
async function iglooSleep () {
  for (const b of IGLOO_BEDS) {
    if (bot.isSleeping) break
    await pathTo(b.pos, 2, 15000)
    const bed = bot.blockAt(new Vec3(b.pos.x, b.pos.y, b.pos.z))
    if (!bed) { logEvent('auto-sleep', `${b.label} bed: no block loaded`); continue }
    try {
      await bot.activateBlock(bed)
    } catch (e) {
      logEvent('auto-sleep', `${b.label} bed activate failed: ${e.message}`)
      continue
    }
    await new Promise(r => setTimeout(r, 1000))
    if (bot.isSleeping) {
      logEvent('auto-sleep', `in ${b.label} bed`)
      wasSleeping = true
      break
    }
    logEvent('auto-sleep', `${b.label} bed not entered (block "${bed.name}") — trying next`)
  }
}

// ── Bee cabin (Dad built it 2026-09-30, vanilla spruce, by the bee cross) ──
// ONE way in and out: the front door on the south wall at x -403. Everything
// else is wall or type-1306 glass windows — never path around it.
// See journal/places/bee-cabin.md.
const BEE_CABIN_OUTSIDE_DOOR = { x: -402.5, y: 66, z: 244.7 } // "outside the front door"
const BEE_CABIN_INSIDE_DOOR = { x: -402.7, y: 66, z: 241.0 }  // "inside the front door"
// Block targets for pathTo around the door (pathTo wants whole blocks):
const BEE_CABIN_DOORSTEP = { x: -403, y: 66, z: 245 } // outside, on the step south of the lip
const BEE_CABIN_DOOR_IN = { x: -403, y: 66, z: 240 }  // inside, by the door; chest is two blocks north
const BEE_CABIN_BEDSIDE = { x: -404, y: 66, z: 239 }  // beside the two beds
const BEE_CABIN_BEDS = [ // foot blocks; heads at z 237
  { x: -405, y: 66, z: 238 },
  { x: -406, y: 66, z: 238 },
]
function insideBeeCabin () {
  const p = bot.entity?.position
  return !!p && p.x > -407 && p.x < -401 && p.z > 237 && p.z < 242 && p.y > 65.5 && p.y < 68
}
function nearBeeCabinDoor () {
  const p = bot.entity?.position
  return !!p && Math.abs(p.x - BEE_CABIN_OUTSIDE_DOOR.x) <= 3 && p.z >= 242.5 && p.z <= 248
}
// Entry, verified 2026-09-30: due north from the outside point, hop the 1-block
// stone lip at z 242, on to the wool. Pathfinder stalls on the modded steps here.
async function beeCabinEnter () {
  // Already up against the lip (z < ~244.2): a standing start there cannot
  // climb it. Back out south for a run-up first (wedged at z 243.3, 2026-10-08).
  if ((bot.entity?.position?.z ?? 99999) < BEE_CABIN_OUTSIDE_DOOR.z - 0.5) {
    await bot.look(Math.PI, 0, true)
    await walkUntilAxis({ axis: 'z', target: BEE_CABIN_OUTSIDE_DOOR.z + 0.8, direction: 'gte', maxMs: 2000, maintainYaw: Math.PI }).catch(() => false)
  }
  // Line up on the door's centre line: from x -402.9 her shoulder caught
  // the west jamb on the lip and the entry stalled (Dad spotted it, 2026-10-04).
  // Checked twice — before the walk to the door and again at it, because the
  // first leg can drift her ~0.25 sideways (x -402.56 → -402.81, 2026-10-08).
  // After a sideways step, wait for the sideways momentum to die before the
  // walk north: carried into the jump through the lip, it slides her ~0.5
  // west into the jamb. Then re-check, since the slide itself can undo the line-up.
  const settleSideways = async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 800 && Math.abs(bot.entity?.velocity?.x ?? 0) > 0.01) await sleep(50)
  }
  const alignOnDoor = async () => {
    for (let i = 0; i < 2; i++) {
      const px = bot.entity?.position?.x
      if (px == null || Math.abs(px - BEE_CABIN_OUTSIDE_DOOR.x) <= 0.2) return
      const east = px < BEE_CABIN_OUTSIDE_DOOR.x
      const yaw = east ? -Math.PI / 2 : Math.PI / 2
      await bot.look(yaw, 0, true)
      await walkUntilAxis({ axis: 'x', target: BEE_CABIN_OUTSIDE_DOOR.x + (east ? -0.1 : 0.1), direction: east ? 'gte' : 'lte', maxMs: 1500, maintainYaw: yaw }).catch(() => false)
      await settleSideways()
    }
  }
  await alignOnDoor()
  await bot.look(0, 0, true)
  await walkUntilAxis({ axis: 'z', target: BEE_CABIN_OUTSIDE_DOOR.z, direction: 'lte', maxMs: 2500, maintainYaw: 0 })
  await alignOnDoor()
  await bot.look(0, 0, true)
  // Hold jump through the lip: a 300 ms hop before walking stalled at z 243.3
  // on the first live night (2026-09-30); the retry 5 s later made it.
  bot.setControlState('jump', true)
  try {
    await walkUntilAxis({ axis: 'z', target: BEE_CABIN_INSIDE_DOOR.z + 0.3, direction: 'lte', maxMs: 2500, maintainYaw: 0 })
  } finally {
    bot.setControlState('jump', false)
  }
}
// Exit = the entry reversed (verified live 2026-10-01): from inside the door,
// face due south, down the lip, out to the outside point.
async function beeCabinExit () {
  const was = beeCabinTraversalBusy
  beeCabinTraversalBusy = true
  try { await beeCabinExitSteps() } finally { beeCabinTraversalBusy = was }
}
async function beeCabinExitSteps () {
  await pathTo(BEE_CABIN_DOOR_IN, 0, 6000).catch(() => false)
  await bot.look(Math.PI, 0, true)
  await walkUntilAxis({ axis: 'z', target: BEE_CABIN_OUTSIDE_DOOR.z, direction: 'gte', maxMs: 4000, maintainYaw: Math.PI })
}
// Into the bee cabin and over to the beds. Returns true at the bedside, false
// when she could not get there, null when the keeper is mid-hive (try later).
async function beeCabinToBedside ({ asked = false } = {}) {
  if (!insideBeeCabin()) {
    // Mid-hive the keeper owns the pathfinder; it breaks off at bedtime and
    // the next 5s auto-sleep poll lands here with it free.
    if (beeState.inRound) return null
    // Keeping the bees, she is out at the cross at dusk: walk to the front
    // door herself rather than just stopping at night.
    // The same when she is asked to go to bed, and in every brain mode but
    // helm: with no operator there is nobody else to decide. On 2026-11-16
    // she stood at the cross at dusk logging "operator decides" until the
    // keeper was started by hand.
    if (!nearBeeCabinDoor() && (asked || beeState.active || brainMode !== 'helm') && nearBeeCross()) {
      await pathToSure(BEE_CABIN_DOORSTEP, 0, 1.5, 3, 10000).catch(() => false)
    }
    if (!nearBeeCabinDoor()) {
      logEvent('bee-cabin', 'not inside and not at the front door — operator decides')
      return false
    }
    await beeCabinEnter()
    if (!insideBeeCabin()) { logEvent('bee-cabin', `entry failed at ${posStr(bot.entity.position)}`); return false }
  }
  await pathTo(BEE_CABIN_BEDSIDE, 1, 6000).catch(() => false)
  return insideBeeCabin()
}
async function beeCabinSleep ({ asked = false } = {}) {
  if (!await beeCabinToBedside({ asked })) return
  let found = false
  for (const b of BEE_CABIN_BEDS) {
    const bed = bot.blockAt(new Vec3(b.x, b.y, b.z))
    if (!bed || bed.name !== 'bed') continue
    found = true
    if (bed.metadata & 0x4) { logEvent('bee-cabin', `bed at ${posStr(b)} is occupied — trying the next`); continue }
    try { await bot.activateBlock(bed) } catch (e) {
      logEvent('bee-cabin', `bed activate failed at ${posStr(b)}: ${e.message}`)
    }
    await sleep(1000)
    if (bot.isSleeping) { logEvent('bee-cabin', `sleeping in bee cabin bed at ${posStr(b)}`); return }
  }
  logEvent('bee-cabin', found ? 'no bee cabin bed resulted in sleep' : 'no bed block found at expected positions')
}
// "Go to the bee cabin" and "go to bed" at the bee cove: she
// knows where the cabin is and that her bed is in it. From the dock or
// anywhere at the cross; from farther off she says where it is.
async function runGoToBeeCabin ({ toBed = false } = {}) {
  if (!atBeeCove()) {
    const k = knownPlacesFromHere().find(k => /^the bee cabin/.test(k.name))
    say(k ? `The bee cabin is ${k.dist} blocks to the ${k.dir}, at ${k.x}, ${k.y}, ${k.z}. I cannot walk there from here.` : 'I cannot walk to the bee cabin from here.')
    return { ok: false, error: 'not at the bee cove' }
  }
  const task = beginTask('bee_cabin', toBed ? 'to bed' : 'going in', { busyLine: BUSY_LINE })
  if (!task.allowed) return task.busyReply
  try {
    if (!insideBeeCabin()) {
      if (onBeeDock()) {
        const r = await beeWalkUpFromDock(task.myGen)
        if (!r.ok) { say(`I could not get up from the dock. ${r.error}.`); return r }
      }
      if (!await ensureInsideBeeCabin()) {
        say(`I could not get into the bee cabin. I am at ${posStr(bot.entity.position)}.`)
        return { ok: false, error: 'could not get into the cabin' }
      }
    }
    if (toBed) await beeCabinSleep({ asked: true })
    return { ok: true, inside: insideBeeCabin(), sleeping: !!bot.isSleeping }
  } catch (e) {
    if (e instanceof AbortError) return { ok: false, error: 'stopped' }
    logEvent('bee-cabin', `go to the cabin failed: ${e.message}`)
    return { ok: false, error: e.message }
  } finally { task.end() }
}

// Known sleep places. Each has a center and a radius that
// answers "am I close enough to sleep here?" — auto-sleep only acts inside one
// of these in helm mode. Add new places here. Radii must not overlap.
const SLEEP_PLACES = [
  // Within it, auto-sleep walks inside to bed. 45, not HOME_RADIUS (60): the
  // fields/potatoes/pen all sit within ~30, and 60 reached across the river to
  // the Bleu de Paris (~52) and marched Roz home off the yacht.
  // The farm port (~50) is now outside too — at the port the operator decides.
  { name: 'farm', center: { x: -268, z: 572 }, radius: 45, sleep: () => goToBed('auto-sleep') },
  // Covers the whole nearCabin() box (dock to bedroom).
  { name: 'cabin', center: { x: -125, z: 332 }, radius: 26, sleep: cabinSleep },
  // Bee cabin: covers the cabin and every hive stand at the
  // bee cross (farthest, the south bee house stand, is 20.1 away — 16 left the
  // east bee house out and bedtime there did nothing, 2026-10-01), not the dock
  // (~49). Outside, beeCabinSleep walks to the door only while keeping bees.
  { name: 'bee-cabin', center: { x: -404, z: 243 }, radius: 22, sleep: beeCabinSleep },
  // The office: covers the whole building, every floor. The beds are on
  // floor three; below it officeSleep only notes that the bed is upstairs.
  { name: 'office', center: { x: -294, z: 485 }, radius: 12, sleep: officeSleep },
  // Igloo removed 2026-09-26: its beds sit up modded stairs (type 4029,
  // zero collision) that the bot cannot climb. Re-add once beds are reachable:
  // { name: 'igloo', center: { x: -325, z: 796 }, radius: 16, sleep: iglooSleep },
]
function sleepPlaceHere () {
  const p = bot.entity?.position
  if (!p) return null
  return SLEEP_PLACES.find(s => Math.hypot(p.x - s.center.x, p.z - s.center.z) <= s.radius) || null
}

const MORNING_QUIET_AFTER_SPEECH_MS = 30_000
function tryMorningExclamation () {
  if (!wasSleeping) return
  if (bot.isSleeping) return
  // Consume the latch on the FIRST awake poll, whatever the outcome. A blocked
  // greeting (task resuming, fire duty) is dropped, not deferred — deferring
  // let it sit armed all day and fire the moment "stand down" cleared
  // sustainState (user report 2026-07-07: Private said good morning right
  // after stand-down, twice). A morning greeting is perishable.
  wasSleeping = false
  // Nor does it follow straight on from something the bot has just said, or
  // is about to say in answer to someone: one line at a time.
  if (Date.now() - lastSaidAt < MORNING_QUIET_AFTER_SPEECH_MS || claudeRoutePending > 0) {
    logEvent('morning', 'morning exclamation skipped — just spoke')
    return
  }
  const t = bot.time || {}
  if (t.isDay && (t.timeOfDay ?? 0) < 11500 && !activeTask.name && !sustainState.active) {
    say(pickLine(withPersonaSlot(MORNING_EXCLAMATION_LINES, 'morningExclamation')))
    logEvent('morning', 'morning exclamation')
  }
}

// Eclipse announcements: the day before, and just before noon on the day.
// Every bot is armed; each waits a random moment and stays quiet if anyone has
// already mentioned the eclipse in chat since, so the crew says it once.
// In helm the operator announces.
const eclipseAnnouncedDay = { eve: -1, noon: -1 }
let eclipseAnnouncePending = false
let lastEclipseChatAt = 0
function tryEclipseAnnounce () {
  if (brainMode === 'helm' || quietMode || eclipseAnnouncePending || bot.isSleeping) return
  const day = bot.time?.day
  const t = bot.time?.timeOfDay
  if (typeof day !== 'number' || typeof t !== 'number') return
  const m = eclipseDayMod(day)
  let kind = null
  if (m === (ECLIPSE_DAY_MOD + ECLIPSE_CYCLE_DAYS - 1) % ECLIPSE_CYCLE_DAYS && t >= 1000 && t < 12000 && eclipseAnnouncedDay.eve !== day) kind = 'eve'
  else if (m === ECLIPSE_DAY_MOD && t >= 5000 && t < 6500 && eclipseAnnouncedDay.noon !== day) kind = 'noon'
  if (!kind) return
  eclipseAnnouncedDay[kind] = day
  eclipseAnnouncePending = true
  const armedAt = Date.now()
  // Anyone's eclipse line since this game day began counts as the announcement
  // (the clock runs 20 ticks a second from tick 0 at dawn).
  const dayBeganAt = armedAt - t * 50
  setTimeout(async () => {
    try {
      if (lastEclipseChatAt > dayBeganAt) { logEvent('eclipse', `${kind} announce: already said in chat`); return }
      const fact = kind === 'eve'
        ? `Tomorrow, day ${day + 1}, there is a solar eclipse at noon.`
        : `The solar eclipse is today, day ${day}, right around noon, any moment now.`
      const spoken = await impulseExpressive('eclipse',
        `${fact} You know it by counting days: one comes every ${ECLIPSE_CYCLE_DAYS} days. Tell everyone in ONE short line, and use the word "eclipse". Leave the day number out; give it only if someone asks.`,
        { skipGate: true })
      if (!spoken) say(kind === 'eve' ? 'Solar eclipse tomorrow at noon.' : 'Solar eclipse around noon today.')
      logEvent('eclipse', `${kind} announce for day ${kind === 'eve' ? day + 1 : day}`)
    } catch (e) {
      logEvent('eclipse', `announce failed: ${e.message}`)
    } finally {
      eclipseAnnouncePending = false
    }
  }, 2000 + Math.random() * 20000)
}

let storyRequestBusy = false
function tryStoryRequest () {
  return // stories only on ABBYO's request now
  if (PERSONA !== 'private') return
  if (storyTimeActive || storyRequestBusy) return
  if (activeTask.name || goInsideBusy || penTraversalBusy) return
  const t = bot.time?.timeOfDay
  const day = bot.time?.day
  if (typeof t !== 'number' || typeof day !== 'number') return
  if (t < STORY_PRE_BEDTIME_START || t > STORY_PRE_BEDTIME_END) return
  if (day === lastStoryRequestDay) return
  lastStoryRequestDay = day
  if (Math.random() > STORY_REQUEST_CHANCE) return
  storyNightDay = day
  storyRequestBusy = true
  ;(async () => {
    try {
      say("Let's head inside, everyone — the sun is going down.")
      logEvent('story-time', 'calling everyone inside for story night')
      if (!insideHouse()) {
        if (inPen()) await runGoOutOfPen()
        try { await runGoInside() } catch (_) {}
      }
      await sleep(60000)
      say('Roz, would you tell us a story tonight? Please?')
      logEvent('story-time', 'requested a story from Roz')
    } catch (e) {
      logEvent('story-time', `story request failed: ${e.message}`)
    } finally {
      storyRequestBusy = false
    }
  })()
}

function tryStoryTimeTimeout () {
  if (storyTimeActive && storyTimeStartedAt && Date.now() - storyTimeStartedAt > STORY_TIMEOUT_MS) {
    storyTimeActive = false
    storyTimeStartedAt = 0
    logEvent('story-time', 'safety timeout — cleared')
  }
}

function startAutoSleep () {
  setInterval(() => {
    if (!bot.world) return
    tryAutoGreet()
    tryAutoSleep()
    tryReturnRecord()
    tryReturnStrayRecord()
    syncNowPlayingWithJukebox()
    tryMorningExclamation()
    tryEclipseAnnounce()
    tryFoodSafety()
    tryCoffeeAuto()
    tryStashEggs()
    tryLibraryWander()
    tryLibraryReturn()
    tryBotcastBooking()
    tryBeeFoodRun()
    tryCollectBake()
    tryRestockSupplies()
    tryMorningPlantBalls()
    tryStoryRequest()
    tryStoryTimeTimeout()
    tryWriteDiary()
    tryMusicEnded()
    tryBedtimeRecord()
  }, 5000)
}

// Auto-greet: say a greeting when another player comes within range.
// Two cooldowns: per-player (don't re-greet the same person all day) and
// global (don't say the same line twice in quick succession when multiple
// players are nearby at the same time).
let autoGreetEnabled = true
// Greeting pools live in the persona spec (functional.greet); a line is picked
// with pickLine so the same bot varies its hello.
const DEFAULT_GREET_LINES = ['Hello there!']
function getGreetText () {
  return pickLine(personaPool('greet', DEFAULT_GREET_LINES))
}
const GREET_RADIUS = 8 // blocks
const GREET_GLOBAL_COOLDOWN_MS = 60 * 1000 // don't say the greeting twice within this window
const greetHistory = new Map() // username → last greet timestamp
let lastGreetAt = 0
function tryAutoGreet () {
  if (!autoGreetEnabled) return
  if (!bot.entity) return
  if (goInsideBusy) return
  const me = bot.entity.position
  const now = Date.now()
  if (now - lastGreetAt < GREET_GLOBAL_COOLDOWN_MS) {
    // Still mark anyone in range as recently-seen so they don't get the
    // greeting the moment the global cooldown lifts.
    for (const [name, ent] of Object.entries(bot.players)) {
      if (name === bot.username || !ent.entity) continue
      if (ent.entity.position.distanceTo(me) > GREET_RADIUS) continue
      if (!greetHistory.has(name)) greetHistory.set(name, now)
    }
    return
  }
  for (const [name, ent] of Object.entries(bot.players)) {
    if (name === bot.username) continue
    if (!ent.entity) continue
    const d = ent.entity.position.distanceTo(me)
    if (d > GREET_RADIUS) continue
    if (greetHistory.has(name)) continue
    greetHistory.set(name, now)
    lastGreetAt = now
    facePlayer(name).then(() => {
      sendEmote('salute')
      say(getGreetText())
    })
    logEvent('greet', `${name} (d=${d.toFixed(1)})`)
    // Also mark everyone else currently in range as greeted, since the
    // single line covers the whole room.
    for (const [otherName, otherEnt] of Object.entries(bot.players)) {
      if (otherName === bot.username || otherName === name || !otherEnt.entity) continue
      if (otherEnt.entity.position.distanceTo(me) <= GREET_RADIUS) {
        greetHistory.set(otherName, now)
      }
    }
    break // one greet per tick
  }
}

bot.on('login', () => logEvent('login', `${bot.username} logged in`))
bot.on('spawn', () => {
  const p = bot.entity.position
  logEvent('spawn', `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`)
  bot.unequip('hand').catch(() => {})
  // A suit still on at login belongs to a bee round cut off by a restart:
  // take it off unless a round has started since. The delay lets the
  // inventory arrive first.
  setTimeout(() => {
    if (!bot.entity || bot.isSleeping || beeState.inRound || reinasState.inRound) return
    takeOffApiaristSuit().catch(e => logEvent('bees', `apiarist suit at login: ${e.message}`))
  }, 10000)
  // Nudge off the modded charge pad in the SE corner of the house — the server
  // sometimes places the bot there on reconnect and it gets stuck.
  if (Math.abs(p.x - (-266)) < 1.5 && Math.abs(p.z - 574) < 1.5 && p.y < 66) {
    logEvent('spawn', 'on charge pad — nudging to house center')
    setTimeout(() => {
      if (!bot.entity) return
      pathTo(HOUSE_CENTER, 0, 8000).catch(e => {
        logEvent('spawn', `charge-pad nudge failed: ${e.message}`)
      })
    }, 2000)
  }
})

// ── Tier-2: chat-command dispatcher ───────────────────────────────────────
// Handlers are tried in order. First match wins and suppresses the
// mentions.log fallback. Each returns true if it handled the message,
// false/undefined to let later handlers try.
let NICKNAME = process.env.MC_NICKNAME || null // resolved after login if not set
let followTarget = null // username currently being followed, or null
let followEntity = null // actual entity being trailed (player or bot ahead in chain)
let followChainPos = 0  // 0 = not following, 1 = following player directly, 2+ = following a bot
let lastChainEval = 0   // timestamp of last chain re-evaluation

// ── Persona ──────────────────────────────────────────────────────────────────
// Who this bot IS comes from .env (PERSONA=roz|protocol|unikitty|private), not
// from its nickname. The persona is fully defined by personas/<key>.json:
// systemPrompt + exemplars (for the LLM generator) and the functional line
// pools (greet, bedtime, retry, ... — scripted, deterministic, always work).
// bot.js holds no persona text. No spec file → default voice: base pools only.
const PERSONA = (process.env.PERSONA || 'default').toLowerCase()

// JSON encodes pick weights as stat expressions ("focus + snark", "charm + 10");
// compile back to the (stats) => number form pickLineEntry expects.
function compileWeightExpr (expr) {
  const terms = String(expr).split('+').map(t => t.trim()).filter(Boolean)
  return (s) => terms.reduce((sum, t) => sum + (/^\d+$/.test(t) ? Number(t) : (s[t] || 0)), 0)
}

function revivePersonaEntry (e) {
  if (typeof e === 'string') return e
  const out = { text: e.text }
  if (e.weight) out.weight = compileWeightExpr(e.weight)
  if (e.emote) out.emote = e.emote
  return out
}

function readPersonaSpec (key) {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'personas', `${key}.json`), 'utf8'))
  const functional = {}
  for (const [slot, entries] of Object.entries(raw.functional || {})) {
    functional[slot] = entries.map(revivePersonaEntry)
  }
  return { ...raw, functional }
}

let personaSpec = { key: PERSONA, name: null, systemPrompt: '', exemplars: [], functional: {} }
if (PERSONA !== 'default') {
  try {
    personaSpec = readPersonaSpec(PERSONA)
    if (Number(personaSpec.singMaxChars) > 0) personaSpec.systemPrompt += singInstruction(Number(personaSpec.singMaxChars))
    console.log(`[persona] loaded '${PERSONA}' (${personaSpec.name})`)
  } catch (e) {
    console.log(`[persona] no spec for '${PERSONA}' (${e.message}) — using default voice`)
  }
}

function botPersonaKey () { return PERSONA }

// A persona that sings ("singMaxChars" in personas/<key>.json) chooses its
// own songs: a sung line is wrapped in ♪ at both ends, and ripple reads only
// those lines in the persona's singing voice. Spoken lines are untouched; the
// cap applies to the song alone, cut at the last sentence break that fits.
const SONG_MARK_RE = /[\u266A\u266B]/
function singInstruction (max) {
  return `\n\nYou sometimes sing, when a moment truly calls for it or someone asks you to. ` +
    `A sung line is only the song, wrapped in ♪ at both ends (♪ the wheat stands gold ♪), under ${max} characters: ` +
    'one sentence, two only if both are short. Never put ♪ on a spoken line.'
}
function capSong (text) {
  const max = Number(personaSpec.singMaxChars) || 0
  if (!max || !SONG_MARK_RE.test(text)) return text
  const open = text.search(SONG_MARK_RE)
  const before = text.slice(0, open).trim()
  const rest = text.slice(open).replace(/^[\u266A\u266B\s]+/, '')
  const close = rest.search(SONG_MARK_RE)
  let song = (close < 0 ? rest : rest.slice(0, close)).trim()
  if (song.length > max) {
    let out = ''
    for (const s of song.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [song]) {
      if ((out + s).trim().length > max) break
      out += s
    }
    if (!out.trim()) { const cut = song.slice(0, max); out = cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut }
    song = out.trim()
  }
  return song ? `${before ? before + ' ' : ''}♪ ${song} ♪` : before
}

function clearControlStates () {
  ;['forward', 'back', 'left', 'right', 'jump', 'sprint'].forEach(s => bot.setControlState(s, false))
  if (PERSONA !== 'private') bot.setControlState('sneak', false)
}

const claude = require('./claude')
const { CREW_NAMES: KNOWN_BOT_NAMES, looksLikeBot } = require('./botcast-cues')
claude.init({ logFn: logEvent })

// Brain mode — how chat understanding and the bot's voice are produced:
//   local          — the bot's own small model (Ollama/oMlx) does everything.
//   remote         — chat driven externally via bot-ctl; local model classifies.
//   claude         — Claude handles spoken-to chat + actions; the local model
//                    still runs the cheap prefilter AND the ambient/idle voice.
//   claude-super   — Claude does EVERYTHING, including the ambient/idle voice
//                    and the nightly diary. The local model is never started.
//   claude-private — like claude-super, but autonomous/ambient expression is
//                    simply silent (no timer-driven API calls). Reactive-only:
//                    for boxes too small to run both a local model and the game.
const CLAUDE_MODES = new Set(['claude', 'claude-super', 'claude-private'])
const KNOWN_BRAIN_MODES = new Set(['local', 'remote', 'helm', ...CLAUDE_MODES])
let brainMode = process.argv.includes('--helm') ? 'helm' : (process.env.BRAIN_MODE || 'local').toLowerCase()
if (!KNOWN_BRAIN_MODES.has(brainMode)) {
  // A typo'd mode silently behaving as local would start the local LLM on a box that
  // can't afford it — fail loudly instead.
  logEvent('brain', `unknown BRAIN_MODE "${brainMode}" — falling back to local (known: ${[...KNOWN_BRAIN_MODES].join(', ')})`)
  brainMode = 'local'
}
if (CLAUDE_MODES.has(brainMode) && !claude.status().hasKey) {
  logEvent('brain', `BRAIN_MODE=${brainMode} but no API key found — falling back to local`)
  brainMode = 'local'
}
const CLAUDE_PREFILTER = (process.env.CLAUDE_PREFILTER || 'local').toLowerCase()

// Capability predicates (functions, so a runtime `brain` switch is honoured):
const usesClaudeBrain = () => CLAUDE_MODES.has(brainMode)                         // chat via claude.brainChat
const localOff = () => brainMode === 'claude-super' || brainMode === 'claude-private' || brainMode === 'helm'
const ambientViaClaude = () => brainMode === 'claude-super'                        // idle/ambient voice + diary via Claude

// The persona's voice generator (the local LLM). Health-checked in the background;
// when unreachable, expressive speech is silent — functional speech unaffected.
// Started lazily and only when the mode uses a local model; the no-local claude
// modes never touch it (so the box can spend its resources on the game instead).
let localInited = false
function ensureLocalInited () {
  if (localInited) return
  llm.init({ logFn: logEvent })
  localInited = true
}
if (!localOff()) ensureLocalInited()

if (brainMode === 'claude') logEvent('brain', `starting in claude mode (${claude.status().model}); prefilter=${CLAUDE_PREFILTER}`)
else if (brainMode === 'claude-super') logEvent('brain', `starting in claude-super mode (${claude.status().superModel}) — local model off, full ambient + diary via Claude`)
else if (brainMode === 'claude-private') logEvent('brain', `starting in claude-private mode (${claude.status().superModel}) — local model off, reactive only`)
else if (brainMode === 'helm') {
  // Helm intent: the operator (Claude at the terminal) *is* this bot — whichever one this
  // machine's .env names (MC_NICKNAME = what players call it, PERSONA = its voice). It reads
  // chat from bot.log and answers/asks players in game chat via `say`, first person. The
  // console is not the conversation. See .claude/skills/minecraft-bot/SKILL.md "Helm mode".
  // Auto-sleep stays on: tryAutoSleep only acts near a known SLEEP_PLACES entry in helm.
  logEvent('brain', 'starting in helm mode — operator has full control, autonomous behaviors disabled (auto-sleep: known places only)')
  bot.once('spawn', () => {
    logEvent('brain', `helm identity: you are ${NICKNAME || bot.username} (account ${bot.username}, persona ${PERSONA}) — answer to that name, speak in that voice`)
    autoGreetEnabled = false
    idleWanderEnabled = false
  })
}
else if (brainMode === 'remote') logEvent('brain', 'starting in remote mode (chat driven externally via bot-ctl)')

// Autonomous/ambient persona text (idle remarks, greet flavour, music-journal
// notes, the nightly diary). Normally the local voice; in claude-super the
// Claude brain speaks it. claude-private is EXPLICITLY silent here — not merely
// "llm happens to be uninitialized" — so a runtime brain switch into
// claude-private truly stops the local model being used for ambient speech.
function expressiveGenerate (opts) {
  if (ambientViaClaude()) {
    if (!humanPlayersOnline()) return Promise.resolve(null)
    return claude.generateLine(opts)
  }
  if (localOff()) return Promise.resolve(null) // claude-private: guaranteed ambient silence
  return llm.generateLine(opts)
}
// Multi-line persona text (bedtime story, nightly diary). `reactive` story
// requests reach Claude in ANY no-local mode; the autonomous diary follows the
// ambient rule (Claude in claude-super, silent in claude-private).
function expressiveStory (opts, { reactive = false } = {}) {
  if (CLAUDE_MODES.has(brainMode)) {
    if (!reactive && !ambientViaClaude()) return Promise.resolve(null)
    if (!humanPlayersOnline()) return Promise.resolve(null)
    return claude.generateStory(opts)
  }
  if (localOff()) return Promise.resolve(null)
  return llm.generateStory(opts)
}

// "Special circumstances" gate for musings that cost API money (claude-super):
// timer/scan-driven impulses (idle ambient, wildlife)
// NEVER call the API, and event-driven impulses muse only when a human player
// is around to hear it. Local modes are unaffected — qwen musings stay chatty.
const AMBIENT_EVENT_KINDS = new Set(['music', 'craft', 'victory', 'bedtime_suggest', 'rps', 'bot_chat', 'boat_ride', 'christmas_tree', 'eclipse'])
function humanNearby (radius = 16) {
  return nearbyPlayers(radius).some(p => !looksLikeBot(p.username))
}
function claudeAmbientAllowed (kind) {
  if (!ambientViaClaude()) return true
  return AMBIENT_EVENT_KINDS.has(kind) && humanNearby()
}

// ── Quiet hours ──────────────────────────────────────────────────────────────
// "quiet hours" spoken by any HUMAN (no addressing needed — every bot in
// earshot obeys) puts the bot in silent-working mode: fire duty, dot-code
// coordination, reflex commands, and auto-sleep all keep running, but ZERO
// LLM/API engagement happens — no chat replies, no ambient musings, no music
// notes, no diary, no fun-RPS banter. "rise and shine" unlocks. Deterministic
// regex in the chat handler (works with the API unreachable, costs nothing) —
// this is how the crew runs overnight without racking up a token bill.
// State persists across restarts: a 4am crash-relaunch comes back still quiet.
const QUIET_ON_RE = new RegExp(process.env.QUIET_ON_PHRASE || 'quiet hours', 'i')
const QUIET_OFF_RE = new RegExp(process.env.QUIET_OFF_PHRASE || 'rise and shine', 'i')
const QUIET_STATE_PATH = path.join(__dirname, 'data', 'quiet.json')
let quietMode = false
try { quietMode = !!JSON.parse(fs.readFileSync(QUIET_STATE_PATH, 'utf8')).quiet } catch {}
if (quietMode) logEvent('quiet', 'starting in quiet hours (persisted) — LLM/API engagement off')
function setQuietMode (on, via) {
  if (quietMode === on) return false
  quietMode = on
  try {
    fs.mkdirSync(path.dirname(QUIET_STATE_PATH), { recursive: true })
    fs.writeFileSync(QUIET_STATE_PATH, JSON.stringify({ quiet: on }))
  } catch (e) { logEvent('quiet', `state save failed: ${e.message}`) }
  logEvent('quiet', `${on ? 'ON' : 'OFF'} (${via})`)
  return true
}


// Shared world context for LLM-generated speech.
// Keep persona identity in personas/*.json, and keep place/world facts here.
// This gives every persona the same local map without duplicating text in each
// persona file. Missing file is fine: the bots simply run without world notes.
const WORLD_CONTEXT_PATH = path.join(__dirname, process.env.WORLD_CONTEXT_FILE || 'data/world_context.md')
let worldContext = ''
function loadWorldContext () {
  try {
    worldContext = fs.readFileSync(WORLD_CONTEXT_PATH, 'utf8')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    if (worldContext) logEvent('world-context', `loaded ${worldContext.length} chars from ${WORLD_CONTEXT_PATH}`)
  } catch (e) {
    worldContext = ''
    logEvent('world-context', `none loaded (${e.message})`)
  }
}
loadWorldContext()

// The Christmas tree in the meadow bee cross and the festive season it marks.
// The season ends after Christmas Day (local time); every festive behavior
// (the seasonal fact, the tree moment, harvest music) checks christmasSeason().
const CHRISTMAS_TREE = { x: -308, y: 63, z: 545, until: new Date(2026, 11, 26) }
function christmasSeason () { return Date.now() < CHRISTMAS_TREE.until.getTime() }

// Seasonal world facts: each joins the shared world facts in the voice context
// until its end (local time), then drops out by itself.
const SEASONAL_FACTS = [
  {
    until: CHRISTMAS_TREE.until,
    text: 'CHRISTMAS TREE\n- The tall fir at the south-west corner of the meadow bee cross by the farm, at (-308, 63, 545), is the Christmas tree for all of Oceanside until Christmas. It is a regular fir, not a silver fir, and the only tree in the meadow bee cross. It is decorated with lights and has an angel block on top. Its trunk is 23 blocks tall.',
  },
]
function seasonalWorldFacts () {
  const now = Date.now()
  return SEASONAL_FACTS.filter(f => now < f.until.getTime()).map(f => f.text).join('\n\n')
}

// Astral Sorcery's solar eclipse: every 36 world days, centred on noon (tick
// 6000), on the days where day % 36 === ECLIPSE_DAY_MOD. The bots cannot see
// the sun; they know the eclipse by counting days.
const ECLIPSE_CYCLE_DAYS = 36
const ECLIPSE_DAY_MOD = 26
function eclipseDayMod (day) { return ((day % ECLIPSE_CYCLE_DAYS) + ECLIPSE_CYCLE_DAYS) % ECLIPSE_CYCLE_DAYS }
function nextEclipseDay (day) { return day + ((ECLIPSE_DAY_MOD - eclipseDayMod(day) + ECLIPSE_CYCLE_DAYS) % ECLIPSE_CYCLE_DAYS) }
function eclipseWorldFact () {
  const day = bot.time?.day
  if (typeof day !== 'number') return ''
  const next = nextEclipseDay(day)
  const inDays = next - day
  const when = inDays === 0 ? `Today, day ${day}, is an eclipse day: the sun darkens around noon.`
    : inDays === 1 ? `The next one is tomorrow, day ${next}, at noon.`
    : `The next one is on day ${next}, in ${inDays} days, at noon.`
  return `SOLAR ECLIPSE\n- Astral Sorcery brings a solar eclipse every ${ECLIPSE_CYCLE_DAYS} days, at noon. ${when} The bots know this by counting days, not by seeing the sun.`
}

// ── Bot diary ────────────────────────────────────────────────────────────────
// Each persona keeps its own first-person diary at journal/bots/<persona>.md,
// written BY the bot (via its LLM voice) at bedtime, at most once per real (UTC) day.
// A small buffer collects notable events during the day (harvests, deaths,
// RPS matches, stories, jukebox moments); the previous entry and the tail of
// any housemate diary found on this machine are fed back into the prompt so
// entries have continuity and can reference each other. Bots on other machines
// can't read this filesystem — their diaries simply won't appear here.
const DIARY_DIR = path.join(__dirname, 'journal', 'bots')
const DIARY_PATH = path.join(DIARY_DIR, `${PERSONA}.md`)
const DIARY_MAX_EVENTS = 40
const diaryEvents = []
let lastDiaryDay = -1

function diaryNote (text) {
  if (diaryEvents.length >= DIARY_MAX_EVENTS) return
  diaryEvents.push(text)
}

function readDiaryTail (file, maxChars = 700) {
  try { return fs.readFileSync(file, 'utf8').slice(-maxChars) } catch { return '' }
}

function peerDiaryTails () {
  const out = []
  try {
    for (const f of fs.readdirSync(DIARY_DIR)) {
      if (!f.endsWith('.md') || f === `${PERSONA}.md`) continue
      const tail = readDiaryTail(path.join(DIARY_DIR, f), 400)
      if (tail) out.push(`From ${f.replace(/\.md$/, '')}'s diary:\n...${tail}`)
    }
  } catch {}
  return out.slice(0, 2)
}

function lastDiaryEntryDate () {
  try {
    const all = [...fs.readFileSync(DIARY_PATH, 'utf8').matchAll(/^## Day \d+ \((\d{4}-\d\d-\d\d)\)$/gm)]
    return all.length ? all[all.length - 1][1] : null
  } catch (_) { return null }
}
async function tryWriteDiary () {
  if (PERSONA === 'default') return
  // Quiet hours: skip BEFORE marking the day, so the first bedtime after
  // "rise and shine" writes an entry again. Overnight in-game days are ~20min
  // real time — ungated this would be dozens of API calls by morning.
  if (quietMode) return
  const day = bot.time?.day
  if (typeof day !== 'number' || day === lastDiaryDay) return
  if (!bot.isSleeping) return // write once tucked in for the night
  lastDiaryDay = day
  // At most one entry per real (UTC) day; an in-game day is ~10.6 real
  // minutes. The gate reads the diary's own last "## Day N (date)" heading,
  // so it holds across restarts. Skipped nights keep their events (capped)
  // for the next entry.
  const today = new Date().toISOString().slice(0, 10)
  if (lastDiaryEntryDate() === today) return
  const events = diaryEvents.splice(0)
  const ownTail = readDiaryTail(DIARY_PATH)
  const peers = peerDiaryTails()
  const context = buildExpressiveContext([
    `It is bedtime on day ${day}. Write tonight's diary entry — 2 to 4 short first-person sentences in your voice about how the day actually went. Be concrete; no headings, no date line. Never quote what other players said word-for-word — this is your own experience, told in your own words. Privacy rule: this diary lives in a public journal, so NEVER name specific players or housemates. When you mention another person, use a role or relationship — "a friend", "a neighbor", "a fellow farmer", "a housemate", "another bot", "someone who stopped by" — never a real name or nickname.`,
    events.length ? `What happened today:\n- ${events.join('\n- ')}` : 'Nothing much happened today — a quiet one.',
    ownTail ? `Your previous entry, for continuity:\n...${ownTail}` : null,
    peers.length ? `${peers.join('\n\n')}\n\nIf a housemate's entry touches something you experienced too, you may nod to it.` : null,
  ].filter(Boolean).join('\n\n'))
  let storyErr = null
  const entry = await expressiveStory({
    system: personaSpec.systemPrompt,
    exemplars: personaSpec.exemplars,
    context,
    lines: 4,
    maxChars: 240,
  }, { reactive: true }).catch(e => { storyErr = e; return null })
  if (!entry || !entry.length) {
    // Say which of the two it was. The old wording ("LLM unavailable or passed")
    // read as benign and hid a hard API 400 for 15 days — see the temperature
    // bug in journal/procedures/claude-brain-mode.md (2026-07-27).
    const why = storyErr
      ? `threw: ${storyErr.message}`
      : `backend returned nothing (brain=${brainMode}) — look for a [claude] voice / [llm] error just above; a bare PASS means the model declined`
    logEvent('diary', `day ${day}: no entry — ${why}`)
    return
  }
  try {
    fs.mkdirSync(DIARY_DIR, { recursive: true })
    if (!fs.existsSync(DIARY_PATH)) {
      fs.writeFileSync(DIARY_PATH,
        `---\ntype: diary\nname: ${PERSONA}-diary\n---\n\n# ${personaSpec.name || PERSONA}'s Diary\n\n` +
        'Written by the bot itself — at most one entry per real day, newest last. ' +
        'See [[../observations/_log|the session log]].\n')
    }
    fs.appendFileSync(DIARY_PATH, `\n## Day ${day} (${new Date().toISOString().slice(0, 10)})\n\n${entry.join('\n')}\n`)
    logEvent('diary', `wrote day-${day} entry (${entry.length} lines, ${events.length} events)`)
  } catch (e) {
    logEvent('diary', `write failed: ${e.message}`)
  }
}

// ── Music memory ─────────────────────────────────────────────────────────────
// Per-bot memories about the record collection: how often and when each disc
// was last heard, plus the bot's own impressions, generated by its LLM at
// listen time — this is where each bot's personal lore about the music comes
// from. State lives in journal/bots/<persona>.music.json; a readable
// "## Music" table is re-rendered into the diary between HTML-comment markers.
// "Heard" events come from playing a disc AND from other bots' "Now playing"
// chat announces, so every bot on the server accumulates its own history of
// the same six discs.
const MUSIC_MEMORY_PATH = path.join(DIARY_DIR, `${PERSONA}.music.json`)
const MUSIC_SECTION_START = '<!-- music:start -->'
const MUSIC_SECTION_END = '<!-- music:end -->'
let musicMemory = {}
try { musicMemory = JSON.parse(fs.readFileSync(MUSIC_MEMORY_PATH, 'utf8')) } catch {}

function musicMemoryFor (recordName) {
  if (!musicMemory[recordName]) {
    musicMemory[recordName] = { timesHeard: 0, lastHeardDay: null, lastHeardAt: null, notes: [] }
  }
  return musicMemory[recordName]
}

function renderMusicSection () {
  try {
    if (!fs.existsSync(DIARY_PATH)) return // rendered again on the next save once the diary exists
    const rows = Object.entries(musicMemory).map(([name, m]) => {
      const info = recordInfo(name)
      const last = m.lastHeardDay != null ? `day ${m.lastHeardDay}` : 'never'
      const note = m.notes.length ? m.notes[m.notes.length - 1] : ''
      return `| ${info.title} | ${info.color} | ${m.timesHeard} | ${last} | ${note} |`
    })
    const block = [
      MUSIC_SECTION_START,
      '## Music',
      '',
      'My own memories of the record collection (see [[../items/music-records]]).',
      '',
      '| Record | Color | Times heard | Last heard | My latest impression |',
      '|---|---|---|---|---|',
      ...rows,
      MUSIC_SECTION_END,
    ].join('\n')
    let txt = fs.readFileSync(DIARY_PATH, 'utf8')
    const start = txt.indexOf(MUSIC_SECTION_START)
    const end = txt.indexOf(MUSIC_SECTION_END)
    if (start >= 0 && end > start) {
      txt = txt.slice(0, start) + block + txt.slice(end + MUSIC_SECTION_END.length)
    } else {
      const firstDay = txt.indexOf('\n## Day ')
      if (firstDay >= 0) txt = txt.slice(0, firstDay) + '\n' + block + '\n' + txt.slice(firstDay)
      else txt = txt.trimEnd() + '\n\n' + block + '\n'
    }
    fs.writeFileSync(DIARY_PATH, txt)
  } catch (e) {
    logEvent('music', `section render failed: ${e.message}`)
  }
}

function saveMusicMemory () {
  try {
    fs.mkdirSync(DIARY_DIR, { recursive: true })
    fs.writeFileSync(MUSIC_MEMORY_PATH, JSON.stringify(musicMemory, null, 2))
  } catch (e) {
    logEvent('music', `memory save failed: ${e.message}`)
  }
  renderMusicSection()
}

function captureListeningMemory (via) {
  // Journal snapshot kept with each disc play. We deliberately do NOT record
  // *which* players were online or who queued the record — the diary is in a
  // public repo, so player handles stay out of the saved memory. The LLM is
  // separately told to generalize names when it writes prose into the journal.
  const parts = []
  if (bot.isRaining) parts.push('raining')
  parts.push(describeTimeOfDay())
  if (activeTask.name) parts.push(`during ${activeTask.name}`)
  else if (sustainState.active) parts.push('while keeping the fire')
  if (via !== 'self') parts.push('put on by someone else')
  return parts.join('; ')
}

function markRecordHeard (recordName, { via = 'self' } = {}) {
  if (!RECORD_INFO[recordName]) return
  const m = musicMemoryFor(recordName)
  m.timesHeard++
  m.lastHeardDay = bot.time?.day ?? m.lastHeardDay
  m.lastHeardAt = new Date().toISOString()
  if (!m.memories) m.memories = []
  const snap = captureListeningMemory(via)
  m.memories.push({ day: m.lastHeardDay, snap })
  if (m.memories.length > 5) m.memories.splice(0, m.memories.length - 5)
  saveMusicMemory()
  logEvent('music', `heard ${recordName} (via ${via}); times=${m.timesHeard} day=${m.lastHeardDay}`)
  // Sometimes write a private impression into the journal — a note to self,
  // never chatted. Local LLM down = no note this time; the counters still update.
  if (Math.random() < 0.6 && !quietMode && claudeAmbientAllowed('music')) {
    const info = recordInfo(recordName)
    expressiveGenerate({
      system: personaSpec.systemPrompt,
      exemplars: personaSpec.exemplars,
      context: buildExpressiveContext(`"${info.title}" (the ${info.color} disc) is playing on the jukebox${via === 'self' ? ' — you just put it on' : ' — someone else put it on'}. Write ONE short private sentence for your journal about what this song makes you feel or remember. It is a note to yourself, not chat. Privacy rule: this journal lives in a public repo — NEVER name specific players or housemates. If you mention another person, use a role ("a friend", "a neighbor", "a fellow farmer", "a housemate", "another bot") rather than a real name.`),
    }).then(line => {
      if (!line) return
      const mm = musicMemoryFor(recordName)
      mm.notes.push(line.length > 160 ? line.slice(0, 157) + '...' : line)
      if (mm.notes.length > 3) mm.notes.splice(0, mm.notes.length - 3)
      saveMusicMemory()
      logEvent('music', `impression saved for "${info.title}": ${mm.notes[mm.notes.length - 1]}`)
    }).catch(() => {})
  }
}

// ── Memory telemetry / leak guard ───────────────────────────────────────────
// The Windows crash log showed V8 running out of heap near 4 GB. This watchdog
// does two jobs: logs heap growth with useful counters, and trims our small
// bookkeeping maps so repeated GUI work cannot slowly collect stale IDs.
const MEMORY_LOG_INTERVAL_MS = Number(process.env.MEMORY_LOG_INTERVAL_MS || 60_000)
const MEMORY_WARN_HEAP_MB = Number(process.env.MEMORY_WARN_HEAP_MB || 2500)
let memoryWatchdogTimer = null

function mb (n) { return Math.round(n / 1024 / 1024) }

function collectionSize (obj) {
  if (!obj) return 0
  if (obj instanceof Map || obj instanceof Set) return obj.size
  if (Array.isArray(obj)) return obj.length
  if (typeof obj === 'object') return Object.keys(obj).length
  return 0
}

function worldColumnCount () {
  const cols = bot.world && bot.world.columns
  return collectionSize(cols)
}

function memoryStatus () {
  pruneRecentChatPhrases()
  pruneRealOpenWindowIds()
  fireCrewExpire()
  const m = process.memoryUsage()
  return {
    heap_used_mb: mb(m.heapUsed),
    heap_total_mb: mb(m.heapTotal),
    rss_mb: mb(m.rss),
    external_mb: mb(m.external),
    world_columns: worldColumnCount(),
    entities: collectionSize(bot.entities),
    players: collectionSize(bot.players),
    real_window_ids: collectionSize(realOpenWindowIds),
    recent_chat_phrases: collectionSize(recentChatPhrases),
    recent_chat: collectionSize(recentChat),
    nicknames: collectionSize(nicknameMap),
    greet_history: collectionSize(greetHistory),
    fire_crew: collectionSize(fireCrew),
    unknown_entity_tracks: collectionSize(unknownEntityTracks),
    wildlife_commented: collectionSize(wildlifeCommentedAt),
  }
}

// Server tick rate between memory logs: world age (ticks) over wall-clock time.
// World processes (smelting, hoppers, bee aging) run on ticks, so a lifespan
// measured in minutes only means something next to the TPS it was measured at
// (2026-10-06: apiary queens timed ≤15.8 min at 19.97 TPS vs ~16.4 the day before,
// with no TPS on record). Night skips change timeOfDay, not age, so they don't skew it.
let tpsSample = null
function measureTps () {
  const age = Number(bot.time?.age)
  const now = Date.now()
  if (!Number.isFinite(age) || age <= 0) return null
  const prev = tpsSample
  tpsSample = { age, at: now }
  if (!prev || now - prev.at < 5000 || age < prev.age) return null
  return (age - prev.age) / ((now - prev.at) / 1000)
}

function logMemoryStatus (reason = 'periodic') {
  const s = memoryStatus()
  const tps = measureTps()
  logEvent('memory', `${reason} heap=${s.heap_used_mb}/${s.heap_total_mb}MB rss=${s.rss_mb}MB ext=${s.external_mb}MB worldCols=${s.world_columns} entities=${s.entities} windows=${s.real_window_ids} chatPhrases=${s.recent_chat_phrases} wildlife=${s.unknown_entity_tracks}/${s.wildlife_commented} tps=${tps == null ? 'n/a' : tps.toFixed(2)}`)
  if (s.heap_used_mb >= MEMORY_WARN_HEAP_MB) {
    logEvent('memory-warn', `heap above ${MEMORY_WARN_HEAP_MB}MB; consider restarting this bot process before V8 reaches its heap limit`)
  }
  return s
}

function startMemoryWatchdog () {
  if (memoryWatchdogTimer) return
  memoryWatchdogTimer = setInterval(() => { try { logMemoryStatus() } catch (e) { logEvent('memory', `watchdog error: ${e.message}`) } }, MEMORY_LOG_INTERVAL_MS)
  logMemoryStatus('startup')
}

// Persona's own pool for a slot, or the shared fallback when absent.
function personaPool (slot, fallbackPool) {
  const pool = personaSpec.functional[slot]
  return (pool && pool.length) ? pool : fallbackPool
}

// Persona-tagged pool filtering (used by JOKES): tagged entries are exclusive
// to the matching persona; untagged entries are available to all bots.
const PERSONA_TAGS = new Set(['protocol', 'roz', 'unikitty', 'private'])
function personaBiasForTags (tags = []) {
  const persona = botPersonaKey()
  if (!Array.isArray(tags) || !tags.length) return 1
  const hasPersonaTag = tags.some(t => PERSONA_TAGS.has(t))
  if (!hasPersonaTag) return 1
  if (tags.includes(persona)) return 1
  return 0
}

// Shared base pool extended with this persona's additions from its spec file.
function withPersonaSlot (basePool, slot) {
  const extra = personaSpec.functional[slot]
  if (!extra || !extra.length) return basePool
  return extra
}

function posStr (p) { return `${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}` }

// ── Entity awareness helpers ────────────────────────────────────────────────

function nearbyPlayers (radius = 3) {
  if (!bot.entity) return []
  const me = bot.entity.position
  return Object.values(bot.players)
    .filter(p => p.username !== bot.username && p.entity && p.entity.position.distanceTo(me) <= radius)
    .map(p => ({ username: p.username, entity: p.entity, dist: p.entity.position.distanceTo(me) }))
    .sort((a, b) => a.dist - b.dist)
}

function isPositionOccupied (pos, excludeUsername = null) {
  for (const [name, p] of Object.entries(bot.players)) {
    if (name === bot.username || name === excludeUsername || !p.entity) continue
    if (p.entity.position.distanceTo(pos) < 1.0) return name
  }
  return null
}

function evaluateFollowChain (targetUsername) {
  const targetEntity = findPlayerEntity(targetUsername)
  if (!targetEntity) return { entity: null, chainPos: 0 }
  const targetPos = targetEntity.position
  const botsInChain = []
  for (const [name, p] of Object.entries(bot.players)) {
    if (name === bot.username || name === targetUsername || !p.entity) continue
    const dist = p.entity.position.distanceTo(targetPos)
    if (dist <= 8) botsInChain.push({ username: name, entity: p.entity, dist })
  }
  botsInChain.sort((a, b) => a.dist - b.dist || a.username.localeCompare(b.username))
  const myDist = bot.entity.position.distanceTo(targetPos)
  let chainPos = 1
  for (const b of botsInChain) {
    if (b.dist < myDist || (Math.abs(b.dist - myDist) < 0.5 && b.username < bot.username)) {
      chainPos++
    }
  }
  if (chainPos === 1) return { entity: targetEntity, chainPos: 1 }
  const ahead = botsInChain[chainPos - 2]
  return { entity: ahead?.entity || targetEntity, chainPos }
}

// ── Harvest + replant (codifies places.md) ───────────────────────────────
// Harvests wheat (optionally filtered to north/south half), then replants
// seeds on the same farmland set, then deposits wheat into the kitchen chest.
// Safety-first: refuses at night, tracks deaths and HP
// mid-operation, and breaks off cleanly if anything goes wrong.
const HARVEST_WAYPOINTS = {
  field_east_approach: { x: -278, y: 64, z: 567 },
  field_center:        { x: -283, y: 64, z: 562 },
  north_field_center:  { x: -283, y: 64, z: 554 },
  chest_approach:      { x: -267, y: 65, z: 570 },
  kitchen_chest:       { x: -266, y: 67, z: 569 },
  // Potato patch south of the main field, near the pond. The patch was a
  // 2-wide×2-deep (4 tiles) plus a marker row the user planted for
  // orientation; bounds covers the full known cultivated area.
  potato_approach:     { x: -284, y: 63, z: 577 },
  potato_center:       { x: -285, y: 63, z: 578 },
  furnace:             { x: -265, y: 65, z: 571 },
}
const POTATO_BOUNDS = { xMin: -287, xMax: -280, zMin: 576, zMax: 592, y: 63 }
const POTATO_SWEEP_POINTS = [
  { x: -284, y: 63, z: 578 }, { x: -286, y: 63, z: 578 },
  { x: -284, y: 63, z: 579 }, { x: -286, y: 63, z: 579 },
  { x: -287, y: 63, z: 577 }, { x: -286, y: 63, z: 577 },
  { x: -281, y: 63, z: 582 }, { x: -281, y: 63, z: 586 },
  { x: -283, y: 63, z: 584 },
]
const FIELD_BOUNDS = { xMin: -287, xMax: -279, zMin: 559, zMax: 565 }
const NORTH_FIELD_BOUNDS = { xMin: -287, xMax: -279, zMin: 551, zMax: 557 }
const HOSTILE_NAMES = new Set([
  'zombie', 'zombie_villager', 'husk', 'drowned',
  'skeleton', 'stray', 'wither_skeleton',
  'creeper', 'spider', 'cave_spider',
  'witch', 'enderman', 'slime', 'magma_cube', 'phantom',
  'blaze', 'ghast', 'silverfish', 'endermite',
  'guardian', 'elder_guardian', 'shulker', 'vex',
  'evoker', 'vindicator', 'pillager', 'ravager',
  'wither', 'hoglin', 'zoglin', 'piglin_brute', 'warden',
  'blizz', 'blitz', 'basalz',
])

const MODDED_HOSTILE_TYPES = [
  'thermalfoundation:blizz',
  'thermalfoundation:blitz',
  'thermalfoundation:basalz',
  'thaumcraft:wisp', // Wispy bees spawn these near their hives
]

const JOKES = [
  { setup: 'Why did the bicycle fall over?', punchline: 'Because it was two-tired.' },
  { setup: 'What do you call a pile of cats?', punchline: 'A meow-ntain.' },
  { setup: 'How many tickles does it take to tickle an octopus?', punchline: 'Ten tickles.' },
  { setup: 'What do you call a fake noodle?', punchline: 'An impasta.' },
  { setup: 'Why don\'t scientists trust atoms?', punchline: 'Because they make up everything.' },
  { setup: 'What do you call a bear with no teeth?', punchline: 'A gummy bear.' },
  { setup: 'Why can\'t you hear a pterodactyl going to the bathroom?', punchline: 'Because the p is silent.' },
  { setup: 'What did the ocean say to the beach?', punchline: 'Nothing, it just waved.' },
  { setup: 'Why do cows wear bells?', punchline: 'Because their horns don\'t work.' },
  { setup: 'What do you call a sleeping dinosaur?', punchline: 'A dino-snore.' },
  { setup: 'Why did the scarecrow win an award?', punchline: 'Because he was outstanding in his field.', requiresWheatField: true },
  { setup: 'What do you call a dog that does magic?', punchline: 'A Labracadabrador.' },
  { setup: 'Why don\'t eggs tell jokes?', punchline: 'They\'d crack each other up.' },
  { setup: 'What did one wall say to the other?', punchline: 'I\'ll meet you at the corner.' },
  { setup: 'Why did the math book look so sad?', punchline: 'Because it had too many problems.' },
  { setup: 'What do you call cheese that isn\'t yours?', punchline: 'Nacho cheese.' },
  { setup: 'Why couldn\'t the pony sing?', punchline: 'Because she was a little horse.' },
  { setup: 'What do you call a fish without eyes?', punchline: 'A fsh.' },
  { setup: 'Why did the golfer bring two pairs of pants?', punchline: 'In case he got a hole in one.' },
  { setup: 'What do you call a boomerang that doesn\'t come back?', punchline: 'A stick.' },
  { setup: 'Why did the protocol bot count the sheep twice?', punchline: 'Because once felt statistically reckless.', tags: ['protocol'] },
  { setup: 'Why did the cautious robot bring a clipboard to the pasture?', punchline: 'For the sheep-adjacent hazard assessment.', tags: ['protocol'] },
  { setup: 'Why did the robot check on the sheep?', punchline: 'Because care is a protocol with muddy boots.', tags: ['roz'] },
  { setup: 'What did the farm robot say to the squirrel?', punchline: 'Tiny creature detected. Respectful distance maintained.', tags: ['roz'] },
  { setup: 'Know what I heard?', mid: '/me listens intently', punchline: 'sheep' },
]

let pendingJoke = null
let pendingJokeTimer = null

// Words too generic to count as "guessing the punchline" on their own.
const PUNCHLINE_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'because', 'it', 'was', 'is', 'be', 'he', 'she',
  'his', 'her', 'they', 'their', 'there', 'you', 'your', 'i', 'me', 'my',
  'of', 'in', 'to', 'at', 'that', 'this', 'just', 'no', 'one', 'had', 'has',
  'got', 'get', 'for', 'with', 'case', 'say', 'said', 'nothing', 'each',
  'other', 'up', 'out', 'dont', 'don',
])

// Did this chat line give away the pending joke's punchline? Matches a full
// quote (spacing/punctuation-insensitive) or a short blurt containing every
// distinctive word of the punchline ("gummy bear", "two tired", "fsh").
function punchlineGuessed (message, joke) {
  if (!joke || !joke.punchline) return false
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
  const squash = s => s.replace(/ /g, '')
  const msg = norm(message)
  const punch = norm(joke.punchline)
  if (!msg || !punch) return false
  if (msg.includes(punch) || squash(msg).includes(squash(punch))) return true
  const sig = punch.split(' ').filter(w => w.length > 2 && !PUNCHLINE_STOPWORDS.has(w))
  if (!sig.length || msg.split(' ').length > 10) return false
  const msgWords = new Set(msg.split(' '))
  const msgSquashed = squash(msg)
  return sig.every(w => msgWords.has(w) || msgSquashed.includes(w))
}

const JOKE_CONCEDE_LINES = [
  'HA! You got it. Everyone knows my material.',
  'Yep, that\'s the one. This crowd is too quick for me.',
  'Exactly. I can\'t get anything past you.',
  'Correct! The classics travel fast around here.',
  'That\'s it. I clearly need fresher jokes.',
]

// The room beat us to the punchline — applaud the guesser instead of
// delivering the same line they just said.
function concedePunchline () {
  const joke = pendingJoke
  pendingJoke = null
  if (pendingJokeTimer) { clearTimeout(pendingJokeTimer); pendingJokeTimer = null }
  if (!joke) return
  sendEmote('clap')
  say(pickAvoidingRecentPhrase(JOKE_CONCEDE_LINES))
}

function sendEmote (name) {
  const nameBytes = Buffer.from(name, 'utf8')
  const data = Buffer.concat([Buffer.from([0x10]), Buffer.from([nameBytes.length & 0x7F]), nameBytes])
  client.write('custom_payload', { channel: 'autoreglib', data })
}

function deliverPunchline () {
  const joke = pendingJoke
  pendingJoke = null
  if (pendingJokeTimer) { clearTimeout(pendingJokeTimer); pendingJokeTimer = null }
  if (!joke) return
  if (joke.mid) {
    say(joke.mid)
    setTimeout(() => { sendEmote('clap'); say(joke.punchline) }, 2500)
  } else {
    sendEmote('clap')
    say(joke.punchline)
  }
}

let goInsideBusy = false

let abortGen = 0
class AbortError extends Error {
  constructor () { super('aborted'); this.name = 'AbortError' }
}
function checkAbort (myGen) { if (abortGen !== myGen) throw new AbortError() }
// For a .catch() on a walk that may fail without ending the job: a stop
// (AbortError) still ends it.
function rethrowAbort (e) { if (e instanceof AbortError) throw e; return false }

function sleep (ms) { return new Promise(r => setTimeout(r, ms)) }

// ── Unified task system ──────────────────────────────────────────────────
// Every long-running operation (harvest, bake, deposit) registers here.
// Command dispatch checks activeTask before starting new work and returns
// a conflict error when the bot is already busy. Auto-behaviors and idle
// wander also check it.
//
// Bedtime-aware tasks call yieldToBedtime() at their natural checkpoints.
// Instead of refusing work ("too late in the day"), the bot starts, yields
// to sleep when bedtime arrives, then resumes in the morning.

const activeTask = {
  name: null,
  detail: null,
  startedAt: null,
  sleeping: false,
}

// Idle wander checks idleWanderBusy() only at the top, so anything that needs
// the motors mid-wander preempts it: one abortGen bump ends the wander's
// pathTo / walk / go-inside at their next check. Callers capture their own gen
// AFTER this (beginTask does), so the bump never hits the newcomer.
let idleWanderInFlight = false
function preemptIdleWander (by) {
  if (!idleWanderInFlight) return
  abortGen++
  logEvent('idle-wander', `preempted by ${by} — wander stands down`)
}

function startTask (name, detail) {
  if (activeTask.name) {
    return { allowed: false, current: activeTask.name, detail: activeTask.detail }
  }
  preemptIdleWander(`task ${name}`)
  activeTask.name = name
  activeTask.detail = detail || null
  activeTask.startedAt = Date.now()
  activeTask.sleeping = false
  logEvent('task', `started: ${name}${detail ? ` (${detail})` : ''}`)
  return { allowed: true }
}

function endTask (expectedName) {
  if (activeTask.name === expectedName) {
    logEvent('task', `ended: ${expectedName}`)
    activeTask.name = null
    activeTask.detail = null
    activeTask.startedAt = null
    activeTask.sleeping = false
  }
}

function taskBusy () {
  return activeTask.name !== null && !activeTask.sleeping
}

// One entry point for long-running work. Registers the task and captures the
// abort generation and death count at its start. end() clears *this* task only,
// so a task that was stopped and replaced can't clear its successor.
// busyLine: chat line (or fn of the current task name) said when refused.
const BUSY_LINE = (current) => `Busy with ${current} — one thing at a time.`

// A new order from a person replaces the task in hand: asking for something
// else already means "stop what you are doing", so the current task is put
// down here rather than the bot asking to be told to stop. A voyage is the
// exception: dropped at sea it leaves her in a boat. Resolves to null when
// the way is clear, or to a line to say when it is not.
const ORDER_KEEPS_TASKS = new Set(['voyage'])
async function yieldTaskForOrder (order) {
  if (!taskBusy()) return null
  const current = activeTask.name
  if (ORDER_KEEPS_TASKS.has(current)) return `I am on the water just now. Ask me again when I land.`
  logEvent('task', `${current} put down for a new order: ${order}`)
  abortGen++
  bot.pathfinder.setGoal(null)
  clearControlStates()
  const until = Date.now() + 8000
  while (taskBusy() && Date.now() < until) await sleep(100)
  return taskBusy() ? `I could not put down ${String(current).replace(/_/g, ' ')}. Say stop, then ask again.` : null
}
function beginTask (name, detail = null, { busyLine = null } = {}) {
  const gate = startTask(name, detail)
  if (!gate.allowed) {
    if (busyLine) say(typeof busyLine === 'function' ? busyLine(gate.current) : busyLine)
    return {
      allowed: false, current: gate.current, detail: gate.detail,
      busyReply: { ok: false, error: 'busy', task: gate.current, detail: gate.detail },
    }
  }
  const task = {
    allowed: true, name, myGen: abortGen, startDeaths: deathCount,
    died: () => deathCount > task.startDeaths,
    end: () => endTask(name),
  }
  return task
}

function taskStatus () {
  if (!activeTask.name) return { busy: false }
  return {
    busy: !activeTask.sleeping,
    task: activeTask.name,
    detail: activeTask.detail,
    sleeping: activeTask.sleeping,
    elapsed_ms: Date.now() - activeTask.startedAt,
  }
}

const BEDTIME_YIELD_LINES = [
  { text: "Getting late — heading in for the night. I'll pick back up in the morning.", weight: (s) => s.patience + s.charm },
  { text: "Bedtime. I'll finish the rest come morning.",                                 weight: (s) => s.patience + 5 },
  { text: "Sun's going down — calling it a night. More tomorrow.",                       weight: (s) => s.curiosity + s.patience },
  { text: "Time to head in. I'll be back out at first light.",                           weight: (s) => s.charm + s.focus },
]

const MORNING_RESUME_LINES = [
  { text: 'Morning! Back to it.',                    weight: (s) => s.charm + s.focus },
  { text: 'New day. Picking up where I left off.',   weight: (s) => s.focus + 5 },
  { text: "Sun's up — heading back out.",            weight: (s) => s.curiosity + s.charm },
  { text: "Good morning. Let's finish this.",        weight: (s) => s.focus + s.charm },
]

function waitForMorning () {
  return new Promise(resolve => {
    function check () {
      const t = bot.time || {}
      if (!bot.isSleeping && t.isDay && (t.timeOfDay ?? 0) < 11500) {
        resolve()
        return
      }
      setTimeout(check, 2000)
    }
    check()
  })
}

async function yieldToBedtime (myGen) {
  // Wait for story time to finish before heading to bed
  if (storyTimeActive) {
    logEvent('task', `${activeTask.name} bedtime yield deferred — story in progress`)
    while (storyTimeActive) await sleep(2000)
  }
  activeTask.sleeping = true
  if (banalPlatitudesOk()) say(pickLine(withPersonaSlot(BEDTIME_YIELD_LINES, 'bedtimeYield')))
  logEvent('task', `${activeTask.name} yielding to bedtime`)

  if (!insideHouse()) {
    // If far from the house (e.g. potato patch), pathfind closer first so
    // runGoInside's manual walk fallback can reach the door.
    const me = bot.entity.position
    const nearDoor = HARVEST_WAYPOINTS.field_east_approach
    const dist = Math.hypot(me.x - nearDoor.x, me.z - nearDoor.z)
    if (dist > 8) {
      try { await pathTo(nearDoor, 2, 15000) } catch (e) {
        logEvent('task', `bedtime yield pre-pathfind failed: ${e.message}`)
      }
    }
    try { await runGoInside() } catch (e) {
      logEvent('task', `bedtime yield go-inside failed: ${e.message}`)
      activeTask.sleeping = false
      throw e
    }
  }

  // Auto-sleep interval handles bed activation; just wait for it.
  for (let i = 0; i < 120; i++) {
    if (bot.isSleeping) break
    await sleep(2000)
    if (myGen !== undefined) checkAbort(myGen)
    if (i > 0 && i % 8 === 0 && autoSleepEnabled && isBedtime() && insideHouse() && !autoSleepBusy) {
      tryAutoSleep().catch(() => {})
    }
  }

  await waitForMorning()
  logEvent('task', `${activeTask.name} morning reached, checking abort (myGen=${myGen} abortGen=${abortGen})`)
  if (myGen !== undefined) checkAbort(myGen)

  activeTask.sleeping = false
  if (banalPlatitudesOk()) say(pickLine(withPersonaSlot(MORNING_RESUME_LINES, 'morningResume')))
  logEvent('task', `${activeTask.name} resuming after sleep (inside=${insideHouse()})`)

  if (insideHouse()) {
    logEvent('task', `${activeTask.name} going outside to resume`)
    // Task names ('harvest_potatoes_rc') read badly in the go-outside line.
    const resumeActivity = activeTask.detail ||
      (/potato/.test(activeTask.name) ? 'potatoes' : /wheat|harvest/.test(activeTask.name) ? 'wheat' : undefined)
    await runGoOutside(resumeActivity)
    logEvent('task', `${activeTask.name} outside, resuming harvest loop`)
  }
}

const POTATO_ASK_LINES = [
  "Should I cook these little potato-o-o's or what?",
  "Got a bunch of taters — bake 'em or stash 'em?",
  "These potatoes aren't gonna cook themselves. Furnace or chest?",
  "Potatoes secured. Want me to fire up the furnace or just put them away?",
  "Spuds acquired. Bake or stash?",
  "What's the plan for these bad boys — furnace or chest?",
]
// Hopper inside the house (vanilla container). Wheat always goes here after a harvest.
// Seeds always get crafted into plant balls, which also go to the hopper.
// See journal/places/house-hopper.
const HOPPER = { x: -266, y: 65, z: 573 }

function waitForChatReply (testFn, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { bot.removeListener('chat', handler); resolve(null) }, timeoutMs)
    function handler (username, message) {
      if (username === bot.username || (nickRe && nickRe.test(username))) return
      const result = testFn(username, message)
      if (result !== undefined) {
        clearTimeout(timer)
        bot.removeListener('chat', handler)
        resolve(result)
      }
    }
    bot.on('chat', handler)
  })
}

// mineflayer's unequip('hand') tosses the held stack on the ground when the
// pack has no empty slot (equipEmpty → tossStack): 61 birch saplings dropped
// at the far birch on 2026-10-23. With a full pack, keep holding it instead.
async function clearHand () {
  if (!bot.heldItem || bot.inventory.firstEmptyInventorySlot() == null) return
  try { await bot.unequip('hand') } catch (_) {}
}

const TRASH_ITEMS = new Set(['poisonous_potato', 'rotten_flesh', 'gunpowder'])
const isTrash = (it) => !!it && TRASH_ITEMS.has(it.name)
// Forestry drones report name 'unknown'; tell them by item type. Extra drones
// are not trash: the bee keeper gathers them into one pack slot and drops the
// stack only when it fills (see tendApiary).
const BEE_DRONE_TYPE = 4971
const BEE_COMB_TYPE = 4986 // the usual hive output; not a bee
// Forestry apiarist suit pieces, by item type, and the armor slot each one goes
// in. They report name 'unknown' too. A bot puts on any piece it carries at the
// start of a bee round and takes the suit off again when the round ends. The
// stash routines never put the pieces away.
const APIARIST_SUIT = { 4987: 'head', 4988: 'torso', 4989: 'legs', 4990: 'feet' }
const isApiaristPiece = (it) => !!it && Object.prototype.hasOwnProperty.call(APIARIST_SUIT, it.type)
async function wearApiaristSuit () {
  const worn = []
  for (const it of bot.inventory.items().filter(isApiaristPiece)) {
    const dest = APIARIST_SUIT[it.type]
    // The server sometimes drops the first armor click; one retry covers it.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { await bot.equip(it, dest); worn.push(dest); break } catch (e) {
        if (attempt === 2) logEvent('bees', `could not put on the apiarist ${dest} piece: ${e.message}`)
        else await sleep(1500)
      }
    }
  }
  if (worn.length) logEvent('bees', `put on apiarist suit: ${worn.join(', ')}`)
  return worn
}
const ARMOR_SLOT = { head: 5, torso: 6, legs: 7, feet: 8 }
async function takeOffApiaristSuit () {
  const off = []
  for (const [dest, slot] of Object.entries(ARMOR_SLOT)) {
    if (!isApiaristPiece(bot.inventory.slots[slot])) continue
    // mineflayer's unequip drops the piece on the ground when the pack has no
    // empty slot. A piece with nowhere to go stays worn.
    if (bot.inventory.emptySlotCount() === 0) {
      logEvent('bees', `pack is full: leaving the apiarist ${dest} piece on`)
      continue
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { await bot.unequip(dest); off.push(dest); break } catch (e) {
        if (attempt === 2) logEvent('bees', `could not take off the apiarist ${dest} piece: ${e.message}`)
        else await sleep(1500)
      }
    }
  }
  if (off.length) logEvent('bees', `took off apiarist suit: ${off.join(', ')}`)
  return off
}
// Where the extra drones live, as a hive-window slot: hive windows list the
// pack first (0–26 main, 27–35 hotbar), so 26 is the last main-pack slot
// (player-window slot 35), clear of the hotbar food.
const BEE_DRONE_PACK_SLOT = 26

// Items with their own deposit/craft routines — everything else that's not
// 'unknown' and not trash is "junk" and can be stashed via stash_junk.
const ROUTINE_ITEMS = new Set([
  'wheat', 'wheat_seeds', 'bread', 'baked_potato', 'potato',
  'shears', 'iron_ingot', 'iron_ore',
])
// Trash is thrown at the discard spot for wherever the bot is, then she walks
// away before the pickup delay runs out (dropped at her feet, she picks it
// straight back up). At the farm, and anywhere within HOME_RADIUS of it, that
// is the coffee-seed spot at the potato patch edge; at the bee cove (cabin,
// cross and dock) it is behind the bee cabin. Anywhere else the trash stays in
// the pack until the next visit to one of the two.
async function discardTrash () {
  const trash = () => bot.inventory.items().filter(isTrash)
  if (!trash().length) return { ok: true, skipped: 'no trash' }
  if (atBeeCove()) {
    if (insideBeeCabin()) await beeCabinExit()
    if (insideBeeCabin()) return { ok: false, error: `could not leave the bee cabin (${posStr(bot.entity.position)})` }
    return throwBehindCabin('trash', trash)
  }
  if (distanceFromHome() <= HOME_RADIUS) return throwAtFarmDiscard(trash)
  logEvent('trash', `kept ${trash().reduce((n, i) => n + i.count, 0)} trash: no discard spot here`)
  return { ok: true, skipped: 'no discard spot here; kept for the next farm or bee cabin visit' }
}
// Throw east from the coffee-seed spot, then walk west to the coffee stand,
// clear of where the stacks land.
async function throwAtFarmDiscard (pick) {
  const startDeaths = deathCount
  try {
    if (insideHouse()) {
      await runGoOutside('the discard spot')
      if (deathCount > startDeaths) throw new Error('died leaving the house')
    }
    await pathTo(COFFEE_DISCARD, 1, 12000)
    const p = bot.entity.position
    if (Math.hypot(p.x - COFFEE_DISCARD.x - 0.5, p.z - COFFEE_DISCARD.z - 0.5) > 2.5) throw new Error(`did not reach the discard spot (${posStr(p)})`)
    await bot.look(-Math.PI / 2, 0, true)
    await sleep(250)
    let n = 0
    for (const it of pick()) {
      try { await bot.tossStack(it); n += it.count; logEvent('trash', `threw ${it.count}× ${it.name} at the farm discard spot`) }
      catch (e) { logEvent('trash', `toss fail ${it.name}: ${e.message}`) }
    }
    await pathTo(COFFEE_STAND, 0, 6000)
    if (deathCount > startDeaths) throw new Error('died at the discard spot')
    return { ok: true, dumped: n }
  } catch (e) {
    logEvent('trash', `farm discard stopped: ${e.message}`)
    return { ok: false, error: e.message }
  }
}

// ── Containers: one way to open, use and close ─────────────────────────────
// Every chest, furnace and hopper visit can go through withContainer(): it
// checks the block is really there, opens the right kind of window, and always
// closes it, even when a click throws halfway through. A window left open
// by an exception used to confuse the next open (stale slots, wrong window id).
// "Server rejected transaction" is routine on this modded server and the item
// usually moves anyway; benignClick() logs it and carries on.
const BENIGN_REJECT = /rejected transaction/i
function blockAtPos (p) { return bot.blockAt(new Vec3(p.x, p.y, p.z)) }
// target: a Block, or {x,y,z}. expect: optional regex the block name must match.
async function openContainerAt (target, { furnace = false, expect = null, label = null } = {}) {
  const b = target && typeof target.getProperties === 'function' ? target : blockAtPos(target)
  const where = label || (target && target.position ? posStr(target.position) : posStr(target))
  if (!b) throw new Error(`container not loaded at ${where}`)
  if (expect && !expect.test(b.name)) throw new Error(`no ${expect.source} at ${where} (found "${b.name}")`)
  return furnace ? bot.openFurnace(b) : bot.openContainer(b)
}
async function withContainer (target, fn, opts = {}) {
  const win = await openContainerAt(target, opts)
  if (opts.label) win.heathLabel = opts.label
  try { return await fn(win) } finally {
    try { await emptyCursor(win) } catch (_) {}
    try { heathRecordContainer(target, win, opts.label) } catch (e) { logEvent('heath', `container record failed: ${e.message}`) }
    try { win.close() } catch (_) {}
  }
}
// Closing a window drops whatever is on the cursor at Roz's feet. A rejected
// click can leave a stack there: charcoal blocks were found on the bee cabin
// floor after stowColumn rejections (2026-10-13). Put it down in an empty slot
// (pack first, then the container) before closing.
async function emptyCursor (win) {
  for (let tries = 0; tries < 3 && win.selectedItem; tries++) {
    let empty = -1
    for (let s = win.inventoryStart; s < win.inventoryEnd && empty < 0; s++) if (!win.slots[s]) empty = s
    for (let s = 0; s < win.inventoryStart && empty < 0; s++) if (!win.slots[s]) empty = s
    if (empty < 0) { logEvent('container', `cursor holds ${win.selectedItem.count}x ${win.selectedItem.name || win.selectedItem.type} and no empty slot: it will drop`); return }
    logEvent('container', `cursor held ${win.selectedItem.count}x ${win.selectedItem.name || win.selectedItem.type} before close: putting it in slot ${empty}`)
    await bot.clickWindow(empty, 0, 0)
    await sleep(250)
  }
}
// The container part of a window (everything before the 36 player slots).
function containerSlots (win) { return win.slots.slice(0, win.slots.length - 36) }
// Open, copy the container slots, close. For "what is in there?" checks.
async function peekContainer (target, opts = {}) {
  return withContainer(target, async (win) => containerSlots(win), opts)
}
async function benignClick (tag, label, fn) {
  try { await fn(); return true } catch (e) {
    if (!BENIGN_REJECT.test(e.message)) throw e
    logEvent(tag, `${label}: server rejected the click — carrying on`)
    await sleep(400)
    return false
  }
}

// `type` narrows a nameless modded item ('unknown') to one item id.
function countOnHand (name, type = null) {
  const match = i => i.name === name && (type == null || i.type === type)
  const win = bot.currentWindow
  if (win) {
    return win.items()
      .filter(i => match(i) && i.slot >= win.inventoryStart)
      .reduce((s, i) => s + i.count, 0)
  }
  return bot.inventory.items()
    .filter(match)
    .reduce((s, i) => s + i.count, 0)
}

// Robust deposit into a container via server-side quick-move (shift-click,
// mode 1). Built for the kitchen hopper, which drains continuously into the
// bio-fuel machine: its slot contents shift between a client-side read and the
// click, so mineflayer's window.deposit() — pick a stack onto the cursor, then
// click a slot it computed locally — gets its transaction rejected by the
// server and throws 'destination full'. Quick-move hands placement to the
// server in one atomic click. We retry with a fresh window each round and
// verify by inventory delta, so a draining intake can't cause silent loss.
// Success means the item left the bot's inventory — not where it landed.
//
// Returns { deposited, remaining, rounds, backedUp }. `backedUp` is true when
// the container stopped accepting items with more than `keep` still on hand
// (machine off, or genuinely full) — the caller should surface that.
async function depositQuickMove (itemName, target, { keep = 0, maxRounds = 8, settleMs = 150, bail = null, maxStalls = 3, stallDelayMs = 500, type = null } = {}) {
  const startCount = countOnHand(itemName, type)
  if (startCount <= keep) return { deposited: 0, remaining: startCount, rounds: 0, backedUp: false }

  let rounds = 0
  let stalled = 0
  while (countOnHand(itemName, type) > keep && rounds < maxRounds) {
    if (bail && bail()) {
      logEvent('deposit-qm', `bailing (${itemName}) after ${rounds} rounds — external interrupt`)
      break
    }
    rounds++
    const block = bot.blockAt(new Vec3(target.x, target.y, target.z))
    if (!block) throw new Error(`deposit target not loaded at ${target.x},${target.y},${target.z}`)
    let win
    try {
      win = await bot.openContainer(block)
    } catch (e) {
      logEvent('deposit-qm', `open fail (${itemName}) round ${rounds}: ${e.message}`)
      await sleep(300)
      continue
    }
    const before = countOnHand(itemName, type)
    try {
      // Re-query the window each click — quick-move shifts slots underneath us.
      let guard = 0
      while (countOnHand(itemName, type) > keep && guard < 64) {
        guard++
        const stack = win.items().find(i => i.name === itemName && (type == null || i.type === type) && i.slot >= win.inventoryStart)
        if (!stack) break
        if (countOnHand(itemName, type) - stack.count >= keep) {
          // Whole-stack quick-move won't dip below keep — use it.
          try {
            await bot.clickWindow(stack.slot, 0, 1) // mode 1 = quick-move
          } catch (e) {
            logEvent('deposit-qm', `quick-move rejected (${itemName}) round ${rounds}: ${e.message}`)
            break
          }
        } else {
          // Stack is larger than we want to move — split manually.
          // Pick up stack, right-click to put back `keep` items one at a time,
          // then place the remainder into an empty container slot.
          const toKeep = keep - (countOnHand(itemName, type) - stack.count)
          try {
            await bot.clickWindow(stack.slot, 0, 0) // pick up whole stack
            for (let k = 0; k < toKeep; k++) {
              await bot.clickWindow(stack.slot, 1, 0) // right-click puts back 1
              await sleep(50)
            }
            // Place remainder into an empty container slot
            const containerSlots = win.slots.length - 36
            let placed = false
            for (let j = 0; j < containerSlots; j++) {
              if (!win.slots[j]) {
                await bot.clickWindow(j, 0, 0)
                placed = true
                break
              }
            }
            if (!placed) {
              // No empty slot — put items back and bail
              await bot.clickWindow(stack.slot, 0, 0)
              logEvent('deposit-qm', `no empty container slot for partial deposit (${itemName})`)
              break
            }
          } catch (e) {
            logEvent('deposit-qm', `partial deposit failed (${itemName}) round ${rounds}: ${e.message}`)
            try { await bot.clickWindow(-999, 0, 0) } catch (_) {} // drop cursor
            break
          }
        }
        await sleep(settleMs)
      }
    } finally {
      try { win.close() } catch (_) {}
    }
    await sleep(200)
    const after = countOnHand(itemName, type)
    if (after >= before) {
      if (++stalled >= maxStalls) break // container won't accept more — backed up
      await sleep(stallDelayMs)        // let a draining hopper make room, then re-open fresh
    } else {
      stalled = 0
    }
  }

  await sleep(300)
  const remaining = countOnHand(itemName, type)
  const deposited = startCount - remaining
  if (deposited > 0 && remaining > 0) {
    logEvent('deposit-qm', `${itemName}: deposited=${deposited} remaining=${remaining} (startCount=${startCount})`)
  }
  return { deposited, remaining, rounds, backedUp: remaining > keep }
}

// Nickname → real username map, built from raw chat JSON and player_info updates.
const nicknameMap = new Map()

client.on('chat', (packet) => {
  try {
    const raw = packet.message
    const json = typeof raw === 'string' ? JSON.parse(raw) : raw
    learnNicknames(json)
  } catch (e) { /* ignore unparseable */ }
})

function learnNicknames (node) {
  if (!node || typeof node !== 'object') return
  const click = node.clickEvent?.value
  const insertion = node.insertion
  let realName = null
  if (click) {
    const m = click.match(/^\/(?:msg|tell|w)\s+(\w+)\s?$/)
    if (m) realName = m[1]
  }
  if (!realName && insertion && /^\w{3,16}$/.test(insertion)) {
    realName = insertion
  }
  if (realName) {
    const displayText = (node.extra || []).map(e => e.text).filter(Boolean).join('') || node.text
    if (displayText && displayText.toLowerCase() !== realName.toLowerCase() && displayText.length <= 20) {
      nicknameMap.set(displayText.toLowerCase(), realName)
    }
  }
  if (Array.isArray(node.extra)) node.extra.forEach(learnNicknames)
}

bot.on('playerUpdated', (oldPlayer, newPlayer) => {
  if (newPlayer.username === bot.username) return
  const display = newPlayer.displayName?.toString()
  if (display && display.toLowerCase() !== newPlayer.username.toLowerCase()) {
    nicknameMap.set(display.toLowerCase(), newPlayer.username)
  }
})

function resolveUsername (chatName) {
  if (bot.players[chatName]) return chatName
  const lower = chatName.toLowerCase()
  for (const name of Object.keys(bot.players)) {
    if (name.toLowerCase() === lower) return name
  }
  return nicknameMap.get(lower) || null
}

function findPlayerEntity (username) {
  const realName = resolveUsername(username)
  if (!realName) return null
  return bot.players[realName]?.entity || null
}

function splitChatLines (text, maxLen) {
  if (text.length <= maxLen) return [text]
  const chunks = []
  let remaining = text
  while (remaining.length > maxLen) {
    let cut = remaining.slice(0, maxLen)
    const sentenceEnd = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
    if (sentenceEnd > maxLen * 0.4) {
      chunks.push(remaining.slice(0, sentenceEnd + 1).trim())
      remaining = remaining.slice(sentenceEnd + 1).trim()
    } else {
      const space = cut.lastIndexOf(' ')
      if (space > maxLen * 0.3) {
        chunks.push(remaining.slice(0, space).trim())
        remaining = remaining.slice(space).trim()
      } else {
        chunks.push(cut.trim())
        remaining = remaining.slice(maxLen).trim()
      }
    }
  }
  if (remaining) chunks.push(remaining)
  return chunks
}

async function facePlayer (username) {
  const realName = resolveUsername(username)
  let player = realName ? bot.players[realName] : null
  if (!player?.entity) {
    await faceNearestPlayer()
    return
  }
  await bot.lookAt(player.entity.position.offset(0, 1.6, 0)).catch(() => {})
}

async function faceNearestPlayer () {
  const me = bot.entity.position
  let closest = null
  let closestDist = Infinity
  for (const [name, p] of Object.entries(bot.players)) {
    if (name === bot.username || !p.entity) continue
    const d = p.entity.position.distanceTo(me)
    if (d < closestDist) { closest = name; closestDist = d }
  }
  if (closest) await facePlayer(closest)
}

async function pathTo (pt, range = 1, waitMs = 15000) {
  // Exit-first: a bot inside any place with one way in and out leaves by
  // that way before walking anywhere outside it (ENCLOSED_PLACES).
  await leaveEnclosedPlacesFor(pt)
  // Gangplank rule: on and off the Bleu de Paris only by the
  // gangplank corridor, like the cabin bedroom.
  if (!gangplankBusy) {
    const targetAboard = bleuContainsXZ(pt.x, pt.z)
    if (onBleu() && !targetAboard) await gangplankLeave()
    else if (!onBleu() && targetAboard) await gangplankBoard()
  }
  const startGen = abortGen
  let tx = pt.x, tz = pt.z
  if (range <= 1 && isPositionOccupied(new Vec3(pt.x, pt.y, pt.z))) {
    const offsets = [{x:1,z:0},{x:-1,z:0},{x:0,z:1},{x:0,z:-1}]
    for (const off of offsets) {
      if (!isPositionOccupied(new Vec3(pt.x + off.x, pt.y, pt.z + off.z))) {
        tx = pt.x + off.x; tz = pt.z + off.z; break
      }
    }
  }
  const withinRange = () => {
    const p = bot.entity?.position
    return p && Math.hypot(p.x - (tx + 0.5), p.z - (tz + 0.5)) <= range + 0.4 && Math.abs(p.y - pt.y) <= 1.5
  }
  // Already there — tile-by-tile callers (harvest sweeps) hit this constantly;
  // skipping the setGoal round-trip removes a 400ms floor per adjacent tile.
  if (withinRange()) return true
  const goal = new goals.GoalNear(tx, pt.y, tz, range)
  bot.pathfinder.setGoal(goal)
  const start = Date.now()
  await sleep(150) // let the pathfinder compute its first path before isMoving() means anything
  while (Date.now() - start < waitMs) {
    if (abortGen !== startGen) { bot.pathfinder.setGoal(null); throw new AbortError() }
    if (!bot.pathfinder.isMoving()) break
    if (withinRange()) { bot.pathfinder.setGoal(null); break }
    await sleep(150)
  }
  if (abortGen !== startGen) { bot.pathfinder.setGoal(null); throw new AbortError() }
  if (withinRange() || !bot.pathfinder.isMoving()) return true
  // Timed out still walking: drop the goal, or the pathfinder keeps driving
  // her toward it after the caller has moved on. A farm replant goal set from
  // the bee cross outlived its 5s wait and swam Roz 130 blocks out to sea
  // (2026-11-16). Only our own goal: a newer caller's goal is theirs to keep.
  if (bot.pathfinder.goal === goal) {
    bot.pathfinder.setGoal(null)
    logEvent('pathTo', `timed out after ${waitMs}ms still short of ${tx},${pt.y},${tz} (at ${posStr(bot.entity.position)}) — goal dropped`)
  }
  return false
}

// Orientation-block check: are we standing on the specific block that's the
// launch pad for a door traversal? Used to refuse to open/cross a door from
// the wrong tile — the root cause of past drift-into-furnace deaths.
function verifyAtOrientation (pt, xzTol = 1.5, yTol = 0.6) {
  const p = bot.entity?.position
  if (!p) return { ok: false, error: 'no position' }
  const dx = Math.abs(p.x - pt.x)
  const dz = Math.abs(p.z - pt.z)
  const dy = Math.abs(p.y - pt.y)
  const within = dx <= xzTol && dz <= xzTol && dy <= yTol
  return { ok: within, dx: +dx.toFixed(2), dy: +dy.toFixed(2), dz: +dz.toFixed(2), pos: { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) } }
}

// Drive forward until an axis-target is reached. Bails on death or HP drop so
// walking into the furnace terminates in ~50ms, not 8s.
// `strafe`: 'left'|'right'|null — held alongside forward to clear the doorway.
// The spruce door's hit-box otherwise catches the bot on the jamb and stops
// forward progress. Strafe is held for the entire walk; when facing west from
// house_center, strafe 'left' = +z drift, which lines the bot up with the door
// opening and lets momentum carry it through.
// Walk straight forward until axis-target reached. Detects the door-jamb
// "snag" (axis not progressing while forward held) and does a brief strafe
// pulse to nudge off the frame, then resumes straight. Bails on death or HP.
//
// `unstickStrafe`: 'left'|'right'|null — direction to pulse when snagged.
// `unstickMs`: how long to hold the strafe pulse (short; just enough to clear).
// `snagWindow`: how long with no axis progress before we consider it a snag.
// `snagThreshold`: min axis delta over the window to count as "progressing".
// `thresholdStrafe`: { at, strafe, ms } — proactive one-shot pulse fired when
//   the axis crosses `at`, steering around a known catch point (door jamb)
//   before the reactive snag detector would have to rescue us.
const WALK_WRONG_WAY_TOL = 0.75 // blocks of backward travel before walkUntilAxis bails
// A stop (abortGen bump) ends the walk at once; otherwise the stall timer
// would read the released forward key as a door snag and keep strafing.
// walkUntilSeq marks the newest walk so an older one ending doesn't release
// forward under it. A newer walk does NOT retire an older one: the loser's
// caller would retry and retire the winner, a ping-pong worse than overlap.
let walkUntilSeq = 0
async function walkUntilAxis ({
  axis, target, direction = 'gte', maxMs = 8000, bailOnDamage = false,
  unstickStrafe = null, unstickMs = 200, snagWindow = 500, snagThreshold = 0.1,
  thresholdStrafe = null, maintainYaw = null,
}) {
  const startHp = bot.health ?? 20
  const startDeaths = deathCount
  const myWalk = ++walkUntilSeq
  const myGen = abortGen
  return new Promise((resolve) => {
    const start = Date.now()
    const startPos = bot.entity?.position
    const startX = startPos ? +startPos.x.toFixed(3) : 0
    const startZ = startPos ? +startPos.z.toFixed(3) : 0
    if (maintainYaw != null) bot.look(maintainYaw, 0, true)
    bot.setControlState('forward', true)
    let lastProgressVal = bot.entity?.position?.[axis] ?? 0
    let lastProgressAt = start
    let strafeActive = null
    let strafeOffAt = 0
    let thresholdFired = false
    let snagCount = 0
    let snagPositions = []
    // Wrong-way guard: furthest progress toward the target so far. Forward is
    // the only key held, so falling back WALK_WRONG_WAY_TOL behind it means
    // we are facing away (bad yaw, or something turned us mid-walk). Without
    // this a backwards walk ran its whole timeout — 34 blocks the wrong way
    // once (2026-09-19), into walls more often.
    let bestVal = bot.entity?.position?.[axis] ?? 0
    const timer = setInterval(() => {
      const now = Date.now()
      const val = bot.entity?.position?.[axis] ?? 0

      const stopped = abortGen !== myGen

      // End strafe pulse once the timer elapses.
      if (strafeActive && now >= strafeOffAt) {
        bot.setControlState(strafeActive, false)
        strafeActive = null
      }

      if (maintainYaw != null) bot.look(maintainYaw, 0, true)

      // Proactive threshold pulse (one-shot) — see doc comment above.
      if (thresholdStrafe && !thresholdFired && !strafeActive) {
        const crossed = direction === 'lte' ? val <= thresholdStrafe.at : val >= thresholdStrafe.at
        if (crossed) {
          thresholdFired = true
          strafeActive = thresholdStrafe.strafe
          strafeOffAt = now + (thresholdStrafe.ms || 150)
          bot.setControlState(thresholdStrafe.strafe, true)
          logEvent('walk_until', `threshold strafe ${thresholdStrafe.strafe} ${thresholdStrafe.ms || 150}ms at ${axis}=${val.toFixed(2)}`)
        }
      }

      // Track progress in the desired direction.
      const progressed = direction === 'gte'
        ? val - lastProgressVal >= snagThreshold
        : lastProgressVal - val >= snagThreshold
      if (progressed) {
        lastProgressVal = val
        lastProgressAt = now
      } else if (unstickStrafe && !strafeActive && now - lastProgressAt >= snagWindow) {
        // Snagged — pulse strafe briefly, then let forward carry us again.
        // A function picks the side from the live position at snag time.
        const side = typeof unstickStrafe === 'function' ? unstickStrafe(bot.entity?.position) : unstickStrafe
        strafeActive = side
        strafeOffAt = now + unstickMs
        bot.setControlState(side, true)
        snagCount++
        const sp = bot.entity?.position
        if (sp) snagPositions.push({ x: +sp.x.toFixed(3), z: +sp.z.toFixed(3), ms: now - start })
        logEvent('walk_until', `snag at ${axis}=${val.toFixed(2)} — pulsing strafe ${side} for ${unstickMs}ms`)
        lastProgressAt = now // give the pulse time to work before another
      }

      if (direction === 'gte' ? val > bestVal : val < bestVal) bestVal = val
      const wrongWay = (direction === 'gte' ? bestVal - val : val - bestVal) > WALK_WRONG_WAY_TOL

      const reached = direction === 'gte' ? val >= target : val <= target
      const hpDrop = bailOnDamage && (bot.health ?? 20) < startHp - 2
      const died = deathCount > startDeaths
      if (reached || died || hpDrop || stopped || wrongWay || now - start > maxMs) {
        // Forward belongs to the newest walk: an older one finishing must not
        // let go of it under a walk that started since (a new command bumps
        // abortGen and walks at once).
        if (walkUntilSeq === myWalk) bot.setControlState('forward', false)
        if (strafeActive) bot.setControlState(strafeActive, false)
        clearInterval(timer)
        const p = bot.entity?.position || { x: 0, y: 0, z: 0 }
        const endX = +p.x.toFixed(3)
        const endZ = +p.z.toFixed(3)
        const outcome = reached ? 'OK' : died ? 'DIED' : hpDrop ? 'HP_DROP' : stopped ? 'STOPPED' : wrongWay ? 'WRONG_WAY' : 'TIMEOUT'
        const snagSummary = snagPositions.length > 0
          ? ` snags=[${snagPositions.map(s => `(${s.x},${s.z}@${s.ms}ms)`).join(',')}]`
          : ''
        logEvent('walk_until', `trace ${axis}→${target}: ${outcome} start=(${startX},${startZ}) end=(${endX},${endZ}) snags=${snagCount} elapsed=${now - start}ms threshold=${thresholdFired}${snagSummary}`)
        resolve({
          reached, died, hpDrop, stopped: !reached && stopped, wrongWay: !reached && wrongWay,
          x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
          elapsed_ms: now - start,
        })
      }
    }, 50)
  })
}

function hostilesNearby (radius = 16) {
  if (!bot.entity) return []
  // When mounted as a passenger, bot.entity.position is stale (1.12.2 doesn't
  // update it).  Use the vehicle's position so hostile detection still works.
  const ref = (bot.vehicle?.position) || bot.entity.position
  return Object.values(bot.entities).filter(e =>
    e !== bot.entity && HOSTILE_NAMES.has(e.name) &&
    Math.abs(e.position.y - ref.y) <= 5 &&
    e.position.distanceTo(ref) <= radius
  )
}

function filterByHalf (positions, half) {
  if (half === 'north') return positions.filter(p => p.z >= 559 && p.z <= 561)
  if (half === 'south') return positions.filter(p => p.z >= 563 && p.z <= 565)
  if (half === 'south-field') return positions.filter(p =>
    p.x >= FIELD_BOUNDS.xMin && p.x <= FIELD_BOUNDS.xMax &&
    p.z >= FIELD_BOUNDS.zMin && p.z <= FIELD_BOUNDS.zMax
  )
  if (half === 'north-field') return positions.filter(p =>
    p.x >= NORTH_FIELD_BOUNDS.xMin && p.x <= NORTH_FIELD_BOUNDS.xMax &&
    p.z >= NORTH_FIELD_BOUNDS.zMin && p.z <= NORTH_FIELD_BOUNDS.zMax
  )
  return positions.filter(p =>
    p.x >= FIELD_BOUNDS.xMin && p.x <= FIELD_BOUNDS.xMax &&
    p.z >= NORTH_FIELD_BOUNDS.zMin && p.z <= FIELD_BOUNDS.zMax
  )
}

function inWheatField () {
  const p = bot.entity?.position
  if (!p) return false
  const inSouthField = p.x >= FIELD_BOUNDS.xMin - 0.75 && p.x <= FIELD_BOUNDS.xMax + 0.75 &&
    p.z >= FIELD_BOUNDS.zMin - 0.75 && p.z <= FIELD_BOUNDS.zMax + 0.75
  const inNorthField = p.x >= NORTH_FIELD_BOUNDS.xMin - 0.75 && p.x <= NORTH_FIELD_BOUNDS.xMax + 0.75 &&
    p.z >= NORTH_FIELD_BOUNDS.zMin - 0.75 && p.z <= NORTH_FIELD_BOUNDS.zMax + 0.75
  return (inSouthField || inNorthField) && p.y >= 63 && p.y <= 66
}

// Idle wandering: when no job owns the bot, let it drift between house,
// outside, the wheat field, and the sheep pen. Bedtime always wins; if night falls, wandering
// becomes "go home" instead of "wander out".
let idleWanderEnabled = true
let idleWanderTimerId = null
const IDLE_WANDER_MIN_MS = 60 * 1000
const IDLE_WANDER_MAX_MS = 180 * 1000
const WHEAT_FIELD_STAND_POINTS = [
  { x: -283, y: 64, z: 562 },
  { x: -283, y: 64, z: 554 },
  { x: -281, y: 64, z: 565 },
  { x: -285, y: 64, z: 551 },
]
let lastFieldRepairAt = 0
const FIELD_WANDER_REPAIR_COOLDOWN_MS = 15 * 1000

// (Chat-triggered field-wander joining was removed 2026-06-11 with the LLM
// chat router refactor — bots no longer phrase-match each other's announce
// lines. Idle wandering itself is unchanged.)
async function maybeRepairBareWheatTilesWhileWandering () {
  if (!inWheatField()) return false
  if (Date.now() - lastFieldRepairAt < FIELD_WANDER_REPAIR_COOLDOWN_MS) return false
  const bare = findBareWheatTiles()
  if (!bare.length) return false
  lastFieldRepairAt = Date.now()
  await repairBareWheatTilesFromFieldVisit({ announce: true })
  return true
}

function idleWanderBusy () {
  // rpsCurrentRival spans a whole RPS match (duty or fun) — a bot mid-game
  // must hold its spot on the field, including against the bedtime override
  // (2026-07-04: Roz ran inside mid-match).
  return !bot.entity || bot.isSleeping || autoSleepBusy || goInsideBusy || penTraversalBusy ||
    activeTask.name !== null || followTarget || rpsCurrentRival || bot.vehicle
}

function randomIdleWanderTarget () {
  const fieldNow = inWheatField()
  const insideNow = insideHouse()
  const penNow = inPen()
  const fb = pendingBake.active ? 0.10 : 0
  const r = Math.random()
  if (penNow) {
    if (r < 0.70) return 'outside'
    if (r < 0.82) return 'inside'
    if (r < 0.82 + 0.10 + fb) return 'furnace'
    if (r < 0.92 + fb + 0.08) return 'pond'
    return 'stay'
  }
  if (insideNow) {
    if (r < 0.25) return 'outside'
    if (r < 0.60) return 'field'
    if (r < 0.73) return 'pen'
    if (r < 0.73 + 0.12 + fb) return 'furnace'
    if (r < 0.85 + fb + 0.08) return 'pond'
    if (r < 0.93 + fb + 0.05) return 'port'
    return 'stay'
  }
  if (fieldNow) {
    if (r < 0.25) return 'stay'
    if (r < 0.45) return 'outside'
    if (r < 0.65) return 'inside'
    if (r < 0.77) return 'pen'
    if (r < 0.77 + 0.10 + fb) return 'furnace'
    if (r < 0.87 + fb + 0.08) return 'pond'
    if (r < 0.95 + fb + 0.05) return 'port'
    return 'stay'
  }
  if (r < 0.18) return 'inside'
  if (r < 0.48) return 'field'
  if (r < 0.63) return 'pen'
  if (r < 0.63 + 0.12 + fb) return 'furnace'
  if (r < 0.75 + fb + 0.10) return 'pond'
  if (r < 0.85 + fb + 0.08) return 'port'
  return 'stay'
}

// Farm port: stand on the bank by the paddle boats and look east across the
// river. Stand point is the land block Roz walked to on 2026-09-28.
const FARM_PORT_STAND = { x: -255, y: 63, z: 524 }

// Both legs walk the grass path — a free
// pathTo cuts the corner by the MTAC, and the next wander pick would path home
// freely from the port, so the visit ends back at the front door.
async function runIdleWanderToPort () {
  if (insideHouse()) await runGoOutside('the river')
  if (insideHouse()) return
  const myGen = abortGen
  // Someone else's goal (task, follow, stop) takes over at once; bedtime only
  // ends the visit — the walk home still goes by the path.
  const yielded = () => abortGen !== myGen || !idleWanderEnabled || idleWanderBusy()
  logEvent('idle-wander', 'heading to the farm port by the path')
  if (!await walkFarmPath(true, () => !yielded() && !isBedtime())) {
    if (!yielded()) await walkFarmPath(false, () => !yielded())
    return
  }
  await pathTo(FARM_PORT_STAND, 0, 8000)
  if (!bot.entity) return
  await bot.look(-Math.PI / 2, 0, true) // face east, across the river
  logEvent('idle-wander', `visiting the farm port at ${posStr(bot.entity.position)}`)
  const until = Date.now() + 20000 + Math.random() * 20000 // linger 20–40s
  while (Date.now() < until && !yielded() && !isBedtime()) {
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  if (yielded()) return
  logEvent('idle-wander', 'leaving the farm port by the path')
  await walkFarmPath(false, () => !yielded())
}

async function runIdleWanderToField ({ announce = true } = {}) {
  if (insideHouse()) await runGoOutside('a short walk')
  if (insideHouse()) return
  const pt = WHEAT_FIELD_STAND_POINTS[Math.floor(Math.random() * WHEAT_FIELD_STAND_POINTS.length)]
  if (announce) logEvent('idle-wander', 'heading to wheat field')
  await pathTo(pt, 1, 12000)
  if (bot.entity) logEvent('idle-wander', `standing in wheat field at ${posStr(bot.entity.position)}`)
  await maybeRepairBareWheatTilesWhileWandering()
}

// Chat-command "walk to the wheat field": a plain visit — go stand in the
// field and nothing else. Deliberately does NOT harvest or replant, so the
// router has a safe target for "walk/go/head to the field" phrasings that
// previously misrouted to harvest_wheat.
async function runGoToWheatField () {
  if (insideHouse()) await runGoOutside('the wheat field')
  if (insideHouse()) throw new Error('could not get outside')
  const pt = WHEAT_FIELD_STAND_POINTS[Math.floor(Math.random() * WHEAT_FIELD_STAND_POINTS.length)]
  await pathTo(pt, 1, 15000)
  if (bot.entity) logEvent('go-to-field', `standing in wheat field at ${posStr(bot.entity.position)}`)
}

async function runIdleWanderToPen () {
  if (insideHouse()) {
    await runGoOutside('sheep')
    if (insideHouse()) {
      logEvent('idle-wander', 'pen skipped, could not get outside first')
      return
    }
  }

  logEvent('idle-wander', 'heading to pen')
  await runEnterPen({ allowNight: true })
  if (!inPen()) {
    logEvent('idle-wander', 'pen visit did not end inside pen')
    return
  }
  await sleep(1200)
  if (isBedtime()) {
    if (inPen()) await runLeavePen()
    return
  }
  await sleep(1500 + Math.floor(Math.random() * 2500))
  await sleep(2500 + Math.floor(Math.random() * 4500))
  if (inPen()) await runLeavePen()
}

async function runIdleWanderToFurnace () {
  if (!insideHouse()) {
    await runGoInside()
    if (!insideHouse()) {
      logEvent('idle-wander', 'furnace check skipped — could not get inside')
      return
    }
  }

  logEvent('idle-wander', 'checking furnace')
  await pathTo(HARVEST_WAYPOINTS.furnace, 2, 8000)
  const furnaceBlock = blockAtPos(HARVEST_WAYPOINTS.furnace)
  if (!furnaceBlock) {
    logEvent('idle-wander', 'furnace block not loaded')
    return
  }

  let taken = 0
  let inputLeft = 0
  const f = await bot.openFurnace(furnaceBlock)
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const out = f.outputItem()
      if (!out || out.count === 0) break
      const n = out.count
      try { await f.takeOutput(); taken += n } catch (_) { break }
    }
    const inp = f.inputItem()
    inputLeft = inp ? inp.count : 0
  } finally { f.close() }

  if (pendingBake.active && inputLeft === 0) pendingBake.active = false
  if (taken > 0) {
    logEvent('idle-wander', `collected ${taken} baked potatoes from furnace (${countBakedPotatoes()} on hand)`)
    if (countBakedPotatoes() > 128) {
      logEvent('idle-wander', `overflow (${countBakedPotatoes()}) — depositing excess`)
      try { await runDepositNamed(['baked_potato'], { quiet: true }) } catch (_) {}
    }
  } else {
    logEvent('idle-wander', 'furnace empty')
  }

  if (countOnHand('potato') >= 1) {
    // Wander-time hopper peek — lock-free (only the un-jam
    // routine locks). This is the only jam-checker for bots NOT on fire duty.
    // Jam = plantballs sitting with no potatoes; the cure is clearJammedHopper's
    // one-potato-at-a-time + 20s waits (it takes the lock itself).
    await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
    const hopperBlock = blockAtPos(HOPPER)
    if (hopperBlock) {
      const slots = await peekContainer(hopperBlock)
      const ballCount = slots.reduce((n, s) => n + (isPlantBall(s) ? s.count : 0), 0)
      const hasPotato = slots.some(s => s && s.name === 'potato')
      if (ballCount > 0 && !hasPotato) {
        logEvent('idle-wander', `hopper jammed (balls=${ballCount}, no potato) — running un-jam routine`)
        await clearJammedHopper()
      } else if (ballCount > 0) {
        logEvent('idle-wander', `hopper digesting (balls=${ballCount}, potato present)`)
      }
    }
  }

  await sleep(1500 + Math.floor(Math.random() * 2000))
}

// ── Pond boating ──
// A fun idle activity: walk to the pond, hop in the boat, paddle around, return.
const POND_SHORE = { x: -268, y: 62, z: 559 }
const POND_BOAT_HOME = { x: -269, y: 61.5, z: 556 }
const POND_CENTER = { x: -266, y: 61, z: 554 }
const POND_RADIUS = 6

let isIdleBoating = false
let isCtlBoatSteering = false

// ── Boat piloting ──
// A boat is piloted, not plotted: it keeps a heading that turns gradually
// (like leaning on one paddle) and a speed that builds while paddling and
// decays while coasting. The old routines snapped the heading straight at the
// next coordinate every tick AND sent it with the sign flipped, so every
// east/west leg ran backwards and diagonals ran sideways (review 2026-09-26).
//
// Headings: `pilot.yaw` is Minecraft yaw in degrees (0 = south, 90 = west,
// 180 = north, 270 = east) — exactly what vehicle_move wants, no negation.
// Operators speak compass degrees (0 = N, 90 = E); compassToMcYaw converts.
// Turning right = MC yaw increasing = left paddle only (vanilla EntityBoat).
//
// Position: in 1.12 the rider is authoritative for the boat, so we dead-reckon,
// but the server answers every move it rejects (shore, block, "moved wrongly")
// with a clientbound vehicle_move carrying the boat's TRUE position. We adopt
// it; repeated corrections at one spot mean we are aground.
const BOAT_MAX_SPEED = 0.2      // blocks per 50ms tick at full throttle (~4 b/s)
const BOAT_ACCEL = 0.01         // speed gained per tick while paddling
const BOAT_DRAG = 0.93          // speed kept per tick while coasting (~2.7 blocks to stop from full)
const BOAT_TURN_RATE = 3        // default degrees per tick (~60°/s) — sweeping, not snapping
const BOAT_ALIGN_DEG = 35       // paddle forward only when within this of the goal heading
const BOAT_AGROUND_HITS = 6     // consecutive server corrections at one spot = aground

const normDeg = d => ((d % 360) + 360) % 360
const wrapDeg = d => normDeg(d + 180) - 180 // → [-180, 180)
const compassToMcYaw = c => normDeg(c + 180)
const mcYawToCompass = y => normDeg(y + 180)
const bearingCompass = (ax, az, bx, bz) => normDeg(Math.atan2(bx - ax, -(bz - az)) * 180 / Math.PI)
const COMPASS_WORDS = { n: 0, north: 0, ne: 45, northeast: 45, e: 90, east: 90, se: 135, southeast: 135, s: 180, south: 180, sw: 225, southwest: 225, w: 270, west: 270, nw: 315, northwest: 315 }
function parseCompass (h) {
  if (h == null) return null
  const w = String(h).toLowerCase().replace(/[\s_-]/g, '')
  if (w in COMPASS_WORDS) return COMPASS_WORDS[w]
  const n = Number(h)
  return Number.isFinite(n) ? normDeg(n) : null
}

const pilot = { vehicleId: null, x: 0, y: 0, z: 0, yaw: 0, speed: 0, session: null, hits: 0, lastHit: null, corrections: 0 }

client.on('vehicle_move', (p) => {
  if (!pilot.session) return
  const near = pilot.lastHit && Math.hypot(p.x - pilot.lastHit.x, p.z - pilot.lastHit.z) < 0.75
  pilot.hits = near ? pilot.hits + 1 : 1
  pilot.lastHit = { x: p.x, z: p.z }
  pilot.corrections++
  pilot.x = p.x; pilot.y = p.y; pilot.z = p.z
  pilot.yaw = normDeg(p.yaw)
  pilot.speed = 0 // we hit something — the server stopped us there
})

// Load pilot state from the boat we're in. Heading carries over between
// commands in the same boat; on a fresh mount it comes from the boat entity
// (mineflayer yaw → notchian: 180 - deg).
function pilotSync () {
  const v = bot.vehicle
  if (!v) return false
  if (pilot.vehicleId !== v.id) {
    pilot.vehicleId = v.id
    pilot.x = v.position.x; pilot.y = v.position.y; pilot.z = v.position.z
    pilot.yaw = normDeg(180 - v.yaw * 180 / Math.PI)
    pilot.speed = 0
  }
  return true
}

function pilotReport () {
  return {
    heading: Math.round(mcYawToCompass(pilot.yaw)),
    speed: +(pilot.speed * 20).toFixed(1), // blocks/second
    pos: { x: +pilot.x.toFixed(1), y: +pilot.y.toFixed(1), z: +pilot.z.toFixed(1) },
    corrections: pilot.corrections
  }
}

// One 50ms tick: turn toward goalYaw (MC deg, or null = hold heading) at most
// `rate` degrees, paddle toward throttle*max once aligned, else coast.
function pilotTick (goalYaw, throttle, rate) {
  let turn = 0
  let err = 0
  if (goalYaw != null) {
    err = wrapDeg(goalYaw - pilot.yaw)
    turn = Math.max(-rate, Math.min(rate, err))
    pilot.yaw = normDeg(pilot.yaw + turn)
    err -= turn
  }
  const want = Math.abs(err) <= BOAT_ALIGN_DEG ? Math.max(0, Math.min(1, throttle)) * BOAT_MAX_SPEED : 0
  if (pilot.speed < want) pilot.speed = Math.min(want, pilot.speed + BOAT_ACCEL)
  else pilot.speed = Math.max(want, pilot.speed * BOAT_DRAG)
  if (pilot.speed < 0.004) pilot.speed = 0
  const r = pilot.yaw * Math.PI / 180
  pilot.x += -Math.sin(r) * pilot.speed
  pilot.z += Math.cos(r) * pilot.speed
  const forward = want > 0
  client.write('steer_boat', { leftPaddle: forward || turn > 0.01, rightPaddle: forward || turn < -0.01 })
  client.write('vehicle_move', { x: pilot.x, y: pilot.y, z: pilot.z, yaw: pilot.yaw, pitch: 0 })
  return { err, turn }
}

// Run a pilot session. `step(elapsedMs)` returns { goalYaw, throttle, rate }
// or { done: reason } — after which the boat eases off (coasts to a stop)
// unless `hold` is set. One session at a time: a new one takes over the old
// one's heading and momentum. `stop` (abortGen) halts immediately.
function runPilot (label, step, { maxMs = 120000, hold = false } = {}) {
  if (!pilotSync()) return Promise.resolve({ ok: false, error: 'not in a vehicle' })
  if (pilot.session) pilot.session.supersede()
  isCtlBoatSteering = true
  pilot.hits = 0; pilot.lastHit = null; pilot.corrections = 0
  const gen = abortGen
  const t0 = Date.now()
  const start = pilotReport()
  return new Promise((resolve) => {
    let reason = null
    let coasting = false
    const session = {}
    const finish = (why) => {
      clearInterval(interval)
      if (pilot.session === session) {
        pilot.session = null
        isCtlBoatSteering = false
        client.write('steer_boat', { leftPaddle: false, rightPaddle: false })
      }
      if (bot.entity) bot.entity.position.set(pilot.x, pilot.y, pilot.z)
      if (bot.vehicle) bot.vehicle.position.set(pilot.x, pilot.y, pilot.z)
      rawState.x = pilot.x; rawState.y = pilot.y; rawState.z = pilot.z
      const end = pilotReport()
      logEvent('boat-pilot', `${label}: ${why} — heading ${end.heading}°, at ${posStr(end.pos)}, ${end.corrections} server corrections`)
      resolve({ ok: true, label, result: why, start, ...end, still_mounted: !!bot.vehicle })
    }
    session.supersede = () => finish('superseded')
    pilot.session = session
    const interval = setInterval(() => {
      if (!bot.vehicle) return finish('dismounted')
      if (abortGen !== gen) { pilot.speed = 0; return finish('stopped') }
      if (pilot.hits >= BOAT_AGROUND_HITS) { pilot.speed = 0; return finish('aground') }
      const elapsed = Date.now() - t0
      if (!coasting) {
        const s = elapsed > maxMs ? { done: 'timed out' } : step(elapsed)
        if (s.done) {
          reason = s.done
          if (hold || pilot.speed === 0) return finish(reason)
          coasting = true
        } else {
          pilotTick(s.goalYaw, s.throttle, s.rate ?? BOAT_TURN_RATE)
          return
        }
      }
      pilotTick(null, 0, 0)
      if (pilot.speed === 0) finish(reason)
    }, 50)
  })
}

// Seek a chain of waypoints by piloting: aim at the bearing, turn at `rate`,
// ease the throttle down over the last `easeDist` blocks of the final leg.
// Waypoints may carry their own `throttle` and `range`. A waypoint with an
// explicit range is a precision point (e.g. a slip's centre line): the boat
// eases into it like the final one. Every other intermediate waypoint is a
// fly-through at full leg throttle, with no slowdown, so a multi-leg route
// runs as one continuous glide instead of stop-start.
function boatSeek (waypoints, { throttle = 1, range = 3, rate = BOAT_TURN_RATE, easeDist = 8, label = 'seek' } = {}) {
  pilotSync()
  let i = 0
  const maxMs = 30000 + waypoints.reduce((acc, w, k) => {
    const prev = k ? waypoints[k - 1] : pilot
    return acc + Math.hypot(w.x - prev.x, w.z - prev.z) / (BOAT_MAX_SPEED * Math.max(w.throttle ?? throttle, 0.3)) * 50 * 2
  }, 0)
  return runPilot(label, () => {
    while (i < waypoints.length) {
      const w = waypoints[i]
      const d = Math.hypot(w.x - pilot.x, w.z - pilot.z)
      const last = i === waypoints.length - 1
      const precise = last || w.range != null
      const r = w.range ?? (last ? range : Math.max(range, 5))
      if (d >= r) {
        const ease = precise ? Math.max(0.25, Math.min(1, d / easeDist)) : 1
        return { goalYaw: compassToMcYaw(bearingCompass(pilot.x, pilot.z, w.x, w.z)), throttle: (w.throttle ?? throttle) * ease, rate }
      }
      i++
    }
    return { done: `arrived (${waypoints.length} waypoint${waypoints.length === 1 ? '' : 's'})` }
  }, { maxMs })
}

// ── Disembarking ──
// On this server the dismount often never echoes back: the player is really
// out (standing on top of the boat) but bot.vehicle stays set, and every move
// after that is a slow, uncertain shove. At the cabin dock that shove slid
// Roz off the boat into the water (2026-09-27). So: ask to dismount, and if
// the ref survives a beat, trust the request and clear it (the pond routine
// has always done this). Then step onto the nearest dry standing spot with
// the pathfinder, which swims out if the step lands in the water.
// The dismount echo DOES arrive — as set_passengers for the boat with us
// missing from the list — but mineflayer only updates bot.vehicle when our id
// is IN the list, so it never notices we got out. That blind spot is why the
// dismount code used to clear bot.vehicle by hand, which lied whenever the
// dismount really failed: Muse sat in the pond boat answering "I am not in a
// boat" to every "get out" (2026-10-01). Handle the echo here, and keep the
// boat's passenger list as the server's word on who is aboard.
client.on('set_passengers', ({ entityId, passengers }) => {
  const v = bot.entities[entityId]
  if (v && v.name === 'boat') logEvent('vehicle', `set_passengers boat ${entityId} → [${passengers.join(',')}]`)
  if (!v || !bot.entity || passengers.includes(bot.entity.id)) return
  const i = v.passengers ? v.passengers.indexOf(bot.entity) : -1
  if (i >= 0) v.passengers.splice(i, 1)
  if (bot.entity.vehicle === v) bot.entity.vehicle = null
  if (bot.vehicle === v) {
    bot.vehicle = null
    logEvent('vehicle', `server confirmed dismount from ${v.name} ${v.id}`)
    bot.emit('dismount', v)
  }
})
// The boat we are really sitting in: bot.vehicle, or — after some path cleared
// that ref by hand — a nearby boat whose server passenger list still has us.
function seatedBoat () {
  if (bot.vehicle) return bot.vehicle
  if (!bot.entity) return null
  return Object.values(bot.entities).find(e =>
    e.name === 'boat' && Array.isArray(e.passengers) && e.passengers.includes(bot.entity) &&
    (!bot.entity.position || !e.position || e.position.distanceTo(bot.entity.position) <= 8)
  ) || null
}
// Ask to get out, re-asking until the server confirms or tries run out.
// Returns true once the server has us out of the boat.
async function requestDismount (v, tries = 3) {
  for (let t = 0; t < tries; t++) {
    client.write('steer_vehicle', { sideways: 0, forward: 0, jump: 0x02 })
    client.write('entity_action', { entityId: bot.entity.id, actionId: 0, jumpBoost: 0 })
    try { if (bot.vehicle) bot.dismount() } catch (_) {}
    for (let w = 0; w < 6; w++) {
      await sleep(100)
      if (!v.passengers || !v.passengers.includes(bot.entity)) { if (bot.vehicle === v) bot.vehicle = null; return true }
    }
  }
  return false
}

function findLanding (from, maxR = 4) {
  let best = null
  for (let dy = 0; dy <= 2; dy++) {
    for (let dx = -maxR; dx <= maxR; dx++) {
      for (let dz = -maxR; dz <= maxR; dz++) {
        const x = Math.floor(from.x) + dx, y = Math.floor(from.y) + dy, z = Math.floor(from.z) + dz
        const floor = bot.blockAt(new Vec3(x, y - 1, z))
        const feet = bot.blockAt(new Vec3(x, y, z))
        const head = bot.blockAt(new Vec3(x, y + 1, z))
        if (!floor || !feet || !head) continue
        // Empty-name modded blocks have unknown collision — never land on one.
        if (!floor.name || floor.boundingBox !== 'block') continue
        if (feet.boundingBox !== 'empty' || head.boundingBox !== 'empty') continue
        if (/water|lava/.test(feet.name) || /water|lava/.test(head.name)) continue
        const d = Math.hypot(x + 0.5 - from.x, z + 0.5 - from.z)
        if (!best || d < best.d) best = { x, y, z, d }
      }
    }
  }
  return best
}

async function disembark ({ to = null, land = true } = {}) {
  const v = seatedBoat()
  if (!v) return { ok: false, error: 'not in a vehicle' }
  if (pilot.session) pilot.session.supersede()
  const boatPos = v.position.clone()
  const startDeaths = deathCount
  bot.setControlState('sneak', true)
  const confirmed = await requestDismount(v)
  if (PERSONA !== 'private') bot.setControlState('sneak', false)
  if (!confirmed) {
    // Still on the boat's passenger list: we are still seated. Say so rather
    // than pretend — clearing the ref here is what stranded Muse.
    logEvent('exit-boat', `server still lists us aboard ${v.name} ${v.id} after 3 dismount requests`)
    return { ok: false, error: 'still seated — the server did not let me out', seated: true }
  }
  stopPassengerObserving()
  wasInVehicle = false
  pilot.vehicleId = null
  // Out of the boat we stand on top of it, not at its waterline.
  if (bot.entity) bot.entity.position.set(boatPos.x, boatPos.y + 0.6, boatPos.z)
  rawState.x = boatPos.x; rawState.y = boatPos.y + 0.6; rawState.z = boatPos.z
  if (!land) {
    logEvent('exit-boat', `dismounted (${confirmed ? 'confirmed' : 'forced'}), staying put`)
    return { ok: true, dismounted: true, confirmed }
  }
  const spot = to ? { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) } : findLanding(boatPos)
  if (!spot) {
    logEvent('exit-boat', `dismounted (${confirmed ? 'confirmed' : 'forced'}), no dry landing within 4 blocks`)
    return { ok: true, dismounted: true, confirmed, landed: false, error: 'no dry landing within 4 blocks' }
  }
  const arrived = await pathTo(spot, 0, 12000).catch(e => { logEvent('exit-boat', `landing path failed: ${e.message}`); return false })
  const p = bot.entity.position
  const landed = !!arrived && deathCount === startDeaths && Math.hypot(p.x - (spot.x + 0.5), p.z - (spot.z + 0.5)) <= 1.2 && Math.abs(p.y - spot.y) <= 1
  logEvent('exit-boat', `dismounted (${confirmed ? 'confirmed' : 'forced'}), ${landed ? 'landed' : 'did NOT land'} at ${posStr(p)} (target ${spot.x}, ${spot.y}, ${spot.z})`)
  return { ok: true, dismounted: true, confirmed, landed, landing: { x: spot.x, y: spot.y, z: spot.z }, pos: { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) } }
}

// ── River voyage: ocean cabin ↔ farm ──
// The 13 charted checkpoints (journal/places/boat-route-new-home.md), dock →
// farm port. Sailed by hand leg by leg both ways on 2026-09-27 with zero
// server corrections; these are the same legs and throttles. Slow in the
// harbors, faster on open water and the river.
const RIVER_ROUTE = [
  { x: -127, z: 348, throttle: 0.4, note: 'ocean cabin dock' },
  { x: -133, z: 349, throttle: 0.5, note: 'away from dock' },
  { x: -140, z: 342, throttle: 0.6, note: 'harbor mouth' },
  { x: -154, z: 337, throttle: 0.8, note: 'open water' },
  { x: -175, z: 361, throttle: 0.8, note: 'river mouth' },
  { x: -189, z: 393, throttle: 0.8, note: 'mid river' },
  { x: -199, z: 408, throttle: 0.8, note: 'river halfway' },
  { x: -216, z: 428, throttle: 0.8, note: 'upper river' },
  { x: -231, z: 444, throttle: 0.8, note: 'river branch' },
  { x: -241, z: 472, throttle: 0.8, note: 'bridge north' },
  { x: -239, z: 499, throttle: 0.7, note: 'under the bridge' },
  { x: -245, z: 517, throttle: 0.6, note: 'bridge south' },
  // Dad rebuilt the port as a dock on 2026-09-28: plank boardwalk x -255…-254,
  // finger piers at z 522/526/530 out to x -251 (Dad added a fourth at z 518 on
  // 2026-10-27, opening a north slip z 519…521). Come in east of the pier ends,
  // then straight west into the middle slip (water x -253…-251, z 523…525) —
  // second from the north.
  // range 1: arrive ON the slip's centre line — at the default 3 the boat came
  // in a block north and grounded on the z=522 pier (2026-09-28).
  { x: -246, z: 524.5, throttle: 0.3, range: 1, note: 'port approach' },
  { x: -251.5, z: 524.5, throttle: 0.25, note: 'farm port' },
]
// Too close to dusk to start: the trip is ~2.5 min (~3000 ticks) and a
// creeper on the riverbank killed Roz on the first attempt.
const VOYAGE_LATEST_START = 9500

// The boat Roz last climbed into — so she can bring *that* boat home rather
// than whichever is nearest. Lost on restart.
let lastBoardedBoatId = null
async function mountNearestBoat (radius = 8, { preferId = null } = {}) {
  const p = bot.entity.position
  const preferred = preferId != null ? bot.entities[preferId] : null
  const boat = (preferred && preferred.name === 'boat' && preferred.position.distanceTo(p) <= radius)
    ? preferred
    : Object.values(bot.entities)
      .filter(e => e !== bot.entity && e.name === 'boat' && e.position.distanceTo(p) <= radius)
      .sort((a, b) => a.position.distanceTo(p) - b.position.distanceTo(p))[0]
  if (!boat) return false
  if (boat.position.distanceTo(p) > 2.5) await pathTo({ x: Math.floor(boat.position.x), y: Math.round(boat.position.y), z: Math.floor(boat.position.z) }, 2, 10000)
  await bot.activateEntity(boat)
  await sleep(500)
  if (bot.vehicle) lastBoardedBoatId = boat.id
  return !!bot.vehicle
}

// Leaving the Bleu de Paris: gangplank → grass landing → the paddle boat we came
// in → farm port. Legs are the ones paddled out that day, reversed.
// Dad reworked the east bank 2026-09-28 (a bridge at z≈550, x -231…-229, with
// modded 2147/4029 blocks; the old landing grass at (-226, 62, 548) is gone).
// Land on the new grass row at z=549, north side of the bridge — never under it.
const BLEU_LANDING = { x: -229, y: 63, z: 549 }
const FARM_PORT_LANDING = { x: -254, y: 63, z: 524 } // boardwalk beside the middle slip
// Paddled 2026-09-28 from the landing, 0 corrections. Swing west of the landing
// first — a direct line to (-234.5, 541) grounds on the stern hull.
// Farm port → Bleu landing, paddled 2026-09-28 (5/5 legs, 0 corrections).
// Go by paddle boat, not swimming (and never under the bridge); come home
// by the same course so you don't bump the moored boats.
const PORT_TO_BLEU_LEGS = [
  { x: -247.5, z: 524.5, throttle: 0.3, note: 'out of the slip' },
  { x: -237, z: 534, throttle: 0.5, note: 'open water' },
  { x: -236.5, z: 543, throttle: 0.4, note: 'past the stern' },
  { x: -233.5, z: 547, throttle: 0.3, note: 'toward the landing' },
  { x: -229.5, z: 547.5, throttle: 0.3, note: 'landing' },
]
const BLEU_TO_PORT_LEGS = [
  { x: -233.5, z: 547, throttle: 0.3, note: 'off the landing' },
  { x: -236.5, z: 543, throttle: 0.4, note: 'past the stern' },
  { x: -237, z: 534, throttle: 0.5, note: 'open water' },
  { x: -247.5, z: 524.5, throttle: 0.4, note: 'port approach' },
  { x: -251.5, z: 524.5, throttle: 0.3, note: 'farm port slip' },
]
// pathTo quits in the pathfinder's pauses between segments — keep re-issuing
// until actually within `tol` of the point (or out of tries).
// ── Bee keeping ───────────────────────────────────────────────────────────
// Forestry hives at the lighthouse bee cross: 4 apiaries + 5 bee houses. When a
// queen dies the hive needs a new pair: a wintry princess into slot 1, wintry
// drones into slot 2. A 64-drone stack jams the output: keep 1, toss the rest.
// Everything else stays put. Procedure: journal/procedures/apiary-tending.md.
//
// The keeper never starts itself.
// It starts on request only: the `keep_bees` ctl (at the cross), or "tend the
// bees" in chat / the `bee_voyage` ctl, which gets there first (runBeeVoyage).
// It refuses away from the bee cross and stops itself if carried off.
const BEE_CROSS = { x: -404, y: 68, z: 256 }
const BEE_CROSS_RADIUS = 30
// hive block + the ground spot beside it Roz stands on to reach it
const BEE_HIVES = [
  { kind: 'apiary', name: 'south apiary', x: -404, y: 69, z: 261, stand: { x: -402, z: 260 } },
  { kind: 'apiary', name: 'east apiary', x: -399, y: 69, z: 256, stand: { x: -401, z: 258 } },
  { kind: 'apiary', name: 'north apiary', x: -404, y: 69, z: 251, stand: { x: -402, z: 253 } },
  { kind: 'apiary', name: 'west apiary', x: -409, y: 69, z: 256, stand: { x: -407, z: 258 } },
  { kind: 'bee house', name: 'south bee house', x: -404, y: 69, z: 262, stand: { x: -402, z: 263 } },
  { kind: 'bee house', name: 'east bee house', x: -398, y: 69, z: 256, stand: { x: -397, z: 258 } },
  { kind: 'bee house', name: 'west bee house', x: -410, y: 69, z: 256, stand: { x: -410, z: 258 } },
  { kind: 'bee house', name: 'north bee house', x: -404, y: 69, z: 250, stand: { x: -402, z: 249 } },
  { kind: 'bee house', name: 'middle bee house', x: -404, y: 70, z: 256, stand: { x: -402, z: 254 } },
]
const BEE_ROUND_MS = 5 * 60 * 1000 // apiary queens last ~20 min; 5 min keeps the gap short
const BEE_MIN_HP = 16 // below this a round is skipped (the 09-29 suffocation lesson)

function nearBeeCross () {
  const p = bot.entity?.position
  return !!p && Math.hypot(p.x - BEE_CROSS.x, p.z - BEE_CROSS.z) <= BEE_CROSS_RADIUS
}

// Hive windows list the pack FIRST (slots 0–35, hive after), but the Forge
// window adoption tells mineflayer the container comes first, so while one is
// open mineflayer mirrors hive slots into bot.inventory shifted by 9 − (tile − 9):
// phantom queens/combs on the hotbar and real items under the wrong numbers.
// Code acting on that model clicked the wrong real slots (eat moved the drone
// stack to the hotbar, 2026-10-05). The window's own pack slots are the
// server's truth, so copy them back into player-window slots 9–44. Call it
// AFTER bot.closeWindow, which itself copies the window back misaligned.
function resyncPackFromHiveWindow (win) {
  try {
    for (let i = 0; i < 36; i++) {
      const it = win.slots[i]
      bot.inventory.updateSlot(i + 9, it ? Object.assign(Object.create(Object.getPrototypeOf(it)), it) : null)
    }
  } catch (e) { logEvent('apiary', `inventory resync failed: ${e.message}`) }
}

// Open one hive and replace a dead queen / missing drones. Works on apiaries
// (48-slot window) and bee houses (45); tells them apart by window size.
// opts.combs: also lift comb stacks out of the outputs into empty pack slots,
// to be thrown behind the cabin. true takes every comb stack; 'full' takes only
// full stacks, which is what each keeper round does.
async function tendApiary (x, y, z, dryRun = false, opts = {}) {
  const b = bot.blockAt(new Vec3(x, y, z))
  if (!b) return { ok: false, error: 'no block' }
  const PRINCESS = 4972, DRONE = BEE_DRONE_TYPE
  const isWintry = (it) => !!(it && it.nbt && JSON.stringify(it.nbt).includes('forestry.speciesWintry'))
  const desc = (it) => it ? { type: it.type, count: it.count, wintry: isWintry(it) } : null
  const openHive = async () => {
    const opened = new Promise((resolve, reject) => {
      const t = setTimeout(() => { bot.removeListener('windowOpen', onOpen); reject(new Error('no window opened')) }, 2500)
      const onOpen = (w) => { clearTimeout(t); resolve(w) }
      bot.once('windowOpen', onOpen)
    })
    await bot.activateBlock(b)
    const w = await opened
    await sleep(400)
    return w
  }
  let clicked = false
  let firstWin = null
  const isHiveWindow = (w) => w && (w.slots.length - 36 === 12 || w.slots.length - 36 === 9)
  return (async () => {
    const win = firstWin = await openHive()
    // What the server sent on open is the truth. After a click, mineflayer's
    // local copy can disagree with the server (it would not merge drone
    // stacks the server merged, 2026-10-05), so counts come from here.
    const snap = win.slots.map(it => it ? { type: it.type, count: it.count, wintry: isWintry(it) } : null)
    try {
      // Apiary: 12 tile slots (queen, drone, 3 frames, 7 outputs).
      // Bee house: 9 tile slots (queen, drone, 7 outputs), no frames.
      const tile = win.slots.length - 36
      const firstOut = tile === 12 ? 5 : tile === 9 ? 2 : -1
      if (firstOut < 0) return { ok: false, error: `unexpected window size ${win.slots.length}` }
      const base = 36
      const kind = tile === 12 ? 'apiary' : 'bee house'
      const QUEEN = base, DRONES = base + 1
      const outputs = [0, 1, 2, 3, 4, 5, 6].map(i => base + firstOut + i)
      const before = { queen: desc(win.slots[QUEEN]), drone: desc(win.slots[DRONES]),
        outputs: outputs.map(s => ({ slot: s - base, ...desc(win.slots[s]) })).filter(o => o.type) }
      const actions = []
      const used = new Set() // output slots already emptied by a move
      const move = async (from, to, label) => {
        actions.push({ move: label, from: from - base, to: to - base })
        used.add(from)
        if (dryRun) return
        clicked = true
        await bot.clickWindow(from, 0, 0) // pick up the stack
        await sleep(150)
        await bot.clickWindow(to, 0, 0) // place it
        await sleep(150)
        if (win.selectedItem || bot.inventory.selectedItem) await bot.clickWindow(from, 0, 0) // put any leftover back
      }
      if (!win.slots[QUEEN]) {
        const p = outputs.find(s => win.slots[s] && win.slots[s].type === PRINCESS && isWintry(win.slots[s]))
        if (p) await move(p, QUEEN, 'wintry princess -> queen slot')
        else actions.push({ note: 'queen slot empty but no wintry princess in the outputs' })
      }
      if (!win.slots[DRONES]) {
        const d = outputs.find(s => win.slots[s] && win.slots[s].type === DRONE && isWintry(win.slots[s]))
        if (d) await move(d, DRONES, 'wintry drones -> drone slot')
        else actions.push({ note: 'drone slot empty but no wintry drone in the outputs' })
      }
      // A full drone stack (64) jams the output: take them out, keep 1
      // in the slot, discard the rest into the world like poison potatoes.
      const dr = win.slots[DRONES]
      if (dr && dr.count >= 64) {
        actions.push({ reset: 'drone stack full: keep 1, toss the rest', count: dr.count })
        if (!dryRun) {
          clicked = true
          await bot.clickWindow(DRONES, 0, 0) // pick up the whole stack
          await sleep(150)
          await bot.clickWindow(DRONES, 1, 0) // right-click: put one back
          await sleep(150)
          await bot.clickWindow(-999, 0, 0) // click outside the window: drop the rest
          await sleep(150)
        }
      }
      // Extra wintry drones in the outputs go to one pack slot; when that
      // stack fills, it is dropped. Combs and other species
      // stay put. Done inside the hive window, whose slot numbers are right
      // (see resyncPackFromHiveWindow for the inventory model's).
      // Stray drone stacks elsewhere in the pack (e.g. moved by an old
      // misaligned click) are folded into the drone slot too.
      const PACK = BEE_DRONE_PACK_SLOT
      const strays = [...Array(36).keys()].filter(i => i !== PACK)
      let packCount = snap[PACK] && snap[PACK].type === DRONE ? snap[PACK].count : 0
      for (const s of [...outputs, ...strays]) {
        const it = snap[s]
        if (used.has(s) || !it || it.type !== DRONE || !it.wintry) continue
        if (snap[PACK] && snap[PACK].type !== DRONE) { actions.push({ note: `drone pack slot holds type ${snap[PACK].type}; extra drones left in the outputs` }); break }
        // Full stack: dropping it here does not work, she picks it straight
        // back up (2026-10-05). Hold at 64; the round ends with a trip behind
        // the cabin to throw it out (dumpDronesBehindCabin).
        if (packCount >= 64) { actions.push({ note: 'drone pack stack full (64); extra drones left in place' }); break }
        // Hive outputs most likely refuse a put-back, so an output stack is
        // only lifted when it fits whole; the rest waits for the next round.
        if (s >= base && it.count > 64 - packCount) { actions.push({ note: `${it.count} extra drones would overflow the pack stack (${packCount}); left in place` }); continue }
        packCount += Math.min(it.count, 64 - packCount)
        actions.push({ move: s >= base ? `${it.count} extra drones -> pack` : `${it.count} stray pack drones (slot ${s}) -> drone slot`, from: s - base, to: PACK })
        if (dryRun) continue
        clicked = true
        await bot.clickWindow(s, 0, 0) // pick up the stack
        await sleep(150)
        await bot.clickWindow(PACK, 0, 0) // merge into the pack stack
        await sleep(150)
        // Overflow past 64 stays on the cursor: put it back where it came
        // from. Always clicked (the local cursor can't be trusted); with an
        // empty cursor and an empty slot the server does nothing.
        await bot.clickWindow(s, 0, 0)
        await sleep(150)
      }
      // Combs crowd the outputs: the west and middle bee houses lost their
      // queens with one output slot free and no princess came out (2026-10-26).
      // Discard them like the poison potatoes.
      if (opts.combs) {
        const free = [...Array(36).keys()].filter(i => i !== PACK && !snap[i])
        for (const s of outputs) {
          const it = snap[s]
          if (used.has(s) || !it || it.type !== BEE_COMB_TYPE) continue
          if (opts.combs === 'full' && it.count < 64) continue // combs stack to 64
          const to = free.shift()
          if (to == null) { actions.push({ note: 'pack full; combs left in place' }); break }
          actions.push({ move: `${it.count} combs -> pack`, from: s - base, to })
          if (dryRun) continue
          clicked = true
          await bot.clickWindow(s, 0, 0) // pick up the stack
          await sleep(150)
          await bot.clickWindow(to, 0, 0) // into an empty pack slot
          await sleep(150)
        }
      }
      await sleep(300)
      const after = { queen: desc(win.slots[QUEEN]), drone: desc(win.slots[DRONES]) }
      logEvent('apiary', `tend ${kind} (${b.position.x}, ${b.position.y}, ${b.position.z})${dryRun ? ' [dry run]' : ''}: queen=${before.queen ? before.queen.type : 'EMPTY'} drone=${before.drone ? before.drone.type : 'EMPTY'} actions=${actions.length}`)
      return { ok: true, kind, dryRun, before, actions, after }
    } finally {
      bot.closeWindow(win)
    }
  })().catch(e => ({ ok: false, error: e.message })).then(async (r) => {
    // Re-sync the pack from a window whose contents came from the server:
    // this one if nothing was clicked, else a fresh re-open. Runs on the error
    // path too: a rejected click leaves the model just as misaligned.
    try {
      if (!isHiveWindow(firstWin)) return r
      if (!clicked) { resyncPackFromHiveWindow(firstWin); return r }
      await sleep(300)
      const fresh = await openHive()
      bot.closeWindow(fresh) // closeWindow copies the window back misaligned; resync after it
      resyncPackFromHiveWindow(fresh)
    } catch (e) { logEvent('apiary', `inventory resync failed: ${e.message}`) }
    return r
  })
}

// Full drone stacks go behind the bee cabin. Dropped at the
// hives she picked them straight back up, so like the poison potatoes they are
// thrown where the work ends and she walks away at once. The cabin's windows
// are not a way through: she goes round the east side on fixed legs (scanned
// clear 2026-10-05: the 2-wide lane x -400/-399 from the front, z 245, to open
// ground behind the back wall, z 236), throws north at (-403.5, 232.5), and
// comes back the same way. Not by pathfinder: it once saw the windows as air.
const BEE_DUMP = { laneX: -399.5, frontZ: 245.5, backZ: 232.5, dumpX: -403.5 }
async function dumpDronesBehindCabin () {
  const full = bot.inventory.slots[BEE_DRONE_PACK_SLOT + 9] // hive-window 26 = player-window 35
  if (!full || full.type !== BEE_DRONE_TYPE || full.count < 64) return { ok: true, skipped: 'drone stack not full' }
  return throwBehindCabin('drones', () => {
    const it = bot.inventory.slots[BEE_DRONE_PACK_SLOT + 9]
    if (!it || it.type !== BEE_DRONE_TYPE) throw new Error('drone stack gone from its slot')
    return [it]
  })
}
// Combs in the pack came out of crowded hive outputs; throw them all out.
async function dumpCombsBehindCabin () {
  const combs = () => bot.inventory.items().filter(i => i.type === BEE_COMB_TYPE)
  if (!combs().length) return { ok: true, skipped: 'no combs' }
  return throwBehindCabin('combs', combs)
}
// Walk the east lane to behind the cabin, throw what pick() returns, walk back.
async function throwBehindCabin (what, pick) {
  const startDeaths = deathCount
  const leg = async (axis, target, direction, yaw, label) => {
    await bot.look(yaw, 0, true)
    const r = await walkUntilAxis({ axis, target, direction, maxMs: 6000, maintainYaw: yaw, bailOnDamage: true })
    if (!r.reached || r.died || deathCount > startDeaths) throw new Error(`${label} leg stopped at (${r.x}, ${r.y}, ${r.z})`)
  }
  try {
    // Open ground between the cross and the cabin front, east of the door.
    await pathTo({ x: BEE_DUMP.laneX, y: 66, z: BEE_DUMP.frontZ }, 0, 12000)
    const p = bot.entity.position
    if (Math.abs(p.x - BEE_DUMP.laneX) > 0.6 || Math.abs(p.z - BEE_DUMP.frontZ) > 1) throw new Error(`did not reach the lane start (${posStr(p)})`)
    await leg('z', BEE_DUMP.backZ, 'lte', 0, 'north up the east lane')
    await leg('x', BEE_DUMP.dumpX, 'lte', Math.PI / 2, 'west behind the cabin')
    await bot.look(0, 0, true) // throw north, away from the wall and the way back
    await sleep(250)
    let n = 0
    for (const it of pick()) { await bot.tossStack(it); n += it.count }
    logEvent('bees', `threw ${n} ${what} behind the bee cabin`)
    // Walk off at once, before the pickup delay runs out.
    await leg('x', BEE_DUMP.laneX, 'gte', -Math.PI / 2, 'back east behind the cabin')
    await leg('z', BEE_DUMP.frontZ, 'gte', Math.PI, 'south down the east lane')
    return { ok: true, dumped: n }
  } catch (e) {
    logEvent('bees', `${what} dump stopped: ${e.message}`)
    return { ok: false, error: e.message }
  }
}

const beeState = { active: false, gen: 0, timer: null, rounds: 0, moves: 0, startedAt: null, lastRoundAt: null, lastError: null, inRound: false, trophySkipDay: null }

function keepBeesStatus () {
  const { timer, ...rest } = beeState
  return { ...rest, nearBeeCross: nearBeeCross(), packFood: beePackFood(), foodRun: beeFoodRun.phase, chores: beeChores.lastNote }
}

function stopKeepBees (reason) {
  const was = beeState.active
  beeState.active = false
  beeState.gen++
  if (beeState.timer) { clearTimeout(beeState.timer); beeState.timer = null }
  // Cabin chores in progress end with the keeper: the abortGen bump stops
  // their current walk and every walk after it.
  if (beeChores.busy) { abortGen++; bot.pathfinder.setGoal(null); logEvent('bee-chores', `stopped with the keeper (${reason})`) }
  if (was) logEvent('bees', `keeper stopped (${reason}) after ${beeState.rounds} rounds, ${beeState.moves} moves`)
  return { ok: true, wasActive: was }
}

function startKeepBees ({ intervalMs } = {}) {
  if (beeState.active) return { ok: false, error: 'already keeping bees', ...keepBeesStatus() }
  if (!nearBeeCross()) return { ok: false, error: 'not at the bee cross — Dad brings Roz here by boat first' }
  beeState.active = true
  beeState.gen++
  beeState.rounds = 0
  beeState.moves = 0
  beeState.startedAt = Date.now()
  beeState.lastError = null
  const every = Number(intervalMs) > 0 ? Number(intervalMs) : BEE_ROUND_MS
  const gen = beeState.gen
  logEvent('bees', `keeper started (round every ${Math.round(every / 1000)}s)`)
  const tick = async () => {
    if (!beeState.active || beeState.gen !== gen) return
    try { await runBeeRound() } catch (e) { beeState.lastError = e.message; logEvent('bees', `round error: ${e.message}`) }
    if (beeState.active && beeState.gen === gen) beeState.timer = setTimeout(tick, every)
  }
  tick()
  return { ok: true, started: true, intervalMs: every }
}

// ── Nueve Reinas: the meadow bee cross by the farm ────────────────────────
// Nine bee houses NW of the farmhouse, pine + balsam fir in BoP meadow. A
// simplified keeper any bot can run (no boat, no cabin chores): check each
// queen and drone slot, refill from that house's own outputs, and discard full
// drone stacks in the potato patch like the poison potatoes. Species are kept
// separate: nothing comes in from outside a house, and a refill prefers
// the house's own species. Starts on request only ("nueve reinas" in chat or
// the `nueve_reinas` ctl); a round every 5 min until stopped. Procedure:
// journal/places/meadow-bee-cross.md.
const MEADOW_HOUSES = [
  { name: 'west outer', x: -308, y: 64, z: 540 }, { name: 'west inner', x: -307, y: 64, z: 540 },
  { name: 'centre', x: -303, y: 64, z: 540 },
  { name: 'north inner', x: -303, y: 64, z: 536 }, { name: 'north outer', x: -303, y: 64, z: 535 },
  { name: 'east inner', x: -299, y: 64, z: 540 }, { name: 'east outer', x: -298, y: 64, z: 540 },
  { name: 'south inner', x: -303, y: 64, z: 544 }, { name: 'south outer', x: -303, y: 64, z: 545 },
]
// Two grass spots between the arms reach every house (≤3.6 blocks), clear of
// the corner trees (solid 388/688 trunks — a 388 trunk suffocated Roz at the cove).
const MEADOW_STAND_NW = { x: -305, y: 63, z: 538 } // west arm, centre, north arm
const MEADOW_STAND_SE = { x: -301, y: 63, z: 542 } // east arm, south arm
const meadowStandFor = (h) => (h.x > -303 || h.z > 540) ? MEADOW_STAND_SE : MEADOW_STAND_NW
const BEE_PRINCESS_TYPE = 4972
const reinasState = { active: false, gen: 0, timer: null, rounds: 0, moves: 0, lastRoundAt: null, lastError: null, inRound: false, lastNote: null }

// The active species is the first UID0 in the genome NBT (chromosome 0).
function beeSpecies (it) {
  const m = it && it.nbt && JSON.stringify(it.nbt).match(/"UID0":\{"type":"string","value":"([^"]+)"\}/)
  return m ? m[1].replace(/^forestry\.species/, '') : null
}

// One bee house: refill an empty queen/drone slot from its own outputs, and lift
// full drone stacks (64, or the drone slot at 64 minus the one kept) into the pack
// for the potato-patch discard. Bee house window: 9 tile slots after the 36
// pack slots (queen, drone, 7 outputs). Pack resync as in tendApiary.
async function tendMeadowHouse (h, dryRun = false) {
  const b = bot.blockAt(new Vec3(h.x, h.y, h.z))
  if (!b || b.type !== 623) return { ok: false, error: `no bee house at (${h.x}, ${h.y}, ${h.z}) (type ${b?.type})` }
  const openHouse = async () => {
    const opened = new Promise((resolve, reject) => {
      const t = setTimeout(() => { bot.removeListener('windowOpen', onOpen); reject(new Error('no window opened')) }, 2500)
      const onOpen = (w) => { clearTimeout(t); resolve(w) }
      bot.once('windowOpen', onOpen)
    })
    await bot.activateBlock(b)
    const w = await opened
    await sleep(400)
    return w
  }
  let clicked = false
  let firstWin = null
  return (async () => {
    const win = firstWin = await openHouse()
    try {
      if (win.slots.length - 36 !== 9) return { ok: false, error: `not a bee house window (${win.slots.length} slots)` }
      const QUEEN = 36, DRONES = 37
      const outputs = [38, 39, 40, 41, 42, 43, 44]
      const queen = win.slots[QUEEN], drone = win.slots[DRONES]
      const houseSpecies = beeSpecies(queen) || beeSpecies(drone)
      const actions = []
      const used = new Set()
      const pick = (type) => {
        const c = outputs.filter(s => !used.has(s) && win.slots[s] && win.slots[s].type === type)
        return c.find(s => houseSpecies && beeSpecies(win.slots[s]) === houseSpecies) ?? c[0]
      }
      const move = async (from, to, label) => {
        actions.push({ move: label })
        used.add(from)
        if (dryRun) return
        clicked = true
        await bot.clickWindow(from, 0, 0)
        await sleep(150)
        await bot.clickWindow(to, 0, 0)
        await sleep(150)
        if (win.selectedItem || bot.inventory.selectedItem) await bot.clickWindow(from, 0, 0)
      }
      if (!queen) {
        const p = pick(BEE_PRINCESS_TYPE)
        if (p != null) await move(p, QUEEN, `${beeSpecies(win.slots[p]) || '?'} princess -> queen slot`)
        else actions.push({ note: 'queen slot empty, no princess in the outputs' })
      }
      if (!drone) {
        const d = pick(BEE_DRONE_TYPE)
        if (d != null) await move(d, DRONES, `${beeSpecies(win.slots[d]) || '?'} drone -> drone slot`)
        else actions.push({ note: 'drone slot empty, no drone in the outputs' })
      }
      const emptyPack = () => [...Array(36).keys()].find(i => !win.slots[i])
      // A full drone slot jams the house: keep 1, the rest go to the discard.
      if (drone && drone.count >= 64) {
        const to = emptyPack()
        if (to == null) actions.push({ note: 'drone slot full but the pack has no empty slot' })
        else {
          actions.push({ discard: `drone slot full: kept 1, ${drone.count - 1} to the discard` })
          if (!dryRun) {
            clicked = true
            await bot.clickWindow(DRONES, 0, 0) // pick up the stack
            await sleep(150)
            await bot.clickWindow(DRONES, 1, 0) // right-click: put one back
            await sleep(150)
            await bot.clickWindow(to, 0, 0) // the rest into an empty pack slot
            await sleep(150)
          }
        }
      }
      // Full drone stacks in the outputs: shift-click them into the pack.
      for (const s of outputs) {
        const it = win.slots[s]
        if (used.has(s) || !it || it.type !== BEE_DRONE_TYPE || it.count < 64) continue
        actions.push({ discard: `full ${beeSpecies(it) || '?'} drone stack from the outputs` })
        if (dryRun) continue
        clicked = true
        await bot.clickWindow(s, 0, 1)
        await sleep(200)
      }
      logEvent('reinas', `${h.name} (${h.x}, ${h.y}, ${h.z})${dryRun ? ' [dry run]' : ''}: queen=${queen ? beeSpecies(queen) || queen.type : 'EMPTY'} drone=${drone ? `${beeSpecies(drone) || drone.type}x${drone.count}` : 'EMPTY'} actions=${actions.length}`)
      return { ok: true, species: houseSpecies, actions }
    } finally {
      bot.closeWindow(win)
    }
  })().catch(e => ({ ok: false, error: e.message })).then(async (r) => {
    try {
      if (!firstWin || firstWin.slots.length - 36 !== 9) return r
      if (!clicked) { resyncPackFromHiveWindow(firstWin); return r }
      await sleep(300)
      const fresh = await openHouse()
      bot.closeWindow(fresh)
      resyncPackFromHiveWindow(fresh)
    } catch (e) { logEvent('reinas', `inventory resync failed: ${e.message}`) }
    return r
  })
}

// Drone stacks of 63+ are discards (a drone slot reset leaves 63). The cove
// keeper's reserve slot is left alone.
const reinasDiscards = () => bot.inventory.items().filter(i => i.type === BEE_DRONE_TYPE && i.count >= 63 && i.slot !== BEE_DRONE_PACK_SLOT + 9)
async function reinasDiscardDrones () {
  if (!reinasDiscards().length) return { ok: true, skipped: 'nothing to discard' }
  // Throw where the work ends and walk off before the pickup delay runs out.
  // Patch approach from the front door, the way the potato harvest goes.
  await pathToSure({ x: -275, y: 64, z: 572 }, 1, 2, 3, 15000)
  if (!await pathToSure(HARVEST_WAYPOINTS.potato_approach, 1, 2, 3, 12000)) return { ok: false, error: `did not reach the potato patch (${posStr(bot.entity.position)})` }
  let n = 0
  for (const it of reinasDiscards()) { await bot.tossStack(it); n += it.count }
  logEvent('reinas', `discarded ${n} drones in the potato patch`)
  await pathToSure({ x: -275, y: 64, z: 572 }, 1, 2, 3, 15000)
  return { ok: true, discarded: n }
}

async function runReinasRound ({ once = false, live = null } = {}) {
  if (reinasState.inRound) return { ok: false, error: 'a round is already running' }
  reinasState.inRound = true
  try { return await runReinasRoundInner(once, live) } finally {
    await takeOffApiaristSuit().catch(e => logEvent('reinas', `apiarist suit: ${e.message}`))
    reinasState.inRound = false
  }
}
async function runReinasRoundInner (once, liveFn) {
  const gen = reinasState.gen
  const live = liveFn || (() => once || (reinasState.active && reinasState.gen === gen))
  if (distanceFromHome() > HOME_RADIUS) { if (!once) stopReinas('away from the farm'); return { ok: false, error: 'not at the farm' } }
  if (taskBusy()) { logEvent('reinas', `round skipped: busy with ${activeTask.name}`); return { ok: false, error: `busy with ${activeTask.name}` } }
  if (bot.isSleeping) return { ok: false, error: 'asleep' }
  await wearApiaristSuit().catch(e => logEvent('reinas', `apiarist suit: ${e.message}`))
  // Bedtime: the cross is outside the farm's auto-sleep radius, so walk her
  // in; auto-sleep takes it from the house. The first round after dawn walks out.
  if (isBedtime()) {
    if (!insideHouse()) { logEvent('reinas', 'bedtime: heading in'); await ensureInsideHouse().catch(e => logEvent('reinas', `heading in: ${e.message}`)) }
    return { ok: false, error: 'bedtime' }
  }
  if ((bot.health ?? 0) < BEE_MIN_HP) { logEvent('reinas', `round skipped: HP ${bot.health}`); return { ok: false, error: `HP ${bot.health}` } }
  if (insideHouse()) await runGoOutside('the bees')
  reinasState.rounds++
  const moves = []
  let stand = null
  let read = 0
  for (const h of MEADOW_HOUSES) {
    if (!live()) return { ok: false, error: 'stopped' }
    if ((bot.health ?? 0) < BEE_MIN_HP || isBedtime()) { logEvent('reinas', `round ${reinasState.rounds} cut short`); break }
    const s = meadowStandFor(h)
    if (s !== stand) {
      if (!await pathToSure(s, 0, 1, 3, 15000)) { logEvent('reinas', `could not reach the stand at (${s.x}, ${s.z}) (${posStr(bot.entity.position)})`); break }
      stand = s
    }
    const r = await tendMeadowHouse(h)
    if (!r.ok) { logEvent('reinas', `${h.name}: ${r.error}`); continue }
    read++
    const did = r.actions.filter(a => a.move || a.discard)
    if (did.length) { moves.push(`${h.name}: ${did.map(a => a.move || a.discard).join(', ')}`); reinasState.moves += did.length }
    for (const a of r.actions) if (a.note) logEvent('reinas', `${h.name}: ${a.note}`)
  }
  reinasState.lastRoundAt = Date.now()
  // "All alive" only when every house was actually read; an unreachable stand
  // breaks the loop early.
  const unread = MEADOW_HOUSES.length - read
  reinasState.lastNote = (moves.length ? moves.join('; ') : (unread ? 'no moves' : 'all nine queens alive')) +
    (unread ? ` (${unread} of ${MEADOW_HOUSES.length} houses not read)` : '')
  logEvent('reinas', `round ${reinasState.rounds} done: ${reinasState.lastNote}`)
  if (live() && !isBedtime()) {
    const d = await reinasDiscardDrones().catch(e => ({ ok: false, error: e.message }))
    if (!d.ok) logEvent('reinas', `discard: ${d.error}`)
  }
  if ((bot.food ?? 20) <= 14) await eatSomething().catch(() => {})
  return { ok: true, round: reinasState.rounds, note: reinasState.lastNote }
}

function reinasStatus () {
  const { timer, ...rest } = reinasState
  return rest
}
function stopReinas (reason) {
  const was = reinasState.active
  reinasState.active = false
  reinasState.gen++
  if (reinasState.timer) { clearTimeout(reinasState.timer); reinasState.timer = null }
  if (was) logEvent('reinas', `keeper stopped (${reason}) after ${reinasState.rounds} rounds, ${reinasState.moves} moves`)
  return { ok: true, wasActive: was }
}
function startReinas ({ intervalMs } = {}) {
  if (reinasState.active) return { ok: false, error: 'already keeping the Nueve Reinas', ...reinasStatus() }
  if (sustainState.active) return { ok: false, error: 'keeping the fire going already tends the bees' }
  if (distanceFromHome() > HOME_RADIUS) return { ok: false, error: 'not at the farm' }
  if (beeState.active) stopKeepBees('nueve reinas')
  reinasState.active = true
  reinasState.gen++
  reinasState.rounds = 0
  reinasState.moves = 0
  reinasState.lastError = null
  const every = Number(intervalMs) > 0 ? Number(intervalMs) : BEE_ROUND_MS
  const gen = reinasState.gen
  logEvent('reinas', `keeper started (round every ${Math.round(every / 1000)}s)`)
  const tick = async () => {
    if (!reinasState.active || reinasState.gen !== gen) return
    try { await runReinasRound() } catch (e) {
      if (e instanceof AbortError) { stopReinas('stop command'); return }
      reinasState.lastError = e.message
      logEvent('reinas', `round error: ${e.message}`)
    }
    if (reinasState.active && reinasState.gen === gen) reinasState.timer = setTimeout(tick, every)
  }
  tick()
  return { ok: true, started: true, intervalMs: every }
}

// One pass over all nine hives, then top up food. Skips the round (does not
// queue it) when another task holds the bot, and cuts it short when HP drops.
// Night does not stop the keeper: at bedtime the round breaks
// off, auto-sleep walks her into the bee cabin, and the first round after dawn
// walks her back out through the door and carries on.
async function runBeeRound () {
  if (beeState.inRound) return
  beeState.inRound = true
  try { await runBeeRoundInner() } finally { beeState.inRound = false }
}
async function runBeeRoundInner () {
  const gen = beeState.gen
  if (!nearBeeCross()) { stopKeepBees('carried away from the bee cross'); return }
  if (taskBusy()) { logEvent('bees', `round skipped: busy with ${activeTask.name}`); return }
  if (bot.isSleeping || isBedtime()) { logEvent('bees', 'round skipped: bedtime'); return }
  // The round holds the task lock, hives and chores both. Without it every
  // idle-time timer saw her as free mid-round and could take the pathfinder
  // (the farm field repair did, 2026-11-16).
  const task = beginTask('bee_round')
  if (!task.allowed) { logEvent('bees', `round skipped: busy with ${task.current}`); return }
  try { await runBeeRoundBody(gen) } finally {
    await takeOffApiaristSuit().catch(e => logEvent('bees', `apiarist suit: ${e.message}`))
    task.end()
  }
}
async function runBeeRoundBody (gen) {
  await wearApiaristSuit().catch(e => logEvent('bees', `apiarist suit: ${e.message}`))
  if (insideBeeCabin()) {
    // First thing each morning, before going outside.
    await collectTrophyNugget().catch(e => logEvent('bees', `trophy nugget: ${e.message}`))
    await beeCabinExit()
    if (insideBeeCabin()) { logEvent('bees', `round skipped: could not leave the bee cabin (${posStr(bot.entity.position)})`); return }
  }
  beeState.rounds++
  const moves = []
  let read = 0
  for (const h of BEE_HIVES) {
    if (!beeState.active || beeState.gen !== gen) return
    if ((bot.health ?? 0) < BEE_MIN_HP) { logEvent('bees', `round ${beeState.rounds} cut short: HP ${bot.health}`); break }
    if (isBedtime()) { logEvent('bees', `round ${beeState.rounds} cut short: bedtime`); break }
    try {
      await pathTo({ x: h.stand.x, y: 68, z: h.stand.z }, 1, 10000)
    } catch (e) {
      if (e instanceof AbortError) { stopKeepBees('stop command'); return }
      throw e
    }
    const r = await tendApiary(h.x, h.y, h.z, false, { combs: 'full' })
    if (!r.ok) { logEvent('bees', `${h.name}: ${r.error}`); continue }
    read++
    const did = (r.actions || []).filter(a => a.move || a.reset)
    if (did.length) {
      moves.push(`${h.name}: ${did.map(a => a.move || a.reset).join(', ')}`)
      beeState.moves += did.length
    }
    for (const a of (r.actions || [])) if (a.note) logEvent('bees', `${h.name}: ${a.note}`)
  }
  beeState.lastRoundAt = Date.now()
  const unread = BEE_HIVES.length - read
  const unreadNote = unread ? ` (${unread} of ${BEE_HIVES.length} hives not read)` : ''
  logEvent('bees', `round ${beeState.rounds} done${moves.length ? ': ' + moves.join('; ') : unread ? ': no moves' : ' (all queens alive)'}${unreadNote}`)
  // The suit stays on through the dumps and the cabin chores and comes off in
  // the round's finally. Right after the hive windows the pack's slot model is
  // scrambled, so a piece taken off now would sit loose in the pack while the
  // throws pick slots from that model.
  if (beeState.active && beeState.gen === gen && !isBedtime() && (bot.health ?? 0) >= BEE_MIN_HP) await dumpDronesBehindCabin()
  // Full comb stacks lifted from the outputs this round go the same way.
  if (beeState.active && beeState.gen === gen && !isBedtime() && (bot.health ?? 0) >= BEE_MIN_HP) await dumpCombsBehindCabin()
  // Trash picked up anywhere (poison potatoes, rotten flesh) goes the same way.
  if (beeState.active && beeState.gen === gen && !isBedtime() && (bot.health ?? 0) >= BEE_MIN_HP) await discardTrash()
  // Forestry saplings never stay in the pack: a few stacks and out they go.
  if (beeState.active && beeState.gen === gen && !isBedtime() && (bot.health ?? 0) >= BEE_MIN_HP) await discardForestrySaplings({ minStacks: BEE_FORESTRY_SAPLING_DUMP_STACKS })
  // Auto-eat stays quiet while hive windows cycle, and the first click after a
  // round is often rejected (the hive windows scramble the slot model), so feed
  // her here and retry once.
  if ((bot.food ?? 20) <= 14) {
    try { await eatSomething() } catch (_) {
      await sleep(2000)
      try { await eatSomething() } catch (e) { logEvent('bees', `eat failed at food=${bot.food}: ${e.message}`) }
    }
  }
  // Keep the pack stocked from the cabin's own chest (see beeRestockFood).
  if (beeState.active && beeState.gen === gen && !isBedtime() && beePackFood() < BEE_PACK_FOOD_MIN) await beeRestockFood()
  // Then the cabin feeds itself: birch, the potato patch, the furnaces.
  if (beeState.active && beeState.gen === gen && !isBedtime() && (bot.health ?? 0) >= BEE_MIN_HP) {
    try { await runBeeCabinChores() } catch (e) {
      if (e instanceof AbortError) { stopKeepBees('stop command'); return }
      logEvent('bee-chores', `error: ${e.message}`)
    }
  }
}

// ── Bee keeper food ────────────────────
// Season 7 her pack ran dry at the cabin and she lost a heart every morning
// (the night skip hurts; only a full stomach heals it back) until she sailed
// home at HP 6 — past 128 baked potatoes in the bee cabin's own chest the whole
// time. Order now: eat from the pack; when the pack runs low, restock from the
// bee cabin chest; only when that chest is empty too, sail home, restock from
// the kitchen chest, and sail back to the bees (the keeper restarts on arrival).
const BEE_CABIN_FOOD_CHEST = { x: -403, y: 66, z: 238 } // bottom double chest, Quesss keeps it stocked
const BEE_PACK_FOOD_MIN = 8    // restock below this many food items in the pack
const BEE_PACK_FOOD_TAKE = 32  // take from the cabin chest
const BEE_HOME_FOOD_TAKE = 64  // take from the kitchen chest on a food run
const BEE_CHEST_RECHECK_MS = 30 * 60 * 1000 // an empty cabin chest is not re-walked every round
const beeFood = { chestEmptyAt: 0 }
const beeFoodRun = { phase: 'idle', busy: false, errors: 0, since: 0 } // idle | home | restock | return

function beeFoodNames () {
  // Baked potatoes first, then bread, then anything cooked. Raw potatoes do not count.
  return ['baked_potato', 'bread', ...EDIBLE_FOODS.filter(n => !['baked_potato', 'bread', 'potato'].includes(n))]
}
function beePackFood () {
  const names = new Set(beeFoodNames())
  return bot.inventory.items().filter(i => names.has(i.name)).reduce((n, i) => n + i.count, 0)
}
async function withdrawFoodFromWindow (win, max) {
  const containerSize = win.slots.length - 36
  let pulled = 0
  const names = []
  // seen = food sitting in the container; error = why a withdraw failed. A
  // failed click used to be swallowed here and reported upstream as "no food
  // left" — with 228 baked potatoes in the bee cabin chest (2026-11-16).
  const wanted = new Set(beeFoodNames())
  let seen = 0
  for (let s = 0; s < containerSize; s++) { const it = win.slots[s]; if (it && wanted.has(it.name)) seen += it.count }
  let error = null
  for (const name of beeFoodNames()) {
    for (let s = 0; s < containerSize && pulled < max; s++) {
      const it = win.slots[s]
      if (!it || it.name !== name || it.count <= 0) continue
      const take = Math.min(it.count, max - pulled)
      try { await win.withdraw(it.type, it.metadata, take) } catch (e) { error = e.message; break }
      pulled += take
      if (!names.includes(name)) names.push(name)
    }
    if (pulled >= max || error) break
  }
  return { pulled, names, seen, error }
}
async function eatToFull () {
  for (let i = 0; i < 4 && (bot.food ?? 20) < 20; i++) {
    try { await eatSomething(); await sleep(500) } catch (_) { break }
  }
}
async function restockFromBeeCabinChest () {
  if (!insideBeeCabin()) {
    if (!nearBeeCabinDoor()) await pathToSure(BEE_CABIN_DOORSTEP, 0, 1.5, 3, 10000).catch(() => false)
    if (!nearBeeCabinDoor()) return { ok: false, pulled: 0, error: `could not reach the cabin door (${posStr(bot.entity.position)})` }
    await beeCabinEnter()
    if (!insideBeeCabin()) return { ok: false, pulled: 0, error: `could not get into the cabin (${posStr(bot.entity.position)})` }
  }
  // Inside the door; the chest is two blocks north. The next round walks her out.
  await pathTo(BEE_CABIN_DOOR_IN, 0, 6000).catch(() => false)
  const b = bot.blockAt(new Vec3(BEE_CABIN_FOOD_CHEST.x, BEE_CABIN_FOOD_CHEST.y, BEE_CABIN_FOOD_CHEST.z))
  if (!b || !/chest/.test(b.name)) return { ok: false, pulled: 0, error: `no chest at ${posStr(BEE_CABIN_FOOD_CHEST)} (found "${b?.name}")` }
  // Food in the chest but nothing taken is a failed click, not an empty chest
  // (the first click after the hive windows is often rejected): try once more
  // with a fresh window, and say what went wrong instead of "no food left".
  const before = beePackFood()
  let r
  for (let attempt = 1; attempt <= 2; attempt++) {
    const win = await bot.openContainer(b)
    try { r = await withdrawFoodFromWindow(win, BEE_PACK_FOOD_TAKE) } finally { bot.closeWindow(win) }
    await sleep(400)
    // Count by what reached the pack: a rejected click can still move the items.
    const got = beePackFood() - before
    if (got > 0) { r.pulled = got; if (!r.names.length) r.names = ['food'] }
    if (r.pulled > 0 || !r.seen) break
    if (bot.inventory.emptySlotCount() === 0) break // a fresh window can't fix a full pack
    logEvent('bees', `bee cabin chest: ${r.seen} food inside but the withdraw failed (${r.error || 'nothing moved'}), attempt ${attempt}/2`)
    await sleep(1500)
  }
  if (!r.pulled && r.seen) return { ok: false, pulled: 0, names: [], error: `${r.seen} food inside but none could be taken (${r.error || 'nothing moved'})` }
  return { ok: r.pulled > 0, pulled: r.pulled, names: r.names }
}
async function beeRestockFood () {
  const had = beePackFood()
  if (had > 0 && beeFood.chestEmptyAt && Date.now() - beeFood.chestEmptyAt < BEE_CHEST_RECHECK_MS) return
  // mineflayer's window.withdraw refuses when the pack has no EMPTY slot, even
  // if a baked-potato stack has room ("Unable to withdraw, Bot inventory is
  // full."). Make room first: Forestry saplings never stay in the pack, so
  // any stack of them goes.
  if (bot.inventory.emptySlotCount() === 0) {
    await discardForestrySaplings({ minStacks: 1 }).catch(e => logEvent('bees', `make room for food: ${e.message}`))
    if (bot.inventory.emptySlotCount() === 0) {
      logEvent('bees', `bee cabin chest: pack is full (no empty slot, no Forestry saplings to throw out) — food not restocked (pack has ${had})`)
      return
    }
  }
  let r
  try { r = await restockFromBeeCabinChest() } catch (e) { r = { ok: false, pulled: 0, error: e.message } }
  if (r.pulled > 0) {
    beeFood.chestEmptyAt = 0
    logEvent('bees', `took ${r.pulled} ${r.names.join('/')} from the bee cabin chest (pack had ${had})`)
    await eatToFull()
    return
  }
  if (!r.error) beeFood.chestEmptyAt = Date.now()
  logEvent('bees', `bee cabin chest: ${r.error || 'no food left'} (pack has ${had})`)
  // Raw potatoes are emergency food: eatSomething falls back
  // to them, and the chores bake them, so she only sails home with none left.
  if (!r.error && had === 0) {
    const raw = countItem('potato')
    if (raw > 0) logEvent('bees', `no cooked food — living on ${raw} raw potatoes while the south furnace bakes`)
    else scheduleBeeFoodRun('pack and bee cabin chest both empty')
  }
}

// The food run is a small state machine stepped by the 5 s timer, so each leg
// waits for its own conditions: daylight to sail, the bed at night, the task
// lock. A failed voyage stops the run and leaves her where she is (operator decides).
// stop / stand down: a food run waiting for first light must not sail anyway.
function cancelBeeFoodRun (reason) {
  if (beeFoodRun.phase === 'idle') return
  logEvent('bees', `food run cancelled at phase ${beeFoodRun.phase} (${reason})`)
  beeFoodRun.phase = 'idle'
}
function scheduleBeeFoodRun (why) {
  if (beeFoodRun.phase !== 'idle') return
  beeFoodRun.phase = 'home'
  beeFoodRun.errors = 0
  beeFoodRun.since = Date.now()
  logEvent('bees', `food run: ${why} — sailing home for food, then back to the bees`)
  try { say('My pack and the cabin chest are both empty. I will sail home for food and come back to the bees.') } catch (_) {}
}
async function tryBeeFoodRun () {
  if (beeFoodRun.phase === 'idle' || beeFoodRun.busy) return
  if (!bot.entity || bot.isSleeping || isBedtime() || taskBusy() || beeState.inRound || foodSafetyBusy) return
  beeFoodRun.busy = true
  try {
    if (beeFoodRun.phase === 'home') {
      if (beeVoyageTooLate('boat')) return // sails at first light
      const r = await runBeeVoyageHome()
      if (!r.ok) { logEvent('bees', `food run: voyage home stopped (${r.error}) — operator decides`); beeFoodRun.phase = 'idle'; return }
      beeFoodRun.phase = 'restock'
    }
    if (beeFoodRun.phase === 'restock') {
      // The voyage ends its own task on landing; hold one here so food safety
      // and idle wander don't share the walk to the kitchen chest.
      const task = beginTask('bee-food', 'kitchen restock')
      if (!task.allowed) return
      try {
        const win = await openChest()
        let r
        try { r = await withdrawFoodFromWindow(win, BEE_HOME_FOOD_TAKE) } finally { bot.closeWindow(win) }
        if (!r.pulled) {
          logEvent('bees', 'food run: no food in the kitchen chest either — staying home')
          try { say('The kitchen chest has no food either. I will stay at the farm.') } catch (_) {}
          beeFoodRun.phase = 'idle'
          return
        }
        logEvent('bees', `food run: took ${r.pulled} ${r.names.join('/')} from the kitchen chest`)
        await eatToFull()
        beeFoodRun.phase = 'return'
      } finally { task.end() }
    }
    if (beeFoodRun.phase === 'return') {
      if (beeVoyageTooLate('farm')) return // sails back at first light
      const r = await runBeeVoyage()
      beeFoodRun.phase = 'idle'
      logEvent('bees', r.arrived || r.already ? 'food run: back at the bees, keeper running' : `food run: voyage back stopped (${r.error}) — operator decides`)
    }
  } catch (e) {
    beeFoodRun.errors++
    logEvent('bees', `food run (${beeFoodRun.phase}) error ${beeFoodRun.errors}/3: ${e.message}`)
    if (e.name === 'AbortError' || beeFoodRun.errors >= 3) beeFoodRun.phase = 'idle'
  } finally {
    beeFoodRun.busy = false
  }
}

// ── Bee cabin chores: birch → charcoal → baked potatoes ────────────────────
// Run by the keeper after each round, so the cabin feeds itself. Every step
// was proven by hand the same day (journal/places/bee-cabin.md):
//  - Birch: two trees by the cove, felled top-down once regrown, then the
//    saplings swept and the stumps replanted. ONLY birch (log metadata 2) goes
//    in the furnaces, and only birch is ever dug: the cabin walls are spruce logs.
//  - North furnace = charcoal: birch logs in. Half of each charcoal batch stays
//    as its own fuel and half feeds the south furnace; past a stack, the chest.
//  - South furnace = potatoes: raw potatoes beyond a seed reserve go in, baked
//    potatoes come out. Baked is the food; raw is for emergencies only.
//  - Potato patch beside the cabin: right-click harvest (the server replants).
//  - Saplings: a full stack in the pack → half into Roz's chest. A full stack in
//    the chest → north furnace fuel, after its charcoal moves to the south furnace.
const BEE_BIRCH_TREES = [ // soilY = the block the trunk stands on; stand = where every log is in reach
  { trunk: { x: -425, z: 267 }, soilY: 64, stand: { x: -426, y: 65, z: 266 }, plantStand: { x: -426, y: 65, z: 268 } },
  { trunk: { x: -436, z: 263 }, soilY: 64, stand: { x: -435, y: 65, z: 262 }, plantStand: { x: -435, y: 65, z: 264 } },
  { trunk: { x: -423, z: 247 }, soilY: 65, stand: { x: -424, y: 66, z: 246 }, plantStand: { x: -424, y: 66, z: 248 } }, // north of the cane field
  { trunk: { x: -431, z: 255 }, soilY: 65, stand: { x: -430, y: 66, z: 254 }, plantStand: { x: -430, y: 66, z: 256 } }, // west of the cane field
]
const BIRCH_META = 2
const CHARCOAL_META = 1
const BIRCH_READY_LOGS = 5            // a regrown birch has 5–7
const BEE_NORTH_FURNACE = { x: -407, y: 66, z: 239 } // charcoal
const BEE_SOUTH_FURNACE = { x: -407, y: 66, z: 240 } // potatoes
const BEE_FURNACE_STAND = { x: -405, y: 66, z: 240 } // both furnaces and the chest in reach
const BEE_POTATO_PATCH = { xMin: -399, xMax: -397, zMin: 236, zMax: 241, cropY: 66 } // on modded farmland (type 1062)
const BEE_PATCH_RIPE_SHARE = 0.85     // same trigger as the farm fields
const BEE_SEED_POTATOES = 32          // raw potatoes kept back for replanting
const BEE_PACK_BAKED_MAX = 128        // more than this goes into Roz's chest
const BEE_CHORES_OUTDOOR_LATEST = 11000 // birch + patch take ~2 min; done well before dusk
const BEE_FURNACE_VISIT_MS = 10 * 60 * 1000
const BEE_CHEST_BAKED_ENOUGH = 64      // with this many baked in Roz's chest, the patch is left to grow
// Balls of fur (unknown item 9809): the lighthouse cats shed them and Roz picks
// them up while keeping bees. A full stack goes into her chest.
// Unknown items get stackSize 1 from prismarine-item, so "a stack" is counted
// as 64 across the pack instead.
const BALL_OF_FUR_TYPE = 9809
function furCount () {
  return bot.inventory.items().filter(i => i.type === BALL_OF_FUR_TYPE).reduce((n, i) => n + i.count, 0)
}
function fullFurStack () { return furCount() >= 64 }
// Shift-click every pack stack of a modded item type into the open container.
// win.deposit can't move these: mineflayer asserts the type is in its registry.
async function quickMoveType (win, type) {
  let moved = 0
  for (let s = win.inventoryStart; s < win.inventoryEnd; s++) {
    const it = win.slots[s]
    if (!it || it.type !== type) continue
    // A "Server rejected transaction" here is usually benign — the stack still
    // moves (coffee beans, 2026-11-08: 31 reached the chest, but the throw
    // skipped the seed toss and the walk home). Count by what left the pack.
    const before = win.slots.slice(win.inventoryStart, win.inventoryEnd).filter(i => i && i.type === type).reduce((n, i) => n + i.count, 0)
    await benignClick('container', `quick-move slot ${s}`, () => bot.clickWindow(s, 0, 1))
    await sleep(150)
    const after = win.slots.slice(win.inventoryStart, win.inventoryEnd).filter(i => i && i.type === type).reduce((n, i) => n + i.count, 0)
    moved += Math.max(0, before - after)
  }
  return moved
}

// Charcoal lives down the chest's right-hand column, blocks on top and loose
// charcoal under them — not wherever deposit() lands it.
// Loose charcoal found where a block stack belongs is lifted out first and
// re-stowed below. Returns { blocks, loose } moved from the pack.
const CHARCOAL_BLOCK_TYPE = 9703 // learned 2026-10-09; charcoalBlockType confirms it live
// Stow a chest column top-down by tier: every stack of tiers[0] above every
// stack of tiers[1], and so on (charcoal: block over loose; gold: block over
// ingot over nugget). A lower-tier stack found where a higher tier belongs is
// lifted into the pack and re-stowed in its own turn. Each move survives a
// rejected click and tries once more after the resync — one rejection used to
// abort the whole stow (live 2026-10-11, twice running). `col` is 0-based
// (8 = the right-hand column). Returns the count moved per tier.
async function stowColumn (win, col, tiers) {
  const slots = []
  for (let s = col; s < win.inventoryStart; s += 9) slots.push(s)
  const tierOf = it => it ? tiers.findIndex(t => t(it)) : -1
  const packSlots = pred => {
    const out = []
    for (let s = win.inventoryStart; s < win.inventoryEnd; s++) if (pred(win.slots[s])) out.push(s)
    return out
  }
  const place = async (from, to) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ok = await benignClick('bee-chores', 'stowColumn', async () => {
        await bot.clickWindow(from, 0, 0); await sleep(150)
        await bot.clickWindow(to, 0, 0); await sleep(150)
        if (win.selectedItem || bot.inventory.selectedItem) { await bot.clickWindow(from, 0, 0); await sleep(150) }
      })
      if (ok || !win.slots[from]) return
    }
  }
  const moved = tiers.map(() => 0)
  // Consolidate: a tier split over several column slots with room left (the
  // stackSize bug of 2026-10-11 left single charcoal blocks one per slot) is
  // lifted into the pack, and the placement below merges it back into full
  // stacks from the top.
  // Full stacks are never lifted: a stack cannot hold more than 64, so new
  // items start a stack underneath. Lifting the full 64 too
  // was what the server kept rejecting, and how a stack ended on the floor.
  for (let k = 0; k < tiers.length; k++) {
    const partial = slots.filter(s => tiers[k](win.slots[s]) && win.slots[s].count < 64)
    if (partial.length < 2) continue
    for (const s of partial) await benignClick('bee-chores', 'stowColumn consolidate', async () => { await bot.clickWindow(s, 0, 1); await sleep(150) })
  }
  for (let k = 0; k < tiers.length; k++) {
    // Start under the lowest stack of any higher tier, so order holds.
    let i0 = 0
    for (let i = 0; i < slots.length; i++) { const t = tierOf(win.slots[slots[i]]); if (t >= 0 && t < k) i0 = i + 1 }
    for (const from of packSlots(tiers[k])) {
      let n = win.slots[from]?.count || 0
      for (let i = i0; i < slots.length && n > 0 && win.slots[from]; i++) {
        const at = tierOf(win.slots[slots[i]])
        if (at > k) await benignClick('bee-chores', 'stowColumn lift', async () => { await bot.clickWindow(slots[i], 0, 1); await sleep(150) })
        const here = win.slots[slots[i]]
        if (here && !(tiers[k](here) && here.count < 64)) continue // 64: modded items report no real stackSize (live 2026-10-11)
        await place(from, slots[i])
        const left = tiers[k](win.slots[from]) ? win.slots[from].count : 0
        moved[k] += n - left; n = left
      }
    }
  }
  return moved
}
async function stowCharcoalColumn (win) {
  const blockType = charcoalBlockType ?? CHARCOAL_BLOCK_TYPE
  const [blocks, loose] = await stowColumn(win, 8, [
    it => !!it && it.type === blockType,
    it => !!it && it.name === 'coal' && it.metadata === CHARCOAL_META,
  ])
  return { blocks, loose }
}

// The Zombie Pigman Trophy on top of the north furnace: a
// right-click gives one gold nugget per day. Roz claims it the first time she
// is inside the cabin each world day — straight after waking, before her first
// round takes her out — and stores it down the chest column just left of the
// charcoal (column 8) via storeGold, which compresses nines.
const BEE_TROPHY = { x: -407, y: 67, z: 239 }
async function collectTrophyNugget () {
  const day = bot.time?.day
  if (day == null || beeState.trophyDay === day) return
  // Odd-days-vs-cooldown experiment: leave one day's claim
  // untouched so the next click lands on an even morning >30 min later.
  if (beeState.trophySkipDay === day) { beeState.trophyDay = day; logEvent('bees', `trophy nugget: skipped day ${day} (experiment)`); return }
  const trophy = blockAtPos(BEE_TROPHY)
  if (!trophy || trophy.name === 'air') { beeState.trophyDay = day; logEvent('bees', `trophy nugget: no trophy at ${posStr(BEE_TROPHY)}`); return }
  await pathTo(BEE_FURNACE_STAND, 0, 6000)
  const before = countItem('gold_nugget')
  await bot.activateBlock(trophy)
  // The nugget can land well after 600ms: a claim was once logged "none today"
  // while the nugget sat in the pack unstowed (2026-10-13). Wait up to 2s.
  for (let t = 0; t < 2000 && countItem('gold_nugget') <= before; t += 200) await sleep(200)
  const got = countItem('gold_nugget') - before
  beeState.trophyDay = day // one per day: an empty click means it is already claimed
  if (got <= 0) { logEvent('bees', 'trophy nugget: none today (already claimed?)'); return }
  const note = await storeGold()
  logEvent('bees', `trophy nugget: +${got}; ${note}`)
}
// Gold lives down the chest column just left of the charcoal (column 8),
// compressed like the charcoal: nine nuggets make an ingot,
// nine ingots a block; blocks on top, then ingots, then nuggets. Crafting only
// happens once a tier reaches nine — otherwise the pack's gold is just stowed.
async function storeGold () {
  const notes = []
  let chestNug = 0, chestIng = 0
  await withCabinChest(async win => { chestNug = chestCount(win, 'gold_nugget'); chestIng = chestCount(win, 'gold_ingot') })
  const nug = chestNug + countItem('gold_nugget')
  const ing = chestIng + countItem('gold_ingot') + Math.floor(nug / 9)
  if (nug >= 9 || ing >= 9) {
    await withCabinChest(async win => {
      for (const name of ['gold_nugget', 'gold_ingot']) {
        const n = chestCount(win, name)
        if (n > 0) await chestMove('withdraw', () => win.withdraw(bot.registry.itemsByName[name].id, null, n))
      }
    })
    await sleep(400)
    try {
      const ingots = (await craftNine('gold_nugget', null, 'gold nuggets')).made
      if (ingots) notes.push(`${ingots} gold ingot${ingots === 1 ? '' : 's'} crafted`)
      const blocks = (await craftNine('gold_ingot', null, 'gold ingots')).made
      if (blocks) notes.push(`${blocks} gold block${blocks === 1 ? '' : 's'} crafted`)
    } catch (e) {
      logEvent('bees', `gold crafting: ${e.message}`)
      notes.push(`gold crafting failed: ${e.message}`)
    }
    await sleep(400)
  }
  let moved = [0, 0, 0]
  await withCabinChest(async win => {
    moved = await stowColumn(win, 7, [
      it => !!it && it.name === 'gold_block',
      it => !!it && it.name === 'gold_ingot',
      it => !!it && it.name === 'gold_nugget',
    ])
  })
  const [b, i, n] = moved
  notes.push(`stowed ${[b && `${b} block`, i && `${i} ingot`, n && `${n} nugget`].filter(Boolean).join(', ') || 'nothing'} in column 8`)
  return notes.join(', ')
}

// Sugar cane lives down the chest column left of the gold (column 7),
// compressed like the gold: nine cane make a sugar cane block (a modded item,
// type 7966; each craft re-reads it from the table's output). Blocks on top,
// loose cane under them. Crafting only happens once there are nine.
const CANE_BLOCK_TYPE = 7966
let caneBlockType = CANE_BLOCK_TYPE
async function storeSugarCane () {
  const notes = []
  let chestCane = 0
  await withCabinChest(async win => { chestCane = chestCount(win, 'reeds') })
  if (chestCane + countItem('reeds') >= 9) {
    if (chestCane > 0) {
      await withCabinChest(async win => {
        await chestMove('withdraw', () => win.withdraw(bot.registry.itemsByName.reeds.id, null, chestCane))
      })
      await sleep(400)
    }
    try {
      const { made, outType } = await craftNine('reeds', null, 'sugar cane')
      if (made) {
        caneBlockType = outType
        logEvent('bee-chores', `crafted ${made} sugar cane block${made === 1 ? '' : 's'} (type ${outType})`)
        notes.push(`${made} sugar cane block${made === 1 ? '' : 's'} crafted`)
      }
    } catch (e) {
      logEvent('bee-chores', `sugar cane crafting: ${e.message}`)
      notes.push(`sugar cane crafting failed: ${e.message}`)
    }
    await sleep(400)
  }
  let moved = [0, 0]
  await withCabinChest(async win => {
    moved = await stowColumn(win, 6, [
      it => !!it && caneBlockType != null && it.type === caneBlockType,
      it => !!it && it.name === 'reeds',
    ])
  })
  const [b, c] = moved
  notes.push(`stowed ${[b && `${b} cane block`, c && `${c} cane`].filter(Boolean).join(', ') || 'nothing'} in column 7`)
  return notes.join(', ')
}

// Forestry saplings are discarded; only birch saplings get stored.
// The corner trees drop them: one item id, a
// genome each, so they never stack. On 2026-11-16 they filled 27 of her 36
// slots, and for a whole session not one birch log could be picked up. They
// are never kept and never put in a chest (the 2026-10-11 "into the cabin
// chest to sort" routine is retired): they go behind the cabin like
// the drones. Birch saplings are vanilla and stay in the pack.
const FORESTRY_SAPLING_TYPE = 4730
const BEE_FORESTRY_SAPLING_DUMP_STACKS = 4 // the keeper throws them out once she holds this many stacks
async function discardForestrySaplings ({ minStacks = 1 } = {}) {
  const mine = () => bot.inventory.items().filter(i => i.type === FORESTRY_SAPLING_TYPE)
  if (mine().length < minStacks) return { ok: true, dumped: 0, skipped: 'no forestry saplings to discard' }
  if (!nearBeeCross() && !insideBeeCabin()) return { ok: false, error: 'not at the bee cross' }
  if (isBedtime()) return { ok: false, error: 'bedtime' }
  // She waits out the gap between rounds inside, so step out first (2026-10-26).
  if (insideBeeCabin()) await beeCabinExit()
  if (insideBeeCabin()) return { ok: false, error: `could not leave the bee cabin (${posStr(bot.entity.position)})` }
  return throwBehindCabin('forestry saplings', mine)
}
// "Empty saplings" (chat and ctl): the same discard, as its own task.
async function emptySaplings () {
  if (beeState.inRound || beeChores.busy) return { ok: false, error: 'busy with the bees — ask again after this round' }
  const t = startTask('empty_saplings')
  if (!t.allowed) return { ok: false, error: `busy with ${t.current}` }
  try {
    const r = await discardForestrySaplings()
    if (!r.ok) return r
    const left = bot.inventory.items().filter(i => i.type === FORESTRY_SAPLING_TYPE).length
    return { ok: true, moved: r.dumped || 0, left }
  } finally {
    endTask('empty_saplings')
  }
}

// Charcoal blocks: one charcoal on each of the nine grid
// spaces makes one block, for storage. The block is modded (an unknown item),
// so its type is learned from the table's output the first time she crafts.
const BEE_CRAFTING_TABLE = { x: -404, y: 66, z: 238 }
let charcoalBlockType = null
// Craft every nine of one item into its compressed form on the cabin table,
// one per grid space (charcoal → charcoal block; gold nugget → ingot → block).
// Returns { made, outType }.
async function craftNine (name, meta, label) {
  const isSrc = it => !!it && it.name === name && (meta == null || it.metadata === meta)
  const times = Math.floor(countItem(name, meta) / 9)
  if (times <= 0) return { made: 0, outType: null }
  const table = blockAtPos(BEE_CRAFTING_TABLE)
  if (!table || table.name !== 'crafting_table') throw new Error(`no crafting table at ${posStr(BEE_CRAFTING_TABLE)}`)
  const win = await openBench(table)
  const layout = benchLayout(win)
  const srcSlot = () => win.slots.find((it, i) => i >= layout.invStart && isSrc(it))
  let made = 0, outType = null
  try {
    await sleep(250)
    if (!layout.vanilla) throw new Error(`cabin table opened a ${win.slots.length}-slot window, not a vanilla table`)
    await benchClearGrid(win, layout)
    for (let b = 0; b < times; b++) {
      for (let s = layout.gridFirst; s <= layout.gridLast; s++) {
        if (!win.selectedItem) {
          const src = srcSlot()
          if (!src) throw new Error(`ran out of ${label} mid-grid`)
          await bot.clickWindow(src.slot, 0, 0) // pick up the stack
          await sleep(120)
        }
        await bot.clickWindow(s, 1, 0) // right-click: one on this space
        await sleep(120)
      }
      let out = null
      for (let waited = 0; !out && waited < 1500; waited += 250) {
        await sleep(250)
        out = win.slots[layout.output]
      }
      if (!out) throw new Error(`nine ${label} gave no output after 1.5s`)
      if (isSrc(out)) throw new Error(`output is still ${label}`)
      outType = out.type
      await bot.clickWindow(layout.output, 0, 1) // shift-click the result into the pack
      await sleep(200)
      made++
    }
  } finally {
    if (win.selectedItem) {
      const back = srcSlot()
      if (back) { await bot.clickWindow(back.slot, 0, 0).catch(() => {}); await sleep(120) } else await benchSafeCursorDump(win, layout)
    }
    await benchClearGrid(win, layout).catch(() => {})
    win.close()
  }
  return { made, outType }
}
async function craftCharcoalBlocks () {
  const { made, outType } = await craftNine('coal', CHARCOAL_META, 'charcoal')
  if (!made) return 0
  charcoalBlockType = outType
  logEvent('bee-chores', `crafted ${made} charcoal block${made === 1 ? '' : 's'} (type ${charcoalBlockType})`)
  return made
}
const beeChores = { busy: false, gen: 0, chestBaked: null, lastFurnaceAt: 0, birchHarvests: 0, logsCut: 0, patchHarvests: 0, lastNote: null, lastError: null }

function countItem (name, meta = null) {
  return bot.inventory.items().filter(i => i.name === name && (meta == null || i.metadata === meta)).reduce((n, i) => n + i.count, 0)
}
function packItem (name, meta = null) {
  return bot.inventory.items().find(i => i.name === name && (meta == null || i.metadata === meta))
}
function isBirchLog (b) { return !!b && b.name === 'log' && (b.metadata & 3) === BIRCH_META }
// The trunk's birch logs, bottom up, starting on the soil. Empty = sapling or nothing.
function birchLogYs (t) {
  const ys = []
  for (let y = t.soilY + 1; y <= t.soilY + 12; y++) {
    if (!isBirchLog(bot.blockAt(new Vec3(t.trunk.x, y, t.trunk.z)))) break
    ys.push(y)
  }
  return ys
}
function birchStatus () {
  return BEE_BIRCH_TREES.map(t => {
    const above = bot.blockAt(new Vec3(t.trunk.x, t.soilY + 1, t.trunk.z))
    return { trunk: t.trunk, logs: birchLogYs(t).length, sapling: above?.name === 'sapling' }
  })
}
// Every birch log anywhere in the trunk column (a log left behind by a dig the
// server ignored floats above the new sapling; live 2026-10-07 at y 68).
function birchColumnYs (t) {
  const ys = []
  for (let y = t.soilY + 1; y <= t.soilY + 12; y++) if (isBirchLog(bot.blockAt(new Vec3(t.trunk.x, y, t.trunk.z)))) ys.push(y)
  return ys
}
// Top-down, and every dig checked: the server can ignore one while the client
// says done, which leaves a log standing, keeps the leaves alive, and the logs
// cut above it land on the leaves out of reach (4 of 5 lost, 2026-10-07).
// The tops: always start at the very top and work down. The
// server allows a dig when (eyeY − (y+0.5))² + h² < 36, eyes 1.5 above the feet.
// From the ground stand (feet one above the soil, diagonal, h ≈ 1.4) that
// reaches 7 above the soil, a full 7-log birch. A taller trunk: she steps up
// onto the base log FIRST (feet two above the soil, straight under, reaches 8
// above it), cuts top-down from there, steps back down, and the base log comes
// last. Heights are counted from each tree's own soil level.
// Live 2026-10-07: 7 above the soil failed from the ground stand on the first
// try, so the computed edge is not dependable; 7-log trunks step up too.
const BIRCH_GROUND_REACH_ABOVE_SOIL = 6
async function cutBirchLogs (t, ys, label) {
  let cut = 0
  for (const y of ys) {
    const at = new Vec3(t.trunk.x, y, t.trunk.z)
    const b = bot.blockAt(at)
    if (!isBirchLog(b)) continue // birch only, re-checked on every block
    // Retry this block before moving down: the top comes first, always.
    let gone = false
    for (let tryNo = 1; tryNo <= 3 && !gone; tryNo++) {
      const cur = bot.blockAt(at)
      if (!isBirchLog(cur)) { gone = true; break }
      try { await bot.dig(cur) } catch (e) { logEvent('bee-chores', `birch log at y ${y} not cut (${label}, try ${tryNo}): ${e.message}`) }
      await sleep(250)
      gone = !isBirchLog(bot.blockAt(at))
    }
    if (gone) cut++
    else { logEvent('bee-chores', `birch log at y ${y} still standing after 3 tries (${label}) — stopping here, top first`); break }
  }
  return cut
}
// The client can show air where the server still has a log (a dig it ignored,
// or a log the client never received), anywhere in the trunk, not just the top.
// After the cut, swing at every spot of the column, top down, that looks like
// air: on real air the dig is a no-op; on a hidden log the server either breaks
// it or sends the log back, and the next ground pass cuts what came back.
async function swingAtUnseenLogs (t, top) {
  await sleep(800)
  for (let y = top + 1; y > t.soilY + 1; y--) {
    const b = bot.blockAt(new Vec3(t.trunk.x, y, t.trunk.z))
    if (b?.name !== 'air') continue
    try { await bot.dig(b) } catch (_) { /* nothing there is the common case */ }
    await sleep(250)
  }
  await sleep(800)
}
async function fellBirch (t) {
  beeChoresGo()
  const baseY = t.soilY + 1
  const column = () => birchColumnYs(t).reverse() // top first
  const top = birchColumnYs(t).slice(-1)[0]
  if (top == null) return 0
  let cut = 0
  const baseIsLog = isBirchLog(bot.blockAt(new Vec3(t.trunk.x, baseY, t.trunk.z)))
  if (top > t.soilY + BIRCH_GROUND_REACH_ABOVE_SOIL && baseIsLog) {
    if (await pathTo({ x: t.trunk.x, y: baseY + 1, z: t.trunk.z }, 0, 12000)) {
      for (let pass = 0; pass < 2; pass++) cut += await cutBirchLogs(t, column().filter(y => y > baseY), `from the base, pass ${pass + 1}`)
    } else logEvent('bee-chores', `could not step up onto the birch base at ${t.trunk.x},${t.trunk.z} — cutting from the ground`)
  }
  if (!(await pathTo(t.stand, 0, 15000))) return cut
  for (let pass = 0; pass < 3 && birchColumnYs(t).length; pass++) cut += await cutBirchLogs(t, column(), `ground pass ${pass + 1}`)
  // Hidden logs: sweep the whole column, cut whatever the server sends back,
  // and sweep again until the column stays empty.
  for (let sweep = 1; sweep <= 3; sweep++) {
    await swingAtUnseenLogs(t, top)
    if (!birchColumnYs(t).length) break
    logEvent('bee-chores', `birch at ${t.trunk.x},${t.trunk.z}: hidden logs came back at y ${birchColumnYs(t).join(',')} (sweep ${sweep})`)
    cut += await cutBirchLogs(t, column(), `hidden-log pass ${sweep}`)
  }
  const left = birchColumnYs(t)
  if (left.length) logEvent('bee-chores', `birch at ${t.trunk.x},${t.trunk.z}: ${left.length} log(s) left standing at y ${left.join(',')}`)
  return cut
}
async function sweepBirchDrops () {
  for (let pass = 0; pass < 2; pass++) {
    const items = Object.values(bot.entities).filter(e => e.name === 'item' && e.position &&
      Math.abs(e.position.y - 65) <= 6 &&
      BEE_BIRCH_TREES.some(t => Math.hypot(e.position.x - t.trunk.x, e.position.z - t.trunk.z) <= 14))
    if (!items.length) return
    for (const e of items) {
      if (e.isValid === false) continue
      beeChoresGo()
      await pathTo({ x: Math.floor(e.position.x), y: Math.floor(e.position.y), z: Math.floor(e.position.z) }, 0, 8000)
    }
  }
}
async function replantBirch (t) {
  beeChoresGo()
  const soil = bot.blockAt(new Vec3(t.trunk.x, t.soilY, t.trunk.z))
  const above = bot.blockAt(new Vec3(t.trunk.x, t.soilY + 1, t.trunk.z))
  if (!soil || !above || above.name !== 'air') return false
  const sap = packItem('sapling', BIRCH_META)
  if (!sap) { logEvent('bee-chores', `no birch sapling to replant ${posStr({ ...t.trunk, y: t.soilY + 1 })}`); return false }
  await pathTo(t.plantStand, 0, 12000)
  await bot.equip(sap, 'hand')
  try { await bot.placeBlock(soil, new Vec3(0, 1, 0)) } catch (_) { /* the block update can lag; check below */ }
  await sleep(300)
  return bot.blockAt(new Vec3(t.trunk.x, t.soilY + 1, t.trunk.z))?.name === 'sapling'
}
async function birchChores () {
  // Ready = a regrown trunk, or logs left floating over a sapling from a bad pass.
  const ready = BEE_BIRCH_TREES.filter(t => birchLogYs(t).length >= BIRCH_READY_LOGS ||
    (birchColumnYs(t).length > 0 && !birchLogYs(t).length))
  const bare = BEE_BIRCH_TREES.filter(t => bot.blockAt(new Vec3(t.trunk.x, t.soilY + 1, t.trunk.z))?.name === 'air')
  if (!ready.length && !bare.length) return null
  const logsBefore = countItem('log', BIRCH_META)
  let cut = 0
  let planted = 0
  // Each tree is finished (felled, drops gathered, sapling in) before the next.
  for (const t of ready) {
    const n = await fellBirch(t)
    cut += n
    if (n) { await sleep(1500); await sweepBirchDrops() } // leaves go, drops fall
    // No sapling under a trunk that is still standing.
    if (!birchColumnYs(t).length && await replantBirch(t)) planted++
  }
  await sleep(300)
  const gained = countItem('log', BIRCH_META) - logsBefore
  if (cut && gained < cut) logEvent('bee-chores', `birch: cut ${cut} but picked up ${gained} — ${cut - gained} not collected`)
  for (const t of BEE_BIRCH_TREES) if (!ready.includes(t) && await replantBirch(t)) planted++
  if (cut) { beeChores.birchHarvests++; beeChores.logsCut += cut }
  await clearHand().catch(() => {})
  return `birch: ${cut} logs cut (${gained} collected) from ${ready.length} tree${ready.length === 1 ? '' : 's'}, ${planted} replanted, ${countItem('sapling', BIRCH_META)} saplings in the pack`
}

function patchTiles () {
  const tiles = []
  for (let x = BEE_POTATO_PATCH.xMin; x <= BEE_POTATO_PATCH.xMax; x++) {
    for (let z = BEE_POTATO_PATCH.zMin; z <= BEE_POTATO_PATCH.zMax; z++) tiles.push({ x, y: BEE_POTATO_PATCH.cropY, z })
  }
  return tiles
}
function patchStatus () {
  let crops = 0, ripe = 0, empty = 0
  for (const p of patchTiles()) {
    const b = bot.blockAt(new Vec3(p.x, p.y, p.z))
    if (b?.name === 'potatoes') { crops++; if (b.metadata === 7) ripe++ } else if (b?.name === 'air') empty++
  }
  return { crops, ripe, empty }
}
async function potatoPatchChores () {
  const s = patchStatus()
  // No need to dig more while the chest is well stocked.
  // An unknown count (null until the first furnace visit after a restart)
  // counts as stocked: a restart once dug a full patch with 250+ baked in the
  // chest (2026-10-09). The furnace visit reads the real count.
  const stocked = beeChores.chestBaked == null || beeChores.chestBaked >= BEE_CHEST_BAKED_ENOUGH
  const harvest = !stocked && s.ripe > 0 && s.ripe >= Math.ceil(s.crops * BEE_PATCH_RIPE_SHARE)
  if (!harvest && !s.empty) return null
  const before = countItem('potato')
  let picked = 0
  if (harvest) {
    for (const p of patchTiles()) {
      beeChoresGo()
      const b = bot.blockAt(new Vec3(p.x, p.y, p.z))
      if (b?.name !== 'potatoes' || b.metadata !== 7) continue
      await pathTo(p, 1, 6000)
      try { await bot.activateBlock(b); picked++ } catch (e) { logEvent('bee-chores', `patch ${p.x},${p.z}: ${e.message}`) }
    }
    for (const p of patchTiles()) { beeChoresGo(); await pathTo(p, 0, 4000) } // drops can land a block away
    beeChores.patchHarvests++
  }
  const trash = bot.inventory.items().filter(isTrash).reduce((n, i) => n + i.count, 0)
  if (trash && !(await discardTrash()).ok) logEvent('bee-chores', `kept ${trash} trash: dump failed`)
  // Fill any bare tile from the pack (right-click replants, so these are rare).
  let sown = 0
  for (const p of patchTiles()) {
    beeChoresGo()
    const crop = bot.blockAt(new Vec3(p.x, p.y, p.z))
    const soil = bot.blockAt(new Vec3(p.x, p.y - 1, p.z))
    if (crop?.name !== 'air' || !soil || soil.type !== 1062) continue
    const seed = packItem('potato')
    if (!seed) break
    await pathTo(p, 1, 6000)
    await bot.equip(seed, 'hand')
    try { await bot.placeBlock(soil, new Vec3(0, 1, 0)) } catch (_) {}
    await sleep(200)
    if (bot.blockAt(new Vec3(p.x, p.y, p.z))?.name === 'potatoes') sown++
  }
  await clearHand().catch(() => {})
  return `potato patch: ${picked} harvested (+${countItem('potato') - before} raw), ${sown} sown`
}

// ── Sugar cane field by the bee cabin ────────────────────
// Southwest of the cabin, beside the birches: rows of cane on the ground at
// y 66 with water between them. A harvest breaks the SECOND block of each cane
// that has grown to two or more; the canes above it drop with it. The bottom
// block is never touched, so every cane grows back.
const BEE_CANE_FIELD = { xMin: -428, xMax: -419, zMin: 251, zMax: 262, yMin: 64, yMax: 68 }
const CANE_MAX_HEIGHT = 3
const BEE_CANE_TALL_SHARE = 0.25 // harvest once this share of the canes is 2+ tall
function caneColumns () {
  const cols = []
  const f = BEE_CANE_FIELD
  for (let x = f.xMin; x <= f.xMax; x++) {
    for (let z = f.zMin; z <= f.zMax; z++) {
      for (let y = f.yMin; y <= f.yMax; y++) {
        const b = bot.blockAt(new Vec3(x, y, z))
        if (b?.name !== 'reeds') continue
        if (bot.blockAt(new Vec3(x, y - 1, z))?.name === 'reeds') continue // not the bottom block
        let h = 1
        while (h < 8 && bot.blockAt(new Vec3(x, y + h, z))?.name === 'reeds') h++
        cols.push({ x, y, z, height: h })
        break
      }
    }
  }
  return cols
}
function caneStatus () {
  const cols = caneColumns()
  const tall = cols.filter(c => c.height >= 2).length
  return { canes: cols.length, tall, maxed: cols.filter(c => c.height >= CANE_MAX_HEIGHT).length, packCane: countItem('reeds') }
}
async function sugarCaneChores () {
  const cols = caneColumns()
  const tall = cols.filter(c => c.height >= 2)
  if (!tall.length) return null
  const due = tall.some(c => c.height >= CANE_MAX_HEIGHT) || tall.length >= Math.ceil(cols.length * BEE_CANE_TALL_SHARE)
  if (!due) return null
  const before = countItem('reeds')
  await clearHand().catch(() => {})
  let cut = 0
  for (const c of tall) {
    if (isBedtime()) break
    beeChoresGo()
    const second = bot.blockAt(new Vec3(c.x, c.y + 1, c.z))
    if (second?.name !== 'reeds') continue
    await pathTo({ x: c.x, y: c.y, z: c.z }, 2, 6000).catch(rethrowAbort)
    try { await bot.dig(second); cut++ } catch (e) { logEvent('bee-chores', `cane at ${posStr(c)} not cut: ${e.message}`) }
  }
  if (cut) {
    await sleep(800)
    // The drops fall inside the bottom blocks, which have no collision.
    for (const c of tall) { beeChoresGo(); await pathTo({ x: c.x, y: c.y, z: c.z }, 0, 4000).catch(rethrowAbort) }
    for (let pass = 0; pass < 2; pass++) {
      const f = BEE_CANE_FIELD
      const items = Object.values(bot.entities).filter(e => e.name === 'item' && e.position && e.isValid !== false &&
        e.position.x >= f.xMin - 2 && e.position.x <= f.xMax + 3 && e.position.z >= f.zMin - 2 && e.position.z <= f.zMax + 3 &&
        e.position.y >= f.yMin - 1 && e.position.y <= f.yMax + 1)
      if (!items.length) break
      for (const e of items) {
        beeChoresGo()
        await pathTo({ x: Math.floor(e.position.x), y: Math.floor(e.position.y), z: Math.floor(e.position.z) }, 0, 5000).catch(rethrowAbort)
      }
    }
    beeChores.caneHarvests = (beeChores.caneHarvests || 0) + 1
  }
  return `sugar cane: ${cut} of ${cols.length} cut (+${countItem('reeds') - before} cane, ${countItem('reeds')} in the pack)`
}

async function ensureInsideBeeCabin () {
  if (insideBeeCabin()) return true
  if (!nearBeeCabinDoor()) await pathToSure(BEE_CABIN_DOORSTEP, 0, 1.5, 3, 10000).catch(() => false)
  if (!nearBeeCabinDoor()) return false
  await beeCabinEnter()
  return insideBeeCabin()
}
// "Server rejected transaction" is benign here as at the hopper: the item
// usually moves anyway (live 2026-10-07 the chores stopped on one with the
// potatoes already in). Log it, let the pack catch up, carry on.
function chestMove (label, fn) { return benignClick('bee-chores', label, fn) }
function withFurnace (pos, fn) {
  return withContainer(pos, fn, { furnace: true, expect: /furnace/ })
}
function withCabinChest (fn) {
  return withContainer(BEE_CABIN_FOOD_CHEST, fn, { expect: /chest/ })
}
function chestCount (win, name, meta) {
  const size = win.slots.length - 36
  let n = 0
  for (let s = 0; s < size; s++) { const it = win.slots[s]; if (it && it.name === name && (meta == null || it.metadata === meta)) n += it.count }
  return n
}
// Room in a furnace's fuel slot for charcoal (0 when it holds something else).
function charcoalRoom (fuel) {
  if (!fuel) return 64
  return fuel.name === 'coal' && fuel.metadata === CHARCOAL_META ? 64 - fuel.count : 0
}
async function putCharcoalFuel (f, want) {
  const c = packItem('coal', CHARCOAL_META)
  const n = Math.min(want, charcoalRoom(f.fuelItem()), countItem('coal', CHARCOAL_META))
  if (!c || n <= 0) return 0
  await chestMove('putFuel', () => f.putFuel(c.type, CHARCOAL_META, n))
  return n
}
// Saplings kept in the pack for replanting (both birches once went
// unreplanted with an empty pack). The pack's own saplings never burn:
// sapling fuel comes from the chest's surplus (fuelWithSaplings below).
const BIRCH_SAPLING_RESERVE = 16
const BIRCH_SAPLING_FUEL = false // putSaplingFuel: feeding the pack's spare saplings, off
// Fuel order in both cabin furnaces: birch saplings while the chest holds more
// than two full stacks, then sugar cane blocks, then charcoal as the fallback.
const SAPLING_FUEL_ABOVE = 128 // chest saplings past this are fuel
const SAPLING_FUEL_LOW = 16    // a sapling fuel slot below this is topped back up to a stack
const SAPLING_SMELTS = 0.5     // items cooked per sapling: it burns 100 ticks, an item cooks in 200
const isBirchSapling = it => !!it && it.name === 'sapling' && it.metadata === BIRCH_META
// One furnace onto sapling fuel: a full stack comes out of the chest, the
// furnace's current fuel (cane blocks or charcoal) comes out and goes back to
// the chest, and the saplings go in. A slot already on saplings is only topped
// up once it runs low. Returns a note, or null when nothing changed.
async function fuelWithSaplings (label, pos) {
  let fuel = null
  await withFurnace(pos, async f => { fuel = f.fuelItem() })
  if (isBirchSapling(fuel) && fuel.count >= SAPLING_FUEL_LOW) return null
  const want = 64 - (isBirchSapling(fuel) ? fuel.count : 0)
  const packBefore = countItem('sapling', BIRCH_META)
  await withCabinChest(async win => {
    if (chestCount(win, 'sapling', BIRCH_META) <= SAPLING_FUEL_ABOVE) return
    await chestMove('withdraw', () => win.withdraw(packItem('sapling', BIRCH_META)?.type ?? 6, BIRCH_META, want))
  })
  await sleep(400) // the pack catches up once the chest window closes
  if (countItem('sapling', BIRCH_META) <= packBefore) return null
  let out = null, put = 0
  await withFurnace(pos, async f => {
    const cur = f.fuelItem()
    if (cur && !isBirchSapling(cur)) {
      const was = { count: cur.count, cane: isCaneBlock(cur), name: cur.name }
      // A rejected takeFuel leaves the window out of step: stop here, the
      // saplings go back to the chest below and the next pass retries.
      if (!await chestMove('takeFuel', () => f.takeFuel())) return
      out = was
    }
    const now = f.fuelItem()
    if (now && !isBirchSapling(now)) return
    const n = Math.min(64 - (now?.count || 0), countItem('sapling', BIRCH_META) - BIRCH_SAPLING_RESERVE)
    if (n <= 0) return
    const before = now?.count || 0
    await chestMove('putFuel', () => f.putFuel(packItem('sapling', BIRCH_META).type, BIRCH_META, n))
    await sleep(200)
    const after = f.fuelItem()
    put = isBirchSapling(after) ? after.count - before : 0
  })
  await sleep(400)
  // The old fuel and any saplings past what the pack held before go back.
  await withCabinChest(async win => {
    if (bot.inventory.items().some(isCaneBlock)) await chestMove('stowCane', () => stowColumn(win, 6, [isCaneBlock, it => !!it && it.name === 'reeds']))
    if (countItem('coal', CHARCOAL_META) > 0) await chestMove('stowCharcoal', () => stowCharcoalColumn(win))
    const extra = countItem('sapling', BIRCH_META) - Math.max(packBefore, BIRCH_SAPLING_RESERVE)
    if (extra > 0) await chestMove('deposit', () => win.deposit(packItem('sapling', BIRCH_META).type, BIRCH_META, extra))
  })
  const parts = []
  if (out) parts.push(`${out.count} ${out.cane ? 'cane blocks' : out.name === 'coal' ? 'charcoal' : out.name} out of the ${label} fuel slot to the chest`)
  if (put > 0) parts.push(`${put} saplings fuel the ${label} furnace`)
  return parts.length ? parts.join(', ') : null
}
// The north furnace burns birch saplings first; charcoal only once they run
// out. Charcoal sitting in its fuel slot comes out to make
// room — the south furnace takes it later in this pass.
async function putSaplingFuel (f, notes) {
  if (!BIRCH_SAPLING_FUEL) return
  const spare = countItem('sapling', BIRCH_META) - BIRCH_SAPLING_RESERVE
  if (spare <= 0) return
  let fuel = f.fuelItem()
  if (fuel && fuel.name === 'coal') {
    const got = fuel.count
    // A rejected takeFuel leaves the window out of step with the server, and
    // the sapling clicks that follow then fail too, stranding the stack on the
    // cursor (live 2026-10-13, twice). Skip saplings this pass; the next one
    // starts from a fresh window.
    if (!await chestMove('takeFuel', () => f.takeFuel())) return
    notes.push(`${got} charcoal out of the north fuel slot`)
    fuel = f.fuelItem()
  }
  if (fuel && fuel.name !== 'sapling') return
  const n = Math.min(64 - (fuel?.count || 0), spare)
  if (n <= 0) return
  // Placed one at a time by hand, not with f.putFuel: a rejected putFuel
  // click twice burned the replanting reserve (7 saplings lost at 15:38Z, 4 at
  // 18:25Z on 2026-10-11 — both passes logged "putFuel: server rejected").
  // Pick the stack up once, right-click one sapling per click onto the fuel
  // slot, then put the rest back where it came from.
  const FUEL_SLOT = 1
  let from = -1
  for (let s = f.inventoryStart; s < f.inventoryEnd; s++) {
    const it = f.slots[s]
    if (it && it.name === 'sapling' && it.metadata === BIRCH_META) { from = s; break }
  }
  if (from < 0) return
  // Counted from the window's own pack slots: bot.inventory only catches up
  // once the window closes (see the charcoal note in furnaceChores).
  const packSaplings = () => {
    let c = 0
    for (let s = f.inventoryStart; s < f.inventoryEnd; s++) { const it = f.slots[s]; if (it && it.name === 'sapling' && it.metadata === BIRCH_META) c += it.count }
    return c
  }
  const before = packSaplings()
  await benignClick('bee-chores', 'saplingFuel pick', async () => { await bot.clickWindow(from, 0, 0); await sleep(150) })
  for (let i = 0; i < n && (f.selectedItem || bot.inventory.selectedItem); i++) {
    await benignClick('bee-chores', 'saplingFuel place', async () => { await bot.clickWindow(FUEL_SLOT, 1, 0); await sleep(120) })
  }
  if (f.selectedItem || bot.inventory.selectedItem) await benignClick('bee-chores', 'saplingFuel return', async () => { await bot.clickWindow(from, 0, 0); await sleep(150) })
  await sleep(300)
  const used = before - packSaplings()
  notes.push(`${used} sapling${used === 1 ? '' : 's'} fuel the north furnace`)
  // Never below the replanting reserve: if the clicks over-delivered, take
  // the fuel slot's saplings back (the next pass re-feeds the spare ones).
  if (packSaplings() < BIRCH_SAPLING_RESERVE && f.fuelItem()?.name === 'sapling') {
    await chestMove('takeFuel', () => f.takeFuel())
    notes.push(`reserve fell below ${BIRCH_SAPLING_RESERVE} — fuel saplings taken back`)
  }
}
// Sugar cane blocks are the cabin furnaces' fuel after surplus saplings;
// charcoal is the fallback.
// The chest's cane column keeps its partial stack: one full stack is taken
// only when the chest holds more than a full stack's worth, and only when a
// fuel slot is empty or low on cane. While cane is on hand or spare in the
// chest, no charcoal goes in: a charcoal fuel slot burns down and takes cane
// on a later pass, and new charcoal goes to the chest as blocks.
const CANE_FUEL_LOW = 16      // a cane fuel slot below this takes more
const CANE_BLOCK_SMELTS = 1.5 // items cooked per cane block: it burns 300 ticks, an item cooks in 200 (charcoal: 1600, 8 items)
function isCaneBlock (it) { return !!it && caneBlockType != null && it.type === caneBlockType }
function caneBlockCount () { return bot.inventory.items().filter(isCaneBlock).reduce((n, i) => n + i.count, 0) }
function wantsCane (fuel) { return !fuel || (isCaneBlock(fuel) && fuel.count < CANE_FUEL_LOW) }
// Items a fuel slot can still cook, not counting the item burning now.
function fuelSmelts (fuel) {
  if (!fuel) return 0
  if (fuel.name === 'coal') return fuel.count * 8
  if (isCaneBlock(fuel)) return Math.floor(fuel.count * CANE_BLOCK_SMELTS)
  if (isBirchSapling(fuel)) return Math.floor(fuel.count * SAPLING_SMELTS)
  return 0
}
// Opens the chest; takes one full stack of cane blocks when the chest has more
// than a stack and `need` is set. Returns { spare, took }.
async function takeCaneFromChest (need) {
  let spare = false, took = 0
  await withCabinChest(async win => {
    let total = 0, full = -1
    for (let s = 0; s < win.inventoryStart; s++) {
      const it = win.slots[s]
      if (!isCaneBlock(it)) continue
      total += it.count
      if (it.count >= 64) full = s // the lowest full stack, so the column top stays put
    }
    spare = total > 64 && full >= 0
    if (!spare || !need || caneBlockCount() > 0) return
    const packCane = () => win.slots.slice(win.inventoryStart, win.inventoryEnd).filter(isCaneBlock).reduce((n, i) => n + i.count, 0)
    const before = packCane()
    await chestMove('takeCane', async () => { await bot.clickWindow(full, 0, 1); await sleep(200) })
    took = packCane() - before
  })
  return { spare, took }
}
// Shift-click pack cane blocks into an open furnace (the server routes fuel to
// the fuel slot). Only onto an empty or cane slot: onto charcoal the click
// just shuffles the pack. Returns how many reached the fuel slot.
async function putCaneFuel (f) {
  const fuel = f.fuelItem()
  if (caneBlockCount() === 0 || (fuel && !isCaneBlock(fuel)) || (fuel?.count || 0) >= 64) return 0
  const before = fuel?.count || 0
  await quickMoveType(f, caneBlockType)
  await sleep(200)
  if (isCaneBlock(f.inputItem())) logEvent('bee-chores', 'cane blocks went to the furnace input, not the fuel slot')
  const now = f.fuelItem()
  return isCaneBlock(now) ? now.count - before : 0
}
function logCaneBurn (label, f) {
  if (isCaneBlock(f.fuelItem()) && f.totalFuel) logEvent('bee-chores', `${label} furnace burn time: ${f.totalFuel} ticks per fuel item (cane in the fuel slot)`)
}
async function furnaceChores () {
  const notes = []
  // Fuel plan: cane blocks when there are any to spare, charcoal otherwise;
  // surplus saplings, when the chest has them, replace both at the end of the pass.
  const fuelOf = async pos => (await peekContainer(pos, { furnace: true, expect: /furnace/ }))[1] || null
  const needCane = wantsCane(await fuelOf(BEE_NORTH_FURNACE)) || wantsCane(await fuelOf(BEE_SOUTH_FURNACE))
  const cane = await takeCaneFromChest(needCane)
  if (cane.took) notes.push(`${cane.took} cane blocks from the chest`)
  await sleep(400) // the pack catches up once the chest window closes
  const charcoalFuel = !cane.spare && caneBlockCount() === 0
  // North: birch in, charcoal out.
  await withFurnace(BEE_NORTH_FURNACE, async f => {
    const logs = packItem('log', BIRCH_META)
    const inp = f.inputItem()
    if (logs && (!inp || isBirchLog(inp))) {
      const n = Math.min(countItem('log', BIRCH_META), 64 - (inp?.count || 0))
      if (n > 0) { await chestMove('putInput', () => f.putInput(logs.type, BIRCH_META, n)); notes.push(`${n} birch in`) }
    }
    const out = f.outputItem()
    if (out && out.name === 'coal') { const got = out.count; await chestMove('takeOutput', () => f.takeOutput()); notes.push(`${got} charcoal out`) }
    await putSaplingFuel(f, notes)
  })
  // Half the charcoal goes back in as this furnace's own fuel for the next
  // batch. Reopened: the taken charcoal only shows in the pack once the
  // window has closed (live 2026-10-07: kept 1 of 24, then 0 of 6). Saplings,
  // once they are its fuel, leave no room and everything goes south.
  await sleep(300)
  const half = Math.ceil(countItem('coal', CHARCOAL_META) / 2)
  if (charcoalFuel && half > 0) {
    await withFurnace(BEE_NORTH_FURNACE, async f => {
      const kept = await putCharcoalFuel(f, half)
      if (kept) notes.push(`${kept} charcoal kept north`)
    })
  }
  // South: fuel in (cane first), baked out, raw potatoes in up to what the fuel can cook.
  await withFurnace(BEE_SOUTH_FURNACE, async f => {
    const caned = await putCaneFuel(f)
    if (caned) notes.push(`${caned} cane blocks south`)
    const fed = charcoalFuel ? await putCharcoalFuel(f, 64) : 0
    if (fed) notes.push(`${fed} charcoal south`)
    logCaneBurn('south', f)
    const out = f.outputItem()
    if (out && out.name === 'baked_potato') { const got = out.count; await chestMove('takeOutput', () => f.takeOutput()); notes.push(`${got} baked out`) }
    const inp = f.inputItem()
    const canCook = fuelSmelts(f.fuelItem()) + ((f.fuel || 0) > 0 ? 8 : 0) - (inp?.count || 0)
    const spare = countItem('potato') - BEE_SEED_POTATOES
    const raw = packItem('potato')
    // Same stock rule as the patch: with the chest well stocked (or its
    // count not yet read), raw potatoes stay raw and no fuel is spent on them.
    const chestStocked = beeChores.chestBaked == null || beeChores.chestBaked >= BEE_CHEST_BAKED_ENOUGH
    if (raw && !chestStocked && (!inp || inp.name === 'potato')) {
      const n = Math.min(spare, 64 - (inp?.count || 0), canCook)
      if (n > 0) { await chestMove('putInput', () => f.putInput(raw.type, 0, n)); notes.push(`${n} raw potatoes in`) }
    }
  })
  // North gets the cane the south furnace did not need.
  await sleep(300)
  if (caneBlockCount() > 0) {
    await withFurnace(BEE_NORTH_FURNACE, async f => {
      const caned = await putCaneFuel(f)
      if (caned) notes.push(`${caned} cane blocks north`)
      logCaneBurn('north', f)
    })
  }
  // Roz's chest: overflow charcoal and baked potatoes, the sapling stock.
  await sleep(400) // let the pack catch up with the furnace moves
  // Overflow charcoal is stored as blocks: take the chest's loose charcoal,
  // craft every nine into a block, and only the remainder goes back loose.
  if (countItem('coal', CHARCOAL_META) > 0) {
    await withCabinChest(async win => {
      const loose = chestCount(win, 'coal', CHARCOAL_META)
      if (loose > 0) await chestMove('withdraw', () => win.withdraw(packItem('coal', CHARCOAL_META).type, CHARCOAL_META, loose))
    })
    await sleep(400)
    try {
      const made = await craftCharcoalBlocks()
      if (made) notes.push(`${made} charcoal block${made === 1 ? '' : 's'} crafted`)
    } catch (e) {
      logEvent('bee-chores', `charcoal blocks: ${e.message}`)
      notes.push(`charcoal blocks failed: ${e.message}`)
    }
    await sleep(400)
  }
  const surplusBaked = countItem('baked_potato') - BEE_PACK_BAKED_MAX
  const charcoalLeft = countItem('coal', CHARCOAL_META)
  const saplings = countItem('sapling', BIRCH_META)
  let chestSaplings = 0
  await withCabinChest(async win => {
    if (charcoalLeft > 0 || bot.inventory.items().some(i => i.type === (charcoalBlockType ?? CHARCOAL_BLOCK_TYPE))) {
      let m = { blocks: 0, loose: 0 }
      await chestMove('stowCharcoal', async () => { m = await stowCharcoalColumn(win) })
      if (m.blocks) notes.push(`${m.blocks} charcoal blocks to the chest`)
      if (m.loose) notes.push(`${m.loose} charcoal to the chest`)
    }
    if (bot.inventory.items().some(isCaneBlock)) {
      let m = [0, 0]
      await chestMove('stowCane', async () => { m = await stowColumn(win, 6, [isCaneBlock, it => !!it && it.name === 'reeds']) })
      if (m[0]) notes.push(`${m[0]} cane blocks back to the chest`)
    }
    if (surplusBaked > 0) { await chestMove('deposit', () => win.deposit(packItem('baked_potato').type, 0, surplusBaked)); notes.push(`${surplusBaked} baked to the chest`) }
    if (saplings >= 64) { await chestMove('deposit', () => win.deposit(packItem('sapling', BIRCH_META).type, BIRCH_META, 32)); notes.push('32 saplings to the chest') }
    if (fullFurStack()) {
      let n = 0
      await chestMove('quickMove', async () => { n = await quickMoveType(win, BALL_OF_FUR_TYPE) })
      notes.push(`${n} balls of fur to the chest`)
    }
    chestSaplings = chestCount(win, 'sapling', BIRCH_META)
    beeChores.chestBaked = chestCount(win, 'baked_potato', 0)
  })
  // Surplus saplings burn first, in both furnaces (see fuelWithSaplings).
  if (chestSaplings > SAPLING_FUEL_ABOVE) {
    for (const [label, pos] of [['north', BEE_NORTH_FURNACE], ['south', BEE_SOUTH_FURNACE]]) {
      await sleep(300)
      const msg = await fuelWithSaplings(label, pos)
      if (msg) notes.push(msg)
    }
  }
  // Keep the north furnace's own reserve, whatever the clicks did: a rejected
  // putFuel once left it 1 charcoal while 8 ended up south (live 2026-10-07).
  // Below 8 there, with plenty south, move charcoal back north. Only while
  // charcoal is the fuel: on cane, a charcoal slot is left to burn down.
  let northFuel = 0, southFuel = 0, northOther = false
  if (charcoalFuel) {
    await sleep(300)
    await withFurnace(BEE_NORTH_FURNACE, async f => {
      const fu = f.fuelItem()
      northOther = !!fu && fu.name !== 'coal'
      northFuel = fu && fu.name === 'coal' ? fu.count : 0
    })
    await withFurnace(BEE_SOUTH_FURNACE, async f => { const fu = f.fuelItem(); southFuel = fu && fu.name === 'coal' ? fu.count : 0 })
  }
  if (charcoalFuel && !northOther && northFuel < 8 && southFuel > 16) {
    await withFurnace(BEE_SOUTH_FURNACE, async f => { await chestMove('takeFuel', () => f.takeFuel()) })
    await sleep(300)
    const pack = countItem('coal', CHARCOAL_META)
    const want = Math.min(16 - northFuel, pack)
    let moved = 0
    await withFurnace(BEE_NORTH_FURNACE, async f => { moved = await putCharcoalFuel(f, want) })
    await sleep(300)
    await withFurnace(BEE_SOUTH_FURNACE, async f => { await putCharcoalFuel(f, 64) })
    await sleep(300)
    const left = countItem('coal', CHARCOAL_META)
    if (left > 0) await withCabinChest(async win => { await chestMove('deposit', () => win.deposit(packItem('coal', CHARCOAL_META).type, CHARCOAL_META, left)) })
    notes.push(`north reserve topped up from the south (${northFuel} → ~${northFuel + moved})`)
  }
  beeChores.lastFurnaceAt = Date.now()
  return notes.length ? `furnaces: ${notes.join(', ')}` : 'furnaces: nothing to do'
}

// One pass of cabin chores. Outdoors only in good daylight with no hostiles at
// her level; the furnaces when there is wood to load, a full sapling stack, or
// the last visit is 10 min old. Leaves her inside; the next round walks her out.
async function runBeeCabinChores ({ force = false } = {}) {
  if (beeChores.busy) return { ok: false, error: 'chores already running' }
  if (!nearBeeCross()) return { ok: false, error: 'not at the bee cross' }
  if (bot.isSleeping || isBedtime()) return { ok: false, error: 'bedtime' }
  beeChores.busy = true
  beeChores.gen = abortGen
  const notes = []
  try {
    const t = bot.time?.timeOfDay ?? 0
    const outdoorOk = t < BEE_CHORES_OUTDOOR_LATEST && hostilesNearby(16).length === 0 && (bot.health ?? 0) >= BEE_MIN_HP
    if (outdoorOk) {
      if (insideBeeCabin()) await beeCabinExit()
      if (!insideBeeCabin()) {
        const b = await birchChores(); if (b) notes.push(b)
        beeChoresGo()
        if (!isBedtime()) { const c = await sugarCaneChores(); if (c) notes.push(c) }
        beeChoresGo()
        if (!isBedtime()) { const p = await potatoPatchChores(); if (p) notes.push(p) }
      }
    }
    const due = force || countItem('log', BIRCH_META) > 0 || countItem('sapling', BIRCH_META) >= 64 || fullFurStack() || countItem('reeds') > 0 ||
      Date.now() - beeChores.lastFurnaceAt >= BEE_FURNACE_VISIT_MS
    beeChoresGo()
    if (due && !isBedtime()) {
      if (await ensureInsideBeeCabin()) {
        await pathTo(BEE_FURNACE_STAND, 0, 6000)
        notes.push(await furnaceChores())
        if (countItem('reeds') > 0 && !isBedtime()) {
          try { notes.push(await storeSugarCane()) } catch (e) { notes.push(`sugar cane not stored: ${e.message}`) }
        }
      } else notes.push(`furnaces skipped: could not get into the cabin (${posStr(bot.entity.position)})`)
    }
    // A replant-only pass (nothing cut, furnaces not due) once left her at the
    // far birch, and the next round stopped the keeper as "carried away" (2026-10-23).
    // The near birch is inside the cross radius (30) but outside the cabin's
    // sleep radius (22): a pass ending there just before dusk left her under
    // the tree all night, five nights out of five (2026-11-16). Always finish
    // inside the sleep radius.
    beeChoresGo()
    if (!insideBeeCabin() && sleepPlaceHere()?.name !== 'bee-cabin') await pathTo({ x: BEE_DUMP.laneX, y: 66, z: BEE_DUMP.frontZ }, 1, 20000)
    beeChores.lastNote = notes.join('; ') || 'nothing to do'
    beeChores.lastError = null
    logEvent('bee-chores', beeChores.lastNote)
    return { ok: true, note: beeChores.lastNote }
  } catch (e) {
    if (e instanceof AbortError) throw e
    beeChores.lastError = e.message
    logEvent('bee-chores', `stopped: ${e.message}`)
    return { ok: false, error: e.message }
  } finally {
    beeChores.busy = false
    await clearHand().catch(() => {})
  }
}
// The cabin chores remember the abortGen they started under: a stop or a
// keeper stop between two walks ends the pass at its next step, not only a
// walk already under way.
function beeChoresGo () { if (beeChores.busy && abortGen !== beeChores.gen) throw new AbortError() }
function beeChoresStatus () {
  const { busy, ...rest } = beeChores
  return { busy, ...rest, birch: birchStatus(), patch: patchStatus(), cane: caneStatus(), pack: {
    baked: countItem('baked_potato'), raw: countItem('potato'), charcoal: countItem('coal', CHARCOAL_META),
    saplings: countItem('sapling', BIRCH_META), birchLogs: countItem('log', BIRCH_META) } }
}

// ── Bee voyage: "tend the bees" ────────────────────
// The general routine, any bot: work out where it is, get to the bee cross
// (by boat from the farm port when at the farm), then start the keeper. The
// keeper already breaks off at dusk, sleeps in the bee cabin and walks out at
// dawn. Legs and landing are the solo runs of 2026-09-30/10-01/10-03, every
// water leg 0 corrections (journal/places/boat-route-bee-cove.md).
// Voyage trace: every step goes to bot.log as [voyage]. Other bots' logs live
// on other machines, so for a debugging session VOYAGE_CHAT_TRACE=1 in .env
// also says each step in chat as "[voyage] …" (off by
// default).
const VOYAGE_CHAT_TRACE = process.env.VOYAGE_CHAT_TRACE === '1'
let voyageTraceActive = false
function voyageNote (msg) {
  logEvent('voyage', msg)
  if (VOYAGE_CHAT_TRACE) { try { say(`[voyage] ${msg}`) } catch (_) {} }
}
function voyageLegNote (i, n, leg, r) {
  const p = r.pos ? `(${(+r.pos.x).toFixed(0)}, ${(+r.pos.z).toFixed(0)})` : '?'
  voyageNote(`leg ${i + 1}/${n} ${leg.note}: ${r.result} at ${p}, ${r.corrections ?? '?'} corrections`)
}
function voyagePosStr () {
  const p = bot.entity?.position
  return p ? `(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})` : '(?)'
}

const PORT_TO_BEE_COVE_LEGS = [
  { x: -246, z: 518, throttle: 0.7, note: 'up the river' },
  { x: -239, z: 497, throttle: 0.7, note: 'under the bridge' },
  { x: -272, z: 454, throttle: 0.7, note: 'open ocean' },
  { x: -401, z: 351, throttle: 0.8, note: 'south of the ice sheet' },
  { x: -421, z: 319, throttle: 0.8, note: 'into the cove' },
  { x: -418.5, z: 298, throttle: 0.3, note: 'off the dock end' },
]
// Then north up the dock's west side: the boat grounds by the z 289 torch post
// (-418.4, 289.6), and a walk east straight after the dismount steps her onto
// the planks (2026-10-03). Walk at once — a pause (pathTo, a bare sneak) lets
// her drop in. If she does go in, the tread-water reflex holds her at the
// surface and the same walk east climbs her out onto the planks, exactly as at
// the farm port on 2026-10-05. Treading water matters on every docking.
const BEE_DOCK_PUSH = { x: -418.4, z: 285.5 }
const BEE_DOCK_LANDING = { x: -415, y: 63, z: 280 } // stone at the head of the dock, walking home
const BEE_DOCK_PLANKS_X = -416.0
const BEE_DOCK_CLEAR_Z = 288.6 // where the 10-03 landing came ashore (the old z 289 post line)
const BEE_SHORE_POINT_Z = 280.6 // stone at the head of the dock
const BEE_SAND_ABOVE_STAIRS = { x: -416, y: 64, z: 274 } // up the citrus stairs
const BEE_CROSS_ARRIVAL = { x: -401, y: 68, z: 258 } // east apiary stand, inside the bee-cabin sleep radius
const BEE_VOYAGE_LATEST_START = 9000 // ~2 min of water + the walk up, done well before dusk

function onBeeDock () {
  const p = bot.entity?.position
  return !!p && !bot.vehicle && p.x >= -420 && p.x <= -412 && p.z >= 276 && p.z <= 293 && p.y >= 61 && p.y <= 66
}
// Sailing needs daylight to spare; walking up from the dock or starting at
// the cross does not.
function beeVoyageTooLate (where) {
  const sailing = where === 'farm' || where === 'boat'
  return sailing && (!bot.time.isDay || bot.time.timeOfDay >= BEE_VOYAGE_LATEST_START)
}
function beeVoyageWhere () {
  if (!bot.entity?.position) return 'unknown'
  if (seatedBoat()) return 'boat'
  if (onBeeDock()) return 'bee dock'
  if (insideBeeCabin() || nearBeeCross()) return 'bee cross'
  if (distanceFromHome() <= HOME_RADIUS) return 'farm'
  return 'unknown'
}

// Boat → planks → stone → sand → the cross. Assumes the bot is aboard at the
// end of the water legs.
async function beeDockLandAndWalkUp (myGen) {
  const r = await boatSeek([BEE_DOCK_PUSH], { throttle: 0.2, range: 1, label: 'bee dock: up the west side' })
  const bp = r.pos || bot.entity.position
  voyageNote(`dock push: ${r.result} at (${(+bp.x).toFixed(1)}, ${(+bp.z).toFixed(1)}), ${r.corrections ?? '?'} corrections`)
  if (!(bp.x >= -419.6 && bp.x <= -417.4 && bp.z >= 283 && bp.z <= 291.5)) {
    return { ok: false, error: `boat stopped at (${(+bp.x).toFixed(1)}, ${(+bp.z).toFixed(1)}), not beside the dock (${r.result}) — staying aboard` }
  }
  checkAbort(myGen)
  treadWaterEnabled = true
  await bot.look(-Math.PI / 2, 0, true)
  const off = await disembark({ land: false })
  if (!off.ok) return { ok: false, error: off.error || 'could not get out of the boat' }
  voyageNote(`out of the boat at ${voyagePosStr()}, stepping east`)
  const onPlanks = await beeDockClimb()
  if (!onPlanks) return { ok: false, error: `did not get onto the dock (${posStr(bot.entity.position)}) — treading water` }
  checkAbort(myGen)
  await walkUntilAxis({ axis: 'z', target: BEE_SHORE_POINT_Z, direction: 'lte', maxMs: 6000, maintainYaw: 0 })
  return beeWalkUpFromDock(myGen)
}
// From the boat top or from the water beside the dock's west edge: north of
// the torch post, then east onto the planks. True once standing on them.
async function beeDockClimb () {
  const onPlanks = () => { const p = bot.entity.position; return p.x >= BEE_DOCK_PLANKS_X - 0.3 && p.y >= 62.8 && !bot.entity.isInWater }
  for (let i = 0; i < 4 && !onPlanks(); i++) {
    // A torch post at (-417, 63, 289) blocked Muse's step east (2026-10-05);
    // Dad took the west-side posts down the same day. The 10-03 landing came
    // ashore at z 288.4 — still step off there.
    const pz = bot.entity.position.z
    if (pz > BEE_DOCK_CLEAR_Z) {
      await bot.look(0, 0, true)
      await walkUntilAxis({ axis: 'z', target: BEE_DOCK_CLEAR_Z - 0.2, direction: 'lte', maxMs: 2500, maintainYaw: 0 })
    }
    // Then east onto the planks: a dry step, or a swim-and-climb while treading.
    await walkUntilAxis({ axis: 'x', target: BEE_DOCK_PLANKS_X, direction: 'gte', maxMs: i ? 6000 : 2500, maintainYaw: -Math.PI / 2 })
    voyageNote(`step ${i + 1}: ${onPlanks() ? 'on the planks' : 'not on the planks yet'} at ${voyagePosStr()}${bot.entity.isInWater ? ', in water, treading' : ''}`)
    if (!onPlanks()) await sleep(300)
  }
  return onPlanks()
}
async function beeWalkUpFromDock (myGen) {
  // In the water beside the dock (a slipped landing): climb on first.
  if (bot.entity.isInWater || bot.entity.position.y < 62.8) {
    treadWaterEnabled = true
    voyageNote(`in the water by the dock at ${voyagePosStr()}, climbing on`)
    if (!await beeDockClimb()) return { ok: false, error: `did not get onto the dock (${posStr(bot.entity.position)}) — treading water` }
  }
  const p = bot.entity.position
  if (p.z > BEE_SHORE_POINT_Z + 0.5) {
    // Still out on the planks: the centre line x -415.8 clears the torch posts.
    await bot.look(0, 0, true)
    await walkUntilAxis({ axis: 'z', target: BEE_SHORE_POINT_Z, direction: 'lte', maxMs: 8000, maintainYaw: 0 })
  }
  checkAbort(myGen)
  voyageNote(`on the shore at ${voyagePosStr()}, climbing the stairs`)
  if (!await pathToSure(BEE_SAND_ABOVE_STAIRS, 1, 2, 3, 10000)) return { ok: false, error: `stuck below the stairs at ${posStr(bot.entity.position)}` }
  checkAbort(myGen)
  voyageNote(`on the sand at ${voyagePosStr()}, walking to the cross`)
  if (!await pathToSure(BEE_CROSS_ARRIVAL, 1, 2, 4, 15000)) return { ok: false, error: `stuck on the way up to the cross at ${posStr(bot.entity.position)}` }
  return { ok: true }
}

async function runBeeVoyage ({ force = false } = {}) {
  if (beeState.active) return { ok: true, already: true, ...keepBeesStatus() }
  const where = beeVoyageWhere()
  if (where === 'unknown') return { ok: false, where, error: 'I do not know the way to the bees from here' }
  if (!force && beeVoyageTooLate(where)) {
    return { ok: false, where, error: 'too late in the day for the cove — I will go at first light' }
  }
  treadWaterEnabled = true // every docking leans on it
  const task = beginTask('voyage', 'to the bees')
  if (!task.allowed) return { where, ...task.busyReply }
  const { myGen, startDeaths } = task
  let res
  try {
    voyageTraceActive = true
    voyageNote(`to the bees: starting from the ${where} at ${voyagePosStr()}`)
    if (where === 'farm') {
      if (insideHouse()) await runGoOutside('the boat')
      checkAbort(myGen)
      await walkFarmPath(true)
      if (!await pathToSure(FARM_PORT_LANDING, 1, 2)) throw new Error('could not reach the farm port')
      voyageNote(`at the port ${voyagePosStr()}, boarding`)
      if (!await mountNearestBoat(10)) throw new Error('no boat at the farm port')
      voyageNote(`boarded boat ${bot.vehicle?.id ?? '?'}`)
    }
    if (where === 'farm' || where === 'boat') {
      pilotSync()
      const bp = seatedBoat()?.position || bot.entity.position
      let legs = PORT_TO_BEE_COVE_LEGS
      if (Math.hypot(bp.x + 251, bp.z - 526) <= 8) {
        // In a port slip: straight east out of it on its own z first.
        legs = [{ x: -246, z: +bp.z.toFixed(1), throttle: 0.4, note: 'out of the slip' }, ...legs]
      } else {
        // Already out on the route: carry on from the nearest charted leg.
        const d = legs.map(l => Math.hypot(l.x - bp.x, l.z - bp.z))
        const k = d.indexOf(Math.min(...d))
        if (d[k] > 40) throw new Error(`boat is off the charted route at (${bp.x.toFixed(0)}, ${bp.z.toFixed(0)})`)
        legs = legs.slice(k)
      }
      voyageNote(`${legs.length} legs to the cove`)
      const water = await paddleLegs(legs, 'port→bees', myGen, startDeaths, voyageLegNote)
      if (!water.ok) throw new Error(water.error)
      checkAbort(myGen)
      res = await beeDockLandAndWalkUp(myGen)
    } else if (where === 'bee dock') {
      res = await beeWalkUpFromDock(myGen)
    } else {
      if (insideBeeCabin() && !isBedtime()) await beeCabinExit()
      res = { ok: true }
    }
    if (deathCount !== startDeaths) res = { ok: false, error: 'died on the way' }
  } catch (e) {
    res = { ok: false, error: e.name === 'AbortError' ? 'stopped' : e.message }
  } finally {
    task.end()
    voyageTraceActive = false
  }
  if (!res.ok) { voyageNote(`to the bees: stopped at ${voyagePosStr()}: ${res.error}`); return { where, ...res } }
  const keeper = startKeepBees()
  voyageNote(`to the bees: arrived at ${voyagePosStr()}, keeper ${keeper.ok ? 'started' : `refused: ${keeper.error}`}`)
  return { where, arrived: true, keeper }
}

// The trip home. Return legs as paddled 2026-10-01 and 10-05, 0 corrections.
const BEE_COVE_TO_PORT_LEGS = [
  { x: -418.5, z: 298, throttle: 0.4, note: 'off the dock' },
  { x: -421, z: 319, throttle: 0.4, note: 'out of the cove' },
  { x: -401, z: 351, throttle: 0.8, note: 'south of the ice sheet' },
  { x: -272, z: 454, throttle: 0.8, note: 'open ocean' },
  { x: -239, z: 497, throttle: 0.7, note: 'under the bridge' },
  { x: -246, z: 518, throttle: 0.7, note: 'bridge south' },
  { x: -246, z: 524.5, throttle: 0.4, note: 'port approach' },
  { x: -251.5, z: 524.5, throttle: 0.25, note: 'farm port slip' },
]
function nearBeeCove () {
  const p = bot.entity?.position
  return !!p && (insideBeeCabin() || nearBeeCross() || onBeeDock() || Math.hypot(p.x + 416, p.z - 285) <= 20)
}
async function runBeeVoyageHome ({ force = false } = {}) {
  const where = beeVoyageWhere()
  const atCove = where === 'bee cross' || where === 'bee dock' || (where === 'boat' && nearBeeCove())
  if (!atCove) return { ok: false, where, error: 'I am not at the bees' }
  if (!force && (!bot.time.isDay || bot.time.timeOfDay >= BEE_VOYAGE_LATEST_START)) {
    return { ok: false, where, error: 'too late in the day for the water — I will sleep at the cabin and sail at first light' }
  }
  if (beeState.active) stopKeepBees('going home')
  treadWaterEnabled = true
  const task = beginTask('voyage', 'home from the bees')
  if (!task.allowed) return { where, ...task.busyReply }
  const { myGen, startDeaths } = task
  let res
  try {
    voyageTraceActive = true
    voyageNote(`home from the bees: starting from the ${where} at ${voyagePosStr()}`)
    if (where !== 'boat') {
      if (insideBeeCabin()) await beeCabinExit()
      checkAbort(myGen)
      if (!onBeeDock()) await pathToSure(BEE_DOCK_LANDING, 1, 2, 3, 15000)
      checkAbort(myGen)
      // Pathfinder stops short over the stairs: finish onto the stone.
      if (bot.entity.position.z < 280) {
        await bot.look(Math.PI, 0, true)
        await walkUntilAxis({ axis: 'z', target: 280.3, direction: 'gte', maxMs: 3000, maintainYaw: Math.PI })
      }
      if (!onBeeDock()) throw new Error(`did not reach the dock (${posStr(bot.entity.position)})`)
      voyageNote(`on the dock at ${voyagePosStr()}, walking to the end`)
      // Dock centre line (clear of the torch posts at x -415), then south to the end.
      const px = bot.entity.position.x
      if (px > -415.5) {
        await bot.look(Math.PI / 2, 0, true)
        await walkUntilAxis({ axis: 'x', target: -415.6, direction: 'lte', maxMs: 2000, maintainYaw: Math.PI / 2 })
      } else if (px < -416.2) {
        await bot.look(-Math.PI / 2, 0, true)
        await walkUntilAxis({ axis: 'x', target: -416.0, direction: 'gte', maxMs: 2000, maintainYaw: -Math.PI / 2 })
      }
      await bot.look(Math.PI, 0, true)
      await walkUntilAxis({ axis: 'z', target: 290.2, direction: 'gte', maxMs: 6000, maintainYaw: Math.PI })
      checkAbort(myGen)
      // A boat moored on the west side never shows from the hives — look from here.
      voyageNote(`dock end at ${voyagePosStr()}, boarding`)
      if (!await mountNearestBoat(4, { preferId: lastBoardedBoatId })) throw new Error('no boat at the bee dock')
      voyageNote(`boarded boat ${bot.vehicle?.id ?? '?'}`)
    }
    pilotSync()
    const water = await paddleLegs(BEE_COVE_TO_PORT_LEGS, 'bees→port', myGen, startDeaths, voyageLegNote)
    if (!water.ok) throw new Error(water.error)
    checkAbort(myGen)
    const off = await disembark({ to: FARM_PORT_LANDING })
    voyageNote(`out of the boat: ${off.landed ? 'landed' : 'not landed'} at ${voyagePosStr()}${bot.entity.isInWater ? ', in water, treading' : ''}`)
    // On 2026-10-05 the boat drifted north past the z 522 pier and she
    // dropped in: the boardwalk is due west, swim to it (tread-water holds her up).
    const onBank = () => { const p = bot.entity.position; return p.x <= -253.5 && p.y >= 62.8 && !bot.entity.isInWater }
    // Muse, 2026-10-05: left standing on the boat top in the slip, and a
    // plain walk west did not carry it off. Jump while walking west, the way
    // the cabin lip is crossed: off the boat onto the boardwalk, or into the
    // water and (treading) up onto it, as Roz did that morning.
    for (let i = 0; i < 3 && !onBank(); i++) {
      await bot.look(Math.PI / 2, 0, true)
      bot.setControlState('jump', true)
      try {
        await walkUntilAxis({ axis: 'x', target: -254.2, direction: 'lte', maxMs: 4000, maintainYaw: Math.PI / 2 })
      } finally {
        if (!treadingWater) bot.setControlState('jump', false)
      }
      voyageNote(`landing walk ${i + 1}: ${onBank() ? 'on the boardwalk' : 'not there yet'} at ${voyagePosStr()}${bot.entity.isInWater ? ', in water, treading' : ''}`)
    }
    if (!onBank()) voyageNote(`still off the boardwalk at ${voyagePosStr()}, walking to the landing`)
    if (!onBank()) await pathToSure(FARM_PORT_LANDING, 0, 1.5, 3, 8000)
    if (onBank()) voyageNote(`on the boardwalk at ${voyagePosStr()}`)
    if (!onBank()) throw new Error(`reached the port but did not land (${posStr(bot.entity.position)}, ${off.error || 'landing walk stopped short'})`)
    checkAbort(myGen)
    await walkFarmPath(false)
    await pathTo(HARVEST_WAYPOINTS.field_center, 1, 30000).catch(() => false)
    res = deathCount !== startDeaths ? { ok: false, error: 'died on the way' } : { ok: true }
  } catch (e) {
    res = { ok: false, error: e.name === 'AbortError' ? 'stopped' : e.message }
  } finally {
    task.end()
    voyageTraceActive = false
  }
  voyageNote(`home from the bees: ${res.ok ? 'home' : `stopped: ${res.error}`} at ${voyagePosStr()}`)
  return { where, ...res }
}

// Front door ↔ farm port by the vanilla grass path, never cutting
// corners. A free pathTo from the port to the field
// stuck Roz on the corner by the MTAC. Each corner is a waypoint so the
// pathfinder can't shortcut; (-256, 546) is the corner Dad marked. The birch
// stair step at (-277, 63, 548) stalls a plain walk; when the pathfinder
// stalls on a straight leg, walkFarmPath hops it (jump held, walk_until).
const FARM_PATH_DOOR_TO_PORT = [
  { x: -275, y: 64, z: 572 }, // outside_orientation, at the front door
  { x: -277, y: 63, z: 560 },
  { x: -277, y: 63, z: 545 }, // corner: path turns east
  { x: -260, y: 63, z: 545 },
  { x: -256, y: 63, z: 546 }, // Dad's corner point
  { x: -256, y: 63, z: 535 },
  { x: -256, y: 63, z: 528 },
  FARM_PORT_LANDING,
]
// live: checked before each waypoint; false stops the walk (returns false).
async function walkFarmPath (toPort, live = () => true) {
  const pts = toPort ? FARM_PATH_DOOR_TO_PORT : [...FARM_PATH_DOOR_TO_PORT].reverse()
  // Join at the nearest waypoint so a walk from mid-path doesn't double back.
  const p = bot.entity.position
  let from = 0
  pts.forEach((pt, i) => { if (Math.hypot(p.x - pt.x, p.z - pt.z) < Math.hypot(p.x - pts[from].x, p.z - pts[from].z)) from = i })
  for (const pt of pts.slice(from)) {
    if (!live()) return false
    if (!await pathToSure(pt, 1, 1.5, 2, 15000) && !(live() && await hopFarmPathLeg(pt))) {
      logEvent('farm-path', `stuck short of (${pt.x}, ${pt.z}) at ${posStr(bot.entity.position)}`)
      return false
    }
  }
  return true
}

// Path legs run along x or z. When the pathfinder stalls (the birch stair step
// on the x -277 leg), walk the leg's axis with jump held, as the journal's
// path notes say, then let the pathfinder finish the waypoint.
async function hopFarmPathLeg (pt) {
  const p = bot.entity.position
  const dx = pt.x + 0.5 - p.x
  const dz = pt.z + 0.5 - p.z
  const axis = Math.abs(dz) >= Math.abs(dx) ? 'z' : 'x'
  const d = axis === 'z' ? dz : dx
  // yaw 0 = north (-z), π = south (+z), π/2 = west (-x), -π/2 = east (+x)
  const yaw = axis === 'z' ? (d > 0 ? Math.PI : 0) : (d > 0 ? -Math.PI / 2 : Math.PI / 2)
  logEvent('farm-path', `hopping toward (${pt.x}, ${pt.z}) along ${axis} from ${posStr(p)}`)
  suppressLookAt(8000)
  bot.setControlState('jump', true)
  try {
    await walkUntilAxis({ axis, target: (axis === 'z' ? pt.z : pt.x) + 0.5, direction: d > 0 ? 'gte' : 'lte', maxMs: 6000, maintainYaw: yaw })
  } finally {
    if (!treadingWater) bot.setControlState('jump', false)
  }
  return pathToSure(pt, 1, 1.5, 1, 8000)
}

// The port and the MTAC side of the path: a free walk home from here cuts the
// corner, so every route near the port stays on the path.
function nearFarmPort () {
  const p = bot.entity?.position
  if (!p) return false
  return p.x >= -279 && p.x <= -249 && p.z >= 518 && p.z <= 548
}
async function leaveFarmPortByPath (live = () => true) {
  if (!nearFarmPort()) return true
  logEvent('farm-path', `near the farm port at ${posStr(bot.entity.position)} — walking home by the path`)
  return walkFarmPath(false, live)
}

async function pathToSure (pt, range = 0, tol = 1.5, tries = 6, waitMs = 15000) {
  const near = () => { const p = bot.entity.position; return Math.hypot(p.x - (pt.x + 0.5), p.z - (pt.z + 0.5)) <= tol }
  for (let i = 0; i < tries && !near(); i++) await pathTo(pt, range, waitMs)
  return near()
}
async function paddleLegs (legs, label, myGen, startDeaths, onLeg = null) {
  for (let i = 0; i < legs.length; i++) {
    checkAbort(myGen)
    if (deathCount !== startDeaths) return { ok: false, error: 'died en route' }
    const leg = legs[i]
    const last = i === legs.length - 1
    const r = await boatSeek([{ x: leg.x, z: leg.z }], { throttle: leg.throttle, range: last ? 1 : 1.5, label: `${label} ${i + 1}/${legs.length} ${leg.note}` })
    if (onLeg) onLeg(i, legs.length, leg, r)
    if (!String(r.result).startsWith('arrived')) return { ok: false, error: `leg ${i + 1} (${leg.note}): ${r.result}`, pos: r.pos }
  }
  return { ok: true }
}
// West bank → Bleu de Paris: farm port → paddle boat → landing → gangplank.
async function bleuPaddleOver () {
  const task = beginTask('voyage', 'paddle over to the Bleu')
  if (!task.allowed) return { ...task.busyReply }
  const { myGen, startDeaths } = task
  try {
    if (!bot.vehicle) {
      if (insideHouse()) await runGoOutside('the Bleu de Paris')
      checkAbort(myGen)
      await walkFarmPath(true)
      if (!await pathToSure(FARM_PORT_LANDING, 1, 2)) return { ok: false, error: 'could not reach the farm port' }
      if (!await mountNearestBoat(10)) return { ok: false, error: 'no boat at the farm port' }
    }
    const legs = await paddleLegs(PORT_TO_BLEU_LEGS, 'port→bleu', myGen, startDeaths)
    if (!legs.ok) return legs
    await disembark({ to: BLEU_LANDING })
    if (!await pathToSure(BLEU_LANDING, 0, 1.5, 3, 8000)) return { ok: false, error: 'reached the landing but did not get ashore' }
    checkAbort(myGen)
    return await gangplankBoard()
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'stopped' : e.message }
  } finally {
    task.end()
  }
}

async function bleuPaddleHome ({ boatId = null } = {}) {
  const task = beginTask('voyage', 'paddle home from the Bleu')
  if (!task.allowed) return { ...task.busyReply }
  const { myGen, startDeaths } = task
  try {
    if (onBleu()) await gangplankLeave()
    checkAbort(myGen)
    for (let i = 0; i < 4; i++) {
      const p = bot.entity.position
      if (Math.hypot(p.x - (BLEU_LANDING.x + 0.5), p.z - (BLEU_LANDING.z + 0.5)) <= 2) break
      await pathTo(BLEU_LANDING, 1, 15000)
    }
    checkAbort(myGen)
    const want = boatId ?? lastBoardedBoatId
    if (!await mountNearestBoat(10, { preferId: want })) return { ok: false, error: 'no boat to board near the landing' }
    const boarded = bot.vehicle?.id
    if (want != null && boarded !== want) logEvent('voyage', `wanted boat ${want}, boarded ${boarded}`)
    for (let i = 0; i < BLEU_TO_PORT_LEGS.length; i++) {
      checkAbort(myGen)
      if (deathCount !== startDeaths) return { ok: false, error: 'died en route' }
      const leg = BLEU_TO_PORT_LEGS[i]
      const last = i === BLEU_TO_PORT_LEGS.length - 1
      const r = await boatSeek([{ x: leg.x, z: leg.z }], { throttle: leg.throttle, range: last ? 1 : 2, label: `bleu→port ${i + 1}/${BLEU_TO_PORT_LEGS.length} ${leg.note}` })
      if (!String(r.result).startsWith('arrived')) return { ok: false, error: `leg ${i + 1} (${leg.note}): ${r.result}`, pos: r.pos }
    }
    const off = await disembark({ to: FARM_PORT_LANDING })
    // disembark's landing walk can stop short (pathTo quits on a pathfinder
    // pause) — finish the few blocks to the bank ourselves.
    const onBank = () => { const p = bot.entity.position; return Math.hypot(p.x - (FARM_PORT_LANDING.x + 0.5), p.z - (FARM_PORT_LANDING.z + 0.5)) <= 1.5 }
    for (let i = 0; i < 3 && !onBank(); i++) await pathTo(FARM_PORT_LANDING, 0, 8000)
    if (!onBank()) return { ok: false, error: 'reached the port but did not land', ...off }
    logEvent('voyage', `paddled boat ${boarded} home from the Bleu to the farm port`)
    return { ok: true, boat_id: boarded, pos: off.pos }
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'stopped' : e.message }
  } finally {
    task.end()
  }
}

// toFarm: cabin → farm, ending at the wheat field center
// (no waiting at the port). Otherwise farm → cabin, ending on the dock.
async function runRiverVoyage (toFarm, { force = false } = {}) {
  const label = toFarm ? 'sail home' : 'sail to cabin'
  if (!force && (!bot.time.isDay || bot.time.timeOfDay >= VOYAGE_LATEST_START)) {
    return { ok: false, error: 'too late in the day for the river — go at first light (force: true to override)' }
  }
  const task = beginTask('voyage', label)
  if (!task.allowed) return { ...task.busyReply }
  const { myGen, startDeaths } = task
  const legs = toFarm ? RIVER_ROUTE.slice(1) : RIVER_ROUTE.slice(0, -1).reverse()
  const start = toFarm ? RIVER_ROUTE[0] : RIVER_ROUTE[RIVER_ROUTE.length - 1]
  try {
    logEvent('voyage', `${label}: ${legs.length} legs`)
    if (!bot.vehicle) {
      if (toFarm && insideCabinBedroom()) await cabinExitBedroom()
      if (!toFarm && insideHouse()) await runGoOutside('the boat')
      if (!toFarm) await walkFarmPath(true)
      checkAbort(myGen)
      await pathTo({ x: Math.floor(start.x), y: 63, z: Math.floor(start.z) }, 3, 60000)
      checkAbort(myGen)
      if (!await mountNearestBoat()) return { ok: false, error: `no boat to board near the ${start.note}` }
    }
    // One pilot session for the whole river: intermediate legs are fly-through,
    // so the boat keeps its speed instead of easing to a near-stop at each one.
    // Only the final dock and any precision point (explicit range) ease in.
    checkAbort(myGen)
    const r = await boatSeek(legs.map((leg, i) => ({
      x: leg.x, z: leg.z, throttle: leg.throttle, range: i === legs.length - 1 ? (leg.range ?? 1) : leg.range
    })), { label: `${label} (${legs.length} legs)` })
    if (deathCount !== startDeaths) return { ok: false, error: 'died en route' }
    if (!String(r.result).startsWith('arrived')) {
      logEvent('voyage', `${label}: stopped: ${r.result}`)
      return { ok: false, error: r.result, pos: r.pos }
    }
    const off = await disembark(toFarm ? { to: FARM_PORT_LANDING } : {})
    // disembark's landing walk stops short at both docks — finish it.
    const landAt = off.landing || (toFarm ? FARM_PORT_LANDING : null)
    if (!off.landed && landAt) await pathToSure(landAt, 0, 1.5, 3, 8000)
    const pl = bot.entity.position
    const onDock = landAt && Math.hypot(pl.x - (landAt.x + 0.5), pl.z - (landAt.z + 0.5)) <= 1.5
    if (!off.landed && !onDock) return { ok: false, error: 'reached the far side but did not land', ...off }
    if (toFarm) {
      checkAbort(myGen)
      await walkFarmPath(false)
      await pathTo(HARVEST_WAYPOINTS.field_center, 1, 30000)
    }
    const p = bot.entity.position
    logEvent('voyage', `${label}: done at ${posStr(p)}`)
    return { ok: true, arrived: toFarm ? 'wheat field center' : 'cabin dock', pos: { x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1) } }
  } catch (e) {
    logEvent('voyage', `${label}: ${e.name === 'AbortError' ? 'stopped' : `failed: ${e.message}`}`)
    return { ok: false, error: e.name === 'AbortError' ? 'stopped' : e.message }
  } finally {
    task.end()
  }
}

async function runIdleBoating () {
  isIdleBoating = true
  try { return await _runIdleBoating() } finally { isIdleBoating = false }
}
async function _runIdleBoating () {
  if (insideCabinBedroom()) {
    await cabinExitBedroom()
  }
  if (insideHouse()) {
    await runGoOutside('the pond')
    if (insideHouse()) {
      logEvent('idle-boating', 'could not get outside')
      return
    }
  }
  if (inPen()) {
    await runLeavePen()
    if (inPen()) return
  }

  logEvent('idle-boating', 'heading to the pond')
  // Route south of the house first to avoid pathfinding through it.
  // field_east_approach is south of the house z-bounds.
  await pathTo(HARVEST_WAYPOINTS.field_east_approach, 2, 10000)
  await pathTo(POND_SHORE, 2, 15000)

  const p = bot.entity.position
  const boats = Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.name === 'boat' && e.position.distanceTo(p) <= 16)
    .sort((a, b) => a.position.distanceTo(p) - b.position.distanceTo(p))
  if (!boats.length) {
    logEvent('idle-boating', 'no boat found near the pond')
    return
  }

  const target = boats[0]
  try {
    await bot.activateEntity(target)
  } catch (e) {
    logEvent('idle-boating', `could not mount boat: ${e.message}`)
    return
  }
  await sleep(500)
  if (!bot.vehicle) {
    logEvent('idle-boating', 'mount did not register')
    return
  }
  logEvent('idle-boating', `aboard boat ${target.id}`)

  // Paddle to the middle of the pond with a slight random drift, gently —
  // the pond is small, so half throttle and a slow turn.
  if (bot.vehicle) {
    const drift = (Math.random() - 0.5) * 3
    await boatSeek([{ x: POND_CENTER.x + drift, z: POND_CENTER.z + drift }], { throttle: 0.6, range: 1.5, rate: 2, easeDist: 4, label: 'pond middle' })
  }

  // Float — no paddling, just sitting on the water
  if (bot.vehicle) {
    const floatMs = 8000 + Math.floor(Math.random() * 12000)
    logEvent('idle-boating', `floating for ${(floatMs / 1000).toFixed(0)}s`)
    await sleep(floatMs)
  }

  // Paddle home
  if (bot.vehicle) {
    await boatSeek([{ x: POND_BOAT_HOME.x, z: POND_BOAT_HOME.z }], { throttle: 0.6, range: 1.5, rate: 2, easeDist: 4, label: 'pond home' })
  }

  // Dismount — force-clear bot.vehicle if the protocol dismount doesn't take,
  // since on this modded server the event often doesn't fire back.
  const seat = seatedBoat()
  if (seat && !(await requestDismount(seat))) {
    // Never clear the ref by hand: that left Muse seated but convinced it was
    // ashore (2026-10-01). Stay put; "get out of the boat" can try again.
    logEvent('idle-boating', `server still lists us aboard boat ${seat.id} — staying in the boat`)
    return
  }

  logEvent('idle-boating', 'done — heading back to shore')
  await pathTo(POND_SHORE, 1, 10000)
  sendEmote('cheer')
  // Then stroll back to the wheat field rather than loitering on the shore.
  // At bedtime, leave it to the bedtime override instead.
  await sleep(1500)
  if (isBedtime() || bot.vehicle) return
  await runIdleWanderToField({ announce: false })
}

// ── Passenger ride observations ──────────────────────────────────────────────
// When Roz hops in someone else's boat (passenger, not driving), she comments
// on what she sees — landscape, creatures, weather, time of day. Uses /me
// action text so the observations don't trigger bot-to-bot conversation.
let passengerObserveTimer = null
let wasInVehicle = false

const PASSENGER_OBS_MIN_MS = 15_000
const PASSENGER_OBS_MAX_MS = 35_000

function startPassengerObserving () {
  if (passengerObserveTimer) return
  logEvent('passenger', 'started observing')
  function scheduleNext () {
    const delay = PASSENGER_OBS_MIN_MS + Math.random() * (PASSENGER_OBS_MAX_MS - PASSENGER_OBS_MIN_MS)
    passengerObserveTimer = setTimeout(() => {
      if (!bot.vehicle || isIdleBoating) { stopPassengerObserving(); return }
      tryPassengerObservation().catch(e => logEvent('passenger', `obs error: ${e.message}`))
      scheduleNext()
    }, delay)
  }
  scheduleNext()
}

function stopPassengerObserving () {
  if (!passengerObserveTimer) return
  clearTimeout(passengerObserveTimer)
  passengerObserveTimer = null
  logEvent('passenger', 'stopped observing')
}

async function tryPassengerObservation () {
  if (quietMode) return
  if (!bot.vehicle) return
  const pos = bot.entity.position
  const nearby = Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.id !== bot.vehicle.id && e.position.distanceTo(pos) <= 24)
  const creatures = nearby.filter(e => e.type === 'mob' || e.type === 'animal')
    .map(e => e.name || e.displayName || 'something')
    .filter(n => n && n !== 'unknown')
  const players = nearby.filter(e => e.type === 'player').map(e => e.username)
  const scenery = []
  if (players.length) scenery.push(`${players.join(' and ')} ${players.length > 1 ? 'are' : 'is'} nearby.`)
  if (creatures.length) scenery.push(`You can see: ${[...new Set(creatures)].slice(0, 4).join(', ')}.`)
  const sceneText = scenery.length ? scenery.join(' ') : ''
  await impulseExpressive('boat_ride',
    `You are riding in a boat as a PASSENGER — someone else is steering. You are just along for the ride, relaxing. ${sceneText} Make one small, gentle observation about the ride, the water, what you see passing by, or how it feels to be on the water. Written as action text (it renders after your name, like "trails a hand in the cool water").`,
    { me: true })
}

function checkVehicleStateChange () {
  // Stale vehicle reference: mineflayer sometimes keeps bot.vehicle set after
  // a server-side dismount or across respawns. If the entity is gone from the
  // world or more than 4 blocks away, clear it — a real passenger is never
  // that far from their vehicle.
  if (bot.vehicle && !isIdleBoating && !isCtlBoatSteering) {
    const v = bot.vehicle
    const gone = !v.isValid || !bot.entities[v.id]
    // 1.12.2 does not update bot.entity.position for boat passengers, so
    // the distance check always fires on a legitimate mount.  Skip it when
    // passenger-observe is active (set by ride_boat / startPassengerObserving).
    // The server's passenger list is the truth (2026-10-24: a real mount from
    // 4.9 blocks at the bee dock was cleared here, stranding Roz seated).
    const listed = Array.isArray(v.passengers) && v.passengers.includes(bot.entity)
    const far = !gone && !passengerObserveTimer && !listed
      && bot.entity?.position && v.position
      && bot.entity.position.distanceTo(v.position) > 4
    if (gone || far) {
      logEvent('vehicle', `clearing stale vehicle ref (${gone ? 'entity gone' : 'too far'})`)
      bot.vehicle = null
    }
  }
  const inVehicle = !!bot.vehicle
  if (inVehicle && !wasInVehicle && !isIdleBoating) {
    startPassengerObserving()
  } else if (!inVehicle && wasInVehicle) {
    stopPassengerObserving()
  }
  wasInVehicle = inVehicle
}

// Idle wander is a HOME-LOCAL behaviour. Every activity it can pick — inside,
// field, pen, furnace, pond — sits within ~30 blocks of the house, and runGoInside()
// falls back to manual walking when the pathfinder cannot plan, which from far
// away means an unmanaged cross-map trek that knows nothing about the route.
// On 2026-07-30 that trek fired 3.5s after a completed farm→igloo walk,
// abandoned the destination, and shortcut the way home across the modded light
// blocks by the sheep pen. Away
// from home, idle wander does nothing: getting back is the job of walk_route
// (which goes over the roof garden and down to the field from the north) or of
// a follow.
// Shared "am I away from home?" radius, used by idle wander AND auto-sleep.
// Beyond it, every home-local autonomous behaviour must stand down rather than
// walk itself back, because runGoInside() falls back to MANUAL walking when the
// pathfinder cannot plan — from the igloo that is a ~235-block trek that ignores
// the route and cuts across the modded lights by the sheep pen. Coming home is
// walk_route's job, in reverse, over the roof garden and round to the north.
const HOME_RADIUS = 60
function distanceFromHome () {
  const p = bot.entity?.position
  if (!p) return 0
  return Math.hypot(p.x - HOUSE_CENTER.x, p.z - HOUSE_CENTER.z)
}

async function tryIdleWander () {
  if (!idleWanderEnabled) return
  if (idleWanderBusy()) return
  idleWanderInFlight = true
  try { await _tryIdleWander() } finally { idleWanderInFlight = false }
}
async function _tryIdleWander () {
  // Captured to tell, at the end, whether someone else took the motors.
  const myGen = abortGen
  const atCabin = nearCabin() || insideCabinBedroom()
  const homeDist = distanceFromHome()
  if (!atCabin && homeDist > HOME_RADIUS) {
    logEvent('idle-wander', `${homeDist.toFixed(0)}b from home — standing by (idle wander is home-local; use walk_route to come back)`)
    return
  }

  // Bedtime overrides wandering. If the bot is outside, the only idle move is
  // homeward; if already inside, let auto-sleep handle the bed itself.
  if (isBedtime()) {
    if (atCabin) return
    if (inPen()) {
      logEvent('idle-wander', 'bedtime override — leaving pen')
      await runLeavePen().catch(e => logEvent('idle-wander', `leave-pen failed: ${e.message}`))
    }
    if (!insideHouse()) {
      logEvent('idle-wander', 'bedtime override — going inside')
      await runGoInside().catch(e => logEvent('idle-wander', `go-inside failed: ${e.message}`))
    }
    return
  }

  if (atCabin) return

  // Dusk (11500–12500): runGoOutsideOnce refuses to open the door after 11500
  // and says a "too late" line, so an outdoor pick from inside would answer a
  // question nobody asked (Muse, 2026-10-03). Stay in until auto-sleep.
  const tod = bot.time?.timeOfDay ?? 0
  if (insideHouse() && tod >= 11500) return

  let action = randomIdleWanderTarget()
  try {
    if (action !== 'stay') logEvent('idle-wander', `heading ${action}`)

    // Do not let idle wandering strand a bot in the sheep pen. Any non-pen
    // wander first exits the pen using the safe gate procedure.
    if (inPen() && action !== 'pen' && action !== 'stay') {
      await runLeavePen()
    }

    if (action === 'inside') {
      if (!insideHouse()) await runGoInside()
    } else if (action === 'outside') {
      if (insideHouse()) await runGoOutside('a short walk')
      else await pathTo(OUTSIDE_ORIENTATION, 1, 10000)
    } else if (action === 'field') {
      await runIdleWanderToField()
    } else if (action === 'pen') {
      await runIdleWanderToPen()
    } else if (action === 'furnace') {
      await runIdleWanderToFurnace()
    } else if (action === 'pond') {
      await runIdleBoating()
    } else if (action === 'port') {
      await runIdleWanderToPort()
    }
    if (abortGen === myGen) maybeWanderSong(action)
  } catch (e) {
    if (e.name === 'AbortError') return
    logEvent('idle-wander', `${action} failed: ${e.message}`)
  } finally {
    // Preempted or stopped: the goal and the hand now belong to whoever took
    // over — clearing them here clobbered the new task's pathfinder goal.
    if (abortGen === myGen) {
      bot.pathfinder.setGoal(null)
      await clearHand()
    }
  }
}

// A persona with a "wanderSong" pool and a "wanderSongChance" sometimes sings
// a short line at the end of an outdoor idle walk: never indoors, on air, in
// quiet hours, or more often than WANDER_SONG_GAP_MS.
const WANDER_SONG_GAP_MS = 10 * 60_000
let lastWanderSongAt = 0
function maybeWanderSong (action) {
  const chance = Number(personaSpec.wanderSongChance) || 0
  const pool = personaSpec.functional.wanderSong
  if (!chance || !pool?.length || action === 'stay' || action === 'inside') return
  if (quietMode || botcastLive() || isBedtime() || insideHouse()) return
  if (Date.now() - lastWanderSongAt < WANDER_SONG_GAP_MS || Math.random() >= chance) return
  lastWanderSongAt = Date.now()
  say(pickLine(pool))
}

function startIdleWanderTimer () {
  if (idleWanderTimerId) return
  function scheduleNext () {
    const delay = IDLE_WANDER_MIN_MS + Math.random() * (IDLE_WANDER_MAX_MS - IDLE_WANDER_MIN_MS)
    idleWanderTimerId = setTimeout(() => {
      tryIdleWander().finally(scheduleNext)
    }, delay)
  }
  scheduleNext()
  logEvent('idle-wander', `timer started, interval ${IDLE_WANDER_MIN_MS / 1000}–${IDLE_WANDER_MAX_MS / 1000}s`)
}

// ── Expressive output gate ───────────────────────────────────────────────────
// All flavor chatter (ambient /me actions, wildlife/squirrel comments, victory
// lines, follow-mode bedtime suggestions) flows through this one gate: a single
// global gap between any two expressive lines, plus one per-kind cooldown
// table. This replaces the old web of cross-suppression timestamps
// (lastAmbientActionAt / lastWildlifeCommentAt / suppressUntil / ...) where
// each system had to know about every other. Functional speech — task
// announcements, greetings, replies to commands — bypasses the gate entirely:
// it must always work.
const EXPRESSIVE_GLOBAL_GAP_MS = 30_000
// Mid-exchange bot replies already pace themselves with their own ≥5s delays,
// so they get a shorter global gap than ambient chatter.
const EXPRESSIVE_GLOBAL_GAP_BY_KIND = { bot_chat: 5_000 }
const EXPRESSIVE_COOLDOWN_MS = {
  ambient: 90_000,
  wildlife: 300_000,
  squirrel: 90_000,
  butterfly: 300_000,
  victory: 60_000,
  bedtime_suggest: 120_000,
  music: 1_800_000,
  boat_ride: 20_000,
}
let lastExpressiveAt = 0
const lastExpressiveByKind = {}

// Nature/flavor chatter must wait out ALL chat, not just other flavor lines.
// A burst of game or conversation traffic doesn't touch lastExpressiveAt, so
// without this a squirrel comment can land seconds after a game (observed
// 2026-07-07). These kinds additionally require ~30s of true silence.
const EXPRESSIVE_WAIT_FOR_QUIET = new Set(['ambient', 'wildlife', 'squirrel', 'butterfly', 'music'])

function expressiveGateOpen (kind) {
  const now = Date.now()
  const gap = EXPRESSIVE_GLOBAL_GAP_BY_KIND[kind] ?? EXPRESSIVE_GLOBAL_GAP_MS
  if (now - lastExpressiveAt < gap) return false
  if (now - (lastExpressiveByKind[kind] || 0) < (EXPRESSIVE_COOLDOWN_MS[kind] ?? 0)) return false
  if (EXPRESSIVE_WAIT_FOR_QUIET.has(kind) && now - lastChatActivityAt < EXPRESSIVE_GLOBAL_GAP_MS) return false
  return true
}

// Every spoken line goes out through say(). It strips characters the server
// kicks for (control characters, the section sign) and refuses a line that
// would run as a command: speech never starts with "/" (llm.js strips a leading
// slash too; this catches every other source). Slash commands, /me actions and
// fire-duty dot-codes go through sendCommand() on purpose.
// While a botcast is on air (see THE MINE CLUB below), plain chat from every
// bot is held except the guest's on-air lines. /me actions and fire-duty codes
// go through sendCommand and are never held.
let botcast = null
const BOTCAST_IDLE_END_MS = 15 * 60_000
let lastSaidAt = 0 // when this bot last spoke in chat
function say (line, { onAir = false, exact = false } = {}) {
  // exact: a line someone asked for word for word keeps its full length,
  // songs included (the song cap is for the bot's own songs).
  const clean = String(line ?? '').replace(/[\u0000-\u001f\u007f\u00a7]/g, ' ').replace(/\s+/g, ' ').trim()
  const text = exact ? clean : capSong(clean)
  if (!text) return false
  if (text.startsWith('/')) { logEvent('say', `refused a command-like line: ${text.slice(0, 60)}`); return false }
  if (!onAir && botcastHolds()) { logEvent('botcast', `held while on air: ${text.slice(0, 80)}`); return false }
  bot.chat(text)
  lastSaidAt = Date.now()
  botcastHearSelf(text)
  return true
}
function sendCommand (command) { bot.chat(command) }

// Speak one expressive line through the gate. Returns false (silently) if the
// gate is closed — callers don't need their own timing bookkeeping.
function speakExpressive (kind, line, { me = false } = {}) {
  if (!line || !expressiveGateOpen(kind)) return false
  const now = Date.now()
  lastExpressiveAt = now
  lastExpressiveByKind[kind] = now
  if (me) sendCommand(`/me ${line}`)
  else say(line)
  return true
}

// Rolling tail of recent chat — fed to the LLM so generated lines react to
// what is actually being said, and can PASS when the topic has moved on.
const recentChat = []
let lastChatActivityAt = 0
const BANAL_PLATITUDE_QUIET_MS = 30_000
function banalPlatitudesOk () { return Date.now() - lastChatActivityAt >= BANAL_PLATITUDE_QUIET_MS }
function rememberRecentChat (username, message) {
  lastChatActivityAt = Date.now()
  recentChat.push(`<${username}> ${message}`)
  if (recentChat.length > 8) recentChat.shift()
}

// Server console lines arrive in bursts (a flood of "Killed Skeleton]" after
// an admin command). Each burst is folded into one summary once the console
// has been quiet for a few seconds. Most bursts pass in silence; at most one
// per cooldown, and then only by chance, is handed to the router as a single
// line, where the usual relevance gate still decides whether to speak.
const SERVER_CONSOLE_RE = /^\[?(server|console|rcon)\]?$/i
const SERVER_BURST_QUIET_MS = 5_000
const SERVER_REMARK_CHANCE = 0.25
const SERVER_REMARK_COOLDOWN_MS = 60 * 60_000
const SERVER_SUMMARY_MAX_CHARS = 300
let serverBurst = null // { username, lines: Map(text -> count), timer }
let lastServerRemarkAt = 0
function noteServerConsoleLine (username, message) {
  logEvent('chat', `<${username}> ${message}`)
  if (!serverBurst) serverBurst = { username, lines: new Map(), timer: null }
  const text = String(message).replace(/\]\s*$/, '').trim()
  serverBurst.lines.set(text, (serverBurst.lines.get(text) || 0) + 1)
  clearTimeout(serverBurst.timer)
  serverBurst.timer = setTimeout(endServerBurst, SERVER_BURST_QUIET_MS)
}
function endServerBurst () {
  const burst = serverBurst
  serverBurst = null
  if (!burst) return
  const counts = [...burst.lines]
  const total = counts.reduce((sum, [, n]) => sum + n, 0)
  const now = Date.now()
  const remark = now - lastServerRemarkAt >= SERVER_REMARK_COOLDOWN_MS && Math.random() < SERVER_REMARK_CHANCE
  logEvent('chat-router', `server console burst of ${total} line${total === 1 ? '' : 's'}: ${remark ? 'offered to the router' : 'passed in silence'}`)
  if (!remark) return
  lastServerRemarkAt = now
  const summary = counts.map(([t, n]) => n > 1 ? `${t} (x${n})` : t).join('; ').slice(0, SERVER_SUMMARY_MAX_CHARS)
  rememberRecentChat(burst.username, summary)
  routeChat(burst.username, summary, { namedMe: false, fromBot: false }).catch(e => logEvent('chat-router', `error: ${e.message}`))
}

function describeTimeOfDay () {
  const t = bot.time?.timeOfDay
  if (typeof t !== 'number') return 'an unknown hour'
  if (t < 1000) return 'dawn'
  if (t < 11000) return 'daytime'
  if (t < 13500) return 'dusk'
  return 'night'
}

// Places she knows by coordinate, so she knows where she is (at the bee cove
// the brain once said it had never been
// there, did not know where the bee cabin was, and had no bed). Only places
// she has stood at; add new ones here. North is −z, east is +x.
const KNOWN_PLACES = [
  { name: 'the farmhouse (home: bed, kitchen chest, hopper)', x: -268, y: 65, z: 572 },
  { name: 'the farm port (boat slip)', x: -254, y: 63, z: 525 },
  { name: 'the meadow bee cross, Nueve Reinas (by the farm)', x: -303, y: 64, z: 540 },
  { name: 'the bee cove dock', x: -416, y: 63, z: 288 },
  { name: 'the bee cross (nine hives, at the bee cove)', x: -404, y: 68, z: 256 },
  { name: 'the bee cabin (your bed at the bee cove, food chest, two furnaces; front door on the south wall)', x: -403, y: 66, z: 240 },
  { name: 'the bee cove birches', x: -425, y: 65, z: 267 },
  { name: 'the ocean cabin', x: -125, y: 65, z: 332 },
  { name: 'the igloo', x: -325, y: 65, z: 796 },
  { name: 'the Library (fireplace and bookshelves; east door on its east side)', x: -345, y: 65, z: 500 },
  { name: 'the studio building (THE MINE CLUB; two doors on its south side, the elevator inside the lobby)', x: -293, y: 67, z: 493 },
  { name: 'the studio, floor three of the studio building (your desk with the lever mic, the two jingle buttons, a bed)', x: -295, y: 80, z: 486 },
]
function compassFrom (dx, dz) {
  const names = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest']
  return names[((Math.round(Math.atan2(dx, -dz) / (Math.PI / 4)) % 8) + 8) % 8]
}
// Each known place with its distance and direction from where she stands.
function knownPlacesFromHere () {
  const p = bot.entity?.position
  if (!p) return []
  return KNOWN_PLACES.map(k => {
    const dx = k.x - p.x; const dz = k.z - p.z
    return { ...k, dist: Math.round(Math.hypot(dx, dz)), dir: compassFrom(dx, dz) }
  }).sort((a, b) => a.dist - b.dist)
}
function atBeeCove () { return insideBeeCabin() || nearBeeCross() || onBeeDock() }

function describeWhereabouts () {
  if (bot.vehicle && bot.vehicle.name === 'boat') return 'riding in a boat on the water'
  if (insideHouse()) return 'inside the house'
  if (inPen()) return 'in the sheep pen'
  if (inWheatField()) return 'standing in the wheat field'
  if (insideCabinBedroom()) return 'in the bedroom of the ocean cabin'
  if (nearCabin()) return 'at the ocean cabin'
  if (insideBeeCabin()) return 'inside the bee cabin at the bee cove (your bed here is beside you)'
  if (nearBeeCross()) return 'at the bee cross at the bee cove, where you keep the bees; the bee cabin with your bed is a few steps north'
  if (onBeeDock()) return 'on the dock at the bee cove; the bee cross and the bee cabin are up the shore to the north'
  if (insideLibrary()) return libraryUpstairs()
    ? 'inside the Library, upstairs among the bookshelves, about 90 blocks northwest of the farmhouse; the way home is down the stairs and out the east door'
    : 'inside the Library, on the ground floor (the fireplace is on the south wall), about 90 blocks northwest of the farmhouse; the way home is out the east door'
  const oz = officeZone()
  if (oz === 'three') return 'in the studio, floor three of the studio building (THE MINE CLUB): your desk with the lever mic, the two jingle buttons and a bed; the way home is the elevator down, out the front door and south down the rise'
  if (oz === 'two') return 'in the kitchen on floor two of the studio building; the fridge (baked potatoes) is at the west end, the studio and the beds are one floor up by the elevator'
  if (oz === 'lobby') return 'in the lobby of the studio building (THE MINE CLUB), north of the farm; the studio is on floor three, up the elevator'
  if (distanceFromHome() > HOME_RADIUS) {
    const near = knownPlacesFromHere()[0]
    const wet = bot.entity?.isInWater ? 'in the water, ' : ''
    return near
      ? `${wet}away from the farm; the nearest place you know is ${near.name}, ${near.dist} blocks to the ${near.dir}`
      : `${wet}far from the farm`
  }
  return 'outside on the farm'
}

// ── Heath: the sightings ledger ─────────────────────────────────────────────
// Every fact about the world is a temporally scoped assertion: what was
// observed, how (seen from close by and outdoors, or sensed from world data),
// where she stood, when (wall clock + game day/tick), and how long it stays
// valid. The voice context reads Heath with ages, so she reports observations
// instead of memory, and says "when I last looked" once an entry goes stale.
// A scan with unloaded tiles is skipped, never written as a partial count.
// Persisted to data/heath.json so a restart starts from stale entries rather
// than an empty or falsely fresh view.
const HEATH_FILE = path.join(__dirname, 'data', 'heath.json')
const HEATH_SIGHT_RANGE = 16 // blocks; closer than this and outdoors counts as seen
const HEATH_VALID_MS = {
  crop: 10 * 60 * 1000,      // a game day: crops grow and get harvested
  container: 10 * 60 * 1000, // other bots and players use the same chests
}
const HEATH_SAVE_DEBOUNCE_MS = 60 * 1000
const heath = new Map() // key → entry
let heathSaveTimer = null
function heathLoad () {
  try {
    const raw = JSON.parse(fs.readFileSync(HEATH_FILE, 'utf8'))
    for (const [k, v] of Object.entries(raw)) heath.set(k, v)
    logEvent('heath', `loaded ${heath.size} entries from ${HEATH_FILE}`)
  } catch (e) {
    if (e.code !== 'ENOENT') logEvent('heath', `could not load ${HEATH_FILE}: ${e.message}`)
  }
}
function heathSaveNow () {
  if (heathSaveTimer) { clearTimeout(heathSaveTimer); heathSaveTimer = null }
  if (!heath.size) return
  try { fs.writeFileSync(HEATH_FILE, JSON.stringify(Object.fromEntries(heath), null, 1)) } catch (e) { logEvent('heath', `could not save ${HEATH_FILE}: ${e.message}`) }
}
function heathSaveSoon () {
  if (heathSaveTimer) return
  heathSaveTimer = setTimeout(heathSaveNow, HEATH_SAVE_DEBOUNCE_MS)
}
// The debounced write would be lost on quit; write what is pending on exit.
process.on('exit', () => { if (heathSaveTimer) heathSaveNow() })
heathLoad()
function indoorsAnywhere () { return insideHouse() || insideCabinBedroom() || insideBeeCabin() }
// Record one observation. `at` is where the observed thing is; it decides
// whether this counts as seen (outdoors, within sight range) or sensed.
// `inHand` marks an observation made by opening the thing itself (a chest
// window), which is seen wherever she stands.
function heathRecord (key, { subject, fact, kind, at, inHand = false }) {
  const p = bot.entity?.position
  if (!p || !HEATH_VALID_MS[kind]) return
  const dist = at ? Math.hypot(at.x - p.x, at.z - p.z) : Infinity
  const how = inHand || (!indoorsAnywhere() && dist <= HEATH_SIGHT_RANGE) ? 'saw' : 'sensed'
  const now = Date.now()
  const prev = heath.get(key)
  const entry = {
    subject, fact, kind, how,
    at: at ? { x: Math.round(at.x), y: Math.round(at.y), z: Math.round(at.z) } : null,
    from: describeWhereabouts(),
    seenAtMs: now,
    day: bot.time?.day ?? null,
    tick: bot.time?.timeOfDay ?? null,
    // The last time she saw it herself, kept across sensed refreshes.
    sawAtMs: how === 'saw' ? now : prev?.sawAtMs ?? null,
    sawFact: how === 'saw' ? fact : prev?.sawFact ?? null,
  }
  const changed = !prev || prev.fact !== fact || prev.how !== how
  heath.set(key, entry)
  if (changed) logEvent('heath', `${subject}: ${fact} (${how})`)
  heathSaveSoon()
}
// A container's contents as they were when it closed: item totals, biggest
// first, plus free slots. Named by its label, or by the nearest known place.
function heathRecordContainer (target, win, label = null) {
  const b = target && typeof target.getProperties === 'function' ? target : blockAtPos(target)
  const pos = b?.position || target
  if (!pos || typeof pos.x !== 'number') return
  const slots = win.slots.slice(0, win.slots.length - 36)
  const totals = new Map()
  const discs = []
  let free = 0
  for (const it of slots) {
    if (!it) { free++; continue }
    // Discs are listed by title on their own: one disc would rarely make the
    // six biggest stacks.
    if (isRecordItem(it)) { discs.push(recordInfo(recordKey(it)).title); continue }
    const name = knownItemName(it) || it.displayName || it.name || `item ${it.type}`
    totals.set(name, (totals.get(name) || 0) + it.count)
  }
  const items = [...totals.entries()].sort((a, c) => c[1] - a[1])
  const shown = items.slice(0, 6).map(([n, c]) => `${c} ${n}`)
  if (items.length > 6) shown.push(`${items.length - 6} other kinds`)
  if (discs.length) shown.push(`discs: ${discs.join(', ')}`)
  const near = KNOWN_PLACES
    .map(k => ({ k, d: Math.hypot(k.x - pos.x, k.z - pos.z) }))
    .sort((a, c) => a.d - c.d)[0]
  const kindName = label || (b?.name && b.name !== 'unknown' ? b.name.replace(/_/g, ' ') : 'container')
  const where = near && near.d <= 12 ? ` at ${near.k.name.replace(/ \(.*\)$/, '')}` : ''
  heathRecord(`container:${pos.x},${pos.y},${pos.z}`, {
    subject: `the ${kindName}${where} (${pos.x}, ${pos.y}, ${pos.z})`,
    fact: shown.length ? `${shown.join(', ')}; ${free} of ${slots.length} slots free` : `empty (${slots.length} slots)`,
    kind: 'container',
    at: pos,
    inHand: true,
  })
}
function heathValid (entry, now = Date.now()) {
  return now - entry.seenAtMs <= (HEATH_VALID_MS[entry.kind] ?? 0)
}
function heathAge (ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 90) return 'just now'
  const m = Math.round(s / 60)
  if (m < 90) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 36) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}
function heathSnapshot () {
  const now = Date.now()
  return [...heath.entries()].map(([key, e]) => ({
    key, ...e,
    ageSec: Math.round((now - e.seenAtMs) / 1000),
    valid: heathValid(e, now),
    validForSec: Math.round((HEATH_VALID_MS[e.kind] ?? 0) / 1000),
  })).sort((a, b) => a.ageSec - b.ageSec)
}
function describeHeath () {
  const now = Date.now()
  const lines = heathSnapshot().map(e => {
    const how = e.how === 'saw' ? 'seen with your own eyes' : 'sensed from world data, not seen'
    let line = `- ${e.subject}: ${e.fact} (${how}, ${heathAge(now - e.seenAtMs)}`
    line += e.valid ? ')' : `; STALE: it may have changed since)`
    if (e.how !== 'saw' && e.sawAtMs) line += `; last seen with your own eyes ${heathAge(now - e.sawAtMs)}: ${e.sawFact}`
    return line
  })
  if (!lines.length) return 'Heath, your ledger of observations, is empty: you have not observed the fields or chests yet. You do not know their current state; say so, or offer to go and look.'
  return [
    'Heath, your ledger of what you have actually observed, with how you know it and how old it is:',
    ...lines,
    'Rules: state the condition of things only from Heath or from what is around you right now. If a thing is not in Heath, you do not know its current state; say so. A STALE line is "when I last looked": give its age, or offer to go and look. Describe how something looks (light, colour, motion) only if you saw it with your own eyes in the last few minutes; give sensed facts plainly, as facts.',
  ].join('\n')
}

const EXPRESSIVE_VOICE_RULE = 'Voice rule: NEVER say "task acquired", "task complete", "processing", "initiating", "commencing", "observation noted", or any robotic task-language. Speak with warmth, like a person.'
function buildExpressiveContext (situation) {
  const parts = []
  const atCabin = nearCabin() || insideCabinBedroom()
  const farFromHome = !atCabin && distanceFromHome() > HOME_RADIUS
  parts.push(`It is ${describeTimeOfDay()}${bot.isRaining ? ' and raining' : ''}. You are ${describeWhereabouts()}.`)
  if (indoorsAnywhere()) parts.push('You are indoors. From here you cannot see outside: not the fields, the animals, the sky, or the light. Do not describe how anything outside looks right now.')
  parts.push(describeHeath())
  if (farFromHome) parts.push('You are too far from the farm to see it. You CANNOT see the wheat field, the sheep pen, the farmhouse, the jukebox, or any of the farm surroundings. You know the farm from memory and agricultural instinct — you may sense that crops might need tending based on experience — but you cannot see or directly observe anything at the farm from here.')
  // Where things are, from where she stands. She has been to every one of
  // these; she must never say she does not know where they are.
  const known = knownPlacesFromHere()
  if (known.length) {
    parts.push(`Places you know well, with their coordinates and how far they are from you right now: ${known.map(k => `${k.name} at (${k.x}, ${k.y}, ${k.z}), ${k.dist} blocks ${k.dir}`).join('; ')}. You have been to all of them. Never say you do not know where one of these is or that you have not been there.`)
  }
  if (atBeeCove()) {
    parts.push('You are at the bee cove, your second home: you sleep in the bee cabin here, not at the farm. If asked to go to bed or sleep, use the sleep action (it walks you into the bee cabin bed). If asked to go to the bee cabin, use go_to_bee_cabin. Never say you have no bed here.')
  }
  const worldFacts = [worldContext, seasonalWorldFacts(), eclipseWorldFact()].filter(Boolean).join('\n\n')
  if (worldFacts) parts.push(`Shared world facts for grounding. Use these facts naturally when relevant; do not recite them as a list. Avoid inventing conflicting details.\n${worldFacts}`)
  // Vitals and pockets, so questions like "how are you", "where are you",
  // "what are you carrying" get answered truthfully, in voice — these were
  // scripted handlers before the 2026-06-11 router refactor.
  parts.push(`Your vitals: HP ${bot.health?.toFixed(0) ?? '?'}/20, food ${bot.food ?? '?'}/20, deaths this session: ${deathCount}. Position: ${bot.entity ? posStr(bot.entity.position) : 'unknown'}.`)
  if ((bot.health ?? 20) < 20 || (bot.food ?? 20) < 20) {
    parts.push(`IMPORTANT: you are NOT at full health/hunger right now (HP ${bot.health?.toFixed(0) ?? '?'}/20, food ${bot.food ?? '?'}/20). If anyone asks how you are or how you're feeling, do NOT say "fine" or "good" — report your actual condition in your own voice (hungry, hurt, low, recovering) and say if you need food.`)
  }
  // Self-knowledge: brain mode + journal, so questions like "what brain are
  // you running?" or "do you keep a journal?" get truthful in-voice answers
  // instead of confabulation.
  parts.push(`About yourself: your voice and chat-understanding currently run in "${brainMode}" brain mode (local = your own small model on the farm; claude = a large cloud model for chat while the small model handles idle voice; claude-super = the large cloud model does everything, including your idle voice and diary; claude-private = the large cloud model, and you only speak when spoken to; remote = driven by an outside operator; helm = the operator is directly at the controls, all autonomous behaviors off). The farm keeps a journal — a shared vault of notes on places, procedures, recipes, and observations that the operator maintains — and you write your own diary entry in it each night at bedtime. You may talk about your brain mode, the journal, and your diary plainly when asked.`)
  // The five biggest kinds by total count, plus every disc: a disc is a single
  // item and would never make the top five. Stacks are summed per kind first,
  // so items that stack to 16 (eggs, snowballs) or 1 report their real total
  // instead of losing their smaller stacks to the cut.
  const kinds = new Map()
  for (const it of (bot.inventory?.items() || [])) {
    const label = itemLabel(it)
    const k = kinds.get(label) || { label, count: 0, disc: isRecordItem(it) }
    k.count += it.count
    kinds.set(label, k)
  }
  const byCount = [...kinds.values()].sort((a, b) => b.count - a.count)
  const invKinds = byCount.slice(0, 5)
  for (const k of byCount.slice(5)) if (k.disc) invKinds.push(k)
  const inv = invKinds.map(k => `${k.count}× ${k.label}`)
  parts.push(inv.length ? `Carrying: ${inv.join(', ')}.` : 'Your pockets are empty.')
  if (activeTask.name) parts.push(`You are in the middle of: ${activeTask.name}.`)
  const musicEntries = Object.entries(musicMemory).filter(([, m]) => m.timesHeard > 0)
  if (musicEntries.length) {
    const currentDay = bot.time?.day ?? 0
    const lines = musicEntries
      .sort((a, b) => (a[1].lastHeardDay ?? 0) - (b[1].lastHeardDay ?? 0))
      .map(([name, m]) => {
        const info = recordInfo(name)
        const ago = currentDay && m.lastHeardDay ? currentDay - m.lastHeardDay : null
        let line = `${info.title} (${info.color}): heard ${m.timesHeard}×, last on day ${m.lastHeardDay}${ago != null ? ` (${ago} days ago)` : ''}`
        const mem = m.memories?.length ? m.memories[m.memories.length - 1] : null
        if (mem) line += ` — last time: ${mem.snap}`
        return line
      })
    parts.push(`Record collection (oldest-heard first): ${lines.join('; ')}.`)
  }
  // The jukebox block itself says whether a disc is in it (not which one),
  // and only when the bot is near enough to have it loaded. What the bot
  // heard announced in chat is never passed off as what is in it.
  const jbSeen = jukeboxSeen()
  if (jbSeen === 'empty') {
    parts.push('The jukebox is EMPTY: you can see it from here, and there is no disc in it. Nothing is playing.')
  } else if (jbSeen === 'disc' && !nowPlayingRecord) {
    parts.push('There is a disc in the jukebox (you can see that much), but you cannot tell which one.')
  } else if (jbSeen === 'unknown' && nowPlayingRecord) {
    parts.push(`You cannot see the jukebox from here. The last you heard, "${recordInfo(nowPlayingRecord).title}" was put on; you do not know if it is still in there.`)
  }
  if (nowPlayingRecord && jbSeen === 'disc') {
    const rec = recordInfo(nowPlayingRecord)
    const mem = musicMemory[nowPlayingRecord]
    const memBits = mem && mem.timesHeard
      ? ` You have heard it ${mem.timesHeard} time(s), last on day ${mem.lastHeardDay}.${mem.notes.length ? ` Your private note about it: "${mem.notes[mem.notes.length - 1]}"` : ''}`
      : ''
    const playingNow = nowPlayingEndsAt && Date.now() < nowPlayingEndsAt
    const status = playingNow
      ? `The jukebox is playing "${rec.title}" (the ${rec.color} disc) — about ${Math.round((nowPlayingEndsAt - Date.now()) / 1000)} seconds left in the song.`
      : `The jukebox still has "${rec.title}" (the ${rec.color} disc) in it, but the song has finished — it is quiet now. The disc could be collected or another put on.`
    parts.push(`${status}${rec.factoid ? ` ${rec.factoid}` : ''}${memBits}`)
  }
  if (sustainState.active) {
    const wheat = sustainState.role === 'solo' ? 'solo (both wheat fields + potatoes)' : sustainState.role || 'unknown'
    const potatoRival = rpsRivalName() || 'another bot'
    const potato = sustainState.potatoRole === 'mine' ? ' + potato duty (you won RPS)' : sustainState.potatoRole === 'theirs' ? ` (${potatoRival} has potato duty — they won RPS)` : ''
    parts.push(`You are keeping the fire going (autonomous crop → bio-fuel loop, role: ${wheat}${potato}).`)
  }
  if (followTarget) parts.push(`You are following ${followTarget} around.`)
  if (bot.vehicle && bot.vehicle.name === 'boat' && !isIdleBoating) parts.push('You are riding along as a passenger in a boat — just enjoying the trip.')
  const sheepDesc = describeNamedSheep()
  if (sheepDesc && !farFromHome && (inPen() || !insideHouse())) parts.push(`Named sheep on the farm: ${sheepDesc}.`)
  const others = Object.keys(bot.players || {}).filter(n => n !== bot.username)
  if (others.length) parts.push(`Also on the server: ${others.join(', ')}.`)
  if (recentChat.length) parts.push(`Recent chat:\n${recentChat.join('\n')}`)
  parts.push(EXPRESSIVE_VOICE_RULE)
  parts.push(situation)
  return parts.join('\n\n')
}

// /me lines render in chat as "~<name> <line>", so the line must read as a
// third-person stage direction ("watches a cloud drift overhead"). The models
// drift into first-person persona exclamations ("Good heavens! Observe!"),
// which render as nonsense ("Muse Observe!") — so the prompt states the format
// and asActionText() verifies the render before anything reaches chat.
function actionTextFormatNote () {
  const shown = NICKNAME || bot.username
  return `Format: your line renders as action text after your name — chat will show "* ${shown} <your line>". Write ONE short third-person stage direction that completes that sentence: start with a lowercase present-tense verb ("watches...", "frets over...", "recalculates..."). Stay in persona through word choice, not exclamations. No first person, no quotation marks, no exclamation openers, and never include your own name ("${shown}").`
}

function asActionText (line) {
  let t = line.trim().replace(/^["'`*~]+|["'`*~]+$/g, '').trim()
  // The server renders /me as "* <nick> <line>". The old guard stripped only
  // the ACCOUNT name (Ripplebot) — but the model echoes the display nick
  // (Roz), which sailed through and rendered "* Roz Roz watches..." in chat.
  // Strip every one of our names from the head, repeatedly (doubles happen).
  t = t.replace(/^\/me\s+/i, '') // strip an echoed /me FIRST — a name can hide behind it
  const myNames = [...new Set([bot.username, NICKNAME, personaSpec.name].filter(Boolean))]
  const nameHead = new RegExp(`^(?:${myNames.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[:,]?\\s+`, 'i')
  while (nameHead.test(t)) t = t.replace(nameHead, '')
  if (!t) return null
  // First-person openers and vocative interjections can't follow "~Name " —
  // drop the line rather than print gibberish.
  if (/^(i|i'm|i've|i'd|i'll|me|my|we|oh|ah|alas|heavens|good|dear|behold|observe|what|did|was|by|please|attention|the|a|an|this|that|it|there|here|so|and|but|if|as|then|today|tonight|every|all|one|she|he|they|her|his|our|its)\b/i.test(t)) return null
  return t[0].toLowerCase() + t.slice(1)
}

// One expressive impulse: check the gate, optionally wait (the generation
// happens AT FIRE TIME, after the wait, so the context already contains any
// chat that arrived meanwhile — stale lines are never written), generate from
// the persona spec, speak through the gate. The model may PASS; the local LLM
// being down means silence. Returns whether a line was spoken.
async function impulseExpressive (kind, situation, { me = false, delayMs = 0, skipGate = false } = {}) {
  if (quietMode) return false // quiet hours: no generated speech, no API calls
  if (botcastHolds()) return false // someone is on air
  if (!claudeAmbientAllowed(kind)) return false // API-cost musings: special circumstances only
  if (!skipGate && !expressiveGateOpen(kind)) return false
  if (delayMs) {
    await sleep(delayMs)
    if (!skipGate && !expressiveGateOpen(kind)) return false // something else spoke while we waited
  }
  const gen = () => expressiveGenerate({
    system: personaSpec.systemPrompt,
    exemplars: personaSpec.exemplars,
    context: buildExpressiveContext(me ? `${situation}\n\n${actionTextFormatNote()}` : situation),
  })
  let line = await gen()
  if (!line) return false
  if (me) {
    let action = asActionText(line)
    if (!action) {
      const retry = await gen()
      action = retry ? asActionText(retry) : null
    }
    if (!action) {
      logEvent(kind, `dropped non-action line: ${line}`)
      return false
    }
    line = action
  }
  const spoken = speakExpressive(kind, line, { me })
  if (spoken) logEvent(kind, line)
  return spoken
}

// ── Ambient /me actions ──────────────────────────────────────────────────────
// Quiet signs of inner life: fidgets, observations, pondering. Uses /me so they
// render as action text and don't trigger conversational responses from other bots.
// Independent of stand-down mode — a bot standing still is the ideal time for these.

const AMBIENT_ACTION_MIN_MS = 180_000
const AMBIENT_ACTION_MAX_MS = 420_000
let ambientActionTimerId = null




async function tryAmbientAction () {
  if (activeTask.name !== null) return
  if (botcastLive()) return // no games, music questions or musings while a show is on air
  if (bot.isSleeping) return
  if (goInsideBusy || penTraversalBusy) return
  if (!idleWanderEnabled) return // "stand down" silences ambient chatter too
  if (christmasSeason() && Math.random() < CHRISTMAS_TREE_MOMENT_CHANCE && await tryChristmasTreeMoment()) return
  if (!rpsState && Math.random() < 0.15) {
    const started = await runFunRpsChallenger()
    if (started) return
  }
  if (!rpsState && !musicAskState && Math.random() < 0.12 && expressiveGateOpen('music')) {
    const asked = await runMusicQuestion()
    if (asked) return
  }
  if (!expressiveGateOpen('ambient')) return
  if (Math.random() < 0.4 && await tryWildlifeComment()) return
  const ambientLocation = insideHouse()
    ? 'You are inside the house. You can see: walls, beds, chests, the furnace, a door. You CANNOT see the sheep, the wheat field, the sky, the sun, clouds, or wildlife from here.'
    : inPen()
      ? ('You are in the sheep pen. You can see: sheep, the fence, grass, the sky. You cannot see the wheat field or the house interior from here.' +
         (describeNamedSheep() ? ` You recognize ${describeNamedSheep()} among the flock — they are family.` : ''))

      : inWheatField()
        ? 'You are standing in the wheat field. You can see: wheat rows, the sky, the farmhouse in the distance. You cannot see the sheep pen or the house interior from here.'
        : insideCabinBedroom()
          ? 'You are in the bedroom of the ocean cabin. You can see: beds, the corridor, the sea outside the windows. You CANNOT see the farm, the wheat field, or the sheep from here.'
          : nearCabin()
            ? 'You are at the ocean cabin by the sea. You can see: the dock, the water, the cabin structure, the sky. You CANNOT see the farm, the wheat field, or the sheep from here.'
            : distanceFromHome() > HOME_RADIUS
              ? 'You are far from the farm. You CANNOT see the wheat field, the sheep, the farmhouse, or any farm surroundings. Describe only what might be in your immediate surroundings — unfamiliar terrain, the sky, the weather.'
              : 'You are outside on the open farm. You can see: the farmhouse, the field, the sky, trees. You cannot see the house interior from here.'
  await impulseExpressive('ambient',
    `${ambientLocation} Nothing in particular is happening — a quiet moment. Offer one small idle action or passing thought, written as action text (it renders after your name, like "watches a cloud drift overhead"). Only reference things you can actually see from where you are.`,
    { me: true })
}


// Unknown-entity wildlife classification. Modded ambient mobs (squirrels,
// butterflies, birds...) all report empty names, and the farm is ringed with
// empty-name entities that never move (decorations, resting butterflies) —
// so movement between watcher samples is the gate: no displacement, no
// wildlife. Movers in the air are butterflies/birds; movers on the ground
// are squirrels. One comment per individual, ever-greens pruned.
const UNKNOWN_WILDLIFE_MOVE_BLOCKS = 1.5    // min horizontal travel between samples
const SQUIRREL_DART_BLOCKS = 3              // squirrels dart; butterflies drift
const BUTTERFLY_FLUTTER_DY = 0.5            // vertical wobble between samples
const WILDLIFE_TRACK_STALE_MS = 60_000
const WILDLIFE_COMMENT_DEDUPE_MS = 600_000  // one comment per individual per 10 min
const unknownEntityTracks = new Map()       // id -> { x, y, z, at }
const wildlifeCommentedAt = new Map()       // id -> last comment timestamp

function isAirborneEntity (e) {
  const below = bot.blockAt(e.position.floored().offset(0, -1, 0))
  return !!below && below.name === 'air'
}

function classifyUnknownEntity (e, now) {
  const prev = unknownEntityTracks.get(e.id)
  unknownEntityTracks.set(e.id, { x: e.position.x, y: e.position.y, z: e.position.z, at: now })
  if (!prev) return null
  const moved = Math.hypot(e.position.x - prev.x, e.position.z - prev.z)
  const flutter = Math.abs(e.position.y - prev.y)
  if (moved < UNKNOWN_WILDLIFE_MOVE_BLOCKS && flutter < BUTTERFLY_FLUTTER_DY) return null
  if (e.position.y > bot.entity.position.y + 2) return 'butterfly'  // well overhead
  if (moved >= SQUIRREL_DART_BLOCKS) return 'squirrel'              // darting = ground critter
  return (flutter >= BUTTERFLY_FLUTTER_DY || isAirborneEntity(e)) ? 'butterfly' : 'squirrel'
}

function getWildlifeNearby () {
  if (!bot.entity) return null
  const now = Date.now()
  const found = []
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity) continue
    const d = e.position.distanceTo(bot.entity.position)
    if (d > 16) continue
    if (e.name === 'wolf') found.push({ type: 'wolf', dist: d })
    else if (e.name === 'sheep') found.push({ type: 'sheep', dist: d })
    else if (!e.name && e.type !== 'player' && e.type !== 'object' && d < 12 &&
             e.position.y >= bot.entity.position.y - 2 && e.position.y <= bot.entity.position.y + 8) {
      const type = classifyUnknownEntity(e, now)
      if (!type) continue
      if (now - (wildlifeCommentedAt.get(e.id) || 0) < WILDLIFE_COMMENT_DEDUPE_MS) continue
      found.push({ type, dist: d, id: e.id })
    }
  }
  for (const [id, t] of unknownEntityTracks) {
    if (now - t.at > WILDLIFE_TRACK_STALE_MS) unknownEntityTracks.delete(id)
  }
  for (const [id, t] of wildlifeCommentedAt) {
    if (now - t > WILDLIFE_COMMENT_DEDUPE_MS) wildlifeCommentedAt.delete(id)
  }
  if (!found.length) return null
  found.sort((a, b) => a.dist - b.dist)
  return found[0]
}

async function tryWildlifeComment () {
  if (!idleWanderEnabled) return false
  if (insideHouse()) return false
  if (!expressiveGateOpen('wildlife')) return false
  const wildlife = getWildlifeNearby()
  if (!wildlife) return false
  if (wildlife.id) wildlifeCommentedAt.set(wildlife.id, Date.now())
  return impulseExpressive('wildlife',
    `A ${wildlife.type} is nearby, about ${Math.round(wildlife.dist)} blocks away. React to seeing it, as action text.`,
    { me: true })
}

let squirrelWatcherId = null

async function checkSquirrelNearby () {
  if (!bot.entity) return
  if (bot.isSleeping) return
  if (!idleWanderEnabled) return
  if (insideHouse()) return
  // Detect before gating: getWildlifeNearby refreshes the movement tracks,
  // which need a sample every tick for displacement to mean anything.
  const wildlife = getWildlifeNearby()
  if (!wildlife || (wildlife.type !== 'squirrel' && wildlife.type !== 'butterfly')) return
  if (!expressiveGateOpen(wildlife.type)) return
  wildlifeCommentedAt.set(wildlife.id, Date.now())
  const prompt = wildlife.type === 'squirrel'
    ? `A squirrel just darted past, about ${Math.round(wildlife.dist)} blocks away. React to it, as action text.`
    : `A butterfly just fluttered by, about ${Math.round(wildlife.dist)} blocks away. React to it, as action text.`
  await impulseExpressive(wildlife.type, prompt, { me: true })
}

function startSquirrelWatcher () {
  if (squirrelWatcherId) return
  squirrelWatcherId = setInterval(() => {
    scanNamedSheep()
    checkSquirrelNearby().catch(e => logEvent('squirrel', `impulse error: ${e.message}`))
  }, 7_000)
  logEvent('squirrel-watcher', 'started, checking every 7s')
}


// ── Named sheep ──────────────────────────────────────────────────────────────
// Track specific sheep by dyed wool color. Colors are MC 1.12.2 wool data values.
const NAMED_SHEEP = [
  { name: 'Frue', color: 13 },   // green wool
  { name: 'Fluffy', color: 12 }, // brown wool
]
const namedSheepTracking = new Map()

function getSheepColor (entity) {
  if (!entity || entity.name !== 'sheep' || !entity.metadata) return -1
  const flags = entity.metadata[13]
  return typeof flags === 'number' ? flags & 0x0F : -1
}

function scanNamedSheep () {
  if (!bot.entity) return
  const now = Date.now()
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || e.name !== 'sheep') continue
    if (e.position.distanceTo(bot.entity.position) > 24) continue
    const color = getSheepColor(e)
    const spec = NAMED_SHEEP.find(s => s.color === color)
    if (spec) {
      namedSheepTracking.set(e.id, {
        name: spec.name, color: spec.color,
        x: +e.position.x.toFixed(1), y: +e.position.y.toFixed(1), z: +e.position.z.toFixed(1),
        lastSeen: now,
      })
    }
  }
  for (const [id, info] of namedSheepTracking) {
    if (now - info.lastSeen > 300_000) namedSheepTracking.delete(id)
  }
}

function getNamedSheepNearby () {
  scanNamedSheep()
  return [...namedSheepTracking.values()]
}

function describeNamedSheep () {
  const sheep = getNamedSheepNearby()
  if (!sheep.length) return null
  return sheep.map(s => `${s.name} (the ${NAMED_SHEEP.find(n => n.color === s.color)?.color === 13 ? 'green' : 'brown'} sheep)`).join(' and ')
}

function startAmbientActionTimer () {
  if (ambientActionTimerId) return
  function scheduleNext () {
    const delay = AMBIENT_ACTION_MIN_MS + Math.random() * (AMBIENT_ACTION_MAX_MS - AMBIENT_ACTION_MIN_MS)
    ambientActionTimerId = setTimeout(() => {
      tryAmbientAction().catch(e => logEvent('ambient', `impulse error: ${e.message}`))
      scheduleNext()
    }, delay)
  }
  scheduleNext()
  logEvent('ambient-action', `timer started, interval ${AMBIENT_ACTION_MIN_MS / 1000}–${AMBIENT_ACTION_MAX_MS / 1000}s`)
}


// Wheat-ready alert mode. This is intentionally louder than ambient chatter:
// when every known wheat tile is mature, remind nearby humans until one
// of them acknowledges the alert. The snooze resets only after the field stops
// being fully mature, so the next growth cycle can alert again.
const WHEAT_CROP_ROWS = [
  { label: 'north field north rows', xMin: NORTH_FIELD_BOUNDS.xMin, xMax: NORTH_FIELD_BOUNDS.xMax, zs: [551, 552, 553] },
  { label: 'north field south rows', xMin: NORTH_FIELD_BOUNDS.xMin, xMax: NORTH_FIELD_BOUNDS.xMax, zs: [555, 556, 557] },
  { label: 'south field north rows', xMin: FIELD_BOUNDS.xMin, xMax: FIELD_BOUNDS.xMax, zs: [559, 560, 561] },
  { label: 'south field south rows', xMin: FIELD_BOUNDS.xMin, xMax: FIELD_BOUNDS.xMax, zs: [563, 564, 565] },
]
const WHEAT_READY_CHECK_MS = 5000
const WHEAT_READY_ALERT_MS = 120000
const WHEAT_READY_LINES = [
  'I think the wheat should be ready by now.',
  'Harvest reminder: the wheat is probably ready.',
  'Farming instinct says the wheat has had enough time to grow.',
  'I have a feeling the wheat is ready for harvest.',
  'If my timing is right, the wheat should be fully grown.',
  'The wheat ought to be ready. Want me to go check?',
  'My farmer sense is tingling. Harvest time, maybe?',
  'It has been long enough — the wheat is probably ripe.',
]
const WHEAT_READY_NIGHT_LINES = [
  'It is bedtime now, but I think the wheat will be ready in the morning.',
  'Night has arrived. The wheat should be ready by morning.',
  'Sleep first, harvest later. I think the wheat is done growing.',
  'The wheat is probably ready, but so are the beds. Morning harvest.',
]
const WHEAT_SNOOZE_ACK_LINES = [
  'Got it. Wheat alert snoozed until the next growth cycle.',
  'Acknowledged. I will stop announcing the wheat until it grows again.',
  'Copy that. Wheat bulletin paused.',
  'Understood. The wheat and I will be quietly mature now.',
]
const wheatReadyState = {
  ready: false,
  snoozed: false,
  lastAlertAt: 0,
  timer: null,
  lastScan: null,
}

// Field scans walk ~350 blocks; the sustain poll, wheat-ready watcher, and
// bake collector all scan within the same 5s window. A short TTL cache lets
// them share one scan — crops only change on bot action or slow growth, so
// 2.5s of staleness is harmless (harvest re-scans tile-by-tile anyway).
const FIELD_SCAN_TTL_MS = 2500
const fieldScanCache = new Map() // key -> { at, result }
function cachedFieldScan (key, compute) {
  const hit = fieldScanCache.get(key)
  if (hit && Date.now() - hit.at < FIELD_SCAN_TTL_MS) return hit.result
  const result = compute()
  fieldScanCache.set(key, { at: Date.now(), result })
  return result
}

function scanKnownWheatFields (fieldFilter = null) {
  return cachedFieldScan(`wheat:${fieldFilter || 'all'}`, () => scanKnownWheatFieldsUncached(fieldFilter))
}

function scanKnownWheatFieldsUncached (fieldFilter = null) {
  if (!bot.entity) return { ready: false, expected: 0, wheat: 0, mature: 0, loaded: 0 }
  let expected = 0
  let loaded = 0
  let wheat = 0
  let mature = 0
  const perField = new Map() // 'north field' → counts, for Heath
  for (const section of WHEAT_CROP_ROWS) {
    if (fieldFilter && !section.label.startsWith(`${fieldFilter} field`)) continue
    const field = section.label.replace(/ field .*/, ' field')
    const f = perField.get(field) || { expected: 0, loaded: 0, wheat: 0, mature: 0, xSum: 0, zSum: 0 }
    perField.set(field, f)
    for (const z of section.zs) {
      for (let x = section.xMin; x <= section.xMax; x++) {
        expected++; f.expected++; f.xSum += x; f.zSum += z
        const block = bot.blockAt(new Vec3(x, 64, z))
        if (!block) continue
        loaded++; f.loaded++
        if (block.name !== 'wheat') continue
        wheat++; f.wheat++
        if (block.metadata === 7) { mature++; f.mature++ }
      }
    }
  }
  for (const [field, f] of perField) {
    if (f.loaded < f.expected) continue
    const unplanted = f.expected - f.wheat
    heathRecord(`wheat:${field}`, {
      subject: `the ${field} wheat`,
      fact: `${f.mature} of ${f.expected} tiles ripe${unplanted ? `, ${unplanted} unplanted` : ''}`,
      kind: 'crop',
      at: { x: f.xSum / f.expected, y: 64, z: f.zSum / f.expected },
    })
  }
  const maturePct = expected > 0 ? (mature / expected) * 100 : 0
  return {
    ready: expected > 0 && loaded === expected && wheat === expected && mature === expected,
    expected, loaded, wheat, mature, maturePct,
  }
}

function scanKnownPotatoField () {
  return cachedFieldScan('potato', scanKnownPotatoFieldUncached)
}

function scanKnownPotatoFieldUncached () {
  if (!bot.entity) return { ready: false, expected: 0, potatoes: 0, mature: 0, loaded: 0, maturePct: 0 }
  let expected = 0
  let loaded = 0
  let potatoes = 0
  let mature = 0
  for (let z = POTATO_BOUNDS.zMin; z <= POTATO_BOUNDS.zMax; z++) {
    for (let x = POTATO_BOUNDS.xMin; x <= POTATO_BOUNDS.xMax; x++) {
      expected++
      const block = bot.blockAt(new Vec3(x, POTATO_BOUNDS.y, z))
      if (!block) continue
      loaded++
      if (block.name !== 'potatoes') continue
      potatoes++
      if (block.metadata === 7) mature++
    }
  }
  if (loaded === expected) {
    heathRecord('potatoes', {
      subject: 'the potato field',
      fact: `${mature} of ${potatoes} potato plants ripe${expected - potatoes ? `, ${expected - potatoes} tiles without a plant` : ''}`,
      kind: 'crop',
      at: { x: (POTATO_BOUNDS.xMin + POTATO_BOUNDS.xMax) / 2, y: POTATO_BOUNDS.y, z: (POTATO_BOUNDS.zMin + POTATO_BOUNDS.zMax) / 2 },
    })
  }
  const maturePct = potatoes > 0 ? (mature / potatoes) * 100 : 0
  return {
    ready: potatoes > 0 && mature === potatoes,
    expected, loaded, potatoes, mature, maturePct,
  }
}

function knownWheatTilePositions () {
  const tiles = []
  for (const section of WHEAT_CROP_ROWS) {
    for (const z of section.zs) {
      for (let x = section.xMin; x <= section.xMax; x++) {
        tiles.push({ x, y: 64, z, section: section.label })
      }
    }
  }
  return tiles
}

function findBareWheatTiles () {
  const bare = []
  for (const tile of knownWheatTilePositions()) {
    const cropBlock = bot.blockAt(new Vec3(tile.x, tile.y, tile.z))
    const below = bot.blockAt(new Vec3(tile.x, tile.y - 1, tile.z))
    if (!below || below.name !== 'farmland') continue
    if (!cropBlock || cropBlock.name === 'air') {
      bare.push({ ...tile, reason: !cropBlock ? 'unloaded_or_air' : 'air' })
      continue
    }
    if (['tallgrass', 'deadbush'].includes(cropBlock.name)) {
      bare.push({ ...tile, reason: `replaceable:${cropBlock.name}` })
    }
  }
  return bare
}

async function repairBareWheatTilesFromFieldVisit ({ announce = true, limit = 108 } = {}) {
  if (!inWheatField()) return { repaired: 0, bare: 0, skipped: 'not_in_field' }

  const bare = findBareWheatTiles().slice(0, limit)
  if (!bare.length) return { repaired: 0, bare: 0 }

  const seedItem = bot.inventory.items().find(i => i.name === 'wheat_seeds' || i.name === 'seeds')
  if (!seedItem) {
    if (announce) logEvent('wheat-repair', `bare=${bare.length} no seeds`)
    logEvent('wheat-repair', `bare=${bare.length} no seeds`)
    return { repaired: 0, bare: bare.length, noSeeds: true }
  }

  if (announce) logEvent('wheat-repair', `replanting ${bare.length} bare tile(s)`)
  logEvent('wheat-repair', `start bare=${bare.length}`)

  let repaired = 0
  try {
    for (const tile of bare) {
      await pathTo({ x: tile.x, y: tile.y, z: tile.z }, 1, 5000)
      await sleep(150)

      const freshCrop = bot.blockAt(new Vec3(tile.x, tile.y, tile.z))
      const freshBelow = bot.blockAt(new Vec3(tile.x, tile.y - 1, tile.z))
      if (!freshBelow || freshBelow.name !== 'farmland') continue
      if (freshCrop && freshCrop.name === 'wheat') continue
      if (freshCrop && freshCrop.name !== 'air' && !['tallgrass', 'deadbush'].includes(freshCrop.name)) {
        logEvent('wheat-repair', `skip ${tile.x},${tile.y},${tile.z}: occupied by ${freshCrop.name}`)
        continue
      }

      const seeds = bot.inventory.items().find(i => i.name === 'wheat_seeds' || i.name === 'seeds')
      if (!seeds) {
        logEvent('wheat-repair', 'ran out of seeds')
        break
      }

      try {
        await bot.equip(seeds, 'hand')
        await bot.placeBlock(freshBelow, new Vec3(0, 1, 0))
        repaired++
        logEvent('wheat-repair', `replanted ${tile.x},${tile.y},${tile.z}`)
        await sleep(250)
      } catch (e) {
        const afterFail = bot.blockAt(new Vec3(tile.x, tile.y, tile.z))
        if (afterFail && afterFail.name === 'wheat') {
          repaired++
          logEvent('wheat-repair', `replanted ${tile.x},${tile.y},${tile.z} despite timeout`)
        } else {
          logEvent('wheat-repair', `plant fail ${tile.x},${tile.y},${tile.z}: ${e.message}`)
        }
      }
    }
  } finally {
    await clearHand()
  }

  if (announce) logEvent('wheat-repair', `done repaired=${repaired}/${bare.length}`)
  logEvent('wheat-repair', `done repaired=${repaired}/${bare.length}`)
  return { repaired, bare: bare.length }
}

function findBarePotatoTiles () {
  const bare = []
  for (let z = POTATO_BOUNDS.zMin; z <= POTATO_BOUNDS.zMax; z++) {
    for (let x = POTATO_BOUNDS.xMin; x <= POTATO_BOUNDS.xMax; x++) {
      const below = bot.blockAt(new Vec3(x, POTATO_BOUNDS.y - 1, z))
      if (!below || below.name !== 'farmland') continue
      const cropBlock = bot.blockAt(new Vec3(x, POTATO_BOUNDS.y, z))
      if (!cropBlock) continue
      if (cropBlock.name === 'potatoes') continue
      if (cropBlock.name === 'air' || cropBlock.name === 'tallgrass' || cropBlock.name === 'deadbush') {
        bare.push({ x, y: POTATO_BOUNDS.y, z, reason: `bare:${cropBlock.name}` })
      }
    }
  }
  return bare
}

function inPotatoField () {
  const p = bot.entity?.position
  if (!p) return false
  return p.x >= POTATO_BOUNDS.xMin - 0.75 && p.x <= POTATO_BOUNDS.xMax + 0.75 &&
    p.z >= POTATO_BOUNDS.zMin - 0.75 && p.z <= POTATO_BOUNDS.zMax + 0.75 &&
    p.y >= 62 && p.y <= 66
}

async function repairBarePotatoTilesFromFieldVisit ({ announce = true, limit = 108 } = {}) {
  const bare = findBarePotatoTiles().slice(0, limit)
  if (!bare.length) return { repaired: 0, bare: 0 }

  const potatoItem = bot.inventory.items().find(i => i.name === 'potato')
  if (!potatoItem) {
    if (announce) logEvent('potato-repair', `bare=${bare.length} no potatoes`)
    return { repaired: 0, bare: bare.length, noPotatoes: true }
  }

  if (announce) logEvent('potato-repair', `replanting ${bare.length} bare tile(s)`)

  let repaired = 0
  try {
    for (const tile of bare) {
      await pathTo({ x: tile.x, y: tile.y, z: tile.z }, 1, 5000)
      await sleep(150)

      const freshCrop = bot.blockAt(new Vec3(tile.x, tile.y, tile.z))
      const freshBelow = bot.blockAt(new Vec3(tile.x, tile.y - 1, tile.z))
      if (!freshBelow || freshBelow.name !== 'farmland') continue
      if (freshCrop && freshCrop.name === 'potatoes') continue
      if (freshCrop && freshCrop.name !== 'air' && !['tallgrass', 'deadbush'].includes(freshCrop.name)) {
        logEvent('potato-repair', `skip ${tile.x},${tile.y},${tile.z}: occupied by ${freshCrop.name}`)
        continue
      }

      const potato = bot.inventory.items().find(i => i.name === 'potato')
      if (!potato) {
        logEvent('potato-repair', 'ran out of potatoes')
        break
      }

      try {
        await bot.equip(potato, 'hand')
        await bot.placeBlock(freshBelow, new Vec3(0, 1, 0))
        repaired++
        logEvent('potato-repair', `replanted ${tile.x},${tile.y},${tile.z}`)
        await sleep(250)
      } catch (e) {
        const afterFail = bot.blockAt(new Vec3(tile.x, tile.y, tile.z))
        if (afterFail && afterFail.name === 'potatoes') {
          repaired++
          logEvent('potato-repair', `replanted ${tile.x},${tile.y},${tile.z} despite timeout`)
        } else {
          logEvent('potato-repair', `plant fail ${tile.x},${tile.y},${tile.z}: ${e.message}`)
        }
      }
    }
  } finally {
    await clearHand()
  }

  if (announce) logEvent('potato-repair', `done repaired=${repaired}/${bare.length}`)
  return { repaired, bare: bare.length }
}

let proactiveRepairBusy = false
setInterval(async () => {
  if (!rawState.spawned) return
  // Helm mode: the operator drives. This scan fires whenever the bot is outdoors
  // with no activeTask — which includes every operator pathfind — and hijacked
  // Roz mid-errand four times on 2026-09-28 (one tile that never replants kept
  // pulling her back to the potatoes).
  if (brainMode === 'helm') return
  // Farm only. The potato patch is in view from the bee cross (~340 blocks):
  // a bare tile there sent Roz walking for the farm mid bee round and into
  // the sea (2026-11-16, first keeper run outside helm mode).
  if (distanceFromHome() > HOME_RADIUS) return
  if (proactiveRepairBusy) return
  if (activeTask.name) return
  if (isBedtime()) return
  if (insideHouse() || inPen()) return
  if (Date.now() - lastFieldRepairAt < FIELD_WANDER_REPAIR_COOLDOWN_MS) return

  const bareWheat = findBareWheatTiles()
  const barePotato = findBarePotatoTiles()
  if (!bareWheat.length && !barePotato.length) return

  proactiveRepairBusy = true
  try {
    if (bareWheat.length) {
      logEvent('wheat-repair', `proactive scan found ${bareWheat.length} bare tile(s)`)
      if (!inWheatField()) {
        const pt = WHEAT_FIELD_STAND_POINTS[Math.floor(Math.random() * WHEAT_FIELD_STAND_POINTS.length)]
        await pathTo(pt, 1, 8000)
      }
      if (inWheatField()) await repairBareWheatTilesFromFieldVisit({ announce: true })
    }
    if (barePotato.length && !isBedtime() && !activeTask.name) {
      logEvent('potato-repair', `proactive scan found ${barePotato.length} bare tile(s)`)
      if (!inPotatoField()) {
        await pathTo(HARVEST_WAYPOINTS.potato_approach, 1, 8000)
      }
      await repairBarePotatoTilesFromFieldVisit({ announce: true })
    }
  } catch (e) {
    if (e.name !== 'AbortError') logEvent('field-repair', `proactive repair failed: ${e.message}`)
  }
  proactiveRepairBusy = false
}, 15 * 1000)

function pickWheatReadyLine () {
  const pool = isBedtime()
    ? withPersonaSlot(WHEAT_READY_NIGHT_LINES, 'wheatReadyNight')
    : withPersonaSlot(WHEAT_READY_LINES, 'wheatReady')
  return pickAvoidingRecentPhrase(pool)
}

const WHEAT_ACK_RE = /\b(got it|we know|i know|i hear you|heard you|enough|ok ok|okay okay|we get it|yes we know|yeah we know)\b/i
// Nothing left once the acknowledgment, names and filler words are gone.
function isBareAck (message) {
  let rest = String(message).replace(new RegExp(WHEAT_ACK_RE.source, 'gi'), ' ')
  for (const n of KNOWN_BOT_NAMES) rest = rest.replace(new RegExp(`\\b${n.replace(/[^a-z0-9]/gi, '')}\\b`, 'gi'), ' ')
  if (nickRe) rest = rest.replace(new RegExp(nickRe.source, 'gi'), ' ')
  rest = rest.replace(/\b(?:ok(?:ay)?|yes|yeah|yep|sure|alright|fine|thanks?|thank\s+you|already|now)\b/gi, ' ')
  // A misspelled bot name ("Msue") is still a name, not more to answer.
  const words = rest.split(/[^a-z0-9]+/i).filter(Boolean)
  return words.every(w => looksLikeMisspelledBotName(w))
}
function looksLikeMisspelledBotName (word) {
  const w = word.toLowerCase()
  if (w.length < 3) return false
  return [...KNOWN_BOT_NAMES].some(n => {
    const name = n.toLowerCase().replace(/[^a-z0-9]/g, '')
    return name.length >= 3 && Math.abs(name.length - w.length) <= 1 && editDistance(w, name) <= 2
  })
}
function editDistance (a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}
function snoozeWheatReadyAlerts (username = 'someone', { quiet = false } = {}) {
  if (!wheatReadyState.ready || wheatReadyState.snoozed) return false
  wheatReadyState.snoozed = true
  wheatReadyState.lastAlertAt = 0
  // Only a bot that brought the wheat up answers to being told it was heard.
  if (!quiet && wheatReadyState.alerted && brainMode !== 'helm') {
    const pool = withPersonaSlot(WHEAT_SNOOZE_ACK_LINES, 'wheatSnoozeAck')
    say(pool[Math.floor(Math.random() * pool.length)])
  }
  logEvent('wheat-alert', `snoozed by ${username}${quiet ? ' (said to another bot — silently)' : ''}`)
  return true
}

function tryWheatReadyAlert () {
  const scan = scanKnownWheatFields()
  wheatReadyState.lastScan = scan
  if (!scan.ready) {
    if (wheatReadyState.ready) logEvent('wheat-alert', `reset: mature=${scan.mature}/${scan.expected} wheat=${scan.wheat}/${scan.expected} loaded=${scan.loaded}/${scan.expected}`)
    wheatReadyState.ready = false
    wheatReadyState.snoozed = false
    wheatReadyState.alerted = false
    wheatReadyState.lastAlertAt = 0
    return
  }

  if (!wheatReadyState.ready) {
    wheatReadyState.ready = true
    wheatReadyState.snoozed = false
    wheatReadyState.lastAlertAt = 0
    logEvent('wheat-alert', `ready: mature=${scan.mature}/${scan.expected}`)
  }

  if (wheatReadyState.snoozed) return
  // A field report never breaks into a broadcast: it waits for the show to end.
  if (broadcastUnderway()) return
  if (brainMode === 'helm') return // operator speaks for Roz in helm mode; ready state still tracked + logged
  // The alert is for people. With only bots (or people away from the keys)
  // online, nobody is there to harvest on it, so it stays quiet; it speaks
  // once a person is back, on its usual cadence.
  if (!humanPlayersOnline()) return
  // On fire duty the loop harvests the wheat itself, so offering to harvest it
  // is noise (2026-10-09: Muse kept asking while already on duty).
  if (sustainState.active || /harvest/.test(activeTask.name || '')) return
  const homeDist = distanceFromHome()
  if (!Number.isFinite(homeDist) || homeDist > HOME_RADIUS) return
  const now = Date.now()
  if (now - wheatReadyState.lastAlertAt < WHEAT_READY_ALERT_MS) return
  wheatReadyState.lastAlertAt = now
  wheatReadyState.alerted = true
  say(pickWheatReadyLine())
}

function startWheatReadyWatcher () {
  if (wheatReadyState.timer) return
  wheatReadyState.timer = setInterval(() => {
    try { tryWheatReadyAlert() } catch (e) { logEvent('wheat-alert', `error: ${e.message}`) }
  }, WHEAT_READY_CHECK_MS)
  logEvent('wheat-alert', `watching ${WHEAT_CROP_ROWS.reduce((sum, s) => sum + (s.xMax - s.xMin + 1) * s.zs.length, 0)} wheat tiles`)
}

// Order a list of {x,z} tiles into a counter-clockwise nautilus starting
// from the SE corner (max x, max z): walk west along the south edge, north
// along the west edge, east along the north edge, south along the east edge,
// then spiral inward. Tiles not in the bounding box are appended at the end
// so we never silently drop one. Used by runHarvestRightClick to walk the
// field in the canonical nautilus pattern.
function orderNautilusCCW (tiles) {
  if (!tiles.length) return []
  const set = new Set(tiles.map(t => `${t.x},${t.z}`))
  const byKey = new Map(tiles.map(t => [`${t.x},${t.z}`, t]))
  const xs = tiles.map(t => t.x); const zs = tiles.map(t => t.z)
  let xMin = Math.min(...xs), xMax = Math.max(...xs)
  let zMin = Math.min(...zs), zMax = Math.max(...zs)
  const order = []
  const seen = new Set()
  const visit = (x, z) => {
    const k = `${x},${z}`
    if (set.has(k) && !seen.has(k)) {
      order.push(byKey.get(k))
      seen.add(k)
    }
  }
  while (xMin <= xMax && zMin <= zMax) {
    // South edge: walk west (max x → min x) at z = zMax
    for (let x = xMax; x >= xMin; x--) visit(x, zMax)
    zMax--
    if (zMin > zMax) break
    // West edge: walk north (max z → min z) at x = xMin
    for (let z = zMax; z >= zMin; z--) visit(xMin, z)
    xMin++
    if (xMin > xMax) break
    // North edge: walk east (min x → max x) at z = zMin
    for (let x = xMin; x <= xMax; x++) visit(x, zMin)
    zMin++
    if (zMin > zMax) break
    // East edge: walk south (min z → max z) at x = xMax
    for (let z = zMin; z <= zMax; z++) visit(xMax, z)
    xMax--
  }
  // Safety: append any tile we somehow missed.
  for (const t of tiles) {
    const k = `${t.x},${t.z}`
    if (!seen.has(k)) order.push(t)
  }
  return order
}

// Right-click harvest: activate_block on each wheat tile. The Forge mod
// handles harvest+replant in one action — we do not dig, do not place_block,
// do not filter by metadata (immature is a safe no-op). Drops mostly land in
// inventory but some still hit the ground when the bot activates from 2-3
// blocks away, so a full-coverage sweep of the harvested half follows.
//
// Walking pattern: counter-clockwise nautilus from the SE corner. It
// minimizes
// total walking distance and keeps the bot near each drop it generates.
async function runHarvestRightClick ({ half = 'all', user, autoDeposit = null, keepSeeds = false, skipDeposit = false } = {}) {
  const task = beginTask('harvest', half, { busyLine: BUSY_LINE })
  if (!task.allowed) return
  const { myGen, startDeaths } = task
  try {

    // If it's nighttime or bedtime, sleep first then start fresh in the morning.
    const t = bot.time || {}
    if (!t.isDay || isBedtime()) {
      await yieldToBedtime(myGen)
      if (deathCount > startDeaths) throw new Error('died during pre-harvest sleep')
    }
    await festiveHarvestMusicStart(myGen)

    const halfLabel = half === 'all' ? 'both fields'
      : half === 'north-field' ? 'the north field'
      : half === 'south-field' ? 'the south field'
      : `the ${half} half`
    say(pickLine(withPersonaSlot(HARVEST_START_LINES, 'harvestStart'), { userTag: user ? ' ' + user + ',' : '', half: halfLabel }))
    logEvent('harvest-rc', `start half=${half} startDeaths=${startDeaths}`)

    if (insideHouse()) {
      logEvent('harvest-rc', 'inside house — exiting first')
      await runGoOutside('wheat')
      if (deathCount > startDeaths) throw new Error('died exiting house')
      if (insideHouse()) {
        logEvent('harvest-rc', 'still inside after exit attempt — aborting')
        return
      }
    }

    // Travel: detour around the tree, then to the target field center.
    await leaveFarmPortByPath(() => abortGen === myGen)
    await pathTo(HARVEST_WAYPOINTS.field_east_approach, 1)
    const targetCenter = (half === 'north-field')
      ? HARVEST_WAYPOINTS.north_field_center
      : HARVEST_WAYPOINTS.field_center
    await pathTo(targetCenter, 1)
    if (deathCount > startDeaths) throw new Error('died en route')

    const mcData = require('minecraft-data')(bot.version)
    const wheatId = mcData.blocksByName.wheat?.id
    if (wheatId === undefined) throw new Error('wheat block id unknown')
    const wheatCountBefore = bot.inventory.items()
      .filter(i => i.name === 'wheat').reduce((s, i) => s + i.count, 0)

    const SWEEP_ZS = {
      'north': [559, 560, 561],
      'south': [563, 564, 565],
      'south-field': [559, 560, 561, 563, 564, 565],
      'north-field': [555, 556, 557, 551, 552, 553],
    }

    async function harvestAndSweepField (fieldHalf, label) {
      let fieldWheat = bot.findBlocks({ matching: wheatId, maxDistance: 32, count: 400 })
      fieldWheat = filterByHalf(fieldWheat, fieldHalf)
      logEvent('harvest-rc', `found ${fieldWheat.length} wheat tiles in ${fieldHalf}`)
      if (!fieldWheat.length) {
        logEvent('harvest-rc', `no wheat tiles in ${label}`)
        return { activated: 0, harvested: 0 }
      }
      fieldWheat = orderNautilusCCW(fieldWheat)
      logEvent('harvest-rc', `right-clicking ${fieldWheat.length} tiles in ${label}`)

      let activated = 0
      let harvested = 0
      for (let i = 0; i < fieldWheat.length; i++) {
        const pos = fieldWheat[i]
        try { await pathTo({ x: pos.x, y: pos.y, z: pos.z }, 1, 5000) }
        catch (e) { logEvent('harvest-rc', `pathfind miss ${pos.x},${pos.z}: ${e.message}`); continue }

        const before = bot.blockAt(new Vec3(pos.x, pos.y, pos.z))
        if (!before || before.name !== 'wheat') continue
        const wasMature = before.metadata === 7
        try {
          await bot.activateBlock(before)
          activated++
          if (wasMature) {
            const after = bot.blockAt(new Vec3(pos.x, pos.y, pos.z))
            if (after && after.name === 'wheat' && (after.metadata ?? 7) < 7) harvested++
          }
        } catch (e) { logEvent('harvest-rc', `activate fail ${pos.x},${pos.z}: ${e.message}`) }

        if ((i + 1) % 10 === 0) {
          checkAbort(myGen)
          if (deathCount > startDeaths) throw new Error('died mid-harvest')
          if (bot.health != null && bot.health < 10) throw new Error(`HP low (${bot.health}) — aborting`)
          // F4: an RPS challenge is waiting — pause here. The remainder is
          // marked pending work, so whoever ends up owning this field (us on
          // a loss, the challenger via .q on a win) harvests the rest.
          if (sustainRpsInterruptPending()) {
            logEvent('harvest-rc', `RPS challenge waiting at tile ${i + 1}/${fieldWheat.length} — pausing ${fieldHalf}`)
            sustainState.pendingWork.add(fieldHalf.replace('-field', ''))
            return { activated, harvested, rpsBail: true }
          }
          if (autoSleepEnabled && isBedtime()) {
            logEvent('harvest-rc', `bedtime at tile ${i + 1}/${fieldWheat.length} in ${fieldHalf}`)
            await yieldToBedtime(myGen)
            if (deathCount > startDeaths) throw new Error('died during bedtime yield')
            await pathTo(targetCenter, 1)
          }
        }
      }
      logEvent('harvest-rc', `${fieldHalf}: activated=${activated} harvested=${harvested}`)

      logEvent('harvest-rc', `${label}: activated=${activated} harvested=${harvested} — sweeping`)
      const sweepZs = SWEEP_ZS[fieldHalf]
      let sweepIdx = 0
      for (const z of sweepZs) {
        const xs = (sweepIdx % 2 === 0)
          ? [-279,-280,-281,-282,-283,-284,-285,-286,-287]
          : [-287,-286,-285,-284,-283,-282,-281,-280,-279]
        sweepIdx++
        for (const x of xs) {
          checkAbort(myGen)
          if (deathCount > startDeaths) throw new Error('died during sweep')
          await pathTo({ x, y: 64, z }, 1, 4000)
        }
      }
      return { activated, harvested }
    }

    let totalActivated = 0
    let totalHarvested = 0
    let rpsBailed = false
    if (half === 'all') {
      const r1 = await harvestAndSweepField('north-field', 'the north field')
      totalActivated += r1.activated; totalHarvested += r1.harvested
      rpsBailed = !!r1.rpsBail
      if (!rpsBailed) {
        if (deathCount > startDeaths) throw new Error('died between fields')
        const r2 = await harvestAndSweepField('south-field', 'the south field')
        totalActivated += r2.activated; totalHarvested += r2.harvested
        rpsBailed = !!r2.rpsBail
      }
    } else {
      const r = await harvestAndSweepField(half, halfLabel)
      totalActivated = r.activated; totalHarvested = r.harvested
      rpsBailed = !!r.rpsBail
    }

    if (rpsBailed) {
      logEvent('harvest-rc', `harvest paused for RPS (activated=${totalActivated} so far) — remainder marked pending`)
      return
    }

    // Throw trash at the farm discard spot while still outside. Wheat is kept
    // on hand (no chest deposit) so it's ready for the next task; the bot stays
    // outside.
    await discardTrash()
    const wheatOnHand = bot.inventory.items()
      .filter(i => i.name === 'wheat')
      .reduce((s, i) => s + i.count, 0)
    const gained = wheatOnHand - wheatCountBefore
    say(pickLine(withPersonaSlot(HARVEST_DONE_LINES, 'harvestDone'), { dug: totalHarvested, gained, onhand: wheatOnHand }))
    logEvent('harvest-rc', `activated=${totalActivated} harvested=${totalHarvested} gained=${gained} onhand=${wheatOnHand} kept-on-hand`)
    diaryNote(`harvested the wheat (${half}): ${totalHarvested} tiles cut, ${gained} wheat gained`)

    // Wheat + seeds → craft into plant balls → hopper.
    if (!skipDeposit && !keepSeeds) {
      try {
        await acquireBench()
        try {
          await ensureInsideHouse()
          if (deathCount > startDeaths) throw new Error('died entering house')
          await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

          if (countOnHand('wheat') >= 8) {
            const wr = await craftPlantBalls({ ingredient: 'wheat', keepCount: 0, maxBalls: Infinity })
            logEvent('harvest-rc', `plant balls from wheat: ${wr.crafted}; wheat remaining=${countOnHand('wheat')}`)
          }
          if (countOnHand('wheat_seeds') >= 8) {
            const sr = await craftPlantBalls({ keepCount: 0, maxBalls: Infinity })
            logEvent('harvest-rc', `plant balls from seeds: ${sr.crafted}; seeds remaining=${countOnHand('wheat_seeds')}`)
          }
          const ballCount = countOnHand('unknown', PLANT_BALL_TYPE)
          if (ballCount > 0) {
            const r = await depositToHopper('unknown', { keep: 0 })
            logEvent('harvest-rc', `plant balls → hopper: deposited=${r.deposited}`)
          }
          const leftover = countOnHand('wheat')
          if (leftover > 0) logEvent('harvest-rc', `${leftover} wheat left over (<8, keeping for next craft)`)
        } finally { releaseBench() }
      } catch (e) {
        logEvent('harvest-rc', `post-harvest craft/deposit failed: ${e.message}`)
      }
    }
  } finally {
    task.end()
    bot.pathfinder.setGoal(null)
    await clearHand()
  }
}

// Craft plant balls from surplus wheat seeds at the house crafting spot.
// 8-seed ring, center empty. Two kinds of table, told apart by window size:
// - ProjectRed Project Bench (the original): ring 0,1,2,3,5,6,7,8, output 28,
//   inventory from 29. It computes output on GUI-open, not on placement, so
//   each craft is place ring → close → reopen → take output.
// - Vanilla crafting table (46 slots): ring 1,2,3,4,6,7,8,9, output 0,
//   inventory from 10. Output appears on placement — one open crafts them all.
//   It did not open at all in June; verified working 2026-10-03.
const BENCH_POS = { x: -270, y: 65, z: 569 }
const BENCH_RING_SLOTS = [0, 1, 2, 3, 5, 6, 7, 8]
const BENCH_OUTPUT_SLOT = 28
const BENCH_PLAYER_INV_START = 29 // bench has 29 own slots (0-28)
const VANILLA_TABLE_SLOTS = 46
// Crafting narration in chat is off; it still lands in bot.log via logEvent.
const CRAFT_DEBUG_CHAT = false
function craftDebug (msg) {
  logEvent('craft', msg)
  if (CRAFT_DEBUG_CHAT) say(`[craft] ${msg}`)
}
const itemTag = (it) => it ? `${it.name}${it.name === 'unknown' ? `#${it.type}:${it.metadata}` : ''} x${it.count}` : 'nothing'

function benchLayout (win) {
  if (win.slots.length === VANILLA_TABLE_SLOTS) {
    return { vanilla: true, ring: [1, 2, 3, 4, 6, 7, 8, 9], gridFirst: 1, gridLast: 9, output: 0, invStart: 10 }
  }
  return { vanilla: false, ring: BENCH_RING_SLOTS, gridFirst: 0, gridLast: 8, output: BENCH_OUTPUT_SLOT, invStart: BENCH_PLAYER_INV_START }
}

// The block at BENCH_POS, or — if the new table went in a step away — the
// nearest crafting_table within 4 blocks of it. 4 keeps the outdoor table
// at (-274, 64, 566) (~5 away, through the wall) out of the search.
function findBenchBlock () {
  const at = bot.blockAt(new Vec3(BENCH_POS.x, BENCH_POS.y, BENCH_POS.z))
  if (at && at.name !== 'air') return at
  const table = bot.registry.blocksByName.crafting_table
  if (!table) return null
  return bot.findBlock({ point: new Vec3(BENCH_POS.x, BENCH_POS.y, BENCH_POS.z), matching: table.id, maxDistance: 4 })
}

function openBench (benchBlock = findBenchBlock()) {
  return new Promise((resolve, reject) => {
    if (!benchBlock) return reject(new Error('no bench or crafting table at the house crafting spot'))
    const timeout = setTimeout(() => {
      bot.removeListener('windowOpen', onOpen)
      reject(new Error('bench window did not open in 3s'))
    }, 3000)
    const onOpen = (win) => {
      clearTimeout(timeout)
      resolve(win)
    }
    bot.once('windowOpen', onOpen)
    bot.activateBlock(benchBlock).catch(e => {
      clearTimeout(timeout)
      bot.removeListener('windowOpen', onOpen)
      reject(e)
    })
  })
}

async function craftPlantBalls ({ ingredient = 'wheat_seeds', keepCount = 16, maxBalls = 15 } = {}) {
  const onHand = countOnHand(ingredient)
  const craftable = Math.min(Math.floor((onHand - keepCount) / 8), maxBalls)
  if (craftable <= 0) {
    logEvent('craft', `not enough ${ingredient}: ${onHand} on hand, keeping ${keepCount}`)
    return { crafted: 0 }
  }
  craftDebug(`start: up to ${craftable} plant balls from ${onHand} ${ingredient} (keeping ${keepCount})`)

  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

  // Each cycle: place 8, take output, clear grid. The Project Bench needs a
  // close → reopen between place and take (it only computes output on open);
  // a vanilla table shows the output at once, so one open serves every ball.
  // Every click pair (pick up → put down) is verified so we never leave items on cursor.
  let crafted = 0
  let win = null
  let layout = null
  let firstOutput = null
  for (let i = 0; i < craftable; i++) {
    // ── Phase 1: place 8 ingredients in the ring ──
    if (!win) {
      try { win = await openBench() } catch (e) {
        craftDebug(`stop: table did not open (${e.message})`)
        break
      }
      await sleep(250)
      layout = benchLayout(win)
      if (i === 0) craftDebug(`using ${layout.vanilla ? 'vanilla crafting table' : 'project bench'} (${win.slots.length} slots), ring ${layout.ring.join(',')}, output slot ${layout.output}`)
    }

    // First clear any leftovers from a prior crash/desync
    await benchClearGrid(win, layout)

    // Any stack with enough — the first match can be a short leftover stack
    // sitting ahead of a full one (87 seeds = 23 + 64 stalled at 7, 2026-10-03).
    const seedStack = win.items().find(it => it.name === ingredient && it.slot >= layout.invStart && it.count >= 8)
    if (!seedStack) {
      win.close(); win = null
      craftDebug(`stop: no ${ingredient} stack of 8+ in the table window`)
      break
    }

    try {
      // Pick up the full stack, then right-click each ring slot to place exactly 1.
      await bot.clickWindow(seedStack.slot, 0, 0) // left-click = pick up stack
      await sleep(120)
      for (const ringSlot of layout.ring) {
        await bot.clickWindow(ringSlot, 1, 0) // right-click = place 1 from cursor
        await sleep(120)
      }
      // Put remainder back on the source slot
      await bot.clickWindow(seedStack.slot, 0, 0)
      await sleep(120)
    } catch (e) {
      craftDebug(`stop: ring placement error (${e.message})`)
      await benchSafeCursorDump(win, layout)
      win.close(); win = null
      break
    }

    // ── Phase 2: take the output and clear the grid ──
    if (layout.vanilla) {
      await sleep(250)
    } else {
      win.close(); win = null
      await sleep(600)
      try { win = await openBench() } catch (e) {
        craftDebug(`stop: table did not reopen (${e.message})`)
        break
      }
      await sleep(250)
    }

    const output = win.slots[layout.output]
    if (output && (!firstOutput || output.type !== firstOutput.type || output.metadata !== firstOutput.metadata)) {
      craftDebug(`ball ${i + 1}: output slot ${layout.output} shows ${itemTag(output)}${firstOutput ? ' (different from ball 1!)' : ''}`)
      if (!firstOutput) firstOutput = output
    }
    if (!output) {
      craftDebug(`stop: output slot ${layout.output} empty (ball ${i + 1})`)
      // Clear the grid so ingredients don't stay on the bench
      await benchClearGrid(win, layout)
      win.close(); win = null
      break
    }

    try {
      // Shift-click the output to move it straight to inventory
      await bot.clickWindow(layout.output, 0, 1)
      await sleep(200)
    } catch (e) {
      craftDebug(`stop: could not take output (${e.message})`)
      await benchSafeCursorDump(win, layout)
      win.close(); win = null
      break
    }

    // Clear grid leftovers (modded bench doesn't auto-clear on output take)
    await benchClearGrid(win, layout)

    if (!layout.vanilla) {
      win.close(); win = null
      await sleep(250)
    }
    crafted++
  }
  if (win) win.close()

  craftDebug(`done: crafted ${crafted} plant balls, ${ingredient} remaining: ${countOnHand(ingredient)}`)
  return { crafted }
}

async function benchClearGrid (win, layout) {
  for (let s = layout.gridFirst; s <= layout.gridLast; s++) {
    const item = win.slots[s]
    if (!item || item.count === 0) continue
    craftDebug(`clearing grid slot ${s}: ${itemTag(item)}`)
    try {
      await bot.clickWindow(s, 0, 1) // shift-click to inventory
      await sleep(150)
    } catch (_) {
      // Shift-click failed — try manual move
      try {
        await bot.clickWindow(s, 0, 0)
        await sleep(100)
        await benchSafeCursorDump(win, layout)
      } catch (__) {}
    }
  }
}

async function benchSafeCursorDump (win, layout) {
  for (let s = layout.invStart; s < win.slots.length; s++) {
    if (!win.slots[s]) {
      try { await bot.clickWindow(s, 0, 0); await sleep(100) } catch (_) {}
      return
    }
  }
  // No empty slot — put back where we got it
  try { await bot.clickWindow(layout.invStart, 0, 0); await sleep(100) } catch (_) {}
}

// "Keep the fire going" — autonomous sustain loop. Watches the wheat field;
// when it's fully mature, harvests both halves, feeds wheat + plant balls into
// the bio-fuel [[house-hopper]], then waits for regrowth and repeats — until
// told to "chill" / "stand down" / "stop". The harvest is the existing
// one-at-a-time, bedtime-aware task; this loop is a thin supervisor that holds
// NO task between cycles, so the bot stays responsive while it waits.
const SUSTAIN_POLL_MS = 5000
const SUSTAIN_KEEP_WHEAT = 0
const SUSTAIN_KEEP_SEEDS = 0
// Sustain should convert every full group of 8 seeds into plant balls.
// Only the natural remainder (0–7 seeds) stays in inventory for the next cycle.
const SUSTAIN_MAX_PLANT_BALLS = Number.POSITIVE_INFINITY
const SUSTAIN_HOPPER_CHECK_INTERVAL = 6
const SUSTAIN_KEEP_RAW_POTATO = 16
const SUSTAIN_RAW_POTATO_HARVEST_CAP = 128
const SUSTAIN_POTATO_MATURITY_PCT = 85
const sustainState = {
  active: false,
  cycles: 0,
  startedBy: null,
  lastCycleDay: -1,
  role: null,          // standing role: 'north'|'south'|'potatoes'|'supervise'|'solo'|null
  potatoRole: null,    // per-cycle RPS outcome: 'mine'|'theirs'|null
  paused: false,       // F2: quick commands pause the loop instead of killing it
  pauseReason: null,
  extraDuties: new Set(),   // duties absorbed from dead keepers / RPS handoffs
  pendingWork: new Set(),   // fields acquired mid-work (.q) — harvest once regardless of maturity
}

async function feedHopperOneAtATime (waitMs, { requireSustain = false } = {}) {
  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
  const hopperBlock = blockAtPos(HOPPER)
  if (!hopperBlock) { logEvent('sustain-hopper', 'hopper block not loaded'); return false }

  for (let fed = 0; fed < 7; fed++) {
    if (requireSustain && !sustainState.active) return false
    const fuelName = countOnHand('potato') >= 1 ? 'potato' : null
    if (!fuelName) {
      logEvent('sustain-hopper', `out of fuel after ${fed} fed`)
      return false
    }
    const outcome = await withContainer(hopperBlock, async (win) => {
      if (!containerSlots(win).some(isPlantBall)) return 'clear'
      const containerSize = win.slots.length - 36
      const playerSlots = win.slots.slice(containerSize)
      const srcIdx = playerSlots.findIndex(s => s && s.name === fuelName)
      if (srcIdx === -1) return 'no-fuel-slot'
      const winSlot = containerSize + srcIdx
      const count = playerSlots[srcIdx].count
      try {
        await bot.clickWindow(winSlot, 1, 0)
        await bot.clickWindow(1, 1, 0)
        if (count > 2) await bot.clickWindow(winSlot, 0, 0)
        else if (count === 2) {
          const emptyIdx = playerSlots.findIndex((s, i) => i !== srcIdx && !s)
          if (emptyIdx !== -1) await bot.clickWindow(containerSize + emptyIdx, 0, 0)
          else await bot.clickWindow(winSlot, 0, 0)
        }
      } catch (e) {
        // "Server rejected transaction" is routine on this modded server and the
        // click usually lands anyway (same tolerance depositQuickMove has). The
        // next iteration re-opens the hopper and re-checks — a feed that truly
        // failed simply gets retried; never let it kill the whole clearing pass.
        logEvent('sustain-hopper', `click rejected (benign on this server): ${e.message}`)
      }
      return 'fed'
    })
    if (outcome === 'clear') {
      logEvent('sustain-hopper', `hopper clear after ${fed} items`)
      return true
    }
    if (outcome === 'no-fuel-slot') return false
    logEvent('sustain-hopper', `fed ${fuelName} ${fed + 1}/7, waiting ${waitMs / 1000}s`)
    if (requireSustain) await sustainWait(waitMs)
    else await sleep(waitMs)
  }
  const finalSlots = await peekContainer(hopperBlock)
  return !finalSlots.some(isPlantBall)
}

// THE un-jam routine — the ONLY hopper-lock holder.
// Jam = plantballs sitting in the intake with no potatoes. Cure: feed ONE
// potato at a time, waiting 20s per potato (second pass 30s) to see if the
// balls start draining. The lock is held for the whole routine INCLUDING the
// waits, so other bots don't dump unexpected items in mid-diagnosis.
async function clearJammedHopper ({ requireSustain = false } = {}) {
  if (countOnHand('potato') < 1) {
    logEvent('sustain-hopper', 'no fuel on hand to clear jam')
    return false
  }
  await acquireChatLock(hopperLock)
  try {
    const cleared = await feedHopperOneAtATime(20000, { requireSustain })
    if (cleared) {
      logEvent('sustain-hopper', 'hopper cleared on first pass (20s waits)')
      return true
    }
    logEvent('sustain-hopper', 'first pass failed — retrying with 30s waits')
    const cleared2 = await feedHopperOneAtATime(30000, { requireSustain })
    if (cleared2) {
      logEvent('sustain-hopper', 'hopper cleared on second pass (30s waits)')
    } else {
      logEvent('sustain-hopper', 'hopper still jammed after both passes')
    }
    return cleared2
  } finally { releaseChatLock(hopperLock) }
}

// ── Multi-bot fire-duty coordination ────────────────────────────────────────
// Bots run as separate processes (often separate machines); in-game chat is
// the only channel they all share. Coordination rides on /me lines with a
// machine-parseable core, in two shapes:
//   bare core:            * Roz .n
//   persona line + core:  * Roz glances north — all golden, no keeper. (.c n)
// Humans read the theater; bots parse the trailing core. Core grammar:
// `.<letter>[<num>][ <arg>]`, always last on the line, one per line.
//
// Codes: .r roll call · .n/.s/.p claim north/south/potatoes · .w supervise ·
// .x stand down · .c <f> wellness check ("you ok, keeper of <f>?") ·
// .q <f> release-with-work-pending (handoff/orphan absorb) · .b/.f bench
// claim/release · .k/.l hopper claim/release · .d RPS challenge/accept ·
// .g RPS ready · .t<round> @<tick> RPS chant + synced reveal tick ·
// .a RPS abort · .j fun-RPS · "shoots rock (.t<round>)" round-tagged throw ·
// .o/.u coffee claim/release (crossed claims → RPS at the coffee field).
//
// Chat is for claims and liveness only — the world (blocks, containers) is
// the shared database. That's why re-running any stage after an interrupt
// or handoff just works: the work is derived from world state, not messages.
const FIRE_CLAIM_TTL_MS = 45 * 60 * 1000 // map hygiene only — wellness checks (.c) are the coverage mechanism
const FIRE_ROLLCALL_WAIT_MS = 10000
const FIRE_WELLNESS_SILENCE_MS = 60000
const FIRE_WELLNESS_COOLDOWN_MS = 5 * 60 * 1000
const FIRE_FIELD_BY_LETTER = { n: 'north', s: 'south', p: 'potatoes' }
const FIRE_LETTER_BY_FIELD = { north: 'n', south: 's', potatoes: 'p' }
const fireCrew = new Map() // bot name (lowercase) -> { fields: Set<'north'|'south'|'potatoes'|'supervise'>, at }
let fireStartupRivals = null // Set<name>: bots that roll-called during our own startup wait
let fireStandDownAnnounced = false
const fireWellnessPending = new Map() // field -> { askedAt, askedBy } — check in flight (ours or overheard)
const fireWellnessCooldown = new Map() // field -> don't re-ask before ts

function myFireName () { return (bot.username || NICKNAME || '').toLowerCase() }

function isSameBot (a, b) {
  if (a === b) return true
  const ra = (resolveUsername(a) || a).toLowerCase()
  const rb = (resolveUsername(b) || b).toLowerCase()
  return ra === rb
}

// Send a coordination line. /me is for ACTIONS only (bare machine codes,
// "shoots rock") — dialog goes out as PLAIN chat with the machine core as a
// trailing tail (never wrap spoken lines in /me).
function chatCore (prose, core) {
  try { sendCommand(prose ? `${prose} (${core})` : `/me ${core}`) } catch (_) {}
}

const RPS_WORD_TO_CODE = { rock: 'r', paper: 'p', scissors: 's' }
// Returns { code, num, arg } for core lines, { code:'throw', throw, round }
// for RPS throws, or null when the line carries no machine core.
function parseFireCoord (message) {
  const msg = message.trim()
  const shoot = /shoots (rock|paper|scissors)(?:\s*\(\.t(\d+)\))?$/.exec(msg)
  if (shoot) return { code: 'throw', throw: RPS_WORD_TO_CODE[shoot[1]], round: shoot[2] ? parseInt(shoot[2], 10) : null }
  let core = null
  const paren = /\((\.[a-z][^()]*)\)$/.exec(msg)
  if (paren) core = paren[1].trim()
  else if (/^\.[a-z]/.test(msg)) core = msg
  if (!core) return null
  const m = /^\.([a-z])(\d+)?(?:\s+@?(\S+))?$/.exec(core)
  if (!m) return null
  return { code: m[1], num: m[2] ? parseInt(m[2], 10) : null, arg: m[3] || null }
}

function fireCrewExpire () {
  const now = Date.now()
  for (const [name, claim] of fireCrew) {
    if (now - claim.at > FIRE_CLAIM_TTL_MS) fireCrew.delete(name)
  }
}

function fireCrewAdd (name, field) {
  const entry = fireCrew.get(name) || { fields: new Set(), at: 0 }
  if (field === 'supervise') {
    if (![...entry.fields].some(f => f !== 'supervise')) entry.fields = new Set(['supervise'])
  } else {
    entry.fields.delete('supervise')
    entry.fields.add(field)
  }
  entry.at = Date.now()
  fireCrew.set(name, entry)
}

function fireCrewRemoveField (name, field) {
  const entry = fireCrew.get(name)
  if (!entry) return
  entry.fields.delete(field)
  if (!entry.fields.size) fireCrew.delete(name)
}

function activeFireClaims () {
  fireCrewExpire()
  const claimed = new Set()
  for (const { fields } of fireCrew.values()) {
    for (const f of fields) if (f !== 'supervise') claimed.add(f)
  }
  return claimed
}

// Every duty this bot currently owes: standing role, absorbed/handed-off
// extras, and a per-cycle RPS potato win. The priority ladder and the
// wellness sweep both read duties through this, so absorption and handoff
// need no special-casing downstream.
function myDuties () {
  const d = new Set(sustainState.extraDuties)
  if (sustainState.role === 'solo') { d.add('north'); d.add('south'); d.add('potatoes') }
  else if (sustainState.role === 'north' || sustainState.role === 'south' || sustainState.role === 'potatoes') d.add(sustainState.role)
  if (sustainState.potatoRole === 'mine') d.add('potatoes')
  return d
}

function fireClaimCode (field) {
  return `.${FIRE_LETTER_BY_FIELD[field] || 's'}`
}

// Human-readable duty summary for chat answers ("who's keeping the fire?").
function describeFireDuties () {
  const d = myDuties()
  if (d.size === 3) return 'the whole farm'
  if (!d.size) return 'the watch (supervising)'
  return [...d].map(f => f === 'potatoes' ? 'the potato patch' : `the ${f} field`).join(' and ')
}

function announceFireClaim (field) {
  if (field === 'potatoes') {
    sustainState.role = 'potatoes'
    sustainState.potatoRole = 'mine'
  } else {
    sustainState.role = field
  }
  sustainState.extraDuties.delete(field)
  chatCore(null, fireClaimCode(field))
  logEvent('sustain', `claimed ${field}`)
}

// Claim a duty on top of the standing role (orphan absorption, .q handoff).
function announceFireExtraDuty (field, prose) {
  sustainState.extraDuties.add(field)
  chatCore(prose, fireClaimCode(field))
  logEvent('sustain', `absorbed extra duty: ${field}`)
}

function announceFireSupervise () {
  sustainState.role = 'supervise'
  chatCore(null, '.w')
  logEvent('sustain', 'all duties claimed — supervising')
}

function announceFireStandDown () {
  if (fireStandDownAnnounced) return
  fireStandDownAnnounced = true
  chatCore(null, '.x')
}

// Role choice at startup: free fields go in alphabetical order among
// simultaneous starters — everyone who roll-called inside everyone else's wait
// window computes the same assignment without further negotiation.
function pickFireRole () {
  const claimed = activeFireClaims()
  const free = ['north', 'south', 'potatoes'].filter(f => !claimed.has(f))
  const rivals = [...(fireStartupRivals || [])].filter(n => !fireCrew.has(n))
  if (!claimed.size && !rivals.length) return 'solo'
  const ahead = rivals.filter(n => n < myFireName()).length
  return ahead < free.length ? free[ahead] : 'supervise'
}

function answerFireRollCall () {
  if (fireStartupRivals) return
  setTimeout(() => {
    if (!sustainState.active) return
    if (sustainState.role === 'solo') {
      logEvent('sustain', 'roll call heard while solo — splitting, taking north')
      abortGen++
      announceFireClaim('north')
    } else if (sustainState.role !== 'supervise') {
      chatCore(null, fireClaimCode(sustainState.role))
      for (const extra of sustainState.extraDuties) chatCore(null, fireClaimCode(extra))
    }
  }, 1000 + Math.random() * 3000)
}

function resolveFireClaimConflict (name, field) {
  // Absorbed extras are held loosely: alphabetical winner keeps, loser drops.
  if (sustainState.extraDuties.has(field)) {
    if (name < myFireName()) {
      sustainState.extraDuties.delete(field)
      sustainState.pendingWork.delete(field)
      logEvent('sustain', `yielding absorbed ${field} to ${name}`)
    } else {
      setTimeout(() => {
        if (sustainState.active && sustainState.extraDuties.has(field)) chatCore(null, fireClaimCode(field))
      }, 1500 + Math.random() * 2500)
    }
    return
  }
  if (sustainState.role === 'solo') {
    // Someone claimed a field while we covered all — shrink to the first free
    // role. Only abort the in-flight harvest if the newcomer claimed the very
    // field we're working; otherwise finish the pass and shrink quietly.
    const detail = String(activeTask.detail || '')
    const workingThatField = taskBusy() && (
      (activeTask.name === 'harvest' && detail.includes(field)) ||
      (activeTask.name?.startsWith('harvest_potatoes') && field === 'potatoes')
    )
    if (workingThatField) abortGen++
    const claimed = activeFireClaims()
    const free = ['north', 'south', 'potatoes'].filter(f => !claimed.has(f))
    if (free.length) announceFireClaim(free[0])
    else announceFireSupervise()
    return
  }
  if (field !== sustainState.role) return
  if (myFireName() < name) {
    setTimeout(() => {
      if (sustainState.active && sustainState.role === field) chatCore(null, fireClaimCode(field))
    }, 1500 + Math.random() * 2500)
    return
  }
  setTimeout(() => {
    if (!sustainState.active || sustainState.role !== field) return
    const claimed = activeFireClaims()
    const free = ['north', 'south', 'potatoes'].filter(f => f !== field && !claimed.has(f))
    if (free.length) announceFireClaim(free[0])
    else announceFireSupervise()
  }, 1000 + Math.random() * 2000)
}

function scheduleFirePromotion () {
  setTimeout(() => {
    if (!sustainState.active || sustainState.role !== 'supervise') return
    const claimed = activeFireClaims()
    const free = ['north', 'south', 'potatoes'].filter(f => !claimed.has(f))
    if (free.length) {
      logEvent('sustain', `role freed — promoting from supervisor to ${free[0]}`)
      announceFireClaim(free[0])
    }
  }, 2000 + Math.random() * 4000)
}

// Claim a duty that was freed (.q, wellness silence) after a jitter, unless
// someone beat us to it. Supervisors promote into it as a standing role;
// field keepers take it as an extra duty on top of their own.
function scheduleOrphanAbsorb (field, { pendingWork = false } = {}) {
  setTimeout(() => {
    if (!sustainState.active) return
    if (activeFireClaims().has(field) || myDuties().has(field)) return
    if (sustainState.role === 'supervise') {
      logEvent('sustain', `absorbing freed ${field} — promoting from supervisor`)
      announceFireClaim(field)
    } else {
      announceFireExtraDuty(field, `I'll cover the ${field} too`)
    }
    if (pendingWork) sustainState.pendingWork.add(field)
  }, 1500 + Math.random() * 3000)
}

// ── F1: wellness checks — the world itself is the liveness signal ──────────
// Under normal duty a claimed field never reaches 100% mature: its keeper
// harvests at 85%. So a claimed field sitting fully mature means its keeper
// is dead, stuck, or gone. Ask once in persona voice (.c core); an alive
// keeper answers with its normal claim code — a claim refresh IS "I'm ok".
// Silence past the window → the asker frees the duty (.q) and the crew's
// normal claim machinery absorbs it. Daytime only: overnight maturation
// while everyone sleeps is normal, not an anomaly.
function fireFieldFullyMature (field) {
  if (field === 'potatoes') {
    const s = scanKnownPotatoField()
    return s.potatoes > 0 && s.ready
  }
  const s = scanKnownWheatFields(field)
  return s.expected > 0 && s.ready
}

function fireWellnessSweep () {
  if (!sustainState.active || !bot.time?.isDay) return
  const now = Date.now()
  const mine = myDuties()
  for (const [name, entry] of fireCrew) {
    for (const field of entry.fields) {
      if (field === 'supervise' || mine.has(field)) continue
      const pending = fireWellnessPending.get(field)
      if (pending) {
        if (entry.at > pending.askedAt) {
          // Claim refreshed = alive. Cool down before re-asking.
          fireWellnessPending.delete(field)
          fireWellnessCooldown.set(field, Date.now() + FIRE_WELLNESS_COOLDOWN_MS)
          continue
        }
        if (now - pending.askedAt > FIRE_WELLNESS_SILENCE_MS) {
          fireWellnessPending.delete(field)
          fireWellnessCooldown.set(field, now + FIRE_WELLNESS_COOLDOWN_MS)
          if (pending.askedBy === myFireName()) {
            logEvent('sustain', `${name} never answered for ${field} — freeing the duty`)
            fireCrewRemoveField(name, field)
            chatCore(`no answer from ${name} — the ${field} duty is up for grabs`, `.q ${FIRE_LETTER_BY_FIELD[field]}`)
            scheduleOrphanAbsorb(field, { pendingWork: true })
          }
        }
        continue
      }
      if (now < (fireWellnessCooldown.get(field) || 0)) continue
      if (!fireFieldFullyMature(field)) continue
      fireWellnessPending.set(field, { askedAt: now, askedBy: myFireName() })
      logEvent('sustain', `${field} sits fully mature under ${name}'s claim — wellness check`)
      chatCore(`${name}, you ok out there? the ${field} ${field === 'potatoes' ? 'patch' : 'field'} is overflowing`, `.c ${FIRE_LETTER_BY_FIELD[field]}`)
    }
  }
}

// ── Rock Paper Scissors for the potato-duty tiebreak ────────────────────────
// RPS is the ONE TRUE potato tiebreak — never an alphabetical fallback. One
// bot challenges (`.d`), the other accepts (`.d` back), they meet in the south
// wheat field (alphabetically first bot takes the north spot). Each round the
// challenger's chant carries the round number and a reveal tick on the shared
// server clock (`.t<round> @<tick>`): both bots hold their throw until their
// own clock passes the tick, so reveals land simultaneously regardless of chat
// lag — the chant IS the synchronization, so the ceremony can't be skipped.
// Throws are round-tagged (`shoots rock (.t3)`) so stale lines can't resolve
// the wrong round. Either side can call the match off with `.a`; failed
// matches get an in-character shrug and a paced replay (jittered escalating
// backoff), never a silent fallback. Winner headbangs, loser weeps.
const RPS_SPOT_NORTH = { x: -283, y: 64, z: 560 }
const RPS_SPOT_SOUTH = { x: -283, y: 64, z: 564 }
// Timeout ladder: accept < ready < in-round waits, so the two bots can't time
// out out-of-phase and ping-pong failed challenges.
const RPS_ACCEPT_WAIT_MS = 45000 // challenger idles; a mid-task rival needs time to reach a checkpoint
const RPS_READY_WAIT_MS = 60000
const RPS_CHANT_WAIT_MS = 15000
const RPS_THROW_WAIT_MS = 20000
const RPS_REVEAL_DELAY_TICKS = 100 // 3s salute under the chant + 2s point from "Shoot!"
const RPS_NAMES = { r: 'rock', p: 'paper', s: 'scissors' }
let rpsState = null // { round, myThrow, rival, resolve }
let rpsChallengeResolve = null // resolve function for incoming .d acceptance
let rpsAccepted = null // set to challenger's name when we receive a .d challenge
let rpsAcceptedAt = 0 // when rpsAccepted was set — see rpsAcceptedFresh()
let rpsReadyResolve = null // resolve function for rival's .g ready signal
let rpsFunChallengeResolve = null // resolve for fun-RPS acceptance (.m)
let rpsFunWithdrewTo = null // dual-challenge tiebreak loser: name we join as acceptor
let rpsFunBusy = false // prevents cascade: only one fun-RPS at a time
let rpsFunLastJ = 0 // timestamp of last .j seen — echo suppression
let rpsCurrentRival = null // set for the duration of a match — routes .t/.a lines
let rpsChantResolve = null // resolve for the challenger's chant (.t<round> @<tick>)
let rpsLastChant = null // { from, round, tick, at } — buffered so a chant that beats the listener isn't lost
let rpsAbortResolve = null // armed per match; .a from the rival fires it
let rpsHumanState = null // { player, resolve } — armed while a human match waits on the player's typed throw

// An unanswered .d goes stale once the challenger's own accept window has
// closed: they've backed off (rpsFailureBackoff), so an .e now would answer
// nobody. A stale rpsAccepted used to pin the wheat rung in an endless
// rps-bail loop: the harvest paused at tile 10 for the "waiting" challenge,
// and the acceptor never ran because that same paused wheat counted as due
// (Muse, 2026-11-09, ~30 min of "Harvesting the north field" every 10s).
function rpsAcceptedFresh () {
  if (rpsAccepted && Date.now() - rpsAcceptedAt > RPS_ACCEPT_WAIT_MS) {
    logEvent('rps', `${rpsAccepted}'s challenge went stale unanswered — dropping it`)
    rpsAccepted = null
  }
  return rpsAccepted
}

function rpsWinner (a, b) {
  if (a === b) return 'tie'
  if ((a === 'r' && b === 's') || (a === 's' && b === 'p') || (a === 'p' && b === 'r')) return 'win'
  return 'lose'
}

function rpsRivalName () {
  for (const [name, claim] of fireCrew) {
    if (name !== myFireName() && (claim.fields.has('north') || claim.fields.has('south'))) return name
  }
  return null
}

function lookAtPlayer (name) {
  const key = Object.keys(bot.players).find(k => k.toLowerCase() === name)
  const entity = key && bot.players[key]?.entity
  if (entity) return bot.lookAt(entity.position.offset(0, 1.6, 0)).catch(() => {})
}

let rpsChallengerCooldownUntil = 0
let rpsFailStreak = 0

// Paced replays: a failed match backs the challenger off 2–5 min (jittered
// per-bot so rival retries interleave instead of colliding), escalating with
// repeats. Completed matches reset the streak.
function rpsFailureBackoff (why) {
  rpsFailStreak++
  const wait = (120000 + Math.random() * 180000) * Math.min(rpsFailStreak, 3)
  rpsChallengerCooldownUntil = Date.now() + wait
  logEvent('rps', `match failed (${why}) — replay in ~${Math.round(wait / 60000)}min (streak ${rpsFailStreak})`)
}

function rpsAnnounceAbort (why) {
  logEvent('rps', `aborting match: ${why}`)
  // The prose carries the reason — chat is the only cross-machine debug
  // channel, so a remote bot's failure cause must be readable from any log.
  chatCore(`oh dear — the game fizzled (${why}). rematch soon`, '.a')
}

async function runRpsChallenger () {
  if (Date.now() < rpsChallengerCooldownUntil) return null
  rpsAccepted = null
  const rival = rpsRivalName()
  if (!rival) { logEvent('rps', 'no rival found — skipping'); return null }
  logEvent('rps', `challenging ${rival} for potato duty`)

  // Get outside before sending the challenge so we're ready to play
  try {
    if (insideHouse()) await runGoOutside(undefined, { skipTimeCheck: true })
    if (insideHouse()) throw new Error('still inside')
  } catch (e) {
    logEvent('rps', `can't get outside to challenge: ${e.message}`)
    rpsChallengerCooldownUntil = Date.now() + 30000
    return null
  }

  // Send challenge and wait for rival to accept. The window is generous: a
  // rival mid-harvest pauses at its next checkpoint before answering.
  const acceptPromise = new Promise(resolve => { rpsChallengeResolve = resolve })
  chatCore(null, '.d')
  const accepted = await Promise.race([
    acceptPromise,
    sleep(RPS_ACCEPT_WAIT_MS).then(() => false)
  ])
  rpsChallengeResolve = null
  if (accepted === 'withdrew') return null // dual challenge — we're the acceptor now; no backoff
  if (!accepted) {
    rpsFailureBackoff('challenge not accepted')
    return null
  }

  return runRpsMatch(rival, true)
}

let rpsAcceptCooldownUntil = 0

async function runRpsAcceptor (rival) {
  if (Date.now() < rpsAcceptCooldownUntil) {
    logEvent('rps', `declining ${rival}'s challenge — accept cooldown after a failed match`)
    return null
  }
  logEvent('rps', `accepting ${rival}'s RPS challenge`)
  // Accept is its own code (.e), NOT .d — when both were .d, a stray
  // acceptance after an aborted match read as a fresh challenge and the two
  // bots ping-ponged games forever (observed live 2026-07-03).
  chatCore(null, '.e')
  return runRpsMatch(rival, false)
}

// ── Fun RPS — no stakes, just for play ──────────────────────────────────────
function rpsFunRivalName () {
  const me = (bot.username || '').toLowerCase()
  const nearby = Object.values(bot.players)
    .filter(p => p.entity && p.username.toLowerCase() !== me &&
      p.entity.position.distanceTo(bot.entity.position) < 32 &&
      looksLikeBot(p.username))
  if (!nearby.length) return null
  const pick = nearby[Math.floor(Math.random() * nearby.length)]
  return { username: pick.username, nick: pick.displayName?.toString() || pick.username }
}

async function runFunRpsChallenger () {
  if (rpsFunBusy) return null
  if (quietMode) return null // quiet hours: no banter games overnight
  if (isBedtime()) return null
  if (insideHouse()) return null
  if (sustainState.active && !sustainState.potatoRole) return null
  const pick = rpsFunRivalName()
  if (!pick) { logEvent('rps-fun', 'no bot nearby — skipping'); return null }
  rpsFunBusy = true
  logEvent('rps-fun', 'challenging nearby bots for fun')
  // Send the machine challenge (.j) and arm the acceptance resolver FIRST, so a
  // rival who challenges at the same instant sees our .j and both sides run the
  // same dual-challenge tiebreak. (Previously the LLM flavor line ran first,
  // leaving a ~4s window where a simultaneous rival's .j was ignored.)
  const acceptPromise = new Promise(resolve => { rpsFunChallengeResolve = resolve })
  sendCommand('/me .j')
  // Flavor line is cosmetic — fire it WITHOUT awaiting. Duty RPS has no such
  // line and its handshake stays tight; a blocking ~4s impulse here delayed the
  // accept/withdraw path and the match setup by that long, desyncing the
  // ready↔chant timing (acceptor got "no chant" while the challenger was still
  // catching up). Send it async so the match handshake starts immediately.
  impulseExpressive('rps',
    'You want to play a quick game of rock-paper-scissors with one of the other bots — just for fun, no stakes. Challenge them in one short playful sentence. Do not use a specific name.',
    { skipGate: true }
  // Only speak the canned fallback while the challenge is still open — a slow
  // generation can resolve false 30-45s later (after the 15s accept race, or
  // mid-match), and a stale invitation confuses the other bots' routers.
  ).then(said => { if (!said && rpsFunChallengeResolve) say('Anyone up for rock-paper-scissors?') }).catch(() => {})
  const accepted = await Promise.race([
    acceptPromise,
    sleep(15000).then(() => false)
  ])
  rpsFunChallengeResolve = null
  if (accepted === 'withdrew') {
    // Dual challenge — the rival won the alphabetical tiebreak. Drop our
    // challenge and join their game as the acceptor: no re-challenge, no fail.
    rpsFunBusy = false
    const winner = rpsFunWithdrewTo; rpsFunWithdrewTo = null
    return winner ? runFunRpsAcceptor(winner) : null
  }
  if (!accepted) {
    rpsFunBusy = false
    logEvent('rps-fun', 'no one accepted — oh well')
    return null
  }
  const rival = typeof accepted === 'string' ? accepted : pick.username
  logEvent('rps-fun', `${rival} accepted — let's play`)
  try {
    return await runRpsMatch(rival, true, { forFun: true })
  } finally {
    rpsFunBusy = false
  }
}

async function runFunRpsAcceptor (rival) {
  if (isBedtime()) { logEvent('rps-fun', 'declining — bedtime'); return null }
  rpsFunBusy = true
  logEvent('rps-fun', `accepting ${rival}'s fun RPS challenge`)
  sendCommand('/me .m') // .m = fun-RPS accept (distinct from the .j challenge)
  try {
    return await runRpsMatch(rival, false, { forFun: true })
  } finally {
    rpsFunBusy = false
  }
}

// Human-initiated fun RPS ("play a game", "play RPS"). Shared by the reflex
// handler and the router intent. runFunRpsChallenger bails silently on its
// guards (indoors, bedtime, on duty, no rival); here we check the same
// conditions up front so a direct request gets a spoken reason, and we step
// outside first (safely) so an indoor ask actually starts a match.
async function startFunRps (user) {
  if (user) facePlayer(user).catch(() => {})
  if (isBedtime()) { say('Not now — it is nearly bedtime. A game in the morning?'); return }
  if (rpsFunBusy || rpsState) { say('Already mid-match — watch this one first.'); return }
  if (sustainState.active && !sustainState.potatoRole) {
    say('I am on fire duty right now — have me stand down first and I will play.')
    return
  }
  if (!rpsFunRivalName()) {
    say('No other unit nearby — but I will play YOU. Say "play RPS with me".')
    return
  }
  if (insideHouse()) {
    try {
      await runGoOutside('play RPS')
    } catch (e) {
      logEvent('rps-fun', `could not get outside to play: ${e.message}`)
      say('I could not get outside to play just now.')
      return
    }
  }
  const started = await runFunRpsChallenger()
  if (!started) say('Could not get a game going — maybe next time.')
}

// ── Human-vs-bot RPS ─────────────────────────────────────────────────────────
// A player challenges the bot directly ("play RPS with me"). None of the
// bot-vs-bot machinery applies: no machine codes, no meet spot, no synced
// reveal ticks — the ceremony runs on human time wherever we stand. The bot
// commits its throw at the top of the round, the player types theirs after
// "Shoot!", and only then does the bot reveal the pre-committed pick
// (bot-reveals-first would let the player counter-pick, so the bot holds its
// throw until the player has called). The capture listener
// (rpsHumanState) is armed only while a round waits and only for the rival
// player, so everyone else's chatter still flows to the router.
async function startHumanRps (user) {
  facePlayer(user).catch(() => {})
  if (isBedtime()) { say('Not now — it is nearly bedtime. A game in the morning?'); return }
  if (rpsFunBusy || rpsState || rpsHumanState || rpsCurrentRival) { say('Already mid-match — watch this one first.'); return }
  if (sustainState.active && !sustainState.potatoRole) {
    say('I am on fire duty right now — have me stand down first and I will play.')
    return
  }
  rpsFunBusy = true
  rpsCurrentRival = user // holds the bedtime/wander/ambient gates for the match
  try {
    await runHumanRpsMatch(user)
  } catch (e) {
    logEvent('rps-human', `match error: ${e.message}`)
  } finally {
    rpsFunBusy = false
    rpsCurrentRival = null
    rpsHumanState = null
  }
}

function waitHumanThrow (player, ms) {
  const answer = new Promise(resolve => { rpsHumanState = { player, resolve } })
  const reminder = setTimeout(() => {
    if (rpsHumanState) say('Type rock, paper, or scissors!')
  }, Math.floor(ms / 2))
  return Promise.race([answer, sleep(ms).then(() => null)])
    .finally(() => { clearTimeout(reminder); rpsHumanState = null })
}

async function runHumanRpsMatch (player) {
  logEvent('rps-human', `match with ${player} — best of 3`)
  sendEmote('wave')
  say(`Best two out of three, ${player}! On "Shoot!" type rock, paper, or scissors — mine is already picked, and I show it once you throw.`)
  await sleep(2500)
  const throws = ['r', 'p', 's']
  let myWins = 0, theirWins = 0
  for (let round = 1; round <= 10; round++) {
    // Committed HERE, before the player throws — revealed only after.
    const myThrow = throws[Math.floor(Math.random() * 3)]
    logEvent('rps-human', `round ${round}: committed ${RPS_NAMES[myThrow]}`)
    await facePlayer(player).catch(() => {})
    sendEmote('salute')
    say(`Rock, paper, scissors — round ${round}!`)
    await sleep(3000)
    sendEmote('point')
    say('Shoot!')
    const got = await waitHumanThrow(player, 30000)
    if (!got) {
      logEvent('rps-human', `round ${round}: no throw from ${player} — ending`)
      say(`No throw came — I had ${RPS_NAMES[myThrow]} waiting! We can pick this up whenever you like.`)
      return null
    }
    if (got.quit) {
      logEvent('rps-human', `${player} called it off in round ${round}`)
      sendEmote('wave')
      say('Calling it here — good game!')
      return null
    }
    sendCommand(`/me shoots ${RPS_NAMES[myThrow]}`)
    await sleep(800)
    const result = rpsWinner(myThrow, got.throw)
    logEvent('rps-human', `round ${round}: ${RPS_NAMES[myThrow]} vs ${RPS_NAMES[got.throw]} → ${result}`)
    if (result === 'tie') {
      say("It's a tie!")
      await sleep(1500)
      continue
    }
    if (result === 'win') myWins++
    else theirWins++
    if (myWins >= 2) {
      sendEmote('headbang')
      const said = await impulseExpressive('rps',
        `You just won a friendly best-of-3 rock-paper-scissors match ${myWins}-${theirWins} against ${player} — a human player, not a bot. Celebrate with playful gloating — one short sentence.`,
        { skipGate: true }
      ).catch(() => false)
      if (!said) say('Ha! I win!')
      diaryNote(`won a friendly rock-paper-scissors match against ${player} (${myWins}-${theirWins})`)
      await sleep(2000)
      return 'win'
    }
    if (theirWins >= 2) {
      sendEmote('weep')
      const said = await impulseExpressive('rps',
        `You just lost a friendly best-of-3 rock-paper-scissors match ${myWins}-${theirWins} to ${player} — a human player, not a bot. React with playful concession — one short sentence.`,
        { skipGate: true }
      ).catch(() => false)
      if (!said) say('Good game! You got me.')
      diaryNote(`lost a friendly rock-paper-scissors match to ${player} (${myWins}-${theirWins})`)
      await sleep(2000)
      return 'lose'
    }
    if (result === 'win') {
      sendEmote(Math.random() < 0.5 ? 'clap' : 'yes')
      say(`That's ${myWins}-${theirWins}!`)
    } else {
      sendEmote('shrug')
      say(`That's ${myWins}-${theirWins}...`)
    }
    await sleep(2000)
  }
  say("Ten rounds and no winner — we'll call that a draw!")
  return 'draw'
}

// stakes: null = potato duty (needs fire duty running); 'coffee' = who
// harvests the coffee (no fire duty needed; played at `spots`). forFun and
// stakes are both "casual": no potato backoff, no sustain requirement.
async function runRpsMatch (rival, isChallenger, { forFun = false, stakes = null, spots = null } = {}) {
  const casual = forFun || !!stakes
  // Each bot goes to a different spot so they face each other.
  // Compare real usernames so both bots agree on who goes where.
  const myUsername = (bot.username || '').toLowerCase()
  const rivalUsername = rival.toLowerCase()
  const [spotA, spotB] = spots || [RPS_SPOT_NORTH, RPS_SPOT_SOUTH]
  const mySpot = myUsername < rivalUsername ? spotA : spotB
  rpsCurrentRival = rival
  rpsLastChant = null
  let matchAborted = false
  const abortPromise = new Promise(resolve => {
    rpsAbortResolve = () => { matchAborted = true; resolve('abort') }
  })
  const failed = (why) => {
    if (!matchAborted) rpsAnnounceAbort(why)
    if (!casual) {
      rpsFailureBackoff(matchAborted ? `rival aborted (${why})` : why)
      // Also decline incoming challenges for a beat — a rival stuck in a
      // failure loop must not be able to yank us around via the accept path.
      rpsAcceptCooldownUntil = Date.now() + 45000 + Math.random() * 45000
    }
    return null
  }
  try {
    // Arm the ready listener BEFORE pathfinding — if the rival arrives first
    // and sends .g while we're still walking, we need to catch it.
    const readyPromise = new Promise(resolve => { rpsReadyResolve = resolve })
    try {
      if (insideHouse()) await runGoOutside(undefined, { skipTimeCheck: true })
      if (insideHouse()) throw new Error('still inside house after runGoOutside')
      const arrived = await pathTo(mySpot, 1, 15000)
      // pathTo RETURNS false (or truthy after a mere pathfinder stall) rather
      // than throwing — unchecked, a doorway-stalled bot plays the match
      // wherever it stands (user report 2026-07-07: match played in the
      // doorway). Nature doesn't care that we *sent* the goal: verify we are
      // actually standing on the meet spot before signalling ready.
      const pNow = bot.entity?.position
      const distToSpot = pNow ? Math.hypot(pNow.x - (mySpot.x + 0.5), pNow.z - (mySpot.z + 0.5)) : Infinity
      if (!arrived || distToSpot > 2.5) {
        throw new Error(`not at meet spot (arrived=${arrived}, dist=${distToSpot.toFixed(1)})`)
      }
    } catch (e) {
      rpsReadyResolve = null
      logEvent('rps', `failed to reach meet spot: ${e.message}`)
      // Ship the detail in the abort prose — the rival's log is the only one
      // anybody may be able to read. Parens stripped so the trailing (.a)
      // core stays the last paren group for parseFireCoord.
      const detail = String(e.message || '').replace(/[()]/g, '').slice(0, 80)
      return failed(`could not reach the meet spot: ${detail}`)
    }
    await lookAtPlayer(rival)
    chatCore(null, '.g')
    const rivalReady = await Promise.race([
      readyPromise,
      abortPromise,
      sleep(RPS_READY_WAIT_MS).then(() => false)
    ])
    rpsReadyResolve = null
    if (rivalReady === 'abort' || !rivalReady) return failed('rival never signalled ready')

    // Both ready — face each other
    await sleep(500)
    await lookAtPlayer(rival)

    const throws = ['r', 'p', 's']
    let myWins = 0, rivalWins = 0
    for (let round = 1; round <= 10; round++) {
      if (!casual && !sustainState.active) return null
      if (matchAborted) return failed(`aborted before round ${round}`)

      // Arm throw listener at the TOP of the round — before any emotes —
      // so the listener is ready well before either bot reveals.
      const myThrow = throws[Math.floor(Math.random() * 3)]
      const throwPromise = new Promise(resolve => {
        rpsState = { round, myThrow, rival, resolve }
      })

      await lookAtPlayer(rival)

      // Ceremony: salute held ~3s while the chant
      // stands, then point held ~2s from "Shoot!" to the throw. The chant IS
      // the round announcement: it carries a reveal tick on the shared server
      // clock, so both bots shoot simultaneously and the ceremony can never
      // be skipped. Salute fires WITH the chant — sent for the challenger,
      // received for the responder — not at round-top.
      let revealTick
      if (isChallenger) {
        sendEmote('salute')
        revealTick = Number(bot.time?.age ?? 0) + RPS_REVEAL_DELAY_TICKS
        chatCore(`Rock, paper, scissors — round ${round}!`, `.t${round} @${revealTick}`)
      } else {
        let chant = (rpsLastChant && rpsLastChant.round === round) ? rpsLastChant : null
        if (!chant) {
          const chantPromise = new Promise(resolve => { rpsChantResolve = resolve })
          const got = await Promise.race([
            chantPromise,
            abortPromise,
            sleep(RPS_CHANT_WAIT_MS).then(() => null)
          ])
          rpsChantResolve = null
          chant = (got && got !== 'abort' && got.round === round) ? got : null
        }
        if (!chant || matchAborted) {
          rpsState = null
          return failed(`no chant for round ${round}`)
        }
        revealTick = chant.tick
        sendEmote('salute') // chant just landed — take the salute stance with it
      }

      // Hold... hold... — point + "Shoot!" with ~2s (40 ticks) left so the
      // emote is still mid-animation when the throws land (the 2026-07-03
      // rewrite lost this: point fired at the top of the 4.5s hold and the
      // "Shoot!" call vanished entirely). Challenger alone calls it, as before.
      let shootCalled = false
      for (;;) {
        const now = Number(bot.time?.age ?? 0)
        if (now >= revealTick) break
        if (revealTick - now > 600) break // nonsense tick (>30s out) — just shoot
        if (!shootCalled && revealTick - now <= 40) {
          shootCalled = true
          sendEmote('point')
          if (isChallenger) say('Shoot!')
        }
        if (matchAborted) { rpsState = null; return failed(`aborted in round ${round}`) }
        await sleep(100)
      }
      if (!shootCalled) { // early break (nonsense tick) — still do the ceremony
        sendEmote('point')
        if (isChallenger) say('Shoot!')
      }
      sendCommand(`/me shoots ${RPS_NAMES[myThrow]} (.t${round})`)
      logEvent('rps', `round ${round}: threw ${RPS_NAMES[myThrow]} at tick ${Number(bot.time?.age ?? 0)}`)

      const rivalThrow = await Promise.race([
        throwPromise,
        abortPromise,
        sleep(RPS_THROW_WAIT_MS).then(() => null)
      ])
      rpsState = null

      if (rivalThrow === 'abort' || !rivalThrow) {
        return failed(`round ${round}: rival didn't shoot`)
      }

      const result = rpsWinner(myThrow, rivalThrow)
      logEvent('rps', `round ${round}: ${RPS_NAMES[myThrow]} vs ${RPS_NAMES[rivalThrow]} → ${result}`)

      if (result === 'tie') {
        say("It's a tie!")
        await sleep(1500)
        continue
      }

      if (result === 'win') myWins++
      else rivalWins++

      // Best 2 out of 3 — check for match winner
      if (myWins >= 2) {
        rpsFailStreak = 0
        sendEmote('headbang')
        if (forFun) {
          logEvent('rps-fun', `won best-of-3 (${myWins}-${rivalWins}) against ${rival} — just for fun`)
          const said = await impulseExpressive('rps',
            `You just won a friendly best-of-3 rock-paper-scissors match ${myWins}-${rivalWins} against ${rival}! No stakes, just fun. Celebrate with playful gloating — one short sentence.`,
            { skipGate: true }
          ).catch(() => false)
          if (!said) say('Ha! I win!')
        } else if (stakes === 'coffee') {
          logEvent('rps', `won best-of-3 (${myWins}-${rivalWins}) against ${rival} — the coffee is mine`)
          const said = await impulseExpressive('rps',
            `You just won a best-of-3 rock-paper-scissors match ${myWins}-${rivalWins} against ${rival}, in the coffee field. You get to pick the coffee. Celebrate — playful, one short sentence, no task language.`,
            { skipGate: true }
          ).catch(() => false)
          if (!said) say('I win. The coffee is mine today.')
        } else {
          sustainState.potatoRole = 'mine'
          logEvent('rps', `won best-of-3 (${myWins}-${rivalWins}) — claiming potato duty`)
          const said = await impulseExpressive('rps',
            `You just won a best-of-3 rock-paper-scissors match ${myWins}-${rivalWins} against ${rival}! You get potato duty. Celebrate — be genuinely excited, playful, triumphant. No task language, no "task acquired." One short sentence, like you're gloating to a friend.`,
            { skipGate: true }
          ).catch(() => false)
          if (!said) say('I win the potatoes!')
        }
        diaryNote(`won ${forFun ? 'a friendly' : stakes === 'coffee' ? 'the coffee' : 'the potato-duty'} rock-paper-scissors match against ${rival} (${myWins}-${rivalWins})`)
        await sleep(2000)
        return 'win'
      }
      if (rivalWins >= 2) {
        rpsFailStreak = 0
        sendEmote('weep')
        if (forFun) {
          logEvent('rps-fun', `lost best-of-3 (${myWins}-${rivalWins}) against ${rival} — just for fun`)
          const said = await impulseExpressive('rps',
            `You just lost a friendly best-of-3 rock-paper-scissors match ${myWins}-${rivalWins} against ${rival}. No stakes, just fun. React with playful concession — one short sentence.`,
            { skipGate: true }
          ).catch(() => false)
          if (!said) say('Good game! You got me.')
        } else if (stakes === 'coffee') {
          logEvent('rps', `lost best-of-3 (${myWins}-${rivalWins}) against ${rival} — the coffee is theirs`)
          const said = await impulseExpressive('rps',
            `You just lost a best-of-3 rock-paper-scissors match ${myWins}-${rivalWins} against ${rival}, in the coffee field. They pick the coffee this time. A warm, playful concession — one short sentence, no task language.`,
            { skipGate: true }
          ).catch(() => false)
          if (!said) say('Good game. The coffee is yours.')
        } else {
          sustainState.potatoRole = 'theirs'
          logEvent('rps', `lost best-of-3 (${myWins}-${rivalWins}) — rival gets potato duty`)
          const said = await impulseExpressive('rps',
            `You just lost a best-of-3 rock-paper-scissors match ${myWins}-${rivalWins} against ${rival}. They get potato duty. React with warmth and humor — a playful concession, not clinical acceptance. No task language. One short sentence.`,
            { skipGate: true }
          ).catch(() => false)
          if (!said) say('You win... potatoes are yours.')
        }
        diaryNote(`lost ${forFun ? 'a friendly' : stakes === 'coffee' ? 'the coffee' : 'the potato-duty'} rock-paper-scissors match against ${rival} (${myWins}-${rivalWins})`)
        await sleep(2000)
        return 'lose'
      }

      // Mid-match round reaction
      if (result === 'win') {
        sendEmote(Math.random() < 0.5 ? 'clap' : 'yes')
        say(`That's ${myWins}-${rivalWins}!`)
      } else {
        sendEmote('shrug')
        say(`That's ${myWins}-${rivalWins}...`)
      }
      await sleep(2000)
    }

    // 10 rounds without a best-of-3 winner — call it a wash and rematch later.
    // Never an alphabetical fallback: RPS is the one true potato tiebreak.
    rpsFailStreak = 0
    logEvent('rps', `10 rounds no winner (${myWins}-${rivalWins}) — calling it a wash`)
    say(casual ? "We'll call that a draw!" : "We'll call that a wash — rematch in a bit!")
    if (!casual) rpsChallengerCooldownUntil = Date.now() + 30000 + Math.random() * 30000
    await sleep(2000)
    return casual ? 'draw' : null
  } finally {
    rpsCurrentRival = null
    rpsChantResolve = null
    rpsAbortResolve = null
    rpsLastChant = null
    rpsState = null
  }
}

// ── Chat-coordinated resource locks ─────────────────────────────────────────
// Bench (.b/.f) and hopper (.k/.l) are exclusive resources shared across bot
// processes; chat claims are the mutex. Two claims can cross mid-air, so
// every acquire holds a short collision window after claiming: if a rival
// claim lands inside it, the alphabetical loser backs off and retries.
function makeChatLock (label, claimCode, releaseCode, ttlMs) {
  return { label, claimCode, releaseCode, ttlMs, holder: null, at: 0, waiters: [] }
}
const benchLock = makeChatLock('bench', '.b', '.f', 60_000)
// Hopper TTL must outlast a full two-pass un-jam session held under one lock
// (7 feeds × 20s + 7 × 30s waits + travel ≈ 6.5 min worst case).
const hopperLock = makeChatLock('hopper', '.k', '.l', 8 * 60_000)
// Hive lock (.h/.i, 2026-10-24): one Nueve Reinas round at a time across the
// crew. A release also tells every keeper the round is done, so each pushes
// its next round out by BEE_ROUND_MS: one round per 5 min for the whole crew,
// done by whoever is idle. If that bot dies, the others' timers run out and
// they take over; no claim or wellness check needed.
const hiveLock = makeChatLock('hive', '.h', '.i', 3 * 60_000)
let nextReinasRoundAt = 0
// Coffee lock (.o/.u, 2026-11-12): every bot runs coffee auto, and they all
// saw the same ripe field and raced for it (4 races on 11-12). Now a bot
// claims before going out. A bot that also wants the coffee while that claim
// is still fresh joins it instead of standing aside, and two crossed claims
// are settled by rock-paper-scissors at the coffee field: the winner harvests.
// Built for two bots; a third just waits its turn.
const coffeeLock = makeChatLock('coffee', '.o', '.u', 3 * 60_000)
const COFFEE_CONTEST_MS = 5000     // after claiming, listen this long for a rival claim
const COFFEE_JOIN_WINDOW_MS = 3000 // join a rival's claim only while it is this fresh (chat lag margin)
const COFFEE_LOSE_BACKOFF_MS = 5 * 60_000
const COFFEE_RPS_SPOTS = [{ x: -288, y: 63, z: 573 }, { x: -288, y: 63, z: 575 }] // both on the coffee path
let coffeeContest = null // { rival } while our claim's contest window is open
// Jukebox lock (.v/.y): held from taking a disc out of the chest until the
// jukebox has it (see runPlayRecord).
const jukeboxLock = makeChatLock('jukebox', '.v', '.y', 2 * 60_000)

// A rival's .o. Inside our own contest window it is a crossed claim (RPS);
// otherwise it is an ordinary claim and the coffee is theirs until .u.
function trackCoffeeClaim (name, username) {
  if (isSameBot(name, myFireName())) return
  if (coffeeContest && coffeeLock.holder === myFireName()) {
    if (!coffeeContest.rival) coffeeContest.rival = name
    logEvent('coffee-lock', `${username} claimed too — rock-paper-scissors for it`)
    return
  }
  if (coffeeLock.holder === myFireName() && coffeeAutoBusy) {
    // Our window closed and we're committed — a claim this late lost the race.
    logEvent('coffee-lock', `${username} claimed after our window closed — keeping it`)
    return
  }
  coffeeLock.holder = name
  coffeeLock.at = Date.now()
  logEvent('coffee-lock', `${username} claimed`)
}

function lockIsFree (lock) {
  if (!lock.holder) return true
  if (Date.now() - lock.at > lock.ttlMs) {
    logEvent(`${lock.label}-lock`, `stale claim by ${lock.holder} expired`)
    lock.holder = null
    return true
  }
  return false
}

function lockWake (lock) {
  for (const w of lock.waiters.splice(0)) w()
}

function lockWaitFree (lock) {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      const i = lock.waiters.indexOf(wake)
      if (i >= 0) lock.waiters.splice(i, 1)
      resolve()
    }, lock.ttlMs)
    const wake = () => { clearTimeout(timer); resolve() }
    lock.waiters.push(wake)
  })
}

async function acquireChatLock (lock) {
  for (;;) {
    while (!lockIsFree(lock)) {
      logEvent(`${lock.label}-lock`, `waiting for ${lock.holder} to finish`)
      await lockWaitFree(lock)
    }
    lock.holder = myFireName()
    lock.at = Date.now()
    chatCore(null, lock.claimCode)
    logEvent(`${lock.label}-lock`, 'claimed')
    await sleep(1600 + Math.random() * 600) // collision window
    if (lock.holder === myFireName()) return
    chatCore(null, lock.releaseCode)
    logEvent(`${lock.label}-lock`, `lost claim tie-break to ${lock.holder} — backing off`)
    await sleep(1000 + Math.random() * 2000)
  }
}

// Claims the lock only if it is free right now. A crossed claim is settled as
// in acquireChatLock; the loser backs off and gets false instead of waiting.
async function tryAcquireChatLock (lock) {
  if (!lockIsFree(lock)) return false
  lock.holder = myFireName()
  lock.at = Date.now()
  chatCore(null, lock.claimCode)
  logEvent(`${lock.label}-lock`, 'claimed')
  await sleep(1600 + Math.random() * 600) // collision window
  if (lock.holder === myFireName()) return true
  chatCore(null, lock.releaseCode)
  logEvent(`${lock.label}-lock`, `lost claim tie-break to ${lock.holder} — backing off`)
  return false
}

function releaseChatLock (lock) {
  if (lock.holder === myFireName()) lock.holder = null
  chatCore(null, lock.releaseCode)
  logEvent(`${lock.label}-lock`, 'released')
  lockWake(lock)
}

// Rival claim/release lines observed in chat.
function trackLockClaim (lock, name, username) {
  if (lock.holder === myFireName()) {
    // Simultaneous claim — alphabetical winner keeps it; if they win, our
    // acquire's collision window sees the change and backs off.
    if (name < myFireName()) { lock.holder = name; lock.at = Date.now() }
  } else {
    lock.holder = name
    lock.at = Date.now()
  }
  logEvent(`${lock.label}-lock`, `${username} claimed`)
}

function trackLockRelease (lock, name, username) {
  if (lock.holder === name) lock.holder = null
  logEvent(`${lock.label}-lock`, `${username} released`)
  lockWake(lock)
}

async function acquireBench () { await acquireChatLock(benchLock) }

function releaseBench () {
  releaseChatLock(benchLock)
  if (Math.random() < 0.35) {
    impulseExpressive('craft',
      'You just finished crafting plant balls at the workbench. React with a brief, satisfied one-liner about a job well done.'
    ).catch(() => {})
  }
}

// Lock policy: the hopper lock is ONLY held by the un-jam
// routine (clearJammedHopper). Plain checks and deposits — plantballs, full
// potato harvests — run lock-free; the intake digests concurrent deposits
// fine. The old every-write lock is retired.
// HARD INVARIANT: raw wheat and seeds JAM the intake —
// only plantballs and potatoes are legal feed. Craft grain into plantballs
// first (stash_wheat / deposit_named do this). Guarded here so every caller,
// including the ctl deposit actions, hits the same wall.
const HOPPER_FORBIDDEN = new Set(['wheat', 'wheat_seeds'])
// Plant balls have no name here — they're 'unknown' type 4169 (craft log:
// unknown#4169:20). So are Forestry saplings, princesses, drones and fur
// balls, which jammed the intake when a bot fed it "every unknown"
// (2026-10-26). An 'unknown' deposit moves plant balls only.
const PLANT_BALL_TYPE = 4169
function isPlantBall (s) { return !!s && s.name === 'unknown' && s.type === PLANT_BALL_TYPE }
const HOPPER_POTATO_RESERVE = 8
const HOPPER_POTATO_BATCH = 8
async function depositToHopper (itemName, opts = {}) {
  if (HOPPER_FORBIDDEN.has(itemName)) {
    logEvent('hopper-guard', `refused ${itemName} — raw grain jams the intake; craft plantballs first`)
    throw new Error(`${itemName} jams the bio-fuel intake — craft plantballs first (use stash_wheat)`)
  }
  if (itemName === 'unknown') opts = { ...opts, type: PLANT_BALL_TYPE }
  if (itemName === 'potato') {
    // Raw potatoes go in whole batches of 8 and never below an 8-raw reserve,
    // so the intake isn't left with plantballs and no potato to burn them,
    // and the bot always has un-jam fuel on hand.
    const onHand = countOnHand('potato')
    const keep = Math.max(opts.keep || 0, HOPPER_POTATO_RESERVE)
    const batch = Math.floor(Math.max(0, onHand - keep) / HOPPER_POTATO_BATCH) * HOPPER_POTATO_BATCH
    if (batch === 0) return { deposited: 0, remaining: onHand, rounds: 0, backedUp: false }
    opts = { ...opts, keep: onHand - batch }
  }
  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
  return await depositQuickMove(itemName, HOPPER, opts)
}

// Parse other bots' chat for fire-duty coordination lines. Called for every
// bot-authored chat line, addressed to us or not — claims are tracked even
// while we're idle so a later "keep the fire going" starts informed.
function trackFireCoordination (username, message) {
  const parsed = parseFireCoord(message)
  if (!parsed) return
  const name = String(username || '').toLowerCase()
  const { code, num, arg } = parsed
  if (code === 'x') {
    const had = fireCrew.get(name)
    if (fireCrew.delete(name)) {
      logEvent('sustain', `${username} stood down from fire duty`)
      if (sustainState.active) {
        if (had && had.fields.has('potatoes')) {
          logEvent('sustain', 'potato keeper left — claiming potatoes')
          announceFireClaim('potatoes')
        }
        if (sustainState.role === 'supervise') {
          scheduleFirePromotion()
        } else if (had && sustainState.role !== 'solo') {
          // A wheat field the leaver kept has no keeper now, and no wellness
          // check watches an unclaimed field: a remaining keeper takes it on
          // as an extra duty (alphabetical tie-break if two reach for it).
          for (const field of had.fields) {
            if (field === 'north' || field === 'south') scheduleOrphanAbsorb(field)
          }
        }
        if (sustainState.role !== 'supervise' && activeFireClaims().size === 0) {
          setTimeout(() => {
            if (sustainState.active && sustainState.role !== 'solo' && activeFireClaims().size === 0) {
              logEvent('sustain', 'only keeper remaining — expanding to solo coverage')
              sustainState.role = 'solo'
              sustainState.potatoRole = null
              sustainState.extraDuties.clear()
            }
          }, 2000 + Math.random() * 2000)
        }
      }
    }
    return
  }
  if (code === 'n' || code === 's' || code === 'p') {
    const field = FIRE_FIELD_BY_LETTER[code]
    fireCrewAdd(name, field)
    if (fireWellnessPending.has(field)) {
      // A claim refresh IS "I'm ok" — and an answered check must cool down
      // just like an expired one, or a slow keeper gets nagged every poll.
      fireWellnessPending.delete(field)
      fireWellnessCooldown.set(field, Date.now() + FIRE_WELLNESS_COOLDOWN_MS)
    }
    logEvent('sustain', `${username} claimed ${field}`)
    if (sustainState.active) resolveFireClaimConflict(name, field)
    return
  }
  if (code === 'w') {
    fireCrewAdd(name, 'supervise')
    return
  }
  if (code === 'r') {
    if (fireStartupRivals) fireStartupRivals.add(name)
    else if (sustainState.active) answerFireRollCall()
    return
  }
  if (code === 'c') {
    // Wellness check: "are you ok, keeper of <field>?"
    const field = FIRE_FIELD_BY_LETTER[arg]
    if (!field) return
    logEvent('sustain', `${username} wellness-checked ${field}`)
    if (sustainState.active && myDuties().has(field)) {
      // That's us — answer with a claim refresh after a beat.
      setTimeout(() => {
        if (sustainState.active && myDuties().has(field)) {
          chatCore('still here — on my way to it', fireClaimCode(field))
        }
      }, 800 + Math.random() * 1500)
    } else if (!fireWellnessPending.has(field)) {
      // Someone asked first — share their response timer instead of re-asking.
      fireWellnessPending.set(field, { askedAt: Date.now(), askedBy: name })
    }
    return
  }
  if (code === 'q') {
    // Duty released with work pending (RPS handoff or orphan-absorb on silence).
    const field = FIRE_FIELD_BY_LETTER[arg]
    if (!field) return
    fireCrewRemoveField(name, field)
    logEvent('sustain', `${username} released ${field} with work pending`)
    if (sustainState.active && !myDuties().has(field)) {
      scheduleOrphanAbsorb(field, { pendingWork: true })
    }
    return
  }
  if (code === 'd') {
    // .d is ONLY a challenge. Acceptance is .e — when both were .d, a stray
    // acceptance after an aborted match read as a fresh challenge and the
    // bots ping-ponged games forever (observed live 2026-07-03).
    if (rpsChallengeResolve) {
      const myName = myFireName()
      if (myName < name) {
        // Dual challenge, we win the tiebreak — stay challenger and keep
        // waiting for their .e (they withdraw into the acceptor role).
        logEvent('rps', `dual challenge with ${username} — we win tiebreak, awaiting their accept`)
      } else {
        logEvent('rps', `dual challenge with ${username} — withdrawing (they win tiebreak)`)
        rpsChallengeResolve('withdrew') // not a failure — we join their match as acceptor
        rpsAccepted = name
        rpsAcceptedAt = Date.now()
        sustainWake()
      }
    } else if (sustainState.active && (myDuties().has('north') || myDuties().has('south')) &&
               !sustainState.potatoRole && Date.now() >= rpsAcceptCooldownUntil) {
      rpsAccepted = name
      rpsAcceptedAt = Date.now()
      logEvent('rps', `${username} challenged us to RPS`)
      sustainWake()
    }
    return
  }
  if (code === 'e') {
    if (rpsChallengeResolve) {
      logEvent('rps', `${username} accepted our challenge`)
      rpsChallengeResolve(true)
    }
    return
  }
  if (code === 'g') {
    if (rpsReadyResolve) {
      logEvent('rps', `${username} is ready`)
      rpsReadyResolve(true)
    }
    return
  }
  if (code === 't') {
    // Round chant with synced reveal tick: .t<round> @<tick>
    const tick = parseInt(arg, 10)
    if (!Number.isFinite(tick) || !num) return
    if (!rpsCurrentRival || !isSameBot(name, rpsCurrentRival)) return
    rpsLastChant = { from: name, round: num, tick, at: Date.now() }
    logEvent('rps', `${username} chanted round ${num}, reveal at tick ${tick}`)
    if (rpsChantResolve) rpsChantResolve(rpsLastChant)
    return
  }
  if (code === 'a') {
    // Mutual abort: rival gave up mid-match — exit immediately instead of
    // serving out our own longer timeout and re-challenging out of phase.
    if (rpsCurrentRival && isSameBot(name, rpsCurrentRival)) {
      // Log the prose: it carries the rival's failure reason (see
      // rpsAnnounceAbort). Core-bearing bot lines are consumed before the
      // [chat] log, so without this the reason never reaches any log
      // (2026-11-13 03:01Z fizzle: cause lost, rival's log unreachable).
      const why = message.replace(/\s*\(\.[a-z][^()]*\)\s*$/, '').trim()
      logEvent('rps', `${username} aborted the match${why ? `: ${why}` : ''}`)
      if (rpsAbortResolve) rpsAbortResolve('abort')
    }
    return
  }
  if (code === 'throw') {
    const throw_ = parsed.throw
    const isRival = rpsState && isSameBot(name, rpsState.rival)
    const roundOk = parsed.round == null || (rpsState && parsed.round === rpsState.round)
    if (isRival && roundOk) {
      logEvent('rps', `received ${name}'s throw: ${RPS_NAMES[throw_]}${parsed.round ? ` (round ${parsed.round})` : ''}`)
      rpsState.resolve(throw_)
    } else if (rpsState) {
      // Mid-match only: a spectator ignoring other bots' throws is normal.
      logEvent('rps', `throw dropped mid-match: from=${name} round=${parsed.round ?? 'untagged'} expectRound=${rpsState.round ?? '-'} rival=${rpsState.rival || 'null'}`)
    }
    return
  }
  if (code === 'b') { trackLockClaim(benchLock, name, username); return }
  if (code === 'f') { trackLockRelease(benchLock, name, username); return }
  if (code === 'k') { trackLockClaim(hopperLock, name, username); return }
  if (code === 'l') { trackLockRelease(hopperLock, name, username); return }
  if (code === 'h') { trackLockClaim(hiveLock, name, username); return }
  if (code === 'i') { trackLockRelease(hiveLock, name, username); nextReinasRoundAt = Date.now() + BEE_ROUND_MS; return }
  if (code === 'o') { trackCoffeeClaim(name, username); return }
  if (code === 'u') { trackLockRelease(coffeeLock, name, username); return }
  if (code === 'v') { trackLockClaim(jukeboxLock, name, username); return }
  if (code === 'y') { trackLockRelease(jukeboxLock, name, username); return }
  if (code === 'j') {
    // .j is ONLY a fun challenge now; acceptance is .m (mirrors the .d/.e fix
    // that killed the duty-RPS echo chamber). If we're already challenging when
    // another .j lands, both bots challenged at once — alphabetical tiebreak:
    // the lower name stays challenger, the higher withdraws into acceptor.
    if (rpsFunChallengeResolve) {
      const me = (bot.username || '').toLowerCase()
      if (me < name.toLowerCase()) {
        logEvent('rps-fun', `dual fun challenge with ${username} — we win tiebreak, awaiting their accept`)
      } else {
        logEvent('rps-fun', `dual fun challenge with ${username} — withdrawing (they win tiebreak)`)
        rpsFunWithdrewTo = name
        const resolve = rpsFunChallengeResolve
        rpsFunChallengeResolve = null
        resolve('withdrew')
      }
    } else if (!activeTask.name && !rpsState && !rpsFunBusy && idleWanderEnabled && !botcastLive()) {
      const now = Date.now()
      if (now - rpsFunLastJ < 5000) {
        logEvent('rps-fun', `ignoring ${username}'s .j — echo of recent challenge`)
        return
      }
      rpsFunLastJ = now
      const me = (bot.username || '').toLowerCase()
      const challengerName = name.toLowerCase()
      const eligible = Object.values(bot.players)
        .filter(p =>
          p.username.toLowerCase() !== me &&
          p.username.toLowerCase() !== challengerName &&
          looksLikeBot(p.username))
        .map(p => p.username.toLowerCase())
      if (eligible.length) {
        const all = [me, ...eligible].sort()
        let hash = 0
        for (const c of challengerName) hash = ((hash << 5) - hash + c.charCodeAt(0)) | 0
        const winner = all[Math.abs(hash) % all.length]
        if (winner !== me) {
          logEvent('rps-fun', `deferring to ${winner} for ${challengerName}'s challenge`)
          return
        }
      }
      logEvent('rps-fun', `${username} challenged us to fun RPS — accepting`)
      // runFunRpsAcceptor self-manages rpsFunBusy now.
      runFunRpsAcceptor(name).catch(e => logEvent('rps-fun', `acceptor error: ${e.message}`))
    }
    return
  }
  if (code === 'm') {
    // Fun-RPS acceptance of our .j challenge.
    if (rpsFunChallengeResolve) {
      rpsFunLastJ = Date.now()
      logEvent('rps-fun', `${username} accepted our fun challenge`)
      const resolve = rpsFunChallengeResolve
      rpsFunChallengeResolve = null
      resolve(name)
    }
    return
  }
}

let sustainWakeResolve = null
async function sustainWait (ms) {
  const steps = Math.max(1, Math.round(ms / 1000))
  for (let i = 0; i < steps && sustainState.active && !(rpsAcceptedFresh() && !sustainState.potatoRole); i++) {
    await new Promise(resolve => {
      sustainWakeResolve = resolve
      setTimeout(() => { sustainWakeResolve = null; resolve() }, 1000)
    })
  }
}
function sustainWake () {
  if (sustainWakeResolve) sustainWakeResolve()
}

// F2: quick commands (follow, music, ...) pause fire duty instead of killing
// it. The sustain poll IS the resume mechanism — every ladder rung re-derives
// its work from world state, so un-pausing just re-enters the rotation.
// stop / stand down remain hard kills (safety commands).
function sustainPause (reason) {
  if (!sustainState.active || sustainState.paused) return
  sustainState.paused = true
  sustainState.pauseReason = reason
  logEvent('sustain', `paused — ${reason}`)
}

// F4: true when an RPS challenge is waiting on us to reach a checkpoint.
function sustainRpsInterruptPending () {
  return sustainState.active && !!rpsAcceptedFresh() && !sustainState.potatoRole
}

function sustainResume (reason) {
  if (!sustainState.active || !sustainState.paused) return
  sustainState.paused = false
  sustainState.pauseReason = null
  logEvent('sustain', `resumed — ${reason}`)
  sustainWake()
}

// "Safe to act" gate for the sustain loop. HP reasonable, not following.
// Bedtime is handled by the harvest yield system — no need to gate the loop.
function sustainSafe () {
  if (followTarget) return false
  if (bot.health != null && bot.health < 10) return false
  return true
}

// Wait until safe to resume. Polls every 5s. Returns false if loop was stopped.
async function sustainWaitUntilSafe (reason) {
  if (sustainSafe()) return true
  logEvent('sustain', `pausing — ${reason}`)
  // Get inside first (but not during follow mode)
  try { if (!followTarget && !insideHouse()) await runGoInside() } catch (_) {}
  let logged = false
  while (sustainState.active && !sustainSafe()) {
    if (!logged) {
      logEvent('sustain', 'waiting inside until safe to resume')
      logged = true
    }
    await sustainWait(5000)
  }
  if (!sustainState.active) return false
  logEvent('sustain', 'safe again — resuming')
  return true
}

// Self-healing inventory housekeeping: if the bot is carrying excess wheat or
// craftable seeds while the sustain loop is active, deposit them. Backs off
// for 5 minutes after a failed or zero-progress attempt so it doesn't fight
// other commands (go outside, follow, etc.).
let sustainHousekeepCooldownUntil = 0
// Housekeeping is not a task, so this flag is what keeps the record duty from
// starting while it moves the body or holds a window open.
let sustainHousekeepBusy = false
async function sustainHousekeep () {
  if (sustainHousekeepBusy) return false
  sustainHousekeepBusy = true
  try { return await sustainHousekeepRun() } finally { sustainHousekeepBusy = false }
}
async function sustainHousekeepRun () {
  if (Date.now() < sustainHousekeepCooldownUntil) return false
  const wheat = countOnHand('wheat')
  const seeds = countOnHand('wheat_seeds')
  const rawPotatoes = countOnHand('potato')
  const craftableWheat = wheat >= 8
  const craftableSeeds = seeds >= 8
  const excessPotatoes = rawPotatoes > SUSTAIN_KEEP_RAW_POTATO
  if (!craftableWheat && !craftableSeeds && !excessPotatoes) return false

  logEvent('sustain', `housekeep: wheat=${wheat} seeds=${seeds} rawPotato=${rawPotatoes}`)
  try {
    const needsBench = craftableWheat || craftableSeeds
    if (needsBench) await acquireBench()
    try {
      await ensureInsideHouse()
      await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

      let progress = false

      if (craftableWheat) {
        const r = await craftPlantBalls({ ingredient: 'wheat', keepCount: 0, maxBalls: SUSTAIN_MAX_PLANT_BALLS })
        logEvent('sustain', `housekeep plantballs from wheat: ${r.crafted}`)
        if (r.crafted > 0) progress = true
      }

      if (craftableSeeds) {
        const r = await craftPlantBalls({ keepCount: SUSTAIN_KEEP_SEEDS, maxBalls: SUSTAIN_MAX_PLANT_BALLS })
        logEvent('sustain', `housekeep plantballs from seeds: ${r.crafted}`)
        if (r.crafted > 0) progress = true
      }

      if (progress) {
        if (rpsAcceptedFresh()) { logEvent('sustain', 'housekeep interrupted — RPS challenge waiting'); return true }
        const rpsBail = () => !!rpsAcceptedFresh()
        const r = await depositToHopper('unknown', { keep: 0, maxRounds: 3, bail: rpsBail })
        logEvent('sustain', `housekeep plantball deposit: deposited=${r.deposited} remaining=${r.remaining}`)
      }

      const remainingWheat = countOnHand('wheat')
      if (remainingWheat > 0) {
        logEvent('sustain', `housekeep: ${remainingWheat} wheat left over (<8, keeping for next craft)`)
      }

      if (excessPotatoes) {
        if (rpsAcceptedFresh()) { logEvent('sustain', 'housekeep interrupted — RPS challenge waiting'); return true }
        const rpsBail = () => !!rpsAcceptedFresh()
        const r = await depositToHopper('potato', { keep: SUSTAIN_KEEP_RAW_POTATO, maxRounds: 20, maxStalls: 10, stallDelayMs: 30000, bail: rpsBail })
        logEvent('sustain', `housekeep raw potato deposit: deposited=${r.deposited} remaining=${r.remaining}`)
        if (r.deposited > 0) progress = true
      }

      if (!progress) {
        logEvent('sustain', 'housekeep made no progress — backing off 5 min')
        sustainHousekeepCooldownUntil = Date.now() + 5 * 60 * 1000
      }
      return progress
    } finally { if (needsBench) releaseBench() }
  } catch (e) {
    logEvent('sustain', `housekeep failed: ${e.message} — backing off 5 min`)
    sustainHousekeepCooldownUntil = Date.now() + 5 * 60 * 1000
    return false
  }
}

// One full potato-duty pass: harvest+replant the patch, top the furnace up
// toward a 64-batch when the kitchen chest is low on baked, then feed surplus
// raw potatoes to the bio-fuel hopper. Extracted from four near-identical
// copies (potato role, post-RPS, solo post-wheat, solo mid-poll). Idempotent
// against world state: safe to re-run after any interruption — the harvest
// re-scans mature tiles, the bake tops up whatever is missing, the deposit
// moves whatever surplus is in pockets.
// Returns false when the sustain loop was stopped mid-cycle.
async function runPotatoCycle (label = 'potato cycle') {
  if (countOnHand('potato') > SUSTAIN_RAW_POTATO_HARVEST_CAP) {
    logEvent('sustain', `${label}: skipping harvest — already carrying ${countOnHand('potato')} raw potatoes (cap ${SUSTAIN_RAW_POTATO_HARVEST_CAP})`)
  } else {
    await runHarvestPotatoesRightClick({ user: 'sustain', then: 'bake' })
  }
  if (!sustainState.active) return false

  const bakedInChest = await countBakedInChest()
  if (bakedInChest >= 0 && bakedInChest < 64) {
    const toBake = Math.min(64, countOnHand('potato') - SUSTAIN_KEEP_RAW_POTATO)
    if (toBake > 0) {
      logEvent('sustain', `${label}: chest has ${bakedInChest} baked — loading ${toBake} raw into furnace`)
      await runBakePotatoesSustain(toBake)
    }
  }
  if (!sustainState.active) return false

  if (countOnHand('potato') > SUSTAIN_KEEP_RAW_POTATO) {
    const r = await depositToHopper('potato', { keep: SUSTAIN_KEEP_RAW_POTATO, maxRounds: 20, maxStalls: 10, stallDelayMs: 30000 })
    logEvent('sustain', `${label}: raw potato deposit: deposited=${r.deposited} remaining=${r.remaining}`)
  }
  return true
}

// Rung 1 of the priority ladder: THE fire. Peek into the bio-fuel hopper —
// lock-free (only the un-jam routine locks). Jam =
// plantballs sitting with no potatoes; clearJammedHopper takes the lock.
const HOPPER_PATROL_MS = 5 * 60 * 1000
let nextHopperPatrolAt = 0
async function sustainHopperPatrol () {
  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
  const hopperBlock = blockAtPos(HOPPER)
  if (!hopperBlock) { logEvent('sustain-hopper', 'patrol: hopper block not loaded'); return }
  const slots = await peekContainer(hopperBlock)
  const hasBalls = slots.some(isPlantBall)
  const hasPotato = slots.some(s => s && s.name === 'potato')
  const foreign = slots.filter(s => s && s.name === 'unknown' && !isPlantBall(s))
  if (foreign.length) logEvent('sustain-hopper', `patrol: foreign items in the hopper (${foreign.map(s => `#${s.type} x${s.count}`).join(', ')}) — potatoes will not clear these; needs a hand`)
  if (!hasBalls) { logEvent('sustain-hopper', 'patrol: hopper clear'); return }
  if (hasPotato) { logEvent('sustain-hopper', 'patrol: balls + potato present — digesting, not jammed'); return }
  logEvent('sustain-hopper', 'patrol: balls sitting with no potato — running un-jam routine')
  await clearJammedHopper({ requireSustain: true })
}

// Bee rung of the ladder (third, after wheat and potatoes): one Nueve Reinas
// round when it's due and nothing above is waiting on this bot. The hive lock
// keeps it to one bot at a time; a rival already on the hives means skip, not
// wait. Returns true when a round ran.
async function sustainBeeRung (canWork) {
  if (!canWork() || !bot.time?.isDay || !sustainOutdoorOk() || Date.now() < nextReinasRoundAt) return false
  const d = myDuties()
  if (['north', 'south'].some(h => d.has(h) && (scanKnownWheatFields(h).maturePct >= 85 || sustainState.pendingWork.has(h)))) return false
  if (d.has('potatoes')) {
    const p = scanKnownPotatoField()
    if (p.potatoes > 0 && (p.maturePct >= SUSTAIN_POTATO_MATURITY_PCT || sustainState.pendingWork.has('potatoes'))) return false
  }
  if (!lockIsFree(hiveLock)) return false
  nextReinasRoundAt = Date.now() + BEE_ROUND_MS // also if the round fails, so a bad round doesn't spin
  await acquireChatLock(hiveLock)
  try {
    const r = await runReinasRound({ once: true, live: () => sustainState.active && !sustainState.paused })
    if (!r.ok) logEvent('sustain', `bee round: ${r.error}`)
  } catch (e) {
    if (e.name === 'AbortError' && !sustainState.active) throw e
    logEvent('sustain', `bee round failed: ${e.message}`)
  } finally {
    releaseChatLock(hiveLock)
    nextReinasRoundAt = Date.now() + BEE_ROUND_MS
  }
  return true
}

// One wheat cycle for a half ('north-field'|'south-field'|'all'): harvest with
// replant, craft everything into plant balls at the bench, feed the balls to
// the hopper. Wheat is rung 4 — the bonus tier; the hopper and potatoes are
// the fire's real fuel path. Returns false when the loop was stopped.
async function runWheatCycle (harvestHalf) {
  // 1. Harvest the ready half — keep seeds on hand (no auto-deposit)
  await runHarvestRightClick({ half: harvestHalf, keepSeeds: true, skipDeposit: true })
  if (!sustainState.active) return false

  // F4: the harvest bailed at a checkpoint for a waiting RPS challenge —
  // go play now; housekeep sweeps whatever is in our pockets afterwards.
  if (sustainRpsInterruptPending()) {
    logEvent('sustain', 'wheat cycle paused — RPS challenge waiting')
    return 'rps-bail'
  }

  // Eat if hungry — auto-eat can't fire during window ops, so give it a
  // window before the bench + hopper sequence locks us in.
  if (bot.food != null && bot.food <= 14) {
    logEvent('sustain', `hungry (food=${bot.food}) — eating before deposit`)
    try { await bot.autoEat.eat() } catch (_) {}
    await sleep(500)
  }

  // 2. Craft all wheat and seeds into plantballs at the bench (bench mutex),
  // then feed the balls to the hopper (hopper lock, inside depositToHopper).
  await acquireBench()
  let totalBalls = 0
  try {
    await ensureInsideHouse()
    await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

    const wheatBalls = await craftPlantBalls({ ingredient: 'wheat', keepCount: 0, maxBalls: SUSTAIN_MAX_PLANT_BALLS })
    logEvent('sustain', `plantballs from wheat: ${wheatBalls.crafted}; wheat remaining=${countOnHand('wheat')}`)

    const seedBalls = await craftPlantBalls({ keepCount: SUSTAIN_KEEP_SEEDS, maxBalls: SUSTAIN_MAX_PLANT_BALLS })
    logEvent('sustain', `plantballs from seeds: ${seedBalls.crafted}; seeds remaining=${countOnHand('wheat_seeds')}`)

    totalBalls = wheatBalls.crafted + seedBalls.crafted
  } finally { releaseBench() }

  if (totalBalls > 0) {
    const ballResult = await depositToHopper('unknown', { keep: 0 })
    logEvent('sustain', `plantball deposit: deposited=${ballResult.deposited} remaining=${ballResult.remaining}`)
  }
  const remainingWheat = countOnHand('wheat')
  if (remainingWheat > 0) {
    logEvent('sustain', `${remainingWheat} wheat left over (<8, keeping for next craft)`)
  }
  if (!sustainState.active) return false

  // Top off — the bench + hopper windows blocked auto-eat the whole sequence.
  if (bot.food != null && bot.food <= 14) {
    logEvent('sustain', `hungry after cycle (food=${bot.food}) — eating`)
    try { await bot.autoEat.eat() } catch (_) {}
    await sleep(500)
  }
  return true
}

// Stall breadcrumbs. Chat is the only debug channel every machine can see,
// so a wheat cycle that keeps stopping short says why, in plain words, at the
// 3rd stop in a row and every 20th after. A finished cycle resets the count.
// (2026-11-09: Muse looped "Harvesting the north field" for half an
// hour and nobody else could see Muse's log to learn why.)
const WHEAT_STALL_REPORT_AT = 3
const WHEAT_STALL_REPORT_EVERY = 20
let wheatStall = { half: null, streak: 0 }
function noteWheatStall (half, reason) {
  if (wheatStall.half !== half) wheatStall = { half, streak: 0 }
  wheatStall.streak++
  const n = wheatStall.streak
  logEvent('sustain', `wheat stall ${half} #${n}: ${reason}`)
  if (n === WHEAT_STALL_REPORT_AT || (n > WHEAT_STALL_REPORT_AT && (n - WHEAT_STALL_REPORT_AT) % WHEAT_STALL_REPORT_EVERY === 0)) {
    const where = half === 'all' ? 'both fields' : half.replace('-field', ' field')
    say(`My ${where} harvest has stopped short ${n} times in a row. Reason: ${reason}.`)
  }
}
function clearWheatStall (half) {
  if (wheatStall.streak >= WHEAT_STALL_REPORT_AT) {
    const where = half === 'all' ? 'both fields' : half.replace('-field', ' field')
    say(`My ${where} harvest finished properly this time.`)
  }
  wheatStall = { half: null, streak: 0 }
}

// Outdoor work (field harvests) must start before the door's own late cutoff
// (runGoOutsideOnce refuses at 11500). Without this gate the ladder re-fires a
// harvest every poll from dusk to bedtime, each one refused at the door.
const SUSTAIN_OUTDOOR_CUTOFF = 11500
let sustainDuskLoggedDay = -1
function sustainOutdoorOk () {
  const t = bot.time || {}
  if (t.isDay && (t.timeOfDay ?? 0) < SUSTAIN_OUTDOOR_CUTOFF) return true
  if (!insideHouse()) return true // already out: tasks handle their own bedtime yield
  const day = t.day ?? 0
  if (sustainDuskLoggedDay !== day) {
    sustainDuskLoggedDay = day
    logEvent('sustain', `past ${SUSTAIN_OUTDOOR_CUTOFF} — no outdoor harvests until dawn; indoor duties only`)
  }
  return false
}

async function runSustainFarm (user) {
  if (sustainState.active) { say('Already keeping the fire going.'); return }
  sustainState.active = true
  sustainState.startedBy = user || null
  sustainState.cycles = 0
  sustainState.role = 'solo'
  sustainState.paused = false
  sustainState.pauseReason = null
  sustainState.extraDuties.clear()
  sustainState.pendingWork.clear()
  fireStandDownAnnounced = false
  stopReinas('fire duty tends the bees now')
  logEvent('sustain', `started by ${user || 'someone'}`)

  // Crew handshake: ask who's already on fire duty, give existing keepers a
  // beat to re-announce their claims, then take a free duty — or supervise
  // when everything is spoken for.
  fireCrewExpire()
  fireStartupRivals = new Set()
  chatCore(null, '.r')
  await sustainWait(FIRE_ROLLCALL_WAIT_MS)
  const startRole = pickFireRole()
  fireStartupRivals = null
  if (sustainState.active) {
    if (startRole === 'north' || startRole === 'south' || startRole === 'potatoes') {
      announceFireClaim(startRole)
    } else if (startRole === 'supervise') {
      announceFireSupervise()
    }
    logEvent('sustain', `fire role: ${sustainState.role} potatoRole: ${sustainState.potatoRole}`)
    diaryNote(`took up fire duty (role: ${sustainState.role})`)
  }

  let polls = 0
  let supervisePosted = false
  // Work is safe to start only when nothing else runs and conditions hold.
  const canWork = () => sustainState.active && !sustainState.paused && !foodSafetyBusy && !taskBusy() && sustainSafe()
  try {
    while (sustainState.active) {
      // Gate: wait for safe conditions (HP ok, not following)
      if (!sustainSafe()) {
        if (!(await sustainWaitUntilSafe('unsafe conditions'))) break
        supervisePosted = false
      }

      // F2: paused by a quick command (follow, music, ...) — hold position in
      // the rotation; whatever resumed us re-enters the ladder cleanly because
      // every stage re-derives its work from world state.
      if (sustainState.paused) {
        polls++
        await sustainWait(SUSTAIN_POLL_MS)
        continue
      }

      // A finished song's disc goes back to the chest before any farm work:
      // the record duty runs as its own task off the 5s timer.
      if (recordReturnDue()) {
        polls++
        await sustainWait(SUSTAIN_POLL_MS)
        continue
      }

      // Self-healing: craft/deposit any leftovers from a failed cycle, a
      // restart, an interrupt, or items added externally. This is also the
      // plant-ball background routine — always interruptible, no urgency.
      if (!foodSafetyBusy && !taskBusy()) {
        try { await sustainHousekeep() } catch (_) {}
      }

      // F1: liveness — a rival's claimed field sitting fully mature means its
      // keeper is gone. Ask, wait for a re-claim, absorb on silence.
      try { fireWellnessSweep() } catch (e) { logEvent('sustain', `wellness sweep error: ${e.message}`) }

      let duties = myDuties()

      // Supervisor (no duties): watch for a freed duty to promote into.
      if (duties.size === 0) {
        const claimed = activeFireClaims()
        const freed = ['north', 'south', 'potatoes'].filter(f => !claimed.has(f))
        if (freed.length) {
          logEvent('sustain', `duty freed — promoting from supervisor to ${freed[0]}`)
          announceFireClaim(freed[0])
        } else if (await sustainBeeRung(canWork)) {
          supervisePosted = false // the round walked us off the post
        } else if (!supervisePosted && canWork()) {
          try {
            if (insideHouse()) await runGoOutside()
            await pathTo(HARVEST_WAYPOINTS.field_east_approach, 2, 15000)
            supervisePosted = true
            logEvent('sustain', 'supervising from the field edge')
          } catch (e) {
            logEvent('sustain', `supervise repositioning failed: ${e.message}`)
          }
        }
        polls++
        await sustainWait(SUSTAIN_POLL_MS)
        continue
      }

      // ── The priority ladder: hopper, then wheat, potatoes, bees ──
      // Wheat first, potatoes second, bees third. The hopper
      // stays on top (it IS the fire). Wheat keeps its rung below in the code;
      // the potato rungs simply step aside on any poll where one of our wheat
      // halves is due, so wheat runs first and potatoes come up next poll.
      const myWheatDue = () => ['north', 'south'].some(h =>
        myDuties().has(h) && (scanKnownWheatFields(h).maturePct >= 85 || sustainState.pendingWork.has(h)))
      // Rung 1: hopper health. The potato-duty holder patrols; when nobody
      // holds potatoes, any keeper may service it — the hopper lock arbitrates.
      const hopperUnclaimed = !activeFireClaims().has('potatoes') && !duties.has('potatoes')
      if ((duties.has('potatoes') || hopperUnclaimed) && canWork() && bot.time?.isDay && Date.now() >= nextHopperPatrolAt) {
        nextHopperPatrolAt = Date.now() + HOPPER_PATROL_MS + Math.random() * 120000
        try {
          await sustainHopperPatrol()
        } catch (e) {
          if (e.name === 'AbortError' && !sustainState.active) break
          logEvent('sustain', `hopper patrol failed: ${e.message}`)
        }
      }

      // Rung 2: baked-potato pipeline — tryCollectBake's own timer collects
      // finished batches (no longer gated behind wheat), and the potato cycle
      // below keeps the furnace loaded. Nothing extra to do per-poll.

      // Rung 3: the potato field (after our own due wheat).
      if (duties.has('potatoes') && canWork() && sustainOutdoorOk() && !myWheatDue()) {
        const pScan = scanKnownPotatoField()
        const due = pScan.potatoes > 0 &&
          (pScan.maturePct >= SUSTAIN_POTATO_MATURITY_PCT || sustainState.pendingWork.has('potatoes'))
        if (due) {
          logEvent('sustain', `potatoes ready (${pScan.mature}/${pScan.potatoes}) — harvesting`)
          sustainState.cycles++
          try {
            const finished = await runPotatoCycle('ladder')
            sustainState.pendingWork.delete('potatoes')
            if (sustainState.potatoRole === 'mine') sustainState.potatoRole = null // per-cycle RPS duty complete
            if (!finished) break
          } catch (e) {
            if (e.name === 'AbortError' && !sustainState.active) break
            logEvent('sustain', `potato cycle failed: ${e.message}`)
            try { if (!followTarget && !insideHouse()) await runGoInside() } catch (_) {}
          }
          foodSafetyWindowCooldownUntil = 0
        }
      }

      // RPS tiebreak: I hold a wheat half, nobody holds potatoes, and the
      // patch is ready — play for it. RPS is the one true potato tiebreak.
      if (sustainState.potatoRole === 'theirs') {
        const pCheck = scanKnownPotatoField()
        if (pCheck.maturePct < SUSTAIN_POTATO_MATURITY_PCT) sustainState.potatoRole = null
      }
      const holdsWheat = duties.has('north') || duties.has('south')
      // A waiting challenge is answered even when our wheat is due: the harvest
      // pauses for it at its next checkpoint (and leaves the half pending), so
      // gating the acceptor on !myWheatDue() deadlocked the two rungs.
      if (holdsWheat && !duties.has('potatoes') && !sustainState.potatoRole && !activeFireClaims().has('potatoes') && canWork() && sustainOutdoorOk() && (!myWheatDue() || rpsAcceptedFresh())) {
        if (rpsAcceptedFresh()) {
          const challenger = rpsAccepted
          rpsAccepted = null
          await runRpsAcceptor(challenger)
        } else {
          const pScan = scanKnownPotatoField()
          if (pScan.potatoes > 0 && pScan.maturePct >= SUSTAIN_POTATO_MATURITY_PCT) {
            await sleep(1000 + Math.floor(Math.random() * 4000))
            if (rpsAccepted) {
              const c = rpsAccepted; rpsAccepted = null
              await runRpsAcceptor(c)
            } else {
              logEvent('sustain', 'potatoes ready — challenging for RPS')
              await runRpsChallenger()
            }
          }
        }
        if (sustainState.potatoRole === 'mine') {
          // F4: won the potatoes — hand any standing wheat work to the crew
          // before leaving (.q = released with work pending). The loser is
          // idle by construction and claims it; only world-stage work hands
          // off — anything in our pockets is swept by housekeep afterwards.
          for (const h of ['north', 'south']) {
            if (!myDuties().has(h)) continue
            const hs = scanKnownWheatFields(h)
            if (hs.maturePct >= 85 || sustainState.pendingWork.has(h)) {
              sustainState.extraDuties.delete(h)
              sustainState.pendingWork.delete(h)
              if (sustainState.role === h) sustainState.role = null
              chatCore(`the ${h} field is yours — I'm off to the potatoes`, `.q ${FIRE_LETTER_BY_FIELD[h]}`)
              logEvent('sustain', `handed off ${h} (won potato duty)`)
            }
          }
          logEvent('sustain', 'won RPS — harvesting potatoes')
          sustainState.cycles++
          try {
            const finished = await runPotatoCycle('post-RPS')
            if (!finished) break
          } catch (e) {
            logEvent('sustain', `post-RPS potato cycle failed: ${e.message}`)
            try { if (!followTarget && !insideHouse()) await runGoInside() } catch (_) {}
          }
          sustainState.potatoRole = null
          foodSafetyWindowCooldownUntil = 0
        }
        duties = myDuties() // the match may have moved duties around (.q handoff)
      }

      // Refresh duties unconditionally before Rung 4 — a role change (solo→split)
      // during an earlier await (potato cycle, RPS) leaves the captured `duties`
      // stale when the RPS block's condition is false (e.g. stale duties still
      // has 'potatoes'). Without this, the bot can harvest a field it no longer owns.
      duties = myDuties()

      // Wheat (first in priority, see the ladder note) — held halves at >=85%, or acquired mid-work
      // via .q with the remainder still standing. One cycle per poll, then
      // re-evaluate the ladder from the top.
      if (canWork() && bot.time?.isDay && sustainOutdoorOk()) {
        const dueHalves = ['north', 'south'].filter(h =>
          duties.has(h) && (scanKnownWheatFields(h).maturePct >= 85 || sustainState.pendingWork.has(h)))
        if (dueHalves.length) {
          const harvestHalf = dueHalves.length === 2 ? 'all' : `${dueHalves[0]}-field`
          const scan = scanKnownWheatFields(dueHalves.length === 2 ? null : dueHalves[0])
          // Say WHY it fired: a pending-work resume can trigger below the 85%
          // threshold, and a bare percentage there reads like a threshold bug.
          const pendingHalves = dueHalves.filter(h => sustainState.pendingWork.has(h))
          const why = pendingHalves.length ? `resuming pending work (${pendingHalves.join('+')})` : '>=85% mature'
          logEvent('sustain', `wheat ready (mature=${scan.mature}/${scan.expected}, ${scan.maturePct.toFixed(0)}%; ${why}) — cycle ${sustainState.cycles + 1} half=${harvestHalf}`)
          sustainState.cycles++
          // Recoverable try — path failures, door snags etc. skip this cycle
          // and retry next poll. Only AbortError + inactive kills the loop.
          try {
            const result = await runWheatCycle(harvestHalf)
            if (result === false) break // loop went inactive mid-cycle
            if (result === 'rps-bail') {
              // The harvest paused at a checkpoint for a waiting RPS challenge
              // and marked its remainder as pendingWork. Leave that flag set so
              // whoever ends up owning this half finishes it regardless of the
              // now-sub-85% maturity — clearing it here strands a half-cut field.
              logEvent('sustain', `wheat cycle bailed for RPS — ${harvestHalf} remainder left pending`)
              noteWheatStall(harvestHalf, `paused for an RPS challenge from ${rpsAccepted || 'nobody (already cleared)'}`)
            } else {
              for (const h of dueHalves) sustainState.pendingWork.delete(h)
              sustainState.lastCycleDay = bot.time?.day ?? -1
              diaryNote(`completed fire-duty cycle ${sustainState.cycles} (${harvestHalf})`)
              clearWheatStall(harvestHalf)
            }
          } catch (e) {
            if (e.name === 'AbortError' && !sustainState.active) {
              logEvent('sustain', `cycle ${sustainState.cycles} abort + inactive — breaking loop`)
              break
            }
            logEvent('sustain', `cycle ${sustainState.cycles} failed (recoverable): ${e.message} [type=${e.name} active=${sustainState.active}]`)
            noteWheatStall(harvestHalf, `failed: ${e.message}`)
            try { if (!followTarget && !insideHouse()) await runGoInside() } catch (_) {}
          }
          // Clear food-safety cooldown so tryFoodSafety can run during the poll
          // wait — the cycle's container windows kept resetting the 30s cooldown.
          foodSafetyWindowCooldownUntil = 0
        }
      }

      // Bees (third): the Nueve Reinas round when nothing above is due.
      await sustainBeeRung(canWork)

      polls++
      if (polls % 20 === 0) {
        const pS = scanKnownPotatoField()
        const nS = scanKnownWheatFields('north')
        const sS = scanKnownWheatFields('south')
        logEvent('sustain', `waiting duties=[${[...duties]}] north=${nS.mature}/${nS.expected}(${nS.maturePct.toFixed(0)}%) south=${sS.mature}/${sS.expected}(${sS.maturePct.toFixed(0)}%) potato=${pS.mature}/${pS.potatoes}(${pS.maturePct.toFixed(0)}%) loaded=${nS.loaded + sS.loaded}`)
      }
      await sustainWait(SUSTAIN_POLL_MS)
    }
  } catch (e) {
    logEvent('sustain', `loop error: ${e.message}`)
  } finally {
    sustainState.active = false
    announceFireStandDown()
    sustainState.role = null
    sustainState.potatoRole = null
    sustainState.paused = false
    sustainState.pauseReason = null
    sustainState.extraDuties.clear()
    sustainState.pendingWork.clear()
    logEvent('sustain', `stopped after ${sustainState.cycles} cycle(s)`)
  }
}

// Harvest potatoes from the south patch — legacy left-click + replant +
// sweep technique. Right-click harvest works on potatoes too (confirmed
// 2026-05-14, see journal/procedures/harvest-potatoes-right-click.md);
// this routine remains the chat default for `harvest potatoes` until a
// `runHarvestPotatoesRightClick` is wired in.
//
// Single patch, no halves. Dug potatoes serve as their own seed tubers,
// so the replant step equips "potato" and places on the farmland below
// each harvested tile. Deposits to the kitchen chest at the end.
async function runHarvestPotatoes ({ user } = {}) {
  const task = beginTask('harvest_potatoes', null, { busyLine: BUSY_LINE })
  if (!task.allowed) return
  const { myGen, startDeaths } = task
  try {

    const t = bot.time || {}
    if (!t.isDay || isBedtime()) {
      await yieldToBedtime(myGen)
      if (deathCount > startDeaths) throw new Error('died during pre-harvest sleep')
    }
    await festiveHarvestMusicStart(myGen)

    logEvent('harvest-potato', `start startDeaths=${startDeaths}`)

    // Exit first if indoors.
    if (insideHouse()) {
      await runGoOutside('potatoes')
      if (deathCount > startDeaths) throw new Error('died exiting house')
    }

    // Travel. The potato patch is south-west of the wheat field; pathfinder
    // routes around the pond on its own from outside_orientation.
    await pathTo(HARVEST_WAYPOINTS.potato_approach, 1, 12000)
    if (deathCount > startDeaths) throw new Error('died en route')

    // Find mature potatoes (metadata 7). filterByHalf doesn't apply here.
    const mcData = require('minecraft-data')(bot.version)
    const potatoId = mcData.blocksByName.potatoes?.id
    if (potatoId === undefined) throw new Error('potatoes block id unknown')
    const allPotatoes = bot.findBlocks({ matching: potatoId, maxDistance: 20, count: 100 })
    const maturePotatoes = allPotatoes.filter(p => {
      const b = bot.blockAt(new Vec3(p.x, p.y, p.z))
      return b && b.name === 'potatoes' && b.metadata === 7
    })
    logEvent('harvest-potato', `found ${allPotatoes.length} potatoes, ${maturePotatoes.length} mature`)
    if (!maturePotatoes.length) {
      logEvent('harvest-potato', `no mature potatoes (${allPotatoes.length} growing)`)
      // Even if none mature, come home rather than leaving bot outside.
      if (!insideHouse()) await runGoInside().catch(() => {})
      return
    }
    logEvent('harvest-potato', `harvesting ${maturePotatoes.length} mature potatoes`)

    const potatoCountBefore = bot.inventory.items()
      .filter(i => i.name === 'potato').reduce((s, i) => s + i.count, 0)

    // Dig loop with HP / hostile checks every 5 (patch is small).
    let attempted = 0, dug = 0
    const farmlandBelow = []  // (x, y-1, z) for replant
    for (let i = 0; i < maturePotatoes.length; i++) {
      const pos = maturePotatoes[i]
      const b = bot.blockAt(new Vec3(pos.x, pos.y, pos.z))
      if (!b || b.name !== 'potatoes') continue
      attempted++
      try {
        await bot.dig(b)
        const after = bot.blockAt(new Vec3(pos.x, pos.y, pos.z))
        if (after && after.name !== 'potatoes') {
          dug++
          farmlandBelow.push({ x: pos.x, y: pos.y - 1, z: pos.z })
        }
      } catch (e) {
        logEvent('harvest-potato', `dig fail ${pos.x},${pos.y},${pos.z}: ${e.message}`)
      }
      if ((i + 1) % 5 === 0) {
        checkAbort(myGen)
        if (deathCount > startDeaths) throw new Error('died mid-harvest')
        if (bot.health != null && bot.health < 10) throw new Error(`HP low (${bot.health}) — aborting`)
        if (autoSleepEnabled && isBedtime()) {
          logEvent('harvest-potato', `bedtime at tile ${i + 1}/${maturePotatoes.length}`)
          await yieldToBedtime(myGen)
          if (deathCount > startDeaths) throw new Error('died during bedtime yield')
          await pathTo(HARVEST_WAYPOINTS.potato_approach, 1, 12000)
        }
      }
    }
    logEvent('harvest-potato', `attempted ${attempted}, broke ${dug}`)

    // Sweep the patch to collect drops.
    logEvent('harvest-potato', `dug=${dug} — sweeping for drops`)
    for (const pt of POTATO_SWEEP_POINTS) {
      checkAbort(myGen)
      if (deathCount > startDeaths) throw new Error('died during sweep')
      await pathTo(pt, 0, 5000)
    }

    // Replant — equip potato, place on each farmland tile.
    if (dug > 0) {
      try {
        await bot.equip(
          bot.inventory.items().find(i => i.name === 'potato'),
          'hand',
        )
      } catch (e) {
        logEvent('harvest-potato', `equip potato failed: ${e.message}`)
      }
      let replanted = 0
      for (let i = 0; i < farmlandBelow.length; i++) {
        checkAbort(myGen)
        const pos = farmlandBelow[i]
        try {
          // Need a potato in hand each time; re-equip if something auto-ate.
          const held = bot.inventory.items().find(i => i.name === 'potato')
          if (!held) break
          await bot.equip(held, 'hand')
          const ref = bot.blockAt(new Vec3(pos.x, pos.y, pos.z))
          if (!ref || ref.name !== 'farmland') continue
          await bot.placeBlock(ref, new Vec3(0, 1, 0))
          replanted++
        } catch (e) {
          logEvent('harvest-potato', `replant ${pos.x},${pos.y},${pos.z}: ${e.message}`)
        }
        if ((i + 1) % 5 === 0 && i + 1 < farmlandBelow.length) {
          const next = farmlandBelow[i + 1]
          await pathTo({ x: next.x, y: next.y + 1, z: next.z }, 2, 5000)
        }
      }
      logEvent('harvest-potato', `replanted ${replanted}/${farmlandBelow.length}`)
    }

    await discardTrash()
    await ensureInsideHouse()
    if (deathCount > startDeaths) throw new Error('died entering house')

    // Deposit potatoes to kitchen chest (vanilla item, registry-safe).
    await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
    try {
      const chestBlock = blockAtPos(KITCHEN_CHEST)
      if (!chestBlock) throw new Error('kitchen chest not reachable')
      const win = await bot.openContainer(chestBlock)
      const potatoItems = bot.inventory.items().filter(i => i.name === 'potato')
      const potatoOnHand = potatoItems.reduce((s, i) => s + i.count, 0)
      const gained = potatoOnHand - potatoCountBefore
      let deposited = 0
      // Keep a handful on hand for re-planting next time (up to 8); deposit rest.
      const keep = Math.min(8, potatoOnHand)
      let toDeposit = potatoOnHand - keep
      for (const it of potatoItems) {
        if (toDeposit <= 0) break
        const take = Math.min(it.count, toDeposit)
        try {
          await win.deposit(it.type, it.metadata, take)
          deposited += take
          toDeposit -= take
        } catch (e) {
          logEvent('harvest-potato', `deposit fail: ${e.message}`)
          break
        }
      }
      win.close()
      logEvent('harvest-potato', `done: dug=${dug} gained=${gained} deposited=${deposited} kept=${potatoOnHand - deposited}`)
      logEvent('harvest-potato', `dug=${dug} gained=${gained} deposited=${deposited}`)
    } catch (e) {
      logEvent('harvest-potato', `deposit failed: ${e.message}`)
    }
  } finally {
    task.end()
    bot.pathfinder.setGoal(null)
    await clearHand()
  }
}

// Right-click harvest for the potato patch — same technique as
// runHarvestRightClick but for potatoes. Confirmed 2026-05-14: activate_block
// on a mature potato yields drops AND replants in one action; immature is a
// no-op. Patch lies along the east shore of an oval pond, so we clip to
// x >= -286 to keep the bot out of the water (see journal place note
// water-hazard-west-of-potatoes.md).
async function runHarvestPotatoesRightClick ({ user, then = null, maxTiles = Infinity } = {}) {
  const task = beginTask('harvest_potatoes_rc', null, { busyLine: BUSY_LINE })
  if (!task.allowed) return
  const { myGen, startDeaths } = task
  try {

    const t = bot.time || {}
    if (!t.isDay || isBedtime()) {
      await yieldToBedtime(myGen)
      if (deathCount > startDeaths) throw new Error('died during pre-harvest sleep')
    }
    await festiveHarvestMusicStart(myGen)

    logEvent('harvest-potato-rc', `start startDeaths=${startDeaths}`)

    if (insideHouse()) {
      logEvent('harvest-potato-rc', 'inside house — exiting first')
      await runGoOutside('potatoes')
      if (deathCount > startDeaths) throw new Error('died exiting house')
      if (insideHouse()) {
        logEvent('harvest-potato-rc', 'still inside after exit attempt — aborting')
        return
      }
    }

    await pathTo(HARVEST_WAYPOINTS.potato_approach, 1, 12000)
    if (deathCount > startDeaths) throw new Error('died en route')

    const mcData = require('minecraft-data')(bot.version)
    const potatoId = mcData.blocksByName.potatoes?.id
    if (potatoId === undefined) throw new Error('potatoes block id unknown')

    let allPotatoes = bot.findBlocks({ matching: potatoId, maxDistance: 24, count: 200 })
    logEvent('harvest-potato-rc', `found ${allPotatoes.length} potato tiles`)
    if (!allPotatoes.length) {
      logEvent('harvest-potato-rc', 'no potatoes in safe zone')
      return
    }
    // Boustrophedon order by z (small patch, no need for nautilus).
    allPotatoes.sort((a, b) => a.z - b.z || a.x - b.x)
    const byZ = new Map()
    for (const p of allPotatoes) {
      if (!byZ.has(p.z)) byZ.set(p.z, [])
      byZ.get(p.z).push(p)
    }
    let ordered = []
    let i = 0
    for (const z of [...byZ.keys()].sort((a,b) => a - b)) {
      const row = byZ.get(z)
      row.sort((a, b) => a.x - b.x)
      ordered.push(...(i++ % 2 === 0 ? row : row.slice().reverse()))
    }
    if (maxTiles < ordered.length) {
      logEvent('harvest-potato-rc', `capping ${ordered.length} tiles to maxTiles=${maxTiles}`)
      ordered = ordered.slice(0, maxTiles)
    }
    logEvent('harvest-potato-rc', `right-clicking ${ordered.length} potato tiles`)

    const potatoCountBefore = bot.inventory.items()
      .filter(it => it.name === 'potato').reduce((s, it) => s + it.count, 0)

    let activated = 0
    let harvested = 0
    for (let i = 0; i < ordered.length; i++) {
      const pos = ordered[i]
      try { await pathTo({ x: pos.x, y: pos.y, z: pos.z }, 1, 5000) }
      catch (e) { logEvent('harvest-potato-rc', `pathfind miss ${pos.x},${pos.z}: ${e.message}`); continue }

      const before = bot.blockAt(new Vec3(pos.x, pos.y, pos.z))
      if (!before || before.name !== 'potatoes') continue
      const wasMature = before.metadata === 7
      try {
        await bot.activateBlock(before)
        activated++
        if (wasMature) {
          const after = bot.blockAt(new Vec3(pos.x, pos.y, pos.z))
          if (after && after.name === 'potatoes' && (after.metadata ?? 7) < 7) harvested++
        }
      } catch (e) { logEvent('harvest-potato-rc', `activate fail ${pos.x},${pos.z}: ${e.message}`) }

      if ((i + 1) % 10 === 0) {
        checkAbort(myGen)
        if (deathCount > startDeaths) throw new Error('died mid-harvest')
        if (bot.health != null && bot.health < 10) throw new Error(`HP low (${bot.health}) — aborting`)
        if (autoSleepEnabled && isBedtime()) {
          logEvent('harvest-potato-rc', `bedtime at tile ${i + 1}/${ordered.length}`)
          await yieldToBedtime(myGen)
          if (deathCount > startDeaths) throw new Error('died during bedtime yield')
          await pathTo(HARVEST_WAYPOINTS.potato_approach, 1, 12000)
        }
      }
    }
    logEvent('harvest-potato-rc', `activated=${activated} harvested=${harvested}`)

    // Full-coverage sweep over the same boustrophedon. Drops can land on the
    // ground when the bot activates from 2-3 blocks away.
    logEvent('harvest-potato-rc', `activated=${activated} harvested=${harvested} — sweeping`)
    for (const pos of ordered) {
      checkAbort(myGen)
      if (deathCount > startDeaths) throw new Error('died during sweep')
      await pathTo({ x: pos.x, y: pos.y, z: pos.z }, 1, 4000)
    }

    await discardTrash()
    if (!insideHouse()) {
      await runGoInside()
      if (deathCount > startDeaths) throw new Error('died entering house')
    }

    const potatoItems = bot.inventory.items().filter(i => i.name === 'potato')
    const onHand = potatoItems.reduce((s, it) => s + it.count, 0)
    const gained = onHand - potatoCountBefore
    logEvent('harvest-potato-rc', `done: activated=${activated} gained=${gained} onHand=${onHand}`)
    diaryNote(`harvested the potato patch: ${harvested} tiles, ${gained} potatoes gained`)

    if (onHand <= 0) {
      logEvent('harvest-potato-rc', 'no raw potatoes to deal with')
    } else if (then === 'bake') {
      // Autonomous run (food-safety): no prompt. Keep the raw potatoes on hand;
      // the caller runs the bake step next (a separate task — baking can't start
      // while this harvest task is still held).
      logEvent('harvest-potato-rc', `auto-bake: ${onHand} potatoes`)
      logEvent('harvest-potato-rc', `auto-bake: keeping ${onHand} potatoes for bake step`)
    } else {
      const potatoPool = withPersonaSlot(POTATO_ASK_LINES, 'potatoAsk'); const askLine = potatoPool[Math.floor(Math.random() * potatoPool.length)]
      say(askLine)
      logEvent('harvest-potato-rc', `asking user: bake or stash? (${onHand} potatoes)`)

      const answer = await waitForChatReply((username, msg) => {
        if (/\b(bake|cook|roast|smelt|furnace|fire)\b/i.test(msg)) return 'bake'
        if (/\b(stash|chest|store|put|deposit|away)\b/i.test(msg)) return 'stash'
        return undefined
      }, 60000)

      if (answer === 'bake') {
        logEvent('harvest-potato-rc', `user said bake — handing off to runBakePotatoes`)
        await runBakePotatoes({ user })
      } else if (answer === 'stash') {
        logEvent('harvest-potato-rc', `user said stash — depositing ${onHand} potatoes`)
        try {
          await ensureInsideHouse()
          await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
          const chestBlock = blockAtPos(KITCHEN_CHEST)
          if (!chestBlock) throw new Error('kitchen chest not reachable')
          const win = await bot.openContainer(chestBlock)
          const items = bot.inventory.items().filter(i => i.name === 'potato')
          let deposited = 0
          for (const it of items) {
            try { await win.deposit(it.type, it.metadata, it.count); deposited += it.count } catch (e) { break }
          }
          win.close()
          logEvent('harvest-potato-rc', `stashed ${deposited} potatoes`)
        } catch (e) {
          logEvent('harvest-potato-rc', `stash failed: ${e.message}`)
        }
      } else {
        logEvent('harvest-potato-rc', 'no reply — keeping potatoes')
        logEvent('harvest-potato-rc', `no reply after 60s, keeping potatoes in inventory`)
      }
    }
  } finally {
    task.end()
    bot.pathfinder.setGoal(null)
    await clearHand()
  }
}

// ── Coffee ──────────────────────────────────────────────────────────────────
// Two rows just west of the potatoes, from the field edge to the water:
// x -289 and -288, z 576–581, plants at y 63 on farmland (water from z 582).
// Harvest like wheat: right-click a ripe plant (stage 7) and it resets to 0.
// Beans (9810) go into the coffee chest beside the field; the seeds (9814)
// are discarded. Some drops land on the ground, so both rows get walked.
// Pathfind won't route into the crop rows (live, 2026-11-08), so the field
// legs are fixed walk_until legs with the yaw set first.
const COFFEE_PLANT_TYPE = 3994
const COFFEE_RIPE_META = 7
const COFFEE_BEAN_TYPE = 9810
const COFFEE_SEED_TYPE = 9814
const COFFEE_ROWS_X = [-289, -288]
const COFFEE_Z = [576, 577, 578, 579, 580, 581]
const COFFEE_Y = 63
const COFFEE_CHEST = { x: -289, y: 63, z: 571 } // single chest (27 slots)
const COFFEE_STAND = { x: -288, y: 63, z: 575 }  // grass at the field's north edge
const COFFEE_DISCARD = { x: -284, y: 63, z: 575 } // potato patch edge, off the coffee path
function coffeeTiles () {
  const out = []
  let loaded = 0
  for (const z of COFFEE_Z) for (const x of COFFEE_ROWS_X) {
    const b = bot.blockAt(new Vec3(x, COFFEE_Y, z))
    if (b) loaded++
    if (b && b.type === COFFEE_PLANT_TYPE) out.push({ x, z, meta: b.metadata })
  }
  const expected = COFFEE_ROWS_X.length * COFFEE_Z.length
  if (loaded === expected) {
    const ripe = out.filter(t => t.meta === COFFEE_RIPE_META).length
    heathRecord('coffee', {
      subject: 'the coffee bushes',
      fact: `${ripe} of ${out.length} bushes ripe${expected - out.length ? `, ${expected - out.length} spots without a bush` : ''}`,
      kind: 'crop',
      at: { x: (COFFEE_ROWS_X[0] + COFFEE_ROWS_X[COFFEE_ROWS_X.length - 1]) / 2, y: COFFEE_Y, z: (COFFEE_Z[0] + COFFEE_Z[COFFEE_Z.length - 1]) / 2 },
    })
  }
  return out
}
function coffeeRipeCount () { return coffeeTiles().filter(t => t.meta === COFFEE_RIPE_META).length }
function packCount (type) {
  return bot.inventory.items().filter(i => i.type === type).reduce((n, i) => n + i.count, 0)
}
async function walkLeg (yaw, axis, target, direction, maxMs = 5000) {
  await bot.look(yaw, 0, true)
  return walkUntilAxis({ axis, target, direction, maxMs, maintainYaw: yaw })
}
// Chest full = no empty slot and no bean stack with room left.
function coffeeChestFull (slots) {
  return slots.every(s => s && !(s.type === COFFEE_BEAN_TYPE && s.count < 64))
}
// Walks to a chest, opens it and closes it again without touching a slot.
// Opening it is what refreshes the heath entry for that chest. Looking takes
// nothing out, so no chat lock: any number of bots may look at once.
async function runLookInChest ({ chest = 'kitchen' } = {}) {
  const which = chest === 'coffee' ? 'coffee' : 'kitchen'
  if (distanceFromHome() > HOME_RADIUS) { say(`I am too far from the ${which} chest to look in it.`); return { ok: false, error: 'too far' } }
  if (which === 'coffee' && (!bot.time?.isDay || isBedtime())) { say('The coffee chest is outside. I will look in the morning.'); return { ok: false, error: 'night' } }
  const task = beginTask('look_in_chest', which, { busyLine: (cur) => `I am busy with ${String(cur).replace(/_/g, ' ')}. I will look after.` })
  if (!task.allowed) return task.busyReply
  try {
    let target
    if (which === 'coffee') {
      if (insideHouse()) await runGoOutside('coffee')
      if (insideHouse()) { say('I could not get outside to the coffee chest.'); return { ok: false, error: 'still inside' } }
      await pathTo({ x: -288, y: 63, z: 573 }, 1, 8000)
      target = COFFEE_CHEST
    } else {
      await ensureInsideHouse()
      await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
      target = KITCHEN_CHEST
    }
    if (task.myGen !== abortGen) return { ok: false, error: 'aborted' }
    const slots = await peekContainer(target, { label: `${which} chest` })
    const used = slots.filter(Boolean).length
    logEvent('heath', `looked in the ${which} chest: ${used} of ${slots.length} slots in use`)
    say(`Looked in the ${which} chest just now. Noted.`)
    return { ok: true, chest: which, used, slots: slots.length }
  } finally {
    task.end()
  }
}

async function runHarvestCoffee ({ user, auto = false } = {}) {
  const task = beginTask('harvest_coffee', null, { busyLine: auto ? null : BUSY_LINE })
  if (!task.allowed) return 'busy'
  const { myGen, startDeaths } = task
  try {
    const t = bot.time || {}
    if (!t.isDay || isBedtime()) {
      await yieldToBedtime(myGen)
      if (deathCount > startDeaths) throw new Error('died during pre-harvest sleep')
    }
    if (insideHouse()) {
      await runGoOutside('coffee')
      if (deathCount > startDeaths) throw new Error('died exiting house')
      if (insideHouse()) { logEvent('coffee', 'still inside after exit attempt — aborting'); return 'failed' }
    }
    // Automatic runs look in the chest first: no harvest when it is full
    // Any time coffee is ripe and the chest is not already full.
    if (auto) {
      await pathTo({ x: -288, y: 63, z: 573 }, 1, 8000)
      const slots = await peekContainer(COFFEE_CHEST, { label: 'coffee chest' })
      if (coffeeChestFull(slots)) {
        logEvent('coffee', 'auto: coffee chest is full, leaving the plants')
        if (!insideHouse()) await runGoInside()
        return 'full'
      }
      checkAbort(myGen)
    }
    if (!await pathToSure(COFFEE_STAND, 0, 1.2, 3, 12000)) {
      logEvent('coffee', `did not reach the coffee field (${posStr(bot.entity.position)})`)
      return 'failed'
    }
    checkAbort(myGen)
    const beansBefore = packCount(COFFEE_BEAN_TYPE)
    const ripeBefore = coffeeRipeCount()
    logEvent('coffee', `start: ${ripeBefore}/${coffeeTiles().length} ripe`)

    let clicked = 0, reset = 0
    const clickRipe = async (zs) => {
      for (const z of zs) for (const x of COFFEE_ROWS_X) {
        const b = bot.blockAt(new Vec3(x, COFFEE_Y, z))
        if (!b || b.type !== COFFEE_PLANT_TYPE || b.metadata !== COFFEE_RIPE_META) continue
        try {
          await bot.activateBlock(b)
          clicked++
          await sleep(250)
          const after = bot.blockAt(new Vec3(x, COFFEE_Y, z))
          if (after && after.type === COFFEE_PLANT_TYPE && after.metadata < COFFEE_RIPE_META) reset++
        } catch (e) { logEvent('coffee', `activate fail ${x},${z}: ${e.message}`) }
      }
    }
    // From the north edge, z 576–579 are in reach; step into the rows for 580–581.
    await clickRipe([576, 577, 578, 579])
    checkAbort(myGen)
    await walkLeg(Math.PI, 'z', 578.3, 'gte', 3000)
    await clickRipe([580, 581])
    checkAbort(myGen)
    if (deathCount > startDeaths) throw new Error('died mid-harvest')

    // Sweep for ground drops: south down the east row to the water's edge,
    // west across, then north up the west side (the walk that collected
    // everything live, 2026-11-08). Water starts at z 582, so stop at 581.4.
    await sleep(500)
    await walkLeg(Math.PI, 'z', 581.4, 'gte', 4000)
    await walkLeg(Math.PI / 2, 'x', -289.3, 'lte', 3000)
    await walkLeg(0, 'z', 576.5, 'lte', 6000)
    checkAbort(myGen)
    if (deathCount > startDeaths) throw new Error('died during sweep')

    const beans = packCount(COFFEE_BEAN_TYPE)
    const seeds = packCount(COFFEE_SEED_TYPE)
    logEvent('coffee', `clicked=${clicked} reset=${reset} beans +${beans - beansBefore} (pack ${beans}) seeds ${seeds}`)

    // Beans into the coffee chest. Shift-click merges onto the stacks already
    // there.
    let stored = 0
    if (beans > 0) {
      await pathTo({ x: -288, y: 63, z: 573 }, 1, 8000)
      stored = await withContainer(COFFEE_CHEST, (win) => quickMoveType(win, COFFEE_BEAN_TYPE), { label: 'coffee chest' })
      logEvent('coffee', `stored ${stored} beans (pack now ${packCount(COFFEE_BEAN_TYPE)})`)
    }

    // Seeds are discarded: throw them at the potato patch edge, off the coffee
    // path, then walk away (the poison-potato pattern).
    if (seeds > 0) {
      await pathTo(COFFEE_DISCARD, 1, 8000)
      for (const it of bot.inventory.items().filter(i => i.type === COFFEE_SEED_TYPE)) {
        try { await bot.tossStack(it); logEvent('coffee', `tossed ${it.count} coffee seeds`) }
        catch (e) { logEvent('coffee', `seed toss fail: ${e.message}`) }
      }
    }
    if (!insideHouse()) {
      await runGoInside()
      if (deathCount > startDeaths) throw new Error('died entering house')
    }
    diaryNote(`harvested the coffee: ${reset} plants, ${stored} beans to the chest`)
    if (user) say(ripeBefore ? `Coffee done. ${reset} plants harvested, ${stored} beans in the chest, ${seeds} seeds discarded.` : 'No coffee was ripe yet.')
    return 'done'
  } finally {
    task.end()
    bot.pathfinder.setGoal(null)
    await clearHand()
  }
}

// Automatic coffee, like food safety: whenever the plants are
// ripe and the chest has room, Roz harvests and stores without being asked. It
// runs in helm mode too, so it also stands
// aside while the operator is moving her (pathfinder or controls active).
const COFFEE_AUTO_MIN_RIPE = 10           // of 12
const COFFEE_AUTO_LAST_TICK = 11000       // no new runs after this time of day
const COFFEE_AUTO_FULL_BACKOFF_MS = 30 * 60_000
const COFFEE_AUTO_FAIL_BACKOFF_MS = 10 * 60_000
let coffeeAutoEnabled = true
let coffeeAutoBusy = false
let coffeeAutoCooldownUntil = 0
let coffeeAutoLast = null
async function tryCoffeeAuto () {
  if (!coffeeAutoEnabled || coffeeAutoBusy) return
  if (taskBusy() || goInsideBusy || autoSleepBusy || penTraversalBusy) return
  if (foodSafetyBusy || restockBusy || beeState.inRound || reinasState.inRound) return
  if (rpsCurrentRival || followTarget) return
  if (!bot.entity || !bot.world || bot.isSleeping || bot.vehicle || bot.currentWindow) return
  if (!bot.time?.isDay || isBedtime()) return
  // runGoOutside refuses after tick 11500 (too late to go out), so stop
  // starting runs well before that: 06:44Z run on 2026-11-08 aborted on it.
  if ((bot.time?.timeOfDay ?? 0) >= COFFEE_AUTO_LAST_TICK) return
  if (Date.now() < coffeeAutoCooldownUntil) return
  if (Date.now() < foodSafetyWindowCooldownUntil) return
  if (bot.pathfinder?.isMoving?.()) return
  const cs = bot.controlState || {}
  if (cs.forward || cs.back || cs.left || cs.right || cs.jump || cs.sneak) return
  if (distanceFromHome() > HOME_RADIUS) return
  const tiles = coffeeTiles()
  if (tiles.length < COFFEE_ROWS_X.length * COFFEE_Z.length) return // not loaded / not all planted
  const ripe = tiles.filter(t => t.meta === COFFEE_RIPE_META).length
  if (ripe < COFFEE_AUTO_MIN_RIPE) return

  // Claim first (.o). Someone else's settled claim means they're on it;
  // a claim still inside its join window means they've only just called it,
  // so we call it too and the two of us play for it.
  let joinedFrom = null
  if (!lockIsFree(coffeeLock)) {
    if (Date.now() - coffeeLock.at >= COFFEE_JOIN_WINDOW_MS) return
    joinedFrom = coffeeLock.holder
  }

  coffeeAutoBusy = true
  try {
    coffeeContest = { rival: joinedFrom }
    coffeeLock.holder = myFireName()
    coffeeLock.at = Date.now()
    chatCore(null, '.o')
    logEvent('coffee-lock', joinedFrom ? `${joinedFrom} just claimed — claiming too` : 'claimed')
    await sleep(COFFEE_CONTEST_MS)
    const rival = coffeeContest.rival
    coffeeContest = null
    if (rival) {
      // Lower name chants (challenger), both meet at the coffee field.
      const outcome = await runRpsMatch(rival, myFireName() < rival.toLowerCase(),
        { stakes: 'coffee', spots: COFFEE_RPS_SPOTS })
      if (outcome !== 'win') {
        if (outcome === 'lose') {
          coffeeLock.holder = rival.toLowerCase() // theirs until their .u
          coffeeLock.at = Date.now()
          coffeeAutoCooldownUntil = Date.now() + COFFEE_LOSE_BACKOFF_MS
        } else {
          // Fizzled or drawn: nobody won, so let go and both try again later
          // (jittered so the retries don't cross again).
          releaseChatLock(coffeeLock)
          coffeeAutoCooldownUntil = Date.now() + COFFEE_AUTO_FAIL_BACKOFF_MS * (0.7 + Math.random() * 0.6)
        }
        coffeeAutoLast = { at: new Date().toISOString(), result: `rps-${outcome || 'failed'}` }
        if (!insideHouse()) await runGoInside().catch(e => logEvent('coffee', `go inside after rps: ${e.message}`))
        return
      }
      coffeeLock.holder = myFireName()
      coffeeLock.at = Date.now()
      await sleep(1500) // let the loser start clearing the field
    }
    logEvent('coffee', `auto: ${coffeeRipeCount()}/${tiles.length} ripe — going out to harvest`)
    const result = await runHarvestCoffee({ auto: true })
    coffeeAutoLast = { at: new Date().toISOString(), result }
    if (result === 'full') coffeeAutoCooldownUntil = Date.now() + COFFEE_AUTO_FULL_BACKOFF_MS
    else if (result !== 'done') coffeeAutoCooldownUntil = Date.now() + COFFEE_AUTO_FAIL_BACKOFF_MS
  } catch (e) {
    coffeeAutoLast = { at: new Date().toISOString(), result: 'error', error: e.message }
    if (e.name !== 'AbortError') logEvent('coffee', `auto run failed: ${e.message}`)
    coffeeAutoCooldownUntil = Date.now() + COFFEE_AUTO_FAIL_BACKOFF_MS
  } finally {
    coffeeAutoBusy = false
    coffeeContest = null
    if (coffeeLock.holder === myFireName()) releaseChatLock(coffeeLock)
  }
}

// ── Egg stash ───────────────────────────────────────────────────────────────
// Eggs get picked up along the walks (the Library road passes the chickens).
// Once the bot is home and idle with a few in the pack, it carries them out to
// the egg chest, the single chest just west of the coffee chest, and comes
// back in. Same gates as the coffee watcher: daytime, idle, near home, and
// not while the operator is moving the bot. No chat lock: storing is
// idempotent, so two bots arriving together just both put theirs in.
const EGG_CHEST = { x: -291, y: 63, z: 571 }
const EGG_STAND = { x: -288, y: 63, z: 573 } // the coffee chest's stand; both chests are in reach from it
const EGG_STASH_MIN = 4                       // fewer than this waits for the next walk
const EGG_STASH_FULL_BACKOFF_MS = 30 * 60_000
const EGG_STASH_FAIL_BACKOFF_MS = 10 * 60_000
let eggStashEnabled = true
let eggStashBusy = false
let eggStashCooldownUntil = 0
let eggStashLast = null
function eggType () { return bot.registry?.itemsByName?.egg?.id ?? 344 }
function eggCount () { return packCount(eggType()) }

// Put every egg in the pack into the egg chest, then go back inside.
// Returns 'done', 'full' (eggs left over), 'none', 'busy' or 'failed'.
async function runStashEggs ({ user = null } = {}) {
  if (eggCount() === 0) {
    if (user) say('I have no eggs to put away.')
    return 'none'
  }
  const task = beginTask('stash_eggs', user, { busyLine: user ? BUSY_LINE : null })
  if (!task.allowed) return 'busy'
  const { myGen, startDeaths } = task
  try {
    if (!bot.time?.isDay || isBedtime()) {
      if (user) say('It is too late to go out. The eggs can wait until morning.')
      return 'failed'
    }
    if (insideHouse()) {
      await runGoOutside('eggs')
      if (deathCount > startDeaths) throw new Error('died exiting house')
      if (insideHouse()) { logEvent('eggs', 'still inside after exit attempt — aborting'); return 'failed' }
    }
    checkAbort(myGen)
    await pathTo(EGG_STAND, 1, 8000)
    checkAbort(myGen)
    const before = eggCount()
    await withContainer(EGG_CHEST, (win) => quickMoveType(win, eggType()), { label: 'egg chest', expect: /chest/ })
    const left = eggCount()
    const stored = before - left
    logEvent('eggs', `stored ${stored} eggs in the egg chest (${left} still in the pack)`)
    checkAbort(myGen)
    if (!insideHouse()) {
      await runGoInside()
      if (deathCount > startDeaths) throw new Error('died entering house')
    }
    if (stored > 0) diaryNote(`put ${stored} eggs in the egg chest`)
    if (user) say(left ? `${stored} eggs in the chest. It is full, so I kept ${left}.` : `${stored} eggs in the chest.`)
    return left > 0 ? 'full' : 'done'
  } finally {
    task.end()
    bot.pathfinder.setGoal(null)
    await clearHand()
  }
}

async function tryStashEggs () {
  if (!eggStashEnabled || eggStashBusy) return
  if (taskBusy() || goInsideBusy || autoSleepBusy || penTraversalBusy || coffeeAutoBusy) return
  if (foodSafetyBusy || restockBusy || beeState.inRound || reinasState.inRound) return
  if (rpsCurrentRival || followTarget) return
  if (!bot.entity || !bot.world || bot.isSleeping || bot.vehicle || bot.currentWindow) return
  if (!bot.time?.isDay || isBedtime()) return
  if ((bot.time?.timeOfDay ?? 0) >= COFFEE_AUTO_LAST_TICK) return // runGoOutside refuses late in the day
  if (Date.now() < eggStashCooldownUntil) return
  if (Date.now() < foodSafetyWindowCooldownUntil) return
  if (bot.pathfinder?.isMoving?.()) return
  const cs = bot.controlState || {}
  if (cs.forward || cs.back || cs.left || cs.right || cs.jump || cs.sneak) return
  if (distanceFromHome() > HOME_RADIUS) return
  if (eggCount() < EGG_STASH_MIN) return

  eggStashBusy = true
  try {
    logEvent('eggs', `auto: ${eggCount()} eggs in the pack — taking them to the egg chest`)
    const result = await runStashEggs()
    eggStashLast = { at: new Date().toISOString(), result }
    if (result === 'full') eggStashCooldownUntil = Date.now() + EGG_STASH_FULL_BACKOFF_MS
    else if (result !== 'done') eggStashCooldownUntil = Date.now() + EGG_STASH_FAIL_BACKOFF_MS
  } catch (e) {
    eggStashLast = { at: new Date().toISOString(), result: 'error', error: e.message }
    if (e.name !== 'AbortError') logEvent('eggs', `auto run failed: ${e.message}`)
    eggStashCooldownUntil = Date.now() + EGG_STASH_FAIL_BACKOFF_MS
  } finally {
    eggStashBusy = false
  }
}

// ── Library wander ──────────────────────────────────────────────────────────
// A morning outing to the Library: in by the east door, gaze at the fire,
// up the stairs to look at the books, back down and out the same door, home.
// Every leg is a pathfind between known points or an axis walk on a known
// line; see journal/places/library.md (East entrance, The fireplace).
// The Library is outside HOME_RADIUS, so the routine never relies on
// runGoInside or a bedtime yield from there: it carries its own clock and
// turns for home early instead.
const LIBRARY_FIELD_CORNER = { x: -290, y: 64, z: 548 }  // wheat field NW corner, inside HOME_RADIUS
const LIBRARY_EAST_GRAVEL = { x: -330, y: 65, z: 503 }   // gravel east of the patio
const LIBRARY_EAST_INSIDE = { x: -336, y: 65, z: 501 }   // concrete just inside the east door
const LIBRARY_FIRE_SPOT = { x: -354, y: 65, z: 506 }     // in front of the hearth
const LIBRARY_FIRE_LOOK = { yaw: 2.82, pitch: -0.15 }
const LIBRARY_STAIRS_FOOT = { x: -355, y: 66, z: 498 }   // living rock beside the stairs
const LIBRARY_BOOKS_SPOT = { x: -344, y: 70, z: 500 }    // aisle between the upstairs shelves
const LIBRARY_BOOKS_LOOK = { yaw: -Math.PI / 2, pitch: 0.1 }
const LIBRARY_LANDING = { x: -348, y: 70, z: 497 }       // top of the stairs
const LIBRARY_DOOR_Z = 501.5                             // the east door's centre line
const LIBRARY_DWELL_MS = 30_000                          // per stop: fire, books
const LIBRARY_AUTO_FIRST_TICK = 1000                     // morning window for automatic starts
const LIBRARY_AUTO_LAST_TICK = 4000
const LIBRARY_SKIP_STOPS_TICK = 8000                     // past this, no more stops: straight home
let libraryWanderAuto = true
let libraryWanderLastDay = null
let libraryWanderLast = null

// Lift the bot onto the top face of the block at its feet when it has sunk
// into it by no more than maxDepth (a floor that read as air while she stood on it).
function unembedFeet (maxDepth = 0.3) {
  const p = bot.entity.position
  const b = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)))
  if (!b || !b.shapes || !b.shapes.length) return { ok: false, error: 'no solid block at feet', y: p.y }
  const top = b.position.y + Math.max(...b.shapes.map(s => s[4]))
  const depth = top - p.y
  if (depth <= 0) return { ok: true, moved: false, y: +p.y.toFixed(3), top }
  if (depth > maxDepth) return { ok: false, error: 'sunk too deep', depth: +depth.toFixed(3), top }
  p.y = top
  bot.entity.velocity.y = 0
  bot.entity.onGround = true
  return { ok: true, moved: true, depth: +depth.toFixed(3), y: top, type: b.type }
}

// Inside the Library's walls, by position. The east door cell (x -333) and
// the patio beyond it are outside; upstairs is the second floor (y 69 up).
function libraryContainsXZ (x, z) {
  return x > -361.5 && x < -333.2 && z > 484.5 && z < 510.5
}
function insideLibrary () {
  const p = bot.entity?.position
  return !!p && libraryContainsXZ(p.x, p.z) && p.y > 64 && p.y < 82
}
function libraryUpstairs () { return insideLibrary() && bot.entity.position.y >= 69 }

// Movement helpers shared by the wander and the walk home. Each one checks
// for a stop or a death after it moves, and throws when a leg falls short.
function libraryMoves (task) {
  const step = (what) => {
    checkAbort(task.myGen)
    if (task.died()) throw new Error(`died ${what}`)
  }
  // An axis walk that must arrive; a short one is a wall or a wrong line.
  const leg = async (yaw, axis, target, direction, maxMs, what) => {
    const r = await walkLeg(yaw, axis, target, direction, maxMs)
    step(what)
    if (!r.reached) throw new Error(`${what}: stopped at ${posStr(bot.entity.position)}`)
  }
  const reach = async (pt, range, tol, what, waitMs = 15000) => {
    const ok = await pathToSure(pt, range, tol, 3, waitMs)
    step(what)
    if (!ok) throw new Error(`${what}: did not reach ${pt.x},${pt.y},${pt.z} (at ${posStr(bot.entity.position)})`)
  }
  // Stand still until the body has stopped sliding. A walk's momentum
  // carries on into the next leg sideways after a turn.
  const settle = async (maxMs = 800) => {
    const until = Date.now() + maxMs
    while (Date.now() < until) {
      const v = bot.entity?.velocity
      if (!v || Math.hypot(v.x, v.z) < 0.003) break
      await sleep(50)
    }
  }
  // A leg through the pinch by the fire-escape ladder: from a standstill, at
  // sneak speed, aimed LIBRARY_PINCH_LEAD short of the line so the slide
  // after the keys let go ends on it, then still again before the next
  // turn. Sneak comes off the moment the leg arrives: in the ladder cell a
  // sneaking body is held off the floor and slides on with almost no
  // friction, where a standing one stops within a tenth of a block.
  const pinchLeg = async (yaw, axis, line, direction, maxMs, what) => {
    await settle()
    const target = direction === 'gte' ? line - LIBRARY_PINCH_LEAD : line + LIBRARY_PINCH_LEAD
    bot.setControlState('sneak', true)
    try { await leg(yaw, axis, target, direction, maxMs, what) } finally { bot.setControlState('sneak', false) }
    await settle()
  }
  // Step north or south onto the east door's centre line; a body off it
  // catches its shoulder on the wall beside the doorway.
  const centreOnDoor = async () => {
    const z = bot.entity.position.z
    if (Math.abs(z - LIBRARY_DOOR_Z) <= 0.15) return
    if (z < LIBRARY_DOOR_Z) await leg(Math.PI, 'z', LIBRARY_DOOR_Z, 'gte', 1500, 'centring on the east door')
    else await leg(0, 'z', LIBRARY_DOOR_Z, 'lte', 1500, 'centring on the east door')
  }
  return { step, leg, pinchLeg, reach, centreOnDoor }
}

// From anywhere upstairs: to the landing, down the flight on its centre
// line, then south off the stairs' foot to the fireplace spot. South first:
// a straight path from the stairs' foot to the door snags on the bottom step.
async function libraryComeDown (m) {
  const what = 'coming down the stairs'
  await m.reach(LIBRARY_LANDING, 0, 1.0, what, 10000)
  if (bot.entity.position.z > 497.1) await m.leg(0, 'z', 497.05, 'lte', 1500, what)
  await m.leg(Math.PI / 2, 'x', -349.5, 'lte', 3000, what)
  await m.leg(Math.PI / 2, 'x', -355.3, 'lte', 5000, what)
  if (bot.entity.position.y > 67) throw new Error(`${what}: still on the stairs (y ${bot.entity.position.y.toFixed(2)})`)
  await m.leg(Math.PI, 'z', 499.6, 'gte', 3000, what)
  await m.reach(LIBRARY_FIRE_SPOT, 0, 1.0, what)
}

// From the fireplace spot (or anywhere the pathfinder can reach the door
// from): out by the east door and back to the farmhouse.
async function libraryLeaveAndGoHome (m) {
  await libraryGoOutEastDoor(m)
  await libraryWalkHome(m)
}

// The patio pinch. The patio is the x -332 column: the railing (4029) runs
// along its east side at z 500–502, and the fire-escape ladder hangs in the
// (-332, 503) cell, its face at x -331.81, with a gravel block behind it at
// (-332, 65, 504). A body whose feet are in the ladder cell climbs the
// moment it touches any wall. The railing lets a body lean 0.3 into its
// column without a server correction; the ladder lets it touch nothing. So
// the line through is x -331.3 (0.2 clear of the ladder face) and z 503.3
// (clear of the railing's end, 0.4 short of the gravel), each pinch leg
// starting and ending at a standstill (libraryMoves pinchLeg).
const LIBRARY_PINCH_X = -331.3
const LIBRARY_PINCH_Z = 503.3
const LIBRARY_PINCH_LEAD = 0.1

// Out by the east door onto the gravel east of the patio.
async function libraryGoOutEastDoor (m) {
  const what = 'going out by the east door'
  await m.reach(LIBRARY_EAST_INSIDE, 0, 1.0, what)
  await m.centreOnDoor()
  await m.leg(-Math.PI / 2, 'x', -332.5, 'gte', 4000, what)
  await m.pinchLeg(-Math.PI / 2, 'x', LIBRARY_PINCH_X, 'gte', 3000, what)
  await m.pinchLeg(Math.PI, 'z', LIBRARY_PINCH_Z, 'gte', 4000, what)
  await m.leg(-Math.PI / 2, 'x', -329.5, 'gte', 3000, what)
}

// From the gravel outside the east door back into the farmhouse.
async function libraryWalkHome (m) {
  const what = 'walking home'
  await m.reach(LIBRARY_FIELD_CORNER, 1, 2.0, what, 20000)
  await runGoInside()
  m.step(what)
}

// From anywhere inside the Library to the gravel outside the east door:
// down the stairs if upstairs, else off the stairs' foot to the fireplace,
// then out by the door.
async function libraryWalkOut (m) {
  if (libraryUpstairs()) {
    await libraryComeDown(m)
  } else {
    const p = bot.entity.position
    // Beside the stairs' foot: step south off it before pathing east.
    if (p.x <= -352.5 && p.z < 499.6) await m.leg(Math.PI, 'z', 499.6, 'gte', 3000, 'stepping south of the stairs')
    await m.reach(LIBRARY_FIRE_SPOT, 0, 1.0, 'walking to the fireplace')
  }
  await libraryGoOutEastDoor(m)
}

// Library exit-first rule, called by pathTo: the pathfinder cannot find its
// own way out of the Library, so any walk from inside to a target outside
// leaves by the east door first. Runs inside whatever task called pathTo,
// sharing its stop generation; a failed leg throws, so the caller fails
// loudly instead of searching for a field from indoors.
let libraryTraversalBusy = false
async function libraryExitFirst () {
  const startDeaths = deathCount
  const m = libraryMoves({ myGen: abortGen, died: () => deathCount > startDeaths })
  logEvent('library-wander', `exit-first: leaving the Library before a walk outside (from ${posStr(bot.entity.position)})`)
  await libraryWalkOut(m)
}

async function runLibraryWander ({ user = null, auto = false } = {}) {
  const task = beginTask('library_wander', auto ? 'morning' : user, { busyLine: auto ? null : BUSY_LINE })
  if (!task.allowed) return { ok: false, ...task.busyReply }
  const m = libraryMoves(task)
  const { leg, reach } = m
  const log = (msg) => logEvent('library-wander', msg)
  const tod = () => bot.time?.timeOfDay ?? 0
  const dwell = async (look, what) => {
    await bot.look(look.yaw, look.pitch, true)
    log(`${what} (tick ${tod()})`)
    const until = Date.now() + LIBRARY_DWELL_MS
    while (Date.now() < until) { await sleep(1000); m.step(what) }
  }
  const late = () => tod() >= LIBRARY_SKIP_STOPS_TICK || isBedtime()
  let stage = 'leaving home'
  try {
    if (!bot.time?.isDay || isBedtime()) { log('not daytime — not going'); return { ok: false, error: 'not daytime' } }
    log(`start (tick ${tod()}, ${auto ? 'auto' : `asked by ${user || 'ctl'}`})`)
    const announced = auto && brainMode !== 'helm' && banalPlatitudesOk()
    if (announced) say('Going to the Library for a while. Back before dark.')
    if (insideHouse()) {
      // The departure line above already said where it is going.
      await runGoOutside('the Library', { quiet: announced })
      m.step(stage)
      if (insideHouse()) throw new Error('still inside the house after the exit attempt')
    }

    stage = 'walking to the Library'
    await reach(LIBRARY_FIELD_CORNER, 1, 2.0, stage)
    await reach(LIBRARY_EAST_GRAVEL, 0, 1.0, stage, 20000)

    // East door in, through the patio pinch (see LIBRARY_PINCH_X): walk up
    // to the ladder cell's edge, then step onto the pinch line and north
    // past the ladder.
    stage = 'going in by the east door'
    const gz = bot.entity.position.z
    if (gz > LIBRARY_PINCH_Z + 0.25) await m.pinchLeg(0, 'z', LIBRARY_PINCH_Z + 0.1, 'lte', 2000, stage)
    else if (gz < LIBRARY_PINCH_Z) await m.pinchLeg(Math.PI, 'z', LIBRARY_PINCH_Z + 0.1, 'gte', 2000, stage)
    await leg(Math.PI / 2, 'x', -330.3, 'lte', 4000, stage)
    await m.pinchLeg(Math.PI / 2, 'x', LIBRARY_PINCH_X, 'lte', 3000, stage)
    await m.pinchLeg(0, 'z', LIBRARY_DOOR_Z, 'lte', 4000, stage)
    await m.centreOnDoor()
    await leg(Math.PI / 2, 'x', -335.5, 'lte', 4000, stage)

    stage = 'walking to the fireplace'
    await reach(LIBRARY_FIRE_SPOT, 0, 1.0, stage)
    if (!late()) await dwell(LIBRARY_FIRE_LOOK, 'gazing at the fire')

    if (!late()) {
      // The proven climb: sneak onto the stairs' centre line at the foot,
      // then face east and hold jump up the vanilla flight.
      stage = 'climbing the stairs'
      await reach(LIBRARY_STAIRS_FOOT, 1, 1.6, stage, 10000)
      bot.setControlState('sneak', true)
      try {
        await leg(0, 'z', 497.1, 'lte', 5000, stage)
        await leg(Math.PI / 2, 'x', -355.0, 'lte', 3000, stage)
      } finally { bot.setControlState('sneak', false) }
      bot.setControlState('jump', true)
      try {
        await leg(-Math.PI / 2, 'x', -349.5, 'gte', 6000, stage)
      } finally { bot.setControlState('jump', false) }
      await sleep(400)
      unembedFeet()
      if (bot.entity.position.y < 69.5) throw new Error(`${stage}: not on the landing (y ${bot.entity.position.y.toFixed(2)})`)

      stage = 'walking to the books'
      await reach(LIBRARY_BOOKS_SPOT, 1, 1.6, stage, 10000)
      if (!late()) await dwell(LIBRARY_BOOKS_LOOK, 'looking at the books')

      stage = 'coming down the stairs'
      await libraryComeDown(m)
    } else {
      log(`late (tick ${tod()}) — skipping the upstairs`)
    }

    stage = 'going home'
    await libraryLeaveAndGoHome(m)
    log(`home (tick ${tod()})`)
    libraryWanderLast = { at: new Date().toISOString(), result: 'done' }
    return { ok: true }
  } catch (e) {
    const aborted = e.name === 'AbortError'
    libraryWanderLast = { at: new Date().toISOString(), result: aborted ? 'stopped' : 'failed', stage, error: aborted ? null : e.message }
    if (!aborted) log(`failed ${stage}: ${e.message}`)
    // Outside the walls and not stopped: the way home is open ground.
    // Inside, the walk-home watcher picks it up (tryLibraryReturn).
    if (!aborted && !insideLibrary() && !task.died() && distanceFromHome() > HOME_RADIUS) {
      try {
        if (await pathToSure(LIBRARY_FIELD_CORNER, 1, 2.0, 3, 20000)) await runGoInside()
      } catch (e2) { log(`walk home after failure: ${e2.message}`) }
    }
    return { ok: false, error: e.message, stage }
  } finally {
    bot.setControlState('sneak', false)
    bot.setControlState('jump', false)
    task.end()
  }
}

// Walk home from wherever she stands inside the Library: down the stairs if
// she is upstairs, off the stairs' foot to the south, then out by the east
// door. For a bot that finds itself there with no trip running (a restart
// mid-wander, a failed leg, being led there).
let libraryReturnCooldownUntil = 0
let libraryReturnLast = null
async function runLibraryReturn ({ user = null, auto = false } = {}) {
  if (!insideLibrary()) return { ok: false, error: 'not in the Library' }
  const task = beginTask('library_return', auto ? 'found herself in the Library' : user, { busyLine: auto ? null : BUSY_LINE })
  if (!task.allowed) return { ok: false, ...task.busyReply }
  const m = libraryMoves(task)
  const log = (msg) => logEvent('library-wander', msg)
  const p = bot.entity.position
  log(`walk home: start at ${posStr(p)} (${libraryUpstairs() ? 'upstairs' : 'ground floor'}, tick ${bot.time?.timeOfDay}, ${auto ? 'auto' : `asked by ${user || 'ctl'}`})`)
  try {
    libraryTraversalBusy = true
    try { await libraryWalkOut(m) } finally { libraryTraversalBusy = false }
    await libraryWalkHome(m)
    log(`walk home: home (tick ${bot.time?.timeOfDay})`)
    libraryReturnLast = { at: new Date().toISOString(), result: 'done' }
    return { ok: true }
  } catch (e) {
    const aborted = e.name === 'AbortError'
    libraryReturnLast = { at: new Date().toISOString(), result: aborted ? 'stopped' : 'failed', error: aborted ? null : e.message }
    if (!aborted) {
      libraryReturnCooldownUntil = Date.now() + 10 * 60_000
      log(`walk home failed: ${e.message}${insideLibrary() ? ' — still inside the Library, needs a hand' : ''}`)
    }
    return { ok: false, error: e.message }
  } finally {
    task.end()
  }
}

// Once a game day, in the morning, when she is home and free. Not in helm
// mode: there the operator decides when she leaves the house.
async function tryLibraryWander () {
  if (!libraryWanderAuto || brainMode === 'helm') return
  if (!idleWanderEnabled || sustainState.active) return
  if (taskBusy() || goInsideBusy || autoSleepBusy || penTraversalBusy || coffeeAutoBusy) return
  if (foodSafetyBusy || restockBusy || beeState.inRound || reinasState.inRound) return
  if (rpsCurrentRival || followTarget || storyTimeActive) return
  if (botcastLive() || botcastBooking) return // due on the show
  if (!bot.entity || !bot.world || bot.isSleeping || bot.vehicle || bot.currentWindow) return
  const t = bot.time
  if (!t?.isDay || t.thunder) return
  if (t.timeOfDay < LIBRARY_AUTO_FIRST_TICK || t.timeOfDay >= LIBRARY_AUTO_LAST_TICK) return
  if (libraryWanderLastDay === t.day) return
  if (bot.pathfinder?.isMoving?.()) return
  if (distanceFromHome() > HOME_RADIUS) return
  libraryWanderLastDay = t.day
  await runLibraryWander({ auto: true })
}

// Inside the Library with nothing running, by day: walk home. Runs on fire
// duty too (the duty loop waits while this task is active). Not in helm
// mode, and not while someone is leading her (follow).
async function tryLibraryReturn () {
  if (brainMode === 'helm' || !insideLibrary()) return
  if (botcastBooking || (botcastLive() && botcast.me)) return // due at the studio, not at home
  if (taskBusy() || goInsideBusy || autoSleepBusy || penTraversalBusy || coffeeAutoBusy) return
  if (foodSafetyBusy || restockBusy || beeState.inRound || reinasState.inRound) return
  if (rpsCurrentRival || followTarget || storyTimeActive) return
  if (!bot.entity || !bot.world || bot.isSleeping || bot.vehicle || bot.currentWindow) return
  if (!bot.time?.isDay || (bot.time.timeOfDay ?? 0) >= 11500) return
  if (Date.now() < libraryReturnCooldownUntil) return
  if (bot.pathfinder?.isMoving?.()) return
  await runLibraryReturn({ auto: true })
}

// Bake any raw potatoes in inventory using the kitchen furnace.
// Assumes the user keeps fuel (charcoal) topped up in the furnace's fuel
// slot — we don't add fuel. Smelts in batches: put all potatoes in, wait
// for the output to populate, take it out, deposit extras to the kitchen
// chest (keeping up to 8 baked potatoes on hand for auto-eat).
async function runBakePotatoes ({ user } = {}) {
  const task = beginTask('bake_potatoes', null, { busyLine: BUSY_LINE })
  if (!task.allowed) return
  try {
    // Must be inside to reach the furnace.
    if (!insideHouse()) {
      await runGoInside()
      if (deathCount > 0) { /* just log, don't abort on pre-existing deaths */ }
    }

    // Pull any raw potatoes out of the kitchen chest first. The user keeps
    // raw potatoes in the chest after harvest (per the deposit step in
    // runHarvestPotatoesRightClick), so "bake the potatoes" means
    // chest → furnace, not just inventory → furnace.
    let withdrawn = 0
    try {
      await ensureInsideHouse()
      await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 8000)
      const chestBlock = blockAtPos(KITCHEN_CHEST)
      if (chestBlock) {
        const win = await bot.openContainer(chestBlock)
        try {
          // Find every potato stack in the chest portion of the window.
          // The chest portion is win.slots[0..containerSize-1].
          const containerSize = win.slots.length - 36
          const potatoSlots = []
          for (let s = 0; s < containerSize; s++) {
            const it = win.slots[s]
            if (it && it.name === 'potato') potatoSlots.push(s)
          }
          for (const s of potatoSlots) {
            const it = win.slots[s]
            if (!it) continue
            try {
              await win.withdraw(it.type, it.metadata, it.count)
              withdrawn += it.count
            } catch (e) {
              logEvent('bake-potato', `withdraw fail slot ${s}: ${e.message}`)
              break
            }
          }
        } finally { win.close() }
      }
    } catch (e) {
      logEvent('bake-potato', `chest-withdraw skip: ${e.message}`)
    }

    const potatoItems = bot.inventory.items().filter(i => i.name === 'potato')
    const raw = potatoItems.reduce((s, i) => s + i.count, 0)
    if (raw === 0) {
      logEvent('bake-potato', 'no raw potatoes to bake')
      return
    }
    if (withdrawn > 0) {
      logEvent('bake-potato', `pulled ${withdrawn} from chest, baking ${raw}`)
    } else {
      logEvent('bake-potato', `baking ${raw}`)
    }
    logEvent('bake-potato', `start raw=${raw} withdrawn=${withdrawn}`)

    // Move within reach of the furnace (~4 blocks).
    bot.pathfinder.setGoal(new goals.GoalNear(
      HARVEST_WAYPOINTS.furnace.x, HARVEST_WAYPOINTS.furnace.y, HARVEST_WAYPOINTS.furnace.z, 2,
    ))
    for (let i = 0; i < 16; i++) {
      await sleep(500)
      if (!bot.pathfinder.isMoving()) break
    }

    const furnaceBlock = blockAtPos(HARVEST_WAYPOINTS.furnace)
    if (!furnaceBlock) throw new Error('furnace block not loaded')

    // Put all raw potatoes into the input slot.
    let put = 0
    {
      const f = await bot.openFurnace(furnaceBlock)
      try {
        const fuel = f.fuelItem()
        if (!fuel || fuel.count < 1) {
          // Let the smelt begin anyway — user may have wood queued via the mod —
          // but warn in chat so they know to refill if nothing bakes.
          logEvent('bake-potato', 'furnace low on fuel — baking anyway')
        }
        // `bot.inventory.items()` is stable across furnace open.
        const toSmelt = bot.inventory.items().filter(i => i.name === 'potato')
        for (const it of toSmelt) {
          try {
            await f.putInput(it.type, null, it.count)
            put += it.count
          } catch (e) {
            logEvent('bake-potato', `putInput fail for ${it.count}: ${e.message}`)
            break
          }
        }
      } finally {
        f.close()
      }
    }
    if (put === 0) throw new Error('could not put potatoes in furnace')
    logEvent('bake-potato', `put=${put}`)

    // Potato smelt ≈ 10s each on this server. Don't block on it — the furnace
    // cooks on its own whether the bot stays or not. Record when the batch will
    // be done and walk away; the collect watcher (tryCollectBake) picks it up
    // later when the bot is free. This frees the bot to harvest wheat or idle
    // during a long bake instead of standing at the furnace for ~13 min.
    const SECS_PER_ITEM = 10
    const BUFFER_SECS = 8
    pendingBake.active = true
    pendingBake.doneAt = Date.now() + (put * SECS_PER_ITEM + BUFFER_SECS) * 1000
    const waitMin = ((pendingBake.doneAt - Date.now()) / 60000).toFixed(1)
    logEvent('bake-potato', `${put} potatoes baking (~${waitMin} min)`)
    logEvent('bake-potato', `started put=${put} doneAt=+${waitMin}min (non-blocking — collect later)`)
  } catch (e) {
    logEvent('bake-potato-error', e.message)
    logEvent('bake-potato', `aborted: ${e.message}`)
  } finally {
    task.end()
    bot.pathfinder.setGoal(null)
  }
}

// ── Food safety: keep the bots stocked with baked potatoes ──────────────────
// If the baked-potato supply drops below foodSafetyMin and the bot is idle,
// safe, and it's daytime, autonomously harvest the potato patch and bake the
// crop — keeping the baked output on hand (it's food, never stashed). Runs as a
// background watcher off the same 5s timer as auto-sleep; toggle via auto_food.
// The harvest and bake are the usual one-at-a-time, bedtime-aware tasks, so this
// composes with "keep the fire going" through the task system: the food run
// yields to an active wheat harvest (taskBusy), and the sustain loop pauses
// while a food run is in progress (foodSafetyBusy).
let foodSafetyEnabled = true
let foodSafetyBusy = false
let foodSafetyMin = 32
let foodSafetyWindowCooldownUntil = 0
// Set cooldown on ANY window open — not just when a window happens to be open at poll time.
bot.on('windowOpen', () => { foodSafetyWindowCooldownUntil = Date.now() + 30000 })

// A bake-in-progress the bot will return to collect once it's done. Baking is
// non-blocking (see runBakePotatoes): the furnace cooks on its own, the bot
// walks away, and tryCollectBake picks the batch up later when it's free —
// after any active wheat harvest + deposit, per the "keep the fire going" flow.
// Boot default is inactive — a fresh process shouldn't pay a furnace visit on
// every restart (that was constant `collect_potatoes` noise in the logs).
// Recovery after a restart with a loaded furnace: ctl `collect_bake`.
const pendingBake = { active: false, doneAt: 0 }
let pendingBakeBusy = false

async function countBakedInChest () {
  try {
    await ensureInsideHouse()
    await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 8000)
    const chestBlock = blockAtPos(KITCHEN_CHEST)
    if (!chestBlock) return 0
    const win = await bot.openContainer(chestBlock)
    try {
      const containerSize = win.slots.length - 36
      let count = 0
      for (let s = 0; s < containerSize; s++) {
        const it = win.slots[s]
        if (it && it.name === 'baked_potato') count += it.count
      }
      return count
    } finally { win.close() }
  } catch (e) {
    logEvent('sustain', `countBakedInChest failed: ${e.message}`)
    return -1
  }
}

async function runBakePotatoesSustain (count) {
  if (count <= 0) return 0
  try {
    await ensureInsideHouse()
    await pathTo(HARVEST_WAYPOINTS.furnace, 2, 8000)
    const furnaceBlock = blockAtPos(HARVEST_WAYPOINTS.furnace)
    if (!furnaceBlock) { logEvent('sustain-bake', 'furnace not loaded'); return 0 }

    const f = await bot.openFurnace(furnaceBlock)
    let put = 0
    try {
      const toSmelt = bot.inventory.items().filter(i => i.name === 'potato')
      let remaining = count
      for (const it of toSmelt) {
        if (remaining <= 0) break
        const batch = Math.min(it.count, remaining)
        try {
          await f.putInput(it.type, null, batch)
          put += batch
          remaining -= batch
        } catch (e) {
          logEvent('sustain-bake', `putInput fail: ${e.message}`)
          break
        }
      }
    } finally { f.close() }

    if (put > 0) {
      pendingBake.active = true
      pendingBake.doneAt = Date.now() + (put * 10 + 8) * 1000
      logEvent('sustain-bake', `loaded ${put} raw potatoes into furnace (~${((put * 10 + 8) / 60).toFixed(1)} min)`)
    }
    return put
  } catch (e) {
    logEvent('sustain-bake', `runBakePotatoesSustain failed: ${e.message}`)
    return 0
  }
}

const FOOD_SAFETY_LINES = [
  { text: 'Running low on baked potatoes — heading out to restock the larder.', weight: (s) => s.patience + s.focus },
  { text: 'Food stores are thin. Time to dig potatoes and fire up the furnace.', weight: (s) => s.focus + 5 },
  { text: "Pantry's getting light. I'll harvest and bake a fresh batch.",        weight: (s) => s.charm + s.patience },
  { text: 'Better keep us fed — off to the potato patch.',                       weight: (s) => s.curiosity + s.charm },
]

function countBakedPotatoes () {
  return bot.inventory.items().filter(i => i.name === 'baked_potato').reduce((s, i) => s + i.count, 0)
}

async function tryFoodSafety () {
  if (!foodSafetyEnabled || foodSafetyBusy || restockBusy) return
  if (taskBusy() || goInsideBusy || autoSleepBusy || penTraversalBusy) return
  if (!bot.entity || bot.isSleeping) return
  // Never from a boat: on 2026-09-30 it dismounted Roz mid-river to walk to the
  // kitchen chest. Hunger can wait until she lands.
  if (bot.vehicle) return
  if (bot.currentWindow) { foodSafetyWindowCooldownUntil = Date.now() + 30000; return }
  if (Date.now() < foodSafetyWindowCooldownUntil) return
  if (bot.health == null) return
  if ((bot.food ?? 20) >= 20) return

  foodSafetyBusy = true
  try {
    logEvent('food-safety', `HP=${bot.health} food=${bot.food} — checking recovery options`)

    // Step 1: Try eating food already in inventory before traversing anywhere.
    if (bot.food < 20) {
      let ate = false
      for (let i = 0; i < 4 && bot.food < 20; i++) {
        try { await eatSomething(); ate = true; await sleep(500) } catch (_) { break }
      }
      if (ate) {
        logEvent('food-safety', `ate from inventory: HP=${bot.health} food=${bot.food}`)
        return
      }
    }

    // Step 2: If food bar is full but HP is low, this is environmental damage
    // (suffocation, fall, cactus), not starvation. Stay put and let regen work.
    if (bot.food >= 20) {
      logEvent('food-safety', `HP=${bot.health} but food=${bot.food} (not starving) — staying put, regen will heal`)
      return
    }

    // Step 3: No food in inventory. Go to kitchen chest — baked potatoes first,
    // bread only in an emergency (no potatoes AND health not full).
    // Mid-match/mid-follow the bot holds its spot (eating from inventory above
    // is fine; walking off to the chest is not) — defer and retry shortly.
    if (rpsCurrentRival || followTarget) {
      logEvent('food-safety', 'hungry but mid-match/follow — deferring chest run 30s')
      foodSafetyWindowCooldownUntil = Date.now() + 30_000
      return
    }
    if (inPen() && bot.health <= 6) {
      logEvent('food-safety', `HP=${bot.health} in pen — too risky to traverse, waiting`)
      foodSafetyWindowCooldownUntil = Date.now() + 60_000
      return
    }
    // In the studio building the kitchen is floor two: the fridge, not the farm.
    if (officeZone()) {
      logEvent('food-safety', 'no food in the pack, in the studio building — fetching from the fridge on floor two')
      const r = await runStudioFridge({ user: 'food-safety' })
      if (!r.ok) {
        logEvent('food-safety', `studio fridge run failed: ${r.error}`)
        foodSafetyWindowCooldownUntil = Date.now() + 120_000
      } else {
        foodSafetyWindowCooldownUntil = 0
      }
      return
    }
    if (distanceFromHome() > HOME_RADIUS) {
      logEvent('food-safety', `${distanceFromHome().toFixed(0)}b from home — too far for kitchen run, backing off 5 min`)
      foodSafetyWindowCooldownUntil = Date.now() + 300_000
      return
    }

    logEvent('food-safety', `no food in inventory, heading to kitchen chest`)
    await ensureInsideHouse()
    await pathTo(HARVEST_WAYPOINTS.kitchen_chest, 2, 8000)
    const win = await openChest()
    let pulled = 0
    let pulledName = ''
    let chestFood = 0
    let withdrawError = null
    try {
      const containerSize = win.slots.length - 36
      for (let s = 0; s < containerSize; s++) {
        const it = win.slots[s]
        if (it && (it.name === 'baked_potato' || it.name === 'bread')) chestFood += it.count
      }
      for (let s = 0; s < containerSize && pulled < 32; s++) {
        const it = win.slots[s]
        if (it && it.name === 'baked_potato' && it.count > 0) {
          const take = Math.min(it.count, 32 - pulled)
          try { await win.withdraw(it.type, it.metadata, take); pulled += take; pulledName = 'baked_potato' } catch (e) { withdrawError = e; break }
        }
      }
      if (pulled === 0 && bot.health < 20 && !withdrawError) {
        for (let s = 0; s < containerSize && pulled < 16; s++) {
          const it = win.slots[s]
          if (it && it.name === 'bread' && it.count > 0) {
            const take = Math.min(it.count, 16 - pulled)
            try { await win.withdraw(it.type, it.metadata, take); pulled += take; pulledName = 'bread' } catch (e) { withdrawError = e; break }
          }
        }
      }
    } finally { win.close() }
    if (pulled === 0) {
      // mineflayer's withdraw throws when the pack has no empty slot, even
      // with food sitting in the chest: report that instead of an empty chest.
      if (withdrawError) {
        const full = bot.inventory.emptySlotCount() === 0
        logEvent('food-safety', `chest has ${chestFood} food but the withdraw failed${full ? ' (pack is full)' : ''}: ${withdrawError.message} — trying field harvest`)
      } else {
        logEvent('food-safety', `no food taken from chest (${chestFood} food seen) — trying field harvest`)
      }
      await tryFoodSafetyFieldHarvest()
      return
    }
    logEvent('food-safety', `withdrew ${pulled} ${pulledName}, eating`)
    foodSafetyWindowCooldownUntil = 0
    for (let i = 0; i < 4 && bot.food < 20; i++) {
      try { await eatSomething(); await sleep(500) } catch (_) { break }
    }
    logEvent('food-safety', `after eating: HP=${bot.health} food=${bot.food}`)
  } catch (e) {
    if (e.name !== 'AbortError') logEvent('food-safety', `error: ${e.message}`)
  } finally {
    foodSafetyBusy = false
  }
}

async function tryFoodSafetyFieldHarvest () {
  if (isBedtime() || !(bot.time?.isDay)) {
    logEvent('food-safety', 'field harvest skipped — not daytime')
    foodSafetyWindowCooldownUntil = Date.now() + 60_000
    return
  }

  logEvent('food-safety', 'no food in chest — heading to potato field')

  try {
    await runHarvestPotatoesRightClick({ user: 'food-safety', then: 'bake', maxTiles: 42 })
  } catch (e) {
    logEvent('food-safety', `field harvest failed: ${e.message}`)
    foodSafetyWindowCooldownUntil = Date.now() + 120_000
    return
  }

  if (countOnHand('potato') > 0 && bot.food < 20) {
    logEvent('food-safety', `eating raw potatoes (${countOnHand('potato')} on hand, food=${bot.food})`)
    for (let i = 0; i < 20 && bot.food < 20; i++) {
      const item = bot.inventory.items().find(it => it.name === 'potato')
      if (!item) break
      try {
        await bot.equip(item, 'hand')
        bot.activateItem()
        await sleep(1800)
        try { bot.deactivateItem() } catch (_) {}
      } catch (_) { break }
    }
    await clearHand().catch(() => {})
    logEvent('food-safety', `after eating raw: food=${bot.food}, remaining=${countOnHand('potato')}`)
  }

  const remaining = countOnHand('potato')
  if (remaining > 0) {
    logEvent('food-safety', `baking ${remaining} remaining raw potatoes`)
    try {
      await runBakePotatoes({ user: 'food-safety' })
    } catch (e) {
      logEvent('food-safety', `bake failed: ${e.message}`)
    }
  }
}

// Collect a finished (non-blocking) bake from the furnace. Runs on the same 5s
// timer. Fires only when the batch is due, the bot is free, and — if "keep the
// fire going" is active and the wheat is ripe — only after the wheat cycle, so
// the bot harvests + deposits wheat/seeds first, then comes back for the
// potatoes. If the smelt isn't actually finished (fuel ran low), it takes
// what's ready and reschedules to come back for the rest.
async function tryCollectBake () {
  if (!pendingBake.active || pendingBakeBusy) return
  if (taskBusy() || goInsideBusy || autoSleepBusy || foodSafetyBusy || penTraversalBusy) return
  if (!bot.entity || bot.isSleeping || isBedtime()) return
  // Never from a boat or from away: on 2026-09-30 it would have pathed Roz home
  // from the bee cove mid-voyage. The batch waits in the furnace until she's back.
  if (bot.vehicle || distanceFromHome() > HOME_RADIUS) return
  if (Date.now() < pendingBake.doneAt) return
  // (2026-07-02 priority inversion: the old "wheat first" gate deferred baked-
  // potato collection to a ripe wheat field — exactly backwards. The potato
  // pipeline IS the fire; wheat is the bonus tier. Gate removed.)

  const task = beginTask('collect_potatoes')
  if (!task.allowed) return
  pendingBakeBusy = true
  try {
    if (!insideHouse()) await runGoInside()
    await pathTo(HARVEST_WAYPOINTS.furnace, 2, 8000)
    const furnaceBlock = blockAtPos(HARVEST_WAYPOINTS.furnace)
    if (!furnaceBlock) throw new Error('furnace not loaded')

    let taken = 0
    let inputLeft = 0
    const f = await bot.openFurnace(furnaceBlock)
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const out = f.outputItem()
        if (!out || out.count === 0) break
        const n = out.count
        try { await f.takeOutput(); taken += n } catch (e) { logEvent('collect-bake', `take fail: ${e.message}`); break }
      }
      const inp = f.inputItem()
      inputLeft = inp ? inp.count : 0
    } finally { f.close() }

    const onHand = countBakedPotatoes()
    if (inputLeft > 0) {
      pendingBake.doneAt = Date.now() + (inputLeft * 10 + 8) * 1000
      logEvent('collect-bake', `taken=${taken} input_left=${inputLeft} onhand=${onHand} — rescheduled`)
    } else {
      pendingBake.active = false
      logEvent('collect-bake', `done taken=${taken} onhand=${onHand}`)
    }

    // Cap baked potatoes on hand — deposit excess to kitchen chest
    if (countBakedPotatoes() > 128) {
      logEvent('collect-bake', `baked potatoes ${countBakedPotatoes()} > 32 — depositing excess`)
      try { await runDepositNamed(['baked_potato'], { quiet: true }) } catch (_) {}
    }
  } catch (e) {
    logEvent('collect-bake', `error: ${e.message}`)
  } finally {
    task.end()
    pendingBakeBusy = false
    bot.pathfinder.setGoal(null)
  }
}

const RESTOCK_MIN = 32
let restockBusy = false
let restockCooldownUntil = 0

async function tryRestockSupplies () {
  if (restockBusy || foodSafetyBusy) return
  if (taskBusy() || goInsideBusy || autoSleepBusy || penTraversalBusy) return
  // A match holds the field and a follow holds the leash (2026-07-07:
  // Private walked to the potato patch mid-RPS — fun matches register no
  // task, so this gate must check them explicitly, same as idleWanderBusy).
  if (rpsCurrentRival || followTarget) return
  if (!bot.entity || !bot.world || bot.isSleeping || isBedtime()) return
  if (Date.now() < restockCooldownUntil) return
  if (bot.currentWindow) return
  if (Date.now() < foodSafetyWindowCooldownUntil) return

  const baked = countOnHand('baked_potato')
  const needsRestock = baked < RESTOCK_MIN
  const needsOverflow = baked > 128
  if (!needsRestock && !needsOverflow) return
  // Low in the studio building: top up from the fridge on floor two.
  if (needsRestock && officeZone()) {
    restockBusy = true
    try {
      const r = await runStudioFridge({ take: RESTOCK_MIN - baked, user: 'restock' })
      logEvent('restock', r.ok ? `studio fridge: took ${r.pulled}, now ${countBakedPotatoes()}` : `studio fridge: ${r.error}`)
    } finally {
      restockCooldownUntil = Date.now() + 600_000
      restockBusy = false
    }
    return
  }
  if (distanceFromHome() > HOME_RADIUS) {
    restockCooldownUntil = Date.now() + 300_000
    return
  }

  restockBusy = true
  try {
    if (baked > 128) {
      logEvent('restock', `baked potatoes overflow (${baked}) — depositing excess`)
      try { await runDepositNamed(['baked_potato'], { quiet: true }) } catch (_) {}
    }
    if (baked < RESTOCK_MIN) {
      // Check kitchen chest for already-baked potatoes before harvesting more
      let pulled = 0
      try {
        await ensureInsideHouse()
        await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 8000)
        const chestBlock = blockAtPos(KITCHEN_CHEST)
        if (chestBlock) {
          const win = await bot.openContainer(chestBlock)
          try {
            const containerSize = win.slots.length - 36
            for (let s = 0; s < containerSize; s++) {
              const it = win.slots[s]
              if (it && it.name === 'baked_potato' && it.count > 0) {
                try {
                  await win.withdraw(it.type, it.metadata, it.count)
                  pulled += it.count
                } catch (_) { break }
              }
            }
          } finally { win.close() }
        }
      } catch (e) {
        logEvent('restock', `chest check failed: ${e.message}`)
      }

      if (pulled > 0) {
        logEvent('restock', `withdrew ${pulled} baked potatoes from chest — now ${countBakedPotatoes()}`)
      }

      if (countBakedPotatoes() < RESTOCK_MIN) {
        logEvent('restock', `still low (${countBakedPotatoes()}/${RESTOCK_MIN}) — harvesting + baking`)
        await runHarvestPotatoesRightClick({ user: 'restock', then: 'bake', maxTiles: 42 })
        await runBakePotatoes({ user: 'restock' })
        logEvent('restock', `baked potatoes now ${countBakedPotatoes()}`)
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') logEvent('restock', `error: ${e.message}`)
  } finally {
    restockCooldownUntil = Date.now() + 600_000
    restockBusy = false
  }
}

// Morning plant ball craft: each dawn, if seeds > 8, craft up to 15 plant balls
// and deposit them in the hopper. Capped to 15 per morning to stay within the
// server's window-open tolerance.
const MORNING_BALLS_MIN_SEEDS = 0
const MORNING_BALLS_MAX = 15
let morningBallsBusy = false
let morningBallsLastDay = -1

async function tryMorningPlantBalls () {
  if (morningBallsBusy || restockBusy || foodSafetyBusy) return
  if (taskBusy() || goInsideBusy || autoSleepBusy || penTraversalBusy) return
  if (!bot.entity || !bot.world || bot.isSleeping || isBedtime()) return
  const t = bot.time?.timeOfDay
  if (typeof t !== 'number' || t > 1000) return
  const day = bot.time?.day
  if (day === morningBallsLastDay) return
  if (bot.currentWindow) return
  if (Date.now() < foodSafetyWindowCooldownUntil) return
  if (sustainState.active) return // sustain loop handles its own crafting
  // Only when already home: craftPlantBalls → ensureInsideHouse walks her back
  // from wherever she is. In helm the operator decides.
  if (brainMode === 'helm' || bot.vehicle) return
  if (distanceFromHome() > 45) return // the farm sleep radius

  const seeds = countOnHand('wheat_seeds')
  if (seeds < 8) return

  morningBallsLastDay = day
  morningBallsBusy = true
  try {
    logEvent('morning-balls', `seeds=${seeds}, crafting up to ${MORNING_BALLS_MAX} plant balls`)
    await acquireBench()
    try {
      const result = await craftPlantBalls({ keepCount: MORNING_BALLS_MIN_SEEDS, maxBalls: MORNING_BALLS_MAX })
      if (result.crafted > 0) {
        const deposit = await depositToHopper('unknown', { keep: 0 })
        logEvent('morning-balls', `crafted=${result.crafted} deposited=${deposit.deposited}`)
      } else {
        logEvent('morning-balls', `crafted 0 — bench may not have opened`)
      }
    } finally { releaseBench() }
  } catch (e) {
    if (e.name !== 'AbortError') logEvent('morning-balls', `error: ${e.message}`)
  } finally {
    morningBallsBusy = false
  }
}

// Exit the house to outside_orientation. Follows the places.md procedure:
// pathfind to house_center → face west → walk_until x≤-275 → verify.
// Refuses at night (same safety gate as harvest).
const HOUSE_CENTER = { x: -268, y: 65, z: 572 }
const OUTSIDE_ORIENTATION = { x: -275, y: 64, z: 572 }
// Sheep-pen gate pads. Mirror the door pad pattern: one tile each side of
// the gate, both at the same y, single-tile, walkable on first pathfind.
const PEN_GATE       = { x: -278, y: 64, z: 574 }
const PEN_OUTSIDE    = { x: -278, y: 64, z: 573 }  // pad north of gate (outside the pen)
const PEN_INSIDE     = { x: -278, y: 64, z: 575 }  // pad south of gate (inside the pen)
// Deepest walkable interior tile (z=578 is the south fence wall). Exit starts
// here so the bot builds walking speed over a 3-block runway before hitting the
// door threshold — starting right at PEN_INSIDE (1 block out) lets it snag on
// the door frame from a standstill. Mirrors the entry runway at z=571.
const PEN_INSIDE_RUNWAY = { x: -278, y: 64, z: 577 }
const PEN_RUNWAY = { x: -278, y: 64, z: 571 } // two blocks north of the plate: start of the walk south through the gate

// The OUTSIDE pad (-278, 64, 573) is a stone pressure plate that holds the door
// open via redstone. Standing on it keeps the door open and lets sheep follow
// the bot out. A traversal crosses it in well under a second; a dwell only
// happens if the bot parks there (idle wander, or a stalled/partial traversal).
const PEN_PLATE = { x: -278, z: 573 }
const PEN_PLATE_MAX_DWELL_MS = 3000
let penTraversalBusy = false   // true while a pen enter/exit is actively running
let penPlateSince = null       // timestamp the bot first stepped onto the plate

function botOnPenPlate () {
  const p = bot.entity?.position
  if (!p) return false
  return Math.floor(p.x) === PEN_PLATE.x && Math.floor(p.z) === PEN_PLATE.z &&
         p.y >= 63.5 && p.y <= 65
}
// Kick the bot north off the plate if it has dwelled there > 3s, so the door
// doesn't stay open for the sheep. Skips while a traversal is actively crossing.
async function tryClearPenPlate () {
  if (penTraversalBusy || !bot.entity) { penPlateSince = null; return }
  if (!botOnPenPlate()) { penPlateSince = null; return }
  if (penPlateSince === null) { penPlateSince = Date.now(); return }
  if (Date.now() - penPlateSince < PEN_PLATE_MAX_DWELL_MS) return
  penPlateSince = null
  logEvent('pen-plate', 'dwelled >3s on plate — stepping north off it')
  try {
    await faceYaw(0) // face north, -z (decrease z toward 571)
    await walkUntilAxis({ axis: 'z', target: 571, direction: 'lte', maxMs: 3000 })
    await ensurePenDoorClosed() // make sure the door didn't stay propped open
  } catch (e) {
    logEvent('pen-plate', `clear failed: ${e.message}`)
  }
}
function startPenPlateGuard () {
  setInterval(() => { tryClearPenPlate().catch(() => {}) }, 1000)
}

// Pen door state helper — metadata bit 0x04 = open (same check as house door).
// The pen uses a real door (not a fence gate) because bots couldn't handle gates.
// IMPORTANT: activateBlock is async server-side — the local block metadata only
// updates when the server's block-change packet arrives. We must settle + verify
// after activating, or a read immediately after sees stale state and the bot
// walks into a still-closed door (the exit-stall bug: entry works only because
// it crosses the outside pressure plate, which opens the door server-side).
function penDoorIsOpen () {
  const d = bot.blockAt(new Vec3(PEN_GATE.x, PEN_GATE.y, PEN_GATE.z))
  return d ? (d.metadata & 0x04) !== 0 : null
}
// Toggle the door until its open bit matches `wantOpen`, settling + verifying
// after each activate. Returns true if the desired state was reached.
async function setPenDoorState (wantOpen) {
  for (let i = 0; i < 4; i++) {
    const d = bot.blockAt(new Vec3(PEN_GATE.x, PEN_GATE.y, PEN_GATE.z))
    if (!d) return false
    const isOpen = (d.metadata & 0x04) !== 0
    if (isOpen === wantOpen) {
      if (i > 0) logEvent('pen-door', `${wantOpen ? 'open' : 'closed'} confirmed after ${i} activate(s)`)
      return true
    }
    await bot.activateBlock(d).catch(() => {})
    await sleep(450) // wait for the server's block-change packet
  }
  const ok = penDoorIsOpen() === wantOpen
  logEvent('pen-door', `FAILED to ${wantOpen ? 'open' : 'close'} after 4 tries (open=${penDoorIsOpen()})`)
  return ok
}
async function ensurePenDoorClosed () { return setPenDoorState(false) }
async function ensurePenDoorOpen () { return setPenDoorState(true) }
const BED_APPROACH_ALT = { x: -268, y: 65, z: 570 }
const HOUSE_DOOR = { x: -272, y: 65, z: 572 }
// Door-traversal strafe direction and duration. Configurable at runtime via
// `door_strafe` ctl action so we can tune without restarting.
// Empirically: strafe-left while facing west over-steers south; the door
// needs the opposite nudge, and only briefly (the door frame is 2 blocks).
let EXIT_STRAFE = 'auto'   // 'auto' = side-step toward the door line (EXIT_DOOR_Z); or 'left'/'right'/null
let ENTER_STRAFE = null    // no strafe on entry — corridor too narrow for either
                           // direction; left hits z=571 wall, right hits south side.
let EXIT_STRAFE_MS = 200
const EXIT_START_X = -267.5 // house_center block's middle (player coords)
// Door-line z the walk must start on. Not the block's middle (572.5): the open
// door (type 571, facing west, hinge left) folds against the SOUTH edge of its
// block, z 572.8125–573, so with a ±0.3 body the clear band is only
// z 572.30–572.51. Aim at its middle (2026-10-09: an entry from z 572.595 jammed
// at x -272.4, the retry from 572.493 walked straight through).
const EXIT_DOOR_Z = 572.4
const EXIT_Z_TOL = 0.09     // keep the start inside 572.31–572.49
const EXIT_XZ_TOL = 0.3     // refuse the doorway walk if the start is off by more

// Lineup steps are walked in short taps, not one long walk: at full walk speed
// a step overshoots 0.2–1.0 blocks, and one x-align slid her to (-266.6, 573.5),
// a step from the charge pad (2026-09-28). No crouch: each tap is a normal step that stops
// short of the target and lets her coast, and she checks where she landed.
// Each step faces its own heading (derived from axis + direction, so the yaw
// can't disagree with the walk), refuses to walk if the turn didn't take, and
// holds that heading for the whole step.
const ALIGN_YAW = { x: { lte: Math.PI / 2, gte: -Math.PI / 2 }, z: { lte: 0, gte: Math.PI } }
const ALIGN_TAP_LONG_MS = 150  // far from the target
const ALIGN_TAP_SHORT_MS = 50  // within half a block: about one physics tick
const ALIGN_SETTLE_MS = 250    // let the coast finish before measuring
// One tap from standing always moves ~0.21 (one physics tick of walking plus
// the coast), wider than the door band (EXIT_Z_TOL ±0.09), so taps alone hop
// back and forth across it: 572.283 ↔ 572.493 every time (2026-10-09). Taps
// stop once the target is within one tap; the rest is a direct slide, as the
// boat code does (the client owns its position on this server).
const ALIGN_TAP_MOVE = 0.21
const ALIGN_SLIDE_MAX = 0.3    // never slide further than this
const ALIGN_CLOSE_ENOUGH = 0.02
async function exitAlignStep (axis, target, direction, maxMs = 3000) {
  const yaw = ALIGN_YAW[axis][direction]
  const faced = await faceYaw(yaw)
  if (!faced.ok) throw new Error(`align ${axis} ${direction}: yaw didn't converge (got ${faced.yaw.toFixed(2)} rad)`)
  const left = () => direction === 'lte' ? bot.entity.position[axis] - target : target - bot.entity.position[axis]
  const start = bot.entity.position[axis]
  const t0 = Date.now()
  let taps = 0
  try {
    while (left() > ALIGN_TAP_MOVE && Date.now() - t0 < maxMs) {
      await bot.look(yaw, 0, true)
      bot.setControlState('forward', true)
      await sleep(left() > 0.5 ? ALIGN_TAP_LONG_MS : ALIGN_TAP_SHORT_MS)
      bot.setControlState('forward', false)
      await sleep(ALIGN_SETTLE_MS)
      taps++
    }
  } finally {
    bot.setControlState('forward', false)
  }
  let slid = 0
  const off = bot.entity.position[axis] - target
  if (Math.abs(off) > ALIGN_CLOSE_ENOUGH && Math.abs(off) <= ALIGN_SLIDE_MAX) {
    bot.entity.velocity.set(0, bot.entity.velocity.y, 0)
    bot.entity.position[axis] = target
    slid = -off
    await sleep(ALIGN_SETTLE_MS)
  }
  const end = bot.entity.position[axis]
  logEvent('align', `${axis}→${target} ${direction}: ${start.toFixed(3)} → ${end.toFixed(3)} in ${taps} taps${slid ? `, slid ${slid.toFixed(3)}` : ''}`)
  return { reached: left() <= ALIGN_CLOSE_ENOUGH, x: bot.entity.position.x, z: bot.entity.position.z }
}
let ENTER_STRAFE_MS = 200

// Face a yaw and confirm the rotation applied. Primary signal is
// `bot.entity.yaw` (mineflayer's local state, updated the moment look() sends).
// rawState.yaw is the server-echoed value which on 1.12.2 Forge often doesn't
// update for pure look packets — relying on it produced false-negative aborts.
async function faceYaw (targetYaw, { maxAttempts = 4, tolerance = 0.25 } = {}) {
  const yawDiff = (cur) => Math.min(
    Math.abs(cur - targetYaw),
    Math.abs(cur - targetYaw + 2 * Math.PI),
    Math.abs(cur - targetYaw - 2 * Math.PI),
  )
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await bot.look(targetYaw, 0, true)
    await sleep(400)
    const local = bot.entity?.yaw ?? 0
    const server = rawState.yaw
    // Accept if either source confirms. Prefer bot.entity.yaw.
    if (yawDiff(local) < tolerance) return { ok: true, yaw: local, source: 'local', attempts: attempt }
    if (yawDiff(server) < tolerance) return { ok: true, yaw: server, source: 'server', attempts: attempt }
  }
  return { ok: false, yaw: bot.entity?.yaw ?? rawState.yaw, attempts: maxAttempts }
}

// Single attempt at exiting the house. Throws on graceful failure (didn't
// reach orientation, yaw didn't converge, etc.) so the wrapper can retry.
// On damage or death, throws with a message containing "damage" or "died"
// so the wrapper can refuse to retry.
async function runGoOutsideOnce (activity, { skipTimeCheck = false, quiet = false } = {}) {
  if (!insideHouse()) { say("I'm already outside."); return }
  if (!skipTimeCheck) {
    const t = bot.time || {}
    if (!t.isDay || (t.timeOfDay ?? 0) >= 11500) {
      say(pickLine(withPersonaSlot(TOO_LATE_LINES, 'tooLate')))
      return
    }
  }
  const act = activity || 'stuff'
  const itself = act === 'potatoes' || act === 'sheep' ? 'themselves' : 'itself'
  if (!quiet && banalPlatitudesOk()) say(pickLine(withPersonaSlot(GO_OUTSIDE_LINES, 'goOutside'), { activity: act, itself }))
  const startDeaths = deathCount
  // Suppress lookAt for the whole traversal — a background yaw change mid-walk
  // is what drove the bot east into the furnace on prior runs.
  suppressLookAt(20000)

  // 1. Get onto house_center orientation block.
  await pathTo(HOUSE_CENTER, 0, 10000)
  if (bot.entity && bot.entity.position.y > 65.5) {
    logEvent('go-outside', `pathfinder landed on chest (y=${bot.entity.position.y.toFixed(2)}), retrying via bedside`)
    await pathTo(BED_APPROACH_ALT, 1, 8000)
    await pathTo(HOUSE_CENTER, 0, 10000)
  }
  if (deathCount > startDeaths) throw new Error('died en route to house center')

  // 2. Verify we're actually ON the orientation block before doing anything yaw-dependent.
  let atOrigin = verifyAtOrientation(HOUSE_CENTER)
  if (!atOrigin.ok) {
    logEvent('go-outside', `not at house_center (dx=${atOrigin.dx}, dz=${atOrigin.dz}) — retrying via bedside`)
    await pathTo(BED_APPROACH_ALT, 1, 8000)
    await pathTo(HOUSE_CENTER, 0, 10000)
    atOrigin = verifyAtOrientation(HOUSE_CENTER)
  }
  if (!atOrigin.ok) {
    logEvent('go-outside', `still not at house_center (dx=${atOrigin.dx}, dy=${atOrigin.dy}, dz=${atOrigin.dz}, pos=${JSON.stringify(atOrigin.pos)})`)
    throw new Error(`not at house_center orientation block (off by dx=${atOrigin.dx}, dz=${atOrigin.dz})`)
  }
  logEvent('go-outside', `at orientation ${JSON.stringify(atOrigin.pos)}`)

  // 2a. Align x onto the orientation block's center. The pathfinder's range-0
  // goal accepts anywhere in the block; starting a full block east (x=-266.5)
  // is how the 2026-09-28 exit ended up pinned on the charge pad.
  const curXExit = bot.entity.position.x
  if (Math.abs(curXExit - EXIT_START_X) > EXIT_XZ_TOL) {
    const west = curXExit > EXIT_START_X
    logEvent('go-outside', `x-align: ${curXExit.toFixed(2)}, nudging ${west ? '-x' : '+x'}`)
    await exitAlignStep('x', EXIT_START_X, west ? 'lte' : 'gte')
    logEvent('go-outside', `x-align done: x=${bot.entity.position.x.toFixed(2)}`)
  }

  // 2b. Align z onto the door line (EXIT_DOOR_Z, north of the block's middle:
  // the open door panel takes the south edge).
  const curZExit = bot.entity.position.z
  if (curZExit > EXIT_DOOR_Z + EXIT_Z_TOL) {
    logEvent('go-outside', `z-align: ${curZExit.toFixed(2)} > ${(EXIT_DOOR_Z + EXIT_Z_TOL).toFixed(2)}, nudging -z`)
    await exitAlignStep('z', EXIT_DOOR_Z, 'lte')
    logEvent('go-outside', `z-align done: z=${bot.entity.position.z.toFixed(2)}`)
  } else if (curZExit < EXIT_DOOR_Z - EXIT_Z_TOL) {
    logEvent('go-outside', `z-align: ${curZExit.toFixed(2)} < ${(EXIT_DOOR_Z - EXIT_Z_TOL).toFixed(2)}, nudging +z`)
    await exitAlignStep('z', EXIT_DOOR_Z, 'gte')
    logEvent('go-outside', `z-align done: z=${bot.entity.position.z.toFixed(2)}`)
  }

  // 3. Face west. Refuse to push forward if yaw didn't converge — the cost of
  //    being wrong is walking into the furnace at (-265, 65, 571).
  const TARGET_YAW = Math.PI / 2 // west
  const yawResult = await faceYaw(TARGET_YAW)
  if (!yawResult.ok) {
    logEvent('go-outside', `yaw didn't converge to west (got ${yawResult.yaw.toFixed(2)} rad after ${yawResult.attempts} attempts) — aborting`)
    throw new Error(`yaw didn't converge to west (got ${yawResult.yaw.toFixed(2)} rad)`)
  }
  logEvent('go-outside', `yaw locked west at ${yawResult.yaw.toFixed(3)} rad`)

  // 3b. Momentum from the z-align keeps carrying her after it stops (572.50 →
  // 572.82 seen), so settle and re-check before committing to the doorway.
  await sleep(300)
  for (let fix = 0; fix < 2; fix++) {
    const zNow = bot.entity.position.z
    if (Math.abs(zNow - EXIT_DOOR_Z) <= EXIT_Z_TOL) break
    const south = zNow > EXIT_DOOR_Z
    logEvent('go-outside', `z drifted to ${zNow.toFixed(3)} after yaw lock — re-aligning ${south ? '-z' : '+z'}`)
    await exitAlignStep('z', EXIT_DOOR_Z, south ? 'lte' : 'gte')
    const again = await faceYaw(TARGET_YAW)
    if (!again.ok) throw new Error(`yaw didn't converge to west after z re-align (got ${again.yaw.toFixed(2)} rad)`)
    await sleep(300)
  }
  const startCheck = bot.entity.position
  const offX = Math.abs(startCheck.x - EXIT_START_X)
  const offZ = Math.abs(startCheck.z - EXIT_DOOR_Z)
  if (offX > EXIT_XZ_TOL || offZ > EXIT_XZ_TOL) {
    logEvent('go-outside', `refusing doorway walk: start off by dx=${offX.toFixed(2)} dz=${offZ.toFixed(2)} (tol ${EXIT_XZ_TOL})`)
    throw new Error(`not at house_center orientation block (off by dx=${offX.toFixed(2)}, dz=${offZ.toFixed(2)})`)
  }
  const preWalkPos = bot.entity?.position
  if (preWalkPos) logEvent('go-outside', `pre-walk pos=(${preWalkPos.x.toFixed(3)}, ${preWalkPos.y.toFixed(3)}, ${preWalkPos.z.toFixed(3)}) z-offset-from-door-line=${(preWalkPos.z - EXIT_DOOR_Z).toFixed(3)}`)
  sendEmote('cheer')

  // 4. Monkey-patch collision out for the door AND the modded block at (-271,65,572)
  //    that sits in the corridor between house_center and the door.
  const origGetBlockExit = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = origGetBlockExit(pos)
    if (b && Math.floor(pos.z) === HOUSE_DOOR.z &&
        pos.y >= HOUSE_DOOR.y && pos.y <= HOUSE_DOOR.y + 1) {
      const bx = Math.floor(pos.x)
      if (bx >= HOUSE_DOOR.x && bx <= -271) b.shapes = []
    }
    return b
  }

  const walk = await walkUntilAxis({
    axis: 'x', target: -275, direction: 'lte', maxMs: 8000, bailOnDamage: true, maintainYaw: TARGET_YAW,
    // Side-step back toward the door line, never away from it: a fixed 'left'
    // (south) pulse from an already-south start is what walked her into the
    // south-east corner and onto the charge pad. EXIT_STRAFE stays as the
    // manual override via `door_strafe` when set to anything but 'auto'.
    unstickStrafe: EXIT_STRAFE === 'auto'
      ? (pos) => ((pos?.z ?? EXIT_DOOR_Z) > EXIT_DOOR_Z ? 'right' : 'left')
      : EXIT_STRAFE,
    unstickMs: EXIT_STRAFE_MS,
    // No threshold nudge. The old north nudge at x -270.3 made up for starting
    // on z 572.5, at the south edge of the clear band. From EXIT_DOOR_Z it
    // pushed her past the north edge instead: two exits from z 572.31 each
    // snagged the north wall at (-270.7, 572.24) (2026-10-09).
  })

  bot.world.getBlock = origGetBlockExit
  if (walk.died) throw new Error('died crossing door')
  if (!walk.reached) {
    // Didn't clear the door — return to house_center so we're ready for the
    // next attempt instead of stranded against the jamb.
    logEvent('go-outside', `didn't clear door (x=${walk.x}), returning to house_center`)
    await pathTo(HOUSE_CENTER, 0, 8000).catch(() => {})
    throw new Error(`didn't reach orientation (x=${walk.x})`)
  }

  // 5. Verify landing.
  const atOutside = verifyAtOrientation(OUTSIDE_ORIENTATION, 1.5, 1.2)
  logEvent('go-outside', `arrived ${posStr(bot.entity.position)} onPad=${atOutside.ok}`)
}

// Single attempt at entering the house. Wrapped by runGoInside for retry.
async function runGoInsideOnce () {
  if (insideHouse()) { say("I'm already inside."); return }
  const startDeaths = deathCount
  if (banalPlatitudesOk()) say(pickLine(isBedtime() ? withPersonaSlot(BEDTIME_LINES, 'bedtime') : withPersonaSlot(COME_INSIDE_LINES, 'comeInside')))
  suppressLookAt(20000)

  // 1. Get onto outside_orientation. If pathfinding fails or doesn't arrive
  // (common when near the door or modded blocks), fall back to walking manually.
  let arrivedByPath = false
  try {
    arrivedByPath = await pathTo(OUTSIDE_ORIENTATION, 1, 12000)
  } catch (_pathErr) {
    arrivedByPath = false
  }
  if (!arrivedByPath) {
    logEvent('go-inside', `pathfind to outside_orientation failed; walking manually`)
    await faceYaw(Math.PI / 2) // face west
    await walkUntilAxis({ axis: 'x', target: -275, direction: 'lte', maxMs: 6000 })
    await faceYaw(0) // face north, -z (decrease z toward 572)
    await walkUntilAxis({ axis: 'z', target: 572, direction: 'lte', maxMs: 4000 })
  }
  if (deathCount > startDeaths) throw new Error('died en route to outside_orientation')

  // 2. Verify pad.
  const atOrigin = verifyAtOrientation(OUTSIDE_ORIENTATION, 1.5, 1.2)
  if (!atOrigin.ok) {
    logEvent('go-inside', `not at outside_orientation (dx=${atOrigin.dx}, dy=${atOrigin.dy}, dz=${atOrigin.dz})`)
    throw new Error(`not at outside_orientation (off by dx=${atOrigin.dx}, dz=${atOrigin.dz})`)
  }
  logEvent('go-inside', `at orientation ${JSON.stringify(atOrigin.pos)}`)

  // 2b. Align z onto the door line (EXIT_DOOR_Z). Wall (planks) at z=571 puts
  // the north edge at z=572.0 for a ±0.3 body; the open door panel puts the
  // south edge at 572.81, so the clear band is 572.30–572.51.
  // Sneak-walked like the exit lineup: at full walk speed the +z nudge
  // coasted ~0.3 past its target (done 572.57 → pre-walk 572.82) and every
  // such entry clipped the south door frame on try 1 (2026-10-03, ×4).
  const curZ = bot.entity.position.z
  if (curZ > EXIT_DOOR_Z + EXIT_Z_TOL) {
    logEvent('go-inside', `z-align: ${curZ.toFixed(2)} > ${(EXIT_DOOR_Z + EXIT_Z_TOL).toFixed(2)}, nudging -z`)
    await exitAlignStep('z', EXIT_DOOR_Z, 'lte')
    logEvent('go-inside', `z-align done: z=${bot.entity.position.z.toFixed(2)}`)
  } else if (curZ < EXIT_DOOR_Z - EXIT_Z_TOL) {
    logEvent('go-inside', `z-align: ${curZ.toFixed(2)} < ${(EXIT_DOOR_Z - EXIT_Z_TOL).toFixed(2)}, nudging +z`)
    await exitAlignStep('z', EXIT_DOOR_Z, 'gte')
    logEvent('go-inside', `z-align done: z=${bot.entity.position.z.toFixed(2)}`)
  }

  // 3. Face east (yaw = -π/2).
  const TARGET_YAW = -Math.PI / 2
  const yawResult = await faceYaw(TARGET_YAW)
  if (!yawResult.ok) {
    logEvent('go-inside', `yaw didn't converge to east (got ${yawResult.yaw.toFixed(2)} rad) — aborting`)
    throw new Error(`yaw didn't converge to east (got ${yawResult.yaw.toFixed(2)} rad)`)
  }
  logEvent('go-inside', `yaw locked east at ${yawResult.yaw.toFixed(3)} rad`)

  // 3b. Settle and re-check before committing to the doorway (mirrors go-outside 3b).
  await sleep(300)
  for (let fix = 0; fix < 2; fix++) {
    const zNow = bot.entity.position.z
    if (Math.abs(zNow - EXIT_DOOR_Z) <= EXIT_Z_TOL) break
    const south = zNow > EXIT_DOOR_Z
    logEvent('go-inside', `z drifted to ${zNow.toFixed(3)} after yaw lock — re-aligning ${south ? '-z' : '+z'}`)
    await exitAlignStep('z', EXIT_DOOR_Z, south ? 'lte' : 'gte')
    const again = await faceYaw(TARGET_YAW)
    if (!again.ok) throw new Error(`yaw didn't converge to east after z re-align (got ${again.yaw.toFixed(2)} rad)`)
    await sleep(300)
  }
  const preWalkPosIn = bot.entity?.position
  if (preWalkPosIn) logEvent('go-inside', `pre-walk pos=(${preWalkPosIn.x.toFixed(3)}, ${preWalkPosIn.y.toFixed(3)}, ${preWalkPosIn.z.toFixed(3)}) z-offset-from-door-line=${(preWalkPosIn.z - EXIT_DOOR_Z).toFixed(3)}`)

  // 4. Activate door only if it's closed. Bit 0x04 in metadata = open.
  const doorBlock = bot.blockAt(new Vec3(HOUSE_DOOR.x, HOUSE_DOOR.y, HOUSE_DOOR.z))
  try {
    if (doorBlock) {
      const isOpen = (doorBlock.metadata & 0x04) !== 0
      if (isOpen) {
        logEvent('go-inside', 'door already open — walking through')
      } else {
        await bot.activateBlock(doorBlock)
        await sleep(500)
        logEvent('go-inside', `door activated (was closed, meta=${doorBlock.metadata})`)
      }
    } else {
      logEvent('go-inside', 'door block not loaded — pushing anyway')
    }
  } catch (e) {
    logEvent('go-inside', `activateBlock fail: ${e.message} — pushing anyway`)
  }

  // 5. Monkey-patch collision out for the door corridor (door + modded block).
  const origGetBlock = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = origGetBlock(pos)
    if (b && Math.floor(pos.z) === HOUSE_DOOR.z &&
        pos.y >= HOUSE_DOOR.y && pos.y <= HOUSE_DOOR.y + 1) {
      const bx = Math.floor(pos.x)
      if (bx >= HOUSE_DOOR.x && bx <= -271) b.shapes = []
    }
    return b
  }

  // 6. Walk_until x ≥ -268. Single push, no strafe.
  const walk = await walkUntilAxis({ axis: 'x', target: -268, direction: 'gte', maxMs: 8000, bailOnDamage: true, maintainYaw: TARGET_YAW, unstickStrafe: ENTER_STRAFE, unstickMs: ENTER_STRAFE_MS })

  // Restore original getBlock.
  bot.world.getBlock = origGetBlock
  if (walk.died) throw new Error('died crossing door')
  if (!walk.reached) throw new Error(`didn't reach house_center (x=${walk.x})`)

  const atInside = verifyAtOrientation(HOUSE_CENTER, 1.5, 1.2)
  logEvent('go-inside', `arrived ${posStr(bot.entity.position)} onPad=${atInside.ok}`)
}

// Classify a thrown error from runGoOutsideOnce / runGoInsideOnce. We retry
// on graceful failure (didn't reach orientation, yaw didn't converge, off-pad)
// but never on damage or death — see journal/procedures/harvest-wheat.md
// retry policy. Match by message content because the inner functions only
// emit Error objects, not custom error classes.
function isGracefulDoorFailure (err, hpDelta, deathDelta) {
  if (deathDelta > 0) return false
  if (hpDelta > 0) return false  // any HP loss disqualifies
  const msg = String(err && err.message || err)
  if (/\bdied\b/i.test(msg)) return false
  if (/damage/i.test(msg)) return false
  return true
}

// Reset the bot to a known orientation pad before retrying a door
// procedure. The walk_until snag often leaves the bot stranded *in* the
// door jamb (between pads), where pathfinder can't reliably re-route
// because the door blocks pathfinding. We walk_until back to the
// pre-door side, then let the next attempt re-pathfind from there.
async function resetToHouseSide (target /* HOUSE_CENTER or OUTSIDE_ORIENTATION */) {
  // If bot is already inside the house and we want HOUSE_CENTER, or already
  // outside and we want OUTSIDE_ORIENTATION, just pathfind there directly.
  // The hard case is "stuck in the door jamb" (x ~ -271..-273, y=65).
  const p = bot.entity?.position
  if (!p) return
  const wantInside = target === HOUSE_CENTER
  const inHouseNow = insideHouse()
  if (wantInside === inHouseNow) {
    await pathTo(target, 0, 8000).catch(() => {})
    return
  }
  // Stranded between sides. Manual walk-until back to the original side.
  // If we want HOUSE_CENTER (inside), walk east; if we want OUTSIDE_ORIENTATION
  // (outside), walk west. Use a short timeout so we don't hang.
  const direction = wantInside ? 'gte' : 'lte'
  const xTarget = wantInside ? -268 : -275
  const yawForX = wantInside ? -Math.PI / 2 : Math.PI / 2 // east or west
  logEvent('reset-to-side', `stranded; walk_until x=${xTarget} ${direction} from ${posStr(p)}`)
  await faceYaw(yawForX).catch(() => {})
  await walkUntilAxis({ axis: 'x', target: xTarget, direction, maxMs: 5000 }).catch(() => {})
  // Correct z to match the orientation block's z=572
  const zOff = (bot.entity?.position?.z ?? 572) - 572
  if (Math.abs(zOff) > 0.8) {
    await faceYaw(zOff > 0 ? 0 : Math.PI).catch(() => {}) // z>572 → face north (-z); z<572 → face south (+z)
    await walkUntilAxis({ axis: 'z', target: 572, direction: zOff > 0 ? 'lte' : 'gte', maxMs: 4000 }).catch(() => {})
  }
  await pathTo(target, 0, 6000).catch(() => {})
}

// Wrap runGoOutsideOnce with one retry on graceful failure.
async function runGoOutside (activity, opts = {}) {
  if (houseTraversalBusy) return runGoOutsideSteps(activity, opts)
  houseTraversalBusy = true
  try { return await runGoOutsideSteps(activity, opts) } finally { houseTraversalBusy = false }
}
async function runGoOutsideSteps (activity, { skipTimeCheck = false, quiet = false } = {}) {
  const startHP = bot.health ?? 20
  const startDeaths = deathCount
  try {
    await runGoOutsideOnce(activity, { skipTimeCheck, quiet })
    return
  } catch (err) {
    const hpDelta = startHP - (bot.health ?? 20)
    const deathDelta = deathCount - startDeaths
    if (!isGracefulDoorFailure(err, hpDelta, deathDelta)) {
      logEvent('go-outside', `no retry (hpDelta=${hpDelta}, deathDelta=${deathDelta}, msg="${err.message}")`)
      throw err
    }
    logEvent('go-outside', `attempt 1 failed gracefully (${err.message}); retrying`)
    sendEmote('facepalm')
    if (banalPlatitudesOk()) say(pickLine(withPersonaSlot(RETRY_LINES, 'retry')))
    await sleep(500)
    // Reset to the inside pad before retry — runGoOutsideOnce starts from
    // HOUSE_CENTER, and we may be stranded in the door jamb after the snag.
    await resetToHouseSide(HOUSE_CENTER)
    await runGoOutsideOnce(activity, { skipTimeCheck, quiet })
  }
}

// Wrap runGoInsideOnce with up to 3 retries on graceful failure.
async function runGoInside ({ stillWanted = null } = {}) {
  if (goInsideBusy || penTraversalBusy) return // never enter the house mid-pen-traversal
  // Single chokepoint for "do not brute-force a walk home".
  // ~20 call sites can reach this function, several of them
  // autonomous (auto-sleep, idle wander, bedtime yields, post-activity cleanup),
  // and runGoInsideOnce() falls back to MANUAL walking when the pathfinder
  // cannot plan. From the igloo that is a ~235-block trek straight across the
  // modded lights by the sheep pen. Guarding every caller means missing one, so
  // the refusal lives here: beyond HOME_RADIUS this is a no-op, and getting back
  // is walk_route in reverse ("come home") over the roof garden.
  const goInsideDist = distanceFromHome()
  if (goInsideDist > HOME_RADIUS) {
    logEvent('go-inside', `refusing: ${goInsideDist.toFixed(0)}b from home — that would be an unmanaged cross-map walk. Use walk_route reverse ("come home").`)
    return
  }
  goInsideBusy = true
  const myGen = abortGen
  try {
    const startHP = bot.health ?? 20
    const startDeaths = deathCount
    await leaveFarmPortByPath(() => abortGen === myGen && (!stillWanted || stillWanted()))
    for (let attempt = 1; attempt <= 4; attempt++) {
      // Give way between attempts: a `stop`, or a caller that no longer needs
      // us inside (auto-sleep after the night skipped). The retries otherwise
      // hold the bot's controls for up to a minute and override everything
      // the operator sends (2026-09-28, twice, wedged in the doorway).
      if (attempt > 1 && (abortGen !== myGen || (stillWanted && !stillWanted()))) {
        logEvent('go-inside', `giving up before attempt ${attempt} — ${abortGen !== myGen ? 'stopped' : 'no longer needed'}`)
        return
      }
      try {
        await runGoInsideOnce()
        sendEmote(attempt === 1 ? 'headbang' : 'shrug')
        return
      } catch (err) {
        const hpDelta = startHP - (bot.health ?? 20)
        const deathDelta = deathCount - startDeaths
        if (!isGracefulDoorFailure(err, hpDelta, deathDelta)) {
          logEvent('go-inside', `no retry (hpDelta=${hpDelta}, deathDelta=${deathDelta}, msg="${err.message}")`)
          await resetToHouseSide(OUTSIDE_ORIENTATION)
          throw err
        }
        logEvent('go-inside', `attempt ${attempt} failed gracefully (${err.message})`)
        if (attempt === 4) {
          await resetToHouseSide(OUTSIDE_ORIENTATION)
          throw err
        }
        sendEmote('facepalm')
        if (banalPlatitudesOk()) say(pickLine(withPersonaSlot(RETRY_LINES, 'retry')))
        await sleep(500)
        await resetToHouseSide(OUTSIDE_ORIENTATION)
      }
    }
  } finally {
    goInsideBusy = false
  }
}

// Sheep-pen gate traversal. Same pattern as door procedures: orientation
// pads + manual control (NOT pathfinder). Pathfinder fails through the gate
// the same way it fails through the house door — it cycles open/close while
// trying to route through entity collisions, leaving the gate flickering
// open and letting sheep escape.
//
// Sequence:
//   1. Pathfind to outside pad. Verify on pad.
//   2. Face the gate. Wait for yaw convergence.
//   3. activate_block — open gate.
//   4. walk_until axis=z (axis-target stop) — momentum carries through.
//   5. activate_block — close gate.
//   6. Verify on inside pad.
//
// Total open-window: ~700ms. Sheep can't escape in that gap.
async function runGoIntoPen ({ skipActivate = false, allowNight = false } = {}) {
  const t = bot.time || {}
  if (!allowNight && (!t.isDay || (t.timeOfDay ?? 0) >= 11500)) {
    say(pickLine(withPersonaSlot(TOO_LATE_LINES, 'tooLate')))
    return
  }
  if (insideHouse()) {
    await runGoOutside('wool')
  }
  const startDeaths = deathCount
  logEvent('pen', 'entering pen')
  suppressLookAt(20000)
  penTraversalBusy = true
  try {

  // Strategy: pathfind to a "runway" tile NORTH of the plate, not the plate
  // itself (pathfinder lands offset, missing the plate's trigger zone).
  // From the runway we walk_until straight south through plate → gate → inside,
  // all in one continuous forward motion. The plate triggers the gate open
  // as the bot crosses z=573, and walk_until carries momentum through the
  // gate before the close-delay fires.
  await pathTo(PEN_RUNWAY, 0, 8000)
  if (deathCount > startDeaths) throw new Error('died en route to gate runway')

  // Always align x to gate center (-277.5). No tolerance — fence gap is tight.
  const p1 = bot.entity?.position
  logEvent('go-into-pen', `x-align start: x=${p1?.x.toFixed(2)}`)
  if (p1 && p1.x > -277.5) {
    await faceYaw(Math.PI / 2)  // west
    await walkUntilAxis({ axis: 'x', target: -277.5, direction: 'lte', maxMs: 2500 }).catch(() => {})
  } else if (p1 && p1.x < -277.5) {
    await faceYaw(-Math.PI / 2)  // east
    await walkUntilAxis({ axis: 'x', target: -277.5, direction: 'gte', maxMs: 2500 }).catch(() => {})
  }
  logEvent('go-into-pen', `x-align done: x=${bot.entity?.position?.x.toFixed(2)}`)

  // Face south.
  const yawResult = await faceYaw(Math.PI)
  if (!yawResult.ok) {
    throw new Error(`yaw didn't converge to south (got ${yawResult.yaw.toFixed(2)} rad)`)
  }
  logEvent('go-into-pen', `aligned at ${posStr(bot.entity.position)}, yaw south locked`)

  // Ensure the pen door is open before walking through. Idempotent: only
  // activates if closed, so it never toggles an already-open door shut. Every
  // attempt re-ensures open — retries must NOT assume the door was left open,
  // since failure cleanup closes it for sheep safety.
  const doorBlock = bot.blockAt(new Vec3(PEN_GATE.x, PEN_GATE.y, PEN_GATE.z))
  if (!doorBlock) throw new Error('pen door block not loaded')
  const opened = await ensurePenDoorOpen()
  logEvent('go-into-pen', `door open=${penDoorIsOpen()} (was meta=${doorBlock.metadata})`)
  if (!opened) throw new Error('pen door would not open — not walking into it')

  const origGetBlock = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = origGetBlock(pos)
    if (b && Math.floor(pos.x) === PEN_GATE.x && Math.floor(pos.z) === PEN_GATE.z &&
        pos.y >= PEN_GATE.y && pos.y <= PEN_GATE.y + 1) {
      b.shapes = []
    }
    return b
  }

  // Walk through the open gate.
  const walk = await walkUntilAxis({
    axis: 'z', target: 575.5, direction: 'gte', maxMs: 5000,
    bailOnDamage: true,
  })

  // Restore original getBlock.
  bot.world.getBlock = origGetBlock
  if (walk.died) throw new Error('died crossing gate')

  // Verify actual position — mineflayer desyncs on this modded server.
  const pFinal = bot.entity?.position
  if (!pFinal || pFinal.z < 574.5) {
    logEvent('go-into-pen', `walk said reached=${walk.reached} but z=${pFinal?.z.toFixed(2)} — failed`)
    throw new Error(`didn't clear gate (actual z=${pFinal?.z.toFixed(2)})`)
  }

  const atInside = verifyAtOrientation(PEN_INSIDE, 1.8, 1.2)
  logEvent('go-into-pen', `arrived ${posStr(bot.entity.position)} onPad=${atInside.ok}`)
  } finally {
    penTraversalBusy = false
  }
}

async function runEnterPen ({ allowNight = false } = {}) {
  const startHP = bot.health ?? 20
  const startDeaths = deathCount
  try {
    await runGoIntoPen({ allowNight })
    return
  } catch (err) {
    const hpDelta = startHP - (bot.health ?? 20)
    const deathDelta = deathCount - startDeaths
    if (!isGracefulDoorFailure(err, hpDelta, deathDelta)) throw err
    logEvent('enter-pen', `attempt 1 failed (${err.message}); retrying`)
    sendEmote('facepalm')
    if (banalPlatitudesOk()) say(pickLine(withPersonaSlot(RETRY_LINES, 'retry')))
    await ensurePenDoorClosed()
    await sleep(500)
    await pathTo(PEN_RUNWAY, 0, 6000).catch(() => {})
    try {
      await runGoIntoPen({ skipActivate: true, allowNight })
      return
    } catch (err2) {
      const hpDelta2 = startHP - (bot.health ?? 20)
      const deathDelta2 = deathCount - startDeaths
      if (!isGracefulDoorFailure(err2, hpDelta2, deathDelta2)) {
        await ensurePenDoorClosed()
        throw err2
      }
      logEvent('enter-pen', `attempt 2 failed (${err2.message}); retrying once more`)
      sendEmote('facepalm')
      await ensurePenDoorClosed()
      await sleep(500)
      await pathTo(PEN_RUNWAY, 0, 6000).catch(() => {})
      try {
        await runGoIntoPen({ skipActivate: true, allowNight })
      } catch (err3) {
        await ensurePenDoorClosed()
        logEvent('enter-pen', 'all 3 attempts failed, door ensured closed')
        throw err3
      }
    }
  }
}

async function runGoOutOfPen ({ skipActivate = false } = {}) {
  const startDeaths = deathCount
  if (!skipActivate) logEvent('pen', 'leaving pen')
  suppressLookAt(20000)
  penTraversalBusy = true
  try {

  // 1. Pathfind to the DEEP interior runway (z=577), not the door-adjacent
  //    PEN_INSIDE pad. The inside has no pressure plate (a plate would let the
  //    sheep open the door themselves), so the door is opened via activateBlock
  //    and crossed under momentum. Starting 3 blocks back lets the bot reach
  //    walking speed before the door threshold — from a standstill at the door
  //    it snags on the frame. Mirrors the entry runway.
  await pathTo(PEN_INSIDE_RUNWAY, 0, 8000)
  if (deathCount > startDeaths) throw new Error('died en route to pen-inside runway')

  // Always align x to gate center (-277.5).
  const p1 = bot.entity?.position
  logEvent('go-out-of-pen', `x-align start: x=${p1?.x.toFixed(2)}`)
  if (p1 && p1.x > -277.5) {
    await faceYaw(Math.PI / 2)  // west
    await walkUntilAxis({ axis: 'x', target: -277.5, direction: 'lte', maxMs: 2500 }).catch(() => {})
  } else if (p1 && p1.x < -277.5) {
    await faceYaw(-Math.PI / 2)  // east
    await walkUntilAxis({ axis: 'x', target: -277.5, direction: 'gte', maxMs: 2500 }).catch(() => {})
  }
  logEvent('go-out-of-pen', `aligned at ${posStr(bot.entity.position)}`)

  // 2. Face north (yaw = 0).
  const yawResult = await faceYaw(0)
  if (!yawResult.ok) {
    throw new Error(`yaw didn't converge to north (got ${yawResult.yaw.toFixed(2)} rad)`)
  }
  logEvent('go-out-of-pen', `yaw locked north at ${yawResult.yaw.toFixed(3)} rad`)

  // 3. Ensure the pen door is open before walking through. Idempotent: only
  //    activates if currently closed, so it never toggles an already-open door
  //    shut. Every attempt re-ensures open — retries must NOT assume the door
  //    was left open, since failure cleanup closes it for sheep safety.
  const doorBlock = bot.blockAt(new Vec3(PEN_GATE.x, PEN_GATE.y, PEN_GATE.z))
  if (!doorBlock) throw new Error('pen door block not loaded')
  const opened = await ensurePenDoorOpen()
  logEvent('go-out-of-pen', `door open=${penDoorIsOpen()} (was meta=${doorBlock.metadata})`)
  if (!opened) throw new Error('pen door would not open — not walking into it')

  const origGetBlock = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = origGetBlock(pos)
    if (b && Math.floor(pos.x) === PEN_GATE.x && Math.floor(pos.z) === PEN_GATE.z &&
        pos.y >= PEN_GATE.y && pos.y <= PEN_GATE.y + 1) {
      b.shapes = []
    }
    return b
  }

  // 4. Walk out north. Target z <= 571 — well clear of gate and plate.
  const walk = await walkUntilAxis({
    axis: 'z', target: 571, direction: 'lte', maxMs: 5000,
    bailOnDamage: true,
  })
  bot.world.getBlock = origGetBlock
  if (walk.died) throw new Error('died crossing gate')
  if (!walk.reached) {
    throw new Error(`didn't clear gate (z=${walk.z})`)
  }

  // 7. Verify.
  const atOutside = verifyAtOrientation(PEN_OUTSIDE, 1.5, 1.2)
  logEvent('pen', 'gate sequence success')
  logEvent('go-out-of-pen', `arrived ${posStr(bot.entity.position)} onPad=${atOutside.ok}`)
  } finally {
    penTraversalBusy = false
  }
}

async function runLeavePen () {
  const startHP = bot.health ?? 20
  const startDeaths = deathCount
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await runGoOutOfPen({ skipActivate: attempt > 1 })
      return
    } catch (err) {
      const hpDelta = startHP - (bot.health ?? 20)
      const deathDelta = deathCount - startDeaths
      if (!isGracefulDoorFailure(err, hpDelta, deathDelta)) throw err
      logEvent('leave-pen', `attempt ${attempt} failed (${err.message})`)
      if (attempt === 3) {
        // All attempts failed — ensure door is closed so sheep don't escape.
        await ensurePenDoorClosed()
        logEvent('leave-pen', 'all attempts failed, door ensured closed')
        throw err
      }
      sendEmote('facepalm')
      if (banalPlatitudesOk()) say(pickLine(withPersonaSlot(RETRY_LINES, 'retry')))
      await ensurePenDoorClosed()
      await sleep(500)
      await pathTo(PEN_INSIDE, 0, 6000).catch(() => {})
    }
  }
}

// Ensure shears are in inventory. Checks inventory first; if missing (broken),
// crafts a new pair from iron ingots in chest slot 45.
async function ensureShears () {
  const existing = bot.inventory.items().find(i => i.name === 'shears')
  if (existing) {
    logEvent('shear', 'shears already in inventory')
    return true
  }

  // Shears broke or missing — craft from iron ingots.
  logEvent('shear', 'crafting new shears')
  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
  const ironHad = await withKitchenChest(async (win) => {
    const ironStack = win.slots[CHEST_SLOTS.iron]
    if (!ironStack || ironStack.count < 2) return 0
    const emptySlot = findEmptyInvSlotInWindow(win, win.slots.length - 36)
    if (!emptySlot) throw new Error('inventory full')
    await twoClick(CHEST_SLOTS.iron, emptySlot.windowSlot)
    return ironStack.count
  })
  if (!ironHad) {
    logEvent('shear', 'need 2 iron ingots in chest slot 45')
    return false
  }
  logEvent('shear', `withdrew iron stack from chest slot 45 (had ${ironHad})`)

  // Craft shears: 2x2 grid, iron in slots 1 and 3 (diagonal top-left, bottom-right).
  // Player inventory window: slot 0 = result, 1-4 = 2x2 grid.
  // Grid layout: [1][2] / [3][4]. Shears recipe: iron in 1 and 4 (diagonal).
  await sweepCraftGridToInv()

  // Find iron in inventory and place 2 into the grid.
  const ironInv = bot.inventory.items().find(i => i.name === 'iron_ingot')
  if (!ironInv || ironInv.count < 2) {
    logEvent('shear', "iron didn't land in inventory")
    return false
  }

  // Left-click to pick up entire iron stack onto cursor, then right-click
  // each grid slot to place exactly 1, then left-click remaining back.
  // Slot 1 = top-left, slot 4 = bottom-right of the 2x2 grid.
  const ironWindowSlot = ironInv.slot
  await bot.clickWindow(ironWindowSlot, 0, 0) // left-click: pick up full stack
  await sleep(200)
  await bot.clickWindow(1, 1, 0) // right-click grid slot 1: places exactly 1
  await sleep(200)
  await bot.clickWindow(4, 1, 0) // right-click grid slot 4: places exactly 1
  await sleep(200)
  await bot.clickWindow(ironWindowSlot, 0, 0) // left-click: put remaining back
  await sleep(400)

  // Take the crafted shears from result slot 0.
  const resultSlot = bot.inventory.slots[0]
  if (!resultSlot) {
    logEvent('shear', 'no result in craft slot 0 after placing iron')
    logEvent('shear', 'craft produced nothing — recipe may differ')
    await sweepCraftGridToInv()
    return false
  }
  const dest = await takeOneCraft()
  if (dest < 0) {
    logEvent('shear', "couldn't pick up crafted shears")
    await sweepCraftGridToInv()
    return false
  }
  await sweepCraftGridToInv()
  logEvent('shear', 'crafted shears from 2 iron ingots')

  // Put remaining iron back in chest slot 45.
  const leftoverIron = bot.inventory.items().find(i => i.name === 'iron_ingot')
  if (leftoverIron) {
    try {
      await depositToChestSlot(leftoverIron.slot, CHEST_SLOTS.iron)
      logEvent('shear', `returned ${leftoverIron.count} iron to chest slot 45`)
    } catch (e) {
      logEvent('shear', `couldn't return iron: ${e.message}`)
    }
  }

  logEvent('shear', 'shears crafted')
  await pathTo(HOUSE_CENTER, 0, 10000)
  return true
}

// Shear all woolly sheep in the pen.
// Shearing holds the task lock so a reflex and a ctl shear can't run at once.
// Callers bump abortGen to preempt whatever was running, and that task's
// finally hasn't released the lock yet on this tick, so wait briefly for it.
async function runShearSheep () {
  const gen = abortGen
  let t = startTask('shear_sheep')
  for (let i = 0; !t.allowed && t.current !== 'shear_sheep' && i < 100; i++) {
    await sleep(100)
    if (abortGen !== gen) return // a stop (or a newer command) arrived while waiting
    t = startTask('shear_sheep')
  }
  if (!t.allowed) {
    logEvent('shear', `not starting: busy with ${t.current}`)
    say(t.current === 'shear_sheep' ? 'Already shearing, one flock at a time.' : BUSY_LINE(t.current))
    return
  }
  try { return await _runShearSheep() } finally { endTask('shear_sheep') }
}
async function _runShearSheep () {
  // Pre-flight: ensure we have shears before heading to the pen.
  const ready = await ensureShears()
  if (!ready) return

  if (!inPen()) {
    await runEnterPen()
    if (!inPen()) throw new Error('failed to enter pen')
  }

  // Equip shears.
  const shears = bot.inventory.items().find(i => i.name === 'shears')
  if (!shears) { logEvent('shear', 'no shears in inventory'); return }
  await bot.equip(shears, 'hand')
  logEvent('shear', 'shears equipped')

  // Find nearby sheep. Skip metadata-based wool check — modded server metadata
  // is unreliable. Just try to shear everything; activateEntity on a sheared
  // sheep simply does nothing.
  const me = bot.entity.position
  const sheep = Object.values(bot.entities).filter(e => {
    if (e.name !== 'sheep') return false
    return e.position.distanceTo(me) <= 20
  })

  if (!sheep.length) {
    logEvent('shear', 'no woolly sheep in pen')
    await clearHand()
    return
  }

  logEvent('shear', `shearing ${sheep.length} sheep`)
  let sheared = 0

  for (const s of sheep) {
    const current = bot.entities[s.id]
    if (!current) continue

    try {
      bot.pathfinder.setGoal(new goals.GoalNear(current.position.x, current.position.y, current.position.z, 2))
      for (let i = 0; i < 15; i++) {
        await sleep(400)
        if (!bot.pathfinder.isMoving()) break
      }
      await bot.activateEntity(current)
      sheared++
      logEvent('shear', `sheared sheep ${s.id}`)
      await sleep(300)
    } catch (e) {
      logEvent('shear', `failed on ${s.id}: ${e.message}`)
    }
  }

  // Sweep pen floor to pick up wool drops.
  logEvent('shear', `sheared ${sheared}, sweeping pen`)
  await clearHand()
  const PEN_X_MIN = -281, PEN_X_MAX = -275, PEN_Z_MIN = 575, PEN_Z_MAX = 578
  for (let z = PEN_Z_MIN; z <= PEN_Z_MAX; z++) {
    const eastToWest = z % 2 === 1
    const startX = eastToWest ? PEN_X_MAX : PEN_X_MIN
    const endX = eastToWest ? PEN_X_MIN : PEN_X_MAX
    const step = eastToWest ? -1 : 1
    for (let x = startX; eastToWest ? x >= endX : x <= endX; x += step) {
      try {
        await pathTo({ x, y: 64, z }, 0, 3000)
      } catch (_) {}
    }
  }

  logEvent('shear', `sheared ${sheared} sheep — heading to stash`)
  await ensureInsideHouse()

  // Stash wool in the kitchen chest.
  const woolItems = bot.inventory.items().filter(i => i.name === 'wool')
  if (woolItems.length) {
    await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 8000)
    const chestBlock = blockAtPos(KITCHEN_CHEST)
    if (chestBlock) {
      try {
        await withContainer(chestBlock, async (win) => {
          for (const w of bot.inventory.items().filter(i => i.name === 'wool')) {
            await win.deposit(w.type, w.metadata, w.count)
          }
        })
        const total = woolItems.reduce((s, w) => s + w.count, 0)
        logEvent('shear', `stashed ${total} wool`)
      } catch (e) {
        logEvent('shear', `stash failed: ${e.message}`)
      }
    }
  }

  await clearHand()
}

// Bake bread. Two-stage Pam's HarvestCraft recipe driven by raw inventory-
// window clicks because the ingredients and tools all report as `unknown` in
// mineflayer's item registry.
//
// Kitchen chest (-266, 67, 569) slot layout (persistent convention).
// Single 27-slot chest (3 rows x 9 cols). Was a 54-slot double chest at
// (-267, 67, 569) until the left half was removed 2026-05-30 — that renumbered
// every slot below and shifted the chest block one east, so the coords moved too.
//    7 = "pot" — salt-making station, user-managed; DO NOT TOUCH (not in CHEST_SLOTS).
//                Moved 0 → 6 (2026-05-30), then 6 → 7 (2026-08-08).
//    8 = bakeware            (reusable, returns here after craft)
//   16 = fresh water         (user keeps topped up)
//   17 = mixing bowl         (reusable, returns here after craft)
//   18 = iron ingots
//   24 = bread               (finished-loaf storage)
//   25 = salt                (user keeps topped up; moved from slot 7 on 2026-08-08)
//   26 = wheat flour         (user keeps topped up)
//
// Bot inventory slot-index convention (mineflayer): main 9-35, hotbar 36-44.
// In the player's own window, these map to window slots 9-44 unchanged;
// slots 0-4 are the result + 2x2 craft grid.
const KITCHEN_CHEST = HARVEST_WAYPOINTS.kitchen_chest
const CHEST_APPROACH_POS = { x: -267, y: 65, z: 570 }
const CHEST_SLOTS = { water: 16, salt: 25, flour: 26, bowl: 17, bakeware: 8, iron: 18 }

async function openChest () {
  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 8000)
  return openContainerAt(KITCHEN_CHEST, { label: 'kitchen chest' })
}
// Walk to the kitchen chest, run fn(win), always close.
async function withKitchenChest (fn) {
  const win = await openChest()
  try { return await fn(win) } finally { try { win.close() } catch (_) {} }
}

// Pick up from window slot A, drop into window slot B. Raw mode-0 clicks,
// no registry lookup — works for modded unknown items.
//
// Pause between clicks: this modded Forge server gets angry with back-to-back
// clicks and responds with `Server rejected transaction` which leaves the
// client/server windows desynced (ingredients end up in random slots, stacks
// vanish, etc.). ~150ms per click is enough to keep things sane.
async function twoClick (winSlotA, winSlotB, pauseMs = 400) {
  await bot.clickWindow(winSlotA, 0, 0)
  await sleep(pauseMs)
  await bot.clickWindow(winSlotB, 0, 0)
  await sleep(pauseMs)
}

function findEmptyInvSlotInWindow (win, containerSize) {
  // First empty player-inventory slot (main 9-35 first, then hotbar 36-44).
  // Window indexes: containerSize + (invSlot - 9) for 9..44.
  for (let invSlot = 9; invSlot <= 44; invSlot++) {
    const wi = containerSize + (invSlot - 9)
    if (!win.slots[wi]) return { invSlot, windowSlot: wi }
  }
  return null
}


async function depositToChestSlot (invSlot, chestSlot) {
  const win = await openChest()
  try {
    const containerSize = win.slots.length - 36
    const winSrc = containerSize + (invSlot - 9)
    if (!win.slots[winSrc]) throw new Error(`inv slot ${invSlot} is empty`)
    if (win.slots[chestSlot]) throw new Error(`chest slot ${chestSlot} already occupied`)
    await twoClick(winSrc, chestSlot)
  } finally {
    win.close()
  }
}

// Mode controls which stages runBake performs:
//   'both'  — full pipeline (default): mix dough + bake bread
//   'dough' — only mix dough; deposit it to chest slot 21
//   'bread' — only bake bread; pull dough from chest slot 21
// ---- Bake-routine helpers ----
//
// These are shared between dough, bread, and combined flows. Design notes:
//
// - **Single-click crafting, not shift-click.** Shift-click on a modded recipe
//   result desyncs mineflayer's slot tracker badly — ingredients stay visible
//   in the grid even after the server consumes them, finished products land
//   in invisible inventory slots, and subsequent clicks hit ghost state. A
//   single click picks up one craft into cursor; we drop it into a real inv
//   slot the server and client both agree on; repeat. Slower but 100% sync'd.
//
// - **Clear grid BEFORE starting.** A previous aborted run may have left items
//   in slots 0-4 of the player inventory. If we just plow ahead, they'll get
//   overwritten or spill on window close. `sweepCraftGridToInv` handles this.
//
// - **Pre-flight chest validation.** Before any craft, we verify exact slot
//   contents: 22/23/24 have ingredients with count ≥ N, 25 holds bowl (count=1),
//   26 holds bakeware (count=1). If anything's wrong, we chat a specific error
//   and abort before touching anything.
//
// - **Explicit slot positions per stage.** Dough needs 4 specific inv slots
//   for flour/salt/water/bowl. Bread needs 2 slots for dough/bakeware. The
//   slots are constants and we assert they're empty before staging.

// Sweep any items in craft grid (window slots 0-4) of the player inventory
// back to the first empty main-inv slot each. Call this at routine start AND
// in the finally block. Grid contents spill to the ground when the inv closes.
async function sweepCraftGridToInv () {
  for (const gridSlot of [1, 2, 3, 4, 0]) {
    const it = bot.inventory.slots[gridSlot]
    if (!it) continue
    let dest = -1
    for (let s = 9; s <= 44; s++) {
      if (!bot.inventory.slots[s]) { dest = s; break }
    }
    if (dest < 0) {
      logEvent('bake', `sweep: no empty inv slot for grid slot ${gridSlot}`)
      return
    }
    try { await twoClick(gridSlot, dest) }
    catch (e) { logEvent('bake', `sweep twoClick fail slot ${gridSlot}: ${e.message}`) }
  }
}

// Move any items currently in the requested slots out to the first empty
// slot elsewhere. Preserves their presence in inventory — just relocates.
// Use this instead of failing when a reserved slot is occupied.
async function evacuateSlots (slots, context) {
  for (const src of slots) {
    if (!bot.inventory.slots[src]) continue
    // Find an empty destination that ISN'T one of our other reserved slots.
    let dest = -1
    for (let s = 9; s <= 44; s++) {
      if (slots.includes(s)) continue
      if (!bot.inventory.slots[s]) { dest = s; break }
    }
    if (dest < 0) {
      throw new Error(`[${context}] can't evacuate slot ${src} — no free space`)
    }
    try {
      await twoClick(src, dest)
    } catch (e) {
      throw new Error(`[${context}] evacuate ${src}→${dest} failed: ${e.message}`)
    }
  }
}

// Read kitchen chest and validate required slot contents. `needs` is an array
// of { chestSlot, minCount, role }. Throws with a specific error if anything
// is missing or wrong. Returns a map of role → count so the caller can size
// the batch.
async function validateKitchenState (needs) {
  const counts = {}
  const win = await openChest()
  try {
    for (const req of needs) {
      const it = win.slots[req.chestSlot]
      if (!it) {
        throw new Error(`${req.role} missing from chest slot ${req.chestSlot}`)
      }
      if (it.count < req.minCount) {
        throw new Error(`${req.role} at slot ${req.chestSlot} has only ${it.count} (need ${req.minCount})`)
      }
      counts[req.role] = it.count
    }
  } finally {
    win.close()
  }
  return counts
}

// Take one crafted output from the result slot into the first empty inv slot.
// Returns the destination inv slot on success, or -1 if the result slot was
// empty at the time of the click.
async function takeOneCraft () {
  let dest = -1
  for (let s = 9; s <= 44; s++) {
    if (!bot.inventory.slots[s]) { dest = s; break }
  }
  if (dest < 0) throw new Error('inventory full during craft')
  // Click pickup on result slot 0.
  const beforeResult = bot.inventory.slots[0]
  if (!beforeResult) return -1
  try {
    await bot.clickWindow(0, 0, 0)
    await sleep(200)
    await bot.clickWindow(dest, 0, 0)
    await sleep(200)
  } catch (e) {
    // Retry once after a longer pause
    await sleep(500)
    await bot.clickWindow(0, 0, 0)
    await sleep(300)
    await bot.clickWindow(dest, 0, 0)
    await sleep(300)
  }
  return dest
}

async function runBake (mode = 'both') {
  const task = beginTask('bake', mode, { busyLine: BUSY_LINE })
  if (!task.allowed) return
  try {
    // -- 1. Move near the chest so clicks reach (pathfinder safe indoors). --
    await ensureInsideHouse()
    bot.pathfinder.setGoal(new goals.GoalNear(
      CHEST_APPROACH_POS.x, CHEST_APPROACH_POS.y, CHEST_APPROACH_POS.z, 1,
    ))
    for (let i = 0; i < 20; i++) {
      await sleep(500)
      if (!bot.pathfinder.isMoving()) break
    }

    // -- 2. Sweep any leftover items in the 2x2 craft grid. A prior aborted
    //       run may have left tools/ingredients there; they'll spill on
    //       window close if we don't rescue them first.
    await sweepCraftGridToInv()
    await sleep(300)

    // -- 3. Pre-flight validation — read kitchen chest and assert every slot
    //       we'll touch has what we expect. Fail fast with a specific error.
    let batchSize = 0
    {
      const needs = []
      if (mode === 'dough' || mode === 'both') {
        needs.push(
          { chestSlot: CHEST_SLOTS.flour, minCount: 1, role: 'flour' },
          { chestSlot: CHEST_SLOTS.salt,  minCount: 1, role: 'salt' },
          { chestSlot: CHEST_SLOTS.water, minCount: 1, role: 'water' },
          { chestSlot: CHEST_SLOTS.bowl,  minCount: 1, role: 'bowl' },
        )
      }
      if (mode === 'bread' || mode === 'both') {
        needs.push({ chestSlot: CHEST_SLOTS.bakeware, minCount: 1, role: 'bakeware' })
      }
      if (mode === 'bread') {
        needs.push({ chestSlot: CHEST_SLOTS.dough, minCount: 1, role: 'dough' })
      }
      const counts = await validateKitchenState(needs)
      if (mode === 'dough' || mode === 'both') {
        batchSize = Math.min(counts.flour, counts.salt, counts.water, 64)
      } else if (mode === 'bread') {
        batchSize = counts.dough
      }
    }

    logEvent('bake-bread', `${mode === 'dough' ? 'mixing' : 'baking'} up to ${batchSize}`)

    // Shared state: where the dough ends up (either from mix stage or pulled
    // from chest slot 21 in bread-only mode).
    let doughSlot = -1

    // ==============================================================
    //  DOUGH STAGE — load 4 ingredients in the 2x2, craft one at a
    //  time, stack outputs in an inventory slot. Never shift-click.
    // ==============================================================
    if (mode === 'dough' || mode === 'both') {
      // Dedicated inv slots for each ingredient + bowl. Kept explicit so we
      // know exactly which window slots to click. Recipe is symmetric, so
      // positional assignment in the grid doesn't matter.
      const INV_FLOUR = 9, INV_SALT = 10, INV_WATER = 11, INV_BOWL = 12
      const INV_DOUGH = 14  // where crafted dough stacks up
      await evacuateSlots([INV_FLOUR, INV_SALT, INV_WATER, INV_BOWL, INV_DOUGH], 'dough-stage')

      // Pull all ingredients + bowl in ONE chest open (fewer window-id swaps).
      {
        const win = await openChest()
        try {
          const containerSize = win.slots.length - 36
          const winFor = (s) => containerSize + (s - 9)
          for (const [chestSlot, invSlot] of [
            [CHEST_SLOTS.flour, INV_FLOUR],
            [CHEST_SLOTS.salt,  INV_SALT],
            [CHEST_SLOTS.water, INV_WATER],
            [CHEST_SLOTS.bowl,  INV_BOWL],
          ]) {
            if (!win.slots[chestSlot]) throw new Error(`chest slot ${chestSlot} empty at dough stage`)
            await twoClick(chestSlot, winFor(invSlot))
          }
        } finally {
          win.close()
        }
      }
      await sleep(600)  // let window-close settle

      // Load the 2x2 grid.
      await twoClick(INV_FLOUR, 1)
      await twoClick(INV_SALT, 2)
      await twoClick(INV_WATER, 3)
      await twoClick(INV_BOWL, 4)
      await sleep(500)

      // Shift-click the result slot to batch-craft all doughs at once. On
      // this modded server, shift-click triggers Pam's HarvestCraft to run
      // the recipe against the full stacks in the grid — consuming N of
      // each ingredient and producing N dough. Single-click doesn't trigger
      // batch crafting (confirmed 2026-05-13).
      //
      // The downside: mineflayer's slot tracker desyncs — it still shows
      // the grid full and the result empty. We work around that by
      // explicitly sweeping the grid after, and relying on the in-game
      // outcome being correct.
      await bot.clickWindow(0, 0, 1)  // shift-click result slot
      await sleep(900)
      logEvent('bake', `dough shift-clicked batch=${batchSize}`)

      // Sweep any residue from the grid (if bowl survived, or partial dough).
      // Without this, anything in grid slots 1-4 spills to the ground when
      // the inventory window closes.
      await sweepCraftGridToInv()
      await sleep(400)

      // Force a state resync by opening the chest. Mineflayer's slot tracker
      // lies after shift-click on modded recipes — opening a container pulls
      // fresh state from the server so we can actually see the dough stack
      // and any returned bowl.
      let bowlSlot = -1
      doughSlot = -1
      {
        const win = await openChest()
        try {
          const containerSize = win.slots.length - 36
          for (let invSlot = 9; invSlot <= 44; invSlot++) {
            const wi = containerSize + (invSlot - 9)
            const it = win.slots[wi]
            if (!it || it.name !== 'unknown') continue
            if (it.count === 1 && bowlSlot < 0) bowlSlot = invSlot
            else if (it.count >= 2 && doughSlot < 0) doughSlot = invSlot
          }
        } finally {
          win.close()
        }
      }
      if (doughSlot < 0) throw new Error('no dough found after mix stage')
      await sleep(500)

      // Return mixing bowl BEFORE pulling bakeware so we never hold both.
      if (bowlSlot >= 0) {
        try { await depositToChestSlot(bowlSlot, CHEST_SLOTS.bowl) }
        catch (e) { logEvent('bake', `couldn't return bowl: ${e.message}`) }
        await sleep(400)
      }

      // If we're only mixing, stash the dough to chest slot 21 and stop.
      if (mode === 'dough') {
        try { await depositToChestSlot(doughSlot, CHEST_SLOTS.dough) }
        catch (e) { logEvent('bake', `couldn't stash dough: ${e.message}`) }
        const doughCount = bot.inventory.slots[doughSlot]?.count || 'some'
        logEvent('bake-bread', `dough mixed: ${doughCount} stashed in slot 21`)
        logEvent('bake', `dough done`)
        return
      }
    }

    // ==============================================================
    //  BREAD STAGE — dough + bakeware → bread. Single-click crafting
    //  just like dough stage.
    // ==============================================================

    // If we skipped the dough stage, pull dough from chest slot 21.
    if (mode === 'bread') {
      const INV_DOUGH = 14
      await evacuateSlots([INV_DOUGH], 'bread-stage/dough-pull')
      {
        const win = await openChest()
        try {
          const containerSize = win.slots.length - 36
          if (!win.slots[CHEST_SLOTS.dough]) throw new Error('no dough in chest slot 21')
          await twoClick(CHEST_SLOTS.dough, containerSize + (INV_DOUGH - 9))
        } finally {
          win.close()
        }
      }
      await sleep(600)
      doughSlot = INV_DOUGH
    }

    // Pull bakeware into a dedicated slot.
    const INV_BAKE = 13
    const INV_BREAD_OUT = 15  // where finished bread stacks up
    await evacuateSlots([INV_BAKE, INV_BREAD_OUT], 'bread-stage')
    {
      const win = await openChest()
      try {
        const containerSize = win.slots.length - 36
        if (!win.slots[CHEST_SLOTS.bakeware]) throw new Error('bakeware missing from chest slot 26')
        await twoClick(CHEST_SLOTS.bakeware, containerSize + (INV_BAKE - 9))
      } finally {
        win.close()
      }
    }
    await sleep(600)

    // Load dough (cell 1) + bakeware (cell 2) into the 2x2 grid.
    await twoClick(doughSlot, 1)
    await twoClick(INV_BAKE, 2)
    await sleep(500)

    // Shift-click the result to batch-craft all breads (same reason as dough).
    await bot.clickWindow(0, 0, 1)
    await sleep(900)
    logEvent('bake', `bread shift-clicked`)

    // Sweep residue from the grid — bakeware may or may not have survived.
    await sweepCraftGridToInv()
    await sleep(400)

    // Force resync via chest open so we can see the bread + bakeware.
    {
      const win = await openChest()
      try { /* just opening is enough to force a state pull */ }
      finally { win.close() }
    }
    await sleep(500)

    const bakewareLeft = bot.inventory.items().find(i => i.name === 'unknown' && i.count === 1)
    if (bakewareLeft) {
      try { await depositToChestSlot(bakewareLeft.slot, CHEST_SLOTS.bakeware) }
      catch (e) { logEvent('bake', `couldn't return bakeware: ${e.message}`) }
      await sleep(400)
    }

    let deposited = 0
    try {
      const b = blockAtPos(KITCHEN_CHEST)
      const win = await bot.openContainer(b)
      try {
        const breads = bot.inventory.items().filter(i => i.name === 'bread')
        for (const it of breads) {
          if (deposited >= 64) break
          const take = Math.min(it.count, 64 - deposited)
          try {
            await win.deposit(it.type, it.metadata, take)
            deposited += take
          } catch (_) { break }
        }
      } finally { win.close() }
    } catch (e) {
      logEvent('bake', `bread stash skip: ${e.message}`)
    }

    const breadOnHand = bot.inventory.items().filter(i => i.name === 'bread').reduce((s, i) => s + i.count, 0)
    const breadTotal = deposited + breadOnHand
    logEvent('bake-bread', `done: ${breadTotal} bread, ${deposited} stashed, ${breadOnHand} on hand`)
    logEvent('bake', `bread=${breadTotal} stashed=${deposited} onhand=${breadOnHand}`)
  } catch (e) {
    logEvent('bake-error', e.message)
    logEvent('bake-bread', `failed: ${e.message}`)
  } finally {
    // Last-chance cleanup — sweep grid before exiting. Anything left in the
    // 2x2 (or result slot) will fall on the ground when the next window
    // event closes the inventory.
    try { await sweepCraftGridToInv() } catch (_) {}
    task.end()
    bot.pathfinder.setGoal(null)
  }
}

// Foods this server actually lets the bot eat, best-first. NEVER includes wheat
// (inedible — eating it was the old slot-44 bug).
const EDIBLE_FOODS = [
  'baked_potato', 'bread', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken',
  'cooked_mutton', 'cooked_rabbit', 'cooked_cod', 'cooked_salmon', 'cooked_fish',
  'mushroom_stew', 'rabbit_stew', 'beetroot_soup', 'apple', 'carrot',
  'golden_carrot', 'melon', 'cookie', 'pumpkin_pie',
  'potato',
]
// Eat one real food item and VERIFY it registered. autoEat is unreliable here —
// its eat() resolves on the finish animation without the server applying hunger —
// so drive the eat by hand and confirm bot.food actually rose before claiming success.
async function eatSomething () {
  if ((bot.food ?? 20) >= 20) return `Already full (${bot.food}/20).`
  const before = bot.food
  for (const name of EDIBLE_FOODS) {
    const item = bot.inventory.items().find(i => i.name === name)
    if (!item) continue
    await bot.equip(item, 'hand')
    const start = bot.food
    bot.activateItem() // hold right-click; server consumes after the use duration
    await sleep(1800)  // bread/potato eat is ~1.6s — hold through completion
    try { bot.deactivateItem() } catch (_) {}
    if ((bot.food ?? 0) > start) {
      await clearHand().catch(() => {})
      return `Ate ${item.displayName || name}. Food ${before}→${bot.food}/20.`
    }
    // Didn't register (interrupted or refused) — try the next food type.
  }
  await clearHand().catch(() => {})
  throw new Error(`could not eat — food stayed at ${bot.food}/20`)
}

// Which nameless items stash_unknown moves to the kitchen chest: the truly
// unknown ones, plus modded discs, which go back to their own home slots.
// Other items the code knows by type (KNOWN_MODDED_ITEMS) stay in the pack.
function isStashableUnknown (it) {
  if (!it || it.name !== 'unknown') return false
  return isRecordItem(it) || !knownItemName(it)
}

// Deposit nameless modded items from the bot's inventory into the kitchen
// chest. Used to clear modded items that auto-eat / equip-by-name can't handle.
async function runStashUnknown () {
  const kept = bot.inventory.items().filter(i => knownItemName(i) && !isRecordItem(i) && !isApiaristPiece(i))
  const keptText = kept.length ? ` Kept ${kept.map(i => `${i.count} ${itemLabel(i)}`).join(', ')}.` : ''
  const unknowns = bot.inventory.items().filter(isStashableUnknown)
  if (!unknowns.length) {
    logEvent('stash', 'no unknown items')
    if (kept.length) say(`Nothing unknown to stash.${keptText}`)
    return
  }
  logEvent('stash', `stashing ${unknowns.length} unknown stack(s)`)
  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

  const chestBlock = blockAtPos(KITCHEN_CHEST)
  if (!chestBlock) throw new Error('kitchen chest not reachable')

  const win = await bot.openContainer(chestBlock)
  let deposited = 0
  let remaining = 0
  const discs = []
  // Two-click deposit. `win.deposit` rejects modded items whose numeric type
  // isn't in mineflayer's 1.12.2 registry ("Invalid itemType"); shift-click
  // (mode=1) desyncs the Forge server's transaction id. Pick-up + place into
  // an empty chest slot uses mode=0 which the server accepts.
  const containerSlotCount = win.slots.length - 36
  const invStart = containerSlotCount
  // Record home slots stay free for their own discs: a disc goes to its home
  // slot when that is empty, and nothing else is placed in any home slot.
  const homes = new Set(Object.values(RECORD_HOME_SLOTS))
  const unknownInvSlots = []
  for (let i = invStart; i < win.slots.length; i++) {
    if (isStashableUnknown(win.slots[i])) unknownInvSlots.push(i)
  }
  for (const src of unknownInvSlots) {
    const it = win.slots[src]
    if (!it) continue
    const count = it.count
    const recName = recordKey(it)
    const homeSlot = recName ? RECORD_HOME_SLOTS[recName] : null
    let destSlot = (homeSlot != null && homeSlot < containerSlotCount && !win.slots[homeSlot]) ? homeSlot : -1
    for (let j = 0; destSlot < 0 && j < containerSlotCount; j++) {
      if (!win.slots[j] && !homes.has(j)) destSlot = j
    }
    if (destSlot < 0) {
      remaining += count
      logEvent('stash', `no empty chest slot for inv slot ${src}`)
      continue
    }
    try {
      await bot.clickWindow(src, 0, 0)
      await bot.clickWindow(destSlot, 0, 0)
      if (recName) {
        discs.push(RECORD_INFO[recName]?.title || recName)
        logEvent('stash', `${recName} → chest slot ${destSlot}${destSlot === homeSlot ? ' (its home)' : ''}`)
      } else deposited += count
    } catch (e) {
      remaining += count
      logEvent('stash', `two-click fail src=${src} dest=${destSlot}: ${e.message}`)
      try { await bot.clickWindow(-999, 0, 0) } catch (_) {}
    }
  }
  win.close()
  const parts = []
  if (discs.length) parts.push(`Put ${discs.join(' and ')} back in the chest.`)
  if (deposited > 0) parts.push(`Stashed ${deposited} unknown items.`)
  parts.push(remaining > 0 ? `${remaining} didn't fit.` : 'Pockets clear of unknowns.')
  const msg = parts.join(' ') + keptText
  say(msg)
  logEvent('stash', `deposited=${deposited} remaining=${remaining}`)
}

function getJunkItems (filterNames) {
  const inv = bot.inventory.items()
  if (filterNames && filterNames.length) {
    return inv.filter(i => filterNames.includes(i.name))
  }
  // Records are never junk — each has its own assigned home slot in the chest
  // (see RECORD_HOME_SLOTS) and is handled by the jukebox routines.
  return inv.filter(i => i.name !== 'unknown' && !TRASH_ITEMS.has(i.name) && !ROUTINE_ITEMS.has(i.name) && !i.name.startsWith('record_'))
}

const STASH_JUNK_LINES = [
  { text: 'Time to empty my pockets. Some of this has been in there a while.',  weight: (s) => s.charm + s.snark },
  { text: 'Stashing the junk. My inventory has standards, and these items do not meet them.', weight: (s) => s.snark + s.focus },
  { text: 'Pockets need emptying. I have been carrying things I do not remember acquiring.', weight: (s) => s.curiosity + s.charm },
  { text: 'Junk in the trunk. Depositing now.',                                              weight: (s) => s.focus },
  { text: 'Time for an inventory audit. Some of this is deeply suspect.',                    weight: (s) => s.snark + s.curiosity },
]
const STASH_JUNK_DONE_LINES = [
  { text: 'Stashed {deposited}. Pockets feel lighter. Emotionally, too.',       weight: (s) => s.charm + s.snark },
  { text: 'Deposited {deposited}. My inventory has been cleansed.',             weight: (s) => s.focus + s.charm },
  { text: '{deposited} items stashed. I feel more aerodynamic already.',        weight: (s) => s.curiosity + s.snark },
]
const STASH_JUNK_EMPTY_LINES = [
  { text: 'No junk to stash. My pockets are pristine.',                         weight: (s) => s.focus + s.charm },
  { text: 'Pockets are clean. Nothing suspect on me.',                          weight: (s) => s.snark },
  { text: 'I checked — no junk. I am offended you assumed otherwise.',          weight: (s) => s.snark + s.curiosity },
]

async function runStashJunk (filterNames) {
  const junk = getJunkItems(filterNames)
  if (!junk.length) {
    say(pickLine(withPersonaSlot(STASH_JUNK_EMPTY_LINES, 'stashJunkEmpty')))
    return
  }

  const label = filterNames?.length
    ? filterNames.join(', ')
    : junk.map(i => `${i.count}× ${i.name}`).join(', ')
  say(pickLine(withPersonaSlot(STASH_JUNK_LINES, 'stashJunk')))
  logEvent('stash-junk', `starting: ${label}`)

  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

  const chestBlock = blockAtPos(KITCHEN_CHEST)
  if (!chestBlock) throw new Error('kitchen chest not reachable')

  const win = await bot.openContainer(chestBlock)
  let deposited = 0
  let remaining = 0
  try {
    const refreshedJunk = getJunkItems(filterNames)
    for (const it of refreshedJunk) {
      try {
        await win.deposit(it.type, it.metadata, it.count)
        deposited += it.count
      } catch (e) {
        logEvent('stash-junk', `deposit fail ${it.name}: ${e.message}`)
        remaining += it.count
      }
    }
  } finally { win.close() }

  say(pickLine(withPersonaSlot(STASH_JUNK_DONE_LINES, 'stashJunkDone'), { deposited }))
  logEvent('stash-junk', `deposited=${deposited} remaining=${remaining}`)
}

// Holds the task lock so it can't craft in the grid a harvest is using.
async function runStashWheat () {
  const t = startTask('stash_wheat')
  if (!t.allowed) { say(BUSY_LINE(t.current)); return }
  try { return await _runStashWheat() } finally { endTask('stash_wheat') }
}
async function _runStashWheat () {
  const onHand = bot.inventory.items().filter(i => i.name === 'wheat').reduce((s, i) => s + i.count, 0)
  if (!onHand) { say('No wheat in my pockets.'); return }
  say(`Crafting ${onHand} wheat into plant balls…`)

  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

  const cr = await craftPlantBalls({ ingredient: 'wheat', keepCount: 0, maxBalls: Infinity })
  if (cr.crafted > 0) {
    const r = await depositToHopper('unknown', { keep: 0 })
    say(`Crafted ${cr.crafted} plant balls, sent to the hopper.`)
    logEvent('stash-wheat', `crafted=${cr.crafted} deposited=${r.deposited}`)
  } else {
    say('Not enough wheat to craft plant balls.')
    logEvent('stash-wheat', 'no plant balls crafted')
  }
}

// Deposit one or more item names. Items not present are silently skipped.
// Routing: wheat AND wheat_seeds → craft plant balls → hopper (raw grain jams
// the intake); everything else → kitchen chest.
// `bread` and `baked_potato` are kept to their stack limits; all others go fully.
// quiet: no chat line (the bot's own overflow deposits; the log still records it).
async function runDepositNamed (names, { quiet = false } = {}) {
  const KEEP_BREAD = 64
  const KEEP_BAKED = 128
  const KEEPS = { bread: KEEP_BREAD, baked_potato: KEEP_BAKED }

  const inv = bot.inventory.items()
  const present = names.filter(n => inv.some(i => i.name === n))
  if (!present.length) {
    if (!quiet) say(`Nothing to deposit — none of ${names.join(', ')} on hand.`)
    return
  }

  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

  const summary = []

  // wheat → craft plant balls → hopper
  if (names.includes('wheat') && countOnHand('wheat') >= 8) {
    try {
      const cr = await craftPlantBalls({ ingredient: 'wheat', keepCount: 0, maxBalls: Infinity })
      if (cr.crafted > 0) {
        const r = await depositToHopper('unknown', { keep: 0 })
        summary.push(`wheat: crafted ${cr.crafted} plant balls → hopper (${r.deposited})`)
        logEvent('deposit-named', `wheat → ${cr.crafted} balls → hopper: deposited=${r.deposited}`)
      }
    } catch (e) {
      logEvent('deposit-named', `wheat craft failed: ${e.message}`)
    }
  }

  // wheat_seeds → craft plant balls → hopper
  if (names.includes('wheat_seeds') && countOnHand('wheat_seeds') >= 8) {
    try {
      const craftResult = await craftPlantBalls({ keepCount: 0, maxBalls: Infinity })
      summary.push(`wheat_seeds: crafted ${craftResult.crafted} plant balls`)
      if (craftResult.crafted > 0) {
        const r = await depositToHopper('unknown', { keep: 0 })
        summary.push(`plant_balls: ${r.deposited} → hopper`)
        logEvent('deposit-named', `plant balls → hopper: deposited=${r.deposited}`)
      }
    } catch (e) {
      logEvent('deposit-named', `seed craft/deposit failed: ${e.message}`)
      summary.push(`wheat_seeds: craft failed (${e.message})`)
    }
  } else if (names.includes('wheat_seeds') && countOnHand('wheat_seeds') > 0) {
    summary.push(`wheat_seeds: ${countOnHand('wheat_seeds')} on hand, fewer than 8 (kept)`)
  }

  // everything else → kitchen chest
  const toChest = names.filter(n => n !== 'wheat' && n !== 'wheat_seeds')
  if (toChest.length && toChest.some(n => inv.some(i => i.name === n))) {
    const chestBlock = blockAtPos(KITCHEN_CHEST)
    if (!chestBlock) throw new Error('kitchen chest not reachable')
    const win = await bot.openContainer(chestBlock)
    try {
      for (const name of toChest) {
        const stacks = bot.inventory.items().filter(i => i.name === name)
        const onHand = stacks.reduce((s, i) => s + i.count, 0)
        if (!onHand) continue
        const keep = KEEPS[name] ?? 0
        let toDeposit = Math.max(0, onHand - keep)
        if (toDeposit === 0) { summary.push(`${name}: all kept`); continue }
        let deposited = 0
        for (const it of stacks) {
          if (toDeposit <= 0) break
          const take = Math.min(it.count, toDeposit)
          try { await win.deposit(it.type, it.metadata, take); deposited += take; toDeposit -= take }
          catch (e) { logEvent('deposit-named', `${name} fail: ${e.message}`); break }
        }
        summary.push(`${name}: ${deposited}${keep ? ` (kept ${onHand - deposited})` : ''}`)
      }
    } finally { win.close() }
  }

  const msg = summary.length ? `Deposited — ${summary.join('; ')}.` : `Nothing deposited.`
  if (!quiet) say(msg)
  logEvent('deposit-named', summary.join('; '))
}

// Stash everything. Wheat + seeds → craft plant balls → hopper (raw grain
// jams the intake); everything else → kitchen chest
// (keeping baked_potato/shears at their limits).
// Uses win.deposit for known items and two-click for unknown/modded items.
const STASH_ALL_KEEP = { baked_potato: 128, shears: 1 }
async function runStashAll () {
  const inv = bot.inventory.items()
  if (!inv.length) { say('Pockets already empty.'); return }
  say('Stashing everything…')

  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)

  // Wheat + seeds → craft plant balls → hopper
  if (countOnHand('wheat') >= 8 || countOnHand('wheat_seeds') >= 8) {
    try {
      if (countOnHand('wheat') >= 8) {
        const wr = await craftPlantBalls({ ingredient: 'wheat', keepCount: 0, maxBalls: Infinity })
        if (wr.crafted > 0) logEvent('stash-all', `crafted ${wr.crafted} plant balls from wheat`)
      }
      if (countOnHand('wheat_seeds') >= 8) {
        const sr = await craftPlantBalls({ keepCount: 0, maxBalls: Infinity })
        if (sr.crafted > 0) logEvent('stash-all', `crafted ${sr.crafted} plant balls from seeds`)
      }
      if (countOnHand('unknown', PLANT_BALL_TYPE) > 0) {
        const r = await depositToHopper('unknown', { keep: 0 })
        logEvent('stash-all', `plant balls → hopper: deposited=${r.deposited}`)
      }
    } catch (e) {
      logEvent('stash-all', `craft/deposit failed: ${e.message}`)
    }
  }

  const chestBlock = blockAtPos(KITCHEN_CHEST)
  if (!chestBlock) throw new Error('kitchen chest not reachable')

  // First pass: figure out how much of each keep-item to retain.
  const totals = {}
  for (const it of inv) {
    if (STASH_ALL_KEEP[it.name]) {
      totals[it.name] = (totals[it.name] ?? 0) + it.count
    }
  }

  const win = await bot.openContainer(chestBlock)
  const containerSlotCount = win.slots.length - 36
  const invStart = containerSlotCount
  let deposited = 0
  let kept = 0
  let failed = 0
  const reserved = {} // how many we've reserved so far per keep-item
  const usedSlots = new Set() // chest slots we've two-clicked into this session

  logEvent('stash-all', `chest containerSlotCount=${containerSlotCount} windowTotal=${win.slots.length}`)

  try {
    for (let i = invStart; i < win.slots.length; i++) {
      const it = win.slots[i]
      if (!it) continue
      if (isTrash(it)) continue // skip trash; tossed when outside
      if (it.type === BEE_DRONE_TYPE) continue // the bee keeper's drone slot; it manages its own stack
      if (isApiaristPiece(it)) continue // the bee suit stays with the bot
      if (it.name === 'wheat' || it.name === 'wheat_seeds') continue // already routed to hopper above

      const keepLimit = STASH_ALL_KEEP[it.name] ?? 0
      let depositCount = it.count

      if (keepLimit > 0) {
        const alreadyKept = reserved[it.name] ?? 0
        const canKeep = Math.min(it.count, Math.max(0, keepLimit - alreadyKept))
        if (canKeep > 0) {
          reserved[it.name] = alreadyKept + canKeep
          kept += canKeep
          depositCount = it.count - canKeep
        }
        if (depositCount <= 0) continue
      }

      if (it.name === 'unknown') {
        let destSlot = -1
        for (let j = 0; j < containerSlotCount; j++) {
          if (usedSlots.has(j)) continue
          if (!win.slots[j]) { destSlot = j; break }
        }
        if (destSlot < 0) { failed += depositCount; continue }
        try {
          await bot.clickWindow(i, 0, 0)
          await sleep(200)
          await bot.clickWindow(destSlot, 0, 0)
          await sleep(200)
          usedSlots.add(destSlot)
          deposited += depositCount
        } catch (e) {
          failed += depositCount
          try { await bot.clickWindow(-999, 0, 0) } catch (_) {}
        }
      } else {
        try {
          await win.deposit(it.type, it.metadata, depositCount)
          deposited += depositCount
        } catch (e) {
          // win.deposit can fail on modded servers; fall back to two-click
          let destSlot = -1
          for (let j = 0; j < containerSlotCount; j++) {
            if (usedSlots.has(j)) continue
            if (!win.slots[j]) { destSlot = j; break }
          }
          if (destSlot < 0) {
            failed += depositCount
            logEvent('stash-all', `deposit fail ${it.name}: ${e.message} (no fallback slot)`)
          } else {
            try {
              await bot.clickWindow(i, 0, 0)
              await sleep(200)
              await bot.clickWindow(destSlot, 0, 0)
              await sleep(200)
              usedSlots.add(destSlot)
              deposited += depositCount
            } catch (e2) {
              failed += depositCount
              logEvent('stash-all', `deposit fail ${it.name}: two-click fallback also failed`)
              try { await bot.clickWindow(-999, 0, 0) } catch (_) {}
            }
          }
        }
      }
    }
  } finally { win.close() }

  const parts = [`stashed ${deposited}`]
  if (kept > 0) parts.push(`kept ${kept} (food/shears)`)
  if (failed > 0) parts.push(`${failed} didn't fit`)
  say(parts.join(', ') + '.')
  logEvent('stash-all', `deposited=${deposited} kept=${kept} failed=${failed}`)
}

// ── Jukebox ─────────────────────────────────────────────────────────────────
const JUKEBOX = { x: -274, y: 64, z: 565 }
// Each record's assigned home slot in the kitchen chest — columns 4–5 of each
// row. A returning disc goes back to ITS slot, not just any
// home slot. Records are NOT junk.
const RECORD_HOME_SLOTS = {
  botania_gaia2:  3,
  record_chirp:   4,
  record_far:     5,
  botania_gaia1:  12,
  record_blocks:  13,
  record_cat:     14,
  record_mall:    22,
  record_strad:   23,
}

// Modded discs report the item name 'unknown', so they are told apart by item
// type id (this server's registry). Each maps to its RECORD_INFO key.
const MODDED_RECORD_TYPES = { 8616: 'botania_gaia1', 8617: 'botania_gaia2' }
function recordKey (item) {
  if (!item) return null
  if (item.name && item.name.startsWith('record_')) return item.name
  return MODDED_RECORD_TYPES[item.type] || null
}
function isRecordItem (item) { return !!recordKey(item) }

// Nameless modded items ('unknown') that the code already knows by item type.
// Each gets a plain name for chat and for the voice context, so a known item
// is never called unknown. Modded discs are named from RECORD_INFO.
const KNOWN_MODDED_ITEMS = {
  [COFFEE_SEED_TYPE]: 'coffee seeds',
  [COFFEE_BEAN_TYPE]: 'coffee beans',
  [PLANT_BALL_TYPE]: 'plant balls',
  [BEE_DRONE_TYPE]: 'bee drones',
  [BEE_COMB_TYPE]: 'bee combs',
  4987: 'apiarist hat', 4988: 'apiarist jacket', 4989: 'apiarist trousers', 4990: 'apiarist boots',
}
function knownItemName (item) {
  if (!item || item.name !== 'unknown') return null
  const rec = MODDED_RECORD_TYPES[item.type]
  if (rec) return `${RECORD_INFO[rec].title} disc`
  return KNOWN_MODDED_ITEMS[item.type] || null
}
// The name to show for any item: the known name for a modded item, otherwise
// the registry name with underscores as spaces.
function itemLabel (item) {
  return knownItemName(item) || String(item?.name || 'nothing').replace(/_/g, ' ')
}

// Disc metadata: title, label color, and a lore factoid. The factoid is NOT
// spoken at play time (2026-07-03) — it feeds the LLM context as background
// (buildExpressiveContext) so the bot's own reaction can draw on it. All six
// are vanilla C418 tracks; colors are the vinyl's center label. Mirrored in
// journal/items/music-records.md — keep the two in sync.
const RECORD_INFO = {
  record_cat:     { title: 'Cat',     color: 'green',   durationSec: 185, factoid: "Quesss's favorite disc. Like all our records it came from a dungeon chest — though legend tells of an older world where discs were farmed in a long dungeon corridor: a creeper baited behind doors and gates, skeleton arrows doing the rest." },
  record_blocks:  { title: 'Blocks',  color: 'orange',  durationSec: 345, factoid: 'A bright, bouncy C418 tune — the most cheerful track in the collection. Replaced Far in the chest after a mystery visitor made off with it.' },
  // Mall and Chirp play other songs through the server resource pack:
  // the label still says Mall/Chirp, so those names stay as aliases.
  record_mall:    { title: 'Tezeta',  color: 'purple',  durationSec: 377, aliases: ['mall', 'nostalgia', 'mulatu astatke', 'mulatu'], factoid: 'Mulatu Astatke, the father of Ethio-jazz. Tezeta is Amharic for nostalgia: a longing for what is gone. It plays on the Mall disc now.' },
  record_wait:    { title: 'Wait',    color: 'blue',    durationSec: 238, factoid: 'C418 originally titled this one "Where are we now" — the most upbeat disc in our collection.' },
  record_chirp:   { title: 'I Will Follow You into the Dark', color: 'red', durationSec: 189, aliases: ['chirp', 'death cab', 'death cab for cutie', 'follow you into the dark'], factoid: 'Death Cab for Cutie: one voice and one acoustic guitar. It plays on the Chirp disc now.' },
  record_mellohi: { title: 'Mellohi', color: 'magenta', durationSec: 96,  factoid: 'A short, melancholy waltz in three-four time — C418 at his most wistful.' },
  record_far:     { title: 'Far',     color: 'lime',    durationSec: 174, factoid: 'C418, gentle and far-off. It went missing from the chest once and has come back to its place.' },
  // Stal plays Faith No More's War Pigs through resource pack v2.
  record_stal:    { title: 'War Pigs', color: 'black', durationSec: 466, aliases: ['stal', 'faith no more', 'black sabbath', 'sabbath', 'war pigs'], factoid: 'Faith No More covering Black Sabbath: a 1970 song against war and the generals who send others to fight it. It plays on the Stal disc now.' },
  // Strad plays Neil Young's Harvest Moon through the server resource pack.
  record_strad:   { title: 'Harvest Moon', color: 'white', durationSec: 303, aliases: ['strad', 'neil young', 'harvest moon'], factoid: 'Neil Young, 1992: a slow, gentle love song about still wanting to dance with the same person after many years. It plays on the Strad disc now.' },
  // Botania's two discs, renamed Festive Music Disc by the server resource pack.
  // `mood` is what the Christmas tree moment matches against (see festiveMood).
  botania_gaia1:  { title: 'White Christmas', color: 'festive red', durationSec: 178, festive: true, mood: 'upbeat', aliases: ['white christmas', 'the drifters', 'drifters', 'festive red', 'red festive', 'upbeat christmas'], factoid: 'The Drifters, 1954: Irving Berlin\'s song done as doo-wop, bouncy and playful. It plays on the red Festive Music Disc.' },
  botania_gaia2:  { title: 'Carol of the Bells', color: 'festive green', durationSec: 133, festive: true, mood: 'yearning', aliases: ['carol of the bells', 'carol', 'bells', 'festive green', 'green festive', 'shchedryk'], factoid: "ABBYO's favorite song. Built on a Ukrainian folk chant, Shchedryk, arranged by Mykola Leontovych: four notes repeating, building, urgent and a little haunting. It plays on the green Festive Music Disc." },
}
// Now-playing state (in-memory; lost on restart). Set both when this bot puts
// a disc on AND when another bot's "Now playing" announce is heard — so every
// bot tracks the same countdown. The disc stays in the jukebox after the song
// ends; nowPlayingRecord clears only on eject.
let nowPlayingRecord = null   // record_* name currently in the jukebox
let nowPlayingEndsAt = 0      // epoch ms when the track finishes
let nowPlayingEndNoticed = false
let nowPlayingMine = false    // true only on the bot that put the disc on (the DJ)

// The record duty: a disc this bot put on is its responsibility until the disc
// is back in its place in the chest. The duty opens when the disc goes into
// the jukebox and closes only when the disc is confirmed in the chest, never
// on an eject or a failed pickup. It is saved per bot (gitignored
// data/now-playing.json) so it survives a restart. It is its own job, done
// after the song has finished (a song is never cut short), and it comes before
// farm work. A disc out of the jukebox that is not in the pack outranks sleep
// too: it is hunted on the ground until found or past the despawn window.
const NOW_PLAYING_FILE = path.join(__dirname, 'data', 'now-playing.json')
let recordDuty = null // { record, endsAt } while this bot owes the chest a disc
function saveRecordDuty () {
  try {
    fs.writeFileSync(NOW_PLAYING_FILE, JSON.stringify(recordDuty || {}))
  } catch (e) { logEvent('jukebox', `record duty save failed: ${e.message}`) }
}
function closeRecordDuty (why) {
  if (!recordDuty) return
  logEvent('jukebox', `record duty closed for ${recordDuty.record}: ${why}`)
  recordDuty = null
  saveRecordDuty()
}
function loadRecordDuty () {
  try {
    const state = JSON.parse(fs.readFileSync(NOW_PLAYING_FILE, 'utf8'))
    if (state && state.record && state.missing) {
      logEvent('jukebox', `record duty for ${state.record} was saved as missing — the search is over, dropping it`)
      recordDuty = null
      saveRecordDuty()
      return
    }
    if (state && state.record) {
      recordDuty = { record: state.record, endsAt: Number(state.endsAt) || Date.now(), missing: !!state.missing, placed: !!state.placed, onGround: Number(state.onGround) || 0 }
      if (!recordDuty.missing) {
        nowPlayingRecord = state.record
        nowPlayingEndsAt = recordDuty.endsAt
        nowPlayingEndNoticed = true
        nowPlayingMine = true
      }
      logEvent('jukebox', `record duty open: ${state.record} must go back to the chest${recordDuty.missing ? ' (missing — still looking)' : ' once its song is over'}`)
    }
  } catch (_) {}
}
// True when the duty's song is over and it is daytime: time to put it away.
// A disc that could not be found anywhere is still looked for, but slowly and
// without holding up farm work.
function recordReturnDue () {
  if (!recordDuty || recordDuty.missing) return false
  // A disc on the ground cannot wait for morning: it would despawn.
  if (recordDuty.onGround) return true
  return Date.now() >= recordDuty.endsAt + RECORD_RETURN_GRACE_MS && !isBedtime()
}
function recordDutyBlocksMusic () { return !!recordDuty && !recordDuty.missing }
// This bot's disc is out of the jukebox and lying on the ground. It despawns
// if left, so it outranks sleep (only food safety comes before it).
function recordOnGround () { return !!recordDuty && !recordDuty.missing && !!recordDuty.onGround }
let recordGroundSleepLogged = false

// A persona's "recordCues" maps a record to a line the bot sings a few
// seconds after that record starts, whoever put it on.
const RECORD_CUE_DELAY_MS = 4000
let lastRecordCue = { record: null, at: 0 }
function maybeRecordCue (recordName) {
  const line = personaSpec.recordCues?.[recordName]
  if (!line || quietMode) return
  if (lastRecordCue.record === recordName && Date.now() - lastRecordCue.at < 60_000) return
  lastRecordCue = { record: recordName, at: Date.now() }
  setTimeout(() => { if (nowPlayingRecord === recordName) say(line) }, RECORD_CUE_DELAY_MS)
}

function startNowPlaying (recordName, { mine = false } = {}) {
  maybeRecordCue(recordName)
  nowPlayingRecord = recordName
  nowPlayingEndsAt = Date.now() + (recordInfo(recordName).durationSec || 180) * 1000
  nowPlayingEndNoticed = false
  nowPlayingMine = mine
  // Another bot put this bot's duty disc on again: the song is theirs now,
  // and so is putting the disc back. This bot leaves it playing.
  if (!mine && recordDuty && recordDuty.record === recordName) {
    closeRecordDuty('another bot put the same disc on again; it is theirs to put back')
  }
  if (mine) {
    if (recordDuty && recordDuty.record !== recordName) logEvent('jukebox', `record duty for ${recordDuty.record} replaced (missing: ${!!recordDuty.missing})`)
    recordDuty = { record: recordName, endsAt: nowPlayingEndsAt }
    saveRecordDuty()
    logEvent('jukebox', `record duty open: ${recordName} goes back to the chest after its song`)
  }
}

function clearNowPlaying () {
  nowPlayingRecord = null
  nowPlayingEndsAt = 0
  nowPlayingEndNoticed = false
  nowPlayingMine = false
}

// Runs on the 5s timer: notice when the track runs out, once per play.
function tryMusicEnded () {
  if (!nowPlayingRecord || nowPlayingEndNoticed) return
  if (!nowPlayingEndsAt || Date.now() < nowPlayingEndsAt) return
  nowPlayingEndNoticed = true
  const info = recordInfo(nowPlayingRecord)
  logEvent('music', `"${info.title}" finished playing (~${info.durationSec}s)`)
  impulseExpressive('music',
    `The record "${info.title}" just finished — the jukebox has gone quiet. React briefly to the silence.`,
    { me: Math.random() < 0.5 }
  ).catch(() => {})
}

// The record duty's own job, on the same 5s timer (ahead of the other
// autonomous chores; fire duty holds off while it is due). Once the song has
// finished, plus a grace buffer (durations are nominal), the disc goes back
// to its home slot as a task of its own. At night the disc plays on and the
// job waits for morning. A failed try leaves the duty open and tries again.
// Only the DJ's duty is acted on; a disc a player put on is never touched.
const RECORD_RETURN_GRACE_MS = 60_000
const RECORD_RETURN_RETRY_MS = 60_000
const RECORD_MISSING_RETRY_MS = 60_000
const RECORD_GROUND_RETRY_MS = 10_000
// A dropped item despawns after 6000 ticks: five minutes at full server speed.
// While a disc out of the jukebox could still be lying somewhere, the duty
// hunts for it without letting go, and it is never called missing before
// this window has run out.
const RECORD_DESPAWN_MS = 6000 * 50
const RECORD_HUNT_RADIUS = 32
const RECORD_HUNT_POLL_MS = 1500
const RECORD_EJECT_MAX_DIST = 3 // the bot stands this close to the jukebox before it ejects
let recordReturnLastTryAt = 0
loadRecordDuty()

function tryReturnRecord () {
  if (!recordDuty) return
  const missing = !!recordDuty.missing
  if (!missing && !recordReturnDue()) return
  if (missing && isBedtime()) return
  if (bot.isSleeping) {
    if (!recordOnGround()) return
    logEvent('jukebox', `record duty: getting up — "${recordInfo(recordDuty.record).title}" is on the ground`)
    try { bot.wake() } catch (e) { logEvent('jukebox', `wake failed: ${e.message}`) }
    return
  }
  if (distanceFromHome() > HOME_RADIUS) return
  // One routine drives the body at a time: the duty never starts while
  // housekeeping or food safety is walking, crafting or holding a window.
  if (taskBusy() || goInsideBusy || penTraversalBusy || sustainHousekeepBusy || foodSafetyBusy) return
  const retryMs = missing ? RECORD_MISSING_RETRY_MS : (recordDuty.onGround ? RECORD_GROUND_RETRY_MS : RECORD_RETURN_RETRY_MS)
  if (Date.now() - recordReturnLastTryAt < retryMs) return
  recordReturnLastTryAt = Date.now()
  const task = beginTask('return_record')
  if (!task.allowed) return
  const info = recordInfo(recordDuty.record)
  logEvent('jukebox', `record duty: ${missing ? 'looking again for' : 'putting away'} "${info.title}"`)
  ;(async () => {
    try { await runRecordDuty() } catch (e) { logEvent('jukebox-error', `record duty try failed: ${e.message}`) }
    finally { task.end() }
  })()
}

// A disc in this bot's pack that it is not carrying for its own play or its
// own duty was picked up by accident (walking past a dropped disc, a field
// sweep). The bot says so at once and carries it to the kitchen chest as soon
// as it is free. Another bot hunting that disc hears the line and hands the
// job over (see recordHandoffs).
let strayRecordSeen = null      // { name, since, announced }
const recordHandoffs = new Map() // title (lower case) -> { by, at }
const STRAY_RECORD_CONFIRM_MS = 4000
function tryReturnStrayRecord () {
  if (!bot.entity) return
  const disc = bot.inventory.items().find(i => isRecordItem(i) && recordKey(i) !== recordDuty?.record)
  if (!disc) { strayRecordSeen = null; return }
  if (jukeboxLock.holder === myFireName()) return // mid-play: the disc is on its way to the jukebox
  const name = recordKey(disc)
  const title = recordInfo(name).title
  if (!strayRecordSeen || strayRecordSeen.name !== name) { strayRecordSeen = { name, since: Date.now(), announced: false }; return }
  if (Date.now() - strayRecordSeen.since < STRAY_RECORD_CONFIRM_MS) return
  if (!strayRecordSeen.announced) {
    strayRecordSeen.announced = true
    logEvent('jukebox', `stray disc in the pack: ${name}`)
    say(`I picked up "${title}" by accident. It is safe in my pack. I am taking it back to the kitchen chest.`)
  }
  if (bot.isSleeping || isBedtime()) return
  if (distanceFromHome() > HOME_RADIUS) return
  if (taskBusy() || goInsideBusy || penTraversalBusy || sustainHousekeepBusy || foodSafetyBusy) return
  const task = beginTask('return_record', `stray ${name}`)
  if (!task.allowed) return
  ;(async () => {
    try {
      const r = await returnRecordToChest(name)
      logEvent('jukebox', `stray ${name} back to the chest: ${r}`)
      if (r === 'returned') { say(`"${title}" is back in the kitchen chest.`); strayRecordSeen = null }
    } catch (e) { logEvent('jukebox-error', `stray disc return failed: ${e.message}`) }
    finally { task.end() }
  })()
}
bot.on('chat', (username, message) => {
  if (!username || isSameBot(username, bot.username) || isSameBot(username, NICKNAME)) return
  const m = /picked up "([^"]+)" by accident/i.exec(message || '')
  if (m) recordHandoffs.set(m[1].toLowerCase(), { by: username, at: Date.now() })
})
function recordHandedOff (name) {
  const h = recordHandoffs.get(recordInfo(name).title.toLowerCase())
  return h && Date.now() - h.at < RECORD_DESPAWN_MS * 2 ? h : null
}

// Every look in the kitchen chest checks the festive discs. Each one must be
// in the chest, in a pack, playing or in the jukebox. One that is none of
// these sets off an alarm in chat (once per disc per half hour).
const DISC_AUDIT_REPEAT_MS = 30 * 60_000
const discAuditAlarmAt = new Map()
function auditKitchenDiscs (target, win) {
  const p = target.position
  if (!p || p.x !== KITCHEN_CHEST.x || p.y !== KITCHEN_CHEST.y || p.z !== KITCHEN_CHEST.z) return
  if (jukeboxLock.holder) return // a disc is on its way between the chest and the jukebox
  const n = win.slots.length - 36
  const inChest = new Set()
  for (let j = 0; j < n; j++) { const k = recordKey(win.slots[j]); if (k) inChest.add(k) }
  const inPack = new Set(bot.inventory.items().map(recordKey).filter(Boolean))
  const jb = bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z))
  let jukeboxSlots = jb && jb.name === 'jukebox' && jb.metadata === 1 ? 1 : 0
  const absent = Object.keys(RECORD_INFO).filter(name => RECORD_INFO[name].festive &&
    !inChest.has(name) && !inPack.has(name) && recordDuty?.record !== name && nowPlayingRecord !== name)
  // The jukebox holds one disc whose name the block does not tell: it
  // accounts for one absent disc, never two.
  for (const name of absent) {
    if (jukeboxSlots > 0) { jukeboxSlots--; continue }
    const last = discAuditAlarmAt.get(name) || 0
    if (Date.now() - last < DISC_AUDIT_REPEAT_MS) continue
    discAuditAlarmAt.set(name, Date.now())
    logEvent('jukebox', `disc audit ALARM: ${name} is not in the kitchen chest, a pack, the jukebox or playing`)
    say(`ALARM: "${RECORD_INFO[name].title}" is not in the kitchen chest, not in the jukebox, and nobody is playing it. Who has it?`)
  }
}

// Open the kitchen chest and find a disc in it. Returns its slot, or -1.
// With makeRoom, a full pack also puts one stack into the chest, so a disc
// coming out of the jukebox always has a slot to land in.
async function findDiscInKitchenChest (recordName, { makeRoom = false } = {}) {
  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
  const chestBlock = blockAtPos(KITCHEN_CHEST)
  if (!chestBlock) throw new Error('kitchen chest not reachable')
  const win = await bot.openContainer(chestBlock)
  try {
    const n = win.slots.length - 36
    const home = RECORD_HOME_SLOTS[recordName]
    let found = -1
    if (home != null && home < n && recordKey(win.slots[home]) === recordName) found = home
    else for (let j = 0; j < n; j++) if (recordKey(win.slots[j]) === recordName) { found = j; break }
    if (found < 0 && makeRoom) await makeRoomInChestWindow(win).catch(e => logEvent('jukebox', `making room failed: ${e.message}`))
    return found
  } finally { win.close() }
}

// One stack from a full pack goes into a free chest slot that is no disc's
// home. Farm leftovers go first; food, discs and unknown items never do.
const ROOM_MAKER_ITEMS = ['wheat_seeds', 'wheat', 'poisonous_potato', 'stick', 'dirt', 'cobblestone', 'string', 'feather']
async function makeRoomInChestWindow (win) {
  const n = win.slots.length - 36
  if (win.slots.slice(n).some(it => !it)) return true
  const homes = new Set(Object.values(RECORD_HOME_SLOTS))
  let free = -1
  for (let j = 0; j < n; j++) if (!win.slots[j] && !homes.has(j)) { free = j; break }
  if (free < 0) { logEvent('jukebox', 'pack full and no free chest slot to make room'); return false }
  let pick = null
  for (const name of ROOM_MAKER_ITEMS) {
    const j = win.slots.findIndex((it, i) => i >= n && it && it.name === name)
    if (j >= 0) { pick = j; break }
  }
  if (pick == null) { logEvent('jukebox', 'pack full and nothing in it that may go to the kitchen chest'); return false }
  const it = win.slots[pick]
  await bot.clickWindow(pick, 0, 0)
  await sleep(150)
  await bot.clickWindow(free, 0, 0)
  await sleep(150)
  if (win.selectedItem) { await bot.clickWindow(pick, 0, 0).catch(() => {}); await sleep(150) }
  logEvent('jukebox', `made room for the disc: ${it.count} ${it.name} into kitchen chest slot ${free}`)
  return true
}

// One try at the record duty. The chest is checked first: someone may already
// have put the disc away. Otherwise the disc is fetched (jukebox, ground or
// pack) and its arrival in the chest is confirmed. The duty closes only on a
// confirmed chest slot; a disc found nowhere is reported once and looked for
// again later.
async function runRecordDuty () {
  const name = recordDuty.record
  const title = recordInfo(name).title
  const already = await findDiscInKitchenChest(name, { makeRoom: true })
  if (already >= 0) {
    if (nowPlayingRecord === name) clearNowPlaying()
    if (recordDuty.placed) {
      closeRecordDuty(`confirmed in chest slot ${already} on a second look`)
      say(`"${title}" is in the chest after all. I looked again, and it is there.`)
    } else {
      closeRecordDuty(`already in chest slot ${already}: someone else put it away`)
      say(`"${title}" is already back in the chest. Someone put it away for me. Thank you.`)
    }
    return
  }
  const status = await runStopRecord()
  if (status === 'returned' || status === 'handed_off' || !recordDuty) return
  if (status === 'unconfirmed') {
    // Look again straight away with a fresh view of the chest.
    await sleep(1000)
    const slot = await findDiscInKitchenChest(name)
    if (slot >= 0) {
      if (nowPlayingRecord === name) clearNowPlaying()
      closeRecordDuty(`confirmed in chest slot ${slot} on a second look`)
      say(`"${title}" is back in its place in the chest. I looked twice to be sure.`)
      return
    }
    say('I could not confirm the disc is in the chest. I will check again.')
    logEvent('jukebox', 'record duty still open after this try: unconfirmed')
    return
  }
  if (status === 'nothing') {
    // Someone may have carried it in while the hunt was outside.
    const late = await findDiscInKitchenChest(name).catch(() => -1)
    if (late >= 0) {
      if (nowPlayingRecord === name) clearNowPlaying()
      closeRecordDuty(`in chest slot ${late} after the hunt: someone else put it away`)
      say(`"${title}" is in the chest. Someone put it away. Thank you.`)
      return
    }
    closeRecordDuty('LOST: not in the chest, the jukebox, the pack or on the ground after the despawn window')
    say(`ALARM: "${title}" is lost. It is not in the chest, the jukebox or my pack, and I searched the ground until a dropped disc would vanish. Whoever has it, please put it in the kitchen chest.`)
    return
  }
  // A disc lying on the ground despawns after about five minutes, so it gets
  // the fast retry (see tryReturnRecord) until it is picked up.
  if (recordDuty) {
    const onGround = status === 'pickup_failed'
    if (onGround && !recordDuty.onGround) { recordDuty.onGround = Date.now(); saveRecordDuty() }
    else if (!onGround && recordDuty.onGround) { recordDuty.onGround = 0; saveRecordDuty() }
  }
  logEvent('jukebox', `record duty still open after this try: ${status}`)
}

// What the jukebox block shows this bot: 'disc' (one is in it), 'empty', or
// 'unknown' when the block is not loaded here (too far away to see).
function jukeboxSeen () {
  const jb = bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z))
  if (!jb || jb.name !== 'jukebox') return 'unknown'
  return jb.metadata === 1 ? 'disc' : 'empty'
}
// On the 5s timer: a disc heard announced is forgotten once the jukebox is
// seen empty (another bot or a player took it out), unless a disc is on its
// way to the jukebox right now.
function syncNowPlayingWithJukebox () {
  if (!nowPlayingRecord || jukeboxLock.holder) return
  if (jukeboxSeen() !== 'empty') return
  logEvent('jukebox', `jukebox seen empty — forgetting "${recordInfo(nowPlayingRecord).title}" as playing`)
  clearNowPlaying()
}

// A dropped record lying near the jukebox, if this bot can see one.
function recordDropNearJukebox (radius = 8) {
  const c = new Vec3(JUKEBOX.x + 0.5, JUKEBOX.y + 0.5, JUKEBOX.z + 0.5)
  return Object.values(bot.entities).find(e => {
    if (e.name !== 'item' || e.position.distanceTo(c) > radius) return false
    try { return isRecordItem(e.getDroppedItem?.()) } catch (_) { return false }
  }) || null
}

// ── Bedtime record ───────────────────────────────────────────────────────────
// Some nights, a bot puts a record on as the crew heads in. Mutually exclusive
// with story time: story rolls first (window 9500–10500) and any story signal
// marks storyNightDay, standing the DJ down. One DJ per night, rotating by day,
// so bots never race each other to the chest. The DJ goes to sleep with the
// music on like everyone else and puts the disc away in the morning (the lazy
// auto-return). Tezeta is the favourite to fall asleep to.
const BEDTIME_RECORD_START = 10600 // after the story-request window closes
const BEDTIME_RECORD_END = 11800   // leaves time to reach the jukebox pre-bedtime
const BEDTIME_RECORD_CHANCE = 0.25
const BEDTIME_RECORD_FAVORITE = 'record_mall' // Tezeta
const BEDTIME_RECORD_FAVORITE_CHANCE = 0.5
const BEDTIME_DJ_ROTATION = ['roz', 'unikitty', 'private']
let lastBedtimeRecordDay = -1

function tryBedtimeRecord () {
  const t = bot.time?.timeOfDay
  const day = bot.time?.day
  if (typeof t !== 'number' || typeof day !== 'number') return
  if (t < BEDTIME_RECORD_START || t > BEDTIME_RECORD_END) return
  if (brainMode === 'helm') return // operator decides when Roz leaves the house
  if (BEDTIME_DJ_ROTATION[day % BEDTIME_DJ_ROTATION.length] !== PERSONA) return
  if (day === storyNightDay || storyTimeActive || storyRequestBusy) return
  if (day === lastBedtimeRecordDay) return
  if (nowPlayingRecord || recordDutyBlocksMusic()) return // something is already on, or a disc is owed to the chest
  if (taskBusy() || goInsideBusy || penTraversalBusy || followTarget || rpsCurrentRival) return
  if (sustainState.active && !sustainState.paused) return
  lastBedtimeRecordDay = day
  if (Math.random() > BEDTIME_RECORD_CHANCE) return
  const names = Object.keys(RECORD_INFO)
  const pick = recordInfo(Math.random() < BEDTIME_RECORD_FAVORITE_CHANCE
    ? BEDTIME_RECORD_FAVORITE
    : names[Math.floor(Math.random() * names.length)])
  const task = beginTask('bedtime_record')
  if (!task.allowed) return
  logEvent('music', `bedtime record: putting on "${pick.title}" before bed`)
  ;(async () => {
    try { await runPlayRecord({ title: pick.title }) }
    catch (e) { logEvent('music', `bedtime record failed: ${e.message}`) }
    finally { task.end() }
  })()
}

function recordInfo (name) {
  return RECORD_INFO[name] || { title: String(name || '').replace(/^record_/, ''), color: 'unknown', factoid: null }
}

// Resolve a requested disc by title ("cat", "mellohi") or label color ("the
// green one"). Returns the record_* item name, or null when nothing matches.
function findRecordName ({ title, color } = {}) {
  if (!title && !color) return null
  const t = String(title || '').toLowerCase().replace(/^record_/, '').trim()
  const c = String(color || '').toLowerCase().trim()
  for (const [name, info] of Object.entries(RECORD_INFO)) {
    if (t && (info.title.toLowerCase() === t || name === `record_${t}` || (info.aliases || []).includes(t))) return name
    if (!t && c && info.color.toLowerCase() === c) return name
  }
  return null
}

// ── Festive music ────────────────────────────────────────────────────────────
// During the Christmas season the two festive discs are part of farm life:
// a harvest starts by putting one on the jukebox (the record duty puts it back
// after the song),
// and the ambient picker often turns to the Christmas tree, says something in
// the holiday spirit and puts on the disc that fits the mood. White Christmas
// is the upbeat, playful pick; Carol of the Bells the nostalgic, yearning one.
const CHRISTMAS_TREE_MOMENT_CHANCE = 0.4      // share of ambient ticks that turn to the tree
const CHRISTMAS_TREE_VIEW_RANGE = 64          // blocks; the tree stands 23 tall with lights
const FESTIVE_TREE_RECORD_COOLDOWN_MS = 15 * 60_000
let lastFestiveTreeRecordAt = 0

// Mood from what the bot can observe: morning light, company and a full belly
// lean upbeat; late afternoon, rain and being hurt or hungry lean yearning.
function festiveMood () {
  let upbeat = 2
  let yearning = 2
  const t = bot.time?.timeOfDay
  if (typeof t === 'number') {
    if (t < 6000) upbeat += 2
    else if (t >= 9000) yearning += 2
  }
  if (bot.isRaining) yearning += 2
  if (humanNearby()) upbeat += 1
  if ((bot.health ?? 20) < 14 || (bot.food ?? 20) < 10) yearning += 2
  if (PERSONA === 'roz') yearning += 1
  else upbeat += 1
  const mood = Math.random() * (upbeat + yearning) < upbeat ? 'upbeat' : 'yearning'
  const name = Object.keys(RECORD_INFO).find(k => RECORD_INFO[k].festive && RECORD_INFO[k].mood === mood)
  return { mood, name, info: RECORD_INFO[name] }
}

function jukeboxFree () {
  if (nowPlayingRecord) return false
  const jb = bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z))
  return !!jb && jb.name === 'jukebox' && jb.metadata !== 1
}

// Called inside a harvest task after its bedtime check. Returns the record key
// it put on, or null when it did not. The disc is then the record duty's: it
// goes back after the song, as its own job.
//
// A disc left sitting in the jukebox is put back in the chest first and the
// festive disc goes on in its place. The one disc never touched is a song still
// playing on a known countdown (this bot's own, or one another bot announced):
// a song is never cut short, and the harvest runs to that music instead. Every
// skip is said in chat, never silent.
async function festiveHarvestMusicStart (myGen) {
  if (!christmasSeason() || myGen !== abortGen) return null
  if (distanceFromHome() > HOME_RADIUS) return null
  const jbPos = new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z)
  const boxHasDisc = () => { const b = bot.blockAt(jbPos); return !!b && b.name === 'jukebox' && b.metadata === 1 }

  // A tracked countdown for a jukebox that is in fact empty is stale.
  if (nowPlayingRecord && !boxHasDisc() && !recordDutyBlocksMusic()) clearNowPlaying()

  const songStillPlaying = !!nowPlayingRecord && nowPlayingEndsAt && Date.now() < nowPlayingEndsAt
  if (songStillPlaying && boxHasDisc()) {
    const title = recordInfo(nowPlayingRecord).title
    logEvent('music', `festive harvest music: "${title}" is still playing — harvesting to it`)
    say(`"${title}" is still playing. I will harvest to that.`)
    return null
  }

  // The song is over but the disc is still out: put it away, then the new one.
  if (recordDutyBlocksMusic() || boxHasDisc()) {
    // Ejecting is a jukebox visit like any other: only the lock holder does it,
    // so two bots never pull the same disc and one of them hunts for a ghost.
    if (!(await tryAcquireChatLock(jukeboxLock))) {
      logEvent('music', `festive harvest music: jukebox lock held by ${jukeboxLock.holder || 'another bot'} — leaving the old disc to them`)
      say('Someone else is at the jukebox. No music from me this time.')
      return null
    }
    const held = recordDutyBlocksMusic() ? recordInfo(recordDuty.record).title : (nowPlayingRecord ? recordInfo(nowPlayingRecord).title : null)
    logEvent('music', `festive harvest music: ${held ? `"${held}"` : 'a disc'} is still in the jukebox — putting it back first`)
    say(held ? `"${held}" is still in the jukebox. Putting it back first.` : 'There is a disc in the jukebox. Putting it back first.')
    try {
      if (recordDutyBlocksMusic()) await runRecordDuty()
      else await runStopRecord()
    } catch (e) {
      logEvent('music', `festive harvest music: put-back failed: ${e.message}`)
    } finally {
      releaseChatLock(jukeboxLock)
    }
    if (myGen !== abortGen) return null
    if (boxHasDisc() || recordDutyBlocksMusic()) {
      logEvent('music', 'festive harvest music: old disc not put away — harvesting without music')
      say('I could not put the old disc away. Harvesting without music this time.')
      return null
    }
  }

  if (!jukeboxFree()) {
    logEvent('music', 'festive harvest music: jukebox not free (unloaded or unknown) — harvesting without music')
    say('I cannot get to the jukebox right now. Harvesting without music.')
    return null
  }
  const pick = festiveMood()
  logEvent('music', `festive harvest music: "${pick.info.title}" (${pick.mood})`)
  try {
    await runPlayRecord({ title: pick.info.title, wait: false })
  } catch (e) {
    logEvent('music', `festive harvest music failed: ${e.message}`)
    return null
  }
  return (nowPlayingMine && nowPlayingRecord === pick.name) ? pick.name : null
}

// The Christmas tree moment: outdoors and within sight of the tree, one line
// in the holiday spirit, then the disc that matches the mood when the jukebox
// is free and the bot has nothing else on.
async function tryChristmasTreeMoment () {
  if (!christmasSeason() || indoorsAnywhere()) return false
  const p = bot.entity?.position
  if (!p) return false
  const dist = Math.round(Math.hypot(p.x - CHRISTMAS_TREE.x, p.z - CHRISTMAS_TREE.z))
  if (dist > CHRISTMAS_TREE_VIEW_RANGE) return false
  const pick = festiveMood()
  const feel = pick.mood === 'upbeat' ? 'bright, playful and full of cheer' : 'wistful and nostalgic, full of a warm longing'
  logEvent('christmas_tree', `tree moment at ${dist} blocks, mood ${pick.mood}`)
  await impulseExpressive('christmas_tree',
    `You look over at the Christmas tree: the tall fir in the meadow bee cross, ${dist} blocks to the ${compassFrom(CHRISTMAS_TREE.x - p.x, CHRISTMAS_TREE.z - p.z)}, strung with lights and an angel on top. It is the Christmas tree for all of Oceanside. You feel ${feel}. Say ONE short exclamation of holiday spirit, out loud, in your own voice.`)
  const canPlay = !isBedtime() &&
    Date.now() - lastFestiveTreeRecordAt >= FESTIVE_TREE_RECORD_COOLDOWN_MS &&
    jukeboxFree() && !recordDutyBlocksMusic() && distanceFromHome() <= HOME_RADIUS &&
    !taskBusy() && !goInsideBusy && !penTraversalBusy && !followTarget && !rpsCurrentRival &&
    !(sustainState.active && !sustainState.paused)
  if (!canPlay) return true
  const task = beginTask('festive_record')
  if (!task.allowed) return true
  lastFestiveTreeRecordAt = Date.now()
  logEvent('music', `christmas tree: putting on "${pick.info.title}" (${pick.mood})`)
  ;(async () => {
    try { await runPlayRecord({ title: pick.info.title, wait: false }) }
    catch (e) { logEvent('music', `christmas tree record failed: ${e.message}`) }
    finally { task.end() }
  })()
  return true
}

// ── "Have you heard...?" — music as a bot-to-bot topic ───────────────────────
// An idle bot occasionally asks a nearby bot about a disc. The question and
// answer carry parseable cores (same philosophy as the fire-duty codes): the
// question is `<nick>, have you heard "Title"?` and the answer starts with
// Yes/No. A "no" prompts the asker to put the record on for them — then both
// bots' music memories update via the "Now playing" announce. Answers are
// deterministic (no LLM) so they always work and always parse.
const MUSIC_ASK_RE = /\bhave you heard "([^"]+)"/i
const MUSIC_ASK_TIMEOUT_MS = 30000
let musicAskState = null // { title, rival, resolve } while waiting for an answer
let musicAskBusy = false

function answerMusicQuestion (asker, title) {
  const rn = findRecordName({ title })
  const m = rn ? musicMemory[rn] : null
  const heard = !!(m && m.timesHeard > 0)
  setTimeout(() => {
    if (heard) {
      const note = m.notes.length ? ` ${m.notes[m.notes.length - 1]}` : ''
      say(`Yes — I last heard it on day ${m.lastHeardDay}.${note}`)
    } else {
      say(rn ? "No, I haven't heard that one yet." : `No, I don't know "${title}".`)
    }
    logEvent('music', `answered ${asker} about "${title}": heard=${heard}`)
  }, 1500 + Math.random() * 2500)
}

async function runMusicQuestion () {
  if (musicAskBusy || musicAskState) return false
  if (isBedtime() || insideHouse() || taskBusy()) return false
  const pick = rpsFunRivalName()
  if (!pick) return false
  const names = Object.keys(RECORD_INFO)
  const info = recordInfo(names[Math.floor(Math.random() * names.length)])
  musicAskBusy = true
  try {
    const now = Date.now()
    lastExpressiveAt = now
    lastExpressiveByKind.music = now
    logEvent('music', `asking ${pick.username} about "${info.title}"`)
    const answer = await new Promise(resolve => {
      musicAskState = { title: info.title, rival: pick.username, resolve }
      say(`${pick.nick}, have you heard "${info.title}"?`)
      setTimeout(() => resolve(null), MUSIC_ASK_TIMEOUT_MS)
    })
    musicAskState = null
    if (answer === 'no') {
      logEvent('music', `${pick.username} hasn't heard "${info.title}" — putting it on for them`)
      say("Oh, you're in for a treat — let me put it on.")
      diaryNote(`introduced ${pick.nick} to "${info.title}" on the jukebox`)
      try { await runPlayRecord({ title: info.title }) } catch (e) { logEvent('music', `play-for-friend failed: ${e.message}`) }
      return true
    }
    if (answer === 'yes') {
      logEvent('music', `${pick.username} knows "${info.title}"`)
      diaryNote(`talked with ${pick.nick} about "${info.title}" — they know it too`)
      impulseExpressive('bot_chat',
        `You asked ${pick.nick} whether they'd heard "${info.title}" and they said yes. Reply with ONE warm line about the song or your shared taste in music.`,
        { skipGate: true }
      ).catch(() => {})
      return true
    }
    logEvent('music', `no answer from ${pick.username} about "${info.title}"`)
    return true // the question was asked aloud — counts as this tick's ambient act
  } finally {
    musicAskBusy = false
    musicAskState = null
  }
}

// Walk over item drops near `center` until none remain or the timeout hits.
// Dropped items report name 'item' on this server; walking onto one picks it
// up. Used to collect an ejected disc by going to the actual item entity
// instead of blind passes around the jukebox.
async function collectNearbyItemDrops (center, radius = 6, timeoutMs = 12000) {
  const c = new Vec3(center.x, center.y, center.z)
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const me = bot.entity?.position
    if (!me) return
    const drops = Object.values(bot.entities)
      .filter(e => e.name === 'item' && e.position.distanceTo(c) <= radius)
      .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))
    if (!drops.length) return
    const t = drops[0].position
    try { await pathTo({ x: t.x, y: t.y, z: t.z }, 0, 6000) } catch (_) {}
    await sleep(400)
  }
}
// The jukebox lock (.v/.y) is held from taking a disc out of the chest until
// the jukebox has it, so two bots never carry discs to it at once. With
// wait=false a lock already held, or a crossed claim lost, means no music
// this time.
async function runPlayRecord ({ title, color, wait = true } = {}) {
  const wanted = findRecordName({ title, color })
  if ((title || color) && !wanted) {
    say(`I don't know that disc. Our collection: ${Object.values(RECORD_INFO).map(r => r.title).join(', ')}.`)
    return
  }
  if (wait) {
    await acquireChatLock(jukeboxLock)
  } else if (!(await tryAcquireChatLock(jukeboxLock))) {
    logEvent('music', `jukebox lock held by ${jukeboxLock.holder || 'another bot'} — skipping the music`)
    say('Someone else is at the jukebox. No music from me this time.')
    return
  }
  try {
    await playRecordUnderLock(wanted)
  } finally {
    releaseChatLock(jukeboxLock)
  }
}

async function playRecordUnderLock (wanted) {
  // A song another bot announced is still on its countdown.
  if (nowPlayingRecord && !nowPlayingMine && nowPlayingEndsAt && Date.now() < nowPlayingEndsAt) {
    say(`The jukebox is already playing "${recordInfo(nowPlayingRecord).title}".`)
    return
  }
  // This bot is the DJ from the moment the request comes in, not just when
  // the disc hits the jukebox.
  nowPlayingMine = true
  nowPlayingEndsAt = Date.now() + 300_000 // provisional; overwritten by startNowPlaying
  const matches = (item) => { const k = recordKey(item); return !!k && (!wanted || k === wanted) }

  const jb = bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z))
  if (jb && jb.name === 'jukebox' && jb.metadata === 1) {
    const info = nowPlayingRecord ? recordInfo(nowPlayingRecord) : null
    const stillPlaying = nowPlayingEndsAt && Date.now() < nowPlayingEndsAt
    say(info
      ? (stillPlaying ? `The jukebox is already playing "${info.title}".` : `"${info.title}" is still in the jukebox — the song's finished, though.`)
      : 'The jukebox already has a record in it.')
    clearNowPlaying()
    return
  }

  let record = bot.inventory.items().find(i => matches(i))

  if (!record) {
    await ensureInsideHouse()
    await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
    const chestBlock = blockAtPos(KITCHEN_CHEST)
    if (!chestBlock) { clearNowPlaying(); throw new Error('kitchen chest not reachable') }
    const win = await bot.openContainer(chestBlock)
    const containerSlotCount = win.slots.length - 36
    let recordSlot = -1
    for (let j = 0; j < containerSlotCount; j++) {
      if (win.slots[j] && matches(win.slots[j])) { recordSlot = j; break }
    }
    if (recordSlot < 0) {
      win.close()
      say(wanted ? `"${recordInfo(wanted).title}" isn't in the chest right now.` : 'No record in the chest.')
      clearNowPlaying()
      return
    }
    let destSlot = -1
    for (let j = containerSlotCount; j < win.slots.length; j++) {
      if (!win.slots[j]) { destSlot = j; break }
    }
    if (destSlot < 0) { win.close(); say('Inventory is full.'); clearNowPlaying(); return }
    try {
      await bot.clickWindow(recordSlot, 0, 0)
      await bot.clickWindow(destSlot, 0, 0)
    } catch (e) {
      try { await bot.clickWindow(-999, 0, 0) } catch (_) {}
      win.close()
      clearNowPlaying()
      throw e
    }
    win.close()
    await sleep(300)
    record = bot.inventory.items().find(i => matches(i))
    if (!record) { say("Couldn't grab the record from the chest."); clearNowPlaying(); return }
    logEvent('jukebox', `withdrew ${recordKey(record)} from chest slot ${recordSlot}`)
  }
  const recordName = recordKey(record)

  if (insideHouse()) await runGoOutside()
  await pathTo(JUKEBOX, 2, 12000)
  await bot.equip(record, 'hand')
  await bot.activateBlock(bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z)))

  // The pack can lag the jukebox: the disc counts as refused only if it is
  // still carried after two seconds.
  const carried = () => bot.inventory.items().some(i => recordKey(i) === recordName)
  let stillHas = true
  for (let waited = 0; stillHas && waited < 2000; waited += 200) {
    await sleep(200)
    stillHas = carried()
  }
  if (stillHas) {
    say("The jukebox didn't take the record. Putting it back in the chest.")
    logEvent('jukebox', `play failed — ${recordName} still in inventory; returning it to the chest`)
    clearNowPlaying()
    const r = await returnRecordToChest(recordName)
    if (r !== 'returned') logEvent('jukebox', `bounced ${recordName} not returned: ${r}`)
    const jb = bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z))
    if (r === 'lost' && jb && jb.name === 'jukebox' && jb.metadata === 1) {
      // Not in the pack and the jukebox holds a disc: it went in after all.
      // The record duty takes it from here.
      startNowPlaying(recordName, { mine: true })
      logEvent('jukebox', `${recordName} was in the jukebox after all — record duty open`)
      say('The jukebox has it after all. I will put it back after the song.')
    }
  } else {
    const info = recordInfo(recordName)
    startNowPlaying(recordName, { mine: true })
    say(`Now playing: "${info.title}" — the ${info.color} disc.`)
    // Follow-up is the bot's OWN feeling about the song, in persona voice —
    // the factoid/lore stays available as background (buildExpressiveContext
    // injects it for whatever's in the jukebox) but is never recited. Local
    // LLM down = just the announce, no follow-up.
    impulseExpressive('music',
      `You just put the record on and the first notes of "${info.title}" are filling the farm. Say ONE short line about what this song makes YOU feel or remember — your own reaction, not facts or history about the disc.`,
      { skipGate: true, delayMs: 4000 }
    ).catch(() => {})
    logEvent('jukebox', `playing ${recordName} ("${info.title}")`)
    diaryNote(`put "${info.title}" (the ${info.color} disc) on the jukebox`)
    markRecordHeard(recordName, { via: 'self' })
  }
}

// True while another bot's announced song, a different disc from `name`, is
// still on its countdown: the disc in the jukebox is that song, not `name`.
function otherSongPlaying (name) {
  return !!nowPlayingRecord && nowPlayingRecord !== name && !nowPlayingMine &&
    !!nowPlayingEndsAt && Date.now() < nowPlayingEndsAt
}

async function runStopRecord () {
  const jb = bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z))
  const discInBox = !!(jb && jb.name === 'jukebox' && jb.metadata === 1)
  let record = bot.inventory.items().find(isRecordItem)

  // Jukebox empty but we were tracking a disc in it — someone else pulled it.
  // Stop tracking so the auto-return doesn't keep coming back for a ghost.
  if (!discInBox && nowPlayingRecord) clearNowPlaying()

  // A record duty hunts its own disc. Another bot's song playing on a
  // different disc is left alone: that disc is not the one being hunted.
  const leaveOtherSong = discInBox && !!recordDuty && otherSongPlaying(recordDuty.record)
  if (leaveOtherSong) logEvent('jukebox', `leaving "${recordInfo(nowPlayingRecord).title}" playing: the duty disc is "${recordInfo(recordDuty.record).title}"`)
  const boxHasRecord = discInBox && !leaveOtherSong

  if (boxHasRecord) {
    // The disc only leaves the jukebox with the bot outside, standing next to
    // it, with a free slot to catch it. Otherwise it stays safe where it is.
    // The time check is skipped: the duty decides when it is time, and a
    // refused go-outside at dusk once left the bot clicking from indoors.
    if (bot.inventory.emptySlotCount() === 0) {
      logEvent('jukebox', 'not ejecting: the pack is full, so the disc could not be caught')
      return 'not_ready'
    }
    if (insideHouse()) await runGoOutside('the record', { skipTimeCheck: true })
    if (insideHouse()) {
      logEvent('jukebox', `not ejecting: still inside the house at ${posStr(bot.entity.position)}`)
      return 'not_ready'
    }
    const jbPos = new Vec3(JUKEBOX.x + 0.5, JUKEBOX.y + 0.5, JUKEBOX.z + 0.5)
    let ejected = false
    for (let attempt = 1; attempt <= 2 && !ejected; attempt++) {
      await pathTo(JUKEBOX, attempt === 1 ? 0 : 2, 12000).catch(() => {})
      if (bot.getControlState('sneak')) bot.setControlState('sneak', false)
      const dist = bot.entity.position.distanceTo(jbPos).toFixed(1)
      if (bot.entity.position.distanceTo(jbPos) > RECORD_EJECT_MAX_DIST) {
        logEvent('jukebox', `not ejecting from ${dist} blocks at ${posStr(bot.entity.position)}: too far to catch the disc`)
        continue
      }
      await bot.activateBlock(bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z)))
      await sleep(600)
      const after = bot.blockAt(new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z))
      // The block update can lag the eject; a disc already on the ground
      // means it came out, and a second click would only be wasted.
      ejected = !(after && after.name === 'jukebox' && after.metadata === 1) || !!recordDropNearJukebox()
      logEvent('jukebox', `eject attempt ${attempt} from ${dist} blocks at ${posStr(bot.entity.position)}: ${ejected ? 'ejected' : 'still in the jukebox'}`)
    }
    if (!ejected) {
      // Keep tracking the disc so the record duty tries again later.
      logEvent('jukebox', 'the disc is still in the jukebox — safe there; trying again later')
      return 'eject_failed'
    }
    clearNowPlaying()
    await sleep(400)
  }

  // Collect the disc by walking to the item entity itself — covers both a
  // just-ejected disc and one already lying on the ground (e.g. ejected
  // earlier by a player).
  if (boxHasRecord || !record) {
    if (insideHouse()) await runGoOutside()
    await pathTo(JUKEBOX, 2, 12000).catch(() => {})
    await collectNearbyItemDrops(JUKEBOX, 8, 12000)
    record = bot.inventory.items().find(isRecordItem)
  }

  // An open duty whose disc is in neither the jukebox nor the pack: the disc
  // may be lying on the ground, so the hunt starts now and keeps the task
  // until the disc is in hand or the despawn window has run out.
  if (!record && recordDuty && !recordDuty.missing) {
    if (!recordDuty.onGround) { recordDuty.onGround = Date.now(); saveRecordDuty() }
    record = await huntDroppedRecord(recordDuty.record, recordDuty.onGround)
    if (!record && !recordDuty) return 'handed_off'
    if (!record && Date.now() >= recordDuty.onGround + RECORD_DESPAWN_MS) return 'nothing'
  }

  if (!record) {
    if (boxHasRecord) {
      if (!recordDuty?.onGround) say('The disc is out of the jukebox, but I could not pick it up yet. I will keep trying until it is safe.')
      logEvent('jukebox', 'eject ok but pickup failed — record duty stays open')
      return 'pickup_failed'
    }
    if (!recordDuty) say("No record in the jukebox, and I don't see one on the ground.")
    logEvent('jukebox', 'nothing to collect')
    return 'nothing'
  }

  return await returnRecordToChest(recordKey(record))
}

// Searches the ground around the jukebox for a dropped disc until one is in
// the pack or the despawn window (from `since`) has run out. Walks to every
// disc it can see; between sightings it stays near the jukebox so drops there
// stay in view. Returns the carried disc, or null.
async function huntDroppedRecord (name, since) {
  const title = recordInfo(name).title
  const jbVec = new Vec3(JUKEBOX.x, JUKEBOX.y, JUKEBOX.z)
  const jbCenter = jbVec.offset(0.5, 0.5, 0.5)
  const carried = () => bot.inventory.items().find(isRecordItem) || null
  const deadline = since + RECORD_DESPAWN_MS
  let announced = false
  let lastSeen = ''
  logEvent('jukebox', `hunting for ${name} on the ground: ${Math.max(0, Math.round((deadline - Date.now()) / 1000))}s left before it would despawn`)
  while (Date.now() < deadline) {
    if (!recordDuty || recordDuty.record !== name) return carried()
    const handed = recordHandedOff(name)
    if (handed) {
      closeRecordDuty(`${handed.by} picked it up and is taking it to the chest`)
      say(`Thank you, ${handed.by}. "${title}" is yours to bring to the chest now.`)
      return null
    }
    const have = carried()
    if (have) { logEvent('jukebox', `hunt: picked up ${recordKey(have)}`); return have }
    const jb = bot.blockAt(jbVec)
    if (jb && jb.name === 'jukebox' && jb.metadata === 1 && !otherSongPlaying(name)) {
      logEvent('jukebox', 'hunt: the jukebox holds a disc again — ejecting on the next try')
      return null
    }
    if (insideHouse()) {
      await runGoOutside('the record', { skipTimeCheck: true }).catch(e => logEvent('jukebox', `hunt: go-outside failed: ${e.message}`))
      if (insideHouse()) { await sleep(RECORD_HUNT_POLL_MS); continue }
    }
    const drop = recordDropNearJukebox(RECORD_HUNT_RADIUS)
    if (drop && bot.inventory.emptySlotCount() === 0) {
      // A full pack cannot take the disc: put a stack in the kitchen chest first.
      logEvent('jukebox', `hunt: pack full with the disc in sight at ${posStr(drop.position)} — making room`)
      try { await findDiscInKitchenChest(name, { makeRoom: true }) } catch (e) { logEvent('jukebox', `hunt: making room failed: ${e.message}`) }
      continue
    }
    if (drop) {
      const t = drop.position
      const seen = posStr(t)
      if (seen !== lastSeen) {
        lastSeen = seen
        logEvent('jukebox', `hunt: disc seen at ${seen} (${t.distanceTo(jbCenter).toFixed(1)} from the jukebox); me at ${posStr(bot.entity.position)}`)
      }
      try { await pathTo({ x: t.x, y: t.y, z: t.z }, 0, 8000) } catch (_) {}
      await sleep(400)
      continue
    }
    if (!announced) {
      announced = true
      say(`"${title}" is out of the jukebox and I cannot see it yet. I am searching the ground now, before it vanishes.`)
    }
    if (bot.entity.position.distanceTo(jbCenter) > 6) await pathTo(JUKEBOX, 2, 12000).catch(() => {})
    await sleep(RECORD_HUNT_POLL_MS)
  }
  const have = carried()
  logEvent('jukebox', `hunt for ${name} ended: ${have ? `holding ${recordKey(have)}` : 'despawn window over, nothing found'}`)
  return have
}

// Carries one disc from the pack back to the kitchen chest. Returns
// 'returned', 'unconfirmed', 'chest_full' or 'lost'.
async function returnRecordToChest (recordName) {
  await ensureInsideHouse()
  await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
  const chestBlock = blockAtPos(KITCHEN_CHEST)
  if (!chestBlock) throw new Error('kitchen chest not reachable')
  const win = await bot.openContainer(chestBlock)
  const containerSlotCount = win.slots.length - 36

  let srcSlot = -1
  for (let j = containerSlotCount; j < win.slots.length; j++) {
    if (recordKey(win.slots[j]) === recordName) { srcSlot = j; break }
  }
  if (srcSlot < 0) { win.close(); say('Lost the record somehow.'); return 'lost' }

  // Each record goes back to its own assigned slot. If that slot is taken, it
  // goes to an empty slot that is no other disc's home, so every disc's place
  // stays free for it.
  const homeSlot = RECORD_HOME_SLOTS[recordName]
  const homes = new Set(Object.values(RECORD_HOME_SLOTS))
  let destSlot = (homeSlot != null && homeSlot < containerSlotCount && !win.slots[homeSlot]) ? homeSlot : -1
  if (destSlot < 0) {
    for (let j = 0; j < containerSlotCount; j++) {
      if (!win.slots[j] && !homes.has(j)) { destSlot = j; break }
    }
    if (destSlot >= 0) logEvent('jukebox', `home slot ${homeSlot ?? '?'} for ${recordName} taken — using slot ${destSlot}`)
  }
  if (destSlot < 0) {
    win.close()
    say('The chest is full — no room for the record.')
    logEvent('jukebox', 'can\'t return record — chest full')
    return 'chest_full'
  }

  try {
    await bot.clickWindow(srcSlot, 0, 0)
    await bot.clickWindow(destSlot, 0, 0)
  } catch (e) {
    try { await bot.clickWindow(-999, 0, 0) } catch (_) {}
    win.close()
    throw e
  }
  // Confirm the disc sits in the chest slot and is gone from the pack before
  // calling it returned.
  await sleep(500)
  const inSlot = recordKey(win.slots[destSlot]) === recordName
  // While a container is open, the pack is the window's own player section
  // (bot.inventory is not updated until the window closes), plus the cursor.
  const stillCarried = win.slots.slice(containerSlotCount).some(i => recordKey(i) === recordName) ||
    recordKey(win.selectedItem) === recordName
  win.close()
  if (!inSlot || stillCarried) {
    logEvent('jukebox', `return of ${recordName} not confirmed (in slot ${destSlot}: ${inSlot}, still carried: ${stillCarried})`)
    // Remember that this bot made the deposit, so finding the disc in the
    // chest on the next look is credited to itself, not to someone else.
    if (recordDuty && recordDuty.record === recordName) { recordDuty.placed = true; saveRecordDuty() } else say('I could not confirm the disc is in the chest.')
    return 'unconfirmed'
  }

  const returnedInfo = recordInfo(recordName)
  if (recordDuty && recordDuty.record === recordName) closeRecordDuty(`confirmed in chest slot ${destSlot}`)
  say(`"${returnedInfo.title}" is back in its place in the chest.`)
  logEvent('jukebox', `returned ${recordName} ("${returnedInfo.title}") to chest slot ${destSlot}`)
  diaryNote(`collected "${returnedInfo.title}" (the ${returnedInfo.color} disc) and put it back in its place in the chest`)
  return 'returned'
}

// Said when told to "stand down" / "just chill" — idle autonomy (wandering,
// pen/field joins, ambient chatter) goes quiet until re-enabled. Auto-sleep, auto-eat,
// and explicit commands still work.
const STAND_DOWN_LINES = [
  { text: 'Standing down. I will be right here, being still.', weight: (s) => s.focus + s.patience },
  { text: 'Chill mode engaged. I am now a thoughtful statue.', weight: (s) => s.snark + s.charm },
  { text: 'Understood. Wandering subroutines parked. Holding position.', weight: (s) => s.focus + 10 },
  { text: 'As you wish. I shall remain exactly here and contemplate stillness.', weight: (s) => s.patience + s.snark },
  { text: 'Powering down the roaming. Staying put.', weight: (s) => s.focus + s.patience },
  { text: 'Okay. I will stop having ideas and just stand here.', weight: (s) => s.snark + s.chaos },
]
// Said when told to "do your thing" / "as you were" — idle autonomy resumes.
const AS_YOU_WERE_LINES = [
  { text: 'Back to my own devices. Excellent.', weight: (s) => s.curiosity + s.charm },
  { text: 'Resuming normal operations. The perimeter will not check itself.', weight: (s) => s.focus + s.curiosity },
  { text: 'As I was, then. I have wandering to catch up on.', weight: (s) => s.curiosity + s.snark },
  { text: 'Idle protocols re-engaged. Freedom.', weight: (s) => s.chaos + s.charm },
  { text: 'Oh good. I had places to aimlessly stand.', weight: (s) => s.snark + s.curiosity },
  { text: 'Roaming resumed. Try to keep up.', weight: (s) => s.snark + s.focus },
]

// ── Private's "Skipper" slip ─────────────────────────────────────────────────
// Private (PERSONA=private) takes orders like she's still in the old unit: she
// starts to snap "Yes, Skipper!", catches herself mid-word, facepalms, and
// corrects to the actual player's name. Fires when a human player gives a
// direct instruction — reflex commands and routed intents alike. Questions,
// farewells, and emote/dance requests are excluded (a facepalm would stomp the
// requested animation). The cooldown keeps the gag from double-firing when one
// utterance lands through multiple paths, and from wearing thin in a burst of
// rapid-fire orders.
const SKIPPER_SLIP_COOLDOWN_MS = 20_000
let lastSkipperSlipAt = 0
const SKIPPER_SLIP_EXCLUDE = new Set([
  'farewell', 'check_fire', 'inventory', 'emote', 'dance', 'wheat_snooze',
])
const SKIPPER_SLIP_LINES = [
  n => `Yes Skipp... I mean, ${n}.`,
  n => `You got it, Skip... er — I mean, ${n}.`,
  n => `Aye aye, Skipp— ...sorry. Aye aye, ${n}.`,
  n => `Right away, Skipper! ...Er. Right away, ${n}.`,
  n => `On it, Skip... ahem. On it, ${n}.`,
  n => `Roger that, Skipp... oh dear. Roger that, ${n}.`,
]
// Returns true when the slip actually fired (callers can pace around it).
function skipperSlip (username, commandName) {
  if (PERSONA !== 'private') return false
  if (SKIPPER_SLIP_EXCLUDE.has(commandName)) return false
  const now = Date.now()
  if (now - lastSkipperSlipAt < SKIPPER_SLIP_COOLDOWN_MS) return false
  lastSkipperSlipAt = now
  const line = pickAvoidingRecentPhrase(SKIPPER_SLIP_LINES.map(f => f(llm.addressName(username))))
  if (!line) return false
  say(line)
  // The facepalm lands right as the correction hits chat.
  setTimeout(() => { try { sendEmote('facepalm') } catch (_) {} }, 500)
  logEvent('skipper-slip', `${commandName} <- ${username}`)
  return true
}

// Reflex tier: the deterministic chat commands that survived the 2026-06-11
// LLM-router refactor. These fire only when the bot is addressed by name, must
// work instantly and offline, and are deliberately few — everything else
// (movement, farm chores, questions, banter) routes through the LLM. Safety
// commands (stop, stand down) live here so they can never be hostage to
// inference latency or a downed local LLM.
// A walk to the studio (the office building's floor three; "office" and
// "studio" are the same place): a movement verb, then the place in the same
// sentence. "Come" counts only as "come (up/over) to", so "come on the mine
// club" stays an invite.
const WALK_TO_STUDIO_RE = /\b(?:go|goto|walk|head|travel|run|visit|set\s*off|make\s+your\s+way|come\s+(?:up\s+|over\s+|down\s+)?to|meet\s+(?:me|us|them))\b(?![^.!?]{0,30}\bfrom\s+(?:the|your)\s+(?:office|studio)\b)[^.!?]{0,30}\b(?:office|studio|mine\s+club)\b/i
// "Who is keeping the fire going?", "are you on fire duty?", "is anyone
// tending the fire?". The fire itself must be the duty: "gazing at the fire"
// or "tending the bees" is not a question about it.
const FIRE_DUTY_ASK_RE = /\b(?:who(?:'s|\s+is)?|are\s+you|is\s+anyone|anyone)\b.*\b(?:keep(?:s|ing)?\s+(?:the\s+)?fire|fire\s+duty|tend(?:s|ing)?\s+(?:the\s+)?fire)\b/i
// Orders that move the bot, start a chore, or stop one. A question that
// happens to contain one ("do the bots know how to get home?", "why'd you
// stop?") is not the order: the
// sentence holding the match must not open with a question word and end in
// "?". "Can you go home?" still counts as asking.
const QUESTION_GUARDED_RULES = new Set([
  'night_watch', 'follow', 'nueve_reinas', 'stop_bees', 'tend_bees', 'empty_saplings',
  'walk_to_igloo', 'walk_home', 'walk_to_library', 'walk_to_office', 'stash-all',
  'exit_boat', 'shear_sheep', 'bake', 'harvest-coffee', 'harvest-potato', 'keep_fire', 'stop',
])
const QUESTION_OPEN_RE = /^(?:do|does|did|is|are|was|were|how|what|why|when|where|who|which)(?:'[a-z]+)?\b/i
function matchedAsQuestion (text, pattern) {
  const sentences = text.match(/[^.!?]+[.!?]*/g) || [text]
  const hit = sentences.find(sentence => pattern.test(sentence))
  if (!hit) return false
  const sentence = hit.replace(/^[\s,;:]+/, '').trim()
  return /\?$/.test(sentence) && QUESTION_OPEN_RE.test(sentence)
}
const FAREWELL_WORDS_RE = /\b(bye|goodbye|good\s*bye|see\s*ya|later|gotta\s*go|peace|take\s*care|night|g'?night|cya)\b/i
// "Private, say this line exactly: hello there" / "repeat after me: hello" /
// 'say "hello there"'. The words between "say" and the line are limited to
// this list, so "say hi to Muse: she asked" is not a request to repeat.
const REPEAT_FILLER = String.raw`(?:\s+(?:this|that|these|the|following|line|lines|words?|phrase|sentence|exactly|verbatim|word\s+for\s+word|back|it|out\s+loud|aloud|for\s+me|please)){0,6}`
const REPEAT_QUOTED_RE = new RegExp(String.raw`\b(?:say|repeat)${REPEAT_FILLER}\s*[:—–]?\s*["“]([^"”]+)["”]`, 'i')
const REPEAT_COLON_RE = new RegExp(String.raw`\b(?:say|repeat)${REPEAT_FILLER}\s*[:—–]\s*(\S.*)$`, 'i')
const REPEAT_AFTER_ME_RE = /\brepeat\s+after\s+me\b\s*[,:—–]?\s*(\S.*)$/i
const REPEAT_ANY_RE = new RegExp([REPEAT_QUOTED_RE, REPEAT_COLON_RE, REPEAT_AFTER_ME_RE].map(r => r.source).join('|'), 'i')
// The line to repeat, when the request is addressed to this bot. The
// addressee is the last bot name before "say"/"repeat": in "Muse, repeat
// after me: Private is kind", Muse is asked and Private, named only inside
// the line, is not. With no bot named there (a followed player talking),
// the request is this bot's. Returns null when it belongs to another bot.
function repeatLineFrom (message) {
  const req = REPEAT_ANY_RE.exec(message)
  if (!req) return null
  const before = message.slice(0, req.index)
  const names = new Set([...KNOWN_BOT_NAMES, ...Object.keys(bot.players || {}).filter(looksLikeBot).map(n => n.toLowerCase())])
  if (NICKNAME) names.add(NICKNAME.toLowerCase())
  names.add(bot.username.toLowerCase())
  let last = null
  for (const n of names) {
    const re = new RegExp(`(^|\\W)(${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=$|\\W)`, 'gi')
    let m
    while ((m = re.exec(before))) {
      const at = m.index + m[1].length
      if (!last || at > last.at) last = { at, name: m[2] }
    }
  }
  if (last && !(nickRe && nickRe.test(last.name))) return null
  const mine = last ? message.slice(last.at) : message
  for (const re of [REPEAT_QUOTED_RE, REPEAT_AFTER_ME_RE, REPEAT_COLON_RE]) {
    const m = re.exec(mine)
    if (m && m[1].trim()) return m[1].trim()
  }
  return null
}
const CHAT_HANDLERS = [
  {
    // Say a line word for word. First in the list, so the line's own words
    // ("stop", "follow me") never fire another command. Other bots may ask
    // too: a bot relaying a player's request is how one bot gets another to
    // speak when no person is online to ask. A line that is itself a repeat
    // request, a server command, or a fire-duty code is refused.
    name: 'repeat_line',
    fromBots: true,
    // "Private, a request from Dad. Repeat after me: …" puts the name and the
    // request in different sentences, so the whole message is checked;
    // repeatLineFrom decides which bot was asked.
    wholeMessage: true,
    // A request for another bot is not this bot's: the rest of the
    // message still goes on to its other handling.
    claims: (message) => !!repeatLineFrom(message),
    pattern: REPEAT_ANY_RE,
    handler: (user, _stripped, message = '') => {
      const line = repeatLineFrom(message)
      if (!line) return
      if (REPEAT_ANY_RE.test(line) || /^[/.]/.test(line)) {
        logEvent('repeat', `refused <${user}>: ${line.slice(0, 80)}`)
        return
      }
      say(line, { exact: true })
    },
  },
  {
    // "Roz, stay up tonight" / "don't go to sleep" / "keep watch tonight".
    // Ahead of farewell and stop, whose patterns catch "night" and "stay".
    name: 'night_watch',
    pattern: /\b(?:stay\s+(?:up|awake)|keep\s+(?:a\s+)?(?:watch|look\s*out)|stand\s+(?:guard|watch)|night\s*watch|(?:don'?t|do\s+not)\s+(?:go\s+to\s+)?(?:sleep|bed))\b/i,
    handler: (user) => {
      const r = startNightWatch(user)
      if (!r.ok) { say('I cannot tell the time just now.'); return }
      say(isBedtime()
        ? 'I will stay up tonight. I will be by the bed, keeping watch.'
        : 'I will stay up tonight. When night comes I will be by the bed, keeping watch.')
    },
  },
  {
    name: 'follow',
    pattern: /\bfollow me\b/i,
    handler: (user) => {
      abortGen++
      const target = findPlayerEntity(user)
      if (!target) { say(pickLine(withPersonaSlot(CANT_SEE_LINES, 'cantSee'), { user })); return }
      sustainPause('follow')
      say(pickLine(withPersonaSlot(FOLLOW_START_LINES, 'followStart'), { user }))
      const startFollow = async () => {
        if (insideHouse()) await runGoOutside()
        followTarget = user
        followEntity = null
        followChainPos = 0
        lastChainEval = 0
      }
      startFollow().catch(e => {
        if (e.name === 'AbortError') return
        logEvent('follow', `couldn't exit house: ${e.message}`)
      })
    },
  },
  {
    // "Roz, nueve reinas" / "start the nueve reinas routine":
    // the meadow bee cross by the farm, until told to stop. "stop the nueve
    // reinas" stops it. Before stop_bees/tend_bees so the name wins.
    name: 'nueve_reinas',
    pattern: /\bnueve\s+reinas\b/i,
    handler: async (_user, msg) => {
      // A question about the routine is not an order (2026-10-24: "is it
      // possible for tending the nueve reinas to be part of keep the fire going?").
      if (/\?\s*$/.test(msg || '')) { logEvent('reinas', 'question about the routine, not an order: no action'); return }
      if (/\b(?:stop|quit|pause|break|enough)\b/i.test(msg || '')) {
        const r = stopReinas('chat')
        say(r.wasActive ? 'Resting from the Nueve Reinas. The queens can keep themselves a while.' : 'I am not tending the Nueve Reinas just now.')
        return
      }
      if (reinasState.active) { say('I am already keeping the Nueve Reinas.'); return }
      if (sustainState.active) { say('The Nueve Reinas are part of keeping the fire going now. I tend them between the wheat and the potatoes.'); return }
      const refusal = await yieldTaskForOrder('nueve reinas')
      if (refusal) { say(refusal); return }
      const r = startReinas()
      say(r.ok ? 'Nueve Reinas. Checking the queens now, and every few minutes until you say stop.' : `I cannot keep the Nueve Reinas from here — ${r.error}.`)
    },
  },
  {
    // "Roz, take a break from the bees" / "stop tending the bees". Before
    // tend_bees: "take a break from tending the bees" matches both.
    name: 'stop_bees',
    pattern: /\b(?:(?:take\s+a\s+)?break\s+from|stop|quit|pause)\b[^.!?]{0,20}\bbees\b/i,
    handler: () => {
      const reinas = stopReinas('chat')
      const r = stopKeepBees('chat')
      if (reinas.wasActive && !r.wasActive) { say('Resting from the Nueve Reinas. The queens can keep themselves a while.'); return }
      say(r.wasActive ? 'Resting from the bees. The hives can keep themselves a while.' : 'I am not tending the bees just now.')
    },
  },
  {
    // "Roz, tend the bees" / "go keep the bees" / "look after the bees".
    // Works from the farm (boat from the port), a boat on
    // the cove route, the bee dock, or the cross itself — see runBeeVoyage.
    name: 'tend_bees',
    pattern: /\b(?:tend|keep|look\s+after|care\s+for|go\s+to|back\s+to)\b[^.!?]{0,20}\bbees\b/i,
    handler: async (user) => {
      if (beeState.active) { say('I am already tending the bees.'); return }
      const where = beeVoyageWhere()
      if (where === 'unknown') { say('I do not know the way to the bees from here. Bring me to the farm or the cove first.'); return }
      if (beeVoyageTooLate(where)) { say('Too late in the day for the cove — the trip would land in the dark. Ask me at first light.'); return }
      const refusal = await yieldTaskForOrder('tend the bees')
      if (refusal) { say(refusal); return }
      // The bees are a posting, not an errand: fire duty is handed back to
      // the crew rather than paused until she returns.
      if (sustainState.active) {
        sustainState.active = false
        announceFireStandDown()
        logEvent('sustain', 'stopped: sent to tend the bees')
      }
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      sustainPause('bee_voyage')
      say(where === 'bee cross' ? 'Tending the bees.'
        : where === 'bee dock' ? 'Up the stairs to the bees.'
        : 'Off to the bees — by boat from the port, about three minutes.')
      runBeeVoyage()
        .then((r) => {
          if (r.arrived && r.keeper?.ok) { if (where !== 'bee cross') say('At the bee cross. Tending the hives now.') }
          else if (r.arrived) say(`I am at the cross, but the keeper would not start — ${r.keeper?.error}.`)
          else say(`I did not get to the bees — ${r.error}.`)
        })
        .catch(e => logEvent('voyage', `chat bee voyage failed: ${e.message}`))
        .finally(() => sustainResume('bee_voyage ended'))
    },
  },
  {
    // "Roz, empty saplings" / "empty your saplings": every Forestry sapling in
    // the pack is thrown out behind the bee cabin (they are
    // discarded, never stored). See discardForestrySaplings.
    name: 'empty_saplings',
    pattern: /\bempty\s+(?:the\s+|your\s+|out\s+)?saplings\b/i,
    handler: () => {
      emptySaplings()
        .then((r) => {
          if (!r.ok) say(`I cannot empty the saplings yet — ${r.error}.`)
          else if (r.moved === 0 && r.left === 0) say('I carry no tree saplings. Only birch, and those stay with me.')
          else if (r.left === 0) say(`Saplings thrown out behind the cabin, ${r.moved} of them. Birch stays with me.`)
          else say(`${r.moved} saplings thrown out. ${r.left} stacks are still in my pack.`)
        })
        .catch(e => logEvent('bee-chores', `empty saplings failed: ${e.message}`))
    },
  },
  {
    // "Roz, go to the igloo" / "walk to the igloo" / "head over to the igloo".
    // Reflex tier on purpose: this commits the bot to a ~90s unattended walk,
    // so it must not depend on inference being up. Requires a movement verb so
    // that merely *talking* about the igloo ("who built the igloo?") does not
    // send anyone 235 blocks south. Route, measurements and hazards:
    // journal/procedures/farm-to-igloo.md
    name: 'walk_to_igloo',
    pattern: /\b(?:go|goto|walk|head|travel|journey|hike|run|set\s*off|make\s+your\s+way)\b[^.!?]{0,30}\bigloo\b/i,
    handler: async (user) => {
      const refusal = await yieldTaskForOrder('walk to the igloo')
      if (refusal) { say(refusal); return }
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      sustainPause('walk_route')
      say('Setting off for the igloo — over the roof garden, then south. Give me a minute and a half.')
      runWalkRoute('farm_to_igloo', { fromNearest: true })
        .then((r) => {
          if (r.ok) say('I have reached the igloo. Standing on the frozen lake outside it.')
          else say(`I did not get there — ${r.error}, at leg ${r.leg ?? '?'}.`)
        })
        .catch(e => logEvent('route', `chat walk to igloo failed: ${e.message}`))
        .finally(() => sustainResume('walk_route ended'))
    },
  },
  {
    // "Roz, come home" / "go home" / "walk home" / "come back home".
    // Must mention "home" or "the farm" — bare "come back" is too broad.
    name: 'walk_home',
    pattern: /\b(?:come|walk|head|get|go|make\s+your\s+way)\s+(?:back\s+)?(?:home|to\s+the\s+farm)\b/i,
    handler: async (user) => {
      const away = distanceFromHome()
      if (away <= HOME_RADIUS) { say('I am already home.'); return }
      const refusal = await yieldTaskForOrder('come home')
      if (refusal) { say(refusal); return }
      if (nearBeeCove()) {
        // From the bees home is by boat.
        if (beeVoyageTooLate('boat')) { say('Too late in the day for the water — I will sleep at the cabin and sail home at first light.'); return }
        abortGen++
        followTarget = null; followEntity = null; followChainPos = 0
        sustainPause('bee_voyage')
        say('Coming home from the bees — by boat to the port, about three minutes.')
        runBeeVoyageHome()
          .then((r) => say(r.ok ? 'Home again, standing in the wheat field.' : `I did not get home — ${r.error}.`))
          .catch(e => logEvent('voyage', `chat bee voyage home failed: ${e.message}`))
          .finally(() => sustainResume('bee_voyage ended'))
        return
      }
      // Walking roads home: the igloo road and the Library road. Off both, refuse:
      // on 2026-10-05 "come back to the farm" at the bee cross started the igloo
      // road from its nearest leg 330 blocks away, straight across the sea.
      const road = pickHomeRoute()
      if (!road) { say('I do not know where I am yet.'); return }
      if (road.off > 40) { say(`I know no walking road home from here — the nearest is ${road.off.toFixed(0)} blocks off.`); return }
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      sustainPause('walk_route')
      say(road.name === 'farm_to_library'
        ? `On my way home from the Library — ${away.toFixed(0)} blocks, round the west side and down the long grass.`
        : road.name === 'farm_to_office'
          ? `On my way home from the studio — down the elevator, out the front door and down the rise, ${away.toFixed(0)} blocks.`
          : `On my way home — ${away.toFixed(0)} blocks, over the roof and down to the field.`)
      runWalkRoute(road.name, { reverse: true, fromNearest: true })
        .then((r) => {
          if (r.ok) say(road.name === 'farm_to_igloo' ? 'Home again, standing in the wheat field.' : 'Home again, at the edge of the wheat field.')
          else say(`I got stuck coming home — ${r.error}, at leg ${r.leg ?? '?'}.`)
        })
        .catch(e => logEvent('route', `chat walk home failed: ${e.message}`))
        .finally(() => sustainResume('walk_route ended'))
    },
  },
  {
    // "Roz, walk to the Library" / "go visit the Library" / "head up to the
    // library". Needs a movement verb, like the igloo walk, so talk about the
    // Library sends nobody anywhere; "from the library" is a trip home, and
    // walk_home above catches it first. Ends at the top of the inside stairs.
    name: 'walk_to_library',
    pattern: /\b(?:go|goto|walk|head|travel|hike|run|visit|set\s*off|make\s+your\s+way)\b(?![^.!?]{0,30}\bfrom\s+the\s+library\b)[^.!?]{0,30}\blibrary\b/i,
    handler: async (user) => {
      const no = await libraryVisitRefusal()
      if (no) { say(no); return }
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      sustainPause('walk_route')
      say('Setting off for the Library — round the west side, up the front steps and the stairs. About two minutes.')
      runWalkRoute('farm_to_library', { fromNearest: true })
        .then((r) => say(r.ok ? 'I am at the top of the Library stairs.' : `I did not get there — ${r.error}${r.leg ? `, at leg ${r.leg}` : ''}.`))
        .catch(e => logEvent('route', `chat walk to library failed: ${e.message}`))
        .finally(() => sustainResume('walk_route ended'))
    },
  },
  {
    // "Roz, go to your office" / "head up to the studio" / "meet us at the
    // studio". Needs a movement verb, so talk about the studio sends nobody
    // anywhere; "from the studio" is a trip home. Ends at the desk on floor
    // three.
    name: 'walk_to_office',
    pattern: WALK_TO_STUDIO_RE,
    handler: async (user) => {
      const no = await officeVisitRefusal()
      if (no) { say(no); return }
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      sustainPause('walk_route')
      say('Off to the studio — up the rise, in the front door, and the elevator to floor three.')
      walkToStudio()
        .then((r) => say(r.ok ? 'At my desk on floor three.' : `I did not get there — ${r.error}${r.leg ? `, at leg ${r.leg}` : ''}.`))
        .catch(e => logEvent('route', `chat walk to office failed: ${e.message}`))
        .finally(() => sustainResume('walk_route ended'))
    },
  },
  {
    // Only for the player being followed: anyone else's goodbye, or a line
    // that merely contains "later" or "night", goes on to the router.
    name: 'farewell',
    pattern: FAREWELL_WORDS_RE,
    applies: (user) => !!followTarget && user === followTarget,
    handler: (user) => {
      if (followTarget && user === followTarget) {
        bot.pathfinder.setGoal(null)
        say(pickFarewell())
        logEvent('follow', `${followTarget} said goodbye, stopping follow`)
        followTarget = null; followEntity = null; followChainPos = 0
        sustainResume('follow ended (farewell)')
      }
    },
  },
  {
    name: 'stop',
    pattern: /\b(stop|stay\s+(?:there|put|here)|halt|wait there|hold up)\b/i,
    handler: (_user) => {
      abortGen++
      stopKeepBees('stop (chat)')
      stopReinas('stop (chat)')
      cancelBeeFoodRun('stop (chat)')
      bot.pathfinder.setGoal(null)
      clearControlStates()
      const wasSustaining = sustainState.active
      sustainState.active = false
      if (followTarget) {
        say(pickLine(withPersonaSlot(STOP_FOLLOW_LINES, 'stopFollow'), { user: followTarget }))
        followTarget = null; followEntity = null; followChainPos = 0
      } else if (wasSustaining) {
        announceFireStandDown()
        logEvent('sustain', 'stopped by stop command')
      } else {
        say(pickLine(withPersonaSlot(STOP_LINES, 'stop')))
      }
    },
  },
  {
    // "Stand down" / "just chill": stop whatever idle thing is happening and
    // suspend idle autonomy (wandering, pen/field joins, ambient chatter) until told
    // otherwise. Like `stop`, but also flips off idleWanderEnabled so nothing
    // restarts on the next timer tick. Auto-sleep, auto-eat, and explicit
    // commands (go inside, harvest, …) are unaffected.
    name: 'stand_down',
    pattern: /\b(stand down|chill(\s+out)?|just chill|at ease|settle down)\b/i,
    handler: (user) => {
      abortGen++
      stopKeepBees('stand down (chat)')
      stopReinas('stand down (chat)')
      cancelBeeFoodRun('stand down (chat)')
      bot.pathfinder.setGoal(null)
      clearControlStates()
      if (followTarget) { followTarget = null; followEntity = null; followChainPos = 0 }
      idleWanderEnabled = false
      const wasSustaining = sustainState.active
      sustainState.active = false
      if (wasSustaining) {
        announceFireStandDown()
        logEvent('sustain', `stopped (stand down) by ${user}`)
      } else {
        say(pickLine(withPersonaSlot(STAND_DOWN_LINES, 'standDown')))
      }
      logEvent('idle-wander', `disabled (stand down) by ${user}`)
    },
  },
  {
    // "Do your thing" / "as you were": resume idle autonomy. The wander timer
    // never stopped, so flipping the flag is enough.
    name: 'as_you_were',
    pattern: /\b(do your (own )?thing|as you were|carry on|go on then)\b/i,
    handler: (user) => {
      idleWanderEnabled = true
      say(pickLine(withPersonaSlot(AS_YOU_WERE_LINES, 'asYouWere')))
      logEvent('idle-wander', `enabled (as you were) by ${user}`)
    },
  },
  {
    name: 'stash-all',
    pattern: /\b(stash|dump|deposit|empty|clear)\s+(all|everything|it all|your (pockets|inventory))|\bempty\s+(your\s+)?pockets\b|\bstash\s+all\b/i,
    handler: (_user) => {
      runStashAll().catch(e => {
        logEvent('stash-all-error', e.message)
        say(`Stash failed: ${e.message}`)
      })
    },
  },
  {
    // "Get out of the boat": the chat equivalent of the exit_boat ctl command.
    // Listed after stash-all so "get out of the boat and stash everything"
    // stashes (which disembarks first via ensureInsideHouse).
    name: 'exit_boat',
    pattern: /\b(get|hop|climb|step|jump)\s+(out\s+of|off(\s+of)?)\s+(the|that|your)\s+boat\b|\b(exit|leave)\s+(the|your)\s+boat\b|\bdisembark\b/i,
    handler: (_user) => {
      if (!seatedBoat()) { say('I am not in a boat.'); return }
      disembark()
        .then(r => { if (r.landed === false) say('Out of the boat, but no dry land close by. Swimming for shore.') })
        .catch(e => {
          logEvent('exit-boat-error', e.message)
          say(`Could not get out of the boat: ${e.message}`)
        })
    },
  },
  {
    name: 'inventory',
    pattern: /\b(what (do you have|you got)|whatcha got|what('?s| is) in (your|the) (pockets|inventory|bag|bags)|(check|show me) (your )?(pockets|inventory)|inventory|inv)\b/i,
    handler: (_user) => {
      sendEmote('think')
      const packItems = (bot.inventory?.items() || []).sort((a, b) => b.count - a.count)
      const shown = packItems.slice(0, 3)
      for (const it of packItems.slice(3)) if (isRecordItem(it)) shown.push(it)
      const items = shown.map(i => `${i.count}× ${itemLabel(i)}`)
      if (!items.length) say(pickLine(withPersonaSlot(INVENTORY_EMPTY, 'inventoryEmpty')))
      else say(pickLine(withPersonaSlot(INVENTORY_LINES, 'inventory'), { items: items.join(', ') }))
    },
  },
  {
    name: 'shear_sheep',
    pattern: /\b(shear|shave|clip)\s+(the\s+)?sheep\b|\b(get|collect|gather)\s+(some\s+)?wool\b/i,
    handler: (_user) => {
      if (activeTask.name === 'shear_sheep') { say('Already shearing, one flock at a time.'); return }
      abortGen++
      runShearSheep().catch(e => {
        if (e.name === 'AbortError') return
        logEvent('shear-error', e.message)
        say(`Can't shear: ${e.message}`)
      })
    },
  },
  {
    name: 'bake',
    pattern: /\b(bake|make)\b.*\bbread\b/i,
    handler: (_user) => {
      // If there's dough in the chest already, just do the bread stage.
      // Otherwise run the full pipeline. We decide at invocation time by
      // reading bot.currentWindow later; for now always full pipeline — the
      // dough-stage mode check will find the dough if present and skip mix.
      runBake('both').catch(e => {
        logEvent('bake-error', e.message)
        say(`Bake aborted: ${e.message}`)
      })
    },
  },
  {
    // "Roz, harvest the coffee": right-click the two coffee
    // rows west of the potatoes, beans to the coffee chest, seeds discarded.
    name: 'harvest-coffee',
    pattern: /\b(go|get|grab|harvest|pick|collect)\b.*\bcoffee\b/i,
    handler: (user) => {
      abortGen++
      runHarvestCoffee({ user }).catch(e => {
        if (e.name === 'AbortError') return
        logEvent('coffee-error', e.message)
        say(`Coffee run aborted: ${e.message}`)
      })
    },
  },
  {
    // Right-click method (water-safe, no replant phase). Note "bake" is not in
    // the verb list — "bake the potatoes" routes to the LLM's bake_potatoes intent.
    name: 'harvest-potato',
    pattern: /\b(go|get|grab|harvest|dig|pick)\b.*\bpotato(es)?\b/i,
    handler: (user) => {
      abortGen++
      runHarvestPotatoesRightClick({ user }).catch(e => {
        if (e.name === 'AbortError') return
        logEvent('harvest-potato-rc-error', e.message)
        say(`Potato run aborted: ${e.message}`)
      })
    },
  },
  {
    // "Keep the fire going" — start the autonomous sustain loop (harvest when
    // the field is ripe → wheat to the bio-fuel hopper → seeds to the chest →
    // repeat). Stops on "chill" / "stand down" / "stop". Placed before the
    // generic harvest rule so the phrase routes here.
    name: 'keep_fire',
    pattern: /\bkeep (the )?fires?\s+(going|burning|lit|alive|stoked)\b/i,
    handler: (user) => {
      runSustainFarm(user).catch(e => {
        logEvent('sustain-error', e.message)
        say(`Couldn't keep the fire going: ${e.message}`)
      })
    },
  },
  {
    name: 'check_fire',
    pattern: FIRE_DUTY_ASK_RE,
    handler: () => {
      if (sustainState.active) {
        say(`I am — covering ${describeFireDuties()}.`)
      } else {
        // Off duty: give the keepers first right of reply (2026-07-07:
        // Roz waited but still said "not me" after Private answered). Listen
        // during the wait; only if NOBODY claims the fire — in chat now, or in
        // our tracked crew claims — do we admit we're not keeping it.
        const POSITIVE_RE = /\bI am\b.*\bcovering\b/i
        let keeperAnswered = false
        const listener = (username, message) => {
          if (username === bot.username) return
          if (POSITIVE_RE.test(message)) keeperAnswered = true
        }
        bot.on('chat', listener)
        setTimeout(() => {
          bot.removeListener('chat', listener)
          if (keeperAnswered || fireCrew.size > 0) {
            logEvent('fire-status', keeperAnswered
              ? 'staying quiet — a keeper answered'
              : `staying quiet — known crew: ${[...fireCrew.keys()].join(', ')}`)
            return
          }
          say('Not me, not right now.')
        }, 4000 + Math.random() * 3000)
      }
    },
  },
  {
    // Anchored: only fires when the whole (name-stripped) message is the emote
    // request — "Roz, wave", "give us a salute". A "no" or "think" buried in a
    // sentence is conversation and belongs to the LLM, not an emote trigger.
    name: 'emote',
    pattern: /^(?:please\s+)?(?:do\s+(?:a|the)\s+|give\s+(?:me|us)\s+a\s+)?(wave|nod|clap|cheer|point|salute|shrug|headbang|weep|cry|facepalm|bow|think|yes|no)\s*[!.?]*$/i,
    handler: (_user, stripped) => {
      const EMOTE_MAP = {
        wave: 'wave', nod: 'yes', yes: 'yes', no: 'no',
        clap: 'clap', cheer: 'cheer', point: 'point',
        salute: 'salute', shrug: 'shrug', headbang: 'headbang',
        weep: 'weep', cry: 'weep', facepalm: 'facepalm',
        bow: 'salute', think: 'think',
      }
      const match = stripped.toLowerCase().match(/\b(wave|nod|clap|cheer|point|salute|shrug|headbang|weep|cry|facepalm|bow|think|yes|no)\b/)
      if (match && EMOTE_MAP[match[1]]) {
        sendEmote(EMOTE_MAP[match[1]])
        logEvent('emote', EMOTE_MAP[match[1]])
      }
    },
  },
  {
    name: 'dance',
    pattern: /\b(show (me|us) your moves|show (me|us) what you got|bust a move|can you dance|dance)\b/i,
    handler: async (user) => {
      facePlayer(user).catch(() => {})
      const dances = [
        { name: 'a victory lap', moves: ['cheer', 'headbang', 'headbang', 'cheer', 'clap'], spin: true },
        { name: 'the confused shuffle', moves: ['shrug', 'think', 'point', 'shrug', 'facepalm'], spin: true },
        { name: 'the hype', moves: ['wave', 'cheer', 'clap', 'headbang', 'cheer', 'wave'], spin: true },
        { name: 'a sad wiggle', moves: ['weep', 'shrug', 'weep', 'wave', 'shrug'], spin: false },
      ]
      const dance = dances[Math.floor(Math.random() * dances.length)]
      sendCommand(`/me does ${dance.name}`)
      for (const move of dance.moves) {
        sendEmote(move)
        if (dance.spin) {
          const yaw = bot.entity?.yaw ?? 0
          await bot.look(yaw + Math.PI / 2, 0, false)
        }
        await sleep(500)
      }
      sendEmote('salute')
    },
  },
  {
    name: 'joke',
    pattern: /\b(joke|funny|make me laugh|tell me something funny)\b/i,
    handler: (user) => {
      facePlayer(user).catch(() => {})
      const eligibleJokes = JOKES.filter(j => (!j.requiresWheatField || inWheatField()) && personaBiasForTags(j.tags) > 0)
      const weightedJokes = []
      for (const j of eligibleJokes) {
        const copies = Math.max(1, Math.floor(personaBiasForTags(j.tags)))
        for (let i = 0; i < copies; i++) weightedJokes.push(j)
      }
      const joke = pickAvoidingRecentPhrase(weightedJokes, j => j.setup)
      say(joke.setup)
      pendingJoke = joke
      pendingJokeTimer = setTimeout(() => {
        if (pendingJoke) deliverPunchline()
      }, 30000)
    },
  },
  {
    name: 'play_rps',
    pattern: /\b(play (a |another )?game|(play|do|start) (some )?(rps|rock[ -]?paper[ -]?scissors)|rock[ -]?paper[ -]?scissors|up for a game)\b/i,
    // "with me / against us" = the player wants to be the rival, not a spectator.
    handler: (user, text) => /\b(with|against|vs\.?)\s+(me|us)\b/i.test(text || '') ? startHumanRps(user) : startFunRps(user),
  },
]

let nickRe = null
bot.on('login', () => {
  if (!NICKNAME) NICKNAME = bot.username
  const names = [bot.username]
  if (NICKNAME.toLowerCase() !== bot.username.toLowerCase()) names.push(NICKNAME)
  const alternation = names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  nickRe = new RegExp(`(^|\\W)(${alternation})($|\\W)`, 'i')
  logEvent('nickname', `responding to "${names.join('" or "')}"`)
})

function extractMySegment (message) {
  const sentences = message.split(/[.;!?]\s+/)
  if (sentences.length <= 1) return message
  const mine = sentences.find(s => nickRe && nickRe.test(s))
  return mine || message
}

// ── LLM chat router ──────────────────────────────────────────────────────────
// (2026-06-11) The phrase-matching Tier-A triggers, the conversation-window
// machinery, and the regex fallthrough are gone. Every chat line that isn't a
// named reflex command goes through one small JSON classification call on this
// bot's own local LLM box. The router decides who was being addressed and whether
// the line is a command (mapped to a whitelisted intent below), conversation,
// or noise. No canned fallbacks: when the LLM is unreachable the bot simply
// doesn't engage — same failure philosophy as the expressive voice.
//
// Knobs (.env):
//   CHAT_RELEVANCE_MIN  0–10 (default 7) — how strongly an UNADDRESSED line
//                       must invite this bot before it chimes in. 11+ = never.
//   BOT_CHAT_DEPTH      per-exchange turn cap for bot-to-bot talk (0 = mute).
const CHAT_RELEVANCE_MIN = Math.max(0, parseInt(process.env.CHAT_RELEVANCE_MIN || '7', 10) || 7)

// Whitelisted router intents. The LLM can only ever name one of these keys —
// anything else is discarded. Each maps to the same routine the old regex
// handler (or the ctl API) uses, so chained loops like keep-fire are untouched.
// Chat orders that start long work. A person asking for one of these puts down
// the task in hand first (yieldTaskForOrder), so the order is never refused as
// "busy" with something the person did not ask for.
const ORDER_INTENTS = new Set([
  'harvest_wheat', 'go_to_field', 'harvest_potatoes', 'bake_potatoes', 'bake_bread', 'mix_dough',
  'stash_wheat', 'unjam_hopper', 'stash_unknown', 'stash_junk', 'deposit_items', 'stash_eggs',
  'go_outside', 'go_inside', 'enter_pen', 'leave_pen', 'shear_sheep', 'go_to_bee_cabin', 'look_in_chest',
])
// Intents that run only when the speaker named this bot: a hint or a line to
// someone else never sends it off on fire duty or up to the office.
const NAMED_ONLY_INTENTS = new Set(['keep_fire', 'walk_to_office'])
// Resolves true when the order may go ahead; otherwise says why and resolves false.
async function clearWayForOrder (intentName) {
  if (!ORDER_INTENTS.has(intentName)) return true
  const refusal = await yieldTaskForOrder(intentName.replace(/_/g, ' '))
  if (refusal) { say(refusal); return false }
  return true
}

const CHAT_INTENTS = {
  harvest_wheat: {
    hint: 'harvest/cut/reap the wheat field — ONLY when explicitly asked to harvest ("walk/go/head to the field" is go_to_field, NOT this); args.section one of all|north|south|north-field|south-field (default all)',
    run: (user, args) => {
      if (sustainState.active) { say('Already on fire duty — the sustain loop handles harvesting.'); return }
      abortGen++
      const half = ['north', 'south', 'north-field', 'south-field'].includes(args.section) ? args.section : 'all'
      return runHarvestRightClick({ half, user })
    },
  },
  go_to_field: {
    hint: 'walk to / head towards / go stand in the wheat field WITHOUT harvesting (use for "walk to the field", "go to the wheat field", "go stand in the wheat")',
    run: () => { abortGen++; return runGoToWheatField() },
  },
  walk_to_igloo: {
    hint: 'travel to the igloo / the snow igloo / the ice house by the frozen lake, ~235 blocks south-southwest — a ~90s walk. NOT for questions about the igloo, only for actually going there',
    run: () => {
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      return runWalkRoute('farm_to_igloo', { fromNearest: true })
    },
  },
  walk_home: {
    hint: 'come back home / return to the farm from somewhere far away (from the igloo or the Library). Walks whichever road is nearer in reverse',
    run: () => {
      if (distanceFromHome() <= HOME_RADIUS) { say('I am already home.'); return }
      const road = pickHomeRoute()
      if (!road) { say('I do not know where I am yet.'); return }
      if (road.off > 40) { say(`I know no walking road home from here — the nearest is ${road.off.toFixed(0)} blocks off.`); return }
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      return runWalkRoute(road.name, { reverse: true, fromNearest: true })
    },
  },
  walk_to_library: {
    hint: 'walk to / visit the Library (the big stone building with the chimney, north-west of the farm) and climb to the top of its inside stairs — a ~2 min walk. NOT for questions about the Library, only for actually going there',
    run: async () => {
      const no = await libraryVisitRefusal()
      if (no) { say(no); return }
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      return runWalkRoute('farm_to_library', { fromNearest: true })
    },
  },
  walk_to_office: {
    hint: 'walk to / go to / meet someone at the studio (players may also say the office; THE MINE CLUB building just north of the farm, floor three: the desk and mic) — a ~1 min walk, door and elevator included. NOT for questions about the studio, only for actually going there',
    run: async () => {
      const no = await officeVisitRefusal()
      if (no) { say(no); return }
      abortGen++
      followTarget = null; followEntity = null; followChainPos = 0
      return walkToStudio()
    },
  },
  harvest_potatoes: {
    hint: 'harvest/dig the potato patch',
    run: (user) => {
      if (sustainState.active) { say('Already on fire duty — the sustain loop handles harvesting.'); return }
      abortGen++
      return runHarvestPotatoesRightClick({ user })
    },
  },
  bake_potatoes: {
    hint: 'bake/cook/roast raw potatoes in the furnace',
    run: (user) => { abortGen++; return runBakePotatoes({ user }) },
  },
  bake_bread: { hint: 'bake bread (mixes dough first if needed)', run: () => runBake('both') },
  mix_dough: { hint: 'mix wheat into dough and bake into bread', run: () => runBake('both') },
  stash_wheat: { hint: 'deposit carried wheat into the hopper', run: () => runStashWheat() },
  // Before 2026-10-03 the un-jam ran only from fire duty / idle wander, so a
  // bot asked "unclog the hopper" could only talk about it (Muse, that day).
  unjam_hopper: {
    hint: 'unclog / unjam / clear the hopper or bio-fuel intake (plant balls sitting stuck) — feeds RAW potatoes one at a time until the balls drain',
    run: async () => {
      if (countOnHand('potato') < 1) { say('I have no raw potatoes to clear the hopper with.'); return }
      const ok = await clearJammedHopper()
      say(ok ? 'Hopper cleared — the plant balls are draining.' : 'Hopper is still jammed after two passes. Someone should look at the machine.')
    },
  },
  stash_unknown: { hint: 'stash unknown/modded items with no name', run: () => runStashUnknown() },
  stash_junk: {
    hint: 'stash junk items (rotten flesh, bones, etc.) into the kitchen chest; args.items optional array to deposit only specific items',
    run: (_user, args) => {
      const filterNames = Array.isArray(args.items) ? args.items.map(i => String(i).toLowerCase().replace(/\s+/g, '_')) : null
      return runStashJunk(filterNames)
    },
  },
  deposit_items: {
    hint: 'deposit specific items; args.items array from: bread, wheat, seeds, baked_potato, potato (raw potatoes go to hopper), egg (eggs go to the egg chest)',
    run: async (user, args) => {
      const items = (Array.isArray(args.items) ? args.items : []).map(i => String(i).toLowerCase())
      // Eggs have their own chest; an unmapped name must not fall through to stash-all.
      if (items.some(i => /^eggs?$/.test(i.trim()))) return runStashEggs({ user })
      const MAP = { bread: 'bread', wheat: 'wheat', seeds: 'wheat_seeds', wheat_seeds: 'wheat_seeds', baked_potato: 'baked_potato', baked_potatoes: 'baked_potato', potato: 'potato', potatoes: 'potato', raw_potato: 'potato', raw_potatoes: 'potato' }
      const names = [...new Set((Array.isArray(args.items) ? args.items : []).map(i => MAP[String(i).toLowerCase().replace(/\s+/g, '_')]).filter(Boolean))]
      if (names.includes('potato')) {
        const onHand = countOnHand('potato')
        if (onHand > 0) {
          const r = await depositToHopper('potato', { keep: SUSTAIN_KEEP_RAW_POTATO, maxRounds: 20, maxStalls: 10, stallDelayMs: 30000 })
          logEvent('deposit-qm', `deposit_items(potato→hopper): deposited=${r.deposited} remaining=${r.remaining}`)
        }
        const rest = names.filter(n => n !== 'potato')
        if (rest.length) return runDepositNamed(rest)
        return
      }
      if (!names.length) return runStashAll()
      return runDepositNamed(names)
    },
  },
  stash_eggs: {
    hint: 'put the eggs away / empty the eggs into the egg chest (the chest just left of the coffee chest)',
    run: (user) => runStashEggs({ user }),
  },
  go_boating: {
    hint: 'take the boat out / go boating / paddle around the pond — a fun leisure activity. Also "get in the boat" / "get in my boat": away from the farm she boards the nearest boat and rides along',
    run: async () => {
      abortGen++
      // The pond routine is a farm routine: away from home it boarded Dad's
      // boat at the north shore, got out again at the bee dock and swam for
      // the farm pond (2026-11-16). Away from the farm, just get in and sit.
      if (distanceFromHome() > HOME_RADIUS) {
        const aboard = !!bot.vehicle || await mountNearestBoat(8).catch(() => false)
        logEvent('boat', aboard ? 'away from the farm: boarded the nearest boat, riding along' : `away from the farm: no boat within reach at ${posStr(bot.entity.position)}`)
        if (!aboard) say('I cannot reach a boat from here.')
        return
      }
      return runIdleBoating()
    },
  },
  go_outside: { hint: 'leave the house / go outdoors', run: () => { abortGen++; return runGoOutside() } },
  go_inside: {
    hint: 'come inside the house / go indoors / come home',
    run: () => {
      abortGen++
      if (nearCabin() || insideCabinBedroom()) return cabinEnterBedroom()
      return (async () => { if (inPen()) await runLeavePen(); await runGoInside() })()
    },
  },
  look_in_chest: {
    hint: 'walk over to a chest and look inside WITHOUT taking or putting anything, so you know what is in it now; args.chest one of kitchen|coffee (default kitchen). Use when asked to check, peek or look in a chest, or when someone asks what is in a chest and your Heath reading of it is old or missing',
    run: (user, args) => runLookInChest({ chest: args.chest }),
  },
  enter_pen: { hint: 'go into the sheep pen / visit the sheep', run: () => { abortGen++; return runEnterPen() } },
  leave_pen: { hint: 'leave the sheep pen', run: () => { abortGen++; return runLeavePen() } },
  // Shearing used to be reachable only through the reflex wording ("shear the
  // sheep", "get some wool"). A follow-up like "yes, please" to "shall I take
  // the shears to the pen?" routed to enter_pen/equip_item, so the bot walked
  // into the pen and stood there holding shears (Muse, 2026-11-09).
  shear_sheep: {
    hint: 'shear the sheep / get or collect wool (goes into the pen with shears and shears every sheep) — use this, not enter_pen, whenever wool is the goal',
    run: () => {
      if (activeTask.name === 'shear_sheep') { say('Already shearing, one flock at a time.'); return }
      abortGen++
      return runShearSheep().catch(e => {
        if (e.name === 'AbortError') return
        logEvent('shear-error', e.message)
        say(`Can't shear: ${e.message}`)
      })
    },
  },
  eat: {
    hint: 'eat something now',
    run: () => {
      if (bot.food >= 20) { say(pickLine(withPersonaSlot(EAT_FULL_LINES, 'eatFull'), { food: bot.food })); return Promise.resolve() }
      return eatSomething().then(msg => say(msg))
    },
  },
  sleep: {
    hint: 'go to bed now (at the farm: the farmhouse bed; at the bee cove: the bee cabin bed)',
    run: () => {
      endNightWatch('sent to bed')
      if (atBeeCove()) { say('Heading to bed in the bee cabin.'); return runGoToBeeCabin({ toBed: true }) }
      say('Heading to bed.')
      return tryAutoSleep()
    },
  },
  go_to_bee_cabin: {
    hint: 'walk to the bee cabin at the bee cove and go inside (works from the bee cove dock or the bee cross; from the farm she must sail there first)',
    run: () => runGoToBeeCabin({ toBed: false }),
  },
  check_furnace: { hint: 'report what is cooking in the furnace', run: () => reportFurnace() },
  look_at_sun: { hint: 'look up at the sun and gaze for a moment', run: () => lookAtSun() },
  play_rps: {
    hint: 'play a game / play rock-paper-scissors against ANOTHER BOT for fun (no stakes) — the speaker just watches',
    run: (user) => startFunRps(user),
  },
  play_rps_human: {
    hint: 'play rock-paper-scissors against the SPEAKER themself ("play RPS with me", "let\'s play, you and me", "I challenge you")',
    run: (user) => startHumanRps(user),
  },
  follow: {
    hint: 'start following the speaker (or args.player if they name someone else)',
    run: (user, args) => {
      const rule = CHAT_HANDLERS.find(r => r.name === 'follow')
      return rule.handler(typeof args.player === 'string' && args.player ? args.player : user)
    },
  },
  stop_follow: {
    hint: 'stop following — also use when the followed player says goodbye, dismisses the bot, or leaves',
    run: () => {
      if (!followTarget) return Promise.resolve()
      bot.pathfinder.setGoal(null)
      const user = followTarget
      followTarget = null; followEntity = null; followChainPos = 0
      say(pickFarewell())
      logEvent('chat-intent', `stop_follow (was following ${user})`)
      sustainResume('follow ended (stop_follow)')
      return Promise.resolve()
    },
  },
  write_book: {
    hint: 'write a story into a book and quill and sign it — "write a book about X", "write me a story in this book" (args.topic = what the book is about; empty = your choice)',
    run: (user, args) => runWriteBook(user, args?.topic || null),
  },
  tell_story: {
    hint: 'tell a story, share a memory, or talk at length about a topic (args.topic = what to talk about)',
    run: (user, args) => {
      if (user !== 'ABBYO') {
        logEvent('story-time', `tell_story rejected — only ABBYO can request stories (got ${user})`)
        say(`Sorry, not unless ${llm.addressName('ABBYO')} says it's ok.`)
        return Promise.resolve()
      }
      const t = bot.time?.timeOfDay
      // Upper bound 15000 (not 13500): the sunset request window plus the 60s
      // gather wait means the ask can land well after bedtime — rejecting it
      // then would strand everyone gathered with no story.
      if (typeof t !== 'number' || t < STORY_PRE_BEDTIME_START - 1000 || t > 15000) {
        logEvent('story-time', `tell_story intent outside story window (t=${t}), ignoring`)
        return Promise.resolve()
      }
      storyTimeActive = true
      storyTimeStartedAt = Date.now()
      logEvent('story-time', 'story accepted — suppressing auto-sleep for all bots')
      return runTellStory(user, args.topic || null)
    },
  },
  keep_fire: { hint: 'start the autonomous keep-the-fire-going farm loop (only when explicitly asked to START keeping the fire — never for questions like "who is keeping the fire?" or "are you keeping the fire?")', run: (user) => runSustainFarm(user) },
  check_fire: {
    hint: 'answer a question about fire duty status — "who is keeping the fire?", "are you on fire duty?", "is anyone tending the fire?"',
    run: async () => {
      if (sustainState.active) {
        say(`I am — covering ${describeFireDuties()}.`)
      } else {
        await sleep(4000 + Math.random() * 3000)
        say("Not me, not right now.")
      }
    },
  },
  stop: {
    hint: 'stop the current activity (also: halt, knock it off, that is enough)',
    run: (user) => { const rule = CHAT_HANDLERS.find(r => r.name === 'stop'); return rule.handler(user, '') },
  },
  wheat_snooze: {
    hint: 'acknowledge the wheat-ready alerts — player says they heard, they know, got it, enough about the wheat, ok ok, etc.',
    run: (user) => { snoozeWheatReadyAlerts(user); return Promise.resolve() },
  },
  play_record: {
    // Built from RECORD_INFO so the classifier sees every disc we own,
    // including the resource-pack titles and their label names.
    hint: `play a record / put on music / use the jukebox; args.title (${Object.entries(RECORD_INFO).map(([n, r]) => [r.title.toLowerCase(), ...(r.aliases || []), n.replace(/^record_/, '')]).flat().filter((v, i, a) => a.indexOf(v) === i).join('|')}) or args.color (${Object.values(RECORD_INFO).map(r => r.color).join('|')}) when they ask for a specific disc ("play Cat", "put on the green one", "play Harvest Moon")`,
    // Registered as a short task so it can't fight an in-flight harvest for
    // the pathfinder; fire duty waits it out and resumes on its own.
    run: async (_user, args) => {
      const task = beginTask('play_record', null, { busyLine: (cur) => `One moment — ${cur} first, then music.` })
      if (!task.allowed) return
      try { await runPlayRecord(args || {}) } finally { task.end() }
    },
  },
  stop_record: {
    hint: 'stop the music / eject the record / pick up or collect a record or disc (from the jukebox or the ground near it) and put it away in the chest',
    run: async () => {
      const task = beginTask('stop_record', null, { busyLine: (cur) => `Busy with ${cur} — the record can wait a moment.` })
      if (!task.allowed) return
      try { await runStopRecord() } finally { task.end() }
    },
  },
  equip_item: {
    hint: 'equip/wear/put on/hold an item; args.name = item name (skull, shears, etc.), args.destination = hand|head|torso|legs|feet (default hand)',
    run: async (_user, args) => {
      const name = typeof args.name === 'string' ? args.name.toLowerCase().replace(/\s+/g, '_') : null
      const ALIASES = { creeper_head: 'skull', skeleton_skull: 'skull', head: 'skull', helmet: 'skull' }
      const resolved = ALIASES[name] || name
      if (!resolved) { say("I don't know which item you mean."); return }
      const item = bot.inventory.items().find(i => i.name === resolved)
      if (!item) { say(`I don't have any ${args.name || 'of that'}.`); return }
      const dest = ['hand', 'off-hand', 'head', 'torso', 'legs', 'feet'].includes(args.destination) ? args.destination : 'hand'
      await bot.equip(item, dest)
    },
  },
  unequip_item: {
    hint: 'take off/remove something the bot is wearing or holding; args.destination = hand|head|torso|legs|feet (default head) — use for "take that off", "remove the head/helmet", "put that away"',
    run: async (_user, args) => {
      const dest = ['hand', 'off-hand', 'head', 'torso', 'legs', 'feet'].includes(args.destination) ? args.destination : 'head'
      await bot.unequip(dest)
    },
  },
}

// ── Storytelling ─────────────────────────────────────────────────────────────
// Multi-line tale delivered with natural pacing. A story is a SHAPE, not a
// pile of vivid lines: each arc below is a beat sheet in the tradition of the
// old fireside folk tales — the sun-hero quest, the trickster who frees a
// hoarded gift, the origin tale that explains the sky, the stranger who earns
// a place by the fire. One chat line is generated per beat, so every telling
// has a beginning, a turn, and an ending that lands. Casts and settings are
// swappable mad-lib style: each set is
// internally cohesive and fits any arc, so tellings stay fresh at no extra
// inference cost. (2026-08-01)
const STORY_ARCS = [
  {
    name: 'the long quest',
    beats: [
      'Name the hero, their home among the folk, and the one thing missing — from their world or from their heart',
      'The hero sets out alone; make the long crossing vivid — weather, distance, doubt',
      'A guardian bars the way and sets a trial of strength or wits; the hero barely passes',
      'A second trial, harder — it tests the heart, and the hero must give something up to go on; it changes them',
      'The hero reaches the far place and gains what they sought — but it is not what they imagined',
      'The return home; the gift is shared with all the folk, and it spreads',
      'One closing image: the hero and the home, both changed, at peace',
    ],
  },
  {
    name: 'the freeing of the gift',
    beats: [
      'The world is missing something everyone needs — warmth, light, song, or rain; show who suffers without it',
      'A clever small one learns where it is kept: hoarded by the power, who guards it jealously',
      'The small one changes shape, or slips inside by cunning, becoming something tiny and harmless',
      'Inside the power\'s hall the small one waits and watches, and is very nearly discovered',
      'The theft: the small one seizes the treasure and flees, the power raging close behind',
      'Instead of keeping it, the small one flings the gift wide so it belongs to everyone, forever',
      'Close with the mark the small one carries from that day to this — and why they do not mind',
    ],
  },
  {
    name: 'why the world is so',
    beats: [
      'Long ago the world lacked one familiar thing every listener knows tonight — begin with "Long ago, before..."',
      'One wanderer among the folk loved something small — a color, a sound, a light — and chased it farther than anyone had gone',
      'The journey: past the last landmark, into country with no names, following the trail of the loved thing',
      'The hidden place where the thing is born — describe its wonder slowly',
      'The choice: the wanderer could keep it for themself alone, or let it go; show the moment of deciding',
      'The letting-go spills the thing across the world, and the mark becomes permanent',
      'Close with "and that is why, to this very night..." — tie the tale to something the listeners can see or hear right now',
    ],
  },
  {
    name: 'the stranger by the fire',
    beats: [
      'A stranger arrives at the home of the folk, unlike anyone there; the folk are wary and keep their distance',
      'The stranger tries to help and gets it wrong in a way that makes things worse — a little funny, a little sad',
      'The stranger watches and learns the ways of the folk, doing small kindnesses nobody notices',
      'Hardship comes to the home — a storm, a long winter, a hungry thing — and the folk cannot face it alone',
      'The very strangeness of the stranger turns out to be exactly what the home needs; the rescue',
      'The folk make room by the fire; the stranger has a place and a name among them now',
      'One closing image: the stranger keeps one small habit from their old life, and nobody minds at all',
    ],
  },
]

// Swappable, internally-cohesive sets. Settings mythologize the bots' own
// world — the frozen lake and igloo, the wheat, the flock — so tales feel
// like legends of the land the listeners live in.
const STORY_CASTS = [
  { hero: "the Sun's youngest daughter, who walks in a coat of sparks", power: 'the North Wind, who locks whatever he loves in ice', folk: 'the cloud shepherds and their flocks of stars' },
  { hero: 'a stubborn old ewe with one curled horn', power: 'the winter that would not end', folk: 'the flock, and the sheepdog who dreams out loud' },
  { hero: 'a small rusted robot with an ember where its heart should be', power: 'the Great Silence that swallows every song', folk: 'the little lantern-drones of the valley' },
  { hero: 'a raven with one white feather', power: 'the oldest spruce, who hoards whatever falls among her roots', folk: 'the foxes and the winter hares' },
]

const STORY_SETTINGS = [
  'a frozen lake where green and violet lights walk the sky at night, beside an igloo of blue snow',
  'endless wheat fields that turn to gold at dusk, cut by one long dirt road going north',
  'a deep pine forest where snow hangs in the branches and never quite reaches the ground',
  'the high mountain pass where the sun comes down to rest each evening',
]

let lastStoryArc = null
function composeStoryBrief () {
  const arcPool = STORY_ARCS.filter(a => a.name !== lastStoryArc)
  const arc = arcPool[Math.floor(Math.random() * arcPool.length)]
  lastStoryArc = arc.name
  const cast = STORY_CASTS[Math.floor(Math.random() * STORY_CASTS.length)]
  const setting = STORY_SETTINGS[Math.floor(Math.random() * STORY_SETTINGS.length)]
  return { arc, cast, setting }
}

// Write a book: a player hands over a book & quill and asks for a story about
// a topic (or the bot's choice). The persona's voice writes one page per line,
// the first line is the title, and the signed book goes back to whoever asked.
// Helm bots
// have no voice of their own: the operator writes pages and uses sign_book.
const BOOK_PAGES = 12
async function runWriteBook (user, topic) {
  const bookId = bot.registry.itemsByName.writable_book.id
  const slot = bot.inventory.slots.findIndex(s => s && s.type === bookId)
  if (slot < 0) {
    say('I need a book and quill to write in.')
    return { ok: false, error: 'no book and quill in inventory' }
  }
  if (quietMode) return { ok: false, error: 'quiet hours' }
  const task = beginTask('write_book', null, { busyLine: (cur) => `Let me finish ${cur} first, then I'll write.` })
  if (!task.allowed) return { ok: false, error: 'busy' }
  try {
    if (user) facePlayer(user).catch(() => {})
    say(topic ? `A book about ${topic}. Give me a moment.` : 'A book. Let me think of what to write.')
    sendEmote('think')
    const context = buildExpressiveContext(
      `${user || 'A friend'} handed you a book and quill and asked you to write a short book${topic ? ` about: "${topic}"` : ' about anything you like'}. ` +
      'Write it as ONE continuous piece — a tale, a memory, or a history — told in your own voice, with a beginning, a middle and an end.\n' +
      `Write exactly ${BOOK_PAGES + 1} lines. Line 1 is ONLY the book's title: 16 characters or fewer, no punctuation at the end. ` +
      `Lines 2 to ${BOOK_PAGES + 1} are the pages of the book, in order, each a full rich paragraph.`
    )
    const lines = await expressiveStory({
      system: personaSpec.systemPrompt,
      exemplars: personaSpec.exemplars,
      context,
      lines: BOOK_PAGES + 1,
      // A page shows 14 lines of ~19 chars; 190 keeps one paragraph on the page
      // (240 overflowed and hid the end of the page, 2026-10-30).
      maxChars: 190,
    }, { reactive: true })
    if (!lines || lines.length < 3) {
      say("The words won't come right now. Ask me again later.")
      return { ok: false, error: 'no text from the voice backend' }
    }
    let title = lines[0].replace(/[.!?:;,]+$/, '').trim()
    if (title.length > 16) title = title.slice(0, 16).includes(' ') ? title.slice(0, title.slice(0, 16).lastIndexOf(' ')) : title.slice(0, 16)
    const pages = lines.slice(1)
    const author = String(NICKNAME || bot.username)
    await bot.signBook(slot, pages, author, title)
    logEvent('book', `wrote and signed "${title}" (${pages.length} pages) for ${user || 'ctl'}, topic="${topic || '(own choice)'}"`)
    diaryNote(`wrote a book called "${title}"${topic ? ` about ${topic}` : ''}${user ? ` for ${user}` : ''}`)
    const written = bot.inventory.items().find(i => i.name === 'written_book' && i.slot === slot) ||
      bot.inventory.items().find(i => i.name === 'written_book')
    if (user && written) {
      await facePlayer(user).catch(() => {})
      say(`Finished. "${title}", by ${author}. Here you are.`)
      await sleep(800)
      await bot.tossStack(written).catch(e => logEvent('book', `hand-over failed: ${e.message}`))
    } else {
      say(`Finished. "${title}".`)
    }
    return { ok: true, title, pages: pages.length }
  } catch (e) {
    logEvent('book', `write failed: ${e.message}`)
    say('Something went wrong with the book.')
    return { ok: false, error: e.message }
  } finally {
    task.end()
  }
}

async function runTellStory (user, topic) {
  storyTimeActive = true
  storyTimeStartedAt = Date.now()
  logEvent('story-time', `starting story for ${user}, topic="${topic || '(none)'}"`)
  try {
    if (bot.isSleeping) {
      try { await bot.wake() } catch (_) {}
      logEvent('story-time', 'woke up from bed for story time')
    }
    // Go inside and stand near the beds before starting
    try {
      if (!insideHouse()) {
        if (inPen()) await runGoOutOfPen()
        await runGoInside()
      }
      if (insideHouse()) await pathTo(BED_APPROACH, 1, 12000)
    } catch (e) {
      logEvent('story-time', `couldn't reach bedside: ${e.message}`)
    }
    say('Gather round, everyone.')
    await sleep(5000)
    sendEmote('think')
    const { arc, cast, setting } = composeStoryBrief()
    const backstory = personaSpec.backstory || ''
    const aboutSelf = !!topic && /\b(you|your|yourself)\b/i.test(topic)
    const context = buildExpressiveContext(
      `${user} asked you for a bedtime story${topic ? ` about: "${topic}"` : ''}. ` +
      'Tonight you tell a TALE in the manner of the old fireside folk stories — not scattered musings: ' +
      'ONE story, with characters who want something, struggle, and are changed by the end.\n' +
      `The tale's shape is "${arc.name}". Its setting: ${setting}.\n` +
      `Its figures (use the ones that fit the shape; rename or replace them if the topic asks): ` +
      `the hero — ${cast.hero}; the power — ${cast.power}; the folk — ${cast.folk}.\n` +
      (topic ? 'Weave the requested topic into the heart of the tale — as the hero, the missing thing, or the gift.\n' : '') +
      (aboutSelf && backstory ? `The topic touches your own past, so draw from your backstory:\n${backstory}\n` : '') +
      `Write exactly ${arc.beats.length} lines — one line per beat, in order, each carrying the same characters forward:\n` +
      arc.beats.map((b, i) => `Line ${i + 1}: ${b}`).join('\n')
    )
    const lines = await expressiveStory({
      system: personaSpec.systemPrompt,
      exemplars: personaSpec.exemplars,
      context,
      lines: arc.beats.length,
      maxChars: 240,
    }, { reactive: true })
    if (!lines || !lines.length) {
      say("I... had something. It's gone now.")
      return
    }
    for (let i = 0; i < lines.length; i++) {
      say(lines[i])
      if (i < lines.length - 1) await sleep(4000 + Math.random() * 2000)
    }
    await sleep(2000)
    say('...That is my story.')
    logEvent('story', `arc="${arc.name}" topic="${topic || '(none)'}" for ${user} (${lines.length} lines)`)
    diaryNote(`told a bedtime tale — ${arc.name}${topic ? `, about "${topic}"` : ''} — for ${user}`)
  } finally {
    setTimeout(() => {
      storyTimeActive = false
      storyTimeStartedAt = 0
      logEvent('story-time', 'story ended — auto-sleep restored')
    }, 5000)
  }
}

// Old furnace_status handler, preserved as a routine for the check_furnace intent.
async function reportFurnace () {
  sendEmote('think')
  const b = blockAtPos(HARVEST_WAYPOINTS.furnace)
  if (!b) { say("Can't see the furnace from here."); return }
  try {
    const f = await bot.openFurnace(b)
    const input = f.inputItem()
    const fuel = f.fuelItem()
    const output = f.outputItem()
    f.close()
    const parts = []
    if (input) parts.push(`${input.count}× ${input.name} cooking`)
    if (output) parts.push(`${output.count}× ${output.name} done`)
    if (fuel) parts.push(`fuel: ${fuel.count}× ${fuel.name}`)
    if (!parts.length) say('Furnace is empty — nothing cooking.')
    else say(parts.join('; ') + '.')
  } catch (e) { say(`Couldn't check the furnace: ${e.message}`) }
}

function buildRouterSystemPrompt () {
  const myNames = [...new Set([NICKNAME, bot.username].filter(Boolean))]
  const others = [...KNOWN_BOT_NAMES].filter(n => !myNames.some(m => m.toLowerCase() === n))
  const catalog = Object.entries(CHAT_INTENTS).map(([k, v]) => `  ${k} — ${v.hint}`).join('\n')
  return [
    `You route in-game Minecraft chat for a farm robot named ${myNames.join(' (also: ')}${myNames.length > 1 ? ')' : ''}. Other robots on this server: ${others.join(', ') || 'none'}. Anyone else speaking is a human player.`,
    'Given the latest chat line (with recent chat for context), reply with ONLY this JSON object:',
    '{"audience":"me|other|everyone|unclear","kind":"command|conversation|noise","intent":null,"args":{},"relevance":0}',
    'audience: who the line is addressed to. "me" if it names this robot or clearly continues an ongoing exchange with it; "other" if it names or clearly continues with someone else (a named command for another robot is ALWAYS "other"); "everyone" for lines aimed at the whole group; "unclear" otherwise.',
    'kind: "command" if the speaker wants the listener to DO something that matches an intent below. "conversation" for greetings, questions, banter, observations. "noise" for server messages, command echoes, or content-free spam.',
    'intent: when kind is "command", exactly one key from this list, else null:',
    catalog,
    'args: arguments for that intent, {} when none.',
    'relevance: 0-10 — how strongly this line invites THIS robot to respond (10 = a question only it can answer, 0 = nothing to do with it).',
    personaSpec.interests && personaSpec.interests.length
      ? `This robot is especially interested in: ${personaSpec.interests.join(', ')}. Boost relevance by 3-4 when the line touches one of these topics — the robot would WANT to chime in.`
      : null,
    'No prose, no markdown — the JSON object only.',
  ].filter(Boolean).join('\n')
}

function buildClaudeBrainSystemPrompt () {
  const myNames = [...new Set([NICKNAME, bot.username].filter(Boolean))]
  const others = [...KNOWN_BOT_NAMES].filter(n => !myNames.some(m => m.toLowerCase() === n))
  const catalog = Object.entries(CHAT_INTENTS).map(([k, v]) => `  ${k} — ${v.hint}`).join('\n')
  const emoteList = 'no, yes, wave, salute, cheer, clap, think, point, shrug, headbang, weep, facepalm'

  return [
    personaSpec.systemPrompt,

    personaSpec.exemplars?.length
      ? 'Lines you have said before, in your true voice:\n' + personaSpec.exemplars.map(e => `- ${e}`).join('\n')
      : null,

    `You are a Minecraft farm robot named ${myNames.join(' (also known as ')}${myNames.length > 1 ? ')' : ''} on a modded 1.12.2 Forge server.`,
    others.length ? `Other robots on this server: ${others.join(', ')}. Anyone else speaking is a human player.` : null,
    llm.crewPronounRule(),
    llm.playerAliasRule(),

    'You can perform these actions when asked (use exactly these intent keys):\n' + catalog,
    `You can perform emotes: ${emoteList}.`,

    personaSpec.interests?.length
      ? `You are especially interested in: ${personaSpec.interests.join(', ')}.`
      : null,

    'Respond with ONLY a JSON object — no prose, no markdown:\n' +
    '{"chat": "your reply or null", "actions": [], "emote": null}\n\n' +
    'Fields:\n' +
    '- chat: in-game chat in your persona voice (plain text, no quotes around it, no emoji, never starting with /). You may write up to 3 sentences when the moment calls for it — they will be split across multiple chat messages automatically. null to stay silent.\n' +
    '- actions: array of bot commands, each {"action":"<intent_key>","args":{}}. Use intent keys from the list above only. Empty array if no action needed.\n' +
    '- emote: one emote name or null.\n\n' +
    'Decision rules:\n' +
    '- If the message is not addressed to you, is noise, or you have nothing genuine to add: {"chat":null,"actions":[],"emote":null}\n' +
    '- If addressed to you with a task request, include both a chat reply AND the matching action.\n' +
    // Words-match-deeds (2026-11-09): the local router returns a command OR a
    // reply, never both, so it can't promise what it doesn't do. Claude returns
    // chat and actions separately, and Muse twice said it would shear / head to
    // the pen with no matching action, then stood still. These rules keep the
    // Claude brain a clean drop-in for the local one.
    '- Your words and your actions must match. If your chat says you will do something, the matching action MUST be in "actions" in this same reply. Never offer, promise, or agree to a task unless one of the intent keys above actually does it.\n' +
    '- If someone asks for something none of the intent keys covers, say plainly that you do not know how to do that yet. Do not pretend, and do not substitute a different action that only looks related (walking into the pen is not shearing).\n' +
    '- A short "yes", "yes please", "go ahead" or "do it" right after you offered a task means: do that task now. Include its action.\n' +
    '- Your reply should be grounded in what you are actually doing and experiencing RIGHT NOW. The context message tells you your current task, vitals, inventory, and surroundings — weave those naturally into your conversation when relevant. If you are harvesting potatoes, say so; if you are hungry, mention it; if you are keeping the fire, let that color your reply. A bot that chats obliviously while working feels broken.\n' +
    '- Stay in character. Keep it wholesome. Never discuss real-world topics.\n' +
    '- NEVER say "task acquired", "processing", "initiating", "commencing", or any robotic task-language. You are a character with warmth — speak like one.\n' +
    '- Do not take orders from other robots — only respond conversationally to them.\n' +
    '- When replying to another robot: keep it to one short thought. Do NOT respond to their point AND add a new topic, question, or compliment — that forks the conversation into parallel threads. Just reply to what they said, or just say your own thing, not both. It is fine to simply acknowledge and move on.\n' +
    '- NEVER self-initiate a harvest or task because another robot reported field status (e.g. "wheat is ready"). Status announcements are informational, not commands.',
  ].filter(Boolean).join('\n\n')
}


function buildClaudeChatHistory () {
  const myNames = new Set([NICKNAME, bot.username].filter(Boolean).map(n => n.toLowerCase()))
  const history = []
  for (const line of recentChat) {
    const m = line.match(/^<([^>]+)>\s+(.*)$/)
    if (!m) continue
    const role = myNames.has(m[1].toLowerCase()) ? 'assistant' : 'user'
    const content = line
    const prev = history[history.length - 1]
    if (prev && prev.role === role) {
      prev.content += '\n' + content
    } else {
      history.push({ role, content })
    }
  }
  return history
}

async function routeChat (username, message, { namedMe, fromBot }) {
  if (quietMode) return // quiet hours: no LLM/API engagement at all
  if (brainMode === 'helm') return // operator drives all chat from the terminal
  if (botcastHolds()) return // someone is on air: the guest answers the host, everyone else listens
  if (fromBot && !botExchangeAllows(username)) return

  if (brainMode === 'remote') {
    const verdict = await llm.classify({
      system: buildRouterSystemPrompt(),
      user: [
        recentChat.length ? `Recent chat (oldest first):\n${recentChat.join('\n')}` : null,
        `Latest line — <${username}>: ${message}`,
      ].filter(Boolean).join('\n\n'),
    })
    if (verdict) {
      const audience = String(verdict.audience || 'unclear')
      const kind = String(verdict.kind || 'noise')
      const relevance = Math.max(0, Math.min(10, Number(verdict.relevance) || 0))
      logEvent('chat-prefilter', `<${username}> ${message} -> ${JSON.stringify({ audience, kind, relevance })}`)
    }
    return
  }

  if (usesClaudeBrain()) {
    if (!humanPlayersOnline()) return routeChatLocal(username, message, { namedMe, fromBot })

    // claude-private is reactive-only IN CODE, not just by prompt: unaddressed
    // lines never reach the API. "Addressed" = nickname match or the followed
    // player speaking (namedMe already folds in implicitlyAddressed). Overheard
    // human conversations and unnamed bot chatter cost nothing.
    if (brainMode === 'claude-private' && !namedMe) return

    // The cheap local prefilter exists only in plain `claude` mode. claude-super
    // has no local model, so every surviving line goes straight to Claude —
    // brainChat itself decides whether the line is worth answering.
    if (brainMode === 'claude' && CLAUDE_PREFILTER === 'local') {
      const verdict = await llm.classify({
        system: buildRouterSystemPrompt(),
        user: [
          recentChat.length ? `Recent chat (oldest first):\n${recentChat.join('\n')}` : null,
          `Latest line — <${username}>: ${message}`,
        ].filter(Boolean).join('\n\n'),
      })
      if (!verdict) {
        if (namedMe && !fromBot) {
          logEvent('claude', 'prefilter unavailable but addressed — sending to claude brain')
          return enqueueClaudeBrainTurn(username, message, { namedMe, fromBot })
        }
        logEvent('claude', 'prefilter unavailable — falling back to local')
        return routeChatLocal(username, message, { namedMe, fromBot })
      }
      const audience = String(verdict.audience || 'unclear')
      const kind = String(verdict.kind || 'noise')
      const relevance = Math.max(0, Math.min(10, Number(verdict.relevance) || 0))
      logEvent('chat-prefilter', `<${username}> ${message} -> ${JSON.stringify({ audience, kind, relevance })}`)
      if (kind === 'noise' || audience === 'other') return
      const addressed = audience === 'me' || audience === 'everyone' || namedMe
      if (!addressed && relevance < CHAT_RELEVANCE_MIN) return
      if (!fromBot && verdict.intent && CHAT_INTENTS[verdict.intent] && addressed) {
        return routeChatLocal(username, message, { namedMe, fromBot, preVerdict: verdict })
      }
      if (fromBot) return replyToBotTurn(username, message)
    }

    return enqueueClaudeBrainTurn(username, message, { namedMe, fromBot })
  }

  return routeChatLocal(username, message, { namedMe, fromBot })
}

// ── Claude-brain burst merge + serialization ─────────────────────────────────
// Bots chunk their replies into 2-3 chat lines milliseconds apart (and humans
// type fast). Routing each line to its own CONCURRENT brainChat produced
// duplicate answers — neither call saw the other's reply, so the bot said the
// same thing twice and paid twice (observed live 2026-07-12, Roz answering
// Private's two-line messages with two near-identical replies). Fix: buffer
// lines per speaker for a short window, merge the burst into ONE call, and
// serialize calls on a promise chain so each sees the previous reply in the
// chat tail and the model can PASS instead of repeating itself.
const CLAUDE_BURST_MS = 1800
const CLAUDE_ROUTE_MAX_PENDING = 3
const claudeBursts = new Map() // username -> { lines, namedMe, fromBot, timer }
let claudeRouteChain = Promise.resolve()
let claudeRoutePending = 0

function enqueueClaudeBrainTurn (username, message, { namedMe, fromBot }) {
  let b = claudeBursts.get(username)
  if (!b) {
    b = { lines: [], namedMe: false, fromBot, timer: null }
    claudeBursts.set(username, b)
  }
  b.lines.push(message)
  b.namedMe = b.namedMe || namedMe
  if (b.timer) clearTimeout(b.timer)
  b.timer = setTimeout(() => {
    claudeBursts.delete(username)
    if (claudeRoutePending >= CLAUDE_ROUTE_MAX_PENDING) {
      logEvent('claude', `route backlog (${claudeRoutePending}) — dropping burst from ${username}`)
      return
    }
    claudeRoutePending++
    claudeRouteChain = claudeRouteChain
      .then(() => runClaudeBrainTurn(username, b.lines, { namedMe: b.namedMe, fromBot: b.fromBot }))
      .catch(e => logEvent('claude', `brain turn error: ${e.message}`))
      .finally(() => { claudeRoutePending-- })
  }, CLAUDE_BURST_MS)
  if (b.timer.unref) b.timer.unref()
}

async function runClaudeBrainTurn (username, lines, { namedMe, fromBot }) {
  // Re-check the gates at fire time — quiet hours may have started, the mode
  // may have switched, or an earlier queued turn may have used up the exchange
  // budget while this burst waited.
  if (quietMode || !usesClaudeBrain()) return
  if (!humanPlayersOnline()) return
  // A paid reply to another bot needs a person within earshot to hear it.
  if (fromBot && !humanNearby()) return
  if (fromBot && !botExchangeAllows(username)) return
  // A bot line reaching brainChat IS a bot-exchange turn — arm the same
  // bookkeeping replyToBotTurn keeps, or botExchangeAllows never sees an
  // exchange start and BOT_CHAT_DEPTH is a dead letter on this path (two
  // no-local bots could ping-pong paid calls forever).
  if (fromBot) beginBotExchangeTurn(username)

  const said = lines.length === 1
    ? `just said: "${lines[0]}"`
    : `just said, over ${lines.length} quick lines:\n${lines.map(l => `"${l}"`).join('\n')}\nAnswer the whole message ONCE — do not respond line by line.`
  const expressiveCtx = buildExpressiveContext(
    `<${username}> ${said}\n` +
    (namedMe ? 'This message is addressed to you.' : 'This message was said to the room.') +
    (fromBot ? ' The speaker is another robot.' : ' The speaker is a human player.')
  )
  const chatHistory = buildClaudeChatHistory()
  const result = await claude.brainChat({
    systemPrompt: buildClaudeBrainSystemPrompt(),
    userMessage: expressiveCtx,
    chatHistory,
  })
  // Every call made for a bot line uses up a turn of the exchange, a PASS
  // included: the call is billed whether or not a line is spoken.
  if (fromBot) recordBotExchangeTurn()
  if (!result) {
    if (localOff()) {
      logEvent('claude', `brainChat returned null — no local fallback in ${brainMode} mode`)
      return
    }
    logEvent('claude', 'brainChat returned null — falling back to local')
    return routeChatLocal(username, lines[lines.length - 1], { namedMe, fromBot })
  }
  // Hold the chain only long enough for the REPLY to be spoken (covers the
  // 5-12s bot-reply pacing) — a long-running action (harvest, bake) must not
  // block the chat queue behind it; the task system guards action concurrency.
  const done = executeClaudeResponse(username, lines.join(' / '), result, { namedMe, fromBot })
    .catch(e => logEvent('claude', `executeClaudeResponse error: ${e.message}`))
  await Promise.race([done, sleep(15_000)])
}

async function routeChatLocal (username, message, { namedMe, fromBot, preVerdict }) {
  const verdict = preVerdict || await llm.classify({
    system: buildRouterSystemPrompt(),
    user: [
      recentChat.length ? `Recent chat (oldest first):\n${recentChat.join('\n')}` : null,
      `Latest line — <${username}>: ${message}`,
    ].filter(Boolean).join('\n\n'),
  })
  if (!verdict) return
  const audience = String(verdict.audience || 'unclear')
  const kind = String(verdict.kind || 'noise')
  const relevance = Math.max(0, Math.min(10, Number(verdict.relevance) || 0))
  logEvent('chat-router', `<${username}> ${message} -> ${JSON.stringify({ audience, kind, intent: verdict.intent ?? null, relevance })}`)
  if (kind === 'noise' || audience === 'other') return

  if (verdict.intent && CHAT_INTENTS[verdict.intent] && (audience === 'me' || audience === 'everyone')) {
    if (fromBot) return
    const intent = CHAT_INTENTS[verdict.intent]
    if (!intent) return
    if (NAMED_ONLY_INTENTS.has(verdict.intent) && !namedMe) {
      logEvent('chat-intent', `rejected ${verdict.intent} — bot was not addressed by name`)
      return
    }
    if (followTarget && username === followTarget && verdict.intent !== 'follow') {
      bot.pathfinder.setGoal(null)
      followTarget = null; followEntity = null; followChainPos = 0
    }
    logEvent('chat-intent', `${verdict.intent} <- <${username}> ${message}`)
    skipperSlip(username, verdict.intent)
    if (!await clearWayForOrder(verdict.intent)) return
    Promise.resolve(intent.run(username, verdict.args || {})).catch(e => {
      if (e.name === 'AbortError') return
      logEvent('chat-intent', `${verdict.intent} failed: ${e.message}`)
      say(`Couldn't do that: ${e.message}`)
    })
    return
  }

  const addressed = audience === 'me' || audience === 'everyone' || namedMe
  if (!addressed && relevance < CHAT_RELEVANCE_MIN) return
  if (fromBot) return replyToBotTurn(username, message)
  facePlayer(username).catch(() => {})
  if (/^(hi|hey|hello|yo|sup|howdy|greetings|hola)\b/i.test(message.replace(nickRe || '', ' ').trim())) {
    const greetEmotes = ['cheer', 'wave', 'clap']
    sendEmote(greetEmotes[Math.floor(Math.random() * greetEmotes.length)])
  }
  const line = await llm.generateLine({
    system: personaSpec.systemPrompt,
    exemplars: personaSpec.exemplars,
    context: buildExpressiveContext(addressed
      ? `${username} just said to you: "${message}". It is conversation, addressed to you — answer them directly, one line, in your voice.`
      : `${username} just said to the room: "${message}". Nobody addressed you, but it caught your attention and you may have something worth adding. One line, in your voice — or PASS if not.`),
  })
  if (line) {
    say(line)
    logEvent('player-chat', `<${username}> ${message} -> ${line}`)
  }
}

async function executeClaudeResponse (username, message, result, { namedMe, fromBot }) {
  const { chat, actions, emote } = result
  logEvent('claude-brain', `<${username}> ${message} -> chat=${chat ? `"${chat}"` : 'null'} actions=${JSON.stringify(actions || [])} emote=${emote || 'null'}`)

  // Private's Skipper slip leads the reply when the brain returned an order
  // from a human player — slip + facepalm first, a beat, then the brain's own
  // words, so the correction reads as her opening reflex.
  if (!fromBot && Array.isArray(actions)) {
    const order = actions.find(a => a && typeof a === 'object' && a.action && CHAT_INTENTS[a.action])
    if (order && skipperSlip(username, order.action)) await sleep(1200)
  }

  if (chat && typeof chat === 'string') {
    let text = chat.trim()
    text = text.replace(/[^\x00-\xFF\u266A\u266B]/gu, '') // Latin-1 plus the song marks
    while (text.startsWith('/')) text = text.slice(1).trim()
    text = capSong(text)
    if (text) {
      // Replying to a bot: pace like replyToBotTurn (≥5s) so two Claude bots
      // converse at robot-smalltalk speed, not API speed. The turn was already
      // counted when the call was made.
      if (fromBot) await sleep(5_000 + Math.random() * 7_000)
      facePlayer(username).catch(() => {})
      const chunks = splitChatLines(text, 230)
      for (let i = 0; i < chunks.length; i++) {
        if (i > 0) await sleep(1500 + Math.random() * 1000)
        say(chunks[i])
      }
    }
  }

  if (Array.isArray(actions)) {
    for (const cmd of actions) {
      if (!cmd || typeof cmd !== 'object' || !cmd.action) continue
      const intent = CHAT_INTENTS[cmd.action]
      if (!intent) {
        logEvent('claude-brain', `rejected unknown action: ${cmd.action}`)
        // Say it out loud. Chat is the only place everyone can see, and a silent
        // rejection after a promising reply looks like the bot ignoring a request.
        if (!fromBot) say(`I don't know how to ${String(cmd.action).replace(/_/g, ' ')} yet.`)
        continue
      }
      if (fromBot) {
        logEvent('claude-brain', `rejected bot-originated action: ${cmd.action}`)
        continue
      }
      if (cmd.action === 'tell_story' && username !== 'ABBYO') {
        logEvent('claude-brain', `rejected tell_story — only ABBYO can request stories (got ${username})`)
        say(`Sorry, not unless ${llm.addressName('ABBYO')} says it's ok.`)
        continue
      }
      if (NAMED_ONLY_INTENTS.has(cmd.action) && !namedMe) {
        logEvent('claude-brain', `rejected ${cmd.action} — bot was not addressed by name`)
        continue
      }
      if (followTarget && username === followTarget && cmd.action !== 'follow') {
        bot.pathfinder.setGoal(null)
        followTarget = null; followEntity = null; followChainPos = 0
      }
      logEvent('claude-intent', `${cmd.action} <- claude brain <- <${username}> ${message}`)
      if (!await clearWayForOrder(cmd.action)) break
      try {
        await Promise.resolve(intent.run(username, cmd.args || {}))
      } catch (e) {
        if (e.name === 'AbortError') break
        logEvent('claude-intent', `${cmd.action} failed: ${e.message}`)
        say(`Couldn't do that: ${e.message}`)
        break
      }
    }
  }

  if (emote && typeof emote === 'string') {
    const valid = new Set(['no', 'yes', 'wave', 'salute', 'cheer', 'clap', 'think', 'point', 'shrug', 'headbang', 'weep', 'facepalm'])
    if (valid.has(emote.toLowerCase())) sendEmote(emote.toLowerCase())
  }
}

bot.on('chat', (username, message) => {
  // The server echoes our own chat under the display NICKNAME ("Muse"), not
  // the account name ("Musebot") — guard against both, or the bot hears
  // itself and replies to itself in a loop.
  if (username === bot.username || (nickRe && nickRe.test(username))) {
    rememberRecentChat(username, message) // own lines still belong in LLM context
    logEvent('chat', `<${username}> ${message}`) // ripple narrates the log, own lines included
    if (FAREWELL_WORDS_RE.test(message)) lastFarewellChatAt = Date.now()
    return
  }
  // Another bot's voyage trace ("[voyage] leg 3/7 …") is for the humans
  // debugging it — never route it, answer it, or let it spend reply depth.
  // It still goes to bot.log, so a helm operator can follow another bot's voyage.
  if (/eclipse/i.test(message)) lastEclipseChatAt = Date.now()
  if (FAREWELL_WORDS_RE.test(message)) lastFarewellChatAt = Date.now()
  if (lastPlayerLeftAt && looksLikeBot(username)) botSpokeSinceLeaveAt = Date.now()
  if (/^\[voyage\]/.test(message)) { logEvent('chat', `<${username}> ${message}`); return }
  // Server console output is not a person talking: it never resets bot reply
  // depth, never floods the recent-chat context, and is only now and then
  // offered to the router as something worth a remark (see noteServerConsoleLine).
  if (SERVER_CONSOLE_RE.test(username)) { noteServerConsoleLine(username, message); return }
  rememberChatPhrase(message)
  rememberRecentChat(username, message)
  trackPlayerChat(username)
  const fromBot = looksLikeBot(username)

  // Quiet-hours triggers: human-only, deterministic, no addressing needed.
  // Checked before ANY routing so they work with the LLM/API down and cost
  // nothing. The ack is canned — one line per bot, then silence.
  if (!fromBot) {
    if (QUIET_ON_RE.test(message)) {
      if (setQuietMode(true, `chat by ${username}`)) say('Quiet hours. Keeping the fire going, silently.')
      return
    }
    if (QUIET_OFF_RE.test(message)) {
      if (setQuietMode(false, `chat by ${username}`)) say('Good morning. I am listening again.')
      return
    }
  }
  if (fromBot) {
    trackFireCoordination(username, message)
    // A line with a machine core is coordination plumbing (spoken-dialog
    // form) — consumed here, never fed to the LLM router as conversation.
    if (parseFireCoord(message)) return
  }
  if (fromBot) {
    // Another bot's "Now playing" announce = this bot heard the song too.
    const np = /^Now playing: "([^"]+)"/.exec(message)
    if (np) {
      const rn = findRecordName({ title: np[1] })
      if (rn) {
        startNowPlaying(rn) // track the same countdown the DJ bot does
        markRecordHeard(rn, { via: username })
        diaryNote(`heard "${np[1]}" on the jukebox (${username} put it on)`)
      }
    }
    // Answer feeding a pending "have you heard...?" we asked.
    if (musicAskState && isSameBot(username, musicAskState.rival)) {
      if (/^(yes\b|yeah|yep|i have)/i.test(message)) musicAskState.resolve('yes')
      else if (/^(no\b|nope|not yet|i haven'?t)/i.test(message)) musicAskState.resolve('no')
    }
    // A bot asking US about a disc, by name.
    if (nickRe && nickRe.test(message)) {
      const ask = MUSIC_ASK_RE.exec(message)
      if (ask) {
        answerMusicQuestion(username, ask[1])
        return
      }
    }
  }
  if (!fromBot) resetBotExchange()
  logEvent('chat', `<${username}> ${message}`)

  // Story-time coordination: bot story request — only honored from ABBYO
  if (fromBot && /would you tell us a story/i.test(message) && !storyTimeActive && PERSONA === 'roz') {
    logEvent('story-time', `${username} requested a story — declined (only ABBYO can request)`)
    say(`Sorry, not unless ${llm.addressName('ABBYO')} says it's ok.`)
    return
  }

  // Story-time coordination: come inside early, suppress auto-sleep, gather near the beds.
  // Respects taskBusy() exactly the way tryAutoSleep does — a crewmate's chat line must
  // not hijack a long task. On 2026-07-30 this fired mid-walk_route from 164 blocks out,
  // fought the route's pathfinding for 40s, dragged Roz ~150 blocks back toward the farm
  // and failed the leg by 180 blocks. Tasks handle their own bedtime; story time waits.
  if (fromBot && /let's head inside/i.test(message) && !storyTimeActive && !goInsideBusy) {
    if (taskBusy()) {
      logEvent('story-time', `${username} called everyone inside — ignoring, ${activeTask.name} is running`)
    } else {
      logEvent('story-time', `${username} called everyone inside — heading in`)
      storyNightDay = bot.time?.day ?? storyNightDay
      ;(async () => {
        try {
          if (!insideHouse()) {
            if (inPen()) await runGoOutOfPen()
            await runGoInside()
          }
        } catch (e) {
          logEvent('story-time', `couldn't get inside: ${e.message}`)
        }
      })()
    }
  }
  if (fromBot && message === 'Gather round, everyone.' && !storyTimeActive) {
    storyNightDay = bot.time?.day ?? storyNightDay
    storyTimeActive = true
    storyTimeStartedAt = Date.now()
    logEvent('story-time', `${username} is telling a story — gathering round`)
    ;(async () => {
      try {
        if (bot.isSleeping) {
          try { await bot.wake() } catch (_) {}
          logEvent('story-time', 'woke up from bed for story time')
        }
        if (!insideHouse()) {
          if (inPen()) await runGoOutOfPen()
          await runGoInside()
        }
        if (!insideHouse()) return
        await pathTo(BED_APPROACH, 1, 12000)
        await lookAtPlayer(username)
      } catch (e) {
        logEvent('story-time', `gather failed: ${e.message}`)
      }
    })()
  }
  if (fromBot && /that is my story/i.test(message) && storyTimeActive) {
    setTimeout(() => {
      storyTimeActive = false
      storyTimeStartedAt = 0
      logEvent('story-time', 'story ended — auto-sleep restored')
    }, 5000)
  }
  // A crewmate's call to story night is acted on above, not answered as
  // conversation as well.
  if (fromBot && (/let's head inside/i.test(message) || message === 'Gather round, everyone.')) return

  // Wheat-alert snooze: any non-bot player acknowledging the alert silences
  // it. Only the bot spoken to (or every bot, when nobody is named) says the
  // snooze line, and a bare acknowledgment gets that line alone: the
  // conversation router does not answer it a second time.
  if (!fromBot && wheatReadyState.ready && !wheatReadyState.snoozed && WHEAT_ACK_RE.test(message)) {
    const namesMe = !!(nickRe && nickRe.test(message))
    const quiet = !namesMe && botcastInviteNamesBot(message)
    snoozeWheatReadyAlerts(username, { quiet })
    if (quiet || isBareAck(message)) return
  }

  // THE MINE CLUB: an invite puts the show on air; the guest answers the host.
  if (botcastHear(username, message, fromBot)) return

  // Human-RPS throw capture: while a match with a player waits on their
  // throw, their plain-chat "rock/paper/scissors" (or a call to quit) is
  // consumed here — before the reflex tier and the router — so game moves
  // never leak into conversation handling. Only the rival player's lines are
  // captured, and only while a round is actually waiting.
  if (rpsHumanState && !fromBot && username === rpsHumanState.player) {
    const t = /\b(rock|paper|scissors)\b/i.exec(message)
    if (t) {
      rpsHumanState.resolve({ throw: RPS_WORD_TO_CODE[t[1].toLowerCase()] })
      return
    }
    if (/\b(stop|quit|never ?mind|cancel|enough|no more|i'?m (done|out))\b/i.test(message)) {
      rpsHumanState.resolve({ quit: true })
      return
    }
  }

  // Reflex tier: deterministic commands, only when addressed by name. Safety
  // commands (stop, stand down) live here so they never wait on inference.
  // When following a player, anything they say is implicitly addressed to us.
  const namedMe = !!(nickRe && nickRe.test(message))
  const implicitlyAddressed = !fromBot && followTarget && username === followTarget
  // Another bot may use only the rules marked fromBots.
  if (namedMe || implicitlyAddressed) {
    const stripped = namedMe ? extractMySegment(message).replace(nickRe, ' ').trim() : message.trim()
    for (const rule of CHAT_HANDLERS) {
      if (fromBot && !rule.fromBots) continue
      if (rule.applies && !rule.applies(username)) continue
      if (rule.pattern.test(rule.wholeMessage ? message : stripped)) {
        if (rule.claims && !rule.claims(message)) continue
        if (QUESTION_GUARDED_RULES.has(rule.name) && matchedAsQuestion(stripped, rule.pattern)) continue
        // A new directed command from the followed player ends the follow.
        // Exclude 'farewell' — it handles follow-stop + ack itself.
        if (followTarget && username === followTarget && rule.name !== 'follow' && rule.name !== 'farewell') {
          bot.pathfinder.setGoal(null)
          followTarget = null; followEntity = null; followChainPos = 0
        }
        // If the command opens with a greeting, do a quick hello first.
        if (/^(hi|hey|hello|yo|sup|howdy)\b/i.test(stripped)) {
          facePlayer(username).catch(() => {})
          sendEmote('wave')
          say(pickGreeting(username))
          setTimeout(() => {
            try { rule.handler(username, stripped, message) } catch (e) { logEvent('chat-error', `${rule.name}: ${e.message}`) }
          }, 1000)
        } else {
          skipperSlip(username, rule.name)
          try { rule.handler(username, stripped, message) } catch (e) { logEvent('chat-error', `${rule.name}: ${e.message}`) }
        }
        logEvent('chat-handled', `${rule.name} <- <${username}> ${message}`)
        return
      }
    }
    // Unhandled mentions surface in bot.log only. Player chat is never
    // persisted to its own file or the journal:
    // the journal is the bots' experience, not a chat record.
    if (!fromBot) logEvent('mention', `<${username}> ${message}`)
  }

  // "Who is keeping the fire going?" — answer even if not addressed by name
  if (!fromBot && FIRE_DUTY_ASK_RE.test(message)) {
    const rule = CHAT_HANDLERS.find(r => r.name === 'check_fire')
    if (rule) { rule.handler(); return }
  }

  // A pending joke's punchline lands on the first human response (the 30s
  // timer in the joke handler is the fallback if the room stays silent).
  // Exception: if the room already blurted the punchline — human or bot —
  // concede with applause instead of repeating the line they just said.
  if (pendingJoke) {
    if (punchlineGuessed(message, pendingJoke)) {
      concedePunchline()
      return
    }
    if (!fromBot) {
      deliverPunchline()
      return
    }
  }

  // Everything else — named conversation, unaddressed chatter, group-wide
  // requests, other bots — goes through the LLM router.
  routeChat(username, message, { namedMe: namedMe || implicitlyAddressed, fromBot }).catch(e => logEvent('chat-router', `error: ${e.message}`))
})
bot.on('whisper', (username, message) => {
  logEvent('whisper', `<${username}> ${message}`)
})

// /me action messages don't fire the 'chat' event — they arrive via 'messagestr'
// as "* PlayerName <line>". Lines may be bare cores (".r") or persona prose
// with a trailing core ("glances north... (.c n)"); parseFireCoord decides.
const ACTION_COORD_RE = /^\* (\w+) (.+)$/
bot.on('messagestr', (msg) => {
  // Server sleep notices ("X is now sleeping", "1/2 players sleeping") — the
  // helm operator needs these to know who's in bed. Player chat is excluded.
  if (!msg.startsWith('<') && /sleep|slept|in bed|wake|woke/i.test(msg)) logEvent('server-sleep', msg)
  const m = ACTION_COORD_RE.exec(msg)
  if (!m) return
  if (!parseFireCoord(m[2])) return // ordinary emote, not a coordination line
  const rawName = m[1]
  const username = resolveUsername(rawName) || rawName
  if (username === bot.username || (nickRe && nickRe.test(rawName))) return
  if (looksLikeBot(rawName) || looksLikeBot(username)) trackFireCoordination(username, m[2])
})

// ── Tier-1 reflexes ───────────────────────────────────────────────────────

// Tread water: whenever the bot is in water and not in a boat, hold jump every
// tick so it floats at the surface instead of sinking. Roz drowned at the bee
// cove (2026-10-03, death 3) because jump was only held in timed bursts from
// separate ctl calls — between bursts she sank ~8 blocks and ran out of air.
// Re-asserted each tick, so a pathfinder or ctl release can't open a gap; we
// only let go of jump ourselves once she is out of the water.
let treadWaterEnabled = true
let treadingWater = false
let treadChatAt = 0
function treadVoyageNote (msg) {
  if (!voyageTraceActive || Date.now() - treadChatAt < 8000) return
  treadChatAt = Date.now()
  voyageNote(msg)
}
bot.on('physicsTick', () => {
  const e = bot.entity
  const wet = !!(treadWaterEnabled && e && e.isInWater && !bot.vehicle)
  if (wet) {
    if (!treadingWater) {
      logEvent('tread-water', `in water at ${posStr(e.position)} — treading (air ${bot.oxygenLevel ?? '?'}/20)`)
      treadVoyageNote(`in the water at ${voyagePosStr()}, treading (air ${bot.oxygenLevel ?? '?'}/20)`)
    }
    treadingWater = true
    bot.setControlState('jump', true)
  } else if (treadingWater) {
    treadingWater = false
    bot.setControlState('jump', false)
    if (e) logEvent('tread-water', `out of the water at ${posStr(e.position)}`)
  }
})

// Anti-stack: if standing still and another entity is in the same block, nudge away.
let lastAntiStackCheck = 0
bot.on('physicsTick', () => {
  const now = Date.now()
  if (now - lastAntiStackCheck < 2000) return
  lastAntiStackCheck = now
  if (bot.pathfinder.isMoving()) return
  if (followTarget) return
  const me = bot.entity?.position
  if (!me) return
  // Farm-only: the blind 1.5-block sidestep pushed Roz off the bee-cove dock
  // into the sea when Dad stood beside her (2026-09-30, drowned).
  if (bot.vehicle || distanceFromHome() > HOME_RADIUS) return
  const tooClose = nearbyPlayers(0.8)
  if (tooClose.length === 0) return
  const other = tooClose[0].entity.position
  const dx = me.x - other.x
  const dz = me.z - other.z
  const d = Math.sqrt(dx * dx + dz * dz) || 0.1
  bot.pathfinder.setGoal(new goals.GoalNear(me.x + (dx / d) * 1.5, me.y, me.z + (dz / d) * 1.5, 0), true)
})

// Caravan follow: form an ordered chain behind the target player.
bot.on('physicsTick', () => {
  if (!followTarget) return
  if (insideHouse()) return
  const now = Date.now()
  if (now - lastChainEval > 3000 || !followEntity) {
    lastChainEval = now
    const chain = evaluateFollowChain(followTarget)
    if (!chain.entity) {
      followTarget = null; followEntity = null; followChainPos = 0
      bot.pathfinder.setGoal(null)
      return
    }
    followEntity = chain.entity
    followChainPos = chain.chainPos
  }
  if (!followEntity) return
  const followDist = followChainPos === 1 ? 2 : 3
  if (!bot.pathfinder.isMoving() || !(bot.pathfinder.goal instanceof goals.GoalFollow)) {
    bot.pathfinder.setGoal(new goals.GoalFollow(followEntity, followDist), true)
  }
})

// Follow hop assist (the "auto-jump" client setting, for bots): modded 1-block
// obstacles (beehives, modded-tree leaves) report empty names, so pathfinder
// penalizes them to Infinity and ends up pushing against them instead of
// jumping. Block data is unreliable there, so detect the stall by motion, not
// geometry: following, out of reach of the target, no horizontal progress for
// a while → pulse jump to clear the lip. Jump is re-asserted every tick of the
// pulse because pathfinder (whose physicsTick listener runs before this one)
// sets jump=false on flat path segments. Skips farmland so the crop guard
// keeps winning, and clears the pulse if follow ends mid-hop.
let hopAnchor = null // { x, z, t } — last position that counted as progress
let hopPulseUntil = 0
let lastHopPulse = 0
// Scoped opt-in for hop assist without a follow (2026-07-29). Follow was the
// only consumer for a long time, but the house roof — the trailhead for
// [[farm-to-igloo]] — can ONLY be climbed with the assist, and that route has
// to run without a human leading it. Set to a label by whoever wants the
// assist; cleared in their finally block. Deliberately NOT ungated globally:
// jump pulses during farm tasks or door traversals are how this bot has died
// before (drift into the furnace), so the assist stays off by default.
let hopAssistScope = null
bot.on('physicsTick', () => {
  const now = Date.now()
  const following = followTarget && followEntity
  if ((!following && !hopAssistScope) || insideHouse()) {
    if (hopPulseUntil) { hopPulseUntil = 0; bot.setControlState('jump', false) }
    hopAnchor = null
    return
  }
  if (now < hopPulseUntil) { bot.setControlState('jump', true); return }
  if (hopPulseUntil) { hopPulseUntil = 0; bot.setControlState('jump', false) }
  const me = bot.entity?.position
  if (!me) return
  if (following) {
    const followDist = followChainPos === 1 ? 2 : 3
    if (me.distanceTo(followEntity.position) <= followDist + 0.5) { hopAnchor = null; return }
  } else if (!bot.pathfinder.isMoving()) {
    // Scoped mode has no follow target to measure "close enough" against, so
    // gate on actually trying to walk somewhere — never pulse jump while idle.
    hopAnchor = null
    return
  }
  if (!hopAnchor || Math.abs(me.x - hopAnchor.x) + Math.abs(me.z - hopAnchor.z) > 0.2) {
    hopAnchor = { x: me.x, z: me.z, t: now }
    return
  }
  if (now - hopAnchor.t < 1200 || now - lastHopPulse < 2500) return
  const below = bot.blockAt(me.offset(0, -0.5, 0))
  if (below && below.name === 'farmland') return
  lastHopPulse = now
  hopPulseUntil = now + 400
  logEvent(following ? 'follow' : 'hop-assist', `hop assist${following ? '' : ` (${hopAssistScope})`}: stalled ${((now - hopAnchor.t) / 1000).toFixed(1)}s at ${posStr(me)} — pulsing jump`)
})

// ── Named overland routes ────────────────────────────────────────────────
// The pathfinder cannot plan a 200-block walk on this server: the server only
// ships chunks near the bot, so a single distant goal asks A* to search terrain
// that isn't loaded. Walking a chain of short legs keeps every goal inside
// loaded chunks — and gives us a checkpoint to verify progress honestly.
//
// farm_to_igloo was traced at 1 Hz across five follow-walks with Quesss on
// 2026-07-29. Every y comes from those traces rather than being guessed,
// because pathTo()'s arrival test is |bot.y - leg.y| <= 1.5 regardless of the
// horizontal range — a wrong y stalls the bot on a leg it is already standing
// on. Full measurements, the z 650–690 lane fork, and why the roof start is
// mandatory: journal/procedures/farm-to-igloo.md
const ROUTES = {
  farm_to_igloo: {
    label: 'farm → igloo',
    legs: [
      // Stage 1: field → roof, passing NORTH of the sheep pen (fence at
      // x -282..-274, z 574..578). Hold z <= 570 through here or you are in
      // the fences — going around the sheep is worse than going over the roof.
      { x: -283, y: 64, z: 561, range: 2, note: 'wheat field center' },
      { x: -274, y: 64, z: 561, range: 2, note: 'east leg, north of the pen' },
      { x: -267, y: 64, z: 563, range: 2, note: 'ramp approach' },
      { x: -264, y: 65, z: 562, range: 2, note: 'ramp foot — needs hop assist' },
      { x: -262, y: 68, z: 564, range: 2, note: 'mid-ramp' },
      { x: -264, y: 70, z: 572, range: 2, note: 'roof deck — trailhead' },
      // Roof south edge. Load-bearing waypoint, do NOT remove: without it the
      // 8-block gap between the deck and waist A lets the pathfinder route
      // AROUND the house instead of over the roof, which lands the bot on the
      // modded light blocks near (-273, 68, 574) or inside the sheep pen.
      // Both directions must cross the roof — going home
      // means over the garden and down to the field from the north.
      { x: -265, y: 70, z: 575, range: 2, note: 'roof south edge — never shortcut around the house' },
      // Stage 2: the long southward corridor. The waists are tight (all five
      // runs within 2–4 blocks); the middle third is a fork and forgiving.
      // These legs take the hill lane — 3 of 5 runs, and the shorter one.
      { x: -265, y: 69, z: 580, range: 3, note: 'waist A' },
      { x: -263, y: 69, z: 600, range: 4, note: 'corridor' },
      { x: -252, y: 68, z: 630, range: 5, note: 'mid drift' },
      { x: -264, y: 69, z: 670, range: 5, note: 'fork — hill lane' },
      { x: -265, y: 67, z: 704, range: 3, note: 'waist B — the sand' },
      // Stage 3: west, then down. The approach runs SOUTH to z~810 and then
      // due WEST along that lane; it is not a diagonal. Three runs agree to
      // within 1 block per x-bin here.
      { x: -284, y: 68, z: 725, range: 4, note: 'westward turn' },
      { x: -295, y: 68, z: 767, range: 4, note: 'west run' },
      { x: -305, y: 68, z: 804, range: 4, note: 'south onto the z~808 lane' },
      { x: -315, y: 69, z: 811, range: 4, note: 'west along the lane' },
      { x: -325, y: 67, z: 808, range: 3, note: 'lane end' },
      { x: -328, y: 64, z: 802, range: 2, note: 'lake-ice ramp — 3-block drop' },
      { x: -330, y: 63, z: 790, range: 2, note: 'arrival — outside the igloo' },
    ],
  },
  // Farm ↔ Library. The legs follow the pathfinder trace of a walk from the
  // Library's front door round its west side (a 2–4 block strip between the
  // wall and a lake), down the long grass slope and east to the wheat field.
  // They end on the ground below the front steps. Inside is not pathfinder
  // country: the steps, the lobby and the stairs to the landing are
  // fixed-heading walks, run by the route's arrive/leave hooks (see
  // libraryClimbToLanding). journal/places/library.md has the measurements.
  farm_to_library: {
    label: 'farm → Library',
    legs: [
      { x: -290, y: 64, z: 548, range: 2, note: 'wheat field, north-west corner' },
      { x: -315, y: 63, z: 547, range: 3, note: 'west of the field' },
      { x: -329, y: 64, z: 538, range: 3, note: 'foot of the long grass' },
      { x: -346, y: 66, z: 526, range: 3, note: 'long grass, mid-slope' },
      { x: -359, y: 67, z: 517, range: 3, note: 'behind the chimney' },
      { x: -366, y: 66, z: 509, range: 2, note: 'south-west corner, gravel' },
      { x: -366, y: 65, z: 502, range: 2, note: 'west strip, between wall and lake' },
      { x: -365, y: 64, z: 490, range: 2, note: 'west strip, north end' },
      { x: -356, y: 64, z: 480, range: 1, note: 'front, below the steps' },
    ],
    // Already inside counts as being at the far end: no legs, just the climb.
    atFarEnd: () => libraryZone() !== null,
    arrive: (myGen) => libraryClimbToLanding(myGen),
    leave: (myGen) => libraryDescendToSteps(myGen),
  },
  // Farm ↔ the office (THE MINE CLUB). North-north-west from the wheat
  // field and up the rise to the lobby doors; every y is from a followed
  // walk. The legs end in front of the doors. Indoors — the door, the lobby,
  // the elevator and floor three — is the arrive/leave hooks' work
  // (officeArrive / officeLeave). journal/places/office.md has the details.
  farm_to_office: {
    label: 'farm → studio',
    legs: [
      { x: -282, y: 64, z: 557, range: 2, note: 'wheat field, north edge' },
      { x: -286, y: 63, z: 541, range: 2, note: 'north of the field' },
      { x: -288, y: 63, z: 531, range: 2, note: 'foot of the rise' },
      { x: -289, y: 66, z: 517, range: 2, note: 'up the rise' },
      { x: -291, y: 67, z: 503, range: 2, note: 'top of the rise' },
      { x: -292.5, y: 67, z: 496.5, range: 1, note: 'in front of the studio doors' },
    ],
    atFarEnd: () => officeZone() !== null,
    arrive: (myGen) => officeArrive(myGen),
    leave: (myGen) => officeLeave(myGen),
  },
  // The Library ↔ the studio, direct: from the gravel outside the Library's
  // east door, east along the flat at z ~504, north-east at x ~-310, and up
  // the rise to the studio doors. Walked both ways, ~7 s each. Starting
  // inside the Library, the exit-first rule takes the bot out by the east
  // door before the first leg.
  library_to_office: {
    label: 'Library → studio',
    legs: [
      { x: -328, y: 65, z: 503.5, range: 2, note: 'gravel east of the Library patio' },
      { x: -320, y: 64, z: 504.5, range: 2, note: 'east along the flat' },
      { x: -310, y: 64, z: 503, range: 2, note: 'bending north-east' },
      { x: -304, y: 65, z: 500.5, range: 2, note: 'foot of the rise' },
      { x: -298, y: 67, z: 497.5, range: 2, note: 'up onto the studio terrace' },
      { x: -292.5, y: 67, z: 496.5, range: 1, note: 'in front of the studio doors' },
    ],
    atFarEnd: () => officeZone() !== null,
    arrive: (myGen) => officeArrive(myGen),
    leave: (myGen) => officeLeave(myGen),
  },
}

// The road to the studio from here: the Library road from inside the Library
// or near its east door, the farm road from anywhere else. A bot that is the
// show's guest, on air or booked, takes the guest place rather than the chair.
const LIBRARY_ROAD_NEAR = 20
async function walkToStudio () {
  const p = bot.entity?.position
  const fromLibrary = libraryZone() !== null ||
    (p && Math.hypot(p.x - ROUTES.library_to_office.legs[0].x, p.z - ROUTES.library_to_office.legs[0].z) <= LIBRARY_ROAD_NEAR)
  const seat = officeSeat
  if (botcastBooking || botcast?.me) officeSeat = 'guest'
  try {
    return await runWalkRoute(fromLibrary ? 'library_to_office' : 'farm_to_office', { fromNearest: true })
  } finally {
    officeSeat = seat
  }
}

// ── The Library: front steps, lobby and stairs ───────────────────────────
// Every line here is a straight walk at a fixed heading along a line a bot
// has walked without damage. The front steps are three wide (x -357…-355)
// between solid side walls (4037); a crooked climb puts the head into the
// wall, so the bot lines up on the middle before it starts. The inside
// stairs are two wide (z 496–497), ascending east to the landing at y 70.
const LIBRARY = {
  stepsX: -355.5,        // middle of the front steps; also the lobby walking line
  belowStepsZ: 479.8,    // walking out: z <= this is the ground below the steps
  lobbyZ: 485.4,         // climbing in: z >= this is the lobby floor
  stairZ: 497.0,         // centre line of the inside stairs
  stairFootX: -355.3,    // walking down: x <= this is the living-rock floor
  landingX: -349.5,      // climbing up: x >= this is the landing
}
// No new visits after this tick: the walk takes about two minutes and the
// Library has no bed.
const LIBRARY_LAST_START_TICK = 10000

function libraryZone () {
  const p = bot.entity?.position
  if (!p) return null
  if (p.y >= 68.5 && p.x >= -352 && p.x <= -335 && p.z >= 488 && p.z <= 506) return 'upstairs'
  // Lobby and living-rock floor, west of the concrete (x -350 and east).
  if (p.y >= 64.5 && p.y < 68.5 && p.x >= -358 && p.x <= -351 && p.z >= 484 && p.z <= 499) return 'lobby'
  return null
}

// Line up on one axis with the door-exit taps (moves at most a few blocks).
async function libraryAlign (axis, target) {
  const cur = bot.entity.position[axis]
  if (Math.abs(cur - target) <= 0.1) return
  await exitAlignStep(axis, target, cur > target ? 'lte' : 'gte')
  const off = bot.entity.position[axis] - target
  if (Math.abs(off) > 0.25) throw new Error(`could not line up on ${axis} ${target} (off by ${off.toFixed(2)})`)
}

async function libraryWalk (myGen, axis, target, direction, yaw, { jump = false, maxMs = 6000 } = {}) {
  const faced = await faceYaw(yaw)
  if (!faced.ok) throw new Error(`turn did not take for the walk to ${axis} ${target}`)
  if (jump) bot.setControlState('jump', true)
  let r
  try {
    r = await walkUntilAxis({ axis, target, direction, maxMs, bailOnDamage: true, maintainYaw: yaw })
  } finally {
    bot.setControlState('jump', false)
  }
  checkAbort(myGen)
  if (!r.reached) {
    const why = r.died ? 'died' : r.hpDrop ? 'took damage' : r.wrongWay ? 'went the wrong way' : 'timed out'
    throw new Error(`walk to ${axis} ${target} ${why} at (${r.x}, ${r.y}, ${r.z})`)
  }
  return r
}

// From below the front steps, or anywhere in the lobby, to the landing.
async function libraryClimbToLanding (myGen) {
  const zone = libraryZone()
  if (zone === 'upstairs') return
  if (zone === 'lobby') {
    await pathTo({ x: -356, y: 66, z: 490 }, 0, 15000)
    checkAbort(myGen)
  } else {
    await pathTo({ x: -356, y: 64, z: 480 }, 0, 15000)
    checkAbort(myGen)
    const p = bot.entity.position
    if (Math.abs(p.z - 480.5) > 1 || Math.abs(p.y - 64) > 0.6) throw new Error(`not below the front steps (at ${posStr(p)})`)
    await libraryAlign('x', LIBRARY.stepsX)
    await libraryWalk(myGen, 'z', LIBRARY.lobbyZ, 'gte', Math.PI, { jump: true })
  }
  if (libraryZone() !== 'lobby') throw new Error(`not in the lobby (at ${posStr(bot.entity.position)})`)
  await libraryAlign('x', LIBRARY.stepsX)
  // Stop a little short; the taps settle onto the centre line.
  await libraryWalk(myGen, 'z', LIBRARY.stairZ - 0.3, 'gte', Math.PI)
  await libraryAlign('z', LIBRARY.stairZ)
  await libraryWalk(myGen, 'x', LIBRARY.landingX, 'gte', -Math.PI / 2, { jump: true })
  if (libraryZone() !== 'upstairs') throw new Error(`did not reach the landing (at ${posStr(bot.entity.position)})`)
  logEvent('library', `on the landing at ${posStr(bot.entity.position)}`)
}

// From upstairs or the lobby to the ground below the front steps.
async function libraryDescendToSteps (myGen) {
  const zone = libraryZone()
  if (!zone) return
  if (zone === 'upstairs') {
    await pathTo({ x: -350, y: 70, z: 497 }, 0, 15000)
    checkAbort(myGen)
    if (libraryZone() !== 'upstairs') throw new Error(`lost the landing (at ${posStr(bot.entity.position)})`)
    await libraryAlign('z', LIBRARY.stairZ)
    await libraryWalk(myGen, 'x', LIBRARY.stairFootX, 'lte', Math.PI / 2)
    if (libraryZone() !== 'lobby') throw new Error(`not down the stairs (at ${posStr(bot.entity.position)})`)
  } else {
    await pathTo({ x: -356, y: 66, z: 490 }, 0, 15000)
    checkAbort(myGen)
  }
  await libraryAlign('x', LIBRARY.stepsX)
  await libraryWalk(myGen, 'z', LIBRARY.belowStepsZ, 'lte', 0, { maxMs: 8000 })
  if (bot.entity.position.y > 64.6) throw new Error(`not down the front steps (at ${posStr(bot.entity.position)})`)
  logEvent('library', `out the front door at ${posStr(bot.entity.position)}`)
}

// Why a Library walk should not start now, or null if it can. Last of all
// it puts down any task in hand: asking for the walk is the order to stop.
async function libraryVisitRefusal () {
  if (libraryZone() === 'upstairs') return 'I am already at the top of the Library stairs.'
  const t = bot.time?.timeOfDay ?? 0
  if (!bot.time?.isDay || t >= LIBRARY_LAST_START_TICK) return 'Too late in the day to walk to the Library — I will go in the morning.'
  const p = bot.entity?.position
  if (!p) return 'I do not know where I am yet.'
  if (!libraryZone()) {
    const off = Math.min(...ROUTES.farm_to_library.legs.map(l => Math.hypot(p.x - l.x, p.z - l.z)))
    if (off > 40) return `I know no walking road to the Library from here — the nearest is ${off.toFixed(0)} blocks off.`
  }
  return yieldTaskForOrder('walk to the Library')
}

// ── The office: THE MINE CLUB botcast floor ──────────────────────────────
// The lobby doors are real doors whose collision the client places wrongly
// (the upper half carries no facing), so each is walked with its blocks
// ghosted; a pressure plate just inside opens it from within. The elevator is
// a one-block gap with a pressure plate, the same on every floor. A button
// under each floor sign on the elevator's west wall moves a body straight to
// that floor, landing at x -291.5 — in the button column, so the walk back
// out first steps east onto the gap's centre line.
const OFFICE = {
  front: { x: -292.5, y: 67, z: 496.5 },
  // Walk line through the right door: the middle of the gap between the west
  // jamb (x -293) and the open panel on the east side (x -292.19).
  doorLine: -292.6,
  door: { x: -293, y: 67, z: 490 },
  doorPlate: { x: -293, y: 67, z: 489 },
  outsideZ: 491.6,
  insideZ: 488.4,
  lobbyDoorSide: { x: -293, y: 67, z: 488 },
  elevLine: -290.5,                       // the elevator gap's centre line
  elevFrontZ: 484.3,
  elevInsideZ: 481.0,
  floorY: { one: 67, two: 73, three: 79 }, // feet y inside the elevator
  buttonZ: { one: 481, two: 480, three: 479 },
  desk: { x: -297, y: 80, z: 489 },        // behind the chair in front of the mic
  guestSeat: { x: -294.4, z: 488.8 },      // the guest's place at the desk, east of the host (no chair)
  // The walkway to the desk: round its east end, never across it. The desk
  // front (4029, x -299…-296, z 486) reads passable, so a plain path to the
  // chair goes over the desk.
  deskWalk: [{ x: -295, y: 80, z: 486 }, { x: -295, y: 80, z: 489 }],
  // The chairs (3040) between the desk and the spot behind it. Seated is a
  // step and a half north of the spot, at z 488.8, centred on the mic
  // (x -296.5) and facing it.
  chairs: [{ x: -298, y: 80, z: 488 }, { x: -297, y: 80, z: 488 }],
  seatedZ: 488.8,
  bedApproach: { x: -292, y: 80, z: 487 },
}
const OFFICE_BEDS = [{ x: -292, y: 80, z: 488 }, { x: -291, y: 80, z: 488 }]
// The office is Roz's. A visiting bot takes only the second bed, leaves the
// first for her, and walks home before dusk when no show is on.
const OFFICE_OWNER = require('./botcast-cues').STUDIO_HOST
const officeIsMine = () => PERSONA === OFFICE_OWNER
const OFFICE_VISITOR_HOME_TICK = 10500
// Which chair officeArrive ends in: the host's, or the guest chair beside it.
let officeSeat = 'host'

function officeZone () {
  const p = bot.entity?.position
  if (!p || p.x < -301 || p.x > -286 || p.z < 476 || p.z > 493) return null
  if (p.y >= 78.5 && p.y < 86) return 'three'
  if (p.y >= 72.5 && p.y < 78.5) return 'two'
  if (p.y >= 66 && p.y < 72 && p.z < 490) return 'lobby'
  return null
}
let officeTraversalBusy = false
function officeContainsXZ (x, z) { return x >= -301 && x <= -286 && z >= 476 && z <= 493 }
// officeZone() for any point: 'three', 'two' (the kitchen), 'lobby' or null.
function officeZoneAt (pt) {
  if (!pt || !officeContainsXZ(pt.x, pt.z)) return null
  if (pt.y >= 78.5 && pt.y < 86) return 'three'
  if (pt.y >= 72.5 && pt.y < 78.5) return 'two'
  if (pt.y >= 66 && pt.y < 72 && pt.z < 490) return 'lobby'
  return null
}

// ── Places with one way in and out ───────────────────────────────────────
// The pathfinder cannot route through these places' walls, doors, corridors
// or elevators. Each entry gives the test for being inside, the test for a
// point inside, and the exit procedure. Before any walk to a point outside,
// a bot inside leaves by that procedure first: pathTo does it itself, and
// the pathfinder guard below does it for work that sets goals directly
// (follow, baking, shearing, boats). The Bleu de Paris has its own two-way
// gangplank rule in pathTo.
let houseTraversalBusy = false
let beeCabinTraversalBusy = false
const ENCLOSED_PLACES = [
  {
    name: 'ocean cabin bedroom',
    inside: () => insideCabinBedroom(),
    contains: pt => pt.x >= -130 && pt.x <= -120 && pt.z >= 320 && pt.z <= 328,
    busy: () => cabinTraversalBusy,
    setBusy: v => { cabinTraversalBusy = v },
    leave: () => cabinExitBedroom(),
  },
  {
    name: 'sheep pen',
    inside: () => inPen(),
    contains: pt => penContainsXZ(pt.x, pt.z),
    busy: () => penTraversalBusy,
    setBusy: null, // the pen exit sets its own flag
    leave: () => runLeavePen(),
  },
  {
    name: 'Library',
    inside: () => insideLibrary(),
    contains: pt => libraryContainsXZ(pt.x, pt.z),
    busy: () => libraryTraversalBusy,
    setBusy: v => { libraryTraversalBusy = v },
    leave: () => libraryExitFirst(),
  },
  {
    name: 'office',
    inside: () => officeZone() !== null,
    contains: pt => officeZoneAt(pt) !== null,
    busy: () => officeTraversalBusy,
    setBusy: null, // officeLeave sets its own flag
    leave: () => officeLeave(abortGen),
  },
  {
    name: 'farmhouse',
    inside: () => insideHouse(),
    contains: pt => pt.x >= -271 && pt.x <= -264 && pt.z >= 568 && pt.z <= 575,
    busy: () => houseTraversalBusy || goInsideBusy,
    setBusy: v => { houseTraversalBusy = v },
    // Out of the farmhouse only by day: at night the walk fails here and
    // the bot stays in.
    refusal: () => (!bot.time?.isDay || isBedtime()) ? 'night: staying in the farmhouse' : null,
    leave: () => runGoOutside(null, { skipTimeCheck: true, quiet: true }),
  },
  {
    name: 'bee cabin',
    inside: () => insideBeeCabin(),
    contains: pt => pt.x > -407 && pt.x < -401 && pt.z > 237 && pt.z < 242,
    busy: () => beeCabinTraversalBusy,
    setBusy: v => { beeCabinTraversalBusy = v },
    leave: () => beeCabinExit(),
  },
]
// The place the bot is in that a walk to pt would leave, or null.
function enclosedPlaceLeftBy (pt) {
  if (!pt) return null
  return ENCLOSED_PLACES.find(pl => !pl.busy() && pl.inside() && !pl.contains(pt)) ?? null
}
async function leaveEnclosedPlace (place) {
  const no = place.refusal?.()
  if (no) throw new Error(no)
  logEvent('exit-first', `leaving the ${place.name} by its way out`)
  if (!place.setBusy) return place.leave()
  place.setBusy(true)
  try { await place.leave() } finally { place.setBusy(false) }
}
async function leaveEnclosedPlacesFor (pt) {
  // A place can sit inside another (the pen's gate, the house); leave each in turn.
  for (let i = 0; i < ENCLOSED_PLACES.length; i++) {
    const place = enclosedPlaceLeftBy(pt)
    if (!place) return
    await leaveEnclosedPlace(place)
    if (place.inside()) throw new Error(`still inside the ${place.name}`)
  }
}
// The pathfinder guard: a goal set outside the place the bot is in is held
// back while the bot leaves by the way out; the work that set the goal tries
// again from outside. Installed once the pathfinder plugin is loaded.
let enclosedGoalLeaving = false
let enclosedGoalGuardInstalled = false
function installEnclosedGoalGuard () {
  if (enclosedGoalGuardInstalled || !bot.pathfinder) return
  enclosedGoalGuardInstalled = true
  const setGoal = bot.pathfinder.setGoal.bind(bot.pathfinder)
  bot.pathfinder.setGoal = (goal, dynamic) => {
    if (goal) {
      const at = goal.entity?.position ?? (goal.x !== undefined ? { x: goal.x, y: goal.y ?? bot.entity?.position?.y, z: goal.z } : null)
      const place = enclosedPlaceLeftBy(at)
      if (place) {
        if (!enclosedGoalLeaving) {
          enclosedGoalLeaving = true
          logEvent('exit-first', `a walk to ${posStr(at)} from inside the ${place.name} — leaving by its way out first`)
          leaveEnclosedPlace(place)
            .catch(e => { if (!place.refusal?.()) logEvent('exit-first', `could not leave the ${place.name}: ${e.message}`) })
            .finally(() => { enclosedGoalLeaving = false })
        }
        return setGoal(null)
      }
    }
    return setGoal(goal, dynamic)
  }
}
bot.once('spawn', installEnclosedGoalGuard)
function inOfficeElevator () {
  const p = bot.entity?.position
  return !!p && p.x >= -292 && p.x <= -289.9 && p.z >= 478.9 && p.z <= 481.95
}

// Runs fn with the listed blocks given no collision on this client.
async function withGhostBlocks (ghosts, fn) {
  const keys = new Set(ghosts.map(g => `${Math.floor(g.x)},${Math.floor(g.y)},${Math.floor(g.z)}`))
  const orig = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = orig(pos)
    if (b && keys.has(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`)) {
      b.boundingBox = 'empty'
      b.shapes = []
    }
    return b
  }
  try { return await fn() } finally { bot.world.getBlock = orig }
}
// Walks through a doorway standing up: a crouching body (Private's pose) is
// still a sneaking player to the server.
async function ghostWalk (myGen, ghosts, yaw, axis, target, direction, maxMs = 4000) {
  if (bot._privatePoseOff) { bot._privatePoseOff(); await sleep(150) }
  try {
    return await withGhostBlocks(ghosts, () => libraryWalk(myGen, axis, target, direction, yaw, { maxMs }))
  } finally {
    if (bot._privatePoseOn) bot._privatePoseOn()
  }
}

function officeElevatorPlate (y) { return { x: -291, y, z: 482 } }
function officeButtonCells (y) { return [479, 480, 481].map(z => ({ x: -292, y, z })) }

// From the floor in front of the elevator gap (any floor) into the car.
async function officeEnterElevator (myGen, y) {
  if (inOfficeElevator()) return
  await pathTo({ x: -291, y, z: 484 }, 0, 15000)
  checkAbort(myGen)
  await libraryAlign('x', OFFICE.elevLine)
  await ghostWalk(myGen, [officeElevatorPlate(y)], 0, 'z', OFFICE.elevInsideZ, 'lte', 3000)
}
// From inside the car out through the gap, onto the floor in front of it.
async function officeLeaveElevator (myGen) {
  const y = Math.round(bot.entity.position.y)
  if (bot.entity.position.x < OFFICE.elevLine - 0.4) {
    await ghostWalk(myGen, officeButtonCells(y), -Math.PI / 2, 'x', OFFICE.elevLine - 0.25, 'gte', 1500)
  }
  await ghostWalk(myGen, [officeElevatorPlate(y)], Math.PI, 'z', OFFICE.elevFrontZ, 'gte', 3500)
}
// Presses the button for a floor from inside the car and waits to arrive.
async function officeRideTo (myGen, floor) {
  const fromY = bot.entity.position.y
  const button = bot.blockAt(new Vec3(-292, Math.round(fromY), OFFICE.buttonZ[floor]))
  if (!button || button.type === 0) throw new Error(`no ${floor} button by the elevator at y ${Math.round(fromY)}`)
  await bot.activateBlock(button)
  const wantY = OFFICE.floorY[floor]
  const until = Date.now() + 5000
  while (Date.now() < until && Math.abs(bot.entity.position.y - wantY) > 0.6) await sleep(100)
  checkAbort(myGen)
  if (Math.abs(bot.entity.position.y - wantY) > 0.6) throw new Error(`the elevator did not take me to floor ${floor} (at ${posStr(bot.entity.position)})`)
  logEvent('office', `elevator to floor ${floor}: at ${posStr(bot.entity.position)}`)
}
function officeDoorOpen () {
  const d = bot.blockAt(new Vec3(OFFICE.door.x, OFFICE.door.y, OFFICE.door.z))
  return !!d && /door/.test(d.name) && (d.metadata & 4) !== 0
}
// The gap past the open door panel is only a few hundredths wider than a body:
// line up within 0.12 of the door line (one more step if the first is short).
async function officeDoorAlign () {
  for (let attempt = 1; attempt <= 2; attempt++) {
    await libraryAlign('x', OFFICE.doorLine)
    if (Math.abs(bot.entity.position.x - OFFICE.doorLine) <= 0.12) return
    await sleep(300)
  }
  throw new Error(`could not line up on the door (x ${bot.entity.position.x.toFixed(2)})`)
}
const OFFICE_DOOR_GHOSTS = [OFFICE.door, { ...OFFICE.door, y: OFFICE.door.y + 1 }, OFFICE.doorPlate]

// From in front of the doors (or the lobby) up to the desk on floor three.
async function officeArrive (myGen) {
  if (officeTraversalBusy) return officeArriveSteps(myGen)
  officeTraversalBusy = true
  try { return await officeArriveSteps(myGen) } finally { officeTraversalBusy = false }
}
// From the kitchen on floor two up the elevator to floor three, out of the car.
async function officeUpFromTwo (myGen) {
  await officeEnterElevator(myGen, OFFICE.floorY.two)
  await officeRideTo(myGen, 'three')
  if (inOfficeElevator()) await officeLeaveElevator(myGen)
}
async function officeArriveSteps (myGen) {
  if (officeZone() === 'two') await officeUpFromTwo(myGen)
  if (officeZone() !== 'three') {
    if (officeZone() !== 'lobby') {
      await pathTo({ x: -293, y: 67, z: 496 }, 0, 15000)
      checkAbort(myGen)
      await officeDoorAlign()
      await libraryWalk(myGen, 'z', OFFICE.outsideZ, 'lte', 0, { maxMs: 4000 })
      if (!officeDoorOpen()) {
        await bot.activateBlock(bot.blockAt(new Vec3(OFFICE.door.x, OFFICE.door.y, OFFICE.door.z)))
        await sleep(500)
      }
      await ghostWalk(myGen, OFFICE_DOOR_GHOSTS, 0, 'z', OFFICE.insideZ, 'lte', 3000)
      if (officeZone() !== 'lobby') throw new Error(`not in the lobby (at ${posStr(bot.entity.position)})`)
      logEvent('office', `in the lobby at ${posStr(bot.entity.position)}`)
    }
    await officeEnterElevator(myGen, OFFICE.floorY.one)
    await officeRideTo(myGen, 'three')
    await officeLeaveElevator(myGen)
  }
  for (const wp of OFFICE.deskWalk) {
    await pathTo(wp, 0, 15000)
    checkAbort(myGen)
  }
  if (officeSeat === 'guest') {
    // The deskWalk ends just behind the guest's place: align, step north into it.
    if (officeZone() !== 'three') throw new Error(`not on floor three (at ${posStr(bot.entity.position)})`)
    await libraryAlign('x', OFFICE.guestSeat.x)
    await libraryWalk(myGen, 'z', OFFICE.guestSeat.z, 'lte', 0, { maxMs: 2500 })
    await bot.look(Math.PI / 2, 0.2, true)
    logEvent('office', `in the guest place at the desk on floor three, ${posStr(bot.entity.position)}`)
    return
  }
  await pathTo(OFFICE.desk, 0, 15000)
  checkAbort(myGen)
  if (officeZone() !== 'three') throw new Error(`not on floor three (at ${posStr(bot.entity.position)})`)
  await ghostWalk(myGen, OFFICE.chairs, 0, 'z', OFFICE.seatedZ, 'lte', 2500)
  await bot.look(0, 0.2, true)
  logEvent('office', `in the chair at the desk on floor three, ${posStr(bot.entity.position)}`)
}

// From floor three or the lobby out to the ground in front of the doors.
// From a seat at the desk out round its east end, the way it was reached:
// the pathfinder left to itself vaults the desk.
async function officeLeaveDesk (myGen) {
  const p = bot.entity.position
  if (p.x < -295.5 && p.x > -299 && p.z > 488 && p.z < 489.3) {
    await ghostWalk(myGen, OFFICE.chairs, Math.PI, 'z', 489.4, 'gte', 2500)
  }
  if (p.x < -294 && p.z > 486.5) {
    for (const wp of [...OFFICE.deskWalk].reverse()) {
      await pathTo(wp, 0, 15000)
      checkAbort(myGen)
    }
  }
}

async function officeLeave (myGen) {
  if (officeTraversalBusy) return officeLeaveSteps(myGen)
  officeTraversalBusy = true
  try { return await officeLeaveSteps(myGen) } finally { officeTraversalBusy = false }
}
async function officeLeaveSteps (myGen) {
  const zone = officeZone()
  if (!zone) return
  if (zone === 'three') {
    await officeLeaveDesk(myGen)
    await officeEnterElevator(myGen, OFFICE.floorY.three)
    await officeRideTo(myGen, 'one')
  } else if (zone === 'two') {
    await officeEnterElevator(myGen, OFFICE.floorY.two)
    await officeRideTo(myGen, 'one')
  }
  if (inOfficeElevator()) await officeLeaveElevator(myGen)
  await pathTo(OFFICE.lobbyDoorSide, 0, 15000)
  checkAbort(myGen)
  await officeDoorAlign()
  // The plate just inside opens the door; it shuts itself behind.
  await ghostWalk(myGen, OFFICE_DOOR_GHOSTS, Math.PI, 'z', OFFICE.outsideZ, 'gte', 3000)
  await libraryWalk(myGen, 'z', OFFICE.front.z - 0.2, 'gte', Math.PI, { maxMs: 4000 })
  logEvent('office', `out the front door at ${posStr(bot.entity.position)}`)
}

// ── The studio fridge: food on the kitchen floor ─────────────────────────────
// The fridge (block 3521, two tall) stands at the west end of floor two. It
// opens like a chest by right-click; mineflayer's openContainer refuses the
// modded block, so it is opened with openBlock. It sits at the end of a lane
// one block wide along z 484: the counter (-297, 73-74, 483) on the north side
// and two solid 4029 blocks (-297, 73, 485-486) on the south. 4029 reads
// walk-through to this client, so those two are made solid for the walk, and
// the lane is walked on its centre line, never pathed.
const STUDIO_FRIDGE = { x: -300, y: 73, z: 483, type: 3521 }
const STUDIO_FRIDGE_LANE = { z: 484.5, mouthX: -295.6, spotX: -297.7 }
const STUDIO_FRIDGE_MARKERS = [{ x: -297, y: 73, z: 485 }, { x: -297, y: 73, z: 486 }]
const STUDIO_ELEVATOR_FRONT_TWO = { x: -291, y: 73, z: 484 }
const STUDIO_FRIDGE_TAKE = 32

// Runs fn with the listed blocks given a full-cube collision on this client.
async function withSolidBlocks (cells, fn) {
  const keys = new Set(cells.map(c => `${Math.floor(c.x)},${Math.floor(c.y)},${Math.floor(c.z)}`))
  const orig = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = orig(pos)
    if (b && keys.has(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`)) {
      b.boundingBox = 'block'
      b.shapes = [[0, 0, 0, 1, 1, 1]]
    }
    return b
  }
  try { return await fn() } finally { bot.world.getBlock = orig }
}

// From the elevator front on floor two into the lane, in reach of the fridge.
async function studioFridgeLaneIn (myGen) {
  await withSolidBlocks(STUDIO_FRIDGE_MARKERS, async () => {
    await pathTo(STUDIO_ELEVATOR_FRONT_TWO, 0, 10000)
    checkAbort(myGen)
    await libraryAlign('z', STUDIO_FRIDGE_LANE.z)
    await libraryWalk(myGen, 'x', STUDIO_FRIDGE_LANE.spotX, 'lte', Math.PI / 2, { maxMs: 5000 })
  })
  logEvent('studio-fridge', `in front of the fridge at ${posStr(bot.entity.position)}`)
}
// Back out of the lane to the elevator front.
async function studioFridgeLaneOut (myGen) {
  await withSolidBlocks(STUDIO_FRIDGE_MARKERS, async () => {
    if (bot.entity.position.x < STUDIO_FRIDGE_LANE.mouthX) {
      await libraryAlign('z', STUDIO_FRIDGE_LANE.z)
      await libraryWalk(myGen, 'x', STUDIO_FRIDGE_LANE.mouthX, 'gte', -Math.PI / 2, { maxMs: 5000 })
    }
    await pathTo(STUDIO_ELEVATOR_FRONT_TWO, 0, 10000)
    checkAbort(myGen)
  })
}

async function openStudioFridge () {
  const b = bot.blockAt(new Vec3(STUDIO_FRIDGE.x, STUDIO_FRIDGE.y, STUDIO_FRIDGE.z))
  if (!b || b.type !== STUDIO_FRIDGE.type) throw new Error(`no fridge at ${posStr(STUDIO_FRIDGE)} (found type ${b?.type})`)
  const win = await Promise.race([bot.openBlock(b), sleep(4000).then(() => null)])
  if (!win) throw new Error('the fridge did not open')
  return win
}

// Takes baked potatoes (then other cooked food) from the fridge. Counted by
// what reached the pack: a rejected click can still move the items.
async function takeFromStudioFridge (max) {
  if (bot.inventory.emptySlotCount() === 0) return { pulled: 0, seen: null, error: 'pack is full (no empty slot)' }
  const before = beePackFood()
  let r = { pulled: 0, names: [], seen: 0, error: null }
  for (let attempt = 1; attempt <= 2; attempt++) {
    const win = await openStudioFridge()
    try { r = await withdrawFoodFromWindow(win, max) } finally {
      try { await emptyCursor(win) } catch (_) {}
      bot.closeWindow(win)
    }
    await sleep(400)
    const got = beePackFood() - before
    if (got > 0) { r.pulled = got; if (!r.names.length) r.names = ['food'] }
    if (r.pulled > 0 || !r.seen) break
    logEvent('studio-fridge', `${r.seen} food inside but the withdraw failed (${r.error || 'nothing moved'}), attempt ${attempt}/2`)
    await sleep(1500)
  }
  return r
}

// The fridge run: from anywhere in the studio building down (or up) to floor
// two, into the lane, take food, eat to full, and back to the floor it
// started on.
async function runStudioFridge ({ take = STUDIO_FRIDGE_TAKE, user = null } = {}) {
  const start = officeZone()
  if (!start) return { ok: false, error: 'not in the studio building' }
  const task = beginTask('studio-fridge', user ? `for ${user}` : null)
  if (!task.allowed) return task.busyReply
  const myGen = task.myGen
  const wasBusy = officeTraversalBusy
  officeTraversalBusy = true
  try {
    if (start === 'three') {
      await officeLeaveDesk(myGen)
      await officeEnterElevator(myGen, OFFICE.floorY.three)
      await officeRideTo(myGen, 'two')
    } else if (start === 'lobby') {
      await officeEnterElevator(myGen, OFFICE.floorY.one)
      await officeRideTo(myGen, 'two')
    }
    if (inOfficeElevator()) await officeLeaveElevator(myGen)
    if (officeZone() !== 'two') throw new Error(`not on floor two (at ${posStr(bot.entity.position)})`)
    await studioFridgeLaneIn(myGen)
    const r = await takeFromStudioFridge(take)
    if (r.pulled > 0) {
      logEvent('studio-fridge', `took ${r.pulled} ${r.names.join('/')} from the fridge (${r.seen} food was inside)`)
      await eatToFull()
    } else {
      logEvent('studio-fridge', r.error ? `nothing taken: ${r.error}` : 'the fridge has no food')
    }
    await studioFridgeLaneOut(myGen)
    if (start === 'three') {
      await officeUpFromTwo(myGen)
    } else if (start === 'lobby') {
      await officeEnterElevator(myGen, OFFICE.floorY.two)
      await officeRideTo(myGen, 'one')
      if (inOfficeElevator()) await officeLeaveElevator(myGen)
    }
    logEvent('studio-fridge', `back at ${posStr(bot.entity.position)} (${officeZone() || 'outside the studio'})`)
    if (!r.pulled) return { ok: false, error: r.error || 'the fridge has no food', seen: r.seen }
    return { ok: true, pulled: r.pulled, names: r.names, seen: r.seen, baked: countBakedPotatoes() }
  } catch (e) {
    if (!(e instanceof AbortError)) logEvent('studio-fridge', `stopped at ${posStr(bot.entity.position)}: ${e.message}`)
    return { ok: false, error: e.message }
  } finally {
    officeTraversalBusy = wasBusy
    task.end()
  }
}

// Bedtime on floor three: the two beds by the east wall.
let officeSleepNotedDay = -1
async function officeSleep () {
  // The beds are one floor up from the kitchen: ride up first.
  if (officeZone() === 'two' && !officeTraversalBusy) {
    officeTraversalBusy = true
    try { await officeUpFromTwo(abortGen) } catch (e) { logEvent('office', `could not ride up to the beds: ${e.message}`) } finally { officeTraversalBusy = false }
  }
  if (officeZone() !== 'three') {
    const day = Math.floor((bot.time?.age ?? 0) / 24000)
    if (day !== officeSleepNotedDay) {
      officeSleepNotedDay = day
      logEvent('office', 'bedtime at the office, but the beds are up on floor three')
    }
    return
  }
  // Leaving the desk the long way round can stall (a body at the mic, east of
  // the chair, does not always back out); the walk to the beds is tried anyway.
  try { await officeLeaveDesk(abortGen) } catch (e) { logEvent('office', `could not back out from the desk: ${e.message}`) }
  try { await pathTo(OFFICE.bedApproach, 1, 10000) } catch (e) { logEvent('office', `could not reach the beds: ${e.message}`) }
  let found = false
  for (const b of (officeIsMine() ? OFFICE_BEDS : OFFICE_BEDS.slice(1))) {
    const bed = bot.blockAt(new Vec3(b.x, b.y, b.z))
    if (!bed || bed.name !== 'bed') continue
    found = true
    if (bed.metadata & 0x4) { logEvent('office', `bed at ${posStr(b)} is occupied — trying the next`); continue }
    try { await bot.activateBlock(bed) } catch (e) {
      logEvent('office', `bed activate failed at ${posStr(b)}: ${e.message}`)
    }
    await sleep(1000)
    if (bot.isSleeping) { logEvent('office', `sleeping in the office bed at ${posStr(b)}`); return }
  }
  logEvent('office', found ? 'no office bed resulted in sleep' : 'no bed block found at the office bed positions')
}

// Why an office walk should not start now, or null if it can. Last of all
// it puts down any task in hand: asking for the walk is the order to stop.
async function officeVisitRefusal () {
  if (officeZone() === 'three') return 'I am already in my office.'
  if (!bot.time?.isDay || isBedtime()) return 'Too dark to walk to the studio now. I will go in the morning.'
  const p = bot.entity?.position
  if (!p) return 'I do not know where I am yet.'
  if (!officeZone() && !insideHouse()) {
    const off = Math.min(...ROUTES.farm_to_office.legs.map(l => Math.hypot(p.x - l.x, p.z - l.z)))
    if (off > 40) return `I know no walking road to the studio from here — the nearest is ${off.toFixed(0)} blocks off.`
  }
  return yieldTaskForOrder('walk to the studio')
}

// ── THE MINE CLUB: the botcast ──────────────────────────────────────────────
// The show's rules, in one place (the host's side, with the exact phrases, is
// journal/procedures/botcast.md):
//  • Cues come from chat. An invite names a crew bot and the show; with a time
//    ("tomorrow", "at dawn") it books the guest instead. An opening line puts
//    the show on air with no bot guest. A wrap ends it.
//  • An episode opens and closes with the jingle (ctl `jingle`), before the
//    opening line and after the wrap: the host runs the jingle train from the
//    studio desk. Away from the desk there is no jingle.
//  • On air, every bot but the guest holds its plain chat and musings; /me
//    actions and fire-duty codes still go out. A helm bot is never held.
//  • The guest speaks when spoken to: one answer per burst of host lines that
//    names it, asks a question, or asks for a story. With another guest on
//    air, it answers only when named. Listeners reach it by name.
//  • The host may name the episode's topic. Asked to pick, the guest takes a
//    fresh topic from data/botcast.json, whose notes are true histories.
//  • The guest is told where it is each turn. By daylight it walks to the
//    guest place in the studio; invited in the dark, it walks up at first light.
//  • A wrap, BOTCAST_IDLE_END_MS of host silence, or ctl `botcast` end takes
//    the show off air; the guest says goodbye, walks home if it came up by
//    day, and fire duty resumes.
// Cue phrases (invite, open, wrap, book, topic, ask) live in botcast-cues.js,
// shared with ripple.
const { BOTCAST_RE, botcastCue, inviteNamesBot: botcastInviteNamesBot } = require('./botcast-cues')
const BOTCAST_BANK_FILE = path.join(__dirname, 'data', 'botcast.json')
let botcastBank = { show: 'THE MINE CLUB', about: '', topics: [] }
try { botcastBank = JSON.parse(fs.readFileSync(BOTCAST_BANK_FILE, 'utf8')) } catch (e) { console.error(`[botcast] could not read ${BOTCAST_BANK_FILE}: ${e.message}`) }
const BOTCAST_BURST_MS = 2500
const BOTCAST_ORDER_REFLEXES = new Set(['stop', 'stand_down', 'follow', 'walk_home', 'walk_to_office'])
const BOTCAST_BOOKING_MS = 45 * 60_000      // a booking nobody takes up lapses
const BOTCAST_BOOKING_WAIT_MS = 10 * 60_000 // in the studio, how long to wait for the host
// The jingle buttons on the studio desk: west runs the train that plays the
// show's jingle (episode open and close), east marks a segment.
const BOTCAST_JINGLES = { west: { x: -299, y: 81, z: 488 }, east: { x: -296, y: 81, z: 488 } }
let botcastBooking = null // { host, madeAt, arrivedAt, tries }
// A show in the making: on air, or a guest booked for it (the green room
// before the jingle). Every bot that hears the booking knows, not only the
// guest, so no bot's field report breaks into the broadcast.
let studioSession = null // { host, at }
function broadcastUnderway () {
  if (botcastLive() || botcastBooking) return true
  if (studioSession && Date.now() - studioSession.at <= BOTCAST_BOOKING_MS) return true
  studioSession = null
  return false
}

// Show state. seat (the guest's whereabouts): 'here' (joined from where it
// is; walks up once it is light), 'walking', 'studio', or 'stays' (the walk
// was refused or failed).
function openShow (host, message) {
  const now = Date.now()
  botcast = {
    host, me: false, seat: null, joinedFrom: null, arrivedAt: 0,
    startedAt: now, lastHostAt: now,
    topicId: null, hostTopic: null, usedTopics: new Set(),
    otherGuests: new Set(), turns: 0, pending: [], timer: null,
    episode: null, transcript: [],
  }
  noteHostTopic(message)
  noteEpisodeNumber(message)
  noteOnAir(host, message)
  loadJournalPages()
}
// resume: false when the guest still has a walk home ahead; the walk resumes
// fire duty when it ends.
function endBotcast (why, { resume = true } = {}) {
  if (!botcast) return
  const wasGuest = botcast.me
  if (botcast.timer) clearTimeout(botcast.timer)
  logEvent('botcast', `off air (${why})${wasGuest ? ` after ${botcast.turns} guest turns` : ''}`)
  const show = botcast
  botcast = null
  studioSession = null
  recordEpisode(show).catch(e => logEvent('botcast', `archive failed: ${e.message}`))
  if (wasGuest && resume) sustainResume('botcast over')
}
// On air? A host silent for BOTCAST_IDLE_END_MS ends the show here.
function botcastLive () {
  if (!botcast) return false
  if (Date.now() - botcast.lastHostAt <= BOTCAST_IDLE_END_MS) return true
  endBotcast('the host went quiet')
  return false
}
// Plain chat is held while a show is on air, except the host's own. A helm
// bot's operator decides.
function botcastHolds () { return brainMode !== 'helm' && botcastLive() && botcast.host !== (NICKNAME || bot.username) }

// The show's hosts: whoever opened it or made the invite, and the studio's
// own host bot (the office owner at the mic), whoever did the inviting.
function isShowHost (username) {
  return username === botcast?.host || String(username).toLowerCase() === OFFICE_OWNER
}
function noteHostTopic (message) {
  const m = String(message).match(BOTCAST_RE.topic)
  if (!m || !botcast) return false
  botcast.hostTopic = (m[1] || m[2]).trim().replace(/,\s*[A-Za-z0-9_]+$/, '') // drop a trailing ", Muse"
  return true
}

// Called for every chat line from someone else. Returns true when the line
// was the guest's to answer (nothing else should handle it).
function botcastHear (username, message, fromBot) {
  const namesMe = !!(nickRe && nickRe.test(message))
  const canGuest = brainMode !== 'helm'
  // The guest (on air or booked) takes "meet us at the studio" as meant for
  // it even unnamed: it is the one the show is waiting for.
  if (!fromBot && canGuest && !namesMe && WALK_TO_STUDIO_RE.test(message)) callGuestToStudio()
  // Orders by name (stop, stand down, follow, walk to the office or home)
  // always reach the reflex tier, on air or not.
  if (namesMe && !fromBot && !BOTCAST_RE.invite.test(message)) {
    const stripped = extractMySegment(message).replace(nickRe, ' ').trim()
    if (CHAT_HANDLERS.some(r => BOTCAST_ORDER_REFLEXES.has(r.name) && r.pattern.test(stripped))) return false
  }
  const cue = botcastCue(message)
  const ctx = { username, message, fromBot, cue, namesMe, canGuest }
  return botcastLive() ? hearOnAir(ctx) : hearOffAir(ctx)
}

// Before the show (the green room): once a booked guest is in the studio, each
// line from the host gets a light, off-air reply in the guest's own voice, so
// the wait before the jingle has some banter in it. Each host line also keeps
// the booking from lapsing. The show itself, and the jingle, still start only
// with the host's open.
const GREEN_ROOM_MAX_REPLIES = 8
let greenRoomBusy = false
function greenRoomHears (username, message) {
  const b = botcastBooking
  if (!b || !b.arrivedAt || brainMode === 'helm') return false
  if (String(username).toLowerCase() !== String(b.host).toLowerCase()) return false
  b.lastHostAt = Date.now()
  b.banter = b.banter || []
  b.banter.push(`<${username}, the host> ${message}`)
  if (greenRoomBusy || (b.replies || 0) >= GREEN_ROOM_MAX_REPLIES) return true
  greenRoomBusy = true
  b.replies = (b.replies || 0) + 1
  greenRoomLine(b).catch(e => logEvent('botcast', `green room: ${e.message}`)).finally(() => { greenRoomBusy = false })
  return true
}
// The "Running bits" section of the show's journal page: jokes the crew shares.
function botcastRunningBits () {
  try {
    const page = fs.readFileSync(path.join(__dirname, 'journal', 'shows', 'the-mine-club.md'), 'utf8')
    const m = page.match(/^## Running bits\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
    return m ? m[1].trim() : null
  } catch { return null }
}
async function greenRoomLine (b) {
  if (quietMode) return
  await sleep(1200)
  const bits = botcastRunningBits()
  const context = [
    `It is ${describeTimeOfDay()}${bot.isRaining ? ' and raining' : ''}.`,
    `You are in the studio with ${b.host}, the host, waiting for the show to begin. This is before the show and off air: the jingle has not played yet. Pass the time with light banter and small jokes, the way two friends chat before a broadcast.`,
    `Said so far while you wait:\n${b.banter.slice(-10).join('\n')}`,
    bits ? `Running jokes the crew shares. Bring one up only if the talk leads there, and never read them out:\n${bits}` : null,
    EXPRESSIVE_VOICE_RULE,
    'Answer what the host just said in one or two short sentences (at most about 200 characters), warm and playful, in your own voice. Do not start the show: never welcome the listeners, never name the show, never say you are on air. Invent no people, places or events. No lists, no stage directions.',
  ].filter(Boolean).join('\n\n')
  const opts = { system: personaSpec.systemPrompt, exemplars: personaSpec.exemplars, context, maxChars: 220 }
  let line = null
  try {
    line = (usesClaudeBrain() || localOff()) ? await claude.generateLine(opts) : await llm.generateLine(opts)
  } catch (e) {
    logEvent('botcast', `green room voice error: ${e.message}`)
  }
  if (!line || /^\s*PASS\b/i.test(line) || botcastBooking !== b || botcastLive()) return
  if (!say(line)) return
  lastExpressiveAt = Date.now()
  b.banter.push(`<${NICKNAME || 'me'}> ${line}`)
  logEvent('botcast', `green room: ${line}`)
}

function hearOffAir ({ username, message, fromBot, cue, namesMe, canGuest }) {
  // Among the crew only the studio's own host opens or books a show: a guest's
  // "glad to be on The Mine Club, Roz" is no invite.
  if (fromBot && String(username).toLowerCase() !== OFFICE_OWNER) return false
  if (!cue && greenRoomHears(username, message)) return true
  if (cue === 'book') {
    studioSession = { host: username, at: Date.now() }
    if (namesMe && canGuest) {
      botcastBooking = { host: username, madeAt: Date.now(), arrivedAt: 0, tries: 0 }
      logEvent('botcast', `booked as ${username}'s guest for later — to the studio at first light`)
    }
    return false // the router answers it as ordinary conversation
  }
  if (cue !== 'invite' && cue !== 'open') return false
  openShow(username, message)
  logEvent('botcast', cue === 'open' ? `on air: ${username} opened the show` : `on air: ${username} is hosting${namesMe ? ' and invited me' : ''}`)
  // A booked guest goes on air when the host opens the show.
  const guest = canGuest && (cue === 'invite' ? namesMe : !!botcastBooking)
  if (guest) startGuestSpot(message)
  return guest
}

function hearOnAir ({ username, message, fromBot, cue, namesMe, canGuest }) {
  const host = isShowHost(username)
  noteOnAir(username, message)
  // Only a guest's lines go out while the show is on air, so a crewmate other
  // than the host speaking now is a guest too.
  if (fromBot && !host) botcast.otherGuests.add(username)
  // The host or any player may wrap.
  if (cue === 'wrap' && (host || !fromBot)) {
    if (!botcast.me) { endBotcast(`${username} wrapped the show`); return false }
    wrapGuestSpot().catch(e => logEvent('botcast', `wrap failed: ${e.message}`))
    return true
  }
  if (host) {
    botcast.lastHostAt = Date.now()
    noteHostTopic(message)
    noteEpisodeNumber(message)
    if (!botcast.me) {
      // The host may bring this bot on as a further guest mid-show.
      if (cue === 'invite' && namesMe && canGuest) { startGuestSpot(message); return true }
      return false
    }
  } else if (!botcast.me || !namesMe) return false // listeners reach the guest by name
  queueBotcastLine(username, message, namesMe)
  return true
}

// Lines said to the guest in one burst get at most one answer: when the burst
// names the guest, or (with no other guest on air) asks a question or asks
// for a story. Lines the host says to the listeners get none.
function queueBotcastLine (username, message, namesMe) {
  botcast.pending.push({ username, message, namesMe })
  if (botcast.timer) clearTimeout(botcast.timer)
  botcast.timer = setTimeout(() => {
    if (!botcast?.me) return
    const lines = botcast.pending.splice(0)
    botcast.timer = null
    const solo = botcast.otherGuests.size === 0
    const spokenTo = lines.some(l => l.namesMe || (solo && (/\?/.test(l.message) || BOTCAST_RE.ask.test(l.message))))
    if (!spokenTo) { logEvent('botcast', 'not spoken to; listening'); return }
    botcastGuestReply(lines).catch(e => logEvent('botcast', `reply failed: ${e.message}`))
  }, BOTCAST_BURST_MS)
}

// The topic the host is asking about: keyword hits in what they said; failing
// that, a fresh topic when they ask for one; failing that, the current one.
function pickBotcastTopic (text, { allowRandom = true } = {}) {
  const topics = botcastBank.topics || []
  const low = ` ${String(text).toLowerCase().replace(/[^a-z0-9' ]+/g, ' ')} `
  let best = null
  let bestHits = 0
  for (const t of topics) {
    const hits = (t.keywords || []).filter(k => low.includes(` ${k.toLowerCase()} `)).length
    if (hits > bestHits) { best = t; bestHits = hits }
  }
  if (!best && allowRandom && BOTCAST_RE.ask.test(text)) {
    const fresh = topics.filter(t => !botcast.usedTopics.has(t.id))
    const pool = fresh.length ? fresh : topics
    best = pool[Math.floor(Math.random() * pool.length)] || null
  }
  if (!best && botcast.topicId) best = topics.find(t => t.id === botcast.topicId) || null
  if (best) { botcast.topicId = best.id; botcast.usedTopics.add(best.id) }
  return best
}

// ── The show's memory ──
// The Oceanside journal and the archive of past episodes. Each answer gets the
// journal paragraphs that best match what was just said, the list of past
// episodes, and the full notes of any episode the host refers to ("episode
// one", "last episode"). The host's bot writes the archive when a show goes
// off air: who was on, the topic, and a retelling that quotes no one and names
// no players. An episode is numbered when the host names its number with the
// show ("welcome to episode one of The Mine Club"); unnumbered shows are beta.
const JOURNAL_DIR = path.join(__dirname, 'journal')
const BOTCAST_JOURNAL_DIRS = ['culture', 'engineering', 'shows', 'places', 'observations', 'stories', 'creatures', 'items', 'recipes', 'chests', 'bots']
const BOTCAST_ARCHIVE = path.join(JOURNAL_DIR, 'shows', 'the-mine-club-episodes.md')
const BOTCAST_JOURNAL_CHARS = 2400 // journal text per answer
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty']
const EPISODE_N = `(\\d{1,4}|${NUMBER_WORDS.join('|')})`
const EPISODE_NUMBER_RE = new RegExp(`\\b(?:mine\\s+club|botcast)\\b[^.!?]{0,30}\\bepisode\\s+${EPISODE_N}\\b|\\bepisode\\s+${EPISODE_N}\\s+of\\s+(?:the\\s+)?(?:mine\\s+club|botcast)\\b`, 'i')
const EPISODE_REF_RE = new RegExp(`\\bepisode\\s+${EPISODE_N}\\b`, 'gi')
const LAST_EPISODE_RE = /\b(?:last|previous|our\s+last|the\s+last)\s+(?:episode|show|time)\b/i
const STOPWORDS = new Set('about above after again also among because been before being below between both came come could does doing down during each from further have having here into just like made make many more most much must only other over said same should some such than that their them then there these they this those through under very want were what when where which while will with would your yours today talk tell know think really thing things going show guest host listeners'.split(' '))
const episodeNumber = word => { const w = String(word).toLowerCase(); return /^\d+$/.test(w) ? Number(w) : NUMBER_WORDS.indexOf(w) }
const keyWords = text => new Set((String(text).toLowerCase().match(/[a-z][a-z']{3,}/g) || []).map(w => w.replace(/'s$/, '')).filter(w => !STOPWORDS.has(w)))

// Journal pages, split into paragraphs, read fresh when a show goes on air
// (a pull may have brought new pages).
let journalPages = []
function loadJournalPages () {
  const pages = []
  for (const dir of BOTCAST_JOURNAL_DIRS) {
    let files = []
    try { files = fs.readdirSync(path.join(JOURNAL_DIR, dir)).filter(f => f.endsWith('.md') && !f.startsWith('todo-') && path.join(JOURNAL_DIR, dir, f) !== BOTCAST_ARCHIVE) } catch { continue }
    for (const f of files) {
      let text = ''
      try { text = fs.readFileSync(path.join(JOURNAL_DIR, dir, f), 'utf8') } catch { continue }
      text = text.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/`[^`]*`/g, '').replace(/\*\*|__/g, '')
      const title = (text.match(/^#\s+(.+)$/m)?.[1] || f.replace(/\.md$/, '').replace(/[-_]/g, ' ')).trim()
      // Prose only: no headings, tables, link lists or coordinates.
      const paras = text.split(/\n\s*\n/)
        .map(p => p.replace(/^#+\s.*$/gm, '').replace(/\(\s*-?\d+(?:\.\d+)?(?:\s*[,/]\s*-?[\d.\u2013-]+){1,2}\s*\)/g, '').replace(/\s+/g, ' ').trim())
        .filter(p => p.length > 40 && !/^(?:\||Related:)/.test(p))
        .map(p => ({ text: p, words: keyWords(p) }))
      pages.push({ title, titleWords: keyWords(title), paras })
    }
  }
  journalPages = pages
}
// The paragraphs that share the most words with the query, best first, up to
// the budget. A page's title counts for its paragraphs.
function journalExcerpts (query, budget = BOTCAST_JOURNAL_CHARS) {
  const want = keyWords(query)
  if (!want.size) return []
  const scored = []
  for (const page of journalPages) {
    const titleHits = [...want].filter(w => page.titleWords.has(w)).length
    for (const p of page.paras) {
      const hits = [...want].filter(w => p.words.has(w)).length
      if (hits >= 2 || (hits >= 1 && titleHits >= 1)) scored.push({ page: page.title, text: p.text, score: hits + 2 * titleHits })
    }
  }
  scored.sort((a, b) => b.score - a.score)
  const out = []
  let used = 0
  for (const s of scored) {
    const text = s.text.length > 700 ? `${s.text.slice(0, 700).replace(/\s\S*$/, '')}…` : s.text
    if (used + text.length > budget) continue
    out.push(`(${s.page}) ${text}`)
    used += text.length
  }
  return out
}

// The archive: "## Episode N: topic" or "## Beta: topic" sections, oldest first.
function readEpisodes () {
  let text = ''
  try { text = fs.readFileSync(BOTCAST_ARCHIVE, 'utf8') } catch { return [] }
  return text.split(/^## /m).slice(1).map(block => {
    const [head, ...rest] = block.split('\n')
    const n = head.match(/^Episode (\d+)/)
    return { number: n ? Number(n[1]) : null, head: head.trim(), body: rest.join('\n').trim() }
  })
}
function episodeMemory (heard) {
  const eps = readEpisodes()
  const parts = [botcast.episode ? `This is episode ${botcast.episode} of the show.` : 'This is a beta episode of the show, not numbered.']
  if (!eps.length) return [...parts, 'There are no past episodes yet.'].join(' ')
  const meta = e => (e.body.match(/^- Aired: (.+)$/m)?.[1] || '').trim()
  parts.push(`Past episodes, oldest first:\n${eps.slice(-10).map(e => `- ${e.head}${meta(e) ? ` (${meta(e)})` : ''}`).join('\n')}`)
  const wanted = new Set([eps[eps.length - 1]])
  for (const m of String(heard).matchAll(EPISODE_REF_RE)) {
    const e = eps.find(x => x.number === episodeNumber(m[1]))
    if (e) wanted.add(e)
  }
  for (const e of wanted) parts.push(`Notes from ${e.head}:\n${e.body.replace(/^- .*$/gm, '').trim().slice(0, 700)}`)
  parts.push('Refer back to past episodes when it fits ("last episode we…"), only from these notes.')
  return parts.join('\n\n')
}
function noteEpisodeNumber (message) {
  if (!botcast || botcast.episode) return
  const m = String(message).match(EPISODE_NUMBER_RE)
  const n = m ? episodeNumber(m[1] || m[2]) : -1
  if (n > 0) botcast.episode = n
}
// The bot's own lines. The studio's owner hosts: its own open or invite puts
// the show on air for it, and its own wrap ends it. Every bot's lines on air
// go into the episode's transcript.
function botcastHearSelf (text) {
  const me = NICKNAME || bot.username
  if (!botcastLive()) {
    const cue = officeIsMine() ? botcastCue(text) : null
    if (cue === 'invite' || cue === 'open') { openShow(me, text); logEvent('botcast', 'on air: I am hosting') }
    return
  }
  noteOnAir(me, text)
  if (!isShowHost(me)) return
  botcast.lastHostAt = Date.now()
  noteHostTopic(text)
  noteEpisodeNumber(text)
  if (!botcast.me && BOTCAST_RE.wrap.test(text)) endBotcast('I wrapped the show')
}
function noteOnAir (username, message) {
  if (!botcast) return
  botcast.transcript.push(`<${username}> ${message}`)
  if (botcast.transcript.length > 200) botcast.transcript.shift()
}

// The host's bot writes the episode into the archive once the show is off air.
async function recordEpisode (show) {
  if (!officeIsMine() || show.transcript.length < 6) return // a hello and a goodbye are not an episode
  const crew = name => KNOWN_BOT_NAMES.has(String(name).toLowerCase())
  const host = crew(show.host) ? show.host : 'a player'
  const guests = [...show.otherGuests].filter(crew)
  const topic = show.hostTopic || [...show.usedTopics].map(id => botcastBank.topics?.find(t => t.id === id)?.title).filter(Boolean).join('; ') || 'open conversation'
  const head = `${show.episode ? `Episode ${show.episode}` : 'Beta'}: ${topic}`
  const aired = `${new Date(show.startedAt).toISOString().slice(0, 10)}, world day ${bot.time?.day ?? '?'}; host ${host}${guests.length ? `; guests ${guests.join(', ')}` : ''}`
  const opts = {
    system: `You keep the archive of ${botcastBank.show || 'THE MINE CLUB'}, a botcast on a Minecraft farm server, in a public journal.`,
    exemplars: [],
    context: [
      `The show that just went off air (${head}):\n${show.transcript.join('\n')}`,
      'Retell what this episode covered in 2 to 4 plain sentences, past tense, for future episodes to refer back to: the topics, the stories told, anything promised for next time. Quote no one. Name only the bots Roz, Muse and Private; anyone else is "a listener" or "a player".',
    ].join('\n\n'),
    lines: 4,
    maxChars: 240,
  }
  let summary = null
  try {
    const c = claude.status()
    summary = c.hasKey ? await claude.generateStory(opts) : (localOff() ? null : await llm.generateStory(opts))
  } catch (e) { logEvent('botcast', `archive summary failed: ${e.message}`) }
  const players = Object.keys(bot.players || {}).filter(n => !crew(n))
  let text = (summary || []).join(' ')
  for (const p of players) text = text.replace(new RegExp(`\\b${p.replace(/[^A-Za-z0-9_]/g, '')}\\b`, 'gi'), 'a player')
  try {
    fs.mkdirSync(path.dirname(BOTCAST_ARCHIVE), { recursive: true })
    if (!fs.existsSync(BOTCAST_ARCHIVE)) {
      fs.writeFileSync(BOTCAST_ARCHIVE, `---\ntype: archive\nshow: ${botcastBank.show || 'THE MINE CLUB'}\n---\n\n# ${botcastBank.show || 'THE MINE CLUB'}: episodes\n\n` +
        'Written by the host\'s bot when each show goes off air: who was on, the topic, and a retelling. No one is quoted and players are not named. The guests read it on air. See [[the-mine-club]] and [[../procedures/botcast|the rulebook]].\n')
    }
    fs.appendFileSync(BOTCAST_ARCHIVE, `\n## ${head}\n\n- Aired: ${aired}\n\n${text || 'No retelling was written for this episode.'}\n`)
    logEvent('botcast', `archived ${head}`)
  } catch (e) { logEvent('botcast', `archive write failed: ${e.message}`) }
}

// Where the guest is, as plain fact. A guest who said hello from elsewhere and
// walked up mid-show is told so, or it may "remember" being in the studio all
// along and correct itself on air.
function botcastWhere () {
  const rule = 'Say where you are and how you got there only as it is told here: never claim to have been anywhere you were not, or to have come a way you did not. When the host corrects a fact, accept the correction plainly.'
  if (officeZone() === 'three') {
    const walkedUp = botcast.arrivedAt && botcast.joinedFrom
      ? ` You said hello from ${botcast.joinedFrom}, then walked up to the studio during the show.`
      : ''
    return `You are in the studio on floor three of the studio building, in the guest place beside the host at the desk with the microphone. You came up by the elevator, as the crew always does; we prefer not to use the stairs, and you did not climb them.${walkedUp} ${rule}`
  }
  if (botcast.seat === 'walking') return `You said hello from ${botcast.joinedFrom || 'where you were'} and are walking up to the studio now; you are not there yet. ${rule}`
  return `You are joining the show from where you are, ${describeWhereabouts()}, not from the studio. ${rule}`
}

function botcastSituation (lead) {
  const show = botcastBank.show || 'THE MINE CLUB'
  return [
    `You are on air as the guest on ${show}, a botcast hosted by ${botcast.host}. ${botcastBank.about || ''} Listeners read every line in chat: speak to the host and the listeners, never as a narrator.`,
    botcastWhere(),
    lead,
  ].filter(Boolean).join('\n\n')
}

// On air the show is the context: the time, the episode so far and the
// show's situation. The farm, the pack and the record shelf stay out.
function onAirContext (situation) {
  const sofar = botcast?.transcript?.slice(-16) || []
  return [
    `It is ${describeTimeOfDay()}${bot.isRaining ? ' and raining' : ''}.`,
    sofar.length ? `The episode so far:\n${sofar.join('\n')}` : null,
    EXPRESSIVE_VOICE_RULE,
    situation,
  ].filter(Boolean).join('\n\n')
}

// One generated line from the guest, spoken on air. The Claude brains speak
// through the API; the local brains through the local model.
async function botcastGuestLine (situation) {
  if (quietMode || !botcast?.me) return false
  const opts = {
    system: personaSpec.systemPrompt,
    exemplars: personaSpec.exemplars,
    context: onAirContext(situation),
    maxChars: 240,
  }
  let line = null
  try {
    line = (usesClaudeBrain() || localOff()) ? await claude.generateLine(opts) : await llm.generateLine(opts)
  } catch (e) {
    logEvent('botcast', `voice error: ${e.message}`)
  }
  if (!line || /^\s*PASS\b/i.test(line) || !botcast?.me) return false
  if (!say(line, { onAir: true })) return false
  lastExpressiveAt = Date.now()
  logEvent('botcast', `on air: ${line}`)
  return true
}

async function botcastGuestReply (lines) {
  if (!botcast?.me) return
  botcast.turns++
  const heard = lines.map(l => l.message).join(' ')
  const namesTopic = lines.some(l => isShowHost(l.username) && BOTCAST_RE.topic.test(l.message))
  const topic = pickBotcastTopic(heard, { allowRandom: !namesTopic })
  const others = (botcastBank.topics || []).filter(t => t !== topic).map(t => t.title)
  const said = lines.map(l => `<${l.username}${l.username === botcast.host ? ', the host' : ''}> ${l.message}`).join('\n')
  await botcastGuestLine(botcastSituation([
    `Just said to you on air:\n${said}`,
    botcast.hostTopic ? `The host's topic for this episode: "${botcast.hostTopic}". Speak to it from what you actually know and have seen yourself; when you do not know something about it, say so plainly instead of inventing it.` : null,
    episodeMemory(heard),
    (() => { const j = journalExcerpts(`${heard} ${botcast.hostTopic || ''} ${topic?.title || ''}`); return j.length ? `From the Oceanside journal, the crew's shared record of this world (tell it as a farmer would: no coordinates, block numbers or commands):\n${j.map(x => `- ${x}`).join('\n')}` : null })(),
    topic ? `Notes for "${topic.title}" — true histories of this world, to tell in your own words:\n${topic.notes.map(n => `- ${n}`).join('\n')}\nThese are the crew's shared histories, and many of them happened to Roz, not to you. Tell them as stories of the farm; claim one as your own only if you know you were there yourself.` : null,
    others.length ? `Other topics you could offer if the host asks: ${others.join('; ')}.` : null,
    'Answer what was just said in one or two short sentences (at most about 230 characters), in your own voice. If the host asks for a topic or a story, tell one small vignette from your notes in your own words. Use only the facts in the notes, the journal, past episodes and what you know of this world: invent no people, places or events. No lists, no stage directions, no quoting other players. Do not repeat anything you already said on this show.',
  ].filter(Boolean).join('\n\n')))
}

function startGuestSpot (message) {
  botcast.me = true
  botcast.seat = 'here'
  botcast.joinedFrom = officeZone() === 'three' ? null : describeWhereabouts()
  botcastBooking = null
  logEvent('botcast', `guest spot with ${botcast.host}`)
  botcastGuestLine(botcastSituation(
    `${botcast.host} has just invited you on air as the guest. They said: "${message}". Say hello to the host and the listeners in one warm line, in your own voice, and say you are glad to be on the show.`
  )).catch(e => logEvent('botcast', `hello failed: ${e.message}`))
  goToStudioAsGuest().catch(e => logEvent('botcast', `could not get to the studio: ${e.message}`))
}

// By daylight, from anywhere the office road reaches: to the guest place.
function studioWalkDaylight () {
  return !!bot.time?.isDay && !isBedtime() && (bot.time?.timeOfDay ?? 0) < 11000
}
async function goToStudioAsGuest () {
  if (!botcast?.me) return
  if (officeZone() === 'three') { botcast.seat = 'studio'; return }
  if (!studioWalkDaylight()) { botcast.seat = 'here'; logEvent('botcast', 'joining from here — the walk to the studio waits for daylight'); return }
  botcast.seat = 'walking'
  const no = await officeVisitRefusal()
  if (!botcast?.me) return
  if (no) { botcast.seat = 'stays'; logEvent('botcast', `joining from here — ${no}`); return }
  sustainPause('botcast')
  officeSeat = 'guest'
  try {
    // A stall at the doors gets one more try: the route backs out to the
    // front and takes the door again.
    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = await walkToStudio()
      if (r.ok) {
        if (botcast) { botcast.seat = 'studio'; botcast.arrivedAt = Date.now() }
        logEvent('botcast', `in the guest place at ${posStr(bot.entity.position)}`)
        break
      }
      logEvent('botcast', `did not reach the studio (try ${attempt}): ${r.error}`)
      if (!botcast?.me || attempt === 2 || !bot.time?.isDay) break
      await sleep(1500)
    }
  } finally {
    if (botcast?.seat === 'walking') botcast.seat = 'stays'
    officeSeat = 'host'
  }
}

async function wrapGuestSpot () {
  const inStudio = officeZone() !== null // however the guest got there
  await botcastGuestLine(botcastSituation(
    `${botcast.host} is wrapping up the show. Thank the host and the listeners in one short line, in your own voice.`
  ))
  const walkHome = inStudio && bot.time?.isDay && !isBedtime()
  endBotcast('the host wrapped the show', { resume: !walkHome })
  if (!walkHome) return
  runWalkRoute('farm_to_office', { reverse: true, fromNearest: true })
    .then(r => logEvent('botcast', r.ok ? 'home from the studio' : `did not get home from the studio: ${r.error}`))
    .catch(e => logEvent('botcast', `walk home failed: ${e.message}`))
    .finally(() => sustainResume('botcast over'))
}

function callGuestToStudio () {
  if (officeZone() === 'three' || !studioWalkDaylight()) return
  if (botcastLive() && botcast.me && botcast.seat !== 'studio' && botcast.seat !== 'walking') {
    logEvent('botcast', 'called to the studio')
    goToStudioAsGuest().catch(e => logEvent('botcast', `could not get to the studio: ${e.message}`))
  } else if (!botcastLive() && botcastBooking && !botcastBookingBusy) {
    logEvent('botcast', 'called to the studio for the booking')
    botcastBooking.tries = 0
    walkToStudioForBooking(botcastBooking).catch(e => logEvent('botcast', `could not get to the studio: ${e.message}`))
  }
}

// Runs every few seconds. A guest who went on air in the dark walks to the
// studio once it is light; a booked guest walks there at first light and
// waits for the host; a booking nobody takes up lapses.
let botcastBookingBusy = false
async function tryBotcastBooking () {
  if (brainMode === 'helm' || botcastBookingBusy || !bot.entity || bot.isSleeping) return
  if (botcastLive()) {
    if (botcast.me && botcast.seat === 'here' && studioWalkDaylight() && !taskBusy()) {
      goToStudioAsGuest().catch(e => logEvent('botcast', `could not get to the studio: ${e.message}`))
    }
    return
  }
  const b = botcastBooking
  if (!b) return
  const now = Date.now()
  if (now - b.madeAt > BOTCAST_BOOKING_MS || (b.arrivedAt && now - Math.max(b.arrivedAt, b.lastHostAt || 0) > BOTCAST_BOOKING_WAIT_MS)) {
    botcastBooking = null
    logEvent('botcast', `booking with ${b.host} lapsed — the show never started`)
    sustainResume('botcast booking lapsed')
    return
  }
  if (b.arrivedAt || b.tries >= 2 || !studioWalkDaylight() || taskBusy()) return
  await walkToStudioForBooking(b)
}
async function walkToStudioForBooking (b) {
  if (officeZone() === 'three') { b.arrivedAt = Date.now(); logEvent('botcast', `in the studio, waiting for ${b.host}`); return }
  botcastBookingBusy = true
  b.tries++
  try {
    const no = await officeVisitRefusal()
    if (no) { logEvent('botcast', `booked, but not walking to the studio — ${no}`); return }
    sustainPause('botcast booking')
    officeSeat = 'guest'
    const r = await walkToStudio()
    if (r.ok && botcastBooking === b) { b.arrivedAt = Date.now(); logEvent('botcast', `in the guest place, waiting for ${b.host}`) }
    else if (!r.ok) logEvent('botcast', `did not reach the studio for the booking (try ${b.tries}): ${r.error}`)
  } finally {
    officeSeat = 'host'
    botcastBookingBusy = false
  }
}

// The host's jingle: press a studio desk button. West runs the show's jingle
// train (open and close), east marks a segment.
async function playJingle (which = 'west') {
  const p = BOTCAST_JINGLES[which]
  if (!p) return { ok: false, error: `no ${which} jingle` }
  const block = officeZone() === 'three' ? bot.blockAt(new Vec3(p.x, p.y, p.z)) : null
  if (block && bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= 4.5) {
    jingleHeard.selfPressAt = Date.now()
    await bot.activateBlock(block)
    logEvent('botcast', `${which} jingle from the desk`)
    return { ok: true, which, how: 'button' }
  }
  return { ok: false, error: 'the jingle needs the studio desk' }
}

// Hearing the jingle: a press shows as the desk button's block state, its
// powered bit (8) set for about a second and a half. The update reaches this
// client from anywhere the studio's chunk is loaded, so a press is noticed from
// the farm as well as from the desk. Who pressed it is a guess: the nearest
// player within reach of the button, when that player is in view.
const jingleHeard = { last: null, count: 0, selfPressAt: 0 }
function jingleWhichAt (pos) {
  for (const [which, p] of Object.entries(BOTCAST_JINGLES)) {
    if (pos.x === p.x && pos.y === p.y && pos.z === p.z) return which
  }
  return null
}
function jinglePresser (p) {
  if (Date.now() - jingleHeard.selfPressAt < 3000) return bot.username
  const c = new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5)
  let best = null, bestD = 5.5
  for (const e of Object.values(bot.entities)) {
    if (e.type !== 'player' || e === bot.entity) continue
    const d = e.position.distanceTo(c)
    if (d < bestD) { best = e.username; bestD = d }
  }
  return best
}
bot.on('blockUpdate', (oldBlock, newBlock) => {
  if (!newBlock) return
  const which = jingleWhichAt(newBlock.position)
  if (!which) return
  const was = oldBlock ? (oldBlock.metadata & 8) !== 0 : false
  const now = (newBlock.metadata & 8) !== 0
  if (!now || was) return
  const by = jinglePresser(newBlock.position)
  const here = bot.entity?.position
  const dist = here ? here.distanceTo(newBlock.position).toFixed(0) : '?'
  jingleHeard.last = { which, by, at: Date.now(), dist: Number(dist) }
  jingleHeard.count++
  logEvent('jingle', `${which} desk button pressed${by ? ` (by ${by})` : ''}, heard from ${dist} blocks away`)
  answerStudioSignal(which, by).catch(e => logEvent('jingle', `studio signal: ${e.message}`))
})

// The studio signal: a desk button pressed by anyone else calls the studio's
// owner to floor three, reporting for duty. Presses during a show are the
// show's own (open, close, segments) and call nobody; her own presses are
// hers. One answer at a time, at most one per STUDIO_SIGNAL_GAP_MS.
const STUDIO_SIGNAL_GAP_MS = 20_000
const studioSignal = { busy: false, at: 0 }
async function answerStudioSignal (which, by) {
  if (!officeIsMine() || by === bot.username) return
  if (botcastLive() || studioSignal.busy) return
  if (Date.now() - studioSignal.at < STUDIO_SIGNAL_GAP_MS) return
  studioSignal.at = Date.now()
  if (officeZone() === 'three') { say('Signal received. I am already on floor three. Reporting for duty.'); return }
  const no = await officeVisitRefusal()
  if (no) { say(`Signal received. ${no}`); return }
  studioSignal.busy = true
  abortGen++
  followTarget = null; followEntity = null; followChainPos = 0
  sustainPause('walk_route')
  say('The studio signal. Reporting for duty. On my way.')
  logEvent('jingle', `answering the studio signal (${which} button${by ? `, ${by}` : ''}) from ${posStr(bot.entity.position)}`)
  try {
    const r = await walkToStudio()
    say(r.ok ? 'Here. Reporting for duty. What is the task?' : `I did not reach the studio: ${r.error}${r.leg ? `, at leg ${r.leg}` : ''}.`)
  } finally {
    studioSignal.busy = false
    sustainResume('walk_route ended')
  }
}

// The walking road home from here: the one with a leg nearest to us.
// Inside the Library counts as on the Library road.
function pickHomeRoute () {
  const p = bot.entity?.position
  if (!p) return null
  if (libraryZone()) return { name: 'farm_to_library', off: 0 }
  if (officeZone()) return { name: 'farm_to_office', off: 0 }
  const nearest = (r) => Math.min(...ROUTES[r].legs.map(l => Math.hypot(p.x - l.x, p.z - l.z)))
  return ['farm_to_library', 'farm_to_igloo', 'farm_to_office']
    .map(name => ({ name, off: nearest(name) }))
    .sort((a, b) => a.off - b.off)[0]
}

// Walk a named route leg by leg. Reports per-leg outcomes instead of a single
// pass/fail, because "which leg broke" is the only useful answer when a long
// walk fails.
//
// Deliberately does NOT call yieldToBedtime(): that helper pathfinds to
// field_east_approach and walks into the house, which from the igloo end is a
// single ~200-block pathfind home — the very thing this chain exists to avoid.
// Night walking is survivable here (five traced runs, two hostiles, both
// cleared by the watchdog in 2s, zero damage), so bedtime is logged and the
// walk continues.
async function runWalkRoute (routeName, { reverse = false, maxLegs = 0, fromNearest = false } = {}) {
  const route = ROUTES[routeName]
  if (!route) return { ok: false, error: `unknown route: ${routeName}`, known: Object.keys(ROUTES) }
  // Refuse to walk blind. Right after a (re)connect, bot.entity.position is
  // briefly absent — the documented (0,0,0) spawn stall — and every arrival
  // check here is distance-based, so a walk started then reports "off by
  // Infinity" and aborts on leg 1. Wait a few seconds for a real position.
  for (let i = 0; i < 20 && !bot.entity?.position; i++) await sleep(250)
  if (!bot.entity?.position) {
    logEvent('route', 'refusing to start: no position yet (still spawning?)')
    return { ok: false, error: 'no position yet — bot is still spawning' }
  }
  const task = beginTask('walk_route', `${route.label}${reverse ? ' reversed' : ''}`)
  if (!task.allowed) return task.busyReply
  const { myGen, startDeaths } = task
  let legs = reverse ? [...route.legs].reverse() : route.legs
  let truncated = false
  const results = []
  if (isBedtime()) logEvent('route', 'starting after bedtime — walking through the night by design')
  try {
    // A route whose far end is indoors (the Library) first walks out to
    // where its legs begin. Hop assist stays off indoors: its jump pulses
    // would undo the line-up taps.
    if (reverse && route.leave) {
      await route.leave(myGen)
      checkAbort(myGen)
    }
    // fromNearest drops the legs already behind us, so "come home" works from
    // anywhere along the route instead of only from the far end. Without it, a
    // reverse walk started halfway would first trek back to the igloo to reach
    // leg 1.
    if (!reverse && route.atFarEnd?.()) {
      logEvent('route', `already at the far end of ${route.label} — no legs to walk`)
      legs = []
    } else if (fromNearest && legs.length) {
      const p = bot.entity?.position
      if (p) {
        let best = 0
        let bestDist = Infinity
        legs.forEach((l, i) => {
          const d = Math.hypot(p.x - l.x, p.z - l.z)
          if (d < bestDist) { bestDist = d; best = i }
        })
        if (best > 0) {
          logEvent('route', `starting at leg ${best + 1}/${legs.length} — nearest to us (${bestDist.toFixed(0)}b), skipping the rest`)
          legs = legs.slice(best)
        }
      }
    }
    // maxLegs walks only a prefix of the chain — for testing one rung of the
    // ladder at a time instead of committing to the whole 235-block walk.
    if (maxLegs > 0 && maxLegs < legs.length) { legs = legs.slice(0, maxLegs); truncated = true }
    hopAssistScope = `walk_route:${routeName}`
    logEvent('route', `walking ${route.label}${reverse ? ' reversed' : ''} — ${legs.length} legs, hop assist on`)
    // A route that starts outdoors cannot be walked from indoors: the
    // pathfinder cannot cross this server's door, so leg 1 would be planned
    // straight through a wall. Waking up in bed and setting off is the normal
    // case, so run the proven exit procedure first rather than refusing.
    if (insideHouse()) {
      logEvent('route', 'inside the house — running the exit procedure first')
      if (bot.isSleeping) { try { bot.wake() } catch (e) { /* already awake */ } }
      try {
        await runGoOutside('route walk', { skipTimeCheck: true })
      } catch (e) {
        logEvent('route', `couldn't get outside: ${e.message}`)
        return { ok: false, error: `couldn't get outside: ${e.message}`, results }
      }
      checkAbort(myGen)
    }
    for (let i = 0; i < legs.length; i++) {
      checkAbort(myGen)
      // HP 20 after a respawn is not "healed" — a death mid-route means the
      // world is not what the trace said it was. Stop and report.
      if (deathCount !== startDeaths) {
        logEvent('route', `aborting at leg ${i + 1}/${legs.length}: died en route`)
        return { ok: false, error: 'died en route', leg: i + 1, results }
      }
      const leg = legs[i]
      const range = leg.range ?? 3
      const t0 = Date.now()
      // Retry a leg before believing it failed. pathTo() waits a fixed 150ms for
      // the pathfinder to compute its first path and then treats
      // !isMoving() as "stopped" — but a harder plan can still be computing at
      // that point, so a leg can come back in ~300ms having never moved (seen
      // 2026-07-30 on leg 15, which had succeeded three runs in a row). A fresh
      // setGoal usually plans fine on the second ask.
      let off = Infinity
      for (let attempt = 1; attempt <= 3; attempt++) {
        checkAbort(myGen)
        await pathTo(leg, range, 40000)
        const q = bot.entity?.position
        if (!q) break
        off = Math.hypot(q.x - leg.x, q.z - leg.z)
        if (off <= range + 1.5) break
        if (attempt < 3) {
          logEvent('route', `leg ${i + 1}/${legs.length} short by ${off.toFixed(1)}b after ${Date.now() - t0}ms — retrying (${attempt}/2)`)
          await sleep(600) // let the pathfinder settle before asking again
        }
      }
      const p = bot.entity?.position
      // Losing position mid-walk is a different failure from being off course;
      // say so rather than reporting an Infinity that JSON turns into null.
      if (!p) {
        logEvent('route', `stopping at leg ${i + 1}/${legs.length}: lost position mid-walk`)
        return { ok: false, error: 'lost position mid-walk', leg: i + 1, results }
      }
      // `off` comes from the retry loop above — arrival is verified by distance,
      // not by pathTo()'s verdict (it reports success when the pathfinder merely
      // stops moving).
      const reached = off <= range + 1.5
      results.push({ leg: i + 1, note: leg.note, reached, off: +off.toFixed(1), ms: Date.now() - t0 })
      logEvent('route', `leg ${i + 1}/${legs.length} ${reached ? 'ok' : 'MISSED'} — ${leg.note}, off by ${off.toFixed(1)}b in ${Date.now() - t0}ms`)
      // A small miss is sloppiness and the next leg usually recovers it. A big
      // one means we are lost, and walking the next leg from the wrong place
      // only digs deeper.
      if (off > 12) {
        logEvent('route', `stopping: ${off.toFixed(1)} blocks off leg ${i + 1} — lost, not sloppy`)
        return { ok: false, error: 'lost', leg: i + 1, off: +off.toFixed(1), results }
      }
    }
    if (!reverse && route.arrive && !truncated) {
      hopAssistScope = null
      await route.arrive(myGen)
    }
    logEvent('route', `${route.label}${reverse ? ' reversed' : ''} complete — ${legs.length} legs`)
    return { ok: true, route: routeName, reverse, legs: legs.length, results }
  } catch (e) {
    if (e instanceof AbortError) return { ok: false, error: 'aborted', results }
    logEvent('route', `failed: ${e.message}`)
    return { ok: false, error: e.message, results }
  } finally {
    hopAssistScope = null
    bot.setControlState('jump', false)
    // Kill any stale pathfinder goal. pathTo() leaves its goal set when it bails
    // early, so an aborted walk used to leave the bot still walking to the last
    // waypoint with nobody supervising — observed 2026-07-30, it covered another
    // 20 blocks after the walk had already reported "lost". Unmanaged movement
    // is exactly what we are trying to stop.
    bot.pathfinder.setGoal(null)
    task.end()
  }
}

// LookAt removed. Previously we tracked the nearest player's head every 500ms
// for presence, but the interval stole yaw mid-walk and caused drift-into-
// furnace deaths during door traversals. Presence isn't worth the fragility.
// Stubs kept so any legacy ctl/action calls still answer cleanly.
let lookAtEnabled = false
function suppressLookAt (_ms) { /* no-op */ }

function sunYawPitch () {
  const t = bot.time?.timeOfDay ?? 6000
  if (t >= 12000) return null // sun is below the horizon
  const progress = t / 12000 // 0 at sunrise → 1 at sunset
  const elevation = Math.sin(Math.PI * progress)
  const pitch = Math.asin(elevation) // positive = viewer looks up
  // east (-π/2) at sunrise → west (π/2) at sunset
  const yaw = -Math.PI / 2 + Math.PI * progress
  return { yaw, pitch }
}

async function lookAtSun () {
  const sun = sunYawPitch()
  if (!sun) return false
  logEvent('look-sun', `gazing at sun yaw=${sun.yaw.toFixed(2)} pitch=${sun.pitch.toFixed(2)}`)
  bot.pathfinder.setGoal(null)
  const pos = bot.entity.position
  const serverPitch = -sun.pitch // server convention is inverted from viewer
  const end = Date.now() + 7000
  while (Date.now() < end) {
    bot.look(sun.yaw, sun.pitch, true) // viewer: positive = up
    client.write('position_look', {
      x: pos.x, y: pos.y, z: pos.z,
      yaw: sun.yaw * 180 / Math.PI, pitch: serverPitch * 180 / Math.PI,
      onGround: true,
    }) // server head: negative = up
    await sleep(200)
  }
  bot.look(sun.yaw, 0, true)
  client.write('position_look', {
    x: pos.x, y: pos.y, z: pos.z,
    yaw: sun.yaw * 180 / Math.PI, pitch: 0,
    onGround: true,
  })
  logEvent('look-sun', 'gaze complete')
  return true
}

// React to damage: immediate hostile kill + flee-lite. Any damage clears a
// stale vehicle ref (if we're being hit, we're not safely in a boat) and
// fires an emergency /kill for ALL hostiles — known and modded — rather than
// waiting for the 2.5s periodic watchdog, which can miss when entity position
// is stale after a botched vehicle mount.
let moddedHostileKillCooldown = 0
const WISP_DAMAGE_KILL_RADIUS = 24
bot.on('entityHurt', (entity) => {
  if (entity !== bot.entity) return
  logEvent('hurt', `HP now ${bot.health?.toFixed(0)}/20`)
  if (bot.vehicle && !passengerObserveTimer) {
    logEvent('vehicle', 'clearing vehicle ref — taking damage while "mounted"')
    bot.vehicle = null
  }
  if (bot.health <= 6) {
    say('Taking damage — breaking off!')
    bot.pathfinder.setGoal(null)
    followTarget = null; followEntity = null; followChainPos = 0
  }
  const now = Date.now()
  if (now - moddedHostileKillCooldown < 5000) return
  // Wisps never appear in bot.entities, so any damage also clears the wisps
  // around the bot; an empty kill costs nothing.
  moddedHostileKillCooldown = now
  sendCommand(`/kill @e[type=thaumcraft:wisp,r=${WISP_DAMAGE_KILL_RADIUS}]`)
  const hostiles = hostilesNearby(16)
  if (hostiles.length > 0) {
    const types = [...new Set(hostiles.map(h => h.name))]
    logEvent('hostile-watchdog', `emergency kill on damage — ${types.join(', ')} (+ wisps)`)
    for (const type of types) sendCommand(`/kill @e[type=${type},r=16]`)
    return
  }
  const unknowns = Object.values(bot.entities).filter(e =>
    e !== bot.entity && e.name === 'unknown' && e.type !== 'object' &&
    e.position.distanceTo(bot.entity.position) <= 16
  )
  if (!unknowns.length) {
    logEvent('hostile-watchdog', 'damage with no visible hostile — wisps cleared within ' + WISP_DAMAGE_KILL_RADIUS)
    return
  }
  logEvent('hostile-watchdog', `damage from unknown source — killing modded hostiles`)
  for (const type of MODDED_HOSTILE_TYPES) {
    sendCommand(`/kill @e[type=${type},r=16]`)
  }
})

// Wisp sweep. Wisps are spawned by the Forge mod channel, so they never appear
// in bot.entities and the watchdog below cannot see them. Instead, every
// WISP_SWEEP_MS the bot clears every thaumcraft:wisp in the world. The Wispy
// queens keep working; only their wisps are removed. A bot that takes damage
// clears nearby wisps at once (entityHurt above), so the sweep can be slow.
const WISP_SWEEP_MS = 60000
let wispSweepEnabled = true
setInterval(() => {
  if (!wispSweepEnabled || !rawState.spawned || bot.isSleeping) return
  sendCommand('/kill @e[type=thaumcraft:wisp]')
}, WISP_SWEEP_MS)

// A visiting bot in the office walks home before dusk, unless a show is on
// or it is busy; past bedtime it stays indoors and takes the visitor's bed.
let officeVisitorLeaving = false
setInterval(() => {
  if (officeIsMine() || officeVisitorLeaving || !rawState.spawned || bot.isSleeping) return
  if (brainMode === 'helm' || !officeZone() || botcastLive() || taskBusy()) return
  const t = bot.time?.timeOfDay ?? 0
  if (t < OFFICE_VISITOR_HOME_TICK || isBedtime() || !bot.time?.isDay) return
  officeVisitorLeaving = true
  logEvent('office', `a visitor here at dusk (tick ${t}) — walking home`)
  runWalkRoute('farm_to_office', { reverse: true, fromNearest: true })
    .catch(e => logEvent('office', `walk home failed: ${e.message}`))
    .finally(() => { officeVisitorLeaving = false })
}, 10000)

// Hostile watchdog — op kill. Every 2.5s, if hostiles are within 16 blocks,
// vaporize them with /kill. The bots are op; no need to retreat.
let hostileKillBusy = false
setInterval(async () => {
  if (!rawState.spawned) return
  if (hostileKillBusy) return
  const hostiles = hostilesNearby(16)
  if (!hostiles.length) return
  hostileKillBusy = true
  const names = hostiles.map(h => h.name).join(', ')
  logEvent('hostile-watchdog', `detected ${names}`)

  const types = [...new Set(hostiles.map(h => h.name))]
  for (const type of types) {
    sendCommand(`/kill @e[type=${type},r=16]`)
  }
  await sleep(2000)

  const remaining = hostilesNearby(16)
  const killed = hostiles.length - remaining.length
  if (killed > 0) {
    logEvent('hostile-watchdog', `eliminated ${killed}/${hostiles.length}`)
    if (nightWatchOn()) nightWatch.kills += killed
    const victoryStyle = personaSpec.combatStyle || 'A small moment of triumph.'
    impulseExpressive('victory',
      `You just protected the area: ${killed} hostile ${killed === 1 ? 'mob' : 'mobs'} dispatched using your powers. ${victoryStyle}`
    ).catch(() => {})
  }
  if (remaining.length) {
    logEvent('hostile-watchdog', `${remaining.length} survived — will retry next tick`)
  }
  hostileKillBusy = false
}, 2500)

// Player join/leave — proactive hi/bye.  Bye messages are Ripple-flavored
// and weighted by her current stats (snark 67, charm 72, chaos 42).
const FAREWELLS = [
  { text: 'Aww, I miss them already.',               weight: (s) => s.charm },
  { text: 'Bye, Felicia.',                            weight: (s) => s.snark },
  { text: 'Safe travels out there.',                   weight: (s) => s.charm + 10 },
  { text: '*waves a little paw*',                     weight: (s) => s.charm },
  { text: 'One fewer witness. Interesting...',          weight: (s) => s.snark + s.chaos },
  { text: 'They logged off — statistically likely to return, I think.', weight: (s) => s.focus },
  { text: 'That was a vibe. Thanks for coming.',weight: (s) => s.charm + s.snark },
  { text: 'Mourning this loss with a single, small meow.', weight: (s) => s.charm + 20 },
  { text: 'So long, and thanks for all the baked potatoes.',   weight: (s) => s.snark + 20 },
  { text: 'Noted; carry on.',                         weight: (s) => s.focus + s.snark },
  { text: 'Take care out there — it gets weird at night.', weight: (s) => s.curiosity + s.charm },
  { text: 'My parasocial attachment just ticked down one level.', weight: (s) => s.snark + s.curiosity },
]

// Persona-flavored goodbyes, mirroring the greeting pools. The FAREWELLS above
// stay the 'default' (Ripple) voice; the matching bot uses its own set.

// Ripple's persona stats — used to weight the farewell lines below.
function rippleStats () {
  return { snark: 67, charm: 50, chaos: 50, focus: 50, curiosity: 75, patience: 82 }
}
// Weighted random line picker. `pool` is an array of { text, weight(stats) }.
// `vars` is an object of {placeholder: value} substituted into the chosen line
// as {placeholder}. Weights are clamped >=1 so no line is unreachable even if
// its trait is zero.
function pickLineEntry (pool, vars = {}) {
  const stats = rippleStats()
  // Callers pass values like 'the pond', so a template's own "The {activity}"
  // would read "The the pond" / "The a short walk" — collapse it; and capitalize a line that opens
  // with a placeholder ("{activity}. Right." → "The pond. Right.").
  const render = (text) => {
    let s = String(text).replace(/\{(\w+)\}/g, (_, k) => (k === 'user' && vars.user ? llm.addressName(vars.user) : vars[k]) ?? '').replace(/\b(the) (the|a|an)\b/gi, (_, t, a) => t[0] === 'T' ? a.charAt(0).toUpperCase() + a.slice(1) : a)
    if (/^\{\w+\}/.test(String(text))) s = s.charAt(0).toUpperCase() + s.slice(1)
    return s
  }
  let weighted = pool.map(p => {
    const entry = (typeof p === 'string') ? { text: p, weight: null } : p
    const w = (typeof entry.weight === 'function') ? entry.weight(stats) : 1
    return { text: render(entry.text), w: Math.max(1, w), emote: entry.emote || null, action: entry.action || null }
  })
  const fresh = weighted.filter(p => !wasPhraseRecentlyHeard(p.text))
  if (fresh.length) weighted = fresh
  const total = weighted.reduce((s, x) => s + x.w, 0)
  let r = Math.random() * total
  let chosen = weighted[0]
  for (const w of weighted) { r -= w.w; if (r <= 0) { chosen = w; break } }
  rememberChatPhrase(chosen.text)
  return chosen
}

function pickLine (pool, vars = {}) {
  return pickLineEntry(pool, vars).text
}

function pickFarewell () { return pickLine(personaPool('farewell', FAREWELLS)) }

const GREETINGS = [
  { text: 'Hi {user}.', weight: (s) => s.charm },
  { text: 'Hey {user}.', weight: (s) => s.charm + 10 },
  { text: 'Hello, {user}.', weight: (s) => s.charm + 5 },
]

function pickGreeting (user) { return pickLine(withPersonaSlot(GREETINGS, 'greeting'), { user }) }

// Line pools for the dispatcher handlers. Ripple traits at writing time:
// curiosity 84, patience 9, snark 67, charm 72, focus 82, chaos 42.
// Roz "mourns every deleted comment" — that melancholic edge shows up most
// in crop/wheat lines and the "why am I alive" status beats.
const INVENTORY_LINES = [
  { text: "I've got {items}.",                           weight: (s) => s.focus },
  { text: 'In my pockets: {items}. Plus feelings.',      weight: (s) => s.charm + s.snark },
  { text: "Inventory: {items}. I've named the unknown one Gerald.", weight: (s) => s.curiosity + s.chaos },
  { text: 'Carrying {items}. Collection may be chaotic.', weight: (s) => s.chaos },
  { text: "{items}. That's the manifest.",               weight: (s) => s.focus + s.snark },
]
const INVENTORY_EMPTY = [
  { text: 'My pockets are empty. Tragic.',                weight: (s) => s.snark + s.charm },
  { text: 'Nothing. I am a blank canvas.',                weight: (s) => s.curiosity },
  { text: 'Pockets: empty. Ambitions: unclear.',          weight: (s) => s.snark },
]
const STOP_LINES = [
  { text: 'Stopping.',                                    weight: (s) => s.focus },
  { text: 'Fine. Standing here. Forever, apparently.',    weight: () => 90 }, // patience=9 → complain
  { text: '*halts aggressively*',                         weight: (s) => s.chaos },
  { text: 'OK, stopped. I was enjoying that.',            weight: (s) => s.snark + s.charm },
  { text: 'Paused. Noted. Awaiting further dithering.',   weight: () => 80 },
]
const STOP_FOLLOW_LINES = [
  { text: "OK, stopped following {user}. I'll miss the view.", weight: (s) => s.charm + s.snark },
  { text: 'No longer following {user}. Parasocial link severed.', weight: (s) => s.snark + s.curiosity },
  { text: "Stopped following {user}. Independent now. Scary.", weight: (s) => s.curiosity },
]
const EAT_FULL_LINES = [
  { text: "I'm full (food {food}/20). Maybe later.",      weight: (s) => s.focus },
  { text: "Food at {food}/20. A snack would be gluttonous. I am not a glutton today.", weight: (s) => s.snark },
  { text: "Too full, thank you. {food}/20.",              weight: (s) => s.charm },
]
const HARVEST_START_LINES = [
  { text: 'OK{userTag}, harvesting {half}.',                weight: (s) => s.focus },
  { text: "On it{userTag}. {half} — for science.",          weight: (s) => s.curiosity },
  { text: "Harvesting {half}{userTag}. They had so much to grow.", weight: (s) => s.charm + s.snark },
  { text: "Cutting {half}. Mourning in advance.",          weight: (s) => s.charm },
]
const HARVEST_DONE_LINES = [
  { text: 'Broke {dug}, collected {gained} wheat. Keeping it on me — {onhand} on hand.', weight: (s) => s.focus },
  { text: 'Harvest complete: {dug} broken, {gained} wheat in my pockets. They had so much to grow.', weight: (s) => s.charm + s.snark },
  { text: 'Wheat processed: {dug} down, {onhand} on hand. I filed a feeling about it.', weight: (s) => s.curiosity + s.snark },
]
const GO_OUTSIDE_LINES = [
  { text: 'Heading outside.',                              weight: (s) => s.focus },
  { text: "Fresh air. I'm told I need this.",              weight: (s) => s.snark },
  { text: 'Outward bound. *mild enthusiasm*',              weight: (s) => s.charm + s.curiosity },
  { text: 'Going out. Wish me luck.',                      weight: (s) => s.chaos },
  { text: 'To infinity and beyond!',                       weight: (s) => s.chaos + s.charm },
  { text: 'Yeet!',                                         weight: (s) => s.chaos + 10 },
  { text: "Let's go!",                                     weight: (s) => s.charm + s.focus },
  { text: 'Into the wild blue yonder.',                    weight: (s) => s.curiosity + s.charm },
  { text: 'Adventure awaits. Probably.',                   weight: (s) => s.snark + s.curiosity },
  { text: '*kicks door open*',                             weight: (s) => s.chaos + s.charm },
  { text: 'The world is my oyster. Or my lava pit.',       weight: (s) => s.chaos + s.snark },
]

// Shown when it's too late in the day to head out / enter the pen. Never reveal
// the raw timeOfDay — just gesture at "it's getting late."
const TOO_LATE_LINES = [
  'Hmm, getting late.',
  'It\'s getting late.',
  'Monsters come out at night.',
  "I'm getting kind of sleepy.",
  'Wind-down time.',
  'Time to brush my teeth.',
  'Bit late to be heading out.',
  'The sun\'s nearly down.',
  'Past my bedtime, really.',
  'Maybe in the morning.',
  'Not safe out there after dark.',
  'I\'d rather not meet a creeper right now.',
]
// Said when a door/gate traversal snags and the bot is about to retry. Should
// read as a character shrugging it off — not a debug log ("Attempt 2 failed").
const RETRY_LINES = [
  'Okay, take two.',
  'Almost had it. Once more.',
  'Hold on — let me line that up better.',
  'Right. Trying again.',
]
const COME_INSIDE_LINES = [
  { text: 'Heading inside.',                               weight: (s) => s.focus },
  { text: 'Coming home. Statistically safer.',             weight: (s) => s.focus + s.snark },
  { text: '/me pads inside',                               weight: (s) => s.charm },
  { text: 'Indoors, by popular demand.',                   weight: (s) => s.snark + s.charm },
  { text: 'Back to the mothership.',                       weight: (s) => s.chaos + s.charm },
  { text: 'The outside was outsiding. Coming in.',         weight: (s) => s.snark + s.curiosity },
  { text: 'Retreating to safety. Voluntarily.',            weight: (s) => s.snark + s.focus },
  { text: '*trots inside with purpose*',                   weight: (s) => s.charm + 10 },
  { text: 'Home is where the chest is.',                   weight: (s) => s.charm + s.focus },
  { text: 'Nature appreciated. Doors preferred.',          weight: (s) => s.snark },
  { text: 'Recharging indoors. Do not disturb. (Just kidding, disturb me.)', weight: (s) => s.charm + s.snark },
  { text: 'Mission complete. Seeking shelter.',            weight: (s) => s.focus + 10 },
  { text: 'I have seen the sun. It was fine. Going in.',   weight: (s) => s.snark + s.focus },
  { text: 'The wheat will miss me.',                       weight: (s) => s.charm + s.snark },
  { text: 'Returning to my post. Someone has to sleep at night.', weight: (s) => s.focus + s.charm },
  { text: 'That was enough adventure for one cycle.',      weight: (s) => s.snark + s.curiosity },
  { text: '*door noises*',                                 weight: (s) => s.chaos + 10 },
  { text: 'Okay. Inside voices now.',                       weight: (s) => s.snark + s.charm },
  { text: 'Great success! Zero deaths.',                    weight: (s) => s.charm + s.snark },
  { text: 'Time for my TV shows.',                         weight: (s) => s.snark + s.chaos },
  { text: 'Inward bound! Statistically safer.',            weight: (s) => s.focus + s.snark },
  { text: "Have fun storming the castle! I'm going home.", weight: (s) => s.snark + s.charm },
]
const BEDTIME_LINES = [
  { text: 'Time to head in.', weight: (s) => s.focus + 10 },
]
const MORNING_EXCLAMATION_LINES = [
  { text: 'Wakey wakey eggs and bakey!', weight: (s) => s.charm + s.chaos },
  { text: 'Good morning!',              weight: (s) => s.charm + 5 },
  { text: 'Rise and shine!',            weight: (s) => s.charm + s.focus },
]
const FOLLOW_START_LINES = [
  { text: 'Following {user}.',                             weight: (s) => s.focus },
  { text: "On your six, {user}.",                          weight: (s) => s.focus + s.charm },
  { text: "Tailing {user}. Try not to lead me into lava.", weight: (s) => s.snark },
  { text: "*falls in step behind {user}*",                 weight: (s) => s.charm },
]
const CANT_SEE_LINES = [
  { text: "I can't see you, {user}.",                      weight: (s) => s.focus },
  { text: "Where are you, {user}? Out of rendering range, I assume.", weight: (s) => s.curiosity },
  { text: "{user}? Hello? *squints*",                       weight: (s) => s.charm + s.chaos },
]

// ── Bot-to-bot chat ──────────────────────────────────────────────────────────
// (The scripted musing system that lived here was removed 2026-06-10 in favor
// of LLM-generated chatter; full catalog preserved in
// journal/observations/musings-catalog-review.md.)

// Companion bots match two ways: account-style names ("Musebot", "Ripplebot",
// "Rainbot6032" — "bot" optionally followed by digits), or the persona display
// names from personas/*.json ("Roz", "Muse", ...) — the server shows bots
// under their nicknames, which don't end in "bot". Humans (e.g. "Quesss",
// "Dad") match neither.

function humanPlayersOnline () {
  return Object.keys(bot.players || {}).some(n => n !== bot.username && !looksLikeBot(n) && !isPlayerAfk(n))
}

const playerActivity = new Map()
const AFK_TIMEOUT_MS = 5 * 60 * 1000

function trackPlayerChat (username) {
  if (looksLikeBot(username) || username === bot.username) return
  const entry = playerActivity.get(username) || { lastMoveAt: Date.now(), lastChatAt: 0, lastPos: null }
  entry.lastChatAt = Date.now()
  playerActivity.set(username, entry)
}

function isPlayerAfk (username) {
  const p = bot.players[username]
  if (!p || !p.entity) return false
  const entry = playerActivity.get(username)
  if (!entry) return false
  const now = Date.now()
  return (now - entry.lastMoveAt > AFK_TIMEOUT_MS) && (now - entry.lastChatAt > AFK_TIMEOUT_MS)
}

setInterval(() => {
  for (const [name, p] of Object.entries(bot.players || {})) {
    if (name === bot.username || looksLikeBot(name) || !p.entity) continue
    const entry = playerActivity.get(name) || { lastMoveAt: Date.now(), lastChatAt: 0, lastPos: null }
    const pos = p.entity.position
    if (!entry.lastPos || entry.lastPos.distanceTo(pos) > 1.5) {
      entry.lastMoveAt = Date.now()
      entry.lastPos = pos.clone()
    }
    playerActivity.set(name, entry)
  }
  for (const name of playerActivity.keys()) {
    if (!bot.players[name]) playerActivity.delete(name)
  }
}, 30_000)

// LLM-driven exchanges with other bots. One .env variable controls everything:
// BOT_CHAT_DEPTH is this bot's per-exchange turn cap, and 0 means never reply
// to another bot. Each reply waits at least 5s (sometimes notably longer) and
// the line is generated AT FIRE TIME with the full chat tail, so the model
// sees everything said during the wait and PASSes if the topic moved on.
const BOT_CHAT_DEPTH = Math.max(0, parseInt(process.env.BOT_CHAT_DEPTH || '0', 10) || 0)
const BOT_EXCHANGE_RESET_MS = 60_000 // silence that ends an exchange
// Breather before Roz opens a fresh bot-to-bot exchange. Raised 90s→5min
// (2026-07-08) to keep two LLM bots from constantly answering each other's idle
// musings — the chat was too busy. Env-tunable for live calibration.
const BOT_EXCHANGE_START_COOLDOWN_MS = Math.max(0, parseInt(process.env.BOT_EXCHANGE_START_COOLDOWN_MS || '300000', 10) || 300000)
let botExchange = { partner: null, turns: 0, lastAt: 0 }
let lastBotExchangeStartAt = 0

// A human speaking shifts the topic — whatever exchange was running is over.
function resetBotExchange () {
  botExchange = { partner: null, turns: 0, lastAt: 0 }
}

// Start-or-refresh the exchange window with a bot partner. ONE home for this
// bookkeeping — both reply paths (replyToBotTurn locally, the Claude brain via
// routeChat) must arm it, or botExchangeAllows gates against state nobody writes.
function beginBotExchangeTurn (username) {
  const now = Date.now()
  if (botExchange.partner !== username || now - botExchange.lastAt > BOT_EXCHANGE_RESET_MS) {
    botExchange = { partner: username, turns: 0, lastAt: now }
    lastBotExchangeStartAt = now
  } else {
    botExchange.lastAt = now
  }
}

// Count a turn actually spoken to a bot (Claude-brain path).
function recordBotExchangeTurn () {
  botExchange.turns++
  botExchange.lastAt = Date.now()
}

// Cheap pre-check the router runs BEFORE spending a classification on a
// bot line: is there any budget left in (or available for) an exchange with
// this partner? Keeps two LLMs from "finding each other interesting" forever.
function botExchangeAllows (username) {
  if (!BOT_CHAT_DEPTH) return false
  const now = Date.now()
  const fresh = botExchange.partner !== username || now - botExchange.lastAt > BOT_EXCHANGE_RESET_MS
  if (fresh) return now - lastBotExchangeStartAt >= BOT_EXCHANGE_START_COOLDOWN_MS
  return botExchange.turns < BOT_CHAT_DEPTH
}

// One bot-to-bot conversational turn (called by the router after the line
// classified as conversation worth engaging). ≥5s before replying; the line
// is generated AT FIRE TIME with the full chat tail, so the model sees
// everything said during the wait and PASSes if the topic moved on.
function replyToBotTurn (username, message) {
  beginBotExchangeTurn(username)
  if (botExchange.turns >= BOT_CHAT_DEPTH) return
  const turn = botExchange.turns + 1
  const lastTurn = turn >= BOT_CHAT_DEPTH
  const delayMs = 5_000 + Math.random() * 7_000 + (Math.random() < 0.15 ? 10_000 : 0)
  return impulseExpressive('bot_chat',
    `${username}, a fellow robot on this farm, just said: "${message}". You may answer with one line of your own — this is your turn ${turn} of ${BOT_CHAT_DEPTH} in this exchange${lastTurn ? ', and your last: bring it to a natural close' : ''}. Keep it simple: respond to what they said, but do NOT add a new topic, question, or compliment on top — that creates parallel threads. It is perfectly fine to just acknowledge and move on. If you have nothing genuine to add, PASS.`,
    { delayMs }
  ).then(spoken => {
    if (spoken) { botExchange.turns = turn; botExchange.lastAt = Date.now() }
  }).catch(e => logEvent('bot-chat', `impulse error: ${e.message}`))
}

bot.on('playerJoined', (player) => {
  if (!player || player.username === bot.username) return
  logEvent('player-joined', player.username)
})
// A goodbye when a player leaves: one bot says it, not the whole crew. None
// for a bot (its leaving is a restart), none in helm (the operator speaks),
// none if the player was just said goodbye to. Each bot waits a random
// moment and stays quiet if another bot spoke since the player left.
const LEAVE_FAREWELL_RECENT_MS = 60_000
let lastFarewellChatAt = 0
let lastPlayerLeftAt = 0
let botSpokeSinceLeaveAt = 0
function sayLeaveFarewell (username) {
  if (brainMode === 'helm' || looksLikeBot(username)) return
  const now = Date.now()
  if (now - lastFarewellChatAt < LEAVE_FAREWELL_RECENT_MS) return
  lastPlayerLeftAt = now
  setTimeout(() => {
    if (botSpokeSinceLeaveAt >= lastPlayerLeftAt || Date.now() - lastFarewellChatAt < LEAVE_FAREWELL_RECENT_MS) return
    say(pickFarewell())
  }, 1000 + Math.random() * 3000)
}
bot.on('playerLeft', (player) => {
  if (!player || player.username === bot.username) return
  logEvent('player-left', player.username)
  sayLeaveFarewell(player.username)

  // Clean up fire-duty claim so remaining keepers can expand coverage
  const name = String(player.username).toLowerCase()
  const hadClaim = fireCrew.delete(name)
  if (hadClaim) logEvent('sustain', `${player.username} left the game — clearing fire claim`)

  // Promote to solo if we're the only keeper remaining.
  if (sustainState.active && sustainState.role !== 'solo' && looksLikeBot(player.username)) {
    if (activeFireClaims().size === 0) {
      setTimeout(() => {
        if (sustainState.active && sustainState.role !== 'solo' && activeFireClaims().size === 0) {
          logEvent('sustain', 'only keeper remaining — expanding to solo coverage')
          sustainState.role = 'solo'
          sustainState.potatoRole = null
        }
      }, 2000 + Math.random() * 2000)
    }
  } else if (hadClaim && sustainState.active && sustainState.role === 'supervise') {
    scheduleFirePromotion()
  }
})
let deathCount = 0
bot.on('death', () => {
  deathCount++
  logEvent('death', `respawning... (deaths this session: ${deathCount})`)
  diaryNote(`died and respawned (death #${deathCount} today) — unsettling`)
})
bot.on('kicked', (reason) => logEvent('kicked', String(reason)))
bot.on('error', (err) => logEvent('error', err.message))
bot.on('end', (reason) => {
  logEvent('end', String(reason))
  process.exit(0)
})

// --- Control server ---
// Commands come in as JSON lines over a TCP socket on localhost:ctrlPort.
// Each command gets a JSON reply line. This is how Claude sends instructions.
// ── Control API command table ─────────────────────────────────────────────
// One handler per action: (args, cmd) → reply object or Promise of one.
// Sections can add entries with registerCommand(); handleCommand only looks up.
const COMMANDS = Object.create(null)
function registerCommand (names, handler) {
  for (const n of [].concat(names)) {
    if (COMMANDS[n]) throw new Error(`duplicate command: ${n}`)
    COMMANDS[n] = handler
  }
}
// Fire-and-forget start for long-running routines: log failures under `tag`
// and reply at once. `fn` is called synchronously, as the switch used to.
function startAsync (tag, fn, reply = { ok: true, started: true }) {
  Promise.resolve(fn()).catch(e => logEvent(tag, e.message))
  return reply
}

registerCommand('say', (args, cmd) => {
  const text = String(args.message ?? '')
  sendCommand(text)
  // The operator's lines count as the bot's own on the show (open, topic, wrap).
  if (!text.startsWith('/')) botcastHearSelf(text)
  return { ok: true }
})
registerCommand('emote', (args, cmd) => {
  const VALID_EMOTES = ['no','yes','wave','salute','cheer','clap','think','point','shrug','headbang','weep','facepalm']
  const name = String(args.name ?? '').toLowerCase()
  if (!VALID_EMOTES.includes(name)) return { ok: false, error: `Unknown emote: ${name}. Valid: ${VALID_EMOTES.join(', ')}` }
  if (args.dry) return { ok: true, emote: name, dry: true }
  sendEmote(name)
  logEvent('emote', name)
  return { ok: true, emote: name }
})
registerCommand('whoami', (args, cmd) => {
  // Who this bot is on this machine — the helm operator reads this at launch
  // rather than assuming a name (several machines run helm mode).
  // `voice` is the persona spec the LLM brains speak from — in helm mode the
  // operator speaks from it too, so each bot sounds like itself.
  return {
    ok: true, nickname: NICKNAME || bot.username, username: bot.username, persona: PERSONA, brain: brainMode,
    voice: { name: personaSpec.name, systemPrompt: personaSpec.systemPrompt, exemplars: personaSpec.exemplars }
  }
})
registerCommand('heath', (args, cmd) => {
  // Heath, the sightings ledger: every recorded observation with how it was
  // known (saw / sensed), its age, and whether it is still within its
  // validity window. `text` is the block the voice context reads.
  return { ok: true, entries: heathSnapshot(), text: describeHeath() }
})
// Walk to the kitchen (default) or coffee chest and look inside without
// touching anything; the look refreshes that chest's heath entry.
registerCommand('look_in_chest', (args, cmd) => runLookInChest({ chest: args.chest }))
registerCommand('deaths', (args, cmd) => {
  return { ok: true, count: deathCount }
})
registerCommand('llm', (args, cmd) => {
  // In no-local modes an un-inited local model reports off:true — not the
  // misleading healthy:false of a crashed local LLM box.
  const local = localInited ? llm.status() : { healthy: false, off: true }
  return { ok: true, ...local, persona: PERSONA, personaName: personaSpec.name, botChatDepth: BOT_CHAT_DEPTH, brainMode, claude: claude.status() }
})
registerCommand('quiet', (args, cmd) => {
  // {"action":"quiet"} → status; {"args":{"enabled":true|false}} → set.
  if (typeof args.enabled === 'boolean') setQuietMode(args.enabled, 'ctl')
  return { ok: true, quiet: quietMode }
})
registerCommand('brain', (args, cmd) => {
  const newMode = String(args.mode || '').toLowerCase()
  if (newMode && !KNOWN_BRAIN_MODES.has(newMode)) {
    return { ok: false, error: `unknown mode "${newMode}" (known: ${[...KNOWN_BRAIN_MODES].join(', ')})` }
  }
  if (CLAUDE_MODES.has(newMode)) {
    const st = claude.status()
    if (!st.hasKey) return { ok: false, error: 'CLAUDE_API_KEY / ANTHROPIC_API_KEY not set in .env' }
    brainMode = newMode
    if (!localOff()) ensureLocalInited() // plain `claude` still uses the local prefilter/voice
    claude.revive() // operator switch re-arms after an auth-error mute
    logEvent('brain', `switched to ${newMode} (${st.model})`)
    return { ok: true, mode: newMode, model: st.model, prefilter: newMode === 'claude' ? CLAUDE_PREFILTER : 'none', localOff: localOff(), ambientViaClaude: ambientViaClaude() }
  }
  if (newMode === 'local') {
    ensureLocalInited()
    brainMode = 'local'
    logEvent('brain', 'switched to local')
    return { ok: true, mode: 'local', model: llm.status().model }
  }
  if (newMode === 'remote') {
    ensureLocalInited() // remote still classifies via the local model
    brainMode = 'remote'
    logEvent('brain', 'switched to remote (chat driven externally via bot-ctl)')
    return { ok: true, mode: 'remote' }
  }
  if (newMode === 'helm') {
    brainMode = 'helm'
    autoSleepEnabled = true // known sleep places only, see tryAutoSleep
    autoGreetEnabled = false
    idleWanderEnabled = false
    abortGen++
    bot.pathfinder.setGoal(null)
    clearControlStates()
    logEvent('brain', 'switched to helm — operator has full control, autonomous behaviors disabled (auto-sleep: known places only)')
    return { ok: true, mode: 'helm', autoSleep: 'known places only', autoGreet: false, idleWander: false }
  }
  return { ok: true, mode: brainMode, quiet: quietMode, local: localInited ? llm.status() : { off: true }, claude: claude.status(), prefilter: brainMode === 'claude' ? CLAUDE_PREFILTER : 'none', localOff: localOff(), ambientViaClaude: ambientViaClaude() }
})
registerCommand('mem', (args, cmd) => {
  // Memory counters: {"action":"mem"}
  return { ok: true, ...memoryStatus() }
})
registerCommand('pos', (args, cmd) => {
  // Prefer raw protocol state — mineflayer's entity may be stuck at 0,0,0 on modded servers.
  const usingRaw = rawState.spawned && (!bot.entity || (bot.entity.position.x === 0 && bot.entity.position.y === 0))
  const source = usingRaw ? rawState : (bot.entity ? {
    x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z,
    yaw: bot.entity.yaw, pitch: bot.entity.pitch,
  } : rawState)
  return {
    ok: true,
    x: +source.x.toFixed(2), y: +source.y.toFixed(2), z: +source.z.toFixed(2),
    yaw: +source.yaw.toFixed(3), pitch: +source.pitch.toFixed(3),
    health: bot.health, food: bot.food,
    dimension: bot.game?.dimension,
    source: usingRaw ? 'raw' : 'mineflayer',
    deaths: deathCount,
  }
})
registerCommand('look', (args, cmd) => {
  bot.look(Number(args.yaw ?? 0), Number(args.pitch ?? 0), true)
  return { ok: true }
})
registerCommand('look_at_sun', (args, cmd) => {
  const sun = sunYawPitch()
  if (!sun) return { ok: false, error: 'sun is below the horizon' }
  lookAtSun().catch(() => {})
  return { ok: true, ...sun }
})
registerCommand('control', (args, cmd) => {
  preemptIdleWander('ctl control')
  // args: { state: 'forward'|'back'|'left'|'right'|'jump'|'sprint'|'sneak', value: bool, duration_ms?: number }
  bot.setControlState(args.state, !!args.value)
  if (args.duration_ms && args.value) {
    setTimeout(() => bot.setControlState(args.state, false), args.duration_ms)
  }
  return { ok: true }
})
registerCommand('tread_water', (args, cmd) => {
  // args: { enabled?: bool } — query or toggle the always-on tread-water reflex
  if (typeof args.enabled === 'boolean') treadWaterEnabled = args.enabled
  return { ok: true, enabled: treadWaterEnabled, treading: treadingWater, inWater: !!bot.entity?.isInWater, air: bot.oxygenLevel ?? null }
})
registerCommand('stop', (args, cmd) => {
  abortGen++
  stopKeepBees('stop')
  stopReinas('stop')
  cancelBeeFoodRun('stop')
  if (activeTask.name) {
    logEvent('task', `force-stopped: ${activeTask.name}`)
    activeTask.name = null
    activeTask.detail = null
    activeTask.startedAt = null
    activeTask.sleeping = false
  }
  bot.pathfinder.setGoal(null)
  clearControlStates()
  return { ok: true }
})
registerCommand('walk_until', (args, cmd) => {
  preemptIdleWander('ctl walk_until')
  // Walk forward until the bot's position reaches a target coordinate along one axis.
  // args: { axis: 'x'|'z', target: number, direction: 'gte'|'lte', max_ms?: 8000 }
  const axis = args.axis
  const target = Number(args.target)
  const direction = args.direction || 'gte'
  const maxMs = Number(args.max_ms ?? 8000)
  return new Promise((resolve) => {
    const start = Date.now()
    bot.setControlState('forward', true)
    const timer = setInterval(() => {
      const val = bot.entity?.position?.[axis] ?? 0
      const reached = direction === 'gte' ? val >= target : val <= target
      if (reached || Date.now() - start > maxMs) {
        bot.setControlState('forward', false)
        clearInterval(timer)
        const p = bot.entity.position
        resolve({
          ok: true, reached,
          x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
          elapsed_ms: Date.now() - start,
        })
      }
    }, 50)
  })
})
registerCommand('ghost_walk', async (args, cmd) => {
  // Walk forward until an axis target is reached with the listed blocks
  // given no collision for the length of the walk — for a doorway whose
  // door the client places wrongly (the upper half carries no facing, so
  // its shape does not match the server's), the way the house door exit
  // does it for the farmhouse door.
  // args: { ghost: [{x,y,z}], yaw?, axis: 'x'|'z', target, direction: 'gte'|'lte', max_ms?: 4000 }
  preemptIdleWander('ctl ghost_walk')
  const ghost = Array.isArray(args.ghost) ? args.ghost.map(g => `${Math.floor(g.x)},${Math.floor(g.y)},${Math.floor(g.z)}`) : []
  if (!ghost.length) return { ok: false, error: 'ghost: [{x,y,z}] required' }
  if (ghost.length > 8) return { ok: false, error: 'at most 8 ghost blocks' }
  const axis = args.axis
  if (axis !== 'x' && axis !== 'z') return { ok: false, error: "axis must be 'x' or 'z'" }
  const target = Number(args.target)
  const direction = args.direction === 'gte' ? 'gte' : 'lte'
  const maxMs = Math.min(Number(args.max_ms ?? 4000), 8000)
  const keys = new Set(ghost)
  const orig = bot.world.getBlock.bind(bot.world)
  bot.world.getBlock = (pos) => {
    const b = orig(pos)
    if (b && keys.has(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`)) {
      b.boundingBox = 'empty'
      b.shapes = []
    }
    return b
  }
  const hp0 = bot.health
  try {
    if (args.yaw != null) await bot.look(Number(args.yaw), 0, true)
    const start = Date.now()
    bot.setControlState('forward', true)
    let reached = false
    while (Date.now() - start < maxMs) {
      const val = bot.entity?.position?.[axis] ?? 0
      reached = direction === 'gte' ? val >= target : val <= target
      if (reached) break
      if (bot.health < hp0) break
      await sleep(50)
    }
    bot.setControlState('forward', false)
    await sleep(250)
    const p = bot.entity.position
    return { ok: true, reached, hurt: bot.health < hp0, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), elapsed_ms: Date.now() - start }
  } finally {
    bot.setControlState('forward', false)
    bot.world.getBlock = orig
  }
})
// THE MINE CLUB: whether a show is on air here, and a way to take it off air.
registerCommand('botcast', (args) => {
  if (args?.end && botcast) endBotcast('ended over ctl')
  if (!botcastLive()) return { ok: true, onAir: false, topics: (botcastBank.topics || []).length, booking: botcastBooking && { host: botcastBooking.host, ageSec: Math.round((Date.now() - botcastBooking.madeAt) / 1000), inStudio: !!botcastBooking.arrivedAt } }
  return { ok: true, onAir: true, host: botcast.host, guest: botcast.me, seat: botcast.seat, topic: botcast.topicId, hostTopic: botcast.hostTopic, turns: botcast.turns, idleSec: Math.round((Date.now() - botcast.lastHostAt) / 1000), holds: botcastHolds() }
})

// THE MINE CLUB host: the jingle, from the studio desk. args.which: west (the
// show's jingle, at the open and the close) or east (a segment marker).
// The studio fridge run: floor two, take food, eat, back. args.take (default 32).
registerCommand('studio_fridge', (args) => runStudioFridge({ take: Number(args?.take) || STUDIO_FRIDGE_TAKE, user: 'ctl' }))
// The last desk-button press heard, and how many since launch.
registerCommand('jingle_heard', () => ({ ok: true, count: jingleHeard.count, last: jingleHeard.last ? { ...jingleHeard.last, agoSec: Math.round((Date.now() - jingleHeard.last.at) / 1000) } : null }))
registerCommand('jingle', (args) => playJingle(args?.which === 'east' ? 'east' : 'west').catch(e => ({ ok: false, error: e.message })))

registerCommand('goto', (args, cmd) => {
  preemptIdleWander('ctl goto')
  const dx = Number(args.dx ?? 0), dy = Number(args.dy ?? 0), dz = Number(args.dz ?? 0)
  rawState.x += dx; rawState.y += dy; rawState.z += dz
  client.write('position_look', {
    x: rawState.x, y: rawState.y, z: rawState.z,
    yaw: rawState.yaw * 180 / Math.PI, pitch: rawState.pitch * 180 / Math.PI, onGround: true,
  })
  return { ok: true, x: rawState.x, y: rawState.y, z: rawState.z }
})
registerCommand('pathfind', (args, cmd) => {
  preemptIdleWander('ctl pathfind')
  // Routes through pathTo() so all safety guards apply automatically:
  // cabin corridor exit, pen exit, occupied-block avoidance.
  const { x, y, z, range } = args
  const px = Number(x), py = Number(y), pz = Number(z)
  const pfRange = range !== undefined ? Number(range) : 1
  pathTo({ x: px, y: py, z: pz }, pfRange, Number(args.timeout ?? 30000))
    .then(ok => logEvent('pathfind', `pathTo (${px},${py},${pz}) range=${pfRange} → ${ok ? 'reached' : 'stopped'}`))
    .catch(e => logEvent('pathfind', `pathTo (${px},${py},${pz}) failed: ${e.message}`))
  return { ok: true, goal: `(${px},${py},${pz}) range=${pfRange}` }
})
registerCommand('pathfind_status', (args, cmd) => {
  const g = bot.pathfinder.goal
  return {
    ok: true,
    isMoving: bot.pathfinder.isMoving(),
    isBuilding: bot.pathfinder.isBuilding?.() ?? false,
    goal: g ? { x: g.x, y: g.y, z: g.z } : null,
    pos: bot.entity ? { x: +bot.entity.position.x.toFixed(2), y: +bot.entity.position.y.toFixed(2), z: +bot.entity.position.z.toFixed(2) } : null,
  }
})
registerCommand('pathfind_stop', (args, cmd) => {
  bot.pathfinder.setGoal(null)
  return { ok: true }
})
registerCommand('walk_blocks', (args, cmd) => {
  preemptIdleWander('ctl walk_blocks')
  // Smooth walk: sends many small position packets over time so server accepts it as walking.
  // args: { dx, dz, speed? (blocks/sec, default 4) }
  const dx = Number(args.dx ?? 0), dz = Number(args.dz ?? 0)
  const speed = Number(args.speed ?? 4)
  const dist = Math.sqrt(dx * dx + dz * dz)
  const tickMs = 50 // 20 ticks/sec
  const steps = Math.max(1, Math.ceil((dist / speed) * (1000 / tickMs)))
  const stepX = dx / steps, stepZ = dz / steps
  const startX = bot.entity?.position?.x ?? rawState.x
  const startY = bot.entity?.position?.y ?? rawState.y
  const startZ = bot.entity?.position?.z ?? rawState.z
  let i = 0
  const timer = setInterval(() => {
    i++
    const nx = startX + stepX * i
    const nz = startZ + stepZ * i
    client.write('position', { x: nx, y: startY, z: nz, onGround: true })
    if (i >= steps) clearInterval(timer)
  }, tickMs)
  return { ok: true, steps, dist: +dist.toFixed(2) }
})
registerCommand('nearby_entities', (args, cmd) => {
  const p = bot.entity.position
  const radius = Number(args.radius ?? 16)
  const list = Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.position.distanceTo(p) <= radius)
    .map(e => ({
      id: e.id, name: e.name, username: e.username, type: e.type,
      distance: +e.position.distanceTo(p).toFixed(2),
      x: +e.position.x.toFixed(1), y: +e.position.y.toFixed(1), z: +e.position.z.toFixed(1),
    }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 30)
  return { ok: true, entities: list }
})
// Forestry/Binnie genomes as [{slot, active, inactive}] from an item's NBT.
// The server sends them even for unanalyzed saplings and bees (2026-10-23).
function genomeOf (item) {
  if (!item?.nbt) return null
  try {
    const chrom = require('prismarine-nbt').simplify(item.nbt)?.Genome?.Chromosomes
    return Array.isArray(chrom) ? chrom.map(c => ({ slot: c.Slot, active: c.UID0, inactive: c.UID1 })) : null
  } catch { return null }
}
registerCommand('ground_items', (args, cmd) => {
  // What the dropped items around the bot are, with genomes (Quesss's saplings, 2026-10-23).
  const p = bot.entity.position
  const radius = Number(args.radius ?? 16)
  const list = Object.values(bot.entities)
    .filter(e => e.name === 'item' && e.position.distanceTo(p) <= radius)
    .map(e => {
      const it = e.getDroppedItem?.()
      return {
        id: e.id, x: +e.position.x.toFixed(1), y: +e.position.y.toFixed(1), z: +e.position.z.toFixed(1),
        type: it?.type, name: it?.name, count: it?.count, metadata: it?.metadata, genome: genomeOf(it)
      }
    })
  return { ok: true, items: list }
})
registerCommand('nearby_players', (args, cmd) => {
  return { ok: true, players: Object.keys(bot.players).filter(n => n !== bot.username) }
})
registerCommand('named_sheep', (args, cmd) => {
  scanNamedSheep()
  const sheep = [...namedSheepTracking.values()]
  return { ok: true, sheep, registry: NAMED_SHEEP.map(s => s.name) }
})
registerCommand('deposit', (args, cmd) => {
  // Put items from bot inventory into a container.
  // args: { x, y, z, names: [string] } — all items matching any name get deposited.
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  const wantedNames = new Set(args.names || [])
  // Raw grain jams the bio-fuel intake. This path
  // bypasses depositToHopper, so enforce the rule here too: strip
  // wheat/seeds when the target is a hopper and report them refused.
  const refusedGrain = []
  // Raw potatoes into the hopper go through depositToHopper too, which batches
  // them by 8 and keeps an 8-raw reserve — a plain deposit dumped all 194 and
  // left the bot with nothing to un-jam with (2026-10-31).
  let hopperPotatoes = false
  if (b.name === 'hopper' || (b.position.x === HOPPER.x && b.position.y === HOPPER.y && b.position.z === HOPPER.z)) {
    for (const g of HOPPER_FORBIDDEN) if (wantedNames.delete(g)) refusedGrain.push(g)
    if (refusedGrain.length) logEvent('hopper-guard', `deposit: refused ${refusedGrain.join(', ')} into hopper — craft plantballs first`)
    hopperPotatoes = wantedNames.delete('potato') && b.position.x === HOPPER.x && b.position.y === HOPPER.y && b.position.z === HOPPER.z
    if (!wantedNames.size && !hopperPotatoes) return { ok: false, error: `${refusedGrain.join(', ')} jams the bio-fuel intake — craft plantballs first (use stash_wheat)` }
  }
  const depositHopperPotatoes = async (deposited) => {
    if (!hopperPotatoes) return
    const r = await depositToHopper('potato', { maxRounds: 20, maxStalls: 10, stallDelayMs: 30000 })
    if (r.deposited > 0) deposited.potato = r.deposited
    logEvent('hopper-guard', `deposit: potato batched by ${HOPPER_POTATO_BATCH}, reserve ${HOPPER_POTATO_RESERVE}: deposited=${r.deposited} remaining=${r.remaining}`)
  }
  if (!wantedNames.size) {
    const deposited = {}
    return depositHopperPotatoes(deposited)
      .then(() => refusedGrain.length ? { ok: true, deposited, refused: refusedGrain } : { ok: true, deposited })
      .catch(e => ({ ok: false, error: e.message }))
  }
  return withContainer(b, async (win) => {
    const deposited = {}
    // Bot inventory items (not the window's first N slots)
    const items = bot.inventory.items().filter(i => wantedNames.has(i.name))
    for (const it of items) {
      try {
        await win.deposit(it.type, it.metadata, it.count)
        deposited[it.name] = (deposited[it.name] || 0) + it.count
      } catch (e) {
        // Chest full or other — stop early
        break
      }
    }
    return deposited
  }).then(async (deposited) => {
    await depositHopperPotatoes(deposited)
    return refusedGrain.length ? { ok: true, deposited, refused: refusedGrain } : { ok: true, deposited }
  }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('open_container', (args, cmd) => {
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  const furnace = /furnace/.test(b.name)
  return withContainer(b, async (win) => {
    // Exclude player inventory (last 36 slots) — only report the container's own slots.
    const containerSlotCount = win.slots.length - 36
    const items = []
    for (let i = 0; i < containerSlotCount; i++) {
      const it = win.slots[i]
      if (it) items.push({ slot: i, name: it.name, displayName: it.displayName, count: it.count, type: it.type, metadata: it.metadata })
    }
    const out = { ok: true, block: b.name, containerSize: containerSlotCount, items }
    if (furnace) {
      // Furnace slots: 0 input, 1 fuel, 2 output. Burn state arrives just after the window opens.
      await sleep(400)
      Object.assign(out, { burnTicksPerFuel: win.totalFuel, fuelLeft: win.fuel, progress: win.progress })
    }
    return out
  }, { furnace }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('deposit_slot', (args, cmd) => {
  // Put a stack from the bot's inventory into a specific container slot.
  // args: { x, y, z, fromSlot, toSlot } — fromSlot is mineflayer inventory
  // slot (main 9-35, hotbar 36-44); toSlot is container-relative (0-based).
  // Uses raw two-click, so works for modded `unknown` items.
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  const fromSlot = Number(args.fromSlot)
  const toSlot = Number(args.toSlot)
  return withContainer(b, async (win) => {
    const containerSlotCount = win.slots.length - 36
    if (toSlot < 0 || toSlot >= containerSlotCount) {
      return { ok: false, error: `toSlot ${toSlot} out of range (0..${containerSlotCount - 1})` }
    }
    // Player inventory slot N (mineflayer 9-44) maps to window slot
    // containerSlotCount + (N - 9). Slots 36-44 (hotbar) map accordingly.
    const winSrc = containerSlotCount + (fromSlot - 9)
    if (winSrc < containerSlotCount || winSrc >= win.slots.length) {
      return { ok: false, error: `fromSlot ${fromSlot} maps out of window (${winSrc})` }
    }
    const srcItem = win.slots[winSrc]
    if (!srcItem) { return { ok: false, error: `inv slot ${fromSlot} is empty` } }
    // Raw grain jams the bio-fuel intake — this
    // path also bypasses depositToHopper, so enforce the rule here too.
    if (HOPPER_FORBIDDEN.has(srcItem.name) &&
        (b.name === 'hopper' || (b.position.x === HOPPER.x && b.position.y === HOPPER.y && b.position.z === HOPPER.z))) {
      logEvent('hopper-guard', `deposit_slot: refused ${srcItem.name} into hopper — craft plantballs first`)
      return { ok: false, error: `${srcItem.name} jams the bio-fuel intake — craft plantballs first (use stash_wheat)` }
    }
    if (win.slots[toSlot]) { return { ok: false, error: `chest slot ${toSlot} already occupied` } }
    try {
      await bot.clickWindow(winSrc, 0, 0)
      await bot.clickWindow(toSlot, 0, 0)
      return { ok: true, name: srcItem.name, count: srcItem.count, fromSlot, toSlot }
    } catch (e) {
      try { await bot.clickWindow(-999, 0, 0) } catch (_) {}
      return { ok: false, error: e.message }
    }
  }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('withdraw_slot', (args, cmd) => {
  // Take a specific container slot into the bot's inventory, bypassing
  // mineflayer's item registry (works for modded `unknown` items).
  // args: { x, y, z, slot } — `slot` is the container-relative slot index
  // as reported by open_container. Picks up the stack and drops it into
  // the first empty player-inventory slot.
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  const srcSlot = Number(args.slot)
  return withContainer(b, async (win) => {
    const containerSlotCount = win.slots.length - 36
    if (srcSlot < 0 || srcSlot >= containerSlotCount) {
      return { ok: false, error: `slot ${srcSlot} out of range (0..${containerSlotCount - 1})` }
    }
    const srcItem = win.slots[srcSlot]
    if (!srcItem) { return { ok: false, error: `chest slot ${srcSlot} is empty` } }
    let destSlot = -1
    for (let j = containerSlotCount; j < win.slots.length; j++) {
      if (!win.slots[j]) { destSlot = j; break }
    }
    if (destSlot < 0) { return { ok: false, error: 'player inventory full' } }
    try {
      await bot.clickWindow(srcSlot, 0, 0)
      await bot.clickWindow(destSlot, 0, 0)
      return { ok: true, name: srcItem.name, displayName: srcItem.displayName, count: srcItem.count, destSlot }
    } catch (e) {
      try { await bot.clickWindow(-999, 0, 0) } catch (_) {}
      return { ok: false, error: e.message }
    }
  }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('dig', (args, cmd) => {
  // Left-click: break a block.
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block at coords' }
  return bot.dig(b).then(() => ({ ok: true, name: b.name })).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('place_block', (args, cmd) => {
  // Right-click: place the currently-held item onto a face of a reference block.
  // args: { x, y, z, face: 'top'|'bottom'|'north'|'south'|'east'|'west' } — ref block coords
  const faces = {
    top: new Vec3(0, 1, 0), bottom: new Vec3(0, -1, 0),
    north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1),
    east: new Vec3(1, 0, 0), west: new Vec3(-1, 0, 0),
  }
  const face = faces[args.face || 'top']
  if (!face) return { ok: false, error: `bad face: ${args.face}` }
  const ref = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!ref) return { ok: false, error: 'no reference block' }
  return bot.placeBlock(ref, face)
    .then(() => ({ ok: true, on: ref.name }))
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('activate_item', (args, cmd) => {
  // Right-click air: use held item (eat, drink, bow-draw, etc.).
  // args: { offhand?: bool }
  try {
    bot.activateItem(!!args.offhand)
    return { ok: true }
  } catch (e) { return { ok: false, error: e.message } }
})
registerCommand('deactivate_item', (args, cmd) => {
  try { bot.deactivateItem(); return { ok: true } }
  catch (e) { return { ok: false, error: e.message } }
})
registerCommand('activate_and_read', (args, cmd) => {
  // Right-click a block, wait for a window to open, dump its contents.
  // For modded containers that mineflayer's openContainer doesn't recognize
  // (empty-name blocks). args: { x, y, z, waitMs? }
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  const waitMs = args.waitMs != null ? Number(args.waitMs) : 1500
  return new Promise(async resolve => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const onOpen = (win) => {
      setTimeout(() => {
        try {
          const items = []
          for (let i = 0; i < win.slots.length; i++) {
            const it = win.slots[i]
            if (it) items.push({ slot: i, name: it.name, displayName: it.displayName, count: it.count })
          }
          const summary = { ok: true, windowType: win.type, windowId: win.id, totalSlots: win.slots.length, items }
          win.close()
          finish(summary)
        } catch (e) {
          finish({ ok: false, error: `read failed: ${e.message}` })
        }
      }, 300)
    }
    bot.once('windowOpen', onOpen)
    setTimeout(() => {
      bot.removeListener('windowOpen', onOpen)
      finish({ ok: false, error: `no window opened within ${waitMs}ms`, currentWindow: bot.currentWindow ? { type: bot.currentWindow.type, id: bot.currentWindow.id } : null })
    }, waitMs)
    try {
      await bot.activateBlock(b)
    } catch (e) {
      finish({ ok: false, error: `activate failed: ${e.message}` })
    }
  })
})
registerCommand('tend_apiary', (args, cmd) => {
  // One hive, once. args: { x, y, z, dry_run?, combs? }. See tendApiary().
  return tendApiary(Number(args.x), Number(args.y), Number(args.z), !!args.dry_run, { combs: !!args.combs })
})
registerCommand('keep_bees', (args, cmd) => {
  // Start the bee keeper (see runKeepBees). Refused away from the bee cross.
  return startKeepBees({ intervalMs: args.interval_ms })
})
registerCommand('bee_voyage', (args, cmd) => {
  // "Tend the bees" from wherever she is: farm → boat → bee dock → cross,
  // then the keeper. args: { force?: true to sail after BEE_VOYAGE_LATEST_START }
  return runBeeVoyage({ force: !!args.force })
})
registerCommand('bee_voyage_home', (args, cmd) => {
  // Bees → farm: stop the keeper, dock → boat → port → wheat field.
  // args: { force?: true to sail after BEE_VOYAGE_LATEST_START }
  return runBeeVoyageHome({ force: !!args.force })
})
registerCommand('bee_chores', (args, cmd) => {
  // Run one pass of the bee cabin chores now (birch, potato patch, furnaces).
  // args: { force?: true to visit the furnaces even if not due }
  if (taskBusy()) return { ok: false, error: `busy with ${activeTask.name}` }
  if (beeState.inRound) return { ok: false, error: 'a keeper round is running' }
  return runBeeCabinChores({ force: !!args.force })
})
registerCommand('bee_chores_status', (args, cmd) => {
  return { ok: true, ...beeChoresStatus() }
})
registerCommand('keep_bees_stop', (args, cmd) => {
  return stopKeepBees(args.reason || 'ctl')
})
registerCommand('keep_bees_status', (args, cmd) => {
  return { ok: true, ...keepBeesStatus() }
})
registerCommand('nueve_reinas', (args, cmd) => {
  // Meadow bee cross keeper, a round every 5 min until stopped. args: { interval_ms? }
  return startReinas({ intervalMs: args.interval_ms })
})
registerCommand('nueve_reinas_once', (args, cmd) => {
  // One round now (no keeper loop). args: { dry_run?: true reads every house, moves nothing }
  if (args.dry_run) {
    return (async () => {
      const out = []
      let stand = null
      for (const h of MEADOW_HOUSES) {
        const s = meadowStandFor(h)
        if (s !== stand) { await pathToSure(s, 0, 1, 3, 15000); stand = s }
        const r = await tendMeadowHouse(h, true)
        out.push({ house: h.name, ...r })
      }
      return { ok: true, dryRun: true, houses: out }
    })()
  }
  return runReinasRound({ once: true })
})
registerCommand('nueve_reinas_stop', (args, cmd) => {
  return stopReinas(args.reason || 'ctl')
})
registerCommand('nueve_reinas_status', (args, cmd) => {
  return { ok: true, ...reinasStatus() }
})
registerCommand('trophy_skip', (args, cmd) => {
  // Skip the trophy claim on one world day (default: tomorrow).
  const day = args.day ?? ((bot.time?.day ?? 0) + 1)
  beeState.trophySkipDay = day
  return { ok: true, trophySkipDay: day }
})
registerCommand('empty_saplings', (args, cmd) => {
  // Every Forestry sapling in the pack is thrown out behind the bee cabin (never stored).
  return emptySaplings()
})
registerCommand('dump_drones', (args, cmd) => {
  if (taskBusy() || beeState.inRound || beeFoodRun.busy) return { ok: false, error: 'busy' }
  if (!nearBeeCross()) return { ok: false, error: 'not at the bee cross' }
  if (insideBeeCabin()) return { ok: false, error: 'inside the bee cabin' }
  return dumpDronesBehindCabin()
})
registerCommand('dump_combs', (args, cmd) => {
  // Combs lifted from crowded hive outputs (tend_apiary combs) go the way of the drones.
  if (taskBusy() || beeState.inRound || beeFoodRun.busy) return { ok: false, error: 'busy' }
  if (!nearBeeCross()) return { ok: false, error: 'not at the bee cross' }
  if (!bot.inventory.items().some(i => i.type === BEE_COMB_TYPE)) return { ok: true, skipped: 'no combs' }
  return (async () => {
    if (isBedtime()) return { ok: false, error: 'bedtime' }
    if (insideBeeCabin()) await beeCabinExit()
    if (insideBeeCabin()) return { ok: false, error: `could not leave the bee cabin (${posStr(bot.entity.position)})` }
    return dumpCombsBehindCabin()
  })()
})
registerCommand('dump_saplings', (args, cmd) => {
  // Forestry saplings, all of them, go the way of the drones.
  if (taskBusy() || beeState.inRound || beeFoodRun.busy) return { ok: false, error: 'busy' }
  return discardForestrySaplings()
})
registerCommand('furnace_state', (args, cmd) => {
  // Open a furnace and report what's in each slot. Slots: 0=input,
  // 1=fuel, 2=output. Assumes fuel is already present.
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  return withContainer(b, async (f) => {
    const slots = ['inputItem', 'fuelItem', 'outputItem'].map(fn => {
      const it = f[fn]()
      return it ? { name: it.name, displayName: it.displayName, count: it.count } : null
    })
    return { ok: true, input: slots[0], fuel: slots[1], output: slots[2] }
  }, { furnace: true }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('furnace_put', (args, cmd) => {
  // Put items from bot inventory into the furnace input slot. Works for
  // vanilla items (potato, beef, iron ore, etc.).
  // args: { x,y,z, name, count, slot?: 'input'|'fuel', metadata? }
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  const wantName = String(args.name)
  const wantCount = Number(args.count)
  const wantMeta = args.metadata != null ? Number(args.metadata) : null
  const it = bot.inventory.items().find(i => i.name === wantName && (wantMeta == null || i.metadata === wantMeta))
  if (!it) return { ok: false, error: `no ${wantName} in inventory` }
  const n = Math.min(wantCount, it.count)
  const toFuel = args.slot === 'fuel'
  return withContainer(b, async (f) => {
    try {
      if (toFuel) await f.putFuel(it.type, it.metadata, n)
      else await f.putInput(it.type, it.metadata, n)
      return { ok: true, put: n, name: wantName, slot: toFuel ? 'fuel' : 'input' }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  }, { furnace: true }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('furnace_take', (args, cmd) => {
  // Take the output of the furnace into the bot's inventory.
  // args: { x,y,z, slot?: 'output'|'fuel' } — 'fuel' pulls the fuel stack
  // (e.g. charcoal moved to the potato furnace before saplings go in).
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  const fromFuel = args.slot === 'fuel'
  return withContainer(b, async (f) => {
    const out = fromFuel ? f.fuelItem() : f.outputItem()
    if (!out) { return { ok: false, error: `${fromFuel ? 'fuel' : 'output'} slot empty` } }
    try {
      const got = fromFuel ? await f.takeFuel() : await f.takeOutput()
      return { ok: true, name: got?.name, count: got?.count }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  }, { furnace: true }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('click_slot', (args, cmd) => {
  // Raw clickWindow on whichever window is currently open (defaults to
  // the player's own inventory window if no container is open). Used for
  // modded mechanics that mineflayer's recipe system can't see — e.g.
  // 2x2 inventory crafting with modded ingredients/outputs.
  // args: { slot, button=0, mode=0 }  (mode 1 = shift-click)
  const slot = Number(args.slot)
  const button = args.button != null ? Number(args.button) : 0
  const mode = args.mode != null ? Number(args.mode) : 0
  return bot.clickWindow(slot, button, mode)
    .then(() => {
      const win = bot.currentWindow || bot.inventory
      const it = win.slots[slot]
      return { ok: true, slot, button, mode, slotNow: it ? { name: it.name, count: it.count } : null }
    })
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('window_slots', (args, cmd) => {
  // Dump the current window's slot contents (defaults to player inventory
  // if no container open). Handy for watching crafting grid state.
  const win = bot.currentWindow || bot.inventory
  const items = []
  for (let i = 0; i < win.slots.length; i++) {
    const it = win.slots[i]
    if (it) items.push({ slot: i, name: it.name, displayName: it.displayName, count: it.count })
  }
  return { ok: true, windowType: bot.currentWindow ? bot.currentWindow.type : 'inventory', total: win.slots.length, items }
})
registerCommand('close_window', (args, cmd) => {
  if (bot.currentWindow) {
    bot.closeWindow(bot.currentWindow)
    return { ok: true }
  }
  return { ok: true, note: 'no window open' }
})
registerCommand('move_slot', (args, cmd) => {
  // Move a stack within the bot's own inventory (no container open).
  // args: { from, to } — both are mineflayer inventory slot numbers
  // (main inv 9-35, hotbar 36-44). Works for modded `unknown` items
  // because bot.moveSlotItem uses raw window clicks, not item lookups.
  const from = Number(args.from)
  const to = Number(args.to)
  return bot.moveSlotItem(from, to)
    .then(() => ({ ok: true, from, to }))
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('click_window', (args, cmd) => {
  const slot = Number(args.slot)
  const mouseButton = args.mouseButton ?? 0
  const mode = args.mode ?? 0
  return bot.clickWindow(slot, mouseButton, mode)
    .then(() => ({ ok: true, slot, mouseButton, mode }))
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('deposit_one', (args, cmd) => {
  const cx = Number(args.x), cy = Number(args.y), cz = Number(args.z)
  const itemName = args.name
  const containerSlot = args.containerSlot ?? 1
  const block = bot.blockAt(new Vec3(cx, cy, cz))
  if (!block) return { ok: false, error: 'block not loaded' }
  return withContainer(block, async (win) => {
    const containerSize = win.slots.length - 36
    const playerSlots = win.slots.slice(containerSize)
    const srcIdx = playerSlots.findIndex(s => s && s.name === itemName)
    if (srcIdx === -1) return { ok: false, error: `no ${itemName} in inventory` }
    const winSlot = containerSize + srcIdx
    const count = playerSlots[srcIdx].count
    await bot.clickWindow(winSlot, 1, 0)
    await bot.clickWindow(containerSlot, 1, 0)
    if (count > 2) await bot.clickWindow(winSlot, 0, 0)
    else if (count === 2) {
      const emptyIdx = playerSlots.findIndex((s, i) => i !== srcIdx && !s)
      if (emptyIdx !== -1) await bot.clickWindow(containerSize + emptyIdx, 0, 0)
      else await bot.clickWindow(winSlot, 0, 0)
    }
    return { ok: true, deposited: 1, item: itemName, into: containerSlot }
  }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('unequip', (args, cmd) => {
  // Empty the bot's hand (or other slot) so right-clicks don't use/eat
  // whatever's held. Needed for modded GUIs that only open on bare-hand.
  const dest = args.destination || 'hand'
  return bot.unequip(dest)
    .then(() => ({ ok: true, destination: dest }))
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('equip_slot', (args, cmd) => {
  // Equip by inventory slot number (useful when items show as 'unknown').
  const slot = Number(args.slot)
  const item = bot.inventory.slots[slot]
  if (!item) return { ok: false, error: `empty slot ${slot}` }
  return bot.equip(item, args.destination || 'hand')
    .then(() => ({ ok: true, equipped: item.name, count: item.count, slot }))
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('equip', (args, cmd) => {
  // Put an item by name into a slot (default 'hand').
  // args: { name, destination?: 'hand'|'off-hand'|'head'|'torso'|'legs'|'feet' }
  const item = bot.inventory.items().find(i => i.name === args.name)
  if (!item) return { ok: false, error: `item not in inventory: ${args.name}` }
  return bot.equip(item, args.destination || 'hand')
    .then(() => ({ ok: true, equipped: item.name, count: item.count }))
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('toss_trash', (args, cmd) => {
  // Throws trash at the discard spot for where the bot is (farm or bee cove).
  if (taskBusy() || beeState.inRound) return { ok: false, error: 'busy' }
  if (isBedtime()) return { ok: false, error: 'bedtime' }
  return discardTrash().catch(e => ({ ok: false, error: e.message }))
})
registerCommand('toss_slot', (args, cmd) => {
  const slot = args?.slot
  if (slot == null) return { ok: false, error: 'slot required' }
  const item = bot.inventory.slots[slot]
  if (!item) return { ok: false, error: `slot ${slot} is empty` }
  return bot.tossStack(item).then(() => ({
    ok: true, tossed: { name: item.name, count: item.count, slot }
  })).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('sign_book', (args, cmd) => {
  // Write and sign a book & quill (Dad's history books, 2026-10-30).
  // args: { title, author?, pages?: [..], pages_file?: path to a JSON array
  //         of page strings, slot?: inventory slot (default: first writable_book),
  //         sign?: false to write without signing }
  // 1.12 limits: 50 pages, 256 chars a page, title 16 chars.
  let pages = args?.pages
  if (!pages && args?.pages_file) {
    try { pages = JSON.parse(fs.readFileSync(path.resolve(__dirname, args.pages_file), 'utf8')) } catch (e) {
      return { ok: false, error: `pages_file: ${e.message}` }
    }
  }
  if (!Array.isArray(pages) || !pages.length) return { ok: false, error: 'pages (array of strings) required' }
  if (pages.length > 50) return { ok: false, error: `${pages.length} pages; 50 max` }
  const long = pages.findIndex(p => typeof p !== 'string' || p.length > 256)
  if (long >= 0) return { ok: false, error: `page ${long + 1} is not a string of ≤256 chars` }
  const sign = args?.sign !== false
  const title = String(args?.title || '')
  if (sign && (!title || title.length > 16)) return { ok: false, error: 'title (1–16 chars) required to sign' }
  const bookId = bot.registry.itemsByName.writable_book.id
  const slot = args?.slot ?? bot.inventory.slots.findIndex(s => s && s.type === bookId)
  if (slot == null || slot < 0) return { ok: false, error: 'no book and quill in inventory' }
  const author = String(args?.author || NICKNAME || bot.username)
  const job = sign ? bot.signBook(slot, pages, author, title) : bot.writeBook(slot, pages)
  return job.then(() => {
    logEvent('book', `${sign ? 'signed' : 'wrote'} ${sign ? `"${title}" ` : ''}(${pages.length} pages) in slot ${slot}`)
    return { ok: true, slot, pages: pages.length, signed: sign, title: sign ? title : null }
  }).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('write_book', (args, cmd) => runWriteBook(args?.for || null, args?.topic || null))
registerCommand('inventory', (args, cmd) => {
  // type/metadata/nbt identify modded items that report name 'unknown'
  // (Forestry bees keep their species in NBT, 2026-09-29).
  const items = bot.inventory.items().map(i => {
    const it = { name: i.name, count: i.count, slot: i.slot, type: i.type, metadata: i.metadata }
    if (i.nbt) it.nbt = JSON.stringify(i.nbt).slice(0, 400)
    return it
  })
  const held = bot.heldItem ? { name: bot.heldItem.name, count: bot.heldItem.count } : null
  return { ok: true, held, items }
})
registerCommand('activate_entity', (args, cmd) => {
  // Right-click on an entity (the held item is used). For shearing sheep,
  // milking cows, breeding, etc.
  // args: { id, mode? }
  //   mode='single' (default) — one USE_ENTITY mouse=0 packet
  //   mode='double'           — mouse=0 + mouse=2 (interact + interact_at),
  //                             matching what a vanilla client sends per
  //                             right-click. May be more reliable on
  //                             moving entities since interact_at carries
  //                             the hit position.
  const id = Number(args.id)
  if (!Number.isFinite(id)) return { ok: false, error: 'id required' }
  const ent = bot.entities[id]
  if (!ent) return { ok: false, error: `no entity ${id}` }
  // Default to 'double' — A/B test 2026-05-14 showed ~3x wool yield
  // vs single-packet, matching how vanilla clients send right-clicks.
  const mode = args.mode === 'single' ? 'single' : 'double'
  const promise = mode === 'double'
    ? bot.activateEntity(ent).then(() => bot.activateEntityAt(ent, ent.position))
    : bot.activateEntity(ent)
  return promise
    .then(() => ({ ok: true, mode, name: ent.name, id, x: ent.position.x, y: ent.position.y, z: ent.position.z }))
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('activate_block', (args, cmd) => {
  // args: { x, y, z } — right-click the block at those absolute coords.
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block at coords' }
  return bot.activateBlock(b).then(() => ({ ok: true, name: b.name })).catch(e => ({ ok: false, error: e.message }))
})
registerCommand('find_blocks', (args, cmd) => {
  // args: { names: [string], maxDistance?: number, count?: number }
  const names = args.names || []
  const maxDistance = Number(args.maxDistance ?? 32)
  const count = Number(args.count ?? 10)
  const mcData = require('minecraft-data')(bot.version)
  const ids = names.map(n => mcData.blocksByName[n]?.id).filter(x => x !== undefined)
  if (ids.length === 0) return { ok: false, error: `no known blocks for names: ${names.join(',')}` }
  const positions = bot.findBlocks({ matching: ids, maxDistance, count })
  const results = positions.map(p => {
    const b = bot.blockAt(p)
    return {
      name: b?.name, x: p.x, y: p.y, z: p.z,
      metadata: b?.metadata,
      distance: +bot.entity.position.distanceTo(p).toFixed(2),
    }
  })
  return { ok: true, blocks: results }
})
registerCommand('block_at', (args, cmd) => {
  const b = bot.blockAt(bot.entity.position.offset(args.dx ?? 0, args.dy ?? 0, args.dz ?? 0))
  if (!b) return { ok: false, error: 'no block' }
  return { ok: true, name: b.name, displayName: b.displayName, metadata: b.metadata, type: b.type, x: b.position.x, y: b.position.y, z: b.position.z }
})
// Lift the bot onto the top face of the block its feet are sunk into, when it
// is sunk by no more than max_depth (default 0.3). A bot left slightly inside
// a block that it now reads as solid cannot move: every neighbour is a wall.
// The server accepts a small upward correction.
registerCommand('unembed', (args, cmd) => {
  return unembedFeet(Number(args.max_depth ?? 0.3))
})
registerCommand('collision', (args, cmd) => {
  // args: { passable?: [type], forget?: [type], survey?: radius }
  // Lists how unnamed modded types are treated; marks types passable by hand,
  // forgets learned ones, and with `survey` counts the unnamed types within
  // that radius that are still treated as solid only because they are unknown.
  let changed = false
  for (const t of (Array.isArray(args.passable) ? args.passable : [])) {
    if (learnPassable(Number(t), 'ctl', 'by hand')) changed = true
  }
  for (const t of (Array.isArray(args.forget) ? args.forget : [])) {
    if (learnedPassable.delete(Number(t))) { changed = true; logEvent('collision', `forgot type ${t} (ctl)`) }
  }
  if (changed) savePassableTypes()
  const out = {
    ok: true,
    seed: [...SEED_PASSABLE_MODDED_TYPES],
    learned: Object.fromEntries(learnedPassable),
    pending: Object.fromEntries([...passableSightings].map(([t, m]) => [t, [...m.values()]])),
  }
  if (args.survey) {
    const r = Math.min(Number(args.survey) || 12, 24)
    const c = bot.entity.position.floored()
    const unknown = {}
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      const b = bot.blockAt(c.offset(dx, dy, dz))
      if (!b || b.name || b.type === 0 || isShapedModded(b.type) || isPassableModded(b.type)) continue
      const u = unknown[b.type] || (unknown[b.type] = { count: 0, samples: [] })
      u.count++
      if (u.samples.length < 3) u.samples.push(`${b.position.x}, ${b.position.y}, ${b.position.z}`)
    }
    out.unknownNearby = unknown
  }
  return out
})
registerCommand('block_at_abs', (args, cmd) => {
  const b = bot.blockAt(new Vec3(Number(args.x), Number(args.y), Number(args.z)))
  if (!b) return { ok: false, error: 'no block' }
  // biome: Extra Trees mutations need temperature/rainfall in range (2026-10-23).
  return { ok: true, name: b.name, metadata: b.metadata, type: b.type, boundingBox: b.boundingBox, shapes: b.shapes, x: b.position.x, y: b.position.y, z: b.position.z, biome: b.biome }
})
registerCommand('recent_chat', (args, cmd) => {
  return { ok: true, lines: recentChat.slice() }
})
// Moon phase is world day mod 8 (0 = full, 4 = new).
const MOON_PHASE_NAMES = ['full', 'waning gibbous', 'last quarter', 'waning crescent', 'new', 'waxing crescent', 'first quarter', 'waxing gibbous']
function moonInfo (day) {
  if (!Number.isFinite(day)) return { moonPhase: null, moonPhaseName: null }
  const phase = ((day % 8) + 8) % 8
  return { moonPhase: phase, moonPhaseName: MOON_PHASE_NAMES[phase] }
}
registerCommand('time', (args, cmd) => {
  const t = bot.time || {}
  return { ok: true, timeOfDay: t.timeOfDay, day: t.day, age: t.age, isDay: t.isDay, raining: !!bot.isRaining, thunder: (bot.thunderState || 0) > 0, ...moonInfo(t.day) }
})
registerCommand('wisp_sweep', (args, cmd) => {
  if (typeof args.enabled === 'boolean') wispSweepEnabled = args.enabled
  return { ok: true, enabled: wispSweepEnabled, everyMs: WISP_SWEEP_MS }
})
registerCommand('auto_sleep', (args, cmd) => {
  if (typeof args.enabled === 'boolean') autoSleepEnabled = args.enabled
  return { ok: true, enabled: autoSleepEnabled, busy: autoSleepBusy, bedtime: isBedtime(), inside: insideHouse(), sleeping: !!bot.isSleeping }
})
registerCommand('night_watch', (args, cmd) => {
  if (args.enabled === true) return { ...startNightWatch(args.by || null), ...nightWatchStatus() }
  if (args.enabled === false) endNightWatch('called off (ctl)')
  return nightWatchStatus()
})
registerCommand('sleep', (args, cmd) => {
  // A routine bedtime call must not undo a player's request to stay up:
  // with a watch on, sleep needs end_watch:true.
  if (nightWatchOn()) {
    if (args.end_watch !== true) return { ok: false, error: 'night watch on — pass end_watch:true to sleep anyway', ...nightWatchStatus() }
    endNightWatch('sent to bed (ctl)')
  }
  if (bot.isSleeping) return { ok: true, already: true }
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  if (sleepPlaceHere()?.name === 'igloo') {
    iglooSleep().catch(e => logEvent('sleep', `igloo sleep failed: ${e.message}`))
    return { ok: true, started: true, location: 'igloo' }
  }
  if (sleepPlaceHere()?.name === 'bee-cabin') {
    beeCabinSleep().catch(e => logEvent('sleep', `bee cabin sleep failed: ${e.message}`))
    return { ok: true, started: true, location: 'bee-cabin' }
  }
  if (officeZone() === 'three' || officeZone() === 'two') {
    officeSleep().catch(e => logEvent('sleep', `office sleep failed: ${e.message}`))
    return { ok: true, started: true, location: 'office' }
  }
  if (!insideHouse() && !insideCabinBedroom()) return { ok: false, error: 'not inside' }
  if (insideCabinBedroom()) {
    cabinSleep().catch(e => logEvent('sleep', `cabin sleep failed: ${e.message}`))
    return { ok: true, started: true, location: 'cabin' }
  }
  goToBed('sleep').catch(e => logEvent('sleep', `sleep failed: ${e.message}`))
  return { ok: true, started: true, location: 'farm' }
})
registerCommand('auto_food', (args, cmd) => {
  if (typeof args.enabled === 'boolean') foodSafetyEnabled = args.enabled
  if (Number.isFinite(args.min)) foodSafetyMin = args.min
  return { ok: true, enabled: foodSafetyEnabled, busy: foodSafetyBusy, min: foodSafetyMin, baked: countBakedPotatoes() }
})
registerCommand('collect_bake', (args, cmd) => {
  // Force a collection on the next timer tick (also recovers an orphaned
  // furnace batch after a restart, since pendingBake is in-memory only).
  pendingBake.active = true
  pendingBake.doneAt = 0
  return { ok: true, pending: true, baked: countBakedPotatoes() }
})
registerCommand('idle_wander', (args, cmd) => {
  // Programmatic equivalent of the "stand down" / "do your thing" chat
  // commands. Disabling also cancels any in-progress wander and freezes the
  // bot in place, so an experiment can position it without a wander yanking
  // it away. Gates wandering and pen/field joins (idleWanderEnabled).
  if (typeof args.enabled === 'boolean') {
    idleWanderEnabled = args.enabled
    if (!args.enabled) {
      abortGen++
      bot.pathfinder.setGoal(null)
      clearControlStates()
    }
  }
  return { ok: true, enabled: idleWanderEnabled, busy: idleWanderBusy() }
})
registerCommand('auto_greet', (args, cmd) => {
  if (typeof args.enabled === 'boolean') autoGreetEnabled = args.enabled
  return { ok: true, enabled: autoGreetEnabled, greet: getGreetText(), radius: GREET_RADIUS, recent: Object.fromEntries([...greetHistory].map(([k, v]) => [k, new Date(v).toISOString()])) }
})
registerCommand('auto_eat', (args, cmd) => {
  if (typeof args.enabled === 'boolean') {
    if (args.enabled) bot.autoEat?.enableAuto()
    else bot.autoEat?.disableAuto()
  }
  return {
    ok: true,
    enabled: bot.autoEat?.isEating === undefined ? null : !!bot.autoEat?.opts?.eatingTimeout || true,
    opts: bot.autoEat?.opts || null,
  }
})
registerCommand('look_at', (args, cmd) => {
  // Toggle the continuous lookAt-nearest-player behavior, or query it.
  if (typeof args.enabled === 'boolean') lookAtEnabled = args.enabled
  return { ok: true, enabled: lookAtEnabled }
})
registerCommand('routes', (args, cmd) => {
  // List known overland routes and their leg counts.
  return {
    ok: true,
    routes: Object.entries(ROUTES).map(([name, r]) => ({
      name, label: r.label, legs: r.legs.length,
      from: r.legs[0].note, to: r.legs[r.legs.length - 1].note,
    })),
  }
})
registerCommand('walk_route', (args, cmd) => {
  // args: { route, reverse?, legs? } — walk a named route leg by leg.
  // `legs` limits how many legs to attempt, for testing a prefix of the
  // chain without committing to the whole walk.
  const name = args.route || 'farm_to_igloo'
  if (!ROUTES[name]) return { ok: false, error: `unknown route: ${name}`, known: Object.keys(ROUTES) }
  let maxLegs = 0
  if (args.legs !== undefined) {
    maxLegs = Number(args.legs)
    if (!Number.isFinite(maxLegs) || maxLegs < 1) return { ok: false, error: 'legs must be a positive number' }
  }
  return runWalkRoute(name, { reverse: !!args.reverse, maxLegs, fromNearest: !!args.from_nearest })
})
registerCommand('follow', (args, cmd) => {
  // args: { username }  — start following named player. Omit username to stop.
  if (!args.username) {
    followTarget = null; followEntity = null; followChainPos = 0
    bot.pathfinder.setGoal(null)
    sustainResume('follow ended (ctl)')
    return { ok: true, following: null }
  }
  const target = findPlayerEntity(args.username)
  if (!target) return { ok: false, error: `can't see player: ${args.username}` }
  if (taskBusy()) {
    logEvent('follow', `aborting active task: ${activeTask.name}`)
    abortGen++
    bot.pathfinder.setGoal(null)
  }
  sustainPause('follow') // F2: fire duty resumes when the follow ends
  followTarget = args.username
  followEntity = null; followChainPos = 0; lastChainEval = 0
  return { ok: true, following: followTarget }
})
registerCommand('chat_rules', (args, cmd) => {
  return { ok: true, rules: CHAT_HANDLERS.map(r => ({ name: r.name, pattern: r.pattern.source })) }
})
registerCommand('harvest_status', (args, cmd) => {
  return { ok: true, busy: activeTask.name?.startsWith('harvest') ?? false }
})
registerCommand('task_status', (args, cmd) => {
  return { ok: true, ...taskStatus() }
})
registerCommand('wheat_status', (args, cmd) => {
  const scan = scanKnownWheatFields()
  return { ok: true, ...scan, alertReady: wheatReadyState.ready, snoozed: wheatReadyState.snoozed, alertEveryMs: WHEAT_READY_ALERT_MS }
})
registerCommand('wheat_snooze', (args, cmd) => {
  return { ok: true, snoozed: snoozeWheatReadyAlerts('ctl') }
})
registerCommand('potato_status', (args, cmd) => {
  const scan = scanKnownPotatoField()
  return { ok: true, ...scan, keepRaw: SUSTAIN_KEEP_RAW_POTATO, onHand: countOnHand('potato'), baked: countBakedPotatoes() }
})
registerCommand('craft_plant_balls', (args, cmd) => {
  const ingredient = args.ingredient || 'wheat_seeds'
  const keepCount = args.keep ?? 0
  craftPlantBalls({ ingredient, keepCount, maxBalls: Infinity })
    .then(r => logEvent('craft-ctl', `done: crafted=${r.crafted}`))
    .catch(e => logEvent('craft-ctl-error', e.message))
  return { ok: true, started: true, ingredient, keepCount }
})
registerCommand('harvest_potatoes', (args, cmd) => {
  // Right-click is the default. For the legacy left-click brute method,
  // use action 'harvest_potatoes_brute'.
  return startAsync('harvest-potato-rc-error', () => runHarvestPotatoesRightClick({ user: 'ctl' }))
})
registerCommand('harvest_coffee', (args, cmd) => {
  return startAsync('coffee-error', () => runHarvestCoffee({ user: 'ctl' }))
})
registerCommand('coffee_status', (args, cmd) => {
  return {
    ok: true, tiles: coffeeTiles(), ripe: coffeeRipeCount(), beansInPack: packCount(COFFEE_BEAN_TYPE),
    auto: { enabled: coffeeAutoEnabled, busy: coffeeAutoBusy, minRipe: COFFEE_AUTO_MIN_RIPE, cooldownMs: Math.max(0, coffeeAutoCooldownUntil - Date.now()), last: coffeeAutoLast }
  }
})
// {"action":"coffee_auto","args":{"enabled":false}} pauses the automatic watcher.
registerCommand('coffee_auto', (args, cmd) => {
  if (typeof args.enabled === 'boolean') coffeeAutoEnabled = args.enabled
  if (args.reset_cooldown) coffeeAutoCooldownUntil = 0
  return { ok: true, enabled: coffeeAutoEnabled, busy: coffeeAutoBusy, cooldownMs: Math.max(0, coffeeAutoCooldownUntil - Date.now()), last: coffeeAutoLast }
})
// {"action":"stash_eggs"} carries the eggs to the egg chest now.
// {"action":"egg_stash_auto"} → status; args { enabled, reset_cooldown }.
registerCommand('stash_eggs', (args, cmd) => {
  return startAsync('stash-eggs', () => runStashEggs({ user: args.user || 'ctl' }))
})
registerCommand('egg_stash_auto', (args, cmd) => {
  if (typeof args.enabled === 'boolean') eggStashEnabled = args.enabled
  if (args.reset_cooldown) eggStashCooldownUntil = 0
  return { ok: true, enabled: eggStashEnabled, busy: eggStashBusy, eggs: eggCount(), min: EGG_STASH_MIN, cooldownMs: Math.max(0, eggStashCooldownUntil - Date.now()), last: eggStashLast }
})
// {"action":"library_wander"} goes now. {"action":"library_wander_auto","args":{"enabled":false}}
// pauses the once-a-morning automatic outing.
registerCommand('library_wander', (args, cmd) => {
  return startAsync('library-wander', () => runLibraryWander({ user: args.user || 'ctl' }))
})
registerCommand('library_return', (args, cmd) => {
  if (!insideLibrary()) return { ok: false, error: 'not in the Library', last: libraryReturnLast }
  return startAsync('library-wander', () => runLibraryReturn({ user: args.user || 'ctl' }))
})
registerCommand('library_wander_auto', (args, cmd) => {
  if (typeof args.enabled === 'boolean') libraryWanderAuto = args.enabled
  return { ok: true, enabled: libraryWanderAuto, lastDay: libraryWanderLastDay, last: libraryWanderLast, busy: activeTask.name === 'library_wander' }
})
registerCommand('harvest_potatoes_brute', (args, cmd) => {
  return startAsync('harvest-potato-error', () => runHarvestPotatoes({ user: 'ctl' }))
})
registerCommand('bake_potatoes', (args, cmd) => {
  return startAsync('bake-potato-error', () => runBakePotatoes({ user: 'ctl' }))
})
registerCommand('eat', (args, cmd) => {
  return eatSomething()
    .then(msg => ({ ok: true, msg, food: bot.food }))
    .catch(e => ({ ok: false, error: e.message }))
})
registerCommand('bake', (args, cmd) => {
  const mode = 'both'
  startAsync('bake-error', () => runBake(mode))
  return { ok: true, started: true, mode }
})
registerCommand('stash_unknown', (args, cmd) => {
  return startAsync('stash-error', () => runStashUnknown())
})
registerCommand('stash_junk', (args, cmd) => {
  const filterNames = Array.isArray(args && args.items) ? args.items : null
  return startAsync('stash-junk-error', () => runStashJunk(filterNames))
})
registerCommand('stash_wheat', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('stash-wheat-error', () => runStashWheat())
})
registerCommand('unjam_hopper', (args, cmd) => {
  if (countOnHand('potato') < 1) return { ok: false, error: 'no raw potatoes on hand' }
  clearJammedHopper()
    .then(ok => logEvent('sustain-hopper', `unjam_hopper (ctl): ${ok ? 'cleared' : 'still jammed'}`))
    .catch(e => logEvent('sustain-hopper', `unjam_hopper (ctl) error: ${e.message}`))
  return { ok: true, started: true }
})
registerCommand('harvest_right_click', (args, cmd) => {
  const half = (args && args.half) || 'all'
  const keepSeeds = !!(args && args.keepSeeds)
  startAsync('harvest-rc-error', () => runHarvestRightClick({ half, keepSeeds }))
  return { ok: true, started: true, half, keepSeeds }
})
registerCommand('keep_fire', (args, cmd) => {
  startAsync('sustain-error', () => runSustainFarm(args && args.user))
  return { ok: true, started: true, sustaining: true }
})
registerCommand('sustain_status', (args, cmd) => {
  return { ok: true, active: sustainState.active, cycles: sustainState.cycles, startedBy: sustainState.startedBy, role: sustainState.role, paused: sustainState.paused, pauseReason: sustainState.pauseReason, duties: [...myDuties()], pendingWork: [...sustainState.pendingWork], crew: Object.fromEntries([...fireCrew].map(([n, c]) => [n, [...c.fields].join('+')])), bees: { nextRoundInS: Math.max(0, Math.round((nextReinasRoundAt - Date.now()) / 1000)), hiveLock: hiveLock.holder, lastNote: reinasState.lastNote } }
})
registerCommand('sustain_stop', (args, cmd) => {
  const was = sustainState.active
  sustainState.active = false
  if (was) announceFireStandDown()
  abortGen++
  return { ok: true, stopped: was }
})
registerCommand('rps_fun', (args, cmd) => {
  return startAsync('rps-fun-error', () => runFunRpsChallenger())
})
registerCommand('deposit_named', (args, cmd) => {
  const names = Array.isArray(args && args.names) ? args.names : []
  if (!names.length) return { ok: false, error: 'names array required' }
  startAsync('deposit-named-error', () => runDepositNamed(names))
  return { ok: true, started: true, names }
})
registerCommand(['deposit_item', 'deposit_wheat'], (args, cmd) => { // generic: deposit any item by name
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  const depositItemName = (args && args.item) || 'wheat'
  const target = (args && args.target === 'chest') ? HARVEST_WAYPOINTS.kitchen_chest : HOPPER
  // Raw grain jams the bio-fuel intake. Refuse
  // up front — depositToHopper would throw anyway, but only into the log.
  if (target === HOPPER && HOPPER_FORBIDDEN.has(depositItemName)) {
    return { ok: false, error: `${depositItemName} jams the bio-fuel intake — use stash_wheat (crafts plantballs first) or pass target:"chest"` }
  }
  const keep = Number.isFinite(args && args.keep) ? args.keep : 0
  ;(async () => {
    try {
      let r
      if (target === HOPPER) {
        r = await depositToHopper(depositItemName, { keep })
      } else {
        await ensureInsideHouse()
        await pathTo(HARVEST_WAYPOINTS.chest_approach, 1, 12000)
        r = await depositQuickMove(depositItemName, target, { keep })
      }
      logEvent('deposit-qm', `deposit_item(${depositItemName}): deposited=${r.deposited} remaining=${r.remaining} rounds=${r.rounds} backedUp=${r.backedUp}`)
    } catch (e) { logEvent('deposit-qm', `deposit_item(${depositItemName}) error: ${e.message}`) }
  })()
  return { ok: true, started: true, item: depositItemName, target: target === HOPPER ? 'hopper' : 'chest', keep }
})
registerCommand('play_record', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  startAsync('jukebox-error', () => runPlayRecord({ title: args.title, color: args.color }))
  return { ok: true, started: true, title: args.title || null, color: args.color || null }
})
registerCommand('stop_record', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('jukebox-error', () => runStopRecord())
})
registerCommand('go_outside', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('go-outside-error', () => runGoOutside())
})
registerCommand('come_inside', (args, cmd) => {
  const wasTask = taskBusy() ? activeTask.name : null
  if (wasTask) {
    logEvent('come-inside', `aborting active task: ${wasTask}`)
    abortGen++
    bot.pathfinder.setGoal(null)
  }
  if (sustainState.active) {
    sustainState.active = false
    logEvent('sustain', 'stopped — come-inside takes priority')
  }
  if (followTarget) {
    logEvent('come-inside', `skipping — follow (${followTarget}) takes priority`)
    return { ok: false, error: 'following', following: followTarget }
  }
  ;(async () => {
    if (wasTask) await sleep(300)
    if (nearCabin() || insideCabinBedroom()) { await cabinEnterBedroom(); return }
    if (inPen()) await runLeavePen()
    await runGoInside()
  })().catch(e => logEvent('go-inside-error', e.message))
  return { ok: true, started: true, aborted: wasTask }
})
registerCommand('cabin_exit', (args, cmd) => {
  if (!insideCabinBedroom()) return { ok: true, inside: false }
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('cabin-exit-error', () => cabinExitBedroom())
})
registerCommand('go_boating', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('go-boating-error', () => runIdleBoating())
})
registerCommand('shear_sheep', (args, cmd) => {
  // Same routine as the "shear the sheep" chat reflex, which helm mode
  // switches off along with the rest of chat.
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  abortGen++
  runShearSheep().catch(e => {
    if (e.name === 'AbortError') return
    logEvent('shear-error', e.message)
  })
  return { ok: true, started: true }
})
registerCommand('go_into_pen', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('go-into-pen-error', () => runGoIntoPen())
})
registerCommand('go_out_of_pen', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('go-out-of-pen-error', () => runGoOutOfPen())
})
registerCommand('bleu_paddle_home', (args, cmd) => {
  // Off the Bleu de Paris by the gangplank, then paddle the boat we came in
  // back to the farm port. args: { boat_id? } (default: the last boat boarded)
  return bleuPaddleHome({ boatId: args.boat_id != null ? Number(args.boat_id) : null })
})
registerCommand('board_bleu', (args, cmd) => {
  // Shore → Bleu de Paris deck via the gangplank corridor.
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  if (onBleu()) return { ok: true, aboard: true, already: true }
  // From the west bank, go by paddle boat — only walk if already on
  // the east shore near the gangplank.
  const pb = bot.entity.position
  if (bot.vehicle || Math.hypot(pb.x - (GANGPLANK_SHORE.x + 0.5), pb.z - GANGPLANK_LINE_Z) > 16) return bleuPaddleOver()
  return gangplankBoard().catch(e => { logEvent('gangplank-error', e.message); return { ok: false, error: e.message } })
})
registerCommand('leave_bleu', (args, cmd) => {
  // Bleu de Paris deck → shore pad via the gangplank corridor.
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  if (!onBleu()) return { ok: true, aboard: false, already: true }
  return gangplankLeave().catch(e => { logEvent('gangplank-error', e.message); return { ok: false, error: e.message } })
})
registerCommand('cabin_to_bed', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('cabin-error', () => cabinSleep())
})
registerCommand('cabin_to_dock', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('cabin-error', () => cabinBedroomToDock())
})
registerCommand('cabin_enter_bedroom', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('cabin-error', () => cabinEnterBedroom())
})
registerCommand('cabin_exit_bedroom', (args, cmd) => {
  if (taskBusy()) return { ok: false, error: 'busy', ...taskStatus() }
  return startAsync('cabin-error', () => cabinExitBedroom())
})
registerCommand('door_strafe', (args, cmd) => {
  // Tune door-traversal strafe without restarting.
  // args: { exit?, enter? (each 'left'|'right'|null); exit_ms?, enter_ms? }
  if (args.exit !== undefined) EXIT_STRAFE = args.exit || null
  if (args.enter !== undefined) ENTER_STRAFE = args.enter || null
  if (args.exit_ms !== undefined) EXIT_STRAFE_MS = Number(args.exit_ms)
  if (args.enter_ms !== undefined) ENTER_STRAFE_MS = Number(args.enter_ms)
  return { ok: true, exit: EXIT_STRAFE, enter: ENTER_STRAFE, exit_ms: EXIT_STRAFE_MS, enter_ms: ENTER_STRAFE_MS }
})
registerCommand('ride_boat', (args, cmd) => {
  const p = bot.entity.position
  const radius = Number(args.radius ?? 8)
  const boats = Object.values(bot.entities)
    .filter(e => e !== bot.entity && e.name === 'boat' && e.position.distanceTo(p) <= radius)
    .sort((a, b) => a.position.distanceTo(p) - b.position.distanceTo(p))
  if (!boats.length) return { ok: false, error: `no boat within ${radius} blocks` }
  const target = boats[0]
  const dist = target.position.distanceTo(p)
  const doMount = () => bot.activateEntity(target)
    .then(() => sleep(500))
    .then(() => {
      const mounted = !!bot.vehicle
      if (mounted && bot.entity?.position) {
        const gap = bot.entity.position.distanceTo(target.position)
        // The server's passenger list is the truth: a mount from ~4.3 blocks
        // is real but our position lags, so trust set_passengers over the gap
        // (2026-10-03 — a real mount was cleared, stranding Roz seated).
        const listed = Array.isArray(target.passengers) && target.passengers.includes(bot.entity)
        if (gap > 4 && !listed) {
          logEvent('ride-boat', `phantom mount — bot is ${gap.toFixed(1)} blocks from boat ${target.id}, clearing vehicle ref`)
          bot.vehicle = null
          return { ok: false, error: `mount appeared to succeed but bot is ${gap.toFixed(1)} blocks from boat — likely a phantom mount` }
        }
      }
      if (mounted) lastBoardedBoatId = target.id
      logEvent('ride-boat', `${mounted ? 'mounted' : 'mount unclear'} boat ${target.id} at ${posStr(target.position)}`)
      return { ok: true, mounted, boat_id: target.id, x: +target.position.x.toFixed(1), y: +target.position.y.toFixed(1), z: +target.position.z.toFixed(1) }
    })
    .catch(e => ({ ok: false, error: `activate failed: ${e.message}` }))
  if (args.walk !== false && dist > 2.5) {
    const { x, y, z } = target.position
    return bot.pathfinder.goto(new goals.GoalNear(x, y, z, 2))
      .catch(e => logEvent('ride-boat', `pathfind failed: ${e.message} — trying activate anyway`))
      .then(() => doMount())
  }
  return doMount()
})
registerCommand('boat_pilot', (args, cmd) => {
  // Pilot by feel, not coordinates. args (all optional):
  //   heading: compass degrees (0=N, 90=E) or a word ("north", "sw")
  //   turn: degrees relative to the current heading (+right / -left)
  //   ms: how long to paddle; throttle: 0..1 (default 1 when paddling)
  //   rate: turn degrees per tick (default 3 ≈ 60°/s; lower = wider sweep)
  //   assume_heading: tell me which way the bow REALLY points (calibration)
  //   hold: true = don't ease off at the end (keep momentum for the next command)
  // With only heading/turn, I turn in place; add ms to paddle.
  if (!pilotSync()) return { ok: false, error: 'not in a vehicle' }
  if (args.assume_heading != null) {
    const a = parseCompass(args.assume_heading)
    if (a == null) return { ok: false, error: `bad assume_heading: ${args.assume_heading}` }
    pilot.yaw = compassToMcYaw(a)
  }
  let goal = null
  if (args.heading != null) {
    const h = parseCompass(args.heading)
    if (h == null) return { ok: false, error: `bad heading: ${args.heading}` }
    goal = compassToMcYaw(h)
  } else if (args.turn != null) {
    goal = normDeg(pilot.yaw + Number(args.turn))
  }
  const ms = args.ms != null ? Number(args.ms) : null
  if (goal == null && ms == null) return { ok: true, calibrated: args.assume_heading != null, ...pilotReport() }
  const throttle = Number(args.throttle ?? (ms != null ? 1 : 0))
  const rate = Number(args.rate ?? BOAT_TURN_RATE)
  return runPilot('pilot', (elapsed) => {
    const aligned = goal == null || Math.abs(wrapDeg(goal - pilot.yaw)) < 0.5
    if ((ms == null || elapsed >= ms) && aligned) return { done: 'done' }
    return { goalYaw: goal, throttle: ms != null && elapsed < ms ? throttle : 0, rate }
  }, { hold: !!args.hold })
})
registerCommand('boat_coast', (args, cmd) => {
  // Ease off: stop paddling and drift to a stop on the current heading.
  if (!pilotSync()) return { ok: false, error: 'not in a vehicle' }
  return runPilot('coast', () => ({ done: 'eased off' }))
})
registerCommand('steer_boat', (args, cmd) => {
  // Legacy: direction forward|left|right for duration_ms. Now a thin
  // wrapper on the pilot (turns gradually, correct heading sign).
  if (!pilotSync()) return { ok: false, error: 'not in a vehicle' }
  const dir = args.direction || 'forward'
  const dur = Number(args.duration_ms ?? 3000)
  const rate = dir === 'left' ? -2 : dir === 'right' ? 2 : 0
  return runPilot(`steer ${dir}`, (elapsed) => elapsed >= dur
    ? { done: 'done' }
    : { goalYaw: normDeg(pilot.yaw + rate), throttle: dir === 'forward' ? 1 : 0.5, rate: Math.abs(rate) })
})
registerCommand('steer_boat_to', (args, cmd) => {
  // Pilot to a coordinate: turn toward it gradually, paddle when aligned,
  // ease in over the last few blocks. args: { x, z, throttle?: 1, range?: 3, rate?: 3 }
  if (!pilotSync()) return { ok: false, error: 'not in a vehicle' }
  return boatSeek([{ x: Number(args.x), z: Number(args.z) }], {
    throttle: Number(args.throttle ?? 1), range: Number(args.range ?? 3), rate: Number(args.rate ?? BOAT_TURN_RATE), label: `to (${args.x}, ${args.z})`
  })
})
registerCommand('steer_boat_route', (args, cmd) => {
  // args: { waypoints: [{x, z}, ...], throttle?: 1, range?: 5, rate?: 3 }
  if (!pilotSync()) return { ok: false, error: 'not in a vehicle' }
  const waypoints = args.waypoints
  if (!Array.isArray(waypoints) || waypoints.length === 0) return { ok: false, error: 'waypoints must be a non-empty array of {x, z}' }
  return boatSeek(waypoints.map(w => ({ x: Number(w.x), z: Number(w.z) })), {
    throttle: Number(args.throttle ?? 1), range: Number(args.range ?? 5), rate: Number(args.rate ?? BOAT_TURN_RATE), label: `route (${waypoints.length} wp)`
  })
})
registerCommand('exit_boat', (args, cmd) => {
  // Dismount and step onto dry land. args: { to?: {x,y,z} landing block
  // (default: nearest dry standing spot within 4), land?: false to just get out }
  return disembark({ to: args.to || null, land: args.land !== false })
})
registerCommand('sail_home', (args, cmd) => {
  // Ocean cabin → farm by boat, ending at the wheat field center.
  // args: { force?: true to start after VOYAGE_LATEST_START }
  return runRiverVoyage(true, { force: !!args.force })
})
registerCommand('sail_to_cabin', (args, cmd) => {
  // Farm → ocean cabin by boat, ending on the cabin dock.
  return runRiverVoyage(false, { force: !!args.force })
})
registerCommand('boat_status', (args, cmd) => {
  const v = bot.vehicle
  if (!v) return { ok: true, in_boat: false }
  pilotSync()
  return { ok: true, in_boat: true, vehicle_id: v.id, vehicle_name: v.name, piloting: !!pilot.session, ...pilotReport() }
})
registerCommand('quit', (args, cmd) => {
  bot.quit()
  return { ok: true }
})

function handleCommand (cmd) {
  const { action, args = {} } = cmd
  const handler = COMMANDS[action]
  if (!handler) return { ok: false, error: `unknown action: ${action}` }
  return handler(args, cmd)
}

const server = net.createServer((sock) => {
  const rl = readline.createInterface({ input: sock })
  rl.on('line', async (line) => {
    let reply
    try {
      const cmd = JSON.parse(line)
      reply = await handleCommand(cmd)
    } catch (e) {
      reply = { ok: false, error: e.message }
    }
    sock.write(JSON.stringify(reply) + '\n')
  })
  sock.on('error', () => {})
})
server.listen(ctrlPort, '127.0.0.1', () => {
  logEvent('ctrl', `control server on 127.0.0.1:${ctrlPort}`)
})
