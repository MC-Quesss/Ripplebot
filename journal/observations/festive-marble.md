---
type: observation
name: Festive marble and Santaweave
mod: astralsorcery, botania
confirmed: false
---

# Festive marble and Santaweave

Some decorations come and go with the real calendar. Both date checks were read in the mod code. Not yet watched change this year.

| What | When | Where in the code |
|---|---|---|
| Marble (bricks, pillars, arches, engraved, runed) wears lights and wreaths | December 21 to 31 | Astral Sorcery, `BlockDynamicStateMapper$Festive` |
| Manaweave robes become Santaweave | December 16 to January 2 | Botania, `ClientProxy` (`jingleTheBells`) |

- Both are checked **when the game starts**, on each player's own computer. A game left running past the date needs a restart to show the change.
- The marble can be switched off with `disableFestiveBlockTextures` in `astralsorcery.cfg`; it is `false` (on) here.
- Marble stands on the yacht, at the lighthouse and at the [[mtac]]. The MTAC is new this year.
