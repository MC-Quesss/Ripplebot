// THE MINE CLUB's Oracle: a calm voice that steps into a show with the facts,
// like a footnote. It knows only what the installed mod jars say: each mod's
// name, makers and description (mcmod.info), item names (the en_us language
// file), recipes (assets/<modid>/recipes/*.json) and how many there are. It
// never guesses: with no record, it says so.
//
// The jars are read with the system's unzip, read-only, from ORACLE_MODS_DIR
// (default: the Oceanside instance's mods folder on this Mac). The index is
// built once, in the background, the first time it is needed.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')

const MODS_DIR = process.env.ORACLE_MODS_DIR ||
  path.join(os.homedir(), 'Library', 'Application Support', '.ftba', 'instances', 'oceanside', 'mods')

function unzip (args) {
  return new Promise(resolve => {
    execFile('unzip', args, { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, out) => resolve(err ? '' : out))
  })
}

const index = {
  ready: false,
  building: null,
  mods: [],              // { jar, modid, name, authors, description, recipeFiles: [], seeds, saplings }
  names: new Map(),      // display name (lowercase) → { modid, id, jar, display }
  idToName: new Map(),   // "modid:id" → display name
}

function parseLang (text) {
  const out = []
  for (const line of String(text).split('\n')) {
    // Keys are "item.mod.thing" or "item.mod:thing"; the colon reads as a dot.
    const m = /^(item|tile)\.([A-Za-z0-9_.:]+)\.name=(.+)$/.exec(line.trim())
    if (m) out.push({ key: m[2].replace(/:/g, '.'), display: m[3].trim() })
  }
  return out
}

// One jar's mods and item names; build() merges them into the index.
async function readJar (jar) {
  const found = []
  const file = path.join(MODS_DIR, jar)
  const listing = await unzip(['-Z1', file])
  if (!listing) return found
  const entries = listing.split('\n')
  let info = null
  try { info = JSON.parse(await unzip(['-p', file, 'mcmod.info'])) } catch {}
  const meta = Array.isArray(info) ? info[0] : (info?.modList?.[0] || null)
  const langs = entries.filter(e => /^assets\/[^/]+\/lang\/en_us\.lang$/i.test(e))
  for (const lang of langs) {
    const modid = lang.split('/')[1]
    const recipeFiles = entries.filter(e => e.startsWith(`assets/${modid}/recipes/`) && e.endsWith('.json'))
    const items = parseLang(await unzip(['-p', file, lang]))
    const mod = {
      jar, modid,
      name: meta?.name || modid,
      authors: Array.isArray(meta?.authorList) ? meta.authorList.filter(Boolean) : (Array.isArray(meta?.authors) ? meta.authors : []),
      description: meta?.description || '',
      recipeFiles,
      // Seed items ("cottonseeditem", "corn_seeds") and sapling blocks, by key.
      seeds: items.filter(i => /seeditem$|(?:^|_)seeds?$/i.test(i.key)).length,
      saplings: items.filter(i => /sapling$/i.test(i.key)).length,
    }
    found.push({ mod, items })
  }
  return found
}

const BUILD_WORKERS = 8
function build () {
  if (index.ready) return Promise.resolve()
  if (index.building) return index.building
  index.building = (async () => {
    let jars = []
    try { jars = fs.readdirSync(MODS_DIR).filter(f => f.endsWith('.jar')) } catch {}
    // Jars are read a few at a time and merged in folder order, so the first
    // mod to name an item keeps it, whatever order the reads finish in.
    const results = new Array(jars.length)
    let next = 0
    const worker = async () => {
      while (next < jars.length) {
        const i = next++
        try { results[i] = await readJar(jars[i]) } catch { results[i] = [] }
      }
    }
    await Promise.all(Array.from({ length: BUILD_WORKERS }, worker))
    for (const { mod, items } of results.flat()) {
      index.mods.push(mod)
      for (const it of items) {
        const id = it.key.toLowerCase()
        const low = it.display.toLowerCase()
        if (!index.names.has(low)) index.names.set(low, { modid: mod.modid, id, jar: mod.jar, display: it.display })
        index.idToName.set(`${mod.modid}:${id}`, it.display)
      }
    }
    index.ready = true
  })()
  return index.building
}

// ── Words ────────────────────────────────────────────────────────────────
const ORE_PREFIX = { ingot: w => `${w} ingot`, nugget: w => `${w} nugget`, dust: w => `${w} dust`, gem: w => w, block: w => `${w} block`, plank: () => 'planks', log: () => 'log' }
function oreWords (ore) {
  const parts = String(ore).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(' ')
  const [head, ...rest] = parts
  const tail = rest.join(' ')
  if (head === 'stick') return 'stick'
  if (head === 'list' && rest[0] === 'all') return rest.slice(1).join(' ') || 'any'
  if (head === 'dye') return tail ? `${tail} dye` : 'dye'
  if (head === 'enderpearl') return 'ender pearl'
  if (['crop', 'food', 'tool', 'seed', 'slimeball'].includes(head)) return tail || head
  if (ORE_PREFIX[head]) return ORE_PREFIX[head](tail)
  return parts.join(' ')
}
function ingredientName (ing) {
  if (!ing) return null
  if (Array.isArray(ing)) return ingredientName(ing[0])
  if (ing.ore) return oreWords(ing.ore)
  if (ing.item) {
    const [modid, id] = String(ing.item).split(':')
    return index.idToName.get(`${modid}:${id}`) || String(id || modid).replace(/_/g, ' ')
  }
  return null
}
// Materials counted as they are, not as pieces: "3 obsidian", "4 wool".
const UNCOUNTED = new Set(['obsidian', 'wool', 'glass', 'sand', 'gravel', 'redstone', 'clay', 'string', 'leather', 'paper', 'sugar', 'gunpowder'])
function plural (word, n) {
  if (n === 1 || UNCOUNTED.has(word)) return `${n} ${word}`
  if (/s$/.test(word)) return `${n} ${word}`
  if (/(ch|sh|x)$/.test(word)) return `${n} ${word}es`
  if (/[^aeiou]y$/.test(word)) return `${n} ${word.slice(0, -1)}ies`
  return `${n} ${word}s`
}
function listWords (words) {
  return words.length <= 1 ? (words[0] || '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

// "1 stick and 4 bricks" from a recipe JSON, with the ingredient names.
function describeRecipe (r) {
  const counts = new Map()
  const add = (name, n = 1) => { if (name) counts.set(name, (counts.get(name) || 0) + n) }
  if (Array.isArray(r.pattern) && r.key) {
    for (const row of r.pattern) for (const ch of row) if (ch !== ' ' && r.key[ch]) add(ingredientName(r.key[ch]))
  } else if (Array.isArray(r.ingredients)) {
    for (const ing of r.ingredients) add(ingredientName(ing))
  } else return null
  const parts = [...counts].map(([name, n]) => plural(name, n))
  return { text: listWords(parts), names: [...counts.keys()] }
}

// The recipe that makes an item, from its mod's recipe files. Jars do not
// change while the bot runs, so each answer (or the lack of one) is kept.
const recipeCache = new Map()
function recipeFor (item) {
  const key = `${item.jar}|${item.modid}|${item.id}`
  if (!recipeCache.has(key)) recipeCache.set(key, findRecipe(item))
  return recipeCache.get(key)
}
// A mod's recipes/_constants.json names shared ingredients ("#EMERALD");
// recipes refer to them by that name.
async function recipeConstants (mod) {
  if (!mod.constants) {
    const file = mod.recipeFiles.find(f => path.basename(f) === '_constants.json')
    mod.constants = new Map()
    if (file) {
      try {
        for (const c of JSON.parse(await unzip(['-p', path.join(MODS_DIR, mod.jar), file]))) if (c?.name) mod.constants.set(`#${c.name}`, c.ingredient)
      } catch {}
    }
  }
  return mod.constants
}
function withConstants (r, constants) {
  if (!constants?.size) return r
  const sub = ing => (ing?.item && constants.has(ing.item)) ? constants.get(ing.item) : ing
  return {
    ...r,
    key: r.key ? Object.fromEntries(Object.entries(r.key).map(([k, v]) => [k, sub(v)])) : r.key,
    ingredients: Array.isArray(r.ingredients) ? r.ingredients.map(sub) : r.ingredients,
  }
}
async function findRecipe (item) {
  const mod = index.mods.find(m => m.modid === item.modid && m.jar === item.jar)
  if (!mod) return null
  const id = item.id.replace(/^.*\./, '')
  const files = mod.recipeFiles.filter(f => path.basename(f, '.json').toLowerCase().includes(id))
  const constants = files.length ? await recipeConstants(mod) : null
  for (const f of files.slice(0, 12)) {
    let r = null
    try { r = JSON.parse(await unzip(['-p', path.join(MODS_DIR, mod.jar), f])) } catch {}
    const result = r?.result?.item ? String(r.result.item).split(':')[1] : null
    if (!result || result.toLowerCase() !== id) continue
    const d = describeRecipe(withConstants(r, constants))
    if (d) return { ...d, count: r.result.count || 1 }
  }
  return null
}

// Items named in a line: the longest names first, whole words only.
function itemsIn (text) {
  const words = String(text).toLowerCase().replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter(Boolean)
  const found = []
  const used = new Set()
  for (let n = 4; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if ([...Array(n).keys()].some(k => used.has(i + k))) continue
      let phrase = words.slice(i, i + n).join(' ')
      let hit = index.names.get(phrase)
      if (!hit && phrase.endsWith('s')) hit = index.names.get(phrase.slice(0, -1))
      if (!hit) continue
      found.push(hit)
      for (let k = 0; k < n; k++) used.add(i + k)
    }
  }
  return found
}

// A mod named in a line ("Pam's HarvestCraft", "HarvestCraft").
function modIn (text) {
  const low = String(text).toLowerCase()
  let best = null
  for (const m of index.mods) {
    const full = m.name.toLowerCase()
    const short = full.replace(/^[a-z]+'s\s+/, '')
    if (short.length < 5) continue
    if (low.includes(full) || low.includes(short)) if (!best || full.length > best.name.length) best = m
  }
  return best
}

const MATERIALS = ['iron', 'gold', 'wood', 'wooden', 'stone', 'cobblestone', 'brick', 'bricks', 'clay', 'glass', 'string', 'leather', 'diamond', 'copper', 'tin', 'bronze', 'steel', 'silver', 'wool', 'paper', 'stick', 'sticks', 'planks', 'flint', 'obsidian', 'emerald']
const RECIPE_TALK_RE = /\b(?:made|make|makes|making|craft|crafted|crafting|recipe|takes|need|needs|from|out of|shaped)\b/i
const MATERIAL_RES = MATERIALS.map(w => [w, new RegExp(`\\b${w}\\b`, 'i')])

// A sentence's opening interjection ("well, …", "so, …") is not an item.
const INTERJECTION_RE = /^\s*(?:well|so|oh|ok|okay|now|yes|no|right)\s*,\s*/i

// A correction for a line that names an item's ingredients wrongly, or null.
// Each sentence is checked on its own: the item, the recipe talk and the
// materials must all be in the same sentence.
async function checkClaim (text) {
  for (const sentence of String(text).split(/[.!?;]+/)) {
    const fix = await checkSentence(sentence.replace(INTERJECTION_RE, ''))
    if (fix) return fix
  }
  return null
}
async function checkSentence (text) {
  if (!RECIPE_TALK_RE.test(text)) return null
  const said = MATERIAL_RES.filter(([, re]) => re.test(text)).map(([w]) => w.replace(/s$/, '').replace(/^wooden$/, 'wood'))
  if (!said.length) return null
  await build()
  for (const item of itemsIn(text)) {
    const r = await recipeFor(item)
    if (!r) continue
    const truth = r.names.join(' ').toLowerCase()
    const wrong = said.filter(w => !truth.includes(w) && !(w === 'wood' && /stick|plank|log/.test(truth)))
    if (wrong.length) return recipeSentence(item, r)
  }
  return null
}
function article (word) { return /^[aeiou]/i.test(word) ? 'An' : 'A' }
function recipeSentence (item, r) {
  return `${article(item.display)} ${item.display.toLowerCase()} is made from ${r.text}${r.count > 1 ? `, and makes ${r.count}` : ''}.`
}

// An answer when someone asks the Oracle: a recipe, a count, or a maker.
async function answer (text, recent = []) {
  await build()
  const low = String(text).toLowerCase()
  const mod = modIn(text) || recent.map(modIn).find(Boolean)
  if (mod && /\bhow many\b/.test(low)) {
    return `${mod.name}, as installed here, holds ${mod.recipeFiles.length.toLocaleString('en-US')} recipes, ${mod.seeds} kinds of seed and ${mod.saplings} saplings.`
  }
  if (mod && /\b(?:who|made|maker|author|wrote)\b/.test(low) && mod.authors.length) {
    return `${mod.name} was made by ${listWords(mod.authors)}.`
  }
  for (const line of [text, ...recent.slice().reverse()]) {
    for (const item of itemsIn(line)) {
      const r = await recipeFor(item)
      if (r) return recipeSentence(item, r)
    }
  }
  return 'The Oracle has no record of that.'
}

// A history note for a show whose topic names a mod.
async function historyNote (topicText) {
  await build()
  const mod = modIn(topicText)
  if (!mod) return null
  const by = mod.authors.length ? ` was made by ${listWords(mod.authors)}` : ''
  const what = mod.description ? ` Its own description: "${mod.description.replace(/\s+/g, ' ').slice(0, 120)}"` : ''
  return `${mod.name}${by || ' is installed here'}. It holds ${mod.recipeFiles.length.toLocaleString('en-US')} recipes.${what}`
}

module.exports = { build, checkClaim, answer, historyNote }
