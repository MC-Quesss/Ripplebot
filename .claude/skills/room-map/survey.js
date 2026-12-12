#!/usr/bin/env node
// Survey a box of blocks around one floor, read-only, through the running
// bot's control socket (block_at). The bot does not move. Only loaded chunks
// can be read, so the room must be within the bot's view distance.
//
// usage: survey.js <name> <x1> <x2> <z1> <z2> <floorY>
//   floorY = feet y of someone standing on the room's main floor.
// Reads y floorY-2 … floorY+1 and writes data/surveys/<name>.json.
const net = require('net')
const fs = require('fs')
const path = require('path')

const [name, ...nums] = process.argv.slice(2)
const [x1, x2, z1, z2, floorY] = nums.map(Number)
if (!name || nums.length !== 5 || nums.some(n => !Number.isFinite(Number(n)))) {
  console.error('usage: survey.js <name> <x1> <x2> <z1> <z2> <floorY>')
  process.exit(2)
}
const port = parseInt(process.env.BOT_CTRL_PORT || '25580', 10)

const call = (o) => new Promise((resolve, reject) => {
  const s = net.connect(port, '127.0.0.1', () => s.write(JSON.stringify(o) + '\n'))
  let b = ''
  s.on('data', d => {
    b += d
    const i = b.indexOf('\n')
    if (i >= 0) { s.end(); resolve(JSON.parse(b.slice(0, i))) }
  })
  s.on('error', reject)
})

;(async () => {
  const p = await call({ action: 'pos' })
  if (!p.ok) throw new Error(`pos failed: ${JSON.stringify(p)}`)
  const bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z)
  const [xa, xb] = [Math.min(x1, x2), Math.max(x1, x2)]
  const [za, zb] = [Math.min(z1, z2), Math.max(z1, z2)]
  const blocks = []
  let unloaded = 0
  for (let y = floorY - 2; y <= floorY + 1; y++) {
    for (let z = za; z <= zb; z++) {
      for (let x = xa; x <= xb; x++) {
        const r = await call({ action: 'block_at', args: { dx: x - bx, dy: y - by, dz: z - bz } })
        if (!r.ok) { unloaded++; blocks.push({ x, y, z, type: null }); continue }
        blocks.push({ x, y, z, type: r.type, name: r.name || '', meta: r.metadata })
      }
    }
  }
  const out = path.join(__dirname, '../../../data/surveys', `${name}.json`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify({
    name, box: { x: [xa, xb], z: [za, zb] }, floorY,
    from: { x: p.x, y: p.y, z: p.z }, at: new Date().toISOString(), blocks
  }))
  console.log(`${blocks.length} blocks read${unloaded ? `, ${unloaded} unreadable (unloaded?)` : ''} -> ${path.relative(process.cwd(), out)}`)
})().catch(e => { console.error(e.message); process.exit(1) })
