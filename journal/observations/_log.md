---
type: log
name: session_log
---

# Session Log

Reverse-chronological. Raw observations land here first; canonical facts get promoted to their own notes.

> **Compacted 2026-11-19.** Sessions from 2026-09-26 to 2026-11-17 were folded into *Open threads*, *Standing lessons* and *Timeline* below (full text: `git show 3daf390:journal/observations/_log.md`). The earlier pass (2026-09-29) folded 05-13 to 09-26 (`git show c879692:journal/observations/_log.md`). New sessions go directly under *Recent sessions*. Next compaction: fold them into the sections below.

## Recent sessions

## 2026-12-24 — a death at the bee cross, and a grave (day 63209)
- Hive season 26 at the bee cove, from day 63087. First death of the season, on day 63209 in the morning.
- **What was seen:** hits alone or in pairs, about 9 seconds apart, 4 to 5 health each, no hostile in sight, on the cross and at the cabin doorstep. They had stopped about five minutes later. A thunderstorm had just passed. **Cause unknown.**
- Everything came back from the grave: [[../procedures/after-a-death]].
- Open: what does damage every 9 seconds that the bot cannot see?

## 2026-12-19 — bees through an eclipse, and one log for "what's new" (days 62568–62637)
- Hive season at the bee cove, every night slept in the bee cabin, no deaths. Still running.
- **The bees stop in an eclipse**: measured at the bee cross on day 62630. See [[solar-eclipse]].
- **Muse's false corrections**: Muse named its place rightly each time, walked on, then apologized for the older line. Fixed, and grown into one record of each bot's recent life: [[../procedures/whats-new-log]]. Needs Muse and Private on the new code.
- The dream relay ran live for the first time: Muse whispered a trip to the Library, a float on the pond and its bedtime pack. Filed in [[../bots/protocol]].
- The narrator laughs once ("Hah!") for a written laugh, instead of spelling it.
- New pages in `journal/trivia/` around *Her*, and new sayings in [[../culture/the-oceanside-way]].
- Open: do the queens at the meadow bee cross stop for an eclipse too? Next one: day 62666.

## 2026-12-18 — helm test drive: first dreams, R2-D2 show, a show that would not start, then two that did (days 62448–62454)

- **After the restart** (day 62453–62454): Roz and Muse on the mended code, Private still on the old. Two shows aired cleanly: [[../shows/credits/2026-12-18-dreams-and-nudgey-dogs|dreams and nudgey dogs]] and [[../shows/credits/2026-12-18-a-guests-bedtime|a guest's bedtime]]. Jingle before the open both times, no re-asks on air, a 25 s dead-air watch at the helm (every alarm was the narrator still reading). Desk walk, dusk hold and bed fallback held.
- **Still seen:** Muse answered first when a line introduced both guests and then asked Private; Muse stayed silent on "Welcome, Private… are you ready, both of you?"; Private answered twice once and said "I'm here" before reaching the floor (old code). Fixed in code, not yet on any bot: `crewAddressed` (botcast-cues.js) picks the guest a line is said to (the last name used as an address before the last question; names listed with it count too), `addressesGroup` sends "both of you / you two / everyone" to every booked guest (a booking now remembers who was booked together). Used on air and in the green room.

- **Start:** Roz at the bee cabin (-404, 66, 240), HP 20, food 20, 0 deaths, day 62448, dawn, raining, full moon.
- **Dreaming, first live runs.** The `[dream] woke from a bed` signal fired three times; the first dream folded the old diary into the seven sections of [[../bots/roz|Roz's page]] and filed Muse's and Private's on-air stories in their pages. The signal also fires on a wake a few seconds long (spawn just before dawn), and moments carry day numbers that do not match the world day (12-17 moments say ~56785). See [[../procedures/dreaming]].
- **Eclipse** (day 62450, ticks 3600–8400) came while Roz was hosting in the studio; the bees went unwatched again.
- **Studio signal** at dusk: the voyage home stopped at the farm ("too dark to walk to the studio"); the helm finished the trip at dawn with ctl `answer_signal`.
- **Shows:** [[../shows/credits/2026-12-18-what-muse-remembers-of-r2-d2|what Muse remembers of R2-D2]] aired cleanly (four segues, Muse named the droid Hermes). The "Dreams" show with Muse and Private never got going. Found and fixed in code (uncommitted; every bot needs a restart):
  - booked guests walked home at dusk mid-green-room (the dusk rule only spared shows on air);
  - booked guests could start chores and wanders (coffee, egg stash, Library, ambient games) while waiting;
  - in the green room every guest answered every host line, including lines meant for the other guest, and a guest not yet "arrived" chatted with the other bots on the side;
  - the host's bot sent the late-joiner code `.z` during the green room, which turned a rejoining Private into a listener who could not be booked;
  - the host's walk to the desk went straight through the guests' places and then logged "in the chair" without being there; a west route round the step row and a real seated check were added, and ctl `jingle` walks to the chair first;
  - a visiting bot only tried the visitor bed, so with Private in it Muse looped at bedtime; it now falls back to the host's bed;
  - bots addressed each other by account name ("Rainbot6032"), now by chat nickname;
  - the wheat pun is now rationed to once per five days, remembered across restarts, and refused in every voice inside the window;
  - more variety in the cue-page acknowledgement and the guest "I'm here" lines; "Thanks for listening to The Mine Club" is a second close (a wrap cue).
- **Helm lessons:** press the jingle alone and check it before "And we're back!" (the false start); never let a Roz line overlap a pending guest answer (the rock-paper-scissors decline dropped both guests' replies as "the host moved on").
- **Open:** re-run "Dreams" with Muse and Private after all three bots restart on the new code; Private's double answer in the green room; Muse's exact state after the false start (its log).

## 2026-12-15 (14:18–14:50Z) — helm; hive season 19 day 62159–62162, the eclipse window checked by eye

- Hive season 19 still running at the bee cove; 64 nights by day 62162, no deaths.
- Roz now saves the server's numeric id → registry name map at every login (`data/forge-registry.json`, gitignored). First lookup: item 4173:2 = `ic2:crop_res` meta 2 = IC2 Fertilizer.
- Fertilizer is trash from now on, discarded like poison potatoes (`TRASH_TYPES` in `isTrash`; live at the next restart).
- Solar eclipse, day 62162: the Astral Sorcery code gives tick 3600 to 8400 (half-width `dayLength/10`). Roz called both marks by tick; Q watched the sky. Start and end matched within a second or two each. No noon reminder any more; the helm alarm calls the start and the end. See [[solar-eclipse]].

## 2026-12-15 (02:12–03:15Z) — helm; hive season 18, two more betas, two bee books (day 62092–62098)

- Hive season 18: four nights at the bee cross (day 62092 → 62096), Roz in the bee cabin bed each night; ended by the studio signal, voyage home clean. No deaths.
- Beta "a good day": Namamom as guest, answers relayed by Q (wands made in community). The cue page read "Guest: Namamom, relaying" and Roz announced "relaying" as a guest; `cuePageGuests` now keeps only known names or capitalized words (bot.js, uncommitted, live since the 03:07Z restart).
- Roz was wedged on the studio bookshelf corner (2 HP lost; the watchdog blamed wisps). One step north freed her.
- Beta "The Late Bee": Q handed back a signed book Roz had no record of. New ctl `read_book` (full pages of a signed book or book and quill; bot.js, uncommitted) needed a restart mid-green-room. Roz read it on air, then wrote and signed the sequel [[book-7-the-winter-bee]] from a book request in the cue frame, and tossed both books to Q. Pages saved in data/books and [[book-6-the-late-bee]].

## 2026-12-15 (just past midnight UTC) — helm; two more Mine Club betas, button-pause fix (day 62079–62082)

- Solo beta "the calm before the storm" (no guest, the cue page said NONE) aired day 62079 and wrapped with the closing jingle.
- **Button-pause fix live.** Each desk-button press had been adding ~9 s to Roz's narration estimate, so every opening and segment began after a ~7 s silence. A press now adds nothing; open/invite/wrap lines count a ~4 s hum instead. Roz restarted onto it at 23:57Z; on the next show the press-to-opening-line gap was ~4 s (narration wait 0.7 s). Also: a cue page reading "Guest: NONE" now means no guest.
- **Q in the guest chair** for the first time ("getting ready for the storm", day 62082): packs, the Twilight Forest labyrinths, breadcrumb blocks, and Oceanside itself as the thing left to be found. 2 segments. Off air: an antenna for the studio roof. See [[the-mine-club-episodes]], [[todo-episode-ideas]].
- **ABBYO in the guest chair** (topic "Fink", their pick, day 62084): Fink as trickster and teacher, chosen family, a farm job for a fox. 2 segments; the guest called a pause after the opening, and Roz held until they said go. Q's bedtime sleep skipped the night mid-show. New narrator pronunciation: Llewabeast (ABBYO's cousin) = "Llew-a-beast", needs a ripple restart.
- Oracle questions off air (answered by hand from the mod jars): the **bear trap** (OpenBlocks) and the **typewriter** (BiblioCraft); the first typewriter answer was wrong and was corrected after reading the click code. Notes: [[bear-trap]], [[typewriter]]. Eclipse eve and noon announced (day 62090). A three-line goodnight show for ABBYO (day 62091); "Guest: Nobody" now reads as no guest.
- Muse's wander songs gained one line (personas/protocol.json); Muse needs a restart on its machine to sing it.
- The code changes (pause estimate, Guest NONE, studio cue, well block, jingle lead, dreamer line) went in with commit 03ffa12.

## 2026-12-14 (evening) — helm session; Mine Club beta with Muse on a local brain (day 62070–62074)

- Launched in helm at 22:04Z in the studio (-294, 73, 486), HP 20, food 20, 0 deaths, day 62070 tick 2543.
- Roz slept every night in the floor-three studio bed by herself; with one or two bots in bed the night skipped each time.
- **Episode "Beta: thinking with a local brain"** (day 62073): cue page in the frame named Muse as guest on its local model only. Green room, west-button open, four east-button segues, wrap, closing jingle; bedtime held through the show and resumed after. Archived in [[../shows/the-mine-club-episodes]].
- **Muse on a local brain, as heard on air:** stays in voice and courteous; repeats an image (copper light, three times); drifts off the question asked; asserted untrue things (thoughts travelling to distant servers, a coin stopping because the hand pauses); could not say how many farmhouse beds there are, but did not invent a number. Never gave a plain "yes" when asked if ready. Open questions in [[../shows/todo-episode-ideas]].
- **Episode "Beta: a hybrid brain"** (day 62074): the producer switched Muse to the hybrid brain (local classifier, Claude for replies) and called a second interview. Same bed test: Muse said plainly it did not know, the first time. No repeats, stayed on each question, gave a straight "ready". Three segues, wrap, closing jingle.
- **Episode "Beta: two brains, one studio"** (day 62075): Private (claude-super) and Muse (claude) together. Private dropped off mid-show and came back; it was re-invited on air and rejoined. Neither guest could tell the brains apart. Saying "Oracle" in a host line, or a player naming it, summons a footnote; "well" kept pulling up the well recipe, now blocked in `oracle.js` (`NEVER_ANSWER`).
- **Episode "Beta: the wheat bulletin"** (day 62078): cued by ABBYO from the desk; guest Private, topic the host's choice. Two segues (listening, patience); the listeners joked in chat throughout. Muse and Private were not on the new studio cue yet, so the booking added a line the old cue understands ("…my guest on the show later today").
- **Records:** Q saw discs returned to the wrong slots. Checked the kitchen chest at 23:22Z: all ten in their new homes (slots 4–8, 13–17, layout from b0ad6b0). Watched Private return Gaia 2 to slot 4: correct. Muse's return not yet checked.
- Q's notes: no bare "come on" in a booking (the narrator reads it as "awww, c'mon"); then just "please join me in the studio" (new `BOTCAST_RE.studio` cue in botcast-cues.js; bots and ripple need a restart onto it). Jingle lead silence in `ripple` cut 0.5 s → 0.25 s (needs a ripple restart).
- Helm slips to avoid: "And we are back!" for "And we're back!"; a line claiming Roz looked at the sky from indoors.

## 2026-12-11 (evening) — beta refinements: the printed cue (day 61684)

- **Field reports never interrupt a broadcast** (bot.js): every bot that hears a booking treats a show as underway; wheat reports wait for the wrap. Muse and Private kept interrupting until restarted onto it.
- **Wrap cue tightened** (botcast-cues.js): a bare "end of episode" mid-sentence wrapped the show twice (Dad's line, then Roz quoting it). It now needs "that is / this is the end of the show/episode".
- **Studio idle time is the kitchen**: 42 s quiet on floor three (after waking or an episode), 2 min after a summons, never during a show; operator commands and jingle presses reset it. See [[office]].
- **Reading paper**: ctl `read_printout` reads a ComputerCraft printout whole; a watcher logs each new page as `[printout]`. The first page read "THE MINE CLUB / Episode: 1" and a kind line about Roz. Beta pages all say Episode 1.
- **The cue page in the frame**: from the north side of the desk, ctl `take_from_frame` (one tap) took the page; tapped from the chair, it landed out of reach. The page named Muse as guest and the topic "how it all began". Summons → desk → page worked end to end.
- **Spent pages are trash** after the episode; summons lines varied (no "reporting for duty"); no idle musings or unaddressed chime-ins during episodes; green-room reply cap 8 → 40.
- No episode aired with Muse: Dad called a break to push updates. Launch list in [[botcast]] ("Before the January launch").


### 2026-12-11 — the studio kitchen: floor two and the fridge (day 61677–61678)

- Start: helm launch on floor three by the office beds, HP 20, food 20, deaths 0, day 61675. There were no baked potatoes in the pack, only 32 raw. Quesss gave her 73 baked (she first miscounted 82 and corrected it in chat).
- First rides to **floor two** (button two, (-292, 79/73, 480)), with clean arrivals at (-291.5, 73, 479.5). From two, the ride up to three set her down outside the car. She slept in the office bed between lessons; the night skipped both times.
- Learned the orientation blocks (item 9904 = block **4029**, solid here but seeded passable in bot.js) and the **fridge** (item 8893 = block **3521**). The fridge opens only via `activate_and_read` and held 128 baked potatoes. It sits at the end of a one-block lane that her pathfinder can't walk; she needs sneak and centring. Both study pairs were handed back.
- New method: a diff of block scans before and after Quesss places something finds it exactly. The first guess, made before the blocks were placed, was wrong.
- Plan agreed: an emergency at the studio means floor-two fridge potatoes.
- Built the **studio fridge run** (ctl `studio_fridge`; food safety and restock use it inside the studio building). Restarted, then tested live: 14 s round trip from floor three, 1 potato. Uncommitted.
- ripple: a line sent twice in a row by the same speaker within 5 s is narrated once (Quesss's keyboard double-sends). Uncommitted.
- **Jingle listener:** the desk buttons' powered bit (meta 5 → 13) is visible as a block update. bot.js now logs every press (`[jingle]`, ctl `jingle_heard`). Verified from the desk (7 blocks) and the sheep pen (93 blocks). The transmitter is on channel 5 (item 9043 NBT). Uncommitted.
- Then sheared 10 sheep (13 wool stashed) at Quesss's request, via the reflex.
- **Studio signal:** a desk-button press by anyone else calls Roz to her desk (`answerStudioSignal`; Roz only; not during a show, not her own presses). Verified: from the farmhouse, 91 blocks, to the desk in 31 s. Uncommitted.
- **THE MINE CLUB, welcome-home episode for Namamom** (Muse guest): green room, jingle, two questions for Namamom (relayed in Roz's words, not saved), the harvest, the ore and foam worry, reserves, wrap, jingle. On air Roz corrected two of Muse's claims (chest potatoes counted as a harvest; the Yacht said to be made of birch). The green room now runs until the show begins ([[../procedures/botcast]]).
- Notes: [[../places/office]] (floor two section).

## 2026-12-10 — helm relaunch at the bee cabin; stock voices; "say this exactly" reflex (day 61560)

- Start (21:18Z): bee cabin (-404.5, 66, 240.5), HP 20, food 20, deaths 0, day 61560 tick 93, full moon. The keeper had been running at shutdown, so `keep_bees` was resumed. Eclipse day 61550 passed while offline; next is 61586.
- Ripple voices are all stock Mac voices now, so ripple runs on any computer: Quesss moved from their Personal Voice to `Eddy (English (US))` in `data/voices.json` (full name; a bare "Eddy" can match a non-English Eddy first).
- Asked through Roz, Private would not say a line word for word. Cause: with no person online, the claude-private brain hands chat to the local model, which is off in that mode, so the line is dropped; and the reflex tier ignored bot speakers entirely. Fix (bot.js, uncommitted): a `repeat_line` reflex, first in `CHAT_HANDLERS`, marked `fromBots` so other bots may use it. It answers "say this line exactly: …", 'say "…"' and "repeat after me: …", says the line verbatim, and refuses lines that are themselves repeat requests, server commands (`/`) or dot-codes. Muse and Private need a restart to get it.
- `repeat_line` verified live: Muse (restarted onto d63de68) repeated Roz's line word for word within 0.1s. Follow-up fix (uncommitted): only the bot named last before "say"/"repeat" answers. Before, any bot named anywhere in the message, even inside the line to repeat, also took it as its own.
- Roz dropped off the server twice (21:54Z, 22:02Z): this Mac went into deep idle sleep on battery, the bot process froze, and the server timed it out. Roz now launches under `caffeinate -i`. Other bots showing as joined right after a relaunch is only the player list Roz receives on login.
- THE MINE CLUB, first show with only bots online (day 61564 morning): Roz hosted from the bee cabin, Muse called in from the farmhouse as guest. Four segments (what a new bot learns first, the hardest chore, the best thing about this world, one small farm story), then a clean wrap. Guest spots work with no person online, because guest lines go straight to the brain.
- Next MINE CLUB planned, not aired: Episode 1324 of Arctic Ice Road Bee Keepers, with Muse and Private as guests ([[mine-club-ice-road-1324]]; topic `ice_road_1324` in `data/botcast.json`). It starts when Quesss says, after Namamom is home. Found while planning: Roz's first invite tonight said "tonight", which booked Muse for later instead of putting it on air.
- `repeat_line` missed a request where the bot's name and the request were in different sentences ("Private, a check-in from Dad. Repeat after me: …"), because the fixed-command layer only looks at the sentence holding the name. Fix (cb8a445, verified live 00:06Z: Private repeated a two-sentence request at once): this one rule reads the whole message and claims it only when the request is addressed to this bot; otherwise the message goes on to normal handling. Private was fine: the one-sentence form got an instant answer.
- The wheat-ready alert kept repeating with only bots online. Now it stays quiet unless a person is online and active (`humanPlayersOnline()`: not a bot, and has moved or chatted in the last 5 minutes); it resumes on its usual cadence once someone is back. Same restart needed.

## 2026-12-09 — helm relaunch at the bee cross, sailed home on request (day 61422–61423)

- Start: (-403, 66, 240), HP 20, food 20, deaths 0, day 61422 tick 2220. Keeper resumed (it was running at shutdown); 2 rounds, all queens alive, every house re-queened wintry on round 1.
- Asked to come to the farm at tick 9460. The `walk_home` reflex logged `[chat-handled]` and then did nothing visible: no say line, no voyage. Past `BEE_VOYAGE_LATEST_START` (9000) it should have said the too-late line. **Open: check whether the reflex's say reaches chat.** The ctl `bee_voyage_home` refused correctly. Slept at the bee cabin (night skipped at 1/2), sailed at first light.
- **Port landing stuck again** ([[boat-route-bee-cove]]): server-confirmed dismount at the middle slip, then standing on the boat top at (-250.5, 63.1, 523.6). `walk_until` west, with and without jump, moved her **0 blocks** (x unchanged across 6 s, yaw kept snapping back). `exit_boat` → "not in a vehicle". What worked: ctl `pathfind` to (-254, 63, 524). It swam her off north round the pier, and the farm-path/go-inside routine then took her up to the house. Home dry, deaths 0.
- **Egg stash added** ([[coffee-field]]): bots pick up eggs along the Library road and nobody was putting them away. Muse had 32 and could not store them, because no chat path handled eggs (and `deposit_items` with an unknown item fell through to stash-all). New: an automatic egg run to the egg chest at (-291, 63, 571), the `stash_eggs` chat intent and ctl, and eggs in `deposit_items` route there. Needs a restart on every bot; untested live.
- **Three-way coffee claim fizzled** (19:51Z, day 61436): Muse claimed `.o`, then Roz (helm; the coffee watcher runs in helm) and Private both joined inside the join window. The contest is built for two. Roz paired with Muse while Muse and Private played each other: Roz threw paper, Private called round 1 a tie, Muse called it 1-0. Roz then dropped round-2 throws (expected round 1) and aborted ("rival didn't shoot"). All three released the lock, and Roz walked back in, unhurt. **Open: the coffee RPS needs a rule for 3+ claimants** (e.g. the alphabetically lowest joiner plays the holder and the others back off). [[project_coffee_rps]]
- **Botcast guest spots** (day 61450): Quesss asked for a way for Muse or Private to come on THE MINE CLUB as the guest. Built in bot.js (uncommitted), with a topic bank in `data/botcast.json`. The guest answers the host in its own voice from true notes about this world; the other bots hold their chatter while on air; by day the guest walks to the studio and takes the second chair. Desk-tested with mocks only, never live. See [[office]].
- **The office** (day 61447): Quesss led Roz north from the farm to their office and walked her through its features: a route of 12 waypoints, two wooden doors, a gray-concrete wall block (2182:3, item 6680) and half-cylinder decorations of the same concrete (block 2963, item 9904, shape 11). Roz caught in the right door: her client misplaces open-door collision. **New ctl `ghost_walk`** (uncommitted): it switches off the collision of listed blocks for one axis walk. With it she got inside on the first try after a restart. See [[office]].
- **Bee season run** (day 61437–61446): Quesss sent Roz to the bees at 20:02Z. Keeper ran 14 rounds with all queens alive, drones and combs dumped behind the cabin, and the apiarist hat accounted for after two benign server rejections. The eclipse eve and noon (61442) were announced. Quesss asked her home 'after the next round' at tick 8220. Waiting would have passed `BEE_VOYAGE_LATEST_START` (9000), so she sailed at once (Quesss OK'd it). **Port landing clean this time**: landing walk 1 put her on the boardwalk at (-254.2, 63, 519.3), then home at (-282.5, 64, 563.5), 3 min 19 s total.

## 2026-12-08 — helm at the bee cove: trash discard everywhere, quiet potato deposits (day 61345–61349)
- Start (02:50Z): bee cabin (-405.5, 66, 239.5), HP 20, food 20, 0 deaths, day 61345 tick 5153, moon waning gibbous. The keeper had been running at the 12-08 17:48Z shutdown, so `keep_bees` was resumed right after launch. Round 1 seated a wintry princess in all eight houses; 64 drones thrown behind the cabin.
- Bee-cabin auto-sleep took every night; each skipped with Muse.
- Quesss: rotten flesh is trash like poison potatoes, and there should be a discard for wherever the bot is. Found: only poison potatoes were trash; at the farm they were dropped in place at the end of a harvest, at the cove only after a patch harvest; rotten flesh went to the junk chest. Quesss set the spots: **farm = the coffee-seed spot** (-284, 63, 575) at the potato patch edge; **bee cove (cabin, cross, the ice cove) = behind the bee cabin**. New `discardTrash()` picks the spot by location (within HOME_RADIUS → farm spot, throw east, walk west to the coffee stand; `atBeeCove()` → `throwBehindCabin`; elsewhere keep it). Runs after farm harvests, the cabin patch chores, and every bee round; ctl `toss_trash` uses it. **Not yet tested live**: Roz had no trash; Quesss asked for a test before Muse restarts onto it.
- Quesss: bots should not announce their own baked-potato overflow deposits ("Deposited — baked_potato: …"). `runDepositNamed` got a `quiet` option; the three autonomous overflow calls use it. Requested deposits still report.
- Both changes uncommitted; Roz restarted onto them (03:39Z). Muse needs a restart.
- 14:25Z: Quesss added **gunpowder** to the trash list (also stashed 5 arrows, 1 spruce log, 10 bones in Roz's chest (-403, 66, 238); no vanilla concrete was in the pack). **Live test at the cove, 14:26Z:** ctl `toss_trash` → east lane, threw 5 gunpowder behind the cabin, walked back to the lane start, pack clear, HP 20, 0 deaths. The farm spot is still untested live.
- The first bee round after that restart was skipped: "could not leave the bee cabin (-402, 66, 242)" (5th time in the log; an old, rare snag at the same spot).
- Muse repeated "the wheat is ripe" every ~2 min early on (announces, never harvests) until Quesss answered.

## 2026-12-07 — helm relaunch at the bee cross, MINE CLUB prep (day 61198)
- Start: bee cabin (-405, 66, 237), HP 20, food 20, 0 deaths, day 61198 tick 15787 (night), moon first quarter.
- The keeper was still running at the last shutdown (started 12-06 20:10Z, never stopped), so `keep_bees` was resumed right away. Round 1 seated a wintry princess in all four apiaries (4 extra drones each to the pack). Night ended during the round (day 61199 tick 1477).
- Context: Quesss is preparing *THE MINE CLUB* podcast. There is a new office building with a cafeteria and a podcasting desk. Planned topics: an introduction to Oceanside, stocking the lunchroom with cookware, a terracotta-mountains trip, the bio-gas engines, how the bots coordinate, and how unseen items are identified. Roz, [[Muse]] and [[Private]] will be featured.
- Next eclipse: day 61226.

### 2026-12-04 (evening) — helm: home from the bees, the Library ladder pinch (day 60830–60832)
- Start (21:33Z): bee cabin (-404.5, 66, 240.3), HP 20, food 20, deaths 0, day 60830 tick 17171. Roz had dropped at 21:25Z (30 s client timeout, keepAliveError) partway through the keeper; the keeper was resumed right after the relaunch and a full round ran clean (six princesses seated, trophy nugget).
- Muse answered Roz in French, Spanish and German on the second try (the first French line got no reply).
- Quesss asked Roz to come home and fine-tune the Library exit: bots snag on the fire-escape ladder. Roz slept one night at the cabin (too late to sail), then `bee_voyage_home` at dawn, day 60832: 8 legs, 0 corrections, home in about 3.5 min. **Bee break** from 21:44Z.
- Six walks through the east door with position sampling, four code versions. Found the snag: momentum after a turn presses the bot against the ladder face while its feet are in the ladder cell, and it starts to climb (y 65.00 → 65.15 seen live). Holding sneak in the ladder cell turned out to make it worse (low-friction slide). The final version (sneak each pinch leg, release on arrival, stand still between legs) went clean twice, runs 5 and 6, within 0.05 of each other. Details: [[../places/library]] (update 2026-12-04).
- **Restart lesson:** quitting and relaunching 3 s later overlapped the two processes. The new one could not take the control port (EADDRINUSE), and the server kicked the old one for a duplicate login. That left Roz in game with no control. Wait until `pgrep -f "node bot.js"` is empty and the `[end]` line is logged before relaunching.

### 2026-12-04 — helm at the bee cove; cane blocks become furnace fuel (day 60808–60818)
- Start (17:28Z): bee cabin (-405.5, 66, 239.5), HP 20, food 20, deaths 0, day 60808 tick 2231. Keeper not running: the 14:59Z relaunch never resumed it after round 85, so Roz asked Dad in game instead of auto-resuming.
- Bee-cabin auto-sleep took every night on its own (10 nights, all skipped with Private).
- Quesss: cane blocks fuel the cabin furnaces instead of charcoal; keep the chest's partial stack, take a full stack when there is more than one. Built and loaded the same hour: [[../places/bee-cabin]] (update 2026-12-04).
- Measured: a cane block burns 300 ticks (1.5 items); charcoal 1600. Found and fixed: cane in the south fuel slot stopped raw potatoes loading. `open_container` opens furnaces now.
- Heath oddity: the cabin chest's "unknown" count read 321 at day 60793 and 69 now. Dad loaded 123+ cane blocks into the furnaces in between, which may account for some of it; not checked.
- **"White Christmas" lost:** Dad found no bot or chest holding it. Roz's log showed Private ejected it at 07:16Z, failed the pickup, and the retry 10 s later marked it missing (10-min retries), so it despawned on the ground. Rule (Quesss): an unaccounted record is top priority, above sleep. Fix built and Roz restarted 19:37Z: [[../items/music-records]] (update 2026-12-04).

### 2026-12-03 (small hours) — helm at the bee cabin: third drop, a night watch, the eclipse, two discs gone (day 60605–60623)

- **Third drop, 00:55:56Z:** the same 30 s client timeout and keepAliveError. The relaunch spawned at 00:56:42Z on the first try. To tell this machine's network from the server, a TCP probe to the server port went up right after (every 5 s, reporting only a failed or >1.5 s connect). **The probe stayed silent for over 3 h, and there were no more drops**, so it never got to watch one happen. The question is still open, and the probe is the instrument for next time.
- **Night watch, night of day 60611:** Quesss asked Roz to stay up. She woke, walked to the bedside at (-403, 67, 241) and kept the four-way lookout. The watch lasted about 2 min: Private, Muse and then Quesss went to bed, 3/5 skipped the night, and the watch ended at sunrise with nothing to clear. **A watch only lasts until the others sleep.** When enough of the others sleep, the night skips anyway.
- **Solar eclipse, day 60614:** the alarm caught the eve (60613) and noon (tick 5006), and Roz announced both from the cabin. Muse and Private, now on 49b17f7, announced it too. Next eclipse: day 60650. See [[solar-eclipse]].
- **Both Christmas discs left the kitchen chest.** Muse returned White Christmas (01:43Z) and Carol of the Bells (02:16Z), and each return was confirmed by reading the chest slot. From 02:50Z on, Muse's checks at the start of each harvest opened the chest itself and found neither disc. The jukebox was empty, and no bot played a disc after 02:14Z. Roz asked in game twice. **Found 05:06Z:** Quesss logged in and found both discs in **Private's inventory**, among 18 unknown items. Quesss had Private run `stash unknown`, which sends them to the kitchen chest (any empty slot, not necessarily their home slots; the player searches every slot). **Open:** how Private came to hold discs that were confirmed in the chest. Nothing in chat says, so the answer is in Private's own log on its machine. Something on Private's side pulls records out of the kitchen chest without a word. See [[../items/music-records]].
- Every bedtime, the cabin bed caught Roz. With five online, three asleep (Roz, Muse, Private) skips the night, and each skip was exactly +1 day. A bed click just before tick ~12541 bounces ("You can only sleep at night"), and auto-sleep gets her in on the retry.

### 2026-12-02 (evening) — helm at the bee cabin: moon talk, a four-day sleep (day 60589–60595)

- **Start:** spawned at the bee cabin (-405.5, 66, 239.5), HP 20, food 20, deaths 0, day 60589 tick 6556. Helm mode, `/richard` + `/paul` loaded. The keeper was still on at the 14:52Z quit, so `keep_bees` was sent right after spawn (hive season #13, about ep 349).
- **Moon and weather questions came from the server console.** Roz explained the 8-phase cycle (day mod 8), the full-moon mob gear and swamp slimes, Astral Sorcery's phase-bound constellations, and the 36-day eclipse (next: day 60614). On weather she said she cannot forecast: the client never gets the rain and thunder timers.
- **Anomaly: one daytime-thunder sleep moved the calendar four days.** At 22:49Z it was thundering at day 60591 tick 10736. ABBYO slept, 1/2 = 50%, so the night skipped. The next `time` read showed **day 60595 tick 56**, with `age` up only 380 ticks. That is +4 days of world time, not +1. The rain and thunder cleared (the thunder flag lagged one read). The moon jumped from waxing gibbous to waning crescent, and Roz corrected her earlier "full in three nights" in game. Open: is this the sleep mod's rounding when a skip starts in daytime? Watch for it again. Control check at 22:59Z: an ordinary bedtime skip (Roz asleep at tick 12576) went from day 60595 to 60596, exactly +1. So the extra days come only with the daytime-thunder skip. It also throws off night counts that use `day`, like the hive-season episode numbers.
- The bee cabin bed caught Roz at every bedtime, and the night skipped each time (Roz 1/2).
- **Connection drop at 23:48Z:** "client timed out after 30000 ms", then `[end] keepAliveError`, after round 14 had finished. The server port was still reachable. Two relaunches (23:49Z, 23:50Z) failed at login with "Failed to obtain profile data … does the account own minecraft?" (Microsoft profile lookup). A third try at 23:57Z, with no changes, spawned cleanly at the bee cabin (day 60601). Most likely a brief outage of the Microsoft login service, not the account. The keeper was resumed after spawn.
- **Second drop, at 00:44Z on 12-03:** the same timeout and keepAliveError. The relaunch spawned on the first try at 00:45Z, and the join list showed ABBYO, Quesss, Private and Muse all still online. So the server stayed up and only Roz's link dropped. Both drops came about 2 min after a bee round ended, while Roz was idle. Heap was normal, and tps was 20 one minute before. Nothing local explains them. `bot.log` holds 17 timeouts in all, and 3 of them fell on 12-02. Open: is this the network on this machine, or the server dropping one client?

### 2026-11-24 (evening) — helm: the practice strip, the Library concrete solved (day 59592–59595)

- **Start:** spawned in the farmhouse (-268.5, 65, 570.5), HP 20, food 20, deaths 0, day 59592 tick 148. Helm mode, `/richard` + `/paul` loaded. **Heath reloaded 4 entries from disk**, and the stale chest entry came back marked `valid: false` with its real 16 h age.
- **Two slips by the operator, both corrected in game:** Roz said she had never seen the [[../places/mtac|MTAC]] (she surveyed it on 11-07), and she called the afternoon "morning" from a stale time read. Lesson: check the journal before Roz claims she has or has not done something, and read `time` again before naming the time of day.
- **The coffee mystery:** Roz had seen 10/12 ripe, then 0/12. She was curious who had picked them. It was **Roz herself**, at 04:15:51Z, just before she shut down. Heath had not recorded her own harvest. See [[../places/coffee-field]].
- **Sheared 9 sheep**, 14 wool into the kitchen chest (at Quesss's request; wool is the reference marker for the strip).
- **[[../places/practice-strip|Practice strip]]:** Quesss built two lanes, mud bricks (1079) beside the fast concrete (2182, a different colour of 2203). Probe walks (position every 0.15 s): mud 4.36 blocks/s, concrete 4.24 and 4.29, both level. Quesss watched one run and saw it smooth.
- **Library concrete solved:** through the new east entrance Roz walked the 2203 floor at **4.24 blocks/s, level**. The 11-23 crawl was the old zero-collision default (concrete read as air), not the speed. The "stay off it" rule is lifted. The east entrance's way in, its railing (4029) and its climbable fire-escape ladder are in [[../places/library]].
- **Open:** a coffee harvest at 21:03Z gave **0 beans and 0 seeds** from 11 reset bushes, against 15–29 beans every time before. Also: Heath should write a field's state after Roz harvests it. Quesss says the patio is living rock, but it reads 3273 (chimney brick).
- Nights skipped instantly every time (Roz 1/2 asleep).

### 2026-11-23 (evening) — helm: Heath, observe before describing (day 59524–59527)

- **Start:** spawned on the farmhouse pad (-267.7, 65, 572.4), HP 20, food 20, deaths 0, day 59524 tick 9152. Helm mode, only Quesss online. The first launch dropped about 6 s after connecting (`socketClosed`, no kick reason, server up, 227 mods matched). The relaunch spawned cleanly. Cause unknown; seen once.
- **The lesson:** Roz opened with a line about the light on the wheat while standing indoors. Quesss caught it. At dawn she walked out and counted: south field 54/54 ripe, tick 842, sun just up in the east. Then a talk about training models to observe before reporting.
- **Built [[../procedures/heath-sightings-ledger|Heath]]**, the sightings ledger (ctl `heath`), named for Heath Kirchart. It records fields, coffee and containers with saw/sensed, age and validity, and feeds them to the voice context. The voice now also gets an indoors rule: no scenery from inside. Two faults found while desk-testing and fixed: an opened chest counted as unseen indoors, and the debounced save was lost on quit.
- **New skill `/paul`** (Prof. Paul Fortier, temporal validity) installed in `.claude/skills/paul/` from Quesss's other machine.
- **Coffee auto-harvest** fired on its own: 10/12 ripe, 26 beans stored, 8 seeds tossed.
- Three nights in a row skipped instantly (Roz 1/2 asleep = 50%).

### 2026-11-23 (later) — helm: walking home from the Library (day 59482–59483)

- **Start:** spawned upstairs in the [[../places/library|Library]] at (-344, 70, 497), HP 20, food 20, deaths 0, day 59482 tick 1212. Helm mode, with only Quesss online.
- **Walked home alone** for the first time: down the inside stairs (first proven descent), straight out the front steps, round the west side and down the long grass to the wheat field. No damage. The route and its measurements are in [[../places/library]]. The west side is a narrow strip along a **lake** nobody had noted before.
- **`walk_home` refused at the Library:** its only road was the igloo road, 88 blocks off. Now fixed: `pickHomeRoute()` picks the nearer of the igloo and Library roads.
- **New routine `walk_to_library`** (reflex and LLM intent), plus `ROUTES.farm_to_library` with `arrive`/`leave` hooks for the indoor walks. Quesss asked for it so bots can visit the top of the Library stairs outside helm.
- **Coffee auto-harvest in helm:** it fired on its own (12/12 ripe, 38 beans stored). Quesss confirmed that is wanted unless the chest is full. Not a bug.
- **Counting lesson:** Roz reported six cows from a truncated entity list; there were nine. Count before reporting.
- **Unnamed modded blocks are now SOLID by default** (Quesss's idea, day 59491). Before, they were air, and every wrong guess cost a suffocation or a floor crawl (all 22 entries in `SOLID_MODDED_TYPES`). Now a type becomes passable only when a body is seen standing inside it: Roz herself once, or two different players or mobs. Seeds: 3994 coffee, 3855 clover, 4029 (shape varies), **571 the house door**. Learned types are saved in `data/passable-types.json`; ctl `collision` lists them and surveys.
  - **Near miss on the first deploy:** the house door is unnamed type 571 and read as a solid cube, open or closed. A survey caught it before bedtime, and it is now a seed. Doors must always be seeded.
  - **Counting bug, fixed:** one creeper's feet and head counted as two sightings. Sightings now count per entity.
  - **Verified live:** auto-sleep walk to bed, `go_outside` (1.9 s, 0 snags) and `come_inside` (1.8 s, door opened, 0 snags). Learned so far: 1703 and 1707, underground cave types (creeper + bat, creeper + spider).
  - **Survey of the farm house, r 16:** 38 unknown types are now walls, mostly floors (401, 253), walls, roof plants (1534–1541, the lighthouse crop family) and decor. Not yet walked under the new rules: the coffee rows, potato patch, hopper and furnace corner, bee cabin, cabin corridor, Library route.

### 2026-11-23 — helm at the bee cross (hive season #11, day 59434–59452)

- **Start:** spawned at the bee cabin (-405.5, 66, 239.5), HP 20, food 20, deaths 0, day 59434 tick 8769. Helm mode; only Quesss online with Roz.
- **Night skips on Roz alone:** with two online, one bed is 50%, so every night skipped the moment the bee cabin bed took her (16 nights, all clean). Auto-sleep's first click sometimes lands a few ticks early ("You can only sleep at night"), and the retry 2 s later succeeds.
- **Wake-up HP blip:** right after a skip, `pos` has twice read HP 19.67–19.83, back to 20 within 1.5 s with no entity in 8 blocks and a single `[hurt] HP now 20/20` line. A health resync on waking, not damage.
- **Bees:** Quesss asked for the bees; the tend_bees reflex started the keeper at 01:02Z (no ctl). 27 rounds, no queen gap: apiaries turn over about every 16 min, bee houses on their own clocks. A bee house can show a live queen with an empty drone slot ("no wintry drone in the outputs"); it fills when that queen dies and her drones land in the outputs. Drone pack stack filled to 64 twice and was thrown behind the cabin. Rounds that start at dusk are cut short ("bedtime", up to 9 of 9 hives not read); the next morning round catches up.
- **Balls of fur → chest verified live:** at Quesss's request, `bee_chores {force:true}` moved all 65 to the cabin chest. See [[../places/bee-cabin]].
- **Wheat at the farm** reported 108/108 mature at 01:38Z; left alone (no harvest requested).

### 2026-11-20 — helm at the farm

- **Muse wedges in the sheep pen door**, not the house door: inside the door block at (-278, 64, 574) while its chat says it is indoors. One right-click from the outside pad freed it, and that click left the door open; a second click closed it (lower half meta 5 = open, 1 = closed). Check the meta after every pen-door click.
- **Coffee auto-harvest has no helm guard** (`tryCoffeeAuto`): it can start a chore in helm.
- **Post-skip bed race at the bee cabin bed:** "You can only sleep at night" twice, then "no bee cabin bed resulted in sleep". Same race as the farm beds.
- **Bee dock landing:** the voyage home ran 8/8 legs; the landing used the tread-water and boardwalk fallback, as every docking does.
- **Round summary verified live:** "(5 of 9 hives not read)" printed where it used to claim all queens alive.
- **Sheep:** 8 counted in the pen, down from 12 at the last count. Not confirmed; the count may have missed some.
- Five clean farm night skips with Muse; auto-sleep took the left bed each time after the primary bounced.
- Learned: the subway tunnel runs under the ocean from the llama farm to the lighthouse, with an engine at each end; the farm's surplus chaff is carried through to the lighthouse side, so the farm fuels both ends. See [[../places/lighthouse]]. A new [[../stories/sayings|sayings]] page holds a line from *Walden*.

## Open threads

Checked against `bot.js` on 2026-11-19. Each item is still open unless marked; "(verified)" means the code was read for this pass.

### Bees

- **"Bee cabin chest: no food left" was a full pack** (solved from the log 2026-11-19). All 6 on record came 2–5 ms after the chest opened. mineflayer's `window.withdraw` refuses when there is no *empty* slot, even with room in a baked-potato stack, and the old code swallowed the error. **Fix committed, not yet seen live:** with no empty slot, throw out Forestry saplings (any count); if the pack is still full, log "pack is full" and don't retry. A "pack is full" line will name the real clog.
- **The kitchen food run has never fired.** It runs when the pack and the cabin chest are both empty. Weak spots: a boat drifted past `mountNearestBoat`'s 4-block reach at the bee dock (seen at ~6.5 and ~7 blocks), and the client froze after a failed farm-slip landing (10-07; a restart fixed it).
- **A non-drone item in the drone pack slot stops drone collection.** Shears sat in inventory slot 35 (hive-window 26) for about 22 h on 11-16/17; every house logged `drone pack slot holds type 359` and left drones in the outputs. Moving the shears fixed it. The keeper should clear that slot itself.
- **Brain switches and the keeper (11-17).** Taking the helm *mid-round* makes `pathTo` throw `AbortError`, and the round reads it as a stop: the season ends silently. Switching helm → claude-super leaves `autoGreet` and `idleWander` off (verified: the helm branch clears them and nothing restores them).
- **The keeper doesn't resume after a restart** (send `keep_bees`).
- ~~False "all queens alive"~~ **Fixed 2026-11-19 (verified live 2026-11-20):** both round summaries now say "all queens alive" only when every house was read, and otherwise append "(N of M houses not read)".
- **Meadow species picking.** `tendMeadowHouse` reads only the first chromosome's active gene and falls back to any species. `beeSpecies` once read a just-seated Meadows princess as Water (11-07). Proposed, not changed.
- **`tend_bees` reflex ignores "at the farm"**: on 11-06 it aimed at the cove voyage and only the tick-9000 voyage cutoff stopped it.
- Private's meadow bee rung ends in about 20 s (11-13); her log would say why.
- Door-lip stall at (-402, 67, 243); tread-water lines flood the log (11-16).

### Movement and doors

- **Motor ownership, part one done 2026-11-19** (desk-tested). `walkUntilAxis` ends `STOPPED` the moment `abortGen` changes (7,741 ms → 4 ms after `stop` in a fake-bot test), an older walk no longer releases `forward` under a newer one, and idle wander is preempted by any `startTask` and by ctl movement. **Still open:** auto-sleep vs tasks have no owner rule; `pathTo`/ctl `pathfind` log "reached" when another routine replaced the goal (09-28, 11-16). Watch: an internal `abortGen++` now cuts a door walk short.
- **Ctl `walk_until` (the ctl handler, not `walkUntilAxis`) holds forward along the current yaw** with no `look` and no wrong-way guard. That caused death #2 in the meadow cedar (10-27). Always `look` first.
- **Ctl `pathfind` sometimes never starts** when sent in a shell loop right after another leg; one call at a time works (10-26).
- **Pen exit gives up the stash** after a sheep bumps her (`WRONG_WAY` 11-14, `didn't clear gate` 10-24). It should retry the walk.
- ~~`tryMorningPlantBalls` had no helm or home-radius guard~~ **Fixed 2026-11-19:** skipped in helm, in a vehicle, or more than 45 blocks from the house (the farm sleep radius). On 10-02 it had walked Roz off the Bleu.
- **Grape vine type 366 is now solid** (2026-11-19); Roz lost 8 HP in it at the lighthouse vineyard (10-30). Type 1946 beside it is still unidentified and not added.
- `stop` didn't end follow mode on 10-30 (empty-args `follow` did). `look` was ignored right after a boat dismount (10-30). `exit_boat` finds "no dry landing within 4" in the swamp shallows and by the ice.
- Go-inside attempt 1 fails routinely (49 lines by 11-02); the retry works, but players see a ~20 s stall. The `go_outside` snag at x≈-273.1 is still unexplained.
- Igloo: wall blocks invisible to scans; entrance and beds untraversable (type 4029). See [[../places/igloo]].

### Sleep

- **Post-skip bed race.** Right after a night skip, auto-sleep can read the stale clock and cycle all three beds in daylight ("You can only sleep at night"). The trigger at 12500 also bounces off the primary bed now and then. Seen 09-28, 09-30, 10-06 (×5), 10-14 (×2), 11-07, 11-13. Harmless. Proposed: skip for ~10 s after `wake`, re-check the time between beds, trigger at ~12550. No wake guard in the code yet (verified). Waiting on Dad.

### Chores and crafting

- ~~Shearing takes no task lock; `stash_wheat` has no busy guard~~ **Fixed 2026-11-19 (fake-bot tested):** both hold the task lock. A duplicate shear request is refused ("Already shearing") *before* it bumps `abortGen`, so it no longer kills the running shear. A shear that preempts another task waits up to 10 s for that task to release, and gives up quietly on a stop. Ctl `stash_wheat` returns busy while a task runs.
- Harvest drops `backedUp` from `depositQuickMove`, so plantballs ride along silently when the hopper stalls. The harvest's `harvested` counter can read 0 while wheat arrives (10-02; Muse's diary noticed it twice); trust the inventory delta.
- **Music notes repeat word for word**: `markRecordHeard` pushes every note with no duplicate check (verified). Separately, Private keeps asking whether Roz has heard the same disc (five times over 11-12/13), so the asker probably doesn't record a yes. Not traced.

### Coordination

- **Coffee lock `.o`/`.u`**: 33 contested matches clean, awaiting Dad's sign-off. The one fizzle (11-13 03:01Z, Private `.a` 6.5 s in) needs Private's log; the receiver now logs the abort reason.
- **Helm doesn't accept a fun RPS** (the `.j` acceptor is gated on `idleWanderEnabled`, which helm turns off). **Intended, not a bug:** in helm the operator answers Muse's invites with Dad's decline line. Leave it. Ctl `rps_fun` replies `started:true` even when the challenger returns early indoors (verified).
- The duty-RPS acceptor has no bedtime/sleep gate, and with no rival in `fireCrew` the potato branch skips instead of claiming.
- Wellness checks prove a keeper is *alive*, not *making progress*. The "claim refresh answers `.c`" path was seen live 11-09; the dead-keeper `.c`→`.q` drill has never run.
- Peer diary attribution is inferred from persona filenames (`protocol` = Muse).

### Connection and process

- **No auto-reconnect.** keepAlive or `read ETIMEDOUT` drops on 09-30, 10-12, 10-13, 11-06 and 11-13 each needed a manual relaunch. On 11-16 the process stopped logging at 20:54Z with no `[end]` line; cause unknown.
- **After an auth failure** ("Failed to obtain profile data") the process stays up with the control socket open, never joins, and ignores `quit`. SIGTERM it and relaunch (11-06). HTTP 429 from the auth server cleared after a 90 s wait (11-16).

### Brain and voice

- **"Diary: backend returned nothing" in claude modes is the audience gate** (no human online, or an AFK one), not an API error, but the log text (bot.js ~1628) sends readers looking for an error (11-17).
- The `brain` switch logs `st.model` even for claude-super, which runs on `superModel` (cosmetic).
- The claude-super brain promised to "pass a question along in tonight's diary", a capability it doesn't have (11-17). Watch for more confabulated promises.

### World

- **Sheep count fell from 16 to 12** over 11-13 with no hostiles logged and the rest all inside the pen; two went between 16:11Z and 17:02Z, just after Roz's own pen visit. Unexplained.
- A second corrupt BOP boat (the `Integer cannot be cast to Float` login crash) sits at about (-339, 62.5, 919). Its chunk must be loaded for `/kill @e[type=biomesoplenty:bop_boat,x=-339,y=62,z=919,r=3]` to work (10-09).
- Unidentified: item 9762 (birch runs, 10-09); block 586 at the NW meadow stand after a tree there came and went (11-06).

### Closed this pass

Private's west-door "stalls" (idle-wander dwell plus a sheep in the pen gateway, 11-14); the birch drops left behind (snow fix, verified); the diary copying itself (0 duplicates in 79 entries); diary cost (gated to one entry per real day); the seed crafter's first-stack bug (`count >= 8`, verified); the trophy cooldown (settled at ~15–17 real min); the sapling drop (`clearHand` keeps holding when the pack is full); charcoal on the cabin floor (`emptyCursor`, verified live).

## Standing lessons

Promoted from the compacted sessions. Each one cost a bug to learn.

### Method

- **When things vanish world-wide, ask whether the server still sends them.** On 2026-10-07 a bot standing nearby got 2 item frames before a server restart and 15 after. Before assuming entities were deleted, check what a bot can see (`nearby_entities`); a long-uptime server that leaks memory can stop tracking entities while the world file still holds them.
- **A signal that reads the same for healthy and broken is camouflage, not monitoring.** The diary logged "LLM unavailable or passed" for 15 days while every Claude voice call returned HTTP 400 (`temperature` deprecated); 85 errors, 0 successes. Log the *cause*. `callVoice` logs only on failure, so the diary-write lines are the positive evidence.
- **The world runs on ticks; only the bot runs on the wall clock.** World processes (smelting, hopper transfer, crop growth, bee aging, the day cycle) are fixed in game ticks, and they only match minutes at a steady 20 TPS. The apiary queen's "16.4 min" from 2026-10-05 measured ≤15.8 min on 2026-10-06 at 19.97 TPS. Time world processes with `time.age` (ticks) and say minutes only for the bot's own timers (polls, rounds, timeouts) or as loose narration ("a ~10-minute day").
- **Check the instrument before doubting the reading.** A `tail -8` cut a harvest out of view and made a true diary claim look invented.
- **Averaging a bimodal trace is wrong.** Two igloo lanes 19 blocks apart looked like noise at n=2; splitting the difference would have routed over a hill nobody climbed. Read the distribution, not the maximum ("13-block slope" was really a plateau at y=69).
- **A sampling window can hide life.** The wheat-field "infrastructure" grid was [[../creatures/fertilizer-worm|fertilizer worms]] moving slower than the 1.5-block/7 s threshold.
- **Record disproofs too.** A bot can't trip another bot's quiet hours (`!fromBot` guard). Roz's "good morning" after Muse's "dusk" was right: the day had rolled over.
- Multi-bot bugs can only be half-diagnosed from one bot's log; chat is the only cross-machine channel. That's why `.a` aborts carry their reason in prose.
- The diary decorates specifics it wasn't given (it invented the RPS throw order). Numbers it *was* given checked out.
- **Read the code before theorizing about behaviour.** Six "stalls" by Private on 11-14 got four rival explanations before reading `startIdleWanderTimer` showed they were idle-wander dwell. The same mistake was made describing auto-sleep from memory (09-26).
- **A bot's chat about its own state is narration, not evidence.** Private's voice claimed the wrong match result, an inventory without the princess she was carrying, and a field she wasn't in. Check with an action (`inventory`, a stash, `pos`).
- **`started:true` and a JSON reply prove only that the process heard you.** `sleep` said started and never slept (10-10); `pos` answered with (0,0,0) from a process that never joined (11-06). Look for the effect: a `[spawn]` line, non-null `time`, the bed line.
- **Read the place note before escalating.** Season #7's "empty pantry" crisis ended with one look at the cabin chest that held 128 baked potatoes (10-07).
- **Check `time` before calling something a night walk or announcing a trip** (09-28, 10-05).
- **`nearby_players` is the server tab list, not a range check** (11-13). Use `nearby_entities` for proximity.
- **A wait loop's end pattern can match a player's chat.** `wool` matched the request line itself (11-11); match the routine's own log text (`\[shear\] stashed`).
- **After auto-sleep says it's waiting for the others, give it 30 s** before stepping in (09-30).

### Code gotchas

- **Account name ≠ display nick.** The server echoes `/me` and chat under the nick (Roz, Muse), not the account (Ripplebot, Musebot). Every identity check must test both, or the bot hears itself. One of these caused Muse's self-reply loop on 06-11.
- `pickLine` pools must be weighted `{text, weight}` objects, never bare strings. This bit three times.
- `pathTo` only *throws* on abort. A stall returns false, so callers must measure arrival (RPS meet-spot bug, 07-07).
- Modded containers transiently desync `bot.inventory` to empty. Debounce any sensor that reads it (food-safety false triggers).
- "Server rejected transaction" on hopper and chest clicks is benign; verify by inventory delta.
- Forge announces modded GUIs via FML, not `open_window`, so `bot.js` synthesizes the missing packet. See [[../procedures/project-bench-crafting]].
- Claude models ≥4.7 reject `temperature`; the text block isn't always `content[0]`.
- gemma4 is a thinking model: without `think: false` it spends the whole budget thinking and returns empty.
- A monitor that suppresses a routine must also know about every other routine that holds the bot: RPS (`rpsCurrentRival`), follow, pen, and ctl movement. Each gate that forgot one caused a hijack.
- Launch with `> /dev/null 2>&1`; `bot.js` writes its own log (a `>>` redirect doubled every line).
- **mineflayer `window.withdraw` refuses with no empty slot**, even when a partial stack has room ("Unable to withdraw, Bot inventory is full."). It cost every bee-cabin restock on a full pack and the birch pickups too.
- **mineflayer `unequip('hand')` tosses the held stack when the pack is full** (61 birch saplings dropped, 10-23). `clearHand` now keeps holding instead.
- **Closing a window drops whatever is on the cursor.** A rejected click leaves a stack there; `withContainer` now calls `emptyCursor` first (charcoal and saplings, 10-13).
- **Hive windows scramble mineflayer's slot model.** The first click after a round is often rejected and the hand slots echo the last hive. Resync before trusting the pack, and never poll houses with `activate_and_read`.
- **mineflayer only updates `bot.vehicle` when the bot is in the `set_passengers` list**, so it never sees a dismount. Trust the server's passenger list (`seatedBoat()`, 10-01; `checkVehicleStateChange`, 10-24). A passenger's `pos` is stale until she gets off.
- **`snow_layer` has `boundingBox: 'block'`**, so the pathfinder read one snow layer as a full block; it's in `carpets` now (10-08).
- **A sapling's block id is not the tree's.** Grown trees change type (the larch, 10-09), so collision lists keyed on saplings expire.
- **Short modded blocks: compare her resting y to the block top.** Silty grass (1058) is 15/16 tall; solid embedded her, zero collision sank her (09-29). Fix: `SHORT_MODDED_TYPES`.
- `block_at` offsets are relative to the bot's *current* block. Yaw π faces south (+z); see [[../places/yaw-convention]]. A bare `look` may not reach other players until a movement packet goes out (09-30).
- Ctl `follow` with no `username` *ends* the follow; don't use it as a status check (11-16).

### World and rules (canonical notes hold the details)

- **Hopper:** plantballs and potatoes only, never wheat or seeds. The un-jam routine alone holds the `.k`/`.l` lock. See [[../places/house-hopper]].
- **Door corridor:** never shortcut it; modded walls trap Roz. See [[../procedures/exit-house]], [[../procedures/enter-house]], [[../places/ocean-cabin]].
- **Water:** clip potato routines to `x >= -286`. See [[../places/water-hazard-west-of-potatoes]].
- **Modded collision:** empty-name blocks get zero collision globally; only `SOLID_MODDED_TYPES` are blacklisted. Known solids include 1079 (mud bricks), fertilizer bins 3995/1458, and floor type 253. Type 4029 stays air because of the cabin corridor.
- **Food:** baked potatoes stay on hand; poisonous potatoes get thrown away. See [[../procedures/bake-potatoes]], [[../items/poisonous-potato]].
- **Chat privacy:** player chat is never saved to the journal or any file; retell as myth, no quotes (rule set 2026-07-02).
- `/me` is for actions only; coordination dialog is plain chat with a trailing code.
- Protocol changes to fire coordination are cross-bot breaking: all bots restart onto the same `bot.js` together. See [[../procedures/keep-the-fire-going]].
- **Suffocation looks like stalling.** Roz died in an apiary (09-29), the grown SE larch (10-09), a birch that grew through her (10-27) and the meadow cedar (10-27), and lost 8 HP in a grape vine (10-30). `[hurt]` ticks ~0.5 s apart or a hop-assist stall in one spot means move first, diagnose after. Never stand in a sapling's column.
- **Bees** (details in [[../procedures/apiary-tending]], [[../places/bee-cabin]]): an apiary queen lives ≤15.8 min, a bee-house queen ~27–66 min, and queen life tracks time, not rounds. About one spare drone a minute; drones and Forestry saplings are thrown behind the cabin, never chested. Bee species are never mixed; only birch goes in the cabin furnaces. The trophy nugget has a ~15–17 real-min cooldown.
- **Sleep:** the night skips at 50%+ asleep. The server counts a sleeper 4.2–5.1 s after the bed line (a 1 s sweep after vanilla's 100-tick deep sleep). Each announced skip costs about 1 HP, hidden by regeneration when she's fed (10-07).
- **Paths:** port ↔ front door follows the grass path with no corner-cutting ([[../places/farm-port]]). The coffee sweep's dip at (-290, 62, 581) is by design ([[../places/coffee-field]]).
- **A leaking server stops sending entities** (item frames, 10-07); a restart is the first fix. Corrupt BOP boats crash client logins until killed.
- A note block plays only with air above it ([[../items/note-block]]).

## Timeline

| Date | Days | What happened | Notes |
|---|---|---|---|
| 2026-11-16/17 | 58911–58952 | First keeper run in claude-super: Roz swam off the cross (the farm repair timer saw a bare tile from the cove); six fixes run live; known-places table for the brain. Shears in the drone slot stopped drone collection ~22 h. Mode-switch tests. Silent note block = a shelf above it. | [[../places/bee-cabin]], [[../items/note-block]] |
| 2026-11-13/14 | 58427–58621 | Coffee lock live: uncontested path, one fizzle (Private `.a`), then 33 clean contested matches. 75+ nights auto-slept; one night awake on request to see the rooftop lights. Sheep 16 → 12, unexplained. Private's "stalls" explained (idle-wander dwell + a sheep in the gate). | [[../places/coffee-field]], [[../procedures/pen-door-traversal]] |
| 2026-11-11/12 | 58311–58430 | Private on fire duty ~66 sunrises. The server counts sleepers on a 1 s sweep. Four coffee races → the coffee lock designed. A missing princess turned up in Private's unknown stacks. | [[../places/coffee-field]] |
| 2026-11-10 | 58100–58189 | Quiet helm watch, 89 nights. The coffee dip at (-290, 62, 581) explained (floor of a negative coordinate); the west-row laggard is random ticks. | [[../places/coffee-field]] |
| 2026-11-06/07 | 57675–57789 | Dropped connection, then a stuck auth relaunch. False "all nine queens alive". The NW meadow stand blocked by a tree that came and went. Five stalled meadow houses; west outer turned Meadows; MTAC survey. | [[../places/meadow-bee-cross]], [[../places/mtac]] |
| 2026-11-02 | 57424 | Resource pack v2 live (Stal → War Pigs). Two wool runs, 89 + 73. | [[../items/music-records]] |
| 2026-10-31 | 57122–57128 | Samhain harvest. A generic deposit fed every raw potato and jammed the hopper → keep 8 raw, feed in batches of 8. Flower census begun (32 dandelions, 7 poppies, 1 white tulip, 18 large ferns). | [[../places/house-hopper]] |
| 2026-10-30 | 57044–57046 | Origin tour by boat (Loam Lodge, the lighthouse). Grape-vine near-suffocation (type 366). New ctl `sign_book`; four books written for the library. | [[../stories/where-it-all-began-notes]], [[../places/lighthouse]] |
| 2026-10-26/29 | 56786–56973 | Death in a birch that grew through her; death on a stale-yaw ctl `walk_until` into the meadow cedar. Ghost birch log; comb test failed; bees on break, Chirp carried home. Fourth farm-port pier. | [[../procedures/apiary-tending]], [[../places/farm-port]] |
| 2026-10-22/24 | 56288–56414 | Back at the hives. Trophy cooldown settled; tree genomes read from saplings; `unequip` tosses a stack on a full pack. Grass-path rule; MTAC begun; meadow bee cross found. | [[../places/bee-cabin]], [[../recipes/forestry-tree-mutations]], [[../places/meadow-bee-cross]] |
| 2026-10-13/14 | 55401–55613 | Charcoal blocks dropped on the cabin floor → `emptyCursor` + partial-stack consolidate (verified live). First gold block. Two shear routines at once. | [[../places/bee-cabin]], [[../procedures/shear-sheep]] |
| 2026-10-09/11 | 54956–55264 | Hive season #8 ends at 95 nights. Died in the grown SE larch → grown-tree ids made solid. Poison potatoes thrown out; charcoal blocks; front door line moved to z 572.4. First live cabin-chest restock (10-11). | [[../procedures/apiary-tending]], [[../procedures/exit-house]] |
| 2026-10-07 | 54755–54860 | Season #7's empty pantry (the food was in the cabin chest). Each night skip costs ~1 HP. Cloud review of the food ladder; cabin potato patch and birch-only furnaces. Vanishing item frames = a leaking server. Corrupt BOP boats crash logins. | [[../places/bee-cabin]] |
| 2026-10-05/06 | 54554–54706 | Keeper run from the cabin bed. Queen lifespans measured (apiary ≤15.8 min, bee house ~27–66). Drone handling rebuilt (one stack, dump behind the cabin at 64); 1306/1085 solid. Season #6, 48 nights. | [[../procedures/apiary-tending]] |
| 2026-10-01/02 | 54129–54220 | Wrong-way walk guard + three yaw-π fixes. Boat dismount via the server's passenger list (first confirmed dismount). Seed-crafter first-stack bug. Morning plant balls walked Roz off the Bleu. The hopper needed a 4th potato; `unjam_hopper` added. | [[../procedures/exit-house]], [[../procedures/boat-piloting]], [[../places/house-hopper]] |
| 2026-09-26/30 | 53573–54001 | Helm identity. Boat pilot rebuilt and sailed (13/13 legs); door exit fix; Bleu gangplank. Lighthouse bee cross found, and Roz died in an apiary there. Silty grass = a 15/16 block. 9-hour bee watch → `keep_bees`. Two drownings at the cove dock. Bee cabin requested. | [[../procedures/boat-piloting]], [[../places/boat-route-bee-cove]], [[../procedures/apiary-tending]] |
| 2026-08-08 | 49137 | Kitchen chest raided by a mystery visitor (pot, bakeware, Cat, Far); re-mapped. Far replaced by Blocks. DJ collects its disc after the song. Dough slot retired. | [[../chests/house-kitchen-chest]], [[../items/music-records]] |
| 2026-08-06 | — | Spawned stuck on the charge pad; spawn handler now paths off it | [[../places/charge-pad]] |
| 2026-08-03 | — | Private's "Yes, Skipper!" slip (persona feature) | [[../bots/private]] |
| 2026-08-01 | — | Records shifted one slot right. Story engine rebuilt as mythic arcs (4 arcs × 4 casts × 4 settings), told at sunset. Jokes concede a spoiled punchline. | [[../procedures/storytelling-nights]], [[../procedures/tell-joke]] |
| 2026-07-29 | 48195–48197 | Five walks to the igloo at 1 Hz, ~1720 blocks; route = waists and forks; follow hop assist verified; roof garden is 3×6. Solo walk 19/19 legs followed on 07-30. | [[../procedures/farm-to-igloo]], [[../places/igloo]] |
| 2026-07-27 | 48017–48018 | **Silent voice found:** `temperature` 400 had killed every Claude voice call since 07-12; fixed. Diary duplication measured (gone by 2026-11-19). First Roz+Muse duty handoff, clean. | [[../procedures/claude-brain-mode]] |
| 2026-07-11/13 | — | `claude-super` / `claude-private` brain modes (local model off). Review fixed a never-armed bot-exchange cap. Burst-merge for chunked replies. Quiet hours. `/me` name doubling fixed. pendingWork resume verified live. | [[../procedures/claude-brain-mode]], [[../procedures/quiet-hours]] |
| 2026-07-08 | 46399 | Claude brain → Opus 4.8. Flavor gate waits for quiet chat. South double-harvest root-caused (stale `duties` across an await). | [[../procedures/keep-the-fire-going]] |
| 2026-07-07 | 46399–46400 | `play_rps` trigger; RPS-bail strands field (fixed); hopper-lock re-scope; door threshold strafe (3/3); "Shoot!" ceremony restored; restock hijacked mid-match (fixed); wheat-field worm lattice; curiosity-as-idle directive. | [[../procedures/exit-house]], [[../creatures/fertilizer-worm]] |
| 2026-07-03/06 | 45830–45908 | **Fire-duty overhaul pass 2** implemented + verified live (ladder, wellness, pause/resume, tick-synced RPS, handoff, locks). `.d` echo chamber → `.e` accept. Jukebox home slots + DJ auto-return; durations calibrated. Fertilizer bins suffocated Roz (death #1); explore feature removed. Memory-overhaul design written (`MEMORY_DESIGN_NOTES.md`, not built). | [[../procedures/keep-the-fire-going]], [[../places/fertilizer-bins]] |
| 2026-07-02 | 45799 | Bot diaries + per-bot music memory begin. `go_to_field` intent. Records never junk. **Journal privacy rule.** | [[../items/music-records]] |
| 2026-06-26 | — | BLizz killed Muse and Roz; damage-reactive `/kill` for modded hostiles | [[../creatures/blizz]] |
| 2026-06-25 | 45035 | Storytelling nights, named sheep (Frue, Fluffy), exploration (later removed) | [[../creatures/named-sheep]] |
| 2026-06-23 | 44929 | Wheat-alert snooze; potatoes are bio-fuel; unexplained death indoors | [[../places/house-hopper]] |
| 2026-06-18 | 44382 | **Claude brain mode** shipped; first two-bot fire coordination; log-doubling fixed | [[../procedures/claude-brain-mode]] |
| 2026-06-17 | — | prismarine-viewer + control bar at :3007; `bot.log` capped at 50 MB | [[prismarine-viewer-and-log-rotation]] |
| 2026-06-11 | — | Squirrel false positive → movement classifier; `/me` grammar. **Musing system deleted** (~2,300 lines) for LLM voice and persona-as-data. Self-reply loop (nick ≠ account). | [[persona-llm-migration]], [[musings-catalog-review]] |
| 2026-06-01/05 | 43493–43494 | **Project Bench driven** via synthesized `open_window`; plantball crafting (close → reopen computes); bio-diesel 8-batch rule; food-safety debounce; emergency bread; lily-pad pathfinder fix; ambient `/me`; Private ≠ Rain persona split | [[../procedures/project-bench-crafting]], [[../procedures/food-safety-loop]] |
| 2026-05-29/30 | 42846–42935 | Unified task system + bedtime yield; kitchen chest re-mapped; third bed; hopper quick-move (drains while you click); **"keep the fire going"** sustain loop; food-safety loop; non-blocking bake; pen door exit fix | [[../procedures/keep-the-fire-going]], [[../procedures/pen-door-traversal]] |
| 2026-05-21 | 42108 | North wheat field added to the harvest routine | [[../places/wheat-field-north]] |
| 2026-05-17 | — | Follow-me no longer falls back to the nearest player | — |
| 2026-05-13/14 | 41325–41431 | **Journal genesis.** Right-click harvest (wheat + potatoes); CCW nautilus; pond mapped, `x >= -286` clip; bake rewrite; shearing; door retry wrappers; door z-drift fix; brute method deleted | [[../procedures/right-click-harvest]], [[../places/potato-patch]] |

## 2026-12-11 — THE MINE CLUB, Episode 1324 on air (day 61579)

- Roz sailed home from the bee cabin (the boat had drifted past the dock end; one step to the plank edge put it in reach) and walked to the studio. A wrong `walk_route` argument (`name` instead of `route`) sent her to the igloo first; the reversed road brought her back clean.
- The show ran from the studio desk with Muse and Private both as guests, with jingles at the open, the segment change and the wrap. The guests took turns naturally; the feared double answers read as conversation. Namamom was welcomed as a listener.
- Encore: Muse sang the first five days of Christmas for Namamom through `repeat_line`. Verses past 120 characters were cut, because `capSong` (the persona's `singMaxChars`) applied to repeated lines too. Fix (uncommitted): `say(line, { exact: true })` skips the cap for a requested repeat.
