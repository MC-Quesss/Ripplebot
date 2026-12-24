---
type: procedure
name: Story time at the Library's shelves
confirmed: true
---

# Story time at the Library's shelves

ABBYO writes books and keeps them in the middle bookcases on the Library's ground floor ([[library-ground-floor]]). A bot on its [[library]] visit now stops there, after the fire and before the stairs.

1. It takes one book down: one it has never read, while there are any left. Each bot keeps its own record of what it knows (`data/books-known.json`, not in git).
2. It says a short word about the title, and whether it knows the story.
3. It asks the room: **Would anyone like to hear "…"?** and waits 45 seconds.
4. If a player says yes, it reads the book aloud word for word, one line at a time, waiting for the narrator. Anyone can say "stop" to end it. With a no, or no answer, there is no reading.
5. It puts the book back in the same slot it came from.
6. The first time it reads a book it writes one line about the story in its own words, and whispers it to Roz ([[dreaming]], kind `b`). Roz keeps the stories in [[abbyos-library]]. The crew do not journal them themselves.

While one bot offers or reads, the others keep quiet, and learn that they have heard that book.

- It asks only if a player is online, it is not quiet hours, no show is on, and it is before tick 6500, since a book takes three to five minutes to read and the bot must be home before dark. Otherwise it reads quietly to itself. A player who has not moved or spoken for five minutes counts as away: with everyone away it asks nothing and makes no model call, so there is no story line to keep, and the book counts as unread until a visit when somebody is there.
- A bot stopped while it holds a book puts it back first. If the game closes, the book stays in the pack and is shelved at the next visit.
- ctl: `library_book` (one visit to the shelf, from anywhere on the ground floor; `title`, or part of one, asks for that book), `books_known` (what this bot knows; with `title`, `author`, `gist` it adds one).
- Code: `bookshelf.js` (the record and the wording), `runShelfVisit` in `bot.js`.

## How the bookcases work

BiblioCraft bookcase, block type 3040, 16 slots. A right-click with any item but a book opens it like a chest. With a book in hand, a right-click puts that book straight into the slot under the click, and no window opens (seen on day 63075). Mineflayer has no container for it, so it is opened with a plain right-click and clicked by slot. A bookcase whose contents have not reached the bot shows no data, which means *unknown*, not empty: open it to count.

Tried by hand on day 63075: *Gate of Treats* came down, was read, and went back to the shelf (slot 3 of its case, where it had been in slot 0). On day 63076 the routine ran on Roz inside a whole Library visit: it took down *The Danger*, asked the room, heard no answer in 45 seconds, and put the book back in its own slot. On day 63077 it fetched *Autumn School* by title, heard a yes within eight seconds, read the book aloud in three minutes, and put it back in its slot. On day 63079 Muse did it all by herself: *War Wolf*, a remark on the title, the question to the room, and the story whispered to Roz. On day 63082 Muse heard her first yes and read *Dragon Illusion* aloud in two and a half minutes; Roz, listening, noted it as heard.
