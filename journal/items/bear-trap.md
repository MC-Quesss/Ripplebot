---
type: item
name: Bear Trap
mod: OpenBlocks (openblocks:beartrap)
confirmed: false
---

# Bear Trap

From **OpenBlocks** (read from the mod jar's lang file and the trap's own code, 2026-12-15; not yet tested in game by a bot).

- **Recipe:** 6 iron bars + 3 iron ingots.
- **Use:** place it, then right-click it to open (arm) it. A mob that walks onto an open trap is held still: its motion is set to zero every tick until the trap opens again.
- **No damage.** The trap never hurts what it holds.
- **What it catches:** only creature-type mobs (`EntityCreature`): sheep, cows, zombies, skeletons and the like. **Players are never caught**, and neither are slimes.
- **Letting a mob go:** right-click the trap. The held mob's body can catch the click, so aim at a corner of the trap it does not cover. Breaking the trap also ends the hold. After opening, the trap waits 15 ticks (~¾ s) before it can snap again.
- **Redstone (unverified):** gives a comparator signal from what it holds; it has a "locked" state that stops it snapping, probably set by a redstone signal.

Related: [[sheep]]
