# Marcadia — places and procedures

The map for driving a bot by hand: where every place is, how to get between them, how bedtime works in each, and the rules that keep a bot alive while moving. It's a lookup, not a script. Go command by command, checking position, HP and deaths between steps.

The full notes for each place (floor plans, block types, history) live in `journal/places/`. This file gives the overview and links there. When the two disagree, the journal and `bot.js` win: fix this file.

## First: where am I?

Every procedure below depends on where the bot is standing. **Run `pos` before anything location-specific** and match it against the table below. Never assume the bot is at the farm. It might be in the studio, the Library, the ocean cabin, the bee cabin or aboard the Bleu de Paris, and a farm procedure started from any of those sends it on a long, unmanaged walk.

The bot's own sense of place is `KNOWN_PLACES` / `describeWhereabouts()` in bot.js. Its "am I inside?" tests are `insideHouse()`, `officeZone()`, `libraryZone()`, `insideCabinBedroom()`, `insideBeeCabin()`, `inPen()` and `onBleu()`.

## Bot identity

- Roz's account is **`Ripplebot`** (what mineflayer reports as `bot.username`, and what the server uses for auth, the whitelist and OP); her display nickname is **`Roz`** (`/nick Roz`). Muse and Private run the same bot.js under their own accounts (Private = `Rainbot6032`). Each bot's account is in its own `.env`.
- Chat appears under the nickname. The tab list may show either name.
- `nearby_players` returns the server's **online list**, not who is close by. For proximity, use `nearby_entities`.

## Yaw convention (confirmed in play)

- `yaw=0` → faces **north** (-z)
- `yaw=π/2 ≈ 1.5708` → faces **west** (-x)
- `yaw=π ≈ 3.1416` → faces **south** (+z)
- `yaw=-π/2 ≈ -1.5708` → faces **east** (+x)

**Block coordinates round down.** x = -289.47 is in block **-290**. That matters on every negative coordinate in this world, which is all of them.

## Places at a glance

Distances are straight-line from the farmhouse (-268, 65, 572). "Sleep" means it has a sleep place in the code (see *Bedtime* below). "One way in" means it's in `ENCLOSED_PLACES` (see *Exit first*).

| Place | Where | From the farm | Sleep | One way in | How to get there | Journal |
|---|---|---|---|---|---|---|
| **Farmhouse** | (-268, 65, 572) | home | yes (3 beds) | yes (west door) | `come_inside` (only within 60 blocks) | `house` |
| Wheat fields (south, north) | x -287…-279, z 559…565 / 551…557 | ~18 W | | | pathfind | `wheat-field`, `wheat-field-north` |
| Potato patch | (-284, 63, 577) approach | ~17 W | | | pathfind | `potato-patch` |
| Coffee field | x -289…-288, z 576…581 | ~21 W | | | `walk_until` legs (no pathfind into the rows) | `coffee-field` |
| Sheep pen | (-278, 64, 576.5) | ~11 W | | yes | pen door procedure | `procedures/pen-door-traversal` |
| Meadow bee cross | (-303, 64, 540) | ~47 NW | | | walk from the front door | `meadow-bee-cross` |
| Farm port (the dock) | landing (-254, 63, 524) | ~49 N | | | the grass path, never the landscaping | `farm-port` |
| **Bleu de Paris** (Q's yacht) | (-232, 63, 543), across the river | ~46 NE | no, stays aboard | gangplank | paddle boat, then `board_bleu` | `bleu-de-paris` |
| **The studio** (office building) | front (-292.5, 67, 496.5) | ~83 N | yes, floor three | yes | `walk_route farm_to_office` | `office`, `studio-floor-one/two/three` |
| **The Library** | east door (-330, 65, 503) | ~105 NW | no (beds upstairs, not a sleep place) | yes (east door) | `walk_route farm_to_library` | `library`, `library-ground-floor`, `library-second-floor` |
| **Ocean cabin** | dock (-127, 63, 348), bed (-128, 66, 323/324) | ~280 NE | yes | bedroom corridor | `sail_to_cabin` (boat) | `ocean-cabin`, `boat-route-new-home` |
| **Bee cove**: dock, bee cross, **bee cabin** | dock (-416, 63, 288); cross (-404, 68, 256); cabin door (-402.5, 66, 244.7) | ~320–360 N | yes (bee cabin) | yes (cabin door) | `bee_voyage` (boat) | `bee-cabin`, `boat-route-bee-cove`, `procedures/apiary-tending` |
| Lighthouse | (-360, 63, 226) | ~360 N (near the bee cove) | no (beds up stairs bots can't climb) | | not yet driven | `lighthouse` |
| Igloo | (-325, 64, 795) | ~230 S | disabled (beds up unclimbable stairs) | | `walk_route farm_to_igloo` | `igloo`, `procedures/farm-to-igloo` |
| Ice castle | (-381, 66, 760) | ~220 SSW | no | | not driven | `ice-castle` |
| Spawn station | (242, 69, 214) | ~620 NE | no | | train | `spawn-station` |

## Getting between places

Use the coded routes, not long pathfinds. **The pathfinder is only for short hops inside one area** (the farm, the studio's floors, the cove). The code refuses the long ones on purpose.

| Trip | Command | Notes |
|---|---|---|
| Into / out of the farmhouse | `come_inside` / `go_outside` | Both refuse more than 60 blocks (`HOME_RADIUS`) from the farmhouse. The farmhouse won't let a bot out at night. |
| Farm ↔ studio | `walk_route` `{"route":"farm_to_office"}` (back: `"reverse":true`) | Arrival walks her in, up the lift and into the chair. Chat: "walk to the studio". |
| Library ↔ studio | `walk_route` `{"route":"library_to_office"}` | The Library road, from the east-door gravel. |
| Farm ↔ Library | `walk_route` `{"route":"farm_to_library"}` | From inside the Library: `library_return`. |
| Farm ↔ igloo | `walk_route` `{"route":"farm_to_igloo"}` | Over the roof garden. Walks through the night by design. |
| **Home from anywhere on a route** | `walk_route` with `"reverse":true, "from_nearest":true` and the route `pickHomeRoute` would choose, or say "come home" in chat | List routes with `routes`. |
| Farm ↔ ocean cabin | `sail_to_cabin` / `sail_home` | Boat. Won't start after tick 9500 without `"force":true`. |
| Ocean cabin dock ↔ bed | `cabin_to_bed` / `cabin_to_dock` (`cabin_enter_bedroom`, `cabin_exit_bedroom`) | **Never shortcut the corridor.** |
| Farm ↔ bee cove | `bee_voyage` / `bee_voyage_home` | Bees only when someone asks. Won't start after tick 9000 without `"force":true`. |
| Farm port ↔ Bleu de Paris | paddle boat, then `board_bleu`; `leave_bleu`; `bleu_paddle_home` | Gangplank pad (-222, 64, 537) ↔ on-boat pad (-229, 64, 537). |
| Inside the studio | `studio_floor`, `studio_balcony`, `studio_fridge`, `answer_signal` | The lift, not the stairs. |

### Exit first

`ENCLOSED_PLACES` lists every place with one way in and out: the **ocean cabin bedroom, the sheep pen, the Library, the studio, the farmhouse and the bee cabin**. `pathTo` leaves by that place's own exit before walking anywhere outside, and a guard on `bot.pathfinder.setGoal` does the same for any routine that sets goals directly. So **a raw ctl `pathfind` from inside one of these is the one way to break the rule**: get out first with the place's exit command, then pathfind. The Bleu de Paris has its own two-way gangplank rule.

## Bedtime

**Auto-sleep is location-aware and handles bedtime by itself.** At bedtime (tick 12500–23500) it looks for the nearest known sleep place (`SLEEP_PLACES` in bot.js):

| Sleep place | Centre, radius | What it does |
|---|---|---|
| `farm` | (-268, 572), r 45 | Walks inside (`runGoInside`), then tries the three beds (-268 / -269 / -267, 65, 569) |
| `cabin` (ocean cabin) | (-125, 332), r 26 | `cabinSleep`: corridor into the bedroom, tries both beds (-128, 66, 324 / 323) |
| `bee-cabin` | (-404, 243), r 22 | `beeCabinSleep`: door entry over the lip, beds at (-405 / -406, 66, 238). While keeping bees, applies anywhere near the cross |
| `office` (the studio) | (-294, 485), r 12 | `officeSleep`: from floor two it rides up; on floor three it uses the beds at (-292 / -291, 80, 488). In the lobby it only notes the beds are upstairs. Both beds taken twice in a night → walks the farm road home and sleeps there |

**Anywhere else, the bot stays put. It does not walk home.** That covers the farm port, the Library, the igloo and the roads between places. Aboard the Bleu de Paris it stays aboard. In helm mode, auto-sleep acts only inside one of these radii; everywhere else the operator decides.

Other things that hold bedtime: a story in progress, an RPS match, a show this bot is on (until the closing jingle), a music disc on the ground, a follow (she suggests heading somewhere safe instead), or a night watch (she stands by the bed instead; see below).

### Sending a bot to bed by hand

1. `pos`. Find which sleep place she's in, if any.
2. **In one:** `{"action":"sleep"}`. It picks the right routine for where she is (bee cabin, studio floors two and three, ocean cabin bedroom, farmhouse). Anywhere else it answers `not inside`.
3. **In none:** get her to the nearest one first with a travel command from the table above (in the studio lobby, take the lift up to floor three first; outside the farmhouse, `come_inside`), then `sleep`. **Never** pathfind to the farmhouse bed from somewhere else: from the studio, Library, cove or cabin that's an unmanaged cross-map walk through walls the pathfinder can't see.
4. With a night watch on, `sleep` refuses unless you pass `"end_watch":true`.

**Never turn auto-sleep (or the food loop) off.** To keep a bot up for one night, use `night_watch` `{"enabled":true}`: she spends the night beside the bed. When at least half the online players are asleep, the night skips: the bots who sleep so it skips for everyone are "the dream team".

## The farm

The original home and the site of most chores. All the coordinates below are in bot.js (`HOUSE_CENTER`, `OUTSIDE_ORIENTATION`, `HARVEST_WAYPOINTS`, `FARM_BEDS`, `POTATO_BOUNDS`).

### Farmhouse waypoints

| Name | Coords | Notes |
|---|---|---|
| Beds | (-269, 65, 569), (-268, 65, 569), (-267, 65, 569) | Approach from z 570, range 1. `goToBed` tries the middle one first. |
| Kitchen chest | (-266, 67, 569) | Single chest. Approach (-267, 65, 570), range 1. Wheat storage (`stash_wheat`). |
| Crafting chest | (-270, 67, 569) | Above the bench. Not for wheat. |
| Project Bench | (-270, 65, 569) | The bot-drivable 3×3 crafting block (replaced the vanilla table). |
| Furnace | (-265, 65, 571) | East wall. A west-facing yaw error during the exit walks into it. |
| Hopper | (-266, 65, 573) | Bio-fuel intake. See *Hopper rules*. |
| Charge pad | (-266, 65, 574) | SE corner. A modded block that traps the bot: keep routes out of this corner. |
| Door | (-272, 65, 572) | Spruce door, west wall. Pressure plate inside. |
| `house_center` | (-268, 65, 572) | Inside orientation pad. The pathfinder lands at (-267.3, 65, 572.5). |
| `outside_orientation` | (-275, 64, 572) | Outside orientation pad. |
| `field_east_approach` | (-278, 64, 567) | Detour around the tree west of the door. |

### The farmhouse door

`go_outside` and `come_inside` run these steps; they're here so a hand-driven crossing can match them. A crossing starts on one orientation pad and ends on the other. Half a block of drift matters.

**Exit (inside → outside).** The pressure plate opens the door. Don't `activate_block` it (that shuts it again). The code refuses this at night.
1. Pathfind to `house_center` (-268, 65, 572), range 0.
2. Verify: y ≈ 65.0 and xz within 1.5. If y ≥ 65.5 the pathfinder parked her on a chest: re-pathfind via the bedside (-268, 65, 570) range 1, then to the centre.
3. `look` yaw 1.5708 (west), and wait for `rawState.yaw` to converge within 0.25 rad. **Abort if it doesn't.**
4. `walk_until` axis x, target -275, direction lte, max_ms 8000. Bail on HP drop or death.
5. Verify: x ≈ -275, y 64, deaths unchanged.

**Entry (outside → inside).** No plate outside: open the door first.
1. Pathfind to `outside_orientation` (-275, 64, 572), range 0. Verify xz within 1.5, y ≈ 64.
2. `look` yaw -1.5708 (east), and wait for the yaw to converge. Abort on failure.
3. `activate_block` on (-272, 65, 572); pause ~300 ms.
4. `walk_until` axis x, target -268, direction gte, max_ms 8000 (momentum lands at ≈ -267.3).
5. Verify: x ≈ -268, z ≈ 572.5, deaths unchanged.

### Fields and chores

- **Wheat fields:** south x -287…-279, z 559…565; north x -287…-279, z 551…557 (lily-pad water row at z 554, crossable). Crop at y 64 on farmland at y 63. Door → field: go by `field_east_approach` first (the tree). Field → door from the west side: straight to `outside_orientation`.
- **Harvest is right-click** (harvest and replant in one action): `harvest_right_click`, or "Roz, harvest the wheat". The old dig + replant procedure is retired. Drops live ~5 minutes: the routine sweeps the field after.
- **Potatoes:** approach (-284, 63, 577), bounds x -287…-280, z 576…592. The pond lies west of x -287: keep out of it. `harvest_potatoes`.
- **Coffee:** automatic when 10 of 12 plants are ripe, by day, chest not full. Beans → coffee chest (-289, 63, 571). Seeds are thrown, not kept. Pathfind won't enter the rows: use `walk_until` legs.
- **Egg chest:** (-291, 63, 571), left of the coffee chest.
- **Sheep pen:** inside x -281…-274, z 575…577, door at (-278, 574). `shear_sheep` handles the door.
- **Meadow bee cross:** nine bee houses around (-303, 64, 540), stands NW (-305, 63, 538) and SE (-301, 63, 542). Just outside the farm's sleep radius: at bedtime a round walks her inside.

### Hopper rules

- **Every hopper write goes through `depositToHopper()`.** Only **plantballs and potatoes**: raw wheat and seeds jam the intake and are refused.
- Potatoes go in batches of 8, and **at least 8 raw potatoes always stay in the pack**.
- It drains continuously. Empty is normal; a hopper that stays full means the machine below is off or jammed.

### Known obstacles

| Feature | Where | How to avoid |
|---|---|---|
| Tree west of the door | around (-288…-289, 63…68, 568…572) | Door → field: detour via `field_east_approach`. |
| Tree on the pen approach | around (-297, 64…67, 571) | From the far west, route east of x ≈ -295 before turning south to the pen. A bot suffocated here. |
| Charge pad | (-266, 65, 574) | Keep out of the farmhouse's SE corner. |
| Landscaping west of the port path | x -257…-266, z 519…530 | Modded blocks one above the grass. Stay on the grass path (x -256/-257). |
| Coffee west leg | (-290, 62, 581) | Water. The drop-pickup walk dips into it briefly; tread-water catches it. |

## Drive rules

### Safety

- **Start every multi-step operation with `startDeaths = pos.deaths`.** Any increase means she died and respawned: abort. HP 20 after a death is not "healed".
- **Hurt ticks about 0.5 s apart mean suffocation: move first, diagnose later.** Never stand in a sapling or tree-trunk column.
- **Watch HP every ~10 actions outdoors.** Food-safety eats on its own when hunger drops; never switch it off.
- **Hostiles aren't the bot's problem.** The hostile watchdog kills them. Night walks on the coded routes are fine. Daylight limits come from the code: the farmhouse won't let a bot out at night, `go_outside` refuses after tick 11500, and coffee, boat voyages and the studio walk have earlier cut-offs.
- **Stuck with no path:** Roz is an op and may `/tp Ripplebot x y z` **herself only** to a known safe spot, such as the studio doors (-292.5 67 496.5).

### Movement

- **`walk_until` walks along the bot's current yaw with no guard.** Always `look` first and wait for the yaw to converge. Walking the wrong way has killed her.
- **Doors: `walk_until` with an axis target, never `control forward` with a duration.** Forward speed varies on this server; a position target doesn't.
- **The pathfinder can't cross doors.** It routes onto chests or into walls. Where the client gets a door's collision wrong (the studio, the farmhouse, the pen), the routines use `ghost_walk`, which switches off the listed blocks' collision on the bot's side for one walk.
- **Pathfinder config:** `canDig=false`, `allow1by1towers=false`, `scafoldingBlocks=[]`. It never mines or bridges.
- **Stuck pathfinder:** the same `pos` 3+ polls running means stuck. `pathfind_stop` and reassess; don't stack forward commands on top of it.

### Modded blocks

- Many modded blocks (trees, logs, walls, floors) report an **empty name**.
- **Unnamed modded blocks are solid unless known passable**: seeded types (`SEED_PASSABLE_MODDED_TYPES`), or learned when a body is seen standing inside one (`data/passable-types.json`). Inspect and adjust with `collision`.
- Some passable seeds hide real walls in places. Type **4029** reads as open air, yet it's the studio's orientation blocks, the desk front and the Library railing. Routes there go round it by waypoint.
- **Sunk into a block** (stuck, y a fraction below the floor): `unembed`.
- Modded items show as `unknown`: use `equip_slot` with a slot number.

### Interaction

- `place_block`, `activate_block` and `dig` need the target within ~4 blocks.
- `open_container` and `deposit` skip the player-inventory part of the window (its last 36 slots).
- Closing a chest window with a stack on the cursor drops it at her feet. Routines use `withContainer`, which empties the cursor first.
