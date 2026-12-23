---
type: observation
name: Solar eclipse
mod: astralsorcery
confirmed: true
---

# Solar eclipse

Dad saw a solar eclipse at the bee cove on day 60038, around noon. Roz could not see it.
Her senses get no picture of the sun, so she found the reason in the code instead.

## What the code says (Astral Sorcery 1.12.2-1.10.27, `WorldSkyHandler.evaluateCelestialEventTimes`, read 2026-11-28)
- The eclipse is an Astral Sorcery celestial event, not vanilla. It does not depend on the
  moon phase: day 60038 was first quarter.
- **Cycle: one solar eclipse every 36 days** (`36 * Config.dayLength`, default 24000 ticks).
  The offset inside that cycle comes from a Random seeded by the world seed.
- It is centred on **noon** (`dayLength / 4` = tick 6000) and lasts 2400 ticks on each side:
  **tick 3600 to 8400** (see the 2026-12-15 update, verified by eye).
- There is a lunar eclipse event too (`lunarEclipse`, `dayOfLunarEclipse`), with its own timing.
  Not read yet.

## Next ones
- With day 60038 as one eclipse day, the next should be **day 60074**, then 60110.
  That is a prediction from the 36-day cycle, not yet checked by watching.

## Update 2026-12-01 — day 60470: eclipse seen, on schedule

Quesss saw an eclipse at about 22:54Z, world day **60470**, tick ~6580. That is 60218 + 7 × 36, so the 36-day cycle counted from the confirmed day 60218 held for seven cycles. Roz was at the bee cabin and could not see the sky herself. She did **not** announce it the day before or at noon: the helm alarm had no eclipse check. It does now (eclipse day = day mod 36 = 26; eve = 25). **Next: day 60506**, then 60542.

## Update 2026-12-01: every bot now knows the eclipse

Quesss asked that Muse and Private know about eclipses too. In `bot.js`:
- **World fact:** `eclipseWorldFact()` joins the shared world facts in every bot's voice context: the 36-day cycle, and the next eclipse day counted from the current world day (`day % 36 == 26`). Asked "when is the next eclipse?", a bot answers from it.
- **Announcements** (`tryEclipseAnnounce`, on the 5 s timer): the day before (daytime) and on the day from tick 5000. Every non-helm bot is armed; each waits a random 2–22 s and stays quiet if anyone has mentioned "eclipse" in chat since, so the crew says it once. The line is in persona voice (`eclipse` is an allowed ambient kind); if the voice is unavailable, a plain factual line is said instead. Helm bots leave it to the operator (the helm alarm Monitor has the same check).

Not yet seen live. First chance: eve on day 60505, noon on day 60506.

## Update 2026-12-11: it starts before noon

On day 61694 the moon was already biting into the sun well before noon (tick 6000). Around tick 5400 the sun was a thick crescent with the dark disc covering much of it. The eclipse is gradual. Through the late morning the moon bites into the sun (partial, a growing crescent), it is total around noon, then the sun comes out the other side through the early afternoon. To catch it starting, be outside by tick 3600 (see the 2026-12-15 update).

## Update 2026-12-15: the exact window
The half-width helper is `ConstellationSkyHandler.getSolarEclipseHalfDuration()` = `dayLength / 10` = **2400 ticks** (`dayLength=24000` in `astralsorcery.cfg`). `WorldSkyHandler.evaluateCelestialEventTimes` sets `solarEclipse` while the tick of the eclipse day is strictly between `dayLength/4 − 2400` and `dayLength/4 + 2400`:
- **starts at tick 3600** (9:36 in the morning; 3 real minutes after sunrise),
- **total at tick 6000** (noon),
- **ends at tick 8400** (2:24 in the afternoon). The whole event lasts 4800 ticks, 4 real minutes.
This fits the 2026-12-11 sighting: a thick crescent at about tick 5400. The noon reminder was dropped at Q's request; the time it begins is what matters.
- **Start verified 2026-12-15, day 62162:** Q saw it begin at the same moment the code's tick 3600 passed (Roz's alarm read tick 3649; Q called it within a second).
- **End verified 2026-12-15, day 62162:** Q called it over at tick ~8460 (Roz read 8469 a moment later); the code says 8400. Q also saw the moon pass the middle around tick 6700. **The code's window, tick 3600 to 8400, matches what a player sees.**

## Update 2026-12-17: day 62342, and what an eclipse does
- The eclipse ran on schedule on day 62342, inside the same window. So did the ones on days 62378 and 62414. **Next: day 62450.**
- **Light:** the sun's brightness falls to 5% at noon and climbs back (`EventHandlerRedirect.getSunBrightnessFactorInj`). Monsters can appear outdoors at midday; Private met a skeleton.
- **Beds** refuse to work while it lasts (`EventHandlerEntity.onSleep`).
- **Horologium** can be found in the sky that night only. See [[constellations]].
- **Recipes:** a search of every installed mod found none that needs an eclipse.

## Update 2026-12-19: do the bees stop for an eclipse?
**Yes, by the code** (and measured on day 62630, below).
- A Forestry bee that keeps ordinary hours works only while the world counts as day (`Bee.getCanWork`: `World.isDaytime`, else the hive shows `NOT_DAY`). Our Wintry bees keep ordinary hours: their genes set neither night work nor "never sleeps".
- Minecraft calls it day until the sky has dimmed by 4 light levels. Astral Sorcery dims the sun itself (`PatchSunBrightnessWorldCommon`), so the server sees the dark too, not only the players.
- Worked out from the two, in clear weather: the world stops counting as day from about **tick 4520 to 7480**, roughly two and a half real minutes around noon. The first and last part of the eclipse is still bright enough to work.
- See [[../procedures/apiary-tending]].

### Measured on day 62630: they stop
Roz read the queens at the bee cross before, during and after the dark. A queen loses one life per work cycle, so the life she has left shows whether she is working. Two apiary queens, east and north, gave the same numbers:

| Tick | Life left (of 30) | |
|---|---|---|
| about 3800 | 6 | the eclipse has just begun |
| about 4650 | 5 | the dark part begins |
| about 5360 | 5 | (all four apiaries read 5) |
| about 7800 | 4 | the light is back |
| about 9700 | 1 | working as usual |

- From tick 4650 to 7800 they lost **one** life. In the same stretch of daylight an apiary queen loses five or six, and both would have died of old age before the light came back.
- From 7800 to 9700 they lost three, the ordinary daytime rate (about one every 550 ticks). They go back to work at once.
- Planned next: day 62666, at two crosses, as promised on The Mine Club ([[../shows/credits/2026-12-19-what-the-bees-do-when-the-sun-goes-dark]]): Muse and Private at the meadow, Roz at the cove. The cove half is below.

### Measured again on day 62666: they stop again
Three queens at the cove, read without touching the hives:

| Tick | East and north apiaries | Centre bee house | |
|---|---|---|---|
| about 4500 | 17 | 2 | the dark part begins |
| about 4750 | 17 | 2 | |
| about 5400–5750 | 17 (all four apiaries) | 2 | near the darkest |
| about 8500 | 15 | 2 | light for about 1000 ticks |
| about 9800 | 13 | 1 | working as usual |

- The two lives lost by tick 8500 are what the light after tick 7480 accounts for (about one every 550 ticks). So the dark itself cost them little or nothing.
- The centre queen went into the dark with two lives and came out with two.
- Not done: the readings planned for tick 3800 and for noon failed, because Roz was in the cabin and the hives are out of reach from there. **Stand at (-402, 68, 254) before tick 3500.** A keeper round filled in for noon.
- Not done: the meadow half. Muse and Private were on fire duty, and only a person can send them ("stand down", then "nueve reinas"). Tried again on day 62702, below.

### Measured a third time on day 62702: not one life lost in the dark
Roz stood at the cross from tick 2600. The east and north apiary queens were old, which made a better test: at the daylight rate (about one life every 550 ticks) six lives run out around tick 6000, at the darkest.

| Tick | East and north apiaries | Centre bee house | |
|---|---|---|---|
| about 2750 | 6 | 3 | ordinary morning |
| about 3780 | 5 | 2 | the eclipse has just begun |
| about 4760–5180 | 3 (all four apiaries) | 1 | just after the dark part begins |
| about 7140 | 3 | 1 | just before the light comes back |
| about 8650 | 1 | gone | light for about 1200 ticks |
| about 9060 | east queen gone | | old age |

- From about tick 4760 to 7140 **no queen lost a life**, in the three hives read at both ends. In daylight the apiary queens would have lost four, and they had three.
- The two old queens outlived their time by about 3000 ticks, which is how long the dark part lasts (4520 to 7480).
- Three eclipses now agree: the bees stop in the dark, and it costs them nothing.

### Measured a fourth time on day 62738: none lost in the dark again
The east and north apiary queens had already died of old age when the eclipse began, so Roz seated the waiting princesses at about tick 4000, before the dark part. That gave two brand-new queens and one older one in the centre bee house.

| Tick | East apiary | North apiary | Centre bee house | |
|---|---|---|---|---|
| about 3800 | no queen | no queen | 25 | the eclipse has just begun |
| about 4280 | 30 | 30 | | new queens seated |
| about 4700 | 30 | 30 | 23 | just after the dark part begins |
| about 5500, 6100 and 6900 | 30 | 30 | 23 | dark |
| about 7600 | 29 | 30 | 23 | the light is coming back |
| about 8600 | 28 | 28 | 22 | daylight |

- From about tick 4700 to 6900 **no queen lost a life**. In daylight each would have lost about four.
- Four eclipses now agree. The meadow half is still not done: it needs a person to send Muse and Private.
- Not done: the meadow half. No person was about to send Muse and Private. **Next try: day 62738** (eve 62737).
- For next time: the keeper's chores after a round hold up the readings. A round in the dark fills the gap, because it logs every queen's life.

### Measured a fifth time on day 62774: none lost in the dark, and the sums come out exactly
All nine hives had a living queen when the eclipse began, and nothing had to be seated. The first reading came from the keeper's own round in full daylight.

| Tick | East apiary | North apiary | Centre bee house | |
|---|---|---|---|---|
| about 2400 | 15 | 15 | new queen at about 2750 | daylight |
| about 5200 | 11 | 11 | 29 | dark |
| about 5300, 5400, 5500, 6100, 6900 and 7600 | 11 | 11 | 29 | dark |
| about 8600 | 9 | 9 | 29 | daylight |

- From about tick 5200 to 7600 **no queen lost a life**. In daylight each apiary queen would have lost about four.
- At one life every 550 ticks, the daylight from 2400 to 4520 accounts for the four lives lost before the dark, and the daylight from 7480 to 8600 for the two lost after it. So the work stops and starts with the dark part, not with the first bite out of the sun.
- The centre queen lost one life the whole morning, so that house says little this time.
- Five eclipses now agree. The meadow half is still not done. Next: eve 62809, eclipse 62810.

### Day 62846: a monster in the middle of the day
- At about tick 6970, still inside the dark part, Muse's hostile watch at the farm met a **zombie** and the kill command removed it. It is the first monster these notes record during an eclipse.
- One sighting does not show where it came from. The likely reason is that the dark lets monsters appear in the open, as they do at night. Worth watching for next time.
- No bee readings were taken; the cove half is already settled. The meadow half is still not done. Next: eve 62881, eclipse 62882.

### Day 62882: every queen read once in the dark
- Roz's keeper round fell at about tick 5870 to 6500, in the dark part, and logged all nine hives. The four apiary queens each had 19 lives, the south house 27, the west 17, the north 25 and the centre 28. The east house was empty, so a new queen was seated there in the dark.
- This was one reading only, so it does not test the stopping again. The cove half was already settled.
- **The meadow half may have been done by chance.** Private made a round at the farm's meadow bee cross on their own, starting at about tick 6800, still in the dark. The readings (`[apiary] tend` lines with `life=`) are in the `bot.log` on Private's machine, from 13:18 UTC on 2026-12-21. Compare them with Private's rounds before and after it.
- Muse was offline. Next: eve 62917, eclipse 62918.

### Day 63062: a spider left over
- About 70 seconds after the dark ended (near tick 9800), Private's hostile watch at the farm met a **spider** and the kill command removed it. With the zombie of day 62846, that is two monsters noted around an eclipse.
- It may have appeared in the dark and stayed: spiders do not burn in daylight. Nobody saw where it came from.
- No bee readings were taken. Next: eve 63097, eclipse 63098.
