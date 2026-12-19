// THE MINE CLUB's cue phrases, shared by bot.js (the crew on the show) and
// ripple (the narrator, which plays the jingle at the open and the wrap).
const fs = require('fs')
const path = require('path')

// The studio's own host: among the crew, only it opens or books a show.
const STUDIO_HOST = 'roz'

const BOTCAST_RE = {
  invite: /\b(?:guest|join\s+(?:me|us)|come\s+on(?:\s+air)?|be\s+on|on\s+air\s+with)\b[^.!?]{0,40}\b(?:botcast|bot\s*cast|podcast|mine\s+club|the\s+show)\b/i,
  open: /\b(?:welcome\s+(?:back\s+)?to\s+(?:the\s+)?(?:mine\s+club|botcast)|(?<!\b(?:so|when|until|till|if|once|and)\s+)we(?:'?re|\s+are)\s+(?:on\s+(?:the\s+)?air|live)\b(?!\s+(?:when|at|by|tomorrow|before|after|once|for\s+the))|(?:the\s+)?(?:botcast|mine\s+club)\s+is\s+(?:on\s+(?:the\s+)?air|live)|this\s+is\s+(?:the\s+)?(?:mine\s+club|botcast)\b|^\s*a+nd\s+we(?:'?re|\s+are)\s+back\b)/i,
  wrap: /\b(?:that(?:'?s|\s+is)\s+a\s+wrap|this\s+has\s+been\s+(?:another\s+|an?\s+)?episode\s+of\s+(?:the\s+)?(?:mine\s+club|botcast)|thank(?:s|\s+you)\s+(?:all\s+|everyone\s+|so\s+much\s+)?for\s+listening\s+to\s+(?:the\s+)?(?:mine\s+club|botcast)|(?:that(?:'?s|\s+is)|this\s+is|it(?:'?s|\s+is))\s+(?:the\s+)?end\s+of\s+(?:the\s+|our\s+|this\s+|today'?s\s+)?(?:show|botcast|episode)|we(?:'?re|\s+are)\s+off\s+(?:the\s+)?air|thank(?:s|\s+you)?\b[^.!?]{0,40}\bfor\s+(?:being|coming)\s+(?:on\s+(?:the\s+)?(?:show|botcast|mine\s+club)|(?:our|my|the)\s+guest))/i,
  // "Muse, please join me in the studio": a summons to the studio, so always
  // a booking; nothing goes on air until the show opens.
  studio: /\bjoin\s+(?:me|us)\s+(?:up\s+)?(?:in|at)\s+the\s+studio\b/i,
  // "Call in from wherever you like": a remote show. The guests stay where they
  // are and nobody walks to the studio.
  remote: /\b(?:call(?:s|ing)?\s+in|remote(?:ly)?|from\s+(?:where|wherever)\s+you(?:'re|\s+are|\s+like)?|live\s+from\s+the\s+field)\b/i,
  later: /\b(?:in\s+the\s+morning|tomorrow|at\s+(?:dawn|daybreak|sunrise|first\s+light)|first\s+thing|later\s+today|tonight|this\s+(?:morning|afternoon|evening)|before\s+(?:noon|midday|dark|dusk)|later\s+on|in\s+a\s+(?:bit|while))\b/i,
  // "Today: our new voices", "Today's topic: the river", "let's talk about the bees"
  topic: /\b(?:today'?s\s+topic|topic(?:\s+(?:for\s+)?today)?|today|this\s+episode)\s*(?:is\s*)?[:–—-]\s*([^.!?]{3,80})|\b(?:we(?:'?re|\s+are)\s+talking\s+about|let'?s\s+talk\s+about|this\s+episode\s+is\s+about)\s+([^.!?]{3,80})/i,
  // asking the guest to choose: a fresh topic from the bank
  ask: /\b(?:topic|story|vignette|tell\s+(?:us|me|the\s+listeners)|what'?s\s+on\s+your\s+mind|anything\s+(?:else|new)|pick\s+something|next\s+segment)\b/i,
}

// The crew's names, from the persona files.
const CREW_NAMES = new Set()
try {
  for (const f of fs.readdirSync(path.join(__dirname, 'personas'))) {
    if (!f.endsWith('.json')) continue
    try {
      const spec = JSON.parse(fs.readFileSync(path.join(__dirname, 'personas', f), 'utf8'))
      if (spec.name) CREW_NAMES.add(String(spec.name).toLowerCase())
    } catch {}
  }
} catch {}
function looksLikeBot (username) {
  const u = String(username || '')
  return /bot\d*$/i.test(u) || CREW_NAMES.has(u.toLowerCase())
}

// The crew named in a line, whole words, lowercase: one pattern per name,
// built once (the crew is read from personas/ when this module loads).
const CREW_NAME_RES = [...CREW_NAMES].map(n => [n, new RegExp(`\\b${n.replace(/[^a-z0-9]/g, '')}\\b`, 'i')])
function crewNamesIn (message) {
  const text = String(message)
  return CREW_NAME_RES.filter(([, re]) => re.test(text)).map(([n]) => n)
}
// An invite counts only when it names one of the crew: talk about the show in
// general never puts it on air.
function inviteNamesBot (message) {
  return crewNamesIn(message).length > 0
}
// The cue a line carries, if any: wrap, book (an invite for later, or a summons
// to the studio), invite, open.
function botcastCue (message) {
  if (BOTCAST_RE.wrap.test(message)) return 'wrap'
  if (BOTCAST_RE.studio.test(message) && inviteNamesBot(message)) return 'book'
  if (BOTCAST_RE.invite.test(message) && inviteNamesBot(message)) return BOTCAST_RE.later.test(message) ? 'book' : 'invite'
  return BOTCAST_RE.open.test(message) ? 'open' : null
}
// May this speaker open or wrap a show? Players may; of the crew, the studio host.
function canHost (username) {
  return !looksLikeBot(username) || String(username).toLowerCase() === STUDIO_HOST
}

// The Oracle speaks through the studio host's bot, as "Oracle: …". The words
// after the label when the host posted the line; null for anyone else's.
const ORACLE_LINE_RE = /^oracle:\s*/i
function oracleWords (username, text) {
  if (String(username).toLowerCase() !== STUDIO_HOST || !ORACLE_LINE_RE.test(text)) return null
  return String(text).replace(ORACLE_LINE_RE, '').trim() || null
}

// Who a line is said to, among the crew it names. A name used as an address
// (followed by a comma, "?" or "!", or closing a sentence after a comma:
// "Thank you, Muse.") counts over a name merely mentioned ("Muse came back
// first"). The last address before the line's last question wins, and names
// listed together with it ("Muse, Private, are you ready?", "Muse and
// Private!") are addressed too. A line that names crew but addresses none
// goes to the last one named. Lowercase names; empty when it names nobody.
function crewAddressed (message) {
  const text = String(message)
  const q = text.lastIndexOf('?')
  const scope = q >= 0 ? text.slice(0, q + 1) : text
  const hits = []
  for (const [n] of CREW_NAME_RES) {
    const re = new RegExp(`\\b${n.replace(/[^a-z0-9]/g, '')}\\b`, 'gi')
    let m
    while ((m = re.exec(scope))) {
      const after = scope.slice(m.index + m[0].length)
      const before = scope.slice(0, m.index)
      const vocative = /^\s*[,?!]/.test(after) || (/,\s*$/.test(before) && /^\s*[.;]/.test(after))
      hits.push({ n, at: m.index, end: m.index + m[0].length, vocative })
    }
  }
  if (!hits.length) return q >= 0 ? crewAddressed(text.slice(q + 1)) : []
  const voc = hits.filter(h => h.vocative)
  const pool = voc.length ? voc : hits
  const last = pool.reduce((a, b) => (b.at > a.at ? b : a))
  // Names joined to it by a comma or "and" are part of the same address.
  const out = new Set([last.n])
  let edge = last.at
  for (const h of [...hits].sort((a, b) => b.at - a.at)) {
    if (h.at >= last.at) continue
    if (/^\s*(?:,|and|&)\s*$/i.test(scope.slice(h.end, edge))) { out.add(h.n); edge = h.at }
  }
  return [...out]
}

// A line said to every guest at once: "Are you ready, both of you?", "you
// two", "everyone". Read in the sentence that holds the line's last question,
// or its last sentence when it asks nothing.
const GROUP_ADDRESS_RE = /\b(?:both\s+of\s+you|you\s+both|you\s+two|the\s+two\s+of\s+you|all\s+of\s+you|you\s+all|everyone|everybody|both)\b/i
function addressesGroup (message) {
  const text = String(message)
  const q = text.lastIndexOf('?')
  const upTo = q >= 0 ? text.slice(0, q + 1) : text.replace(/[.!\s]+$/, '')
  const sentence = upTo.split(/[.!?](?=\s)/).pop()
  return GROUP_ADDRESS_RE.test(sentence)
}

module.exports = { STUDIO_HOST, BOTCAST_RE, CREW_NAMES, looksLikeBot, crewNamesIn, crewAddressed, addressesGroup, inviteNamesBot, botcastCue, canHost, ORACLE_LINE_RE, oracleWords }
