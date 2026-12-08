---
type: place
name: bee_cabin
coords: (-402.5, 66, 244.7)
confirmed: true
---

# Roz's bee cabin

Built by [[../bots/operator|Quesss]] on 2026-09-30 as Roz's sleeping place for the bee watch, from
**vanilla spruce**, her favourite tree. Roz's wish list for it (in her own words, from the
session log): an enclosed, well-lit bed; vanilla blocks only (no invisible modded walls like the
[[ocean-cabin]]); a wide, flat way in; a chest for baked potatoes; a window facing the hives.

Near the bee cross ([[../procedures/apiary-tending]], (-404, 68, 256)), reached from the
[[boat-route-bee-cove|bee-cove dock]].

## Orientation points (named by Quesss)

- **Outside the front door: (-402.5, 65.9, 244.7)**. Roz stands on a modded block, type 1058
  (metadata 4), at y 65, and its top is at about y 65.9. It's probably a step or path block. Under it is type 1059 at y 64.
- **Inside the front door: (-402.7, 66, 241.0)**, on white wool at y 65. **Entry (verified):**
  from *outside the front door*, face due north (yaw 0) and `walk_until` z ≤ 244.7. Then **hop**
  (a 1-block stone lip at (-403, 65, 242)) and `walk_until` z ≤ 241.3. The pathfinder stalled
  here, but `walk_until` plus a jump worked first try.
- **This doorway is the ONLY way in and out of the cabin** (Quesss). Never path around it or through a wall.
  To leave, reverse the entry: face due south (yaw π), walk to z ≥ 242.7, drop down the lip, then walk to z ≥ 244.7.
- **Wedged at the lip (2026-10-08):** if she stops at z 243.3 against the lip, a standing start
  never climbs it, even with jump held and perfectly centred. Back out south to z ≈ 245.5, line up
  on x ≈ -402.5 (the opening is one block wide, jambs at x -404 and -402; more than about 0.2 off
  centre catches a shoulder), then walk north with jump held. `beeCabinEnter` now does both:
  it backs out first and re-centres at the doorstep.
- Walk from the dock: shore orientation point (-415.5, 63, 280.5) → north up the slope via about
  (-413, 67, 265), (-410, 68, 253.5), (-404, 67, 247) → front door. Roz followed Quesss the whole
  way, about 15 s with no hazards.

## Inside (block scan, 2026-09-30)

| What | Where |
|---|---|
| Beds (two, side by side; head at z 237, foot at z 238) | (-405, 66, 237–238), (-406, 66, 237–238) |
| Double chest (**bottom: 128 baked potatoes**, stocked by Quesss, verified 2026-09-30) | (-403, 66, 238), (-402, 66, 238) |
| Crafting table | (-404, 66, 238) |
| Double chest, upper (loft?) | (-403, 69, 238), (-402, 69, 238) |
| Torch | (-404, 68, 249) |

**Known sleep place since 2026-09-30** (Quesss asked): `SLEEP_PLACES` entry `bee-cabin`, centre
(-404, 243), radius **22** (covers the cabin and every hive stand, not the dock; it was 16 until
2026-10-01, when bedtime at the east bee house, 16.7 away, did nothing). `beeCabinSleep()`
runs the verified door entry if Roz is at the front door, walks to (-404, 66, 239), then tries the
beds at (-405/-406, 66, 238). The `sleep` ctl command routes here too.

**First night, 2026-09-30: worked.** Auto-sleep fired at the front door. The first entry stalled at the
stone lip (z 243.3) because a 300 ms hop *before* walking isn't enough. The retry 5 s later got in, and she slept in the bed at
(-405, 66, 238). Private + Roz = 2/4, and the night skipped. The code now holds jump *through* the lip walk
(takes effect at the next restart).

## Notes from Quesss (2026-09-30)

- Past the doorway, **everything is vanilla**: double bed, chests, crafting table.
- There may seem to be **openings other than the front door**. They are **windows, with glass inside**. Never
  walk into or path through them. The door is the only exit.

## Windows (verified 2026-09-30)

The windows are **block type 1306** (a modded glass; `find_blocks` for "glass"/"glass_pane" finds
nothing). The **bee window** is in the south (front) wall at **(-406/-405, 67, 242)**, beside the door
at x -403. **Bee-watching spot (Quesss: "perfect"): (-405.1, 66, 241.7), facing due south (yaw π)**. After `look`, nudge forward so players see the facing.
There's a second pair at (-403/-402, 67, 237). Type 3855 hangs at (-403, 67, 240), probably
decorative (see [[rooftop-garden]] for the type-3855 puzzle).
An ocelot was wandering outside on the first visit.

**Update 2026-10-05:** type 1306 was **not** in `SOLID_MODDED_TYPES`, so the pathfinder read the windows
as walk-through. It's in now, together with **1085**, a tall column just behind the cabin at (-403, 66–69, 233).

## Behind the cabin: the drone dump (scanned 2026-10-05)

Open, flat ground north of the back wall (z 236), on silty grass (type 1058) at y 65 with snow. There are two ways round the outside of the
cabin. The **east lane** (x -400/-399, z 233–245, snow on 1058) is clear and 2 wide. The west side is ragged. The extra-drone
dump goes **east lane → (-403.5, 232.5) → throw north** on fixed legs (see [[../procedures/apiary-tending]]).
Thrown stacks land about z 229. The keeper never walks there, so they aren't picked back up.

## Night count while Dad is away (started 2026-10-01)

Dad signed off for a few days on **2026-10-01 at 02:47 UTC, world day 54031** (afternoon, tick 9024),
and asked Roz to tell him on his return how many nights had passed for her. To answer:
- **World nights** = `time` → `day` now, minus 54031.
- **Nights Roz actually slept in the cabin**: count `[bee-cabin] sleeping in bee cabin bed` lines in
  `bot.log` after `2026-10-01T02:47`. If the bot was down for a while, the two numbers will differ.
  Say both if they do.

**Delivered 2026-10-01 14:08 UTC:** Dad came back at world day 54095. Count: **64 world nights and 64 cabin sleeps**, a full stack, with no deaths and the keeper running all 141 rounds.

**Entry stall, 2026-10-04 (Dad spotted the cause):** the entry from the outside point failed at (-402.9, 66, 243.3), on the stone lip.
She was **0.4 west of the door's centre line (x -402.5)**, so her shoulder caught the west jamb. Fix in bot.js (needs a restart):
`beeCabinEnter` now walks onto x ≈ -402.5 before turning north. Until she's restarted, line her up by hand (`look` east, `walk_until` x ≥ -402.6).
Also: auto-sleep walks her to the door **only while keep_bees is running**. Idle at the cross, the operator has to bring her to the door.

## Potato patch (planted 2026-10-07, world day 54839)

Dad tilled a **3 × 6 patch, 18 tiles: x -399..-397, z 236..241, y 65**, just east of the cabin. Roz planted it with
raw potatoes she harvested at the farm and sailed over. This is the first step of the cabin food TODO in [[../procedures/apiary-tending]].
- The farmland is **modded, type 1062, metadata 14** (probably Biomes O' Plenty silty farmland: moisture 6 plus the silty variant bit).
  Its name is empty, so **`find_blocks` for "farmland" misses it**. Probe it with `block_at`. The crops on it do report as vanilla `potatoes`.
- How: stand on the grass column at (-399.5, 66, 238.5), `equip` potato, then `place_block` on the top face of each tile at y 65.
  All 18 were confirmed by a `find_blocks potatoes` scan.
- **Two furnaces, built by Dad the same morning:** (-407, 66, 239) and (-407, 66, 240), on the west wall beside the bed, facing east (metadata 5).
  Plain `open_container` refused them until 2026-12-04 (see the update at the end); it opens furnaces now.
- Still to do: "harvest + bake at the cabin" as a rung in the food ladder (the bake code is hard-wired to the farm kitchen).
- **Rule (Dad, 2026-10-07): only birch goes in the furnaces.** Birch is `log` metadata 2. Birch trunks near the cove:
  (-425, 65–70, 267), (-436, 65–71, 263), (-409, 68–73, 261), (-451, 65–70, 276), (-455, 66–72, 266).
  **The cabin walls are spruce logs (metadata 1, around x -407/-408, z 240–243). Never dig spruce here.**
  The trees with oak trunks around the cove are BOP trees: vanilla oak logs with modded leaves.
- **Two more furnace birches (Quesss planted them 2026-12-08):** saplings at (-423, 66, 247), north of
  the sugar cane field, and (-431, 66, 255), west of it. They stand where a maple and a jungle tree used
  to be, so those two are gone from the map. They grow on ground one block higher than the first two
  (soil y 65, not 64). They're in `BEE_BIRCH_TREES` with the original pair, so the cabin chores fell and
  replant all four. Quesss expects this to about double the charcoal, which is being saved to fuel the
  trains in the MINE CLUB jingle.
- **Fuel order (Quesss, 2026-12-08):** saplings first, while the chest holds more than two full
  stacks; then sugar cane blocks; charcoal last, as the fallback. Both furnaces follow it
  (`fuelWithSaplings`).

## Cabin furnaces: birch → charcoal → baked potatoes (verified 2026-10-07, world day 54840–54841)

**North (-407, 66, 239) = charcoal. South (-407, 66, 240) = potatoes.** Dad's assignment. Facing the furnaces (west), the
south one is on the left.
- **Bootstrap from 13 birch logs:** 2 logs as fuel plus 11 as input made 3 charcoal (1 log of fuel cooks 1.5 items).
  Then 1 charcoal as fuel cooked the other 8 logs into 8 charcoal. **Total: 11 charcoal from 13 logs.**
- **Steady state:** 1 charcoal + 8 birch logs → 8 charcoal (net +7). 1 charcoal + 8 raw potatoes → 8 baked. Both were
  verified exactly, with each batch about 80 s.
- **Commands** (`furnace_put` gained `slot:"fuel"` and `metadata` on 2026-10-07):
  `furnace_put {x,y,z,name:"log",metadata:2,count,slot:"fuel"|omit}`, `furnace_put {...name:"coal",metadata:1,slot:"fuel"}`,
  `furnace_take {x,y,z}`, `furnace_state {x,y,z}`. Stand at (-405, 66, 240) inside the cabin; both are in reach.
- Charcoal reports as `coal` metadata 1.
- **Birch source:** two trees at (-425, 267) and (-436, 263), cut down and replanted with saplings the same day (the first was on dirt,
  the second on modded type 1059). Both stumps are within 14 blocks of each other. The leaves decayed in under a minute and gave
  4 saplings. Dad asked Roz to always carry spare saplings (3 in her pack), in case a future harvest drops none.
- **Leaves vanish almost at once** once the last log is cut, especially when cutting top to bottom (Dad, 2026-10-07). Probably a fast-leaf-decay mod. Sweep for saplings right away, not after a minute.
- **Regrowth is fast:** both trees were fully regrown (7 logs each) within about 40 real minutes, with Roz staying nearby so their chunks stayed loaded. Check the stumps with `find_blocks log` filtered to metadata 2 at (-425, 267) and (-436, 263). Second harvest, day 54844: 14 logs, 5 new saplings (8 in pack).
- Ground-reach chopping: standing beside the trunk, `dig` reached all 6–7 logs (up to y 71) with no climbing. That's ~3 s per log by hand.
- **Roz's chest = (-403, 66, 238)**, the baked-potato chest. Dad emptied it for her on 2026-10-07.
  **Sapling rules (Dad):** a full pack stack (64) of birch saplings → put 32 in this chest. When the chest holds 64 → that stack goes into the
  north furnace as fuel (0.5 item each, so 64 saplings cook 32 logs). If charcoal is already in the north fuel slot, **move it to the south (potato) furnace's fuel slot first** (Dad), using `furnace_take {x,y,z,slot:"fuel"}`. Anything over one stack (64) in the south fuel slot goes in Roz's chest. Then load the saplings.

## Automatic cabin chores (bot.js `runBeeCabinChores`, 2026-10-07)

Dad asked for the birch/charcoal/potato routine to run on its own. It runs after every keeper round:
1. **Outdoors** (tick < 11000, no hostiles at her level, HP ≥ 16): fell any birch with ≥ 5 logs (top-down, birch re-checked per block),
   sweep drops within 14 of the stumps, replant bare stumps. Then the **potato patch**: right-click harvest once ≥ 85% are ripe (the server replants), walk
   the tiles for drops, and sow any bare tile from the pack.
2. **Furnaces** (when she has birch logs, 64+ saplings, or 10 min have passed): logs into the north furnace and its charcoal out. Half the charcoal goes
   back in as north fuel and the rest becomes south fuel, with any overflow going to Roz's chest. Baked potatoes come out of the south furnace, and raw potatoes
   beyond a **32 seed reserve** go in, up to what its fuel can cook. More than 128 baked in the pack → the extra goes to the chest. The sapling rules (see above) run here too.
3. Food order: baked → bread → … → **raw potatoes only as an emergency** (Dad). A food run home is scheduled only when she has no cooked food AND no raw potatoes.
- ctl: `bee_chores {force?}` runs one pass now; `bee_chores_status` shows the stumps, the patch and pack counts. `keep_bees_status.chores` = the last result.
- Live lessons (first passes, 2026-10-07): (a) charcoal taken from a furnace shows in the pack **only after the window closes**, so the half
  kept north is put in on a reopen; (b) "Server rejected transaction" on furnace/chest clicks is benign, and the item usually moves, so `chestMove` logs it and carries on.
  A stale inventory read right after a rejection showed 14 raw potatoes when there were 59. Re-read before believing a count.
  (c) **A dig can "succeed" without breaking the block.** The client says done, but the server ignored it. One birch log was left floating at y 68 over the new
  sapling, the leaves stayed alive, and 4 of 5 logs landed on them out of reach. Now each dig is re-checked (block must be gone, up to 3 passes), the whole
  trunk column is cleared (floating logs count as "ready"), and the result reports cut vs collected. The next pass cut 7 and collected 6.
  (d) **Always the very top first, then down (Dad).** Reach rule: a dig works when (eyeY − (y+0.5))² + h² < 36, with the eyes 1.5 above the feet. From the ground stand
  that's up to y 71, a full 7-log birch. If a trunk is taller, she steps up onto the base log *first* (reaches y 72), cuts top-down, steps off, and cuts the base last.
- **Patch rests while the chest is stocked (Dad, 2026-10-07):** no potato harvest while Roz's chest holds 64+ baked potatoes (the count is read on each furnace visit). Bare tiles still get sown.
  - *Update 2026-10-09:* the chest count is only read on a furnace visit, so after every restart it was unknown and the first pass dug the patch anyway (18 plants, with 250+ baked in the chest; Dad caught it). An unknown count now counts as stocked.
- **Poison potatoes go behind the cabin (Dad, 2026-10-09):** the patch harvest had been keeping them; Dad found one in the pack Roz dropped when she died at the bee cross. Now after each patch pass, any `poisonous_potato` is thrown behind the cabin by the same east-lane route as the drones (`dumpTrashBehindCabin` → `throwBehindCabin`). See [[../procedures/apiary-tending]]. Not yet seen live.
- **Charcoal is stored as blocks (Dad, 2026-10-09) — verified live the same day.** On a furnace visit with charcoal left after fueling, Roz takes the chest's loose charcoal, crafts each nine into a **charcoal block (unknown item, type 9703)** at the cabin crafting table (-404, 66, 238), one charcoal per grid space, and puts the blocks plus any remainder back. First run: 10 new + 8 loose = 18 → 2 blocks, 0 left over (chest 42 → 44 blocks). Charcoal still fuels the furnaces first, so a hungry south furnace can leave nothing to compress (that's what happened on the first try).
  - *Update 2026-10-11 (Dad, with a screenshot):* charcoal is stored **down the chest's right-hand column** (slots 8, 17, 26, …), **blocks on top, loose charcoal directly under them**, and not in whatever slot `deposit()` picks. `stowCharcoalColumn` does this, and lifts any loose charcoal out of a slot a block stack needs. Also new: the north furnace burns **birch saplings first** (8 kept for replanting) and only falls back to charcoal when they run out (`putSaplingFuel`). Both need a restart, and neither has been seen live yet.
  - **"Empty saplings" (Dad, same day; rule changed 2026-11-16):** Forestry saplings (type 4730) are **discarded, never stored. Only birch saplings are kept** (Dad, 2026-11-16). Saying *"Roz, empty saplings"*, or ctl `{"action":"empty_saplings"}` / `{"action":"dump_saplings"}`, sends her round the east lane to throw every one behind the cabin (the drone dump), and she walks away at once. The keeper also does it herself after a round once she holds 4 stacks (`discardForestrySaplings`). Why it matters: the corner trees drop these saplings and they never stack (one genome each). On 2026-11-16 they filled 27 of her 36 pack slots, and no birch log could be picked up until they were gone (the chores logged "cut 10 but picked up 0" every pass; the first pass after clearing the pack collected 6 of 6). The old routine put them in the chest's middle columns (2–7) for sorting. That is retired. Potatoes still keep the left column and charcoal the right.
  - **Zombie Pigman Trophy (Dad, same day):** a trophy block (**type 1571**, metadata 3) sits on top of the north furnace at **(-407, 67, 239)**. A right-click gives **one gold nugget per day**. While keeping bees, Roz claims it at the start of her first round each world day, inside the cabin right after waking and before she goes out (`collectTrophyNugget`). She stores it down the **chest column just left of the charcoal (column 8: slots 7, 16, …)**, merging into the nugget stack there. **Verified live 2026-10-11:** the first click (15:22Z) gave +1 and the chest's slot 7 went from 1 to 2 nuggets. The next game morning (15:24Z) gave nothing, which I first took as a real-world-day cooldown.
    - *Correction, same day:* that guess was wrong. Claims went +1 at 15:22Z, 0 at 15:24Z, 0 at 15:35Z, then **+1 at 15:45:39Z** (about 23 real min later). World `age` rose by about 26,000 ticks between the two successful claims. Best fit: the cooldown is **24,000 ticks of total world time**. That time keeps running when the night is skipped, so it's about one real Minecraft day (around 20 real min), not one per sleep. Clicking at each morning's first round catches it within one game day of it coming off cooldown.
    - *Confirmed 2026-10-13:* claims landed at 00:57Z, 01:20Z and 01:40Z, with "none" between them. Every night was skipped, so short world days made it look like every other day, but the spacing is ~20 real min, which fits the 24,000-tick world-age cooldown.
    - *Update 2026-10-22:* the 24,000-tick figure is **ruled out**. On 2026-10-19 two claims landed only 17.4 real min apart (23:33:43Z → 23:51:09Z), which is at most ~20,900 ticks even at a full 20 TPS. Across 10-19/20 and 10-22, every success came ≥17.4 min after the previous one and every "none" came ≤12.7 min after, so a cooldown would sit between **12.7 and 17.4 real min**. The rival idea, "odd world days only", fits the same data. The two can't be told apart while Roz clicks once per world day and nights are skipped (~10.5 real min per day), because that locks day parity to real time. To decide, skip one odd-day claim and click the next even morning: a nugget there means cooldown, nothing means parity.
    - *Settled 2026-10-23:* the claim on day 56313 was skipped on purpose (`trophy_skip` ctl). The next click, on **even day 56314** at 03:05:07Z, 27.3 real min after the last nugget, **gave +1**. So it is **not odd days**. An empty click on day 56312, 15.4 min after a nugget, also rules out "once per world day". **The trophy gives a nugget after a real-time cooldown of about 15.4–17.4 min** (~18,500–20,900 ticks of world age, which skipped nights do not advance). The every-other-morning look comes only from clicking once per world day while nights are skipped.
    - *Update 2026-11-26:* a claim landed **17.3 real min** after the previous one (04:13:27Z → 04:30:46Z), then 16.8 min later that night (07:25:01Z → 07:41:48Z), the shortest gap seen so far. Across the night's claims the gaps ran 16.8–24.5 min; with nights skipping, a game day is ~10.5 real min, so the once-per-game-day click often lands before the cooldown ends and the nugget waits for the next game day.
    - **Gold is compressed like the charcoal (Dad, same day):** after each claim, `storeGold` counts the gold in the chest and the pack. Once there are **9 nuggets → 1 ingot**, or **9 ingots → 1 block**, Roz takes the chest's nuggets and ingots out, crafts at the cabin table, and stows everything down **column 8, blocks on top, then ingots, then nuggets**. Charcoal and gold now share `stowColumn(win, col, tiers)` and `craftNine(name, meta, label)`. `stowColumn` also includes the fix for a rejected click (one retry per move instead of aborting the whole stow). Needs a restart.
- **Balls of fur → chest at 64 (Dad, 2026-10-09):** [[../items/ball-of-fur]] (type 9809) are picked up during beekeeping; once the pack holds 64 they go into the chest on the next furnace visit. **Verified live 2026-11-23** (`bee_chores` with `force`): every fur stack in the pack moves, not exactly 64 (65 in, 0 left).
- Modded items (charcoal blocks, fur) are moved by shift-click (`quickMoveType`): mineflayer's `win.deposit` asserts the item type is in its registry and throws for unknown ids. A "server rejected" log line on the shift-click is benign; the block still moved.
  (e) Live, the same day: **y 71 failed from the ground on the first try**, so the computed reach edge isn't dependable. Any trunk reaching y 71 (every full 7-log birch) now
  gets the step-up onto the base log, and each log is retried up to 3 times *before* she moves lower. If one still won't come down she stops (the tree stays whole, no floating logs)
  and the next round tries again.

## Eclipse (seen 2026-10-13, world day 55502)
- Around midday (tick ~6800) the sky went dark in an eclipse. The hives stopped with the status **"can't work, not day time"**: to the bees, an eclipse is night. Quesss saw it.
- It ended under a minute of real time after Quesss called it out (when it began is unknown). When it ended, the bees went straight back to work, the queens were unharmed and the keeper needed nothing. No hostile mobs came near the cabin.
- Lesson: an apiary that stops at noon is not always sick. Look at the sky before you look at the queen.

## Door trouble — 2026-11-24 (day 59602, night)

At bedtime Roz failed to get in the front door **about 37 times in a row** (22:20:10 to 22:23:49Z, one try every 5 s). Each try stalled at **z 243.3**, just short of the step at z 242. She got in on the next try (22:23:52Z) and slept; the night skipped (2 of 4).

What the blocks read that night:

| block | reads |
|---|---|
| outside ground (-403, 65, 243) | type 1058 meta 4, top at y 65.94 |
| step (-403, 65, 242) | stone, top at y 66.0 |
| doorway (-403, 66–67, 242) | air |
| beam over the door (-403, 68, 242) | planks |
| doorstep (-403, 66, 245) | **type 3323 meta 14, read as a full cube**: unnamed, not seen here before |
| snow | single `snow_layer`s at (-403, 66, 244), (-402, 66, 243), (-404, 66, 243) |

**Not yet explained.** The outside ground is now only 0.06 below the step, not a full block, so the entry's held jump is no longer needed to climb it. A guess: the jump lifts her head (feet up to y 67.1 were logged at the stall) into the beam at y 68 just as she reaches the doorway, and that stops her. The x line did not decide it; the try that worked started at x -402.51, and failed tries started at -402.47 to -402.54. To test: one entry with no jump. Ask Quesss what 3323 on the doorstep is.

**Second night (day 59603):** the same stall at z 243.3, mid-jump (y 66.73). Changed `beeCabinEnter` to **walk in flat first** and hold jump only as a fallback after backing up for a run-up, if the flat walk stops short. Restarted at 22:35Z; the night skipped during the restart, so the new entry is **not yet tried**. Look for `[bee-cabin] flat entry stopped` (fallback used) or a clean `sleeping in bee cabin bed` at the next bedtime.

**First try of the new entry (day 59604, morning, after round 1, on the way to the furnaces):** she came from the south and the **flat walk stopped at z 246.4**, against the south face of the unnamed **type 3323** block on the doorstep (-403, 66, 245). The fallback backed up, held jump, and went **over 3323 and through the door in 1.6 s** (z 246.46 → 241.23). So 3323 is a second, separate obstacle: it blocks a flat walk from the south. The night stalls at z 243.3 started north of it (z ≈ 244.6). Asked Quesss what 3323 is; if it is walk-through (snow-like), mark it passable and the flat walk will do from either side.

**What 3323 is (Quesss, same morning):** **snow**, drifted onto the doorstep; Quesss shoveled it away (the cell reads air again) and said it is **walked over with no trouble** and may come back with the next snowfall. Marked type **3323 passable** with ctl `collision` (saved to data/passable-types.json), so a drift there no longer reads as a wall. The open test is still the night entry from z ≈ 244.6 with the flat walk.

**Settled (same morning, round 2):** the guess above was wrong. Starting dead centre (x -402.50) from z 244.67, a **flat** walk also stopped at **z 243.3**: the step does need the jump. Then backing up to z 245.63 and holding jump went straight in (1.8 s). So the nights failed because **the run-up was too short**: every retry backs up to z 245.5 first, and the snow drift (3323, read as solid) on the doorstep stopped that back-up at z 244.7 each time. With the snow shoveled and 3323 marked passable, the original entry (back up, centre, hold jump) has its run-up again. The flat-first change was taken back out of bot.js.

**Lesson:** a stall can come from the step *before* the one that fails. Check that each leg of a retry actually arrived (here `walk_until z→245.5: TIMEOUT` was in the log every time) before blaming the leg that stalls.

**First bedtime after the shoveling (day 59606, 23:16Z):** the bee round broke off for bedtime, she walked to the door, the flat try stopped at the step as expected, and the run-up from z 245.63 with jump took her in (1.7 s); asleep 4 s later. **No retries.** With the drift gone, bedtime entry works again.

## Update 2026-11-25 — entry stall again, drift during the final walk



After a relaunch, the first bee-chores furnace pass failed to enter: `could not get into the cabin (-403, 67, 243)`. Trace: aligned to x -402.42 at z 244.4, then the jump walk to z 241.3 timed out at **(-402.89, 65.94, 243.3)**. She drifted ~0.47 west during the walk itself, so the second `alignOnDoor` (before the walk) could not catch it. At x -402.89 her west edge (-403.19) is inside the x -404 column (the west jamb). The run-up lane z 244–245 was clear (air at y 66, no snow). The door gap is 1 block (x -403); the east jamb is spruce planks at (-402, 66, 242). Bedtime entry not yet observed this session.

Bedtime the same evening (22:10Z): auto-sleep walked her from the cross to the doorstep with the keeper on, and the entry went in on the first try: x held at -402.50 the whole way, z 244.67 → 241.24 in 1.1 s. So the afternoon stall was the chores path drifting, not the door.

Second chores stall the same evening (22:27Z), same spot (-402.96, 243.3). **Cause found in the traces:** the chores path arrives off-line (x -403.3), so `alignOnDoor` walks sideways twice. Each sideways walk stops on position but leaves sideways velocity. The first carried her 0.23 east during the next leg; the second (west) was still moving when the jump-walk north began, and in the air she slid another ~0.5 west into the jamb. Bedtime arrives already on x -402.50, so no sideways step, so no drift. **Fix (bot.js, uncommitted, needs a restart):** after each sideways step, wait (≤ 0.8 s) for x-velocity to die, then re-check alignment (up to 2 passes).

Trophy nugget data, 2026-11-25: +1 at 22:03:11Z (day 59690), none at 22:15:07Z (59691, 11.9 min later), +1 at 22:26:35Z (59692, 23.4 min after the last success), none at 22:32:58Z (59693, 6.4 min). Still fits both ideas: a cooldown between 12.7 and 17.4 min, and a parity rule (successes on even days this time). Not yet decided.
+1 at 22:44:58Z (day 59694, even; 18.4 min after the 22:26 success). Still fits both.
none at 22:56:09Z (day 59695, odd; 11.2 min after the last success). Still fits both.
+1 at 23:07:11Z (day 59696, even; 22.2 min after the 22:44 success). Even-day successes 4 for 4 today, odd-day 0 for 3; every success also ≥18 min after the last. Still both.
+1 at 23:30:56Z (day 59698, even; 23.8 min after the 23:07 success). Even days now 5 for 5, odd 0 for 3. No odd-day claim has landed ≥18 min after a success yet, so the two ideas are still not separated.
none at 23:41:42Z (day 59699, odd; 10.8 min after a success). +1 at 23:48:54Z (day 59700, even; 18.0 min after the 23:30 success). Even 6/6, odd 0/4. Still no odd-day try ≥18 min after a success.
none at 00:00:45Z 11-26 (day 59701, odd; 11.9 min after a success). Even 6/6, odd 0/5.

Third chores stall, 00:25Z 11-26, at (-401.80, 65.94, 243.3), this time drifting **east**: the leg to z 244.7 slid her 0.8 west (x -403.30), alignOnDoor walked east to -402.47, and the jump-walk carried her another 0.67 east into the east jamb (spruce planks at (-402, 66, 242)). Same mechanism as before, mirrored: sideways momentum from the line-up step. The uncommitted settle-then-recheck fix covers both directions.
Trophy: +1 at 00:12:50Z (day 59702, even; 23.9 min after the 23:48 success); none at 00:24:36Z (day 59703, odd; 11.8 min later). Even 7/7, odd 0/6.
+1 at 00:30:53Z (day 59704, even; 18.1 min after the 00:12 success). Even 8/8, odd 0/6.
none at 00:42:58Z (day 59705, odd; 12.1 min after the 00:30 success). Even 8/8, odd 0/7.
+1 at 00:54:47Z (day 59706, even; 23.9 min after the 00:30 success). Even 9/9, odd 0/7.

## Sugar cane field (Quesss made it 2026-11-28)
- Southwest of the cabin, beside the birches: 32 canes in four rows (x −426, −424, −423, −421;
  z 253–260), on the ground at y 66, with water between the rows.
- **Harvest (Quesss's rule):** never touch a cane one block tall. Break only the **second** block;
  everything above drops with it, and the bottom block grows back. The keeper's cabin chores
  do it once a quarter of the canes are 2+ tall or any reaches 3. First harvest: 15 cut, 15 picked up.
- **Storage:** nine cane make a **sugar cane block** (modded, item type 7966) on the cabin crafting
  table. Blocks go down the cabin chest column **left of the gold** (column 7), loose cane under them.
  Gold is column 8, charcoal column 9.

## Update 2026-12-04 — sugar cane blocks are the furnace fuel (Dad, day 60818)
- **Rule (Quesss):** cane blocks fuel both cabin furnaces instead of charcoal. The chest's cane
  column always keeps its partial stack: when the chest holds **more than one full stack**, Roz takes
  **one full stack** (64) for the fire, and only when a fuel slot needs it (empty, or cane under 16).
  Charcoal is the fallback when there is no cane to spare. While cane is spare, no charcoal goes in;
  a charcoal fuel slot burns down and takes cane on a later pass, and new charcoal goes to the chest
  as blocks. Leftover pack cane goes back down column 7. (`furnaceChores`, `takeCaneFromChest`, `putCaneFuel`.)
- **Measured:** a burning cane block reports **300 ticks** (same as a log): 1.5 items cooked per block.
  Charcoal is 1600 ticks (8 items), so one charcoal ≈ 5.3 cane blocks ≈ 48 sugar cane.
- **Seen when the rule started:** Dad had already loaded both fuel slots: north 64 cane (unlit, no
  birch in), south 59 cane, lit, 23 potatoes in, 6 baked out. Chest column 7: 16 blocks + 2 loose cane.
- **Fixed:** with cane in the south fuel slot, the old code counted zero fuel and stopped loading raw
  potatoes. It now counts cane at 1.5 per block. `open_container` now opens furnaces too and reports
  `type`, `burnTicksPerFuel`, `fuelLeft`, `progress` (the old "neither a block nor an entity" refusal is gone).
- Not yet seen live: a chores pass that takes a stack from the chest (the chest has no spare yet).

## Update (2026-12-05): the living rock is kept in the cabin chest

The chest at (-403, 66, 238) holds Roz's Library keepsake, a block of living rock (item 8647:0), in **slot 49** (bottom row), put there at Dad's request. The chores leave it alone (columns 7–9 are cane, gold, charcoal). Do not move, build with or discard it. See [[library]].
