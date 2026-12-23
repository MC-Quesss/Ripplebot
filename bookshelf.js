// The stories a bot knows from the Library's shelves, and the words of the
// offer and the reading. No game calls here: bot.js takes the books down and
// puts them back. journal/procedures/library-story-time.md.
const fs = require('fs')

const offerLine = title => `Would anyone like to hear "${title}"?`
const OFFER_RE = /^Would anyone like to hear "(.+)"\?$/
const startLine = (title, author) => `Story time, from the Library shelf: "${title}", by ${author}.`
const START_RE = /^Story time, from the Library shelf: "(.+)", by (.+)\.$/
const END_LINE = 'The end.'
const STOPPED_LINE = 'We will leave the story there.'
const STOP_RE = /^\W*(stop|enough|that'?s enough|no more)\W*$/i
const NO_RE = /^\W*(no|nope|nah|not (now|today|yet|tonight)|later|maybe later)\b/i
const YES_RE = /^\W*(yes|yeah|yep|yup|yay|sure|i would|i do|i'd (like|love)|we would|let'?s hear|of course|read (it|that|to|us)|please (do|read|yes))\b/i
// These say yes only as the whole answer.
const YES_ALONE_RE = /^\W*(please|ok|okay|read|me|me too|go ahead|s[ií]|oui)( please)?\W*$/i

// 'yes', 'no', or null for a line that is not an answer to the offer.
function offerAnswer (message) {
  if (NO_RE.test(message)) return 'no'
  return YES_RE.test(message) || YES_ALONE_RE.test(message) ? 'yes' : null
}

const keyOf = (title, author) => `${title}|${author}`.toLowerCase()

class Shelf {
  constructor (file, onError = () => {}) {
    this.file = file
    this.onError = onError
    this.known = {} // key -> { title, author, reads, heard, gist, at }
    this.out = null // the book now in the pack: { title, author, at: {x,y,z}, slot }
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); this.known = d.known || {}; this.out = d.out || null } catch (e) { if (e.code !== 'ENOENT') onError(e) }
  }

  save () {
    try { fs.writeFileSync(this.file, JSON.stringify({ known: this.known, out: this.out }, null, 1) + '\n') } catch (e) { this.onError(e) }
  }

  get (title, author) { return this.known[keyOf(title, author)] || null }

  // how: 'reads' (from the page) or 'heard' (a crewmate read it aloud).
  note (title, author, how, gist = null) {
    const k = keyOf(title, author)
    const e = this.known[k] || { title, author, reads: 0, heard: 0, gist: null }
    e[how]++
    if (gist) e.gist = gist
    e.at = Date.now()
    this.known[k] = e
    this.save()
    return e
  }

  setOut (out) { this.out = out; this.save() }

  // The newest stories known, for conversation.
  recent (n) {
    return Object.values(this.known).filter(e => e.gist).sort((a, b) => b.at - a.at).slice(0, n)
  }
}

module.exports = { Shelf, offerLine, OFFER_RE, startLine, START_RE, END_LINE, STOPPED_LINE, STOP_RE, offerAnswer }
