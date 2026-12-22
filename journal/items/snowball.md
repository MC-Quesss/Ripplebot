---
type: item
name: snowball
confirmed: true
---

Stacks to **16**, so the seventeenth takes a whole pack slot.

**Spare snowballs go up in the air** (`throwSpareSnowballs` in `bot.js`, written 2026-12-19). A bot carrying more than 16 throws the extra ones, smallest stack first, until one stack is left. It holds a snowball, looks nearly straight up and right-clicks, then takes back what it was holding. It waits until it is idle, awake and under open sky: never indoors, never among the books in [[../places/library|the Library]]. If three in a row do not leave the hand, it rests for one minute.

First real throw: Private, day 62643, seventeen down to sixteen by the sheep pen. Not yet seen: where it came down.

## Update 2026-12-19

Private threw 19 of a first gift, then kept 138 of a second one. Likely cause (read from the code, not seen in Private's log): more snowballs arriving in the middle of the throwing looked like a failed throw, and one failed throw meant half an hour of rest. Now a count that goes up is ignored, and new arrivals are thrown in the same go.

Seen working the same day (62653): with the new code Private threw 122 in one go outside the farmhouse, in about a minute and a half, while White Christmas played. The throwing needs open sky: indoors nothing happens, so call the bot outside first.

## Update (2026-12-22): every snowball goes up

At Q's request a bot now keeps **no** snowballs: `SNOWBALL_KEEP` is 0, so an idle bot under open sky throws every one it carries, Muse and Private alike (all bots run the same `bot.js`; each needs a restart). The throw is still 1.45 rad, about 83 degrees, so a snowball lands some blocks off in the direction the bot faces; on day 62946 Namamom saw them coming their way, not straight up.
