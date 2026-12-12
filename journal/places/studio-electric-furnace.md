---
type: place
name: studio-electric-furnace
coords: (-295, 73, 483)
stand_at: (-295, 73, 485)
confirmed: true
added: 2026-12-12
---

# Studio electric furnace (floor two)

An IndustrialCraft 2 **Electric Furnace** in the studio kitchen on floor two, at (-295, 73, 483). It runs on EU from the engine in the basement; there is no fuel slot. Roz stands at (-295, 73, 485), the block in front of it.

- Item id 4096:44 in the pack; placed, it reports as block type 253 meta 1.
- Window: 43 slots. 0 = input, 1 = output, 2 = battery (discharge), 3–6 = upgrades, then the player's inventory at window slots 7–42. Layout is in the IC2 jar at `assets/ic2/guidef/electric_furnace.xml`.
- `open_container` / `deposit_slot` refuse it ("containerToOpen is neither a block nor an entity"). What works: `activate_block` on it (the window stays open), then `click_window` (shift-click is `mode: 1`), `window_slots`, `close_window`.

## First cook — 2026-12-12

A stack of 64 raw potatoes from the farm went in at about 01:30Z and came out as 64 baked potatoes; Roz collected them from slot 1 at 02:05Z. The basement engine powered it the whole time.

## The hum that does not stop

When the furnace finishes with no player nearby, its running sound can keep playing long after the cook is done, and is still going when someone comes back. The fix, with someone present: put one raw potato in the input to start a cook, then take it back out before it finishes. The machine stops, and the sound stops with it. The potato comes back raw and goes back in the pack.

Related: [[office]] (the studio) · [[../procedures/botcast]]
