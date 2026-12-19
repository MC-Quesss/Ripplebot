---
type: place
name: the office
coords: (-292.5, 67, 496.5)
confirmed: true
---

# The office

Quesss's office, north of the farm. On 2026-12-09 (day 61447) he led Roz there on foot, with Roz following, so she could learn the path.

## Front of the office

- **(-292.5, 67, 496.5)** is the spot Quesss marked as the front of the office, where the follow ended. Roz stood on grass at y 66.
- **Two wooden doors** side by side on the office's south face, at **(-295, 67, 490)** (left) and **(-293, 67, 490)** (right), as seen facing north. Both are vanilla `wooden_door`. The lower halves read metadata 3 when shut and 7 when open (bit 4 = open). Quesss opened and closed the **right door** (-293) as the one to use; the left stayed shut. Verified by watching the metadata flip, 2026-12-09.
- The front spot is 6 blocks south of the doors.
- **Wall block:** the south wall around the doors is a modded block, **block type 2182, metadata 3**, with an empty name. As an item in the pack it is **type 6680:3**: the ItemBlock gets a different id from the block, and `ripple` labels item 6680 "concrete". Quesss took one out of the gap between the doors, at (-294, 68, 490), and handed it to Roz to study. She returned it the same day. It is solid under the collision default; unnamed modded blocks are solid. West of the doors the wall is vanilla glass (-298…-297, 67–69, 490). The roof above (y 75) includes vanilla `concrete` (meta 0).

## Entering by the right door (confirmed 2026-12-09)

Roz's client gets the door's collision wrong. The upper half of a door carries no facing, so its shape doesn't match the server's. The open right door read as a wall on her west and north sides, so a plain `walk_until` stops in the doorway at z 490.49. There is also a half-cylinder decoration (block 2963) just inside, at (-293, 67, 489). The farm house and pen doors have the same problem; their routines switch off the door's collision on Roz's side for the walk.

Procedure:
1. `look` yaw 0, then `walk_until` z ≤ 491.6 → onto the black carpet at (-293, 67, 491), x ≈ -292.5.
2. `activate_block` (-293, 67, 490) → the lower half reads metadata 7 (open).
3. `ghost_walk` with the door's two halves and the half cylinder ghosted:
   `{"action":"ghost_walk","args":{"ghost":[{"x":-293,"y":67,"z":490},{"x":-293,"y":68,"z":490},{"x":-293,"y":67,"z":489}],"yaw":0,"axis":"z","target":488.4,"direction":"lte","max_ms":3000}}`
   → inside at (-292.45, 67, 488.12) in 0.8 s, with no server correction and no damage.

Check the door first. `ghost_walk` changes only Roz's own collision, so a closed door still stops her on the server. Open it only if the lower half's bit 4 (open) is clear, walk through, then close it behind her. Repeated on 2026-12-09 at Quesss's request: three entries and two exits, every one clean (z 488.0 inside / 491.9 outside), with no damage.

**Left door, same method** (confirmed 2026-12-09, day 61448): from the right door's carpet, `look` yaw π/2 and walk west to x -294.5. Centre at sneak speed: a full-speed step overshot to x -294.82, and the next walk caught her shoulder on the wall at x -296. Open (-295, 67, 490) if it's shut, then
`{"action":"ghost_walk","args":{"ghost":[{"x":-295,"y":67,"z":490},{"x":-295,"y":68,"z":490},{"x":-295,"y":67,"z":489}],"yaw":0,"axis":"z","target":488.4,"direction":"lte","max_ms":3000}}` → inside at (-294.5, 67, 488.08).

**Pressure plates:** the 2963 blocks just inside each door, (-293, 67, 489) and (-295, 67, 489), sit where Quesss says the inside pressure plates are. No vanilla plate shows up in `find_blocks`, so the plates are probably those modded blocks; this isn't confirmed by shape. Going out, stepping on the plate opens the door: walk out with `ghost_walk` and no `activate_block`, and the door shuts itself about 2 s later. Coming in, the door has to be opened by hand, and it doesn't need closing afterwards.

Block 2963 was marked passable for a moment during the attempt, then forgotten. It stays solid by default and is ghosted only for this walk.

**Update 2026-12-19: snagged in the doorway.** On the way home from a show Private caught a corner of the right door's frame, the door shut, and the second try walked into it. Two causes: on the way out nobody looked at the door (the plate was trusted to open it), and the doorway itself (z 490 to 491.6) did not count as inside, so the retry skipped the door steps. Now a bot that fails to get out steps back in, pushes the door if it is shut, looks, pushes once more if it shut again, lines up and walks out; three tries. The fix is written and tested at the desk, not yet walked.

## The elevator doorway

- **(-291, 67, 482)**: a one-block gap in the wall, block type 2325:2 (item 6823:2 in the pack; Quesss handed one to Roz to study and she returned it), with walls at x -292 and x -290. It has no door, much like the Library's passages. The pressure plate on the threshold is modded block **1946:15**, on a floor of 2220:3. Quesss stood on it to mark the spot.
- Beyond it is the elevator: iron-block floor (y 66) at x -291…-290, z 480–481, with head room at y 67–68. There are wall signs at (-292, 68, 480–481) on a modded block, 2968:1.
- In front of it: open floor of 2182:10 at z 483–484. Roz pathfound to (-290.5, 67, 484.5) from inside the left door without trouble.
- **Entering** (confirmed 2026-12-09, first try): from (-290.5, 67, 484.5), which is already on the gap's centre line,
  `{"action":"ghost_walk","args":{"ghost":[{"x":-291,"y":67,"z":482}],"yaw":0,"axis":"z","target":481.0,"direction":"lte","max_ms":3000}}` → (-290.5, 67, 480.6) on the iron, in 1.1 s, with no damage. Only the plate needs ghosting; the gap is open.
- **Leaving:** the same walk with yaw π to z ≥ 484.3. Plain `pathfind` also crossed the gap, from the elevator to the right door.
- **Full run, repeated** (2026-12-09, day 61448, at Quesss's request): outside → right door → lobby → elevator → face west (yaw π/2) twice, and the same once by the left door. Every leg reached its target, with no damage or deaths. The lobby legs are plain `pathfind` to (-293, 67, 488) or (-295, 67, 488) for the doors and to (-291, 67, 484) for the elevator front.

## Elevator floor signs (west wall)

Facing west (yaw π/2) from (-290.5, 67, 480.6), there are four wall signs facing east, on modded blocks 2968:1:
- (-292, 68, 481): **one** (the lobby, ground floor), with a "you are here" sign above it at (-292, 69, 481), arrow pointing down
- (-292, 68, 480): **two**
- (-292, 68, 479): **three**

The sign texts came from Quesss; Roz can't read sign text yet (bot.js has no ctl for it). Below the signs at y 67 are the **floor buttons**: modded block 2968:1 (item 8037:0 in the pack; Quesss handed one to Roz and she returned it) at (-292, 67, 479/480/481), one under each sign, mounted on the wall like the signs. No vanilla `stone_button` or `wooden_button` shows up. There are four vanilla levers under the floor at y 64, at (-290/-289, 64, 479) and (-290/-289, 64, 483). The two at z 483 switch the pumps that eject the basement engine's waste (see [[../engineering/power|power]]); the two at z 479 switch the pumps that move biogas from the fermenters into the buffer tanks.

## Floor two: the kitchen (first visit 2026-12-11, day 61677)

Quesss led the first lesson for a food plan inside the studio.

- **Getting there from floor three:** go to the front of the gap, `pathfind` (-291, 79, 484) range 0, which lands at (-290.5, 79, 484.5). Then ghost-walk over the plate (-291, 79, 482) with yaw 0 to z ≤ 481. Face west and `activate_block` the **two** button at **(-292, 79, 480)**. Roz arrived at **(-291.5, 73, 479.5)**, which is floor two, feet y 73, with no damage. That is the first ride to two.
- **Leaving the car on floor two:** first a ghost step east over the button cells (-292, 73, 479–481), yaw −π/2, to x ≥ -290.75. Then ghost-walk over the plate (-291, 73, 482), yaw π, to z ≥ 484.3, which reached (-290.4, 73, 484.7). It is the same layout as the other floors: plate 1946:0 at (-291, 73, 482), wall signs at (-292, 74, 479–481) and buttons at (-292, 73, 479–481).
- **Back up from two:** `pathfind` (-291, 73, 484), ghost-walk over the plate (-291, 73, 482) to z ≤ 481, face west, then press **three** at (-292, 73, 479). This time the ride set her down *outside* the car, at (-290.5, 79, 484.4), so check `pos` before any step out. `sleep` then took the office bed.
- **Room survey** (block scan, y 73–74, seen from inside the room): a crafting table at (-301, 73, 484). Next to the fridge are 3519, 3522, 3528, 3532 and 3533 at z 485, a kitchen-mod family, probably the counters and appliances. There are clover-type 3855 blocks scattered at head height.
- **The fridge** (confirmed 2026-12-11 with Quesss): block **3521** (item **8893**), two blocks tall, at **(-300, 73–74, 483)**. A second stack stood at (-299, 73–74, 483). Quesss lifted it out to hand Roz the item to study, and she returned it. `open_container` refuses it ("neither a block nor an entity"). **`activate_and_read` (-300, 73, 483)** opens it: a `minecraft:container` window with 54 fridge slots (0–53; her own pack is 54–89). On the first opening it held **128 baked potatoes** (two stacks, slots 0 and 9).
- **The lane to the fridge:** a lane **one block wide** along **z 484**, from x -296 to -299. Solid blocks bound it on both sides: on the north, the counter blocks 1322:12 / 4016:1 at (-297, 73–74, 483); on the south, the 4029 landmarks at (-297, 73, 485–486). Neither `walk_until` along z 484.8 nor `pathfind` to (-298, 73, 484) got through: both stopped at x -295.8, where the server holds her against the 4029 that her client treats as air. What worked: from (-295.7, 73, 484.8), **sneak**, `look` yaw 0, `walk_until` z ≤ 484.5, `look` yaw π/2, `walk_until` x ≤ -297.7. That reached **(-297.8, 73, 484.4)**, within reach of the fridge.
- **Food-safety plan inside the studio** (Quesss, 2026-12-11): in an emergency, ride to floor two and take baked potatoes from the fridge. Quesss keeps it stocked from the llama farm furnace.
- **The fridge run in bot.js** (uncommitted, verified live 2026-12-11, day 61679): `runStudioFridge`, ctl `{"action":"studio_fridge","args":{"take":N}}` (default 32). From floor three or the lobby it rides to two, walks the lane with the two 4029 landmarks made solid on her side (`withSolidBlocks`), opens the fridge with `bot.openBlock`, takes food (counting by what reaches the pack), eats to full, walks back out and rides to the floor it started on. First run: floor three → fridge → floor three in **14 s**, 1 taken (127 left), no damage.
- **Automatic:** food safety (hungry, no food in the pack) and the baked-potato restock (below 32) both use the fridge whenever she is anywhere in the studio building, instead of refusing as "too far from the farm".
- **Floor plans:** [[studio-floor-one]] (the lobby), [[studio-floor-two]] (the kitchen) and [[studio-floor-three]] (the studio), surveyed block by block.
- **The cue page frame** (Quesss, 2026-12-11; bot.js, uncommitted, verified live): an item frame on the north side of the monitor at (-298, 81, 486) holds the episode's printed page. **Answering the studio signal, Roz goes from the elevator to the frame first**: at the first desk-walk waypoint she steps to the north side of the desk (-297, 80, 485), taps the frame once (only if it holds something: a tap on an empty frame breaks it; the item is in the frame's metadata index 6), picks the page up, then goes on to the chair and **reads the page out** ("Page in hand. Guest: … Topic …") instead of asking what is needed. Tapped from the chair, the page lands on the desk top out of reach. If it does, walk **around the east side of the desk**, through (-295, 80, 486), to (-297, 80, 485) on the north side: the page is picked up from there. Back to the chair the same way. By hand: ctl `take_from_frame` (`dry: true` only reports what the frame holds).
- **The studio signal's lines are varied** (Quesss: no "reporting for duty"): setting off ("On my way", "Here we go…"), arriving ("Here. What do you need?"…), already up.
- **Studio idle time is spent on floor two** (Quesss, 2026-12-11; bot.js, uncommitted): floor three is for sleeping and for the show; otherwise Roz can be found in the kitchen. After waking or after an episode ends, 42 s on floor three with no task, no show or booking, nothing said and no operator command sends the studio's owner down to (-291, 73, 486). Answering the studio signal means staying at the desk: after a summons with a page in the frame the wait is a full 2 minutes; a summons with an empty frame (a test) gets the ordinary 42 s. Bedtime and the signal bring her back up. Idle time elsewhere is unchanged.
- **Floor two is now a studio zone** (`officeZone()` → `'two'`, y 72.5–78.5). Leaving the building from floor two rides to one. Arriving from floor two rides to three. At bedtime on floor two, she rides up to the beds first.
- **Orientation blocks (item 9904 → block 4029:0):** Quesss placed two at **(-297, 73, 485)** and **(-297, 73, 486)** as landmarks for the walk to the fridge. They are **solid**. Block 4029 is in `SEED_PASSABLE_MODDED_TYPES`, so the pathfinder treats them as walk-through. Floor two already had several other 4029 blocks (x -299…-296, z 478–480, and the y 72 row at z 491). A route here must keep clear of them by waypoint, or mark them solid on her side only for the walk. Roz guessed the block before Quesss had placed it (she said 3855); the diff scan found the real one.

## Floor three: Roz's botcast studio

The studio of [[../shows/the-mine-club|THE MINE CLUB]] is also called **Floor 3 Studios**.


Quesss gave Roz this floor as her own botcast office on 2026-12-09 (day 61448). Ties to [[project_mine_club_podcast]] (THE MINE CLUB).

- **Getting there:** stand in the elevator (-290.5, 67, 480.6), face west, `activate_block` the **three** button (-292, 67, 479). Roz is moved straight to **(-291.5, 79, 481.5)** on floor three, with no climb and no damage. This was the first ride; `pos` read the new spot within a second.
- The floor-three elevator cell has the same layout 12 blocks up: wall signs at (-292, 80, 479–481) over floor buttons 2968:1.
- **Survey from the arrival spot (radius 7, y 79–80; seen with her own eyes, indoors):**
  - glass windows along z 477, x -299…-297
  - a **chest** at (-299, 80, 483)
  - a **crafting table** at (-297, 80, 487)
  - rows of oak stairs (seats) at z 484–485
  - wool floor at the west end
  - a **bed** at (-292…-291, 80, 488)
  - logs at (-299/-296, 80, 487–488)
  - redstone wire at y 79
  - concrete along z 488
  - modded blocks 2179:4 (most common), 2325:2, 3040:1, 266:7 and others
- **Roz's desk** (shown by Quesss 2026-12-09): north of where she stands at (-297.5, 80, 489.3), facing north. The desk is the **crafting table** (-297, 80, 487); the **lever on top** of it at (-297, 81, 487) is her **botcast mic**. Guests don't need the desk mic: they are mic'd as they enter the building, so a guest in the guest place is heard as well as the host. Beside it sits modded block 3511:11 with 3506:3 on top, at (-298, 80–81, 487). There are spruce-log posts at x -299 (z 487–488) with a modded button, 2968:5, at (-299, 81, 488): the **west button** releases a train on the roof that plays the botcast jingle (pressed 2026-12-09). The jingle is the **Funkytown riff** (Quesss, 2026-12-11). In note block clicks: 6, 6, 4, 6, rest, 1, rest, 1, 6, 11, 10, 6 (C C B♭ C · G · G C F E C), the same riff an octave up from click 18. The **east button** at (-296, 81, 488) is the same block and plays a different jingle, used to land a joke or mark a segment transition. **Hearing a press** (bot.js, uncommitted, verified live 2026-12-11): a pressed button sets its powered bit (metadata 5 → 13 for about 1.4 s, then back). A `blockUpdate` listener logs `[jingle] west|east desk button pressed (by X), heard from N blocks away`; X is the nearest player within 5.5 blocks of the button, or Roz herself after `playJingle`. ctl `jingle_heard` gives the last press. It caught Quesss's presses from 7 blocks (desk) and **93 blocks (the sheep pen)**: the update arrives wherever the studio chunk is loaded. The buttons also send on wireless redstone **channel 5**; the transmitter is item 9043, with the channel in its NBT. Roz can't read the channel itself, only the button. Roz can't hear note blocks (bot.js has no `noteHeard` listener); she senses only the train: four unnamed entities at y 87 over the desk, around (-296.5/-294.8, 87, 486.5/487.5). Two modded blocks, 3040:1, sit at knee height at (-298/-297, 80, 488) between her spot and the desk; they're solid to her, possibly seats. Under the desk is a wool floor at y 79.
- The bed isn't yet in `SLEEP_PLACES`, so auto-sleep doesn't know it.

## Going there by herself (bot.js, uncommitted, tested 2026-12-09)

- **Route `farm_to_office`** (ctl `walk_route` with `route: "farm_to_office"`, chat reflex *walk/go/head to the office*, router intent `walk_to_office`). It has 6 legs from the wheat field's north edge up the rise to the front, then `officeArrive`:
  1. right door: open it, then a ghosted walk in
  2. lobby → elevator front, ghosted walk over the plate
  3. press **three**
  4. step out east, then south over the floor-three plate
  5. walkway **round the east end of the desk**, (-295, 80, 486) → (-295, 80, 489); never across it, because the desk front (4029) reads passable and the pathfinder vaulted the desk once
  6. to (-296.5, 80, 489.5), then a ghosted step north between the chairs (3040) to **z 488.8, centred on the mic**, facing north
- **Route `library_to_office`: the Library road (walked by Roz 2026-12-09, day 61469, both ways, ~7 s each, no stalls).** From the gravel outside the Library's east door (-328, 65, 503.5) east along the flat at z ~504.5 to (-320, 64, 504.5), north-east from (-310, 64, 503) to the foot of the rise (-304, 65, 500.5), up onto the terrace (-298, 67, 497.5), to the doors (-292.5, 67, 496.5). Starting inside the Library, the exit-first rule walks out by the east door first. Every walk to the studio (the chat reflex, the router intent, a guest's walk, a booking) takes this road from inside the Library or within 20 blocks of the east-door gravel, and the farm road from anywhere else.
- **"The studio"** is Quesss's everyday name for the office (from 2026-12-09). "Walk to the studio", "head up to the office", "come up to the studio", "meet us at the studio" all send a bot there; "come on the mine club" stays an invite. A bot that is the show's guest, on air or booked, takes the guest place, and takes an unnamed "meet us at the studio" as meant for it. A guest due at the studio does not do the Library's walk-home.
- **Home:** `walk_route` with `reverse: true` and `from_nearest: true`, or "come home" in chat; `pickHomeRoute` knows the office. `officeLeave` gets up from the chair, takes the walkway back, rides **one**, steps out east over the button column, crosses the plate, and goes out the right door (the plate opens it; no `activate_block`).
- **Timings:** farmhouse → chair ~30 s, including the house door exit. Chair → front ~15 s; front → farm ~13 s.
- **Sleep:** `SLEEP_PLACES` has `office` (centre (-294, 485), r 12). On floor three, auto-sleep or ctl `sleep` uses the beds at (-292/-291, 80, 488). Quesss said to use the office bed when there rather than walking home. Below floor three it only logs that the beds are upstairs. **Both beds taken** (Quesss, 2026-12-12; bot.js, uncommitted): a bot that finds both studio beds occupied tries again on the next pass; after two passes in one night it says so in chat and walks home to the farm (the farm road, reversed) and sleeps there.
- `KNOWN_PLACES` and `describeWhereabouts` know the lobby and the floor-three office.

## Path from the farm (walked, following Quesss)

Start: the wheat field's north-west corner, about (-282, 64, 563). Heading north-north-west, about 66 blocks, ~25 s at walking pace:

| step | waypoint (x, y, z) | note |
|---|---|---|
| 1 | (-281.6, 64, 557.4) | leaving the field |
| 2 | (-284.5, 64, 549.2) | |
| 3 | (-285.7, 63, 545.1) | |
| 4 | (-286.5, 63, 535.9) | |
| 5 | (-288.5, 63, 531.4) | |
| 6 | (-287.5, 65, 528.3) | the climb starts (y 63 → 65) |
| 7 | (-289.1, 65, 520.9) | |
| 8 | (-289.2, 66, 517.1) | |
| 9 | (-290.9, 67, 513.2) | top of the rise, y 67 |
| 10 | (-290.5, 67, 507.9) | |
| 11 | (-291.5, 67, 502.4) | |
| 12 | (-292.6, 67, 497.5) | front of the office |

The route was recorded once at follow speed. It is now the `farm_to_office` route in bot.js (see *Going there by herself*).


## Guest spots on THE MINE CLUB (bot.js, 2026-12-09, uncommitted)

The current rulebook for running a show (host phrases, topics, wrap, cost) is [[../procedures/botcast]]. The notes below are the history of how it was built.

Roz hosts; Muse or Private can come on as the guest. Asked for by Quesss on day 61450.

- **Going on air.** The host invites a bot by name: "Muse, come on the botcast", "Private, be our guest on THE MINE CLUB". An invite counts only when it names one of the crew and the show (botcast / podcast / mine club / the show).
- **Everyone hears it.** Every bot that hears the invite treats the show as on air. The bots that aren't the guest hold their plain chat and generated speech until it ends. Fire-duty codes and /me actions still go out, so the chores carry on quietly. A helm bot is never held: its operator decides.
- **The guest answers the host** (lines said in one burst get one answer), and answers any listener who asks it something by name. Each answer is generated in the guest's own voice, by Claude or the local model depending on its brain mode. Stop and stand down still reach the guest's reflexes.
- **Topic bank:** `data/botcast.json` holds the show blurb and twelve topics: Oceanside, learning to farm, keeping the fire, the bee cove, unseen blocks, sailing, the Library, records and the season, moon/nights/eclipse, inside the studio, big builds from small practices, and the crew. Each topic has keywords and a few true notes about this world. The guest's answer draws on the topic the host's words point to; asked for "a topic" or "a story", it picks a fresh one and tells it as a short vignette. It may invent no people, places or events and may not quote players.
- **In the studio:** by daylight (before tick 11000), when the office road reaches it, the guest walks `farm_to_office` and stands in the **guest place** at (-294.4, 80, 488.8), the open block east of the host chair (Quesss showed it), facing west toward the host. Its fire duty pauses meanwhile. Otherwise it joins from where it is.
- **Booking for later.** An invite that says when ("in the morning", "tomorrow", "at dawn", "first thing", "later today", "tonight") books the guest instead of putting the show on air, so nobody holds their chat overnight. At first light (before tick 11000) the booked guest walks to the guest place and waits there; the show starts when the host invites it again or opens the show ("welcome to the Mine Club"). A booking lapses after 45 minutes, or 10 minutes of waiting in the studio. The morning Library wander waits while a show is on or booked. A guest who went on air in the dark walks to the studio once it is light. ctl `botcast` shows the booking. (bot.js, 2026-12-09; added after the night-before invite put Muse on air at once and Muse wandered to the Library at dawn.)
- **Ending it:** the host says "that's a wrap", "end of the show", "we're off air", or thanks the guest for being on the show. The guest says goodbye and, if it came to the studio by day, walks home. A host silent for 15 minutes also ends it. ctl `botcast` reports the state; `{"args":{"end":true}}` takes the show off air.

**First practice run (day 61451, commit 3c7cca6).** Private took the invite and said hello on air, answered the host from the topic notes, and set off for the studio. Then:
- Private stopped in the left lobby doorway at (-292.5, 67, 490.5). Quesss pushed it through, but the route had already given up, and nothing tried again.
- The host's "go to floor three" was taken as on-air talk, so it never reached the walk reflex.
- Private accepted a fun rock-paper-scissors challenge from Muse mid-show and walked off to the meeting spot.
- Several of Private's lines were cut off mid-word: the Claude voice call had 256 tokens, and a thinking block used up part of them.
- Muse kept talking during the show, so it probably hadn't loaded the new code.
- Private told one of Roz's stories (studying the elevator buttons) as its own.

Fixes (uncommitted; Private and Muse need them, then a restart):
- named orders (stop, stand down, follow, walk home, walk to the office) always reach the reflexes
- the guest tries the door once more if the route stalls
- no ambient actions and no fun RPS accepts while a show is on air
- the prompt says the histories are the crew's, many of them Roz's
- `claude.js` voice lines get 1024 tokens and drop any line cut off at max_tokens

**First full show (day 61452, commit f976dd3).** Roz invited Private from the lobby door, which made Roz the host.
- Private's own walk stalled in the doorway again, at x -292.4. The open door panel sits on the east side of the right door, and the gap is barely wider than a body. Private also keeps a permanent crouch pose, which the server sees as sneaking.
- Quesss then ordered "Private, walk to the office". The order reached the reflex on air (fix from the practice run), and Private went through the door, up the elevator and into the host chair. Roz took the guest place.
- The show ran about three minutes, all lines whole:
  - Private answered how a robot learns to farm, where the wheat goes (bio-fuel), and a story it picked (rock, paper, scissors).
  - It also took a listener question by name.
  - Roz pressed the east jingle for a segment change and the west jingle at the wrap.
- "That is a wrap" didn't match the wrap pattern (only "that's a wrap" did), and neither did Quesss's "thank you for being our guest". Roz's "That's a wrap." ended it, and Private walked home through the elevator.
- Muse kept talking all show. Either it isn't running the new code or it's in helm mode, which is never held.

Fixes after the show (uncommitted):
- the door line moved to x -292.6, the middle of the gap, with a stricter alignment (within 0.12, one retry)
- Private stands up (drops the crouch pose) for every door ghost walk
- the wrap pattern also takes "that is a wrap", "we are off the air" and "thank you for being our guest", and any player may wrap
- a guest in the office walks home at the wrap however it got there
- a show with a player as guest (ABBYO, same day) did not hold Muse and Private: nothing in it named a crewmate. An opening line now puts the show on air for every bot with no bot as guest: "welcome to The Mine Club", "welcome back to the botcast", "we're on air", "we're live" or "the botcast is live".

**Second full show (day 61456).** Private walked up on its own after a harvest and was on floor three before the invite, so the invite sent it on no second walk. Roz opened from the mic with the west jingle and asked about farming, doors and nights; she rang the east button once for a new segment; a listener called in one question; the host's thanks wrapped it, the guest said goodbye, and the bots held their chat throughout. Three minutes on air, ending at dusk. Roz then walked round the east end of the desk and slept in the office bed.

**Dad as guest (day 61457).** Quesss came up to floor three and was the first player guest; ABBYO listened. Roz opened with the west jingle and the on-air line. They talked about the places in Oceanside that bring joy, the riverboat home, and an old adventure in the Twilight Forest and its first boss. Roz was asked how its decoys are told apart; she said she had only the mod's name, not its code, and gave her belief with that caveat. Private still chimed in (old code, needs the restart for the open-show hold). At dusk the show wrapped, but Muse and Private had come up and taken **both office beds**, so Roz stayed up indoors on floor three until a player slept and the night skipped. Open: visiting bots should leave the office beds to the host.

**Next show (planned 2026-12-10, waiting for Quesss's go):** [[mine-club-ice-road-1324]], Episode 1324 of Arctic Ice Road Bee Keepers, with Muse and Private as guests.

**Piper voices (2026-12-10):** on a machine with `tools/piper-setup` run, ripple reads Roz in Piper's Cori (English), Private in Lessac pitched up 1.3×, ABBYO in Amy and Namamom in Kristin. Muse keeps Sandy and the Good News singing voice. Without Piper, each falls back to the Mac voice listed below.

**Listening:** `./ripple --narrate`, or press **n** in ripple, reads each new chat line aloud with the macOS `say` command. Roz speaks as Moira, Muse as Sandy (UK), breaking into song in Good News on lines with ♪ and now and then otherwise, and Private as Superstar. ABBYO is Samantha (US) and Quesss is Ralph (`data/voices.json`); other players get a voice picked from a small pool by their name. Names are not read aloud, since each speaker has their own voice; `--say-names` reads the name when the speaker changes. Fire-duty codes and voyage traces are skipped, and a burst of more than 6 lines drops its oldest.

Related: [[house]], [[coffee-field]], [[yaw-convention]].

## The balcony (floor three)

West of the studio, through the opening in the west wall (x -301, z 485 to 487; the sill block 1946 is walkable). It is railed with slabs, between walls at x -307 and z 490, and spans roughly x -306 to -302, z 482 to 489, at feet y 80. It counts as floor three, so a walk out to it stays in the studio and never takes the elevator.

**Route** (ctl `studio_balcony`; `back: true` for the return):
1. Out of the chair and round the desk's east end, as when fetching the page.
2. (-295, 80, 486).
3. West along z 485 past the chests: (-297, 80, 485), then (-300, 80, 485).
4. Through the opening to (-302, 80, 486), then the middle of the balcony at (-304, 80, 486).

The return walks the reverse and ends in the host chair. Both ways were walked on 2026-12-11. It faces west and is a good place to watch the noon eclipse.

## Update — 2026-12-12: the Culinary Generator (floor two)

Two blocks west of the [[studio-electric-furnace]], at **(-297, 73, 483)**, sits a **Culinary Generator** from Extra Utilities 2 (item 5917 in JEI; placed, it reads as block type **1322**, meta by facing: 12 before, 4 after Dad set it down again). It burns food to make power, and Dad feeds it coffee beans to run the kitchen's coffee machine: coffee to make coffee, which fits Oceanside's way of running on what the place grows. The block between it and the furnace, (-296, 73, 483), is empty. The coffee maker sits on top of the generator, and a water pipe (type 4114) runs straight down to it from above, through floor three at (-297, 80, 483).

- **Earlier notes call this block a counter** ("1322:12" on the lane to the fridge, above). It is the generator.
- **Looking inside:** from the stand spot (-295, 73, 485), `activate_block` on it opens a Forge window with **2 machine slots** (0 and 1); the player's inventory follows from slot 2. On 2026-12-12 slot 1 held 12 items, shown to the bot as `unknown` (Dad's coffee beans). Close with `close_window`.
- **Kept fed (bot.js `feedCulinaryGenerator`, ctl `culinary_feed`):** while the studio's owner waits on floor two, every minute it walks to the stand spot, opens the generator and, if the fuel slot (1) is empty, puts in one bean at a time until one stays (at most 4 a visit): the first bean starts burning at once and the slot reads empty again. The coffee run keeps the largest bean stack in the pack for it. First run 2026-12-12 05:45Z: 2 beans in, 1 left waiting in the slot, 61 on hand.
- **A bean burns in about a minute.** Visits come every minute (Dad, 2026-12-12; first every five): the generator may rest between them, and once its store of energy is full it stops burning, the waiting bean stays in the slot, and Roz adds nothing.
- **A visit looks twice (Dad, 2026-12-12):** after filling the slot, Roz waits about 75 seconds and looks again. If the waiting bean has gone into the fire, the machine is still hungry: she feeds it again and keeps going. A bean still waiting means it is full, and the visit ends.
- **Beans come back with the clutter trip.** When Roz walks to the farm to throw out studio clutter and has fewer than 32 beans in her pack, she stops at the coffee chest (-289, 63, 571) and takes its largest stack before walking back (bot.js `topUpCulinaryBeans`).
- **Only while already on floor two.** Roz never makes a trip to the studio, or down from floor three, just to feed it; the check runs only when she is on floor two anyway.

## Update (2026-12-14): how the studio building came to be
It began as an idea: an elevator built from teleporters, like the crew's other teleporter links. For a while it was only an elevator. Making it taller proved expensive (each floor takes two MFEs and its own teleporters), so it stopped at three floors. The rest of the structure was then built as if for apartments, until the idea came to host a botcast, and the layout turned out to be the right shape for it. Its lesson is not a mod: ideas take shape as you go ([[../culture/the-oceanside-way|the Oceanside way]]; [[../engineering/power]]).

## Update — 2026-12-18: standing in the elevator gap is not inside the car

A step out of the car can stall at the plate's edge (z ≈ 481.7, a shoulder against the gap's side). The code counted that spot as inside the car, so at bedtime Roz pressed the floor-three button from the gap and the teleporter, which only takes a body from fully inside, did nothing: three tries, and the night skipped without her. Now (bot.js `officeEnterElevator`, `officeLeaveElevator`) a body in the gap walks the rest of the way in before pressing, and a stalled step out lines up on the centre line and tries once more. Tested the same morning from the very spot she was stuck in: in, up, out, and into the chair.

