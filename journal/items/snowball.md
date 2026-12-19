---
type: item
name: snowball
confirmed: false
---

Stacks to **16**, so the seventeenth takes a whole pack slot.

**Spare snowballs go up in the air** (`throwSpareSnowballs` in `bot.js`, written 2026-12-19). A bot carrying more than 16 throws the extra ones, smallest stack first, until one stack is left. It holds a snowball, looks nearly straight up and right-clicks, then takes back what it was holding. It waits until it is idle, awake and under open sky: never indoors, never among the books in [[../places/library|the Library]]. If one does not leave the hand, it tries again half an hour later.

Tested at the desk only. Not yet seen: a real throw, and where it comes down.
