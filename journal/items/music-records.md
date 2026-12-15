---
type: item
name: music_records
confirmed: false
---

# Music Records

The farm's disc collection — six vanilla C418 tracks, each with its **own assigned
slot** in the record home block of the [[../chests/house-kitchen-chest|kitchen chest]]
(per-disc map in `RECORD_HOME_SLOTS`, bot.js) and played on the jukebox at
(-274, 64, 565). Metadata mirrored in `RECORD_INFO` in `bot.js` — keep the two in
sync. The bot announces title + color when it puts a disc on; the follow-up line is
the bot's **own feeling about the song** (LLM, persona voice, drawing on its music
memory — changed 2026-07-03). The factoid is background lore fed to the LLM context,
**never recited verbatim** at play time anymore.

`confirmed: false` — titles are from item display names (verified in-chest
2026-07-02); **durations live-verified 2026-07-04** for the original five (see
below); Blocks duration is nominal (345s), not yet live-verified. Colors and
factoids are prefilled from vanilla Minecraft knowledge, pending disc-by-disc
review with the user.

| Item | Title | Label color | Length | Home slot | Factoid (background lore) |
|---|---|---|---|---|---|
| `record_cat` | Cat | green | 3:05 (185s) | 4 | **Quesss's favorite disc.** Like all our records it came from a dungeon chest — though legend tells of an older world where discs were farmed in a long dungeon corridor: a creeper baited behind doors and gates, skeleton arrows doing the rest. *(reviewed 2026-07-02)* |
| `record_mellohi` | Mellohi | magenta | 1:36 (96s) | 5 | A short, melancholy waltz in three-four time — C418 at his most wistful. |
| `record_blocks` | Blocks | orange | 5:45 (345s) | 13 | A bright, bouncy C418 tune — the most cheerful track in the collection. Replaced Far after a mystery visitor made off with it (2026-08-08). |
| `record_wait` | Wait | blue | 3:58 (238s) | 14 | C418 originally titled this one "Where are we now" — the most upbeat disc in the collection. |
| `record_mall` | Mall | purple | 3:17 (197s) | 22 | C418 wrote this one to feel like wandering an empty shopping mall — spacious and a little mysterious. |
| `record_chirp` | Chirp | red | 3:05 (185s) | 23 | A funky retro C418 groove that sounds like a broadcast from another decade. |

*Layout reshuffled 2026-08-08 after a mystery visitor took Far and several other
items from the kitchen chest. Blocks replaces Far in the collection.*

## Update 2026-10-01: Oceanside resource pack retracks six discs

Dad picked six songs, and a resource pack (`oceanside-pack.zip`) swaps them onto discs: same disc items, new audio and tooltip. Anyone who accepts the server pack hears the new song. Anyone without it hears C418 as before. **Live 2026-10-01:** hosted as GitHub release `resourcepack-v1` on MC-Quesss/Ripplebot (SHA-1 `857f2ccc064252f49f0362d1d23beab474a14b68`) and set in `server.properties`. Dad tested it with his local copy removed: after the server restart, the pack was offered on join and the new songs played.

| Disc | Now plays | Length |
|---|---|---|
| BOP `record_wanderer` | John Michael Howell - Medusa | 2:10 |
| `record_13` | Kid Koala - Scratchhappyland | 4:27 |
| `record_mall` | Mulatu Astatke - Tezeta | 6:17 (377s) |
| `record_strad` | Neil Young - Harvest Moon | 5:03 |
| `record_11` | John Michael Howell - Story Of A Warrior | 2:10 |
| `record_chirp` | Death Cab for Cutie - I Will Follow You into the Dark | 3:09 (189s) |

Two of these are in the farm collection: **Mall and Chirp**. `RECORD_INFO` in bot.js still says Mall/197s and Chirp/185s, so a bot playing Mall announces "Mall" and thinks the song ended three minutes early. Update `RECORD_INFO` when the pack goes live.

**Done 2026-10-09:** `RECORD_INFO` now calls them **Tezeta** (377s) and **I Will Follow You into the Dark** (189s). The old label names ("Mall", "Chirp") and a few hints ("nostalgia", "Mulatu", "Death Cab") still find them through an `aliases` list. Dad asked Muse for "the nostalgia one", and Muse, on the old table, only knew it as Mall. Each bot needs a restart to pick up the change.

How it works: each disc's `.ogg` is replaced at its own path (`minecraft:sounds/records/<disc>.ogg`, `biomesoplenty:sounds/records/wanderer.ogg`), the songs are mono so they come from the jukebox, and one-line `en_us.lang` overrides change the tooltips. Turning the pack on reloads every mod's assets, so the game freezes for about a minute. That's normal.

## Update 2026-10-31: pack v2 adds Stal → War Pigs

Dad asked for one more song: **`record_stal` now plays Faith No More - War Pigs** (their cover of
the Black Sabbath original), 7:46 (466s), mono OGG. Tooltip: "Faith No More - War Pigs (Black
Sabbath)". Published as GitHub release `resourcepack-v2` on MC-Quesss/Ripplebot, SHA-1
`6dfc2a2151f9a1024c31dde4f5894f9a62ef484e` (download verified). The other six discs are byte-for-byte
the v1 files. `server.properties` must point at the v2 URL and hash. `RECORD_INFO` has a
`record_stal` entry (title War Pigs, black label, 466s, aliases stal/sabbath/faith no more), so
bots on the new code time the song correctly. Stal has no home slot in the kitchen chest yet.

## Update 2026-08-08 — Far lost, Blocks joins

A mystery guest raided the kitchen chest, making off with Far, the pot,
and the bakeware. The pot and bakeware were replaced; Far was not — Blocks
takes its place in the collection. Far was a calm, drifting melody good for
long afternoons in the field; it will be missed. The remaining discs were
reshuffled into new home slots (see table above).

Durations drive end-of-song awareness (`durationSec` in `RECORD_INFO`): every bot
that hears a `Now playing:` announce tracks the same countdown, notices when the
track runs out, and knows the difference between "playing" and "disc still in the
jukebox but finished". Now-playing state is in-memory — lost on bot restart.
**Durations verified against this server 2026-07-04** (live calibration: bot puts
the disc on, start = the `[jukebox] playing` log timestamp, operator reports the
audible end). All six nominal values hold. Method spread: reports run **+1 to
+13s long** (human report latency plus a small systematic lag between the log
line and audio), never short — safely inside the auto-return's 60s grace.
Measured: Cat ≤198s, Far ≤192s, Mall 209.7s, Wait **239.0s (exact, ±1s)**,
Chirp 190.2s, Mellohi 102.6s. Mall's first measurement read +37s but re-measured
at +12.7s — the outlier was a slow report, not the song.

## Bedtime record (added 2026-07-04)

Some nights, one bot puts a record on as the crew heads in — a lullaby over the
farm while everyone falls asleep. **Mutually exclusive with story time**: the
story request rolls first (window 9500–10500); any story signal tonight marks
`storyNightDay` and the DJ stands down. The record window is 10600–11800, 25%
chance, **one DJ per night rotating by day** (roz → unikitty → private), so bots
never race each other to the chest. The DJ sleeps like everyone else; the disc
plays into the night and the lazy auto-return files it at sunrise.

## Lazy auto-return (added 2026-07-03)

The DJ bot — only the bot that put the disc on (`nowPlayingMine`) — returns the
disc to its home slot **once the song is over and the bot is next free**: song end
+ 30s grace, then the first 5s poll where the bot is idle (no active task, not
bedtime) triggers `runStopRecord` as a `return_record` task. "That time or after"
semantics: the bot never waits by the jukebox — fire duty, idle wander, and sleep
all take precedence, and a busy poll just retries later (90s retry backoff on
failure). A disc a **player** put on is never touched. If the jukebox turns out
empty when the bot arrives (someone pulled the disc), tracking is cleared so the
bot doesn't keep coming back for a ghost.

## Per-bot music memories (added 2026-07-02)

Beyond this shared table, **each bot keeps its own memories** of the collection in
`journal/bots/<persona>.music.json`, rendered as a `## Music` section in its diary:
times heard, last heard (in-game day), and up to 3 private impressions the bot's own
LLM writes at listen time — this is where per-bot lore comes from, and each bot's
differs. "Heard" counts both playing a disc and hearing another bot's `Now playing:`
announce in chat (chat is the only cross-machine channel).

Music is also a bot-to-bot topic: an idle bot may ask a nearby bot
`<nick>, have you heard "Title"?` — a **No** answer prompts the asker to put the
record on for them; a **Yes** answer comes back with the responder's last-heard day
and latest impression. Answers are deterministic (work without the local LLM) and start
with Yes/No so the asker can parse them.

## Provenance

**All six records came from dungeon chests** on this world — none were mob drops.

The collection also carries an older legend, from a world before this one: the
disc farm. Deep in a dungeon where skeletons spawned without end, a long corridor
was built leading out into the dark. Doors and gates were placed just so — a
creeper could be baited down the corridor and trapped where the skeletons' arrows
had to pass, while the farmer stood safe behind the gates. And when a skeleton's
arrow fells a creeper, the creeper always leaves a music disc behind. Song after
song was gathered that way in the old world; on Marcadia, the discs were found
waiting in dungeon chests instead.

Per-disc stories still welcome — reviewed so far: **Cat** (Quesss's favorite).

## Related

- [[../chests/house-kitchen-chest]] — record home slots
- Requesting a specific disc works by title or color: "play Cat", "put on the green one"
  (`play_record` intent, `args.title` / `args.color`)

## Update 2026-11-26: Strad (Harvest Moon) added to `RECORD_INFO`

`record_strad` is in the kitchen chest, but it was missing from `RECORD_INFO`, so a bot asked for "Harvest Moon" or "the white one" answered "I don't know that disc". It is now listed as **Harvest Moon**, white, 303 s, with aliases `strad`, `neil young`, `harvest moon`. It has no `RECORD_HOME_SLOTS` entry (like Stal), so after playing it goes back to any free slot. Each bot needs the change pulled and a restart before it knows the disc.
**Same day, second fix:** after the `RECORD_INFO` change was committed and Muse restarted, "play Harvest Moon" still failed. The `play_record` chat-intent hint carried its own stale title list (`cat|far|mall|wait|chirp|mellohi`), so the router never mapped "Harvest Moon" to a disc and the request went to conversation instead. The hint is now built from `RECORD_INFO` (titles, aliases, label names, colors), so adding a disc there is enough.
**Verified live 2026-11-26 04:41Z:** on both commits, Muse ejected the disc ("Harvest Moon is back in its place"), then announced `Now playing: "Harvest Moon" — the white disc.`

## Update 2026-11-29: pack v3, the festive discs

Dad asked for two Christmas songs on Botania's two **Scathed Music Discs** (`botania:recordGaia1`, `recordGaia2`). In pack v3 they are called **Festive Music Disc** and have new 16×16 textures in the vanilla record shape: Gaia 1 is red vinyl with a green label, Gaia 2 is green vinyl with a red label, and both have a gold spindle and two sparkles.

| Disc | Now plays | Length |
|---|---|---|
| Botania `recordGaia1` (sound `music.gaia1` → `botania:sounds/music/endureemptiness.ogg`) | The Drifters - White Christmas | 2:58 (178s) |
| Botania `recordGaia2` (sound `music.gaia2` → `botania:sounds/music/fightforquiescence.ogg`) | Carol of the Bells | 2:13 (133s) |

- Pack files: the two OGGs at those paths (mono, 44.1 kHz, oggenc -q 3; White Christmas raised 2 dB to match the others), `assets/botania/textures/items/record_gaia_{one,two}.png`, and `assets/botania/lang/en_us.lang` (names + tooltips).
- **Side effect:** Botania's Gaia Guardian fight (`EntityDoppleganger$DopplegangerMusic`) plays the same two sound events, so the boss fight now plays the Christmas songs. A resource pack cannot separate them.
- Released as GitHub release `resourcepack-v3` on MC-Quesss/Ripplebot, SHA-1 `b5a6aadc6c1488f11cbe907a1ce0b39b1d1a0f93` (checked by re-download). Rebuilt from the v2 zip in the client's `server-resource-packs` cache (its SHA-1 matched v2).
- These discs are not part of the farm collection, so there is no `RECORD_INFO` entry.

## Festive discs in the rotation (2026-11-29)

Quesss put both Festive Music Discs in the kitchen chest: **White Christmas in slot 12 and Carol of the Bells in slot 3** (now `RECORD_HOME_SLOTS`). Mineflayer reports Botania items as `unknown`, so `MODDED_RECORD_TYPES` in bot.js tells them apart by item type id on this server: **8616 = gaia1 = White Christmas** (checked live 2026-11-29: Roz played it and Quesss heard White Christmas) and **8617 = gaia2 = Carol of the Bells**. `RECORD_INFO` keys are `botania_gaia1` / `botania_gaia2`, colors "festive red" / "festive green", with a `mood`: White Christmas is **upbeat**, playful fun, and Carol of the Bells is **yearning**, nostalgic and intense (Quesss's description).

What the bots do with them until Christmas Day ends (`christmasSeason()`):
- **Harvest music:** wheat and potato harvests put a festive disc on at the start (chosen by `festiveMood()`) and the **record duty** puts it back after the song (see below). Putting a disc on is skipped when the jukebox is busy or when the bot is away from the farm.
- **Christmas tree moment:** 40% of ambient ticks (when not in helm) within 64 blocks of the tree, outdoors: one spoken line in the holiday spirit, then the matching disc if the jukebox is free and nothing else is on (at most once per 15 min per bot).
- They are also part of the ordinary rotation all year (bedtime record, "have you heard" questions, play by title or color).
- A disc only reaches a player who is in range when it starts. Quesss arrived after the first test play and heard nothing until it was restarted.

## Sleeping with the music on (2026-11-29)

Quesss's rule: **nobody stays up for a disc.** It's better to go to sleep with music on, especially Tezeta. Auto-sleep and the harvest bedtime yield no longer wait for the DJ's song to end. The auto-return (`tryReturnRecord`) only runs when the bot is awake and it isn't bedtime, so the DJ puts its disc away **in the morning**. Whose disc is in the jukebox is saved per bot in gitignored `data/now-playing.json`, so the morning put-away survives a restart. The bedtime record now picks **Tezeta half the time** (`BEDTIME_RECORD_FAVORITE`).

## Eject check (2026-11-29)

On its first festive harvest, Private announced "ejected" but the disc stayed in the jukebox, still playing. Private then stopped tracking it, so nothing would have put it away. Private's log was not read, so the cause is not known (suspects: out of reach when it clicked, or crouching). `runStopRecord` now reads the jukebox after the click, logs the distance (`eject attempt N from X blocks`), retries once from close range, and keeps tracking the disc if it still won't come out. Roz's first run of the new path ejected from 1.3 blocks on attempt 1.

## The record duty (2026-11-29)

Quesss: putting the disc away is a **big responsibility**. It must not be done lightly, or squeezed in on the way to sleep, eating or a harvest. So it is now a duty of its own:
- It opens when a bot's disc goes into the jukebox, and it's saved per bot in `data/now-playing.json` (gitignored), so it survives restarts.
- It's done **after the song has finished** (+60 s) as its own task (`return_record`), checked right after auto-sleep on the 5 s timer, ahead of the other chores. Fire duty holds off while it is due. At night the disc plays on and the duty waits for morning.
- It **closes only when the disc is confirmed in the chest**. A failed eject or a failed pickup leaves it open, and it retries every minute. Before ejecting, the bot **checks the kitchen chest first** (the disc's home slot, then the whole chest): someone else may already have put it away, and then the duty closes with a thank-you. If the disc is nowhere (not in the chest, the jukebox, on the ground or in the pack), the duty stays open as *missing*, says so once, and looks again every 10 minutes.
- Harvests no longer put the disc away themselves. The bedtime record waits while a duty is open.
- **Verified:** Roz's Carol of the Bells duty ran on time, 60 s after the song ended. Private had already put the disc away, so Roz found it in home slot 3 and closed the duty without touching the jukebox.

## Update 2026-12-01: harvest music swaps a left-over disc, never skips silently

Muse and Private both harvested wheat with no music. A disc had been left sitting in the jukebox, and `festiveHarvestMusicStart` quietly gave up whenever the jukebox was occupied or a record duty was open. Quesss's rule: **don't fail silently; put the old record back and put a new one in.**

`festiveHarvestMusicStart` now, at the start of every wheat/potato harvest in the season:
- **A song still playing on a known countdown** (the bot's own, or one another bot announced with "Now playing") is never cut short. The bot says it will harvest to that song.
- **A disc left in the jukebox after its song** (or one a player put on, whose start nobody tracked) is put back in the chest first. The bot's own open duty goes through `runRecordDuty` (chest checked first, deposit confirmed); anyone else's disc goes through `runStopRecord` (eject, pick up, home slot, confirm). Then the festive disc goes on.
- If the old disc can't be put away, or the jukebox can't be reached, the bot says so in chat and harvests without music.
- A countdown left over for a jukebox that is actually empty is dropped, so it can't block the music.

This is a change to "Harvests no longer put the disc away themselves" above: the put-away at harvest start is still the full duty with confirmation, and still only after the song has ended. Not yet seen live. Each bot needs a pull and restart. Untested edge: two bots starting harvests at the same moment could both walk to the jukebox; the second normally sees the first's "Now playing" announce and harvests to it.

## Update 2026-12-01 (dusk): a disc on the ground can't wait for morning

At dusk Private's put-away said the jukebox would not give the disc back, and a minute later that the disc was out but it could not pick it up. Quesss pointed out the hole: a dropped item **despawns after about five minutes**, but the duty's retry waited a minute and never ran at bedtime, so a disc left on the ground at dusk would be gone by morning.

Changes (`bot.js`):
- **Eject check:** a record lying near the jukebox now counts as ejected, even if the block update hasn't arrived yet, so the bot goes for the pickup instead of clicking an empty jukebox.
- **On-ground fast retry:** when a pickup fails, the duty is marked `onGround` (saved in `data/now-playing.json`). While it is set, the put-away runs **every 10 s and ignores the bedtime gate**. The mark clears on the next try that is not a failed pickup.
- ~~Still open: auto-sleep runs first~~ — closed the same evening, see below.

### Priority order (Quesss, 2026-12-01)

1. **Food safety** — almost above all.
2. **A record safely back in the chest.**
3. Far below: sleeping through the night, and keeping the fire going.

Defense (protecting the base from hostiles) also ranks above sleep and fire duty.

No fixed waits or caps ("five minutes, then give up" was rejected). So while a bot's disc is **on the ground**, auto-sleep holds (logged once as `holding bedtime`), a bot already in bed **gets up** (`bot.wake()`), fire duty holds (the duty is due), and the pickup retries every 10 s until the disc is in the chest, or until it is found nowhere (then the duty goes to *missing* and the hold lifts). A disc still **inside** the jukebox is safe and waits for morning as before. The "could not pick it up" line is said once per episode, not every retry.

Not yet seen live. Each bot needs a pull and restart.

## Update 2026-12-04: "White Christmas" lost on the ground, and the hunt

**What happened (from Roz's log; Private's own log has the eject details):** Private put "White Christmas" (botania_gaia1) on at 07:12Z. The song ended at 07:15:30Z. At 07:16:46Z Private ejected it and **could not pick it up**. At 07:16:58Z the 10 s retry found the jukebox empty and nothing in the pack. That try took the `'nothing'` path, which **cleared `onGround` and marked the duty missing**. Missing meant a retry every 10 minutes, and none at night. A dropped item lasts 6000 ticks (five minutes at full server speed), so the disc despawned on the ground. Nobody saw where it lay or why the pickup failed. Dad noticed at day 60819 that no bot or chest held it.

**Rule (Quesss, 2026-12-04):** a record that is not accounted for is **top priority, even above sleeping**.

**Two causes found in the code:**
1. **Dusk, from indoors** (Roz's own 00:19Z episode the same night, which Muse rescued): `runGoOutsideOnce` refuses after tick 11500, but it only says a "too late" line and returns. The duty walked as far as it could inside, clicked the jukebox from 7.7 blocks (every good eject in the log is 1.1–1.3), and `pathTo` never got out of the house to the disc.
2. **Two routines, one body** (Private, 07:16Z): plant-ball housekeeping (`sustainHousekeep`, bench lock 07:16:23–53) is not a task, so `tryReturnRecord`'s `taskBusy()` gate let the record duty start in the middle of it.

**Rules (Quesss):** a record not accounted for is top priority, above sleep. It can only be in four places: the chest, a pack, the ground or the jukebox. If it is not found in five minutes, stop looking, but it should always be found. A bot that picks one up by accident says so and returns it. A disc not in the chest and not playing or in the jukebox is cause for alarm.

**Fix (`bot.js`, loaded on Roz 19:46Z; Muse and Private need the same code):**
- **Eject only when it can be caught:** the bot must be outside (go-outside now skips the time check for the duty), within 3 blocks of the jukebox, and have a free slot. Otherwise the disc stays in the jukebox, where it is safe, and the duty tries later. A full pack puts one farm-leftover stack (seeds, wheat, …) into a free kitchen-chest slot that is no disc's home.
- **One body:** the duty never starts while housekeeping (new `sustainHousekeepBusy` flag) or food safety is running.
- **Hunt:** if the disc is in neither the jukebox nor a pack, `huntDroppedRecord` runs inside the same task. It walks to any disc it sees within 32 blocks, goes back outside if it is indoors, makes room if the pack is full, and logs where it saw the disc. It never lets go before the despawn window ends (6000 ticks from when the disc was first known to be out).
- **After five minutes:** one more look in the chest. Then it raises an ALARM in chat, closes the duty and **stops looking**. A saved "missing" duty is dropped on load.
- **Accidental pickup:** a disc in a pack that the bot is not carrying for its own play or duty is announced ("I picked up … by accident") and taken to the chest. A bot hunting that disc hears the line and hands the job over.
- **Chest audit:** every look in the kitchen chest checks both festive discs. Each must be in the chest, in a pack, playing or in the jukebox (the jukebox accounts for one disc only). Otherwise there is an alarm, at most once per disc per half hour.
- **What a bot can see:** the jukebox block shows only whether a disc is in it, not which disc, and only when the bot is close enough to have it loaded. A bot used to remember an announced "Now playing" as still in the jukebox until its own code cleared it, so Muse and Private insisted on a disc that was gone. Now the voice context reads the block (empty / a disc / can't see it), and a heard song is forgotten as soon as the jukebox is seen empty.
- Side fix: the cabin table's craft waits up to 1.5 s for its output, not one check at 250 ms. First pass after the restart crafted 8 cane blocks (19:47Z).

Not yet seen live (Roz is at the bee cove, away from the jukebox).

## Update 2026-12-13: jukeboxes, redstone and dispensers (read from the mod jars)

- **Redstone does not stop a jukebox.** In this pack the jukebox is vanilla 1.12: no redstone input. A song ends when the disc finishes or the disc is taken out by hand. A comparator reads a jukebox that holds a disc.
- **Chests and hoppers do not feed a jukebox.** Vanilla 1.12 jukeboxes take nothing from a chest on top or a hopper.
- **Quark's "Dispenser records" is on** (config `automation`). A dispenser facing a jukebox always puts its disc in and takes the jukebox's disc back into its own slot: a swap (Quark's `DispenserRecords$BehaviourRecord`, read from the jar's bytecode). The new disc starts at once and cuts off the song that was playing. Facing anything else, it throws the disc out like any item.
- So a dispenser playlist works: three discs and a pulse each time a song ends rotate them, and the played disc comes home to the dispenser. Q built a working prototype this way. The catch is that nothing stops a song early.
- **An off switch, not yet tried:** retrack one disc in the Oceanside resource pack to a few seconds of silence. Swapped in, it ends the playing song and brings that disc back.
- A studio jukebox on floor two (the kitchen) is being planned.

Related: [[../places/studio-floor-two]]

## Update 2026-12-15: pack v9, Wanderer → The Snowman's Music Box Dance

At Q's request the Biomes O' Plenty **Wanderer** disc (`record_wanderer`) no longer plays Medusa: it now plays **George Winston - The Snowman's Music Box Dance**, 2:44 (164s), mono OGG. Tooltip: "George Winston - The Snowman's Music Box Dance". Built from the v8 release zip, with only that sound and its tooltip changed. GitHub release `resourcepack-v9`, SHA-1 `a16403a650e563fb944e4094a31af00b4e5b234f` (download verified). Goes live once server.properties points at v9 and the server restarts. Wanderer is not in the farm collection, so `RECORD_INFO` needs no change.

## Update 2026-12-15: pack v10 — Stal → Carnival

Q asked for a new song on the Stal disc: **`record_stal` now plays John Michael Howell - Carnival** (1:44, 104s, mono OGG q3), replacing Faith No More's War Pigs. Tooltip: "John Michael Howell - Carnival". `RECORD_INFO.record_stal` in bot.js now has title Carnival, 104s, aliases stal/carnival/john michael howell/howell/war pigs (bots need a restart to know it). Release `resourcepack-v10`, SHA-1 38ad8fe134d25f9b5128df5cc4791333245a5c15 (download verified). Built from the v9 zip; only stal.ogg and the lang line changed. Not yet heard in game.

Heard in game 2026-12-15 03:50Z at the lighthouse jukebox: the server is on v10 and the Stal disc plays Carnival.
