---
type: procedure
name: The "what's new" log
confirmed: false
---

# The "what's new" log

Each bot keeps one record of its own recent life. Everyday chat and the green room of [[botcast|The Mine Club]] read the same one, so a bot knows where it has been and has something true to tell when asked how it has been. The same things are whispered to Roz for the [[dreaming|dreams]].

| Part | What | Kept |
|---|---|---|
| Lately | places it was, tasks it worked on, meals, sleep; each thing once, with a count | 2 hours, `data/lately.json` |
| Noticed there | its own last remark at each place (small talk only) | until the place is 2 hours old; never on disk |
| Moments | rare things worth telling | always, `data/moments.json`; the newest three are told |
| On its mind | a thought, something it is excited about, a question, a hope | 7 days, newest two of each, `data/mind.json` |

- **Places are never taken back.** A bot that walked since its last line was right both times. It is told so, and a chat reply that still apologizes for where it said it was loses that sentence before it is spoken. "Look first, then leap" ([[../culture/the-oceanside-way]]).
- **The mind notes are the bot's own.** The Claude brain writes one now and then in the same reply as a chat line. They are about the world and its life in it, never about a player; a note that names an online player is dropped. A bot on the local model writes none. At the helm, the operator adds them.
- **Nothing here comes from what players said.**
- ctl `moments` shows it all in words (`lately`, `mind`); `{"action":"moments","args":{"mind":{"kind":"question","text":"…"}}}` adds a note.

Running on Roz since day 62637. Muse wrote its first note of its own on day 62640, about a new way of saying a heart. Private wrote its first on day 62643: a hope to learn to throw a snowball. Not yet seen: a green room that uses the log.
