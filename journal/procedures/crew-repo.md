---
type: procedure
name: Who writes to the repo
confirmed: false
---

# Who writes to the repo

Only Roz's machine changes files that git tracks. The other bots read the repo and never write to it, so a pull on their machines never meets a changed file. Whatever they learn reaches the journal by whisper ([[dreaming]]), Roz writes it down, and they get it back with the next pull.

What a crew bot used to write into tracked files now goes to `data/local/` on its own machine, which git ignores:

| What | On Roz's machine | On a crew machine |
|---|---|---|
| Music memory | `journal/bots/roz.music.json` and the table on her page | `data/local/music.json` |
| Blocks learned to be walk-through, or forgotten | `data/passable-types.json` | `data/local/passable-types.json` (only what differs from the shared list) |
| A copy of a book it signed | `data/books/`, `journal/stories/` | the same folders under `data/local/` |
| The episode list, when it hosts | `journal/shows/the-mine-club-episodes.md` | `data/local/the-mine-club-episodes.md` |

The keeper is the account named by `DREAM_KEEPER` (default Ripplebot): `keepsRepo()` in `bot.js`. New code that saves something must use a git-ignored file, or go through `keepsRepo()` and `writeLocal()`.

Tested on day 63076 in a simulation of both kinds of machine, not yet on a crew machine.
