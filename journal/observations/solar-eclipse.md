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
- It is centred on **noon** (`dayLength / 4` = tick 6000) and lasts a set half-width on each side.
  The exact half-width comes from a static helper that has not been read yet.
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

On day 61694 the moon was already biting into the sun well before noon (tick 6000). Around tick 5400 the sun was a thick crescent with the dark disc covering much of it. The eclipse is gradual. Through the late morning the moon bites into the sun (partial, a growing crescent), it is total around noon, then the sun comes out the other side through the early afternoon. To catch it starting, be outside by about tick 5000.
