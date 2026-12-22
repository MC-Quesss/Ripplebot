// Castaway scenes: small wordless sketches an idle bot plays at home, whether
// or not anyone is there to see. Each scene is a plan, sometimes a mishap
// ("res-crus", muttered), and then life goes on. Some are everyday, some are
// rare, and the Great Voyage is told one chapter at a time over many days.
//
// No model call is made here. A scene moves only between known places on the
// farm, never digs, places, drops or takes anything, and never hops near
// farmland. Outcomes are read from the world: the sheep really did look away,
// the crewmate really did turn round.
//
// Everything the scenes need from the bot comes in through `d` (see bot.js,
// "Castaway scenes").

const RECENT_MAX = 4 // scenes not to repeat right away
const MUTTER_GAP_MS = 8 * 60_000 // spoken mutters at least this far apart
const MUTTER_QUIET_MS = 15_000 // and never into a conversation
const OUT_UNTIL_TICK = 11000 // outdoor scenes start before this
const VOYAGE_UNTIL_TICK = 9500 // the launch needs more daylight
const DAY_GAP = { ship: 2, voyage: 3 } // rare scenes: world days between two

// A whole chat line that is only a mutter. Other bots never answer it.
// The mutter is printed as a grawlix (@!#?@!) and read aloud as "res-crus"
// (data/pronounce.json); the spelled-out word is still recognized.
const RESCRUS_RE = /^\s*@!#\?@!|^\W*ress?[\s-]?cruss?\b/i
const RESCRUS_LINES = [
  { text: '@!#?@!', weight: () => 30 },
  { text: '@!#?@!, @!#?@!', weight: () => 40 },
  { text: '@!#?@!, @!#?@!, @!#?@!', weight: () => 30 },
]

class SceneOver extends Error {
  constructor () { super('scene over'); this.name = 'SceneOver' }
}

function createCastaway (d) {
  const { bot, places } = d
  const rand = d.random || Math.random
  const state = { recent: [], lastDay: {}, chapter: 0, voyages: 0, ...(d.load() || {}) }
  let lastMutterAt = 0
  let playing = null

  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const between = (lo, hi) => lo + rand() * (hi - lo)
  const tick = () => bot.time?.timeOfDay ?? 0
  const outdoorsOk = () => tick() < OUT_UNTIL_TICK && !bot.isRaining
  const penSheep = () => Object.values(bot.entities)
    .filter(e => e.name === 'sheep' && d.sheepInPen(e.position.x, e.position.z))
  // Crewmates close enough to creep up on: on foot, at this height, in the open.
  const crewNear = () => d.crew().filter(e => {
    const away = dist(e.position, bot.entity.position)
    return away >= 5 && away <= 22 && Math.abs(e.position.y - bot.entity.position.y) <= 1.5 &&
      !e.vehicle && !d.sheepInPen(e.position.x, e.position.z) && !d.houseContains(e.position)
  })

  // The stage: every step checks that the scene may go on, so an order, a
  // task, bedtime or a show ends it at once.
  function stage (live) {
    const s = { wrong: false }
    s.check = () => { if (!live() || !bot.entity) throw new SceneOver() }
    s.beat = async ms => {
      const until = Date.now() + ms
      do {
        s.check()
        await d.sleep(Math.min(200, Math.max(0, until - Date.now())))
      } while (Date.now() < until)
      s.check()
    }
    // True only when the bot really got there.
    s.walk = async (pt, range = 1, ms = 12000) => {
      s.check()
      await d.pathTo(pt, range, ms)
      s.check()
      return dist(bot.entity.position, { x: pt.x + 0.5, z: pt.z + 0.5 }) <= range + 1.5
    }
    // Turn the head over `ms`, the short way round.
    s.turn = async (yaw, pitch = 0, ms = 500) => {
      const y0 = bot.entity.yaw; const p0 = bot.entity.pitch
      const dy = Math.atan2(Math.sin(yaw - y0), Math.cos(yaw - y0))
      const steps = Math.max(1, Math.round(ms / 80))
      for (let i = 1; i <= steps; i++) {
        s.check()
        await bot.look(y0 + dy * i / steps, p0 + (pitch - p0) * i / steps, true)
        await d.sleep(80)
      }
    }
    s.aim = (at, h = 0) => {
      const p = bot.entity.position
      const dx = at.x - p.x; const dz = at.z - p.z
      return [Math.atan2(-dx, -dz), Math.atan2(at.y + h - (p.y + 1.62), Math.hypot(dx, dz))]
    }
    s.face = async (at, h = 0, ms = 500) => s.turn(...s.aim(at, h), ms)
    s.lookRound = async () => {
      const y = bot.entity.yaw
      await s.turn(y + 0.9, 0, 500); await s.beat(between(400, 900))
      await s.turn(y - 0.9, 0, 800); await s.beat(between(400, 900))
      await s.turn(y, 0, 400)
    }
    s.hold = async (key, ms) => {
      s.check()
      bot.setControlState(key, true)
      try { await s.beat(ms) } finally { bot.setControlState(key, false) }
    }
    s.bob = async (n, ms = 250) => { for (let i = 0; i < n; i++) { await s.hold('sneak', ms); await s.beat(ms) } }
    s.hop = async n => {
      for (let i = 0; i < n; i++) {
        if (!d.hopSafe()) return false
        await s.hold('jump', 120)
        await s.beat(650)
      }
      return true
    }
    s.emote = async (name, ms = 1600) => { s.check(); d.emote(name); await s.beat(ms) }
    // It went wrong. A pause, a gesture, sometimes a mutter, and that is all.
    s.oops = async () => {
      s.wrong = true
      await s.beat(between(700, 1300))
      d.emote(['facepalm', 'shrug', 'no'][Math.floor(rand() * 3)])
      mutter()
      await s.beat(1800)
    }
    return s
  }

  function mutter () {
    const now = Date.now()
    if (now - lastMutterAt < MUTTER_GAP_MS || !d.speechOk(MUTTER_QUIET_MS)) return false
    lastMutterAt = now
    return d.say(d.pickRescrus(RESCRUS_LINES))
  }

  // ── The scenes ──
  // where: 'out' (the runner sees the bot outdoors first), 'in' (only when
  // already indoors) or 'here'. when(): could it be played now? run() returns
  // what happened, in the bot's own past tense, for the dream relay; null when
  // nothing worth telling came of it.
  const SCENES = {
    // Laps from the front door to the bend in the path. Not always all of them.
    jog: {
      weight: 3, where: 'out', when: outdoorsOk,
      run: async s => {
        const laps = 3
        const puffed = rand() < 0.4 ? 2 : laps
        for (let i = 0; i < puffed; i++) {
          if (!await s.walk(places.bend) || !await s.walk(places.door)) { await s.oops(); return 'went for a jog and got stuck on the path' }
        }
        await s.turn(bot.entity.yaw, -1.1, 400)
        await s.bob(4, 350)
        if (puffed < laps) { await s.oops(); return 'went for a jog and ran out of puff one lap early' }
        await s.emote('cheer')
        return 'jogged three laps from the front door to the bend in the path'
      },
    },

    // Walks somewhere with great purpose, and cannot think why. Twice.
    forgot: {
      weight: 3, where: 'out', when: outdoorsOk,
      run: async s => {
        const here = bot.entity.position
        const [to, back] = [places.door, places.bend, places.shore, places.fieldEdge]
          .sort((a, b) => dist(b, here) - dist(a, here))
        if (!await s.walk(to)) return null
        await s.beat(800)
        await s.lookRound()
        await s.emote('think', 2500)
        if (!await s.walk(back)) return null
        await s.beat(700)
        await s.emote('point', 1200) // it has come back
        if (!await s.walk(to)) return null
        await s.lookRound()
        await s.beat(1500)
        await s.oops() // it has gone again
        return 'walked somewhere on purpose, forgot why, remembered, went back, and forgot again'
      },
    },

    // Dances, until a player turns up.
    dance: {
      weight: 2, where: 'out', when: () => outdoorsOk() && !d.humanNear(24),
      run: async s => {
        if (!await s.walk(places.door)) return null
        const moves = [
          async () => { const y = bot.entity.yaw; for (let i = 1; i <= 4; i++) await s.turn(y + i * Math.PI / 2, 0, 160) },
          () => s.bob(3, 160),
          () => s.hop(2),
          async () => { for (let i = 0; i < 3; i++) { await s.turn(bot.entity.yaw, -0.5, 130); await s.turn(bot.entity.yaw, 0.2, 130) } },
        ]
        d.emote('headbang')
        const steps = Math.round(between(7, 12))
        for (let i = 0; i < steps; i++) {
          if (d.humanNear(20)) {
            await s.beat(1800) // perfectly still
            await s.turn(bot.entity.yaw, 1.0, 900) // what a nice sky
            await s.beat(1600)
            const who = d.humanNear(20)
            if (who) { await s.face(who.position, 1.6, 900); await s.emote('wave') }
            await s.oops()
            return 'was dancing when someone walked up, and pretended to look at the sky'
          }
          await moves[Math.floor(rand() * moves.length)]()
          await s.beat(150)
        }
        await s.bob(1, 700) // a bow, to no one
        return 'danced by the front door with nobody there'
      },
    },

    // Whoever moves first, loses.
    stare: {
      weight: 2, where: 'out', when: () => outdoorsOk() && penSheep().length > 0,
      run: async s => {
        if (!await s.walk(places.penView)) return null
        const me = bot.entity.position
        const sheep = penSheep().sort((a, b) => dist(a.position, me) - dist(b.position, me))[0]
        if (!sheep) return null
        await s.face(sheep.position, 1.1, 700)
        const at = { x: sheep.position.x, z: sheep.position.z }
        const until = Date.now() + between(12000, 22000)
        while (Date.now() < until) {
          await s.beat(400)
          if (!bot.entities[sheep.id]) return null
          if (dist(sheep.position, at) > 0.8) {
            await s.emote('cheer')
            return 'had a staring contest with a sheep, and won'
          }
        }
        await s.bob(1, 300) // blinked
        await s.turn(bot.entity.yaw, -0.9, 500)
        await s.oops()
        return 'had a staring contest with a sheep, and lost'
      },
    },

    // Counts the flock, and starts again whenever a counted one wanders off.
    count_sheep: {
      weight: 2, where: 'out', when: () => outdoorsOk() && penSheep().length >= 3,
      run: async s => {
        if (!await s.walk(places.penView)) return null
        for (let attempt = 0; attempt < 3; attempt++) {
          const flock = penSheep().slice(0, 12)
          const counted = []
          let lost = false
          for (const e of flock) {
            await s.face(e.position, 0.9, 320)
            await s.turn(bot.entity.yaw, bot.entity.pitch - 0.25, 160) // a nod: that one
            counted.push({ e, x: e.position.x, z: e.position.z })
            await s.beat(250)
            if (counted.some(c => dist(c.e.position, c) > 1.5)) { lost = true; break }
          }
          if (!lost) {
            await s.emote('clap')
            return attempt ? 'counted the sheep, lost count, and got there in the end' : 'counted the sheep, and they all stood still for it'
          }
          await s.oops()
        }
        return 'tried three times to count the sheep, and they would not stand still'
      },
    },

    // Something overhead, just out of reach.
    reach: {
      weight: 2, where: 'out', when: outdoorsOk,
      run: async s => {
        if (!await s.walk(places.corner)) return null
        await s.turn(bot.entity.yaw, 1.3, 700)
        await s.beat(900)
        if (!await s.hop(2)) return null
        await s.beat(900)
        await s.hop(1) // one more, with a run at it
        await s.oops()
        return 'jumped for something overhead and never reached it'
      },
    },

    // Follows a small creature with the eyes until it is gone.
    watch_creature: {
      weight: 2, where: 'out', when: () => outdoorsOk() && d.smallCreatures(10).length > 0,
      run: async s => {
        const seen = d.smallCreatures(10).map(e => ({ e, x: e.position.x, y: e.position.y, z: e.position.z }))
        await s.beat(2000)
        const moved = c => Math.hypot(c.e.position.x - c.x, c.e.position.y - c.y, c.e.position.z - c.z)
        const pick = seen.filter(c => bot.entities[c.e.id]).sort((a, b) => moved(b) - moved(a))[0]
        if (!pick || moved(pick) < 0.7) return null // the rest are ornaments
        const until = Date.now() + 25000
        bot.setControlState('sneak', true)
        while (Date.now() < until && bot.entities[pick.e.id] && dist(pick.e.position, bot.entity.position) < 14) {
          await s.face(pick.e.position, 0.2, 240)
        }
        bot.setControlState('sneak', false)
        await s.emote('wave')
        return 'kept very still and watched a small creature until it had somewhere else to be'
      },
    },

    // Creeps up behind a crewmate. They may turn round.
    creep: {
      weight: 2, where: 'out', when: () => outdoorsOk() && crewNear().length > 0,
      run: async s => {
        const mate = crewNear()[0]
        if (!mate) return null
        const name = d.nameOf(mate)
        await s.walk({ x: Math.floor(mate.position.x), y: Math.floor(mate.position.y), z: Math.floor(mate.position.z) }, 4)
        const away = () => dist(mate.position, bot.entity.position)
        const seesMe = () => {
          const dx = bot.entity.position.x - mate.position.x; const dz = bot.entity.position.z - mate.position.z
          return (-Math.sin(mate.yaw) * dx - Math.cos(mate.yaw) * dz) / (Math.hypot(dx, dz) || 1) > 0.8
        }
        if (away() > 7) return null // they have walked on
        await s.face(mate.position, 1.5, 400)
        const until = Date.now() + 7000
        bot.setControlState('sneak', true)
        bot.setControlState('forward', true)
        let caught = false
        while (Date.now() < until && bot.entities[mate.id] && away() > 2.2) {
          await s.face(mate.position, 1.5, 160)
          if (seesMe()) { caught = true; break }
        }
        bot.setControlState('forward', false)
        if (caught) {
          await s.beat(1200)
          bot.setControlState('sneak', false)
          await s.turn(bot.entity.yaw + 2, 0.9, 800) // was only passing
          await s.oops()
          return `crept up on ${name}, who turned round`
        }
        if (!bot.entities[mate.id] || away() > 3.5) { bot.setControlState('sneak', false); return null }
        await s.beat(2500)
        bot.setControlState('sneak', false)
        await s.emote('wave')
        return `crept up on ${name} and stood there, very pleased, until it was time to go`
      },
    },

    // It is in here somewhere.
    search: {
      weight: 3, where: 'in', when: () => d.insideHouse(),
      run: async s => {
        if (!await s.walk(places.houseCenter)) return null
        for (const spot of [...places.indoorLooks].sort(() => rand() - 0.5)) {
          await s.face(spot, 0, 500)
          if (rand() < 0.5) await s.hold('sneak', 700)
          await s.beat(between(500, 1100))
        }
        await s.turn(bot.entity.yaw + Math.PI, 0, 200) // behind you!
        await s.beat(1000)
        await s.emote('think', 2200)
        await s.oops()
        return 'looked everywhere indoors for something, and never did work out what'
      },
    },

    // Caught in it.
    rain: {
      weight: 6, where: 'here', when: () => !!bot.isRaining && !d.indoors() && tick() < OUT_UNTIL_TICK,
      run: async s => {
        await s.turn(bot.entity.yaw, 1.2, 700)
        await s.beat(1500)
        await s.oops()
        await d.goInside()
        s.check()
        return d.insideHouse() ? 'stood looking up at the rain for rather too long, then ran indoors' : null
      },
    },

    // All the way up the Christmas tree.
    tree: {
      weight: 2, where: 'out', when: () => outdoorsOk() && d.christmas(),
      run: async s => {
        if (!await s.walk(places.corner)) return null
        await s.face(places.tree, 0, 700)
        await s.beat(900)
        await s.face(places.tree, places.tree.height, 3500)
        await s.beat(2500)
        await s.emote('clap')
        return 'looked the Christmas tree all the way up to the top, slowly'
      },
    },

    // Waits at the port for a ship.
    ship: {
      weight: 3, where: 'out', when: () => outdoorsOk() && tick() < VOYAGE_UNTIL_TICK,
      run: async (s, live) => {
        if (!await d.walkPort(true, live)) { if (live()) await d.walkPort(false, live); return null }
        await s.walk(places.port, 0, 8000)
        const east = -Math.PI / 2
        const until = Date.now() + between(20000, 35000)
        let boat = null
        while (Date.now() < until && !boat) {
          await s.turn(east + 0.7, 0.05, 1500)
          await s.turn(east - 0.7, 0.05, 2500)
          await s.beat(800)
          boat = d.boatUnderWay(64)
        }
        if (boat) {
          await s.face(boat.position, 1, 500)
          await s.emote('wave'); await s.hop(2); await s.emote('wave')
          await s.beat(3000)
        } else {
          await s.emote('salute')
          await s.oops()
        }
        await d.walkPort(false, live)
        return boat ? 'waited at the farm port for a ship, and a boat really did go by' : 'waited at the farm port for a ship, and no ship came'
      },
    },

    // The long story: one chapter at a time, days apart, and then again.
    voyage: {
      weight: 5, where: 'here', when: () => outdoorsOk() && tick() < VOYAGE_UNTIL_TICK,
      run: async (s, live) => {
        const chapter = CHAPTERS[state.chapter % CHAPTERS.length]
        const told = await chapter(s, live)
        if (!told) return null
        state.chapter = (state.chapter + 1) % CHAPTERS.length
        if (state.chapter === 0) {
          state.voyages++
          d.moment('set off on the Great Voyage, waved goodbye to the farmhouse, and landed back on the same shore')
        }
        return told
      },
    },
  }

  const CHAPTERS = [
    // 1. The idea.
    async s => {
      if (!await d.goOut() || !await s.walk(places.shore, 2)) return null
      const boat = d.pondBoat()
      if (!boat) return null
      await s.face(boat.position, 0.3, 900)
      await s.beat(3000)
      await s.emote('think', 2500)
      await s.face(places.pond, 0, 900) // the far side
      await s.beat(2000)
      await s.face(boat.position, 0.3, 700)
      await s.emote('yes')
      return 'stood by the pond looking at the boat for a long time, and had an idea'
    },
    // 2. The measurements, which do not agree.
    async s => {
      if (!await d.goOut()) return null
      for (const pt of [places.door, places.fieldEdge, places.bend]) {
        if (!await s.walk(pt)) return null
        await s.turn(bot.entity.yaw, -1.0, 400)
        await s.beat(900)
      }
      await s.emote('yes')
      for (const pt of [places.fieldEdge, places.door]) {
        if (!await s.walk(pt)) return null
        await s.turn(bot.entity.yaw, -1.0, 400)
        await s.beat(900)
      }
      await s.oops()
      return 'paced out the path twice for a voyage, and got two different answers'
    },
    // 3. The provisions.
    async s => {
      if (!d.insideHouse()) await d.goInside()
      s.check()
      if (!d.insideHouse() || !await s.walk(places.pantry, 1)) return null
      await s.face(places.pantryChest, 0.5, 600)
      await s.beat(2500)
      await s.emote('think', 2000)
      await s.emote('yes')
      await s.face(places.door, 1.5, 700) // out there
      await s.beat(2500)
      return 'stood at the kitchen chest deciding what to pack for a voyage, and packed nothing yet'
    },
    // 4. The farewell, and what was forgotten.
    async s => {
      if (!await d.goOut() || !await s.walk(places.door)) return null
      await s.face(places.houseCenter, 1, 700)
      await s.emote('salute'); await s.emote('weep', 2500)
      if (!await s.walk(places.bend)) return null
      await s.beat(1200)
      await s.lookRound()
      if (!await s.walk(places.door)) return null
      await s.face(places.houseCenter, 1, 600)
      await s.emote('wave')
      await s.oops()
      return 'said a long goodbye to the farmhouse, got as far as the bend, and came back'
    },
    // 5. The voyage.
    async s => {
      if (!await d.goOut() || !await s.walk(places.door)) return null
      await s.face(places.houseCenter, 1, 700)
      await s.emote('wave')
      const sailed = await d.boatTrip()
      s.check()
      if (!sailed) { await s.oops(); return null } // the story waits for a better day
      const y = bot.entity.yaw
      for (let i = 1; i <= 4; i++) { await s.turn(y + i * Math.PI / 2, 0, 900); await s.beat(400) } // a new land
      await s.emote('think', 2500)
      await s.face(places.houseCenter, 1, 900) // that farmhouse looks familiar
      await s.beat(2500)
      await s.oops()
      return 'set off on the Great Voyage at last, and discovered the farm'
    },
  ]

  // ── The runner ──
  function dueOn (key) {
    const day = bot.time?.day
    if (!DAY_GAP[key] || state.lastDay[key] == null || typeof day !== 'number') return true
    return day < state.lastDay[key] || day - state.lastDay[key] >= DAY_GAP[key]
  }
  function choices () {
    return Object.entries(SCENES).filter(([key, sc]) =>
      !state.recent.includes(key) && dueOn(key) && (sc.where !== 'in' || d.insideHouse()) && sc.when())
  }
  function pick () {
    if (!bot.entity) return null
    const open = choices()
    let r = rand() * open.reduce((n, [, sc]) => n + sc.weight, 0)
    for (const [key, sc] of open) { r -= sc.weight; if (r <= 0) return key }
    return open.length ? open[open.length - 1][0] : null
  }
  async function play (key, live) {
    const scene = SCENES[key]
    if (!scene) throw new Error(`no scene "${key}"`)
    if (playing) throw new Error(`already playing "${playing}"`)
    playing = key
    const s = stage(live)
    let told = null
    d.log(`scene: ${key}${key === 'voyage' ? ` (chapter ${state.chapter + 1} of ${CHAPTERS.length})` : ''}`)
    try {
      s.check()
      if (scene.where === 'out' && !await d.goOut()) { d.log(`${key}: could not get outside`); return null }
      s.check()
      told = await scene.run(s, live)
      d.log(told ? `${key}: ${told}` : `${key}: came to nothing`)
      if (told) d.sighting(key, told)
      return { scene: key, told, mishap: s.wrong }
    } catch (e) {
      if (e.name !== 'SceneOver') throw e
      d.log(`${key}: ended early`)
      return null
    } finally {
      for (const k of ['sneak', 'jump', 'forward']) bot.setControlState(k, false)
      state.recent = [...state.recent.filter(k => k !== key), key].slice(-RECENT_MAX)
      if (told && typeof bot.time?.day === 'number') state.lastDay[key] = bot.time.day
      d.save(state)
      playing = null
    }
  }
  return {
    pick,
    play,
    status: () => ({ playing, open: bot.entity ? choices().map(([k]) => k) : [], scenes: Object.keys(SCENES), recent: state.recent, voyage: { nextChapter: state.chapter + 1, of: CHAPTERS.length, completed: state.voyages } }),
  }
}

module.exports = { createCastaway, RESCRUS_RE, RESCRUS_LINES }
