// THE MINE CLUB's Oracle: a calm voice that steps into a show with the facts,
// like a footnote. It knows only what the installed mod jars say: each mod's
// name, makers and description (mcmod.info), item names (the en_us language
// file), recipes (assets/<modid>/recipes/*.json) and how many there are. It
// also reads IndustrialCraft 2, which keeps its names in
// assets/ic2/lang_ic2/en_us.properties and its crafting recipes in
// assets/ic2/config/shaped_recipes.ini and shapeless_recipes.ini, and Ender
// IO, which keeps its recipes in XML under assets/enderio/config/recipes/. It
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
  names: new Map(),      // display name (lowercase) → [{ modid, id, jar, display }], in folder order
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

// ── IndustrialCraft 2 ────────────────────────────────────────────────────
// Its items are written "ic2:te#batbox", "ic2:re_battery", or for cables
// "ic2:cable#type:tin,insulation:1"; its names are keyed "te.batbox",
// "re_battery", "cable.tin_cable_1".
const IC2_LANG = 'assets/ic2/lang_ic2/en_us.properties'
const IC2_RECIPE_FILES = ['assets/ic2/config/shaped_recipes.ini', 'assets/ic2/config/shapeless_recipes.ini']
function ic2Key (spec) {
  const bare = String(spec).replace(/@.*$/, '').replace(/\*\d+$/, '').replace(/^ic2:/, '')
  const [item, variant] = bare.split('#')
  if (!variant) return item.toLowerCase()
  const cable = /type:(\w+),insulation:(\d+)/.exec(variant)
  return (cable ? `${item}.${cable[1]}_cable_${cable[2]}` : `${item}.${variant}`).toLowerCase()
}
// One recipe line: shaped '"PCP|BBB|PPP" P:OreDict:plankWood C:ic2:… = ic2:te#batbox'
// or shapeless 'OreDict:itemRubber ic2:cable#… = ic2:cable#…'.
function parseIc2Line (line) {
  const m = /^(?:"([^"]+)"\s+)?(.*?)\s*=\s*(\S+)/.exec(line.trim())
  if (!m || line.trim().startsWith(';')) return null
  const out = m[3]
  const count = Number((/\*(\d+)$/.exec(out.replace(/@.*$/, '')) || [])[1] || 1)
  const ingredients = []
  const tokens = m[2].split(/\s+/).filter(Boolean)
  if (m[1]) {
    const key = Object.fromEntries(tokens.map(t => [t[0], t.slice(2)]))
    for (const ch of m[1].replace(/\|/g, '')) if (ch !== ' ' && key[ch]) ingredients.push(key[ch])
  } else ingredients.push(...tokens)
  return { output: ic2Key(out), count, ingredients: ingredients.map(s => s.split('|')[0]) }
}
async function readIc2 (file, jar, meta) {
  const items = []
  for (const line of (await unzip(['-p', file, IC2_LANG])).split('\n')) {
    const m = /^([a-z0-9_.]+)\s*=\s*(.+)$/.exec(line.trim())
    // Item names only: no tooltips, messages or texts with placeholders.
    if (m && !/\.(?:info|tooltip|desc|description|msg|message|gui|mode)\b/.test(m[1]) && !/%|\\n/.test(m[2]) && m[2].length <= 40) items.push({ key: m[1], display: m[2].trim() })
  }
  const recipes = []
  for (const f of IC2_RECIPE_FILES) for (const line of (await unzip(['-p', file, f])).split('\n')) { const r = parseIc2Line(line); if (r) recipes.push(r) }
  const mod = {
    jar, modid: 'ic2', name: meta?.name || 'IndustrialCraft 2',
    authors: Array.isArray(meta?.authorList) ? meta.authorList.filter(Boolean) : [],
    description: meta?.description || '', recipeFiles: [], recipeCount: recipes.length, ic2Recipes: recipes, seeds: 0, saplings: 0,
  }
  return { mod, items }
}
function ic2IngredientName (spec) {
  if (/^OreDict:/.test(spec)) return oreWords(spec.slice(8))
  if (/^ic2:/.test(spec)) return index.idToName.get(`ic2:${ic2Key(spec)}`) || ic2Key(spec).replace(/^.*\./, '').replace(/_/g, ' ')
  return String(spec).replace(/@.*$/, '').replace(/^[^:]+:/, '').replace(/_/g, ' ')
}
function ic2Recipe (mod, item) {
  const r = mod.ic2Recipes.find(x => x.output === item.id)
  if (!r) return null
  const counts = new Map()
  for (const spec of r.ingredients) { const n = ic2IngredientName(spec); if (n) counts.set(n, (counts.get(n) || 0) + 1) }
  return { text: listWords([...counts].map(([name, n]) => plural(name, n))), names: [...counts.keys()], count: r.count }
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
  if (entries.includes(IC2_LANG)) found.push(await readIc2(file, jar, meta))
  const eio = found.find(f => f.mod.modid === 'enderio')
  if (eio && entries.some(e => e.startsWith(EIO_RECIPE_DIR))) await readEnderIo(file, entries, eio.mod)
  return found
}

const BUILD_WORKERS = 8
function build () {
  if (index.ready) return Promise.resolve()
  if (index.building) return index.building
  index.building = (async () => {
    let jars = []
    try { jars = fs.readdirSync(MODS_DIR).filter(f => f.endsWith('.jar')) } catch {}
    // Jars are read a few at a time and merged in folder order, so items that
    // share a name keep the same order whatever order the reads finish in.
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
        if (!index.names.has(low)) index.names.set(low, [])
        index.names.get(low).push({ modid: mod.modid, id, jar: mod.jar, display: it.display })
        index.idToName.set(`${mod.modid}:${id}`, it.display)
      }
    }
    index.ready = true
  })()
  return index.building
}

// ── Words ────────────────────────────────────────────────────────────────
// ── Ender IO ─────────────────────────────────────────────────────────────
// Recipes are XML files in assets/enderio/config/recipes/ (its examples/
// folder holds optional variants a server may copy in, so it is not read).
// Each <recipe> holds one of <crafting> (a grid or a shapeless list),
// <alloying> (the Alloy Smelter), <sagmilling> (the SAG Mill) or
// <enchanting> (the Enchanter: so many of an item per level of an
// enchantment). An ingredient names an alias from aliases.xml (DARK_STEEL),
// an ore dictionary entry (ingotIron) or an item id (minecraft:book).
const EIO_RECIPE_DIR = 'assets/enderio/config/recipes/'
const EIO_MACHINES = { alloying: 'Alloy Smelter', sagmilling: 'SAG Mill' }
const xmlAttr = (tag, name) => (new RegExp(`\\b${name}="([^"]*)"`).exec(tag) || [])[1]
async function readEnderIo (file, entries, mod) {
  const files = entries.filter(e => e.startsWith(EIO_RECIPE_DIR) && e.endsWith('.xml') && !e.slice(EIO_RECIPE_DIR.length).includes('/'))
  const aliases = new Map()
  const recipes = []
  for (const f of files) {
    const text = (await unzip(['-p', file, f])).replace(/<!--[\s\S]*?-->/g, '')
    for (const a of text.matchAll(/<alias\b[^>]*>/g)) aliases.set(xmlAttr(a[0], 'name'), xmlAttr(a[0], 'item'))
    for (const m of text.matchAll(/<recipe\b([^>]*)>([\s\S]*?)<\/recipe>/g)) {
      if (/\bdisabled="true"/.test(m[1])) continue
      const kind = /<(crafting|alloying|sagmilling|enchanting)\b/.exec(m[2])?.[1]
      if (!kind) continue
      const inputs = [...m[2].matchAll(/<(?:item|input)\b[^>]*>/g)]
        .map(t => ({ name: xmlAttr(t[0], 'name'), amount: Number(xmlAttr(t[0], 'amount') || 1) })).filter(i => i.name)
      if (kind === 'enchanting') {
        const ench = xmlAttr(/<enchantment\b[^>]*>/.exec(m[2])?.[0] || '', 'name')
        if (ench && inputs.length) recipes.push({ kind, enchantment: ench, inputs })
        continue
      }
      // Sure outputs only: a SAG Mill's chance drops are extras.
      const outputs = [...m[2].matchAll(/<output\b[^>]*>/g)]
        .filter(t => !xmlAttr(t[0], 'chance') || Number(xmlAttr(t[0], 'chance')) >= 1)
        .map(t => ({ name: xmlAttr(t[0], 'name'), amount: Number(xmlAttr(t[0], 'amount') || 1) })).filter(o => o.name)
      if (outputs.length && inputs.length) recipes.push({ kind, inputs, outputs })
    }
  }
  mod.eio = { aliases, recipes }
  mod.recipeCount = recipes.length
}
// An Ender IO ingredient in words: aliases first (the last of a list, the
// plain one: "ingotConstructionAlloy,ingotIron" is iron), then ids, then the
// ore dictionary.
function eioName (mod, spec) {
  let s = String(spec).replace(/^(?:oredict|item|block):/, '')
  if (mod.eio.aliases.has(s)) s = mod.eio.aliases.get(s).split(',').pop().replace(/^(?:oredict|item|block):/, '')
  if (s.includes(':')) {
    const [modid, id] = s.split(':')
    return index.idToName.get(`${modid}:${id}`.toLowerCase())?.toLowerCase() || id.replace(/^(?:item|block)_/, '').replace(/_/g, ' ')
  }
  // Ender IO's own ore entries ("itemMachineChassi", "gearDark") carry its
  // item names: "item_material.machine_chassi" is Industrial Machine Chassis.
  const snake = s.replace(/^item(?=[A-Z])/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()
  if (snake.length > 3) {
    for (const [key, name] of index.idToName) if (key.startsWith('enderio:') && (key.endsWith(`.${snake}`) || key.endsWith(`:${snake}`))) return name.toLowerCase()
    for (const [key, name] of index.idToName) if (key.startsWith('enderio:item_material.') && key.includes(snake)) return name.toLowerCase()
  }
  return oreWords(s)
}
function eioRecipe (mod, item) {
  const display = item.display.toLowerCase()
  const r = mod.eio.recipes.find(x => x.outputs?.some(o => `${o.name}`.toLowerCase() === `enderio:${item.id}` || eioName(mod, o.name) === display))
  if (!r) return null
  const counts = new Map()
  for (const i of r.inputs) { const n = eioName(mod, i.name); if (n) counts.set(n, (counts.get(n) || 0) + i.amount) }
  const out = r.outputs.find(o => `${o.name}`.toLowerCase() === `enderio:${item.id}` || eioName(mod, o.name) === display)
  return { text: listWords([...counts].map(([name, n]) => plural(name, n))), names: [...counts.keys()], count: out?.amount || 1, machine: EIO_MACHINES[r.kind] || null }
}
// The Enchanter recipe for an enchantment named in a line ("looting",
// "fire protection"), longest names first.
function eioEnchantIn (text) {
  const mod = index.mods.find(m => m.eio)
  if (!mod) return null
  const low = String(text).toLowerCase()
  const hits = mod.eio.recipes.filter(r => r.kind === 'enchanting')
    .map(r => ({ r, words: r.enchantment.replace(/^.*:/, '').replace(/_/g, ' ') }))
    .filter(h => new RegExp(`\\b${h.words}\\b`).test(low))
    .sort((a, b) => b.words.length - a.words.length)
  if (!hits.length) return null
  const { r, words } = hits[0]
  const per = listWords(r.inputs.map(i => plural(eioName(mod, i.name), i.amount)))
  return `In the Ender IO Enchanter, a ${words} book takes a book and quill, lapis lazuli (more for each level) and ${per} for each level, plus experience.`
}
const ORE_PREFIX = { plate: w => `${w} plate`, ingot: w => `${w} ingot`, nugget: w => `${w} nugget`, dust: w => `${w} dust`, gem: w => w, block: w => `${w} block`, plank: () => 'planks', log: () => 'log' }
function oreWords (ore) {
  // HarvestCraft's "listAllheavycream" is any heavy cream.
  if (/^listAll[a-z]/.test(ore)) return String(ore).slice(7).replace(/s$/, '')
  const parts = String(ore).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(' ')
  const [head, ...rest] = parts
  const tail = rest.join(' ')
  if (head === 'stick') return 'stick'
  if (head === 'list' && rest[0] === 'all') return rest.slice(1).join(' ') || 'any'
  if (head === 'dye') return tail ? `${tail} dye` : 'dye'
  // IndustrialCraft's names for the circuit ore entries.
  if (head === 'circuit') return tail === 'basic' ? 'electronic circuit' : tail ? `${tail} circuit` : 'circuit'
  if (head === 'enderpearl') return 'ender pearl'
  // "ballMud" is a mud ball.
  if (head === 'ball') return tail ? `${tail} ball` : 'ball'
  if (head === 'item' && rest[0] === 'skull') return 'mob head'
  if (head === 'item') return tail || head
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
const UNCOUNTED = new Set(['obsidian', 'wool', 'glass', 'sand', 'gravel', 'redstone', 'clay', 'string', 'leather', 'paper', 'sugar', 'gunpowder', 'flint', 'cobblestone'])
function plural (word, n) {
  if (n === 1 || UNCOUNTED.has(word) || /(?:dust|powder|quartz|lazuli)$/.test(word)) return `${n} ${word}`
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
  if (mod.ic2Recipes) return ic2Recipe(mod, item)
  if (mod.eio) return eioRecipe(mod, item)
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
// Items that share a name are answered first from IndustrialCraft 2,
// Railcraft, Tinkers' Construct or Construct's Armory; another mod's version
// only when the line names that mod, or when none of those has the item. An
// answer from another mod, for a shared name, says whose it is.
const DEFAULT_MODS = ['ic2', 'railcraft', 'tconstruct', 'conarm']
function preferredHits (hits, named) {
  if (named) {
    const own = hits.filter(h => h.modid === named.modid && h.jar === named.jar)
    if (own.length) return own.map(h => ({ ...h, sayMod: true }))
  }
  const shared = new Set(hits.map(h => h.modid)).size > 1
  const ranked = hits.map((h, i) => [DEFAULT_MODS.includes(h.modid) ? 0 : 1, i, h]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2])
  return ranked.map(h => (shared && !DEFAULT_MODS.includes(h.modid)) ? { ...h, sayMod: true } : h)
}
// Items the Oracle never answers about: their recipes are of no use here, and
// their names are everyday words ("well") that set off a footnote nobody asked for.
const NEVER_ANSWER = new Set(['well'])
function itemsIn (text) {
  const named = modIn(text)
  const words = String(text).toLowerCase().replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter(Boolean)
  const found = []
  const used = new Set()
  for (let n = 4; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if ([...Array(n).keys()].some(k => used.has(i + k))) continue
      let phrase = words.slice(i, i + n).join(' ')
      if (NEVER_ANSWER.has(phrase) || NEVER_ANSWER.has(phrase.replace(/s$/, ''))) continue
      let hit = index.names.get(phrase)
      if (!hit && phrase.endsWith('s')) hit = index.names.get(phrase.slice(0, -1))
      if (!hit) continue
      // Every mod that names the item, in folder order: the first with a
      // recipe answers.
      found.push(...preferredHits(hit, named))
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
// When several mods have an item of that name, the answer says whose it is.
function recipeSentence (item, r) {
  if (r.machine) return `In Ender IO's ${r.machine}, ${article(item.display).toLowerCase()} ${item.display.toLowerCase()} is made from ${r.text}${r.count > 1 ? `, and makes ${r.count}` : ''}.`
  const mod = item.sayMod ? index.mods.find(m => m.modid === item.modid && m.jar === item.jar) : null
  if (mod) return `In ${mod.name}, ${article(item.display).toLowerCase()} ${item.display.toLowerCase()} is made from ${r.text}${r.count > 1 ? `, and makes ${r.count}` : ''}.`
  return `${article(item.display)} ${item.display.toLowerCase()} is made from ${r.text}${r.count > 1 ? `, and makes ${r.count}` : ''}.`
}

// An answer when someone asks the Oracle: a recipe, a count, or a maker.
async function answer (text, recent = []) {
  await build()
  const low = String(text).toLowerCase()
  const mod = modIn(text) || recent.map(modIn).find(Boolean)
  if (mod && /\bhow many\b/.test(low)) {
    return `${mod.name}, as installed here, holds ${(mod.recipeCount ?? mod.recipeFiles.length).toLocaleString('en-US')} recipes, ${mod.seeds} kinds of seed and ${mod.saplings} saplings.`
  }
  if (mod && /\b(?:who|made|maker|author|wrote)\b/.test(low) && mod.authors.length) {
    return `${mod.name} was made by ${listWords(mod.authors)}.`
  }
  if (/\benchant/.test(low)) { const e = eioEnchantIn(text); if (e) return e }
  for (const line of [text, ...recent.slice().reverse()]) {
    for (const item of itemsIn(line)) {
      const r = await recipeFor(item)
      if (r) return recipeSentence(item, r)
    }
  }
  return eioEnchantIn(text) || 'The Oracle has no record of that.'
}

// A history note for a show whose topic names a mod.
async function historyNote (topicText) {
  await build()
  const mod = modIn(topicText)
  if (!mod) return null
  const by = mod.authors.length ? ` was made by ${listWords(mod.authors)}` : ''
  const what = mod.description ? ` Its own description: "${mod.description.replace(/\s+/g, ' ').slice(0, 120)}"` : ''
  return `${mod.name}${by || ' is installed here'}. It holds ${(mod.recipeCount ?? mod.recipeFiles.length).toLocaleString('en-US')} recipes.${what}`
}

module.exports = { build, checkClaim, answer, historyNote }
