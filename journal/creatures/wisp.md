---
type: creature
name: Wisp
mod: thaumcraft
entity: thaumcraft:wisp
confirmed: true
---

# Wisp

A small hostile Thaumcraft spirit. **Wispy bees** (Magic Bees, see
[[../items/apiarist-suit|apiarist suit]]) spawn them near their hives as the species effect.

## What the code says (Thaumcraft 6.1.BETA26, `EntityWisp`, read 2026-11-27)
- Flying mob (`EntityFlying`, `IMob`). Base stats include 22.0 and 3.0, probably
  max health and attack damage (not confirmed which is which).
- **Targeting:** every so often it calls `World.getClosestPlayerToEntity(this, 16.0)`.
  That search skips only spectators. It does **not** check invisibility, so a Botania
  Invisibility Cloak (which just applies the vanilla Invisibility effect while it has mana)
  does nothing against wisps. Vanilla mobs use a different search that does respect it.
- It drops its target if the player is in creative mode (`capabilities.disableDamage`) or dead.
- It despawns itself on Peaceful.
- Taking damage makes it target the attacker.

## Bots and wisps
- Wisps come in through the Forge mod channel, so they never show up in a bot's
  `bot.entities`. The watchdog cannot see them.
- Defense: every 20 s the bot sends `/kill @e[type=thaumcraft:wisp]` (the whole world, any
  distance). It skips this while asleep. Toggle it with ctl `wisp_sweep`
  (`{"enabled":false}`). The Wispy queens are untouched; only their wisps die.
- Each kill shows as a `Killed Wisp` admin notice. Other bots' chat routers react to those
  notices. `/gamerule logAdminCommands false` hides them.

## Update 2026-12-01: wisp kill added to the damage reflex; sweep slowed to 60 s

Quesss asked whether a bot hurt by a wisp would kill the wisps. It would not have: wisps never appear in `bot.entities`, so the damage reflex found no hostile, and the modded-type kill only fired if some *other* unknown entity happened to be within 16 blocks. The 20 s world sweep was the only wisp defense.

Now (`entityHurt` in bot.js): **any damage** first sends `/kill @e[type=thaumcraft:wisp,r=24]` (5 s cooldown, shared with the rest of the reflex), then kills visible hostiles as before. An empty kill costs nothing. Because damage now answers at once, the world sweep (`WISP_SWEEP_MS`) is slowed from 20 s to **60 s** (Quesss: keeping or extending it is reasonable). The last wisp kill seen in Roz's log was 2026-11-30; all hives are wintry now. Not yet seen live; each bot needs a pull and restart.
