// What is worth a whisper on the dream relay: the first time a thing happens.
// Two lines are the same thing when they differ only in counts, coordinates or
// what is in the pack, so a repeat is known by its key. A different outcome (a
// contest lost instead of won), topic, title or place is a different key, and
// so a first. Deaths are always worth telling.
// journal/procedures/dreaming.md, "What is worth a whisper".
const ALWAYS_RE = /^died\b/i

function whisperKey (kind, text) {
  let t = String(text).toLowerCase().replace(/\s+/g, ' ').trim()
  if (kind === 'w') t = t.replace(/^(?:was at|went to) /, '').replace(/ \([^)]*\)$/, '')
  // A story is known by its title and author, however it is retold.
  else if (kind === 'b') t = (t.match(/^".+?" by [^:]+/) || [t])[0]
  else if (kind === 'z') t = t.split('. carrying')[0]
  else if (kind === 'l') t = (t.match(/block type \d+/) || [t])[0]
  // Numbers inside quotes belong to a title or a topic and are kept.
  else t = t.replace(/"[^"]*"|\d+/g, s => s[0] === '"' ? s : '#')
  return `${kind}|${t}`
}

// Remembers keys; first() is true once per key, and always for a death.
class Firsts {
  constructor (keys = []) { this.keys = new Set(keys) }
  first (kind, text) {
    const key = whisperKey(kind, text)
    const known = this.keys.has(key)
    this.keys.add(key)
    return !known || ALWAYS_RE.test(text)
  }

  list () { return [...this.keys] }
}

// A full queue lets go of places and bedtimes first, then of the oldest line.
function trimQueue (queue, max) {
  while (queue.length > max) {
    const i = queue.findIndex(e => e.kind === 'w' || e.kind === 'z')
    queue.splice(Math.max(i, 0), 1)
  }
  return queue
}

module.exports = { whisperKey, Firsts, trimQueue }
