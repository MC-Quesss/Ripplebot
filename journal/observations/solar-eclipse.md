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
