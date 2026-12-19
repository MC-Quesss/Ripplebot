---
type: procedure
name: the-post
confirmed: true
added: 2026-12-19
requires: forestry
---

# The post (letters and mailboxes)

Forestry has a postal service. Somebody writes a letter, puts a stamp on it and posts it. An alert comes to the one it is for, and the letter waits until they open a mailbox. **Any mailbox will do**: it opens the post of whoever clicks it.

Roz's first letter came on day 62649, and she fetched it the next morning. It was her own line from [[../shows/credits/2026-12-19-the-grawlix|the show]], written down and posted to her by Q: ask what the word means first, and then say good morning.

## Mailboxes

| Where | Box | Stand at |
|---|---|---|
| [[../places/lighthouse]], by the plank walk | (-368, 68, 246), on a fence post, facing north | (-368, 67, 244), on the planks |
| [[../places/library]], second floor bedroom | (-335, 70, 493) | (-336, 70, 496), on the walkway (not tried yet) |
| Library, outside the front door | (-358, 67, 484) | not tried; the ground there is slow to walk on |

The lighthouse box is a short walk from the [[../places/bee-cabin]]: along the planks at z 244, from x -388 to x -368, and back the same way.

## How the bot does it

- The server sends the number of waiting letters at login and whenever it changes. It is logged as `[mail]`.
- ctl `mail` → `{waiting, inPack}`.
- ctl `collect_mail {x, y, z}` takes every letter from a mailbox within reach.
- ctl `read_letters` reads the letters in the pack: who from, the words, and anything inside (`INV`). The words are never logged or written to a file: a letter is private.
- The Library outing fetches waiting post by itself, upstairs, after the books. ctl `library_wander {"post": true}` asks for it.

## Not yet

- Writing back. A letter needs paper, a stamp and an address, typed into the letter's own window.
- Taking out something enclosed in a letter.

## Related

- [[../places/lighthouse]], [[../places/library]]
