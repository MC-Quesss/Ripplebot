---
type: observation
name: Festive marble and Santaweave
mod: astralsorcery, botania, stevescarts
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

## The Sock (Steve's Carts)

The mods hold no item called a stocking. The nearest is the Sock, `stevescarts:modulecomponents` 56, with a Stuffed Sock beside it at 57. Read in the code of version 2.4.32.137 on 2026-12-24, not tried in the world.

- Recipe, rows of a 3x3 grid: red wool, red wool, cookie / red wool, red wool, milk bucket / three red wool.
- The recipe loads only when the mod says it is Christmas, and `EventHelper.setupEvents` always sets that to false. "Enable Christmas" and "Persistent Christmas" in `stevescarts.cfg` are read and never used. So the Sock cannot be crafted here on any date.
- How it was meant to work: carry a Sock and sleep in a bed. Once the player is fully asleep (100 ticks), every Sock in the pack becomes a Stuffed Sock (`EventHandlerChristmas.tickEnd`). That check waits on the same switch, so it never runs here.
- A Stuffed Sock is an ingredient of the Gift Storage, a cart chest filled with surprises (dirt, stone, coal, redstone, iron, gold, diamonds). It also takes red and green wrapping paper and a red and a yellow gift ribbon.
- The same switch turns off its other Christmas things: gift ribbons, and stolen presents dropped by monsters.

The show about it: [[../shows/credits/2026-12-24-stockings]].

## A script that brings the Sock back (2026-12-24, not tried yet)

`crafttweaker/04_stockings.zs` in the repo adds three recipes. It goes in the server's `scripts` folder and takes effect at the next server start.

- The Sock, with the mod's own recipe.
- A Sock and a diamond make a Stuffed Sock.
- A Stuffed Sock on its own gives back the diamond, and the Sock stays in the grid to be hung up again.
