---
type: procedure
name: exit_house
start: house_center
end: outside_orientation
confirmed: true
---

# Exit House

From [[../places/house-center]] to [[../places/outside-orientation]]. Pressure plate auto-opens [[../places/house-door]] on approach. **Do NOT** `activate_block` on exit — it toggles the door closed.

## Steps

1. Pathfind to `house_center` (-268, 65, 572), `range=0`.
2. Verify on the orientation block:
   - `y ≈ 65.0` (≥65.5 means the bot is on a chest — re-route via bedside (-268, 65, 570) range=1, then to center)
   - xz within 1.5 of (-268, 572)
3. `look yaw=1.5708 pitch=0` (west). **Wait for `rawState.yaw` to converge within 0.25 rad.** Abort if not.
4. `walk_until axis=x target=-275 direction=lte max_ms=8000`. Bail on HP drop or death.
6. Verify: x ≈ -275, y=64, deaths unchanged. On `outside_orientation`.

## Failure modes (history)
- Yaw didn't take → walked east into furnace. **Mitigation: yaw convergence check.**
- Stood on chest → walked off into wall. **Mitigation: y check.**
- Used `control forward` with duration → wildly variable; sometimes died from suffocation in door. **Mitigation: never duration-based control through doors.**

## Update 2026-07-07 — proactive threshold strafe (user fix, verified 3/3)

User insight: most first-attempt exit hangups were the **north-jamb catch at
x≈-270.8** — the reactive right-strafe pulses rescued poorly (observed same
evening: 3 pulses, still "didn't clear door", full retry needed). Fix: a
**proactive one-shot 150ms LEFT (south, +z) strafe fired as x crosses -270.3**,
steering around the jamb before it catches. `walkUntilAxis` gained a
`thresholdStrafe: { at, strafe, ms }` option; the exit walk passes
`{ at: -270.3, strafe: 'left', ms: 150 }`. Reactive right-pulse kept as fallback.

Verified with 3 consecutive enter→exit drills: every exit logged
`threshold strafe left 150ms at x≈-270.3..-270.5` then `arrived (-275, 64, 573)
onPad=true` ~1.2s later — zero snags, zero retries, first attempt every time.

## Related
- [[../places/orientation-blocks]]
- [[../places/yaw-convention]]
- [[enter-house]]

## Update 2026-10-01 — wrong-way guard + heading lock

- Each alignment step faces its own heading (x: west/east, z: north/south), refuses to walk if the turn didn't take, and holds that heading with `maintainYaw`. The doorway walk holds west the same way.
- `walk_until` now stops on 0.75 blocks of backward travel (`WRONG_WAY`), so a bad heading can't charge into a wall for the full timeout.
- The retry's reset step (`resetToHouseSide`) used to face **south** when it meant north (yaw π, not 0). Fixed; see [[yaw-convention]].
- `confirmed: false` for the new code until a live exit is observed.

## Update 2026-10-09: the door line is z 572.4, not 572.5 (applies to entering too)

- **Geometry:** the house door (type 571, facing west, hinge left) folds against the **south** edge of its block when open (z 572.81–573). The plank wall puts the north edge at 572.0. With a body ±0.3 wide, the clear band for the body's center is **z 572.30–572.51**. The old line, 572.5 ± 0.15, sat on the south edge of that band.
- **Measured live, both edges:** an entry from 572.595 jammed and 572.493 passed (south edge); an entry from 572.283 jammed and 572.303 passed (north edge). Two exits started on the new line snagged the north wall at (-270.7, 572.24) because of the old north threshold nudge, which has now been removed.
- **Line-up without the crouch (Dad's request):** sneak-walking is gone. Taps cover the distance, but one tap from standing always moves ~0.21, wider than the ±0.09 window, so taps alone hop across it (572.283 ↔ 572.493). The line-up taps to within one tap, then slides the rest (`exitAlignStep`; the bot's client owns its position). Since then every start has been 572.397–572.403.
- **Results on the final code:** 17 of 19 crossings arrived on the first try, from the boardwalk landing, the wheat field center, the north field and the pads. The 2 timeouts stopped inside the house at x -271.7 and -271.4 with Muse on the inside pad (-267.6, 572.5) and walking to the bench and hopper. That points to a bot in the way, not the door.
- `confirmed: true` for the new line-up. **Muse and Private still run the old code** and need it pulled before they benefit.

## Update — 2026-12-23: two bots at one door

- **Seen (day 63061):** Private started out about two seconds after Muse had gone through, and was held at x -270.57 for eight seconds. The server refused the moves, which fits a door that was shut. The walk ignores the door's shape, so the bot believed the way was clear.
- **Likely cause, not proven:** the plate inside and a click from outside each flip the door, so close timing between two bots can leave it shut under the second one.
- **Now:** while it walks through, in either direction, the bot watches the real door. If it stays shut in front of the bot for 0.8 seconds, the bot clicks it open, three times at most, and logs it. This is the one time a bot clicks the door on the way out. Not yet run live.
