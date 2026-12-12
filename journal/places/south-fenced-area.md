---
type: place
name: south_fenced_area
bounds_x: -282..-274
bounds_z: 574..578
y: 64
fence_block: spruce_fence
adjacent_to: outside_orientation
confirmed: true
---

# South Fenced Area

A spruce-fenced enclosure directly south of [[outside-orientation]]. Houses 28 sheep for [[../procedures/shear-sheep]].

## Layout (verified 2026-05-14)

Block-level survey of the fence + interior:

```
       -282  -281  -280  -279  -278  -277  -276  -275  -274
z=574   F     F     F     F    [D]    F     F     F     ·    ← door at -278; gap at -274 corner
z=575   F     ·     ·     ·     ·     ·     ·     F     F    ← interior z (note: -275 is fence!)
z=576   F     ·     ·     ·     ·     ·     ·     ·     ·    ← interior z (full 7-wide)
z=577   F     ·     ·     ·     ·     ·     ·     ·     ·    ← interior z (full 7-wide)
z=578   F     F     F     F     F     F     F     F     F    ← solid south wall
```

- **North edge:** z=574 with a **wooden door** at (-278, 64, 574) — bot's canonical entrance. See [[../procedures/pen-door-traversal]].
- **East edge:** mostly fence at x=-274 z=575 and x=-275 z=575; the (-274, 64, 574) corner is open but doesn't lead anywhere walkable from outside.
- **South edge:** solid fence at z=578.
- **West edge:** solid fence at x=-282.
- Fences sit at y=64 on dirt at y=63. Walking surface inside is y=64 same as outside.

**Interior walkable area (7×3 = 21 tiles):**
- z=575: x=-281..-276 (6 tiles, since x=-275 is fence on this row)
- z=576: x=-281..-275 (7 tiles)
- z=577: x=-281..-275 (7 tiles)

## Adjacent stairs

Two sets of `spruce_stairs` flank the enclosure:

| Set | Coords | Function |
|---|---|---|
| **East stairs** | (-274, 64, 571), (-274, 64, 572), (-274, 64, 573) | Just east of [[outside-orientation]]. Three steps at y=64 — likely a lip up to the door area. |
| **West stairs** | (-284, 63, 572), (-285, 63, 572) | Two steps at y=63, **descending** from the y=64 ground level. End of the fence's north-west corner walking line — user described this as "following the fence west, you'll end up near the stairs." |

## Approach the west stairs

From [[outside-orientation]] at (-275, 64, 572):
1. Pathfind to (-282, 64, 573) range=1 — lands the bot just inside the NW fence corner area, on solid ground at y=64.
2. The west stairs at (-284..-285, 63, 572) are two tiles further west and one block down.

Confirmed safe to walk: bot reached (-282.35, 64, 573.5) without snags or damage on first attempt, HP 19→19, deaths 0.

## Why it's here — sheep pen, confirmed 2026-05-14

The pen holds **28 sheep** for [[../procedures/shear-sheep]]. Sheep stay penned by the fence and door; the bot enters via the door to shear from inside.

## Bot entry: the door at (-278, 64, 574)

A wooden door replaced the original fence gap. Same traversal pattern as the house front door — pressure-plate pads on each side, state-verified open/close. See [[../procedures/pen-door-traversal]] for the full procedure.

## Related
- [[outside-orientation]] — adjacent pad, north of the fence
- [[../items/shears]] — tool for shearing
- [[house-door]] — the fence enclosure is south of the door

## Update — 2026-12-12: live sheep count

The 28 above is an old count. A bot now counts the pen itself: every 30 s, when it is within 16 blocks of the pen, it counts the sheep the server sends it on the pen floor (rows z 575-577, x -281…-274, the first row stopping at x -276), plus any loose within 24 blocks, and writes it to Heath as "the sheep pen" (valid 10 min; "saw" when outdoors within 16 blocks, otherwise "sensed"). The server only sends creatures within about 48 blocks, so from the studio (about 90 blocks away) no bot can count them; there the last count is given with its age, or "I don't know". bot.js, uncommitted.

First live count (Muse, 2026-12-12 00:34Z, sensed from the farmhouse): **7 sheep in the pen, 2 loose nearby**, well down from the 28 above. Checked by eye the same minute: **9 sheep in the pen**. The 2 "loose" were penned: the first version tested exact positions against x ≤ -274 and z ≤ 578, which left out most of the pen's east and south block rows. Now it tests the block a sheep stands in.

Survey 2026-12-12 morning (Roz, at the gate, y 64): the pen floor is rows z 575-577 from x -281 to -274, except row 575, which stops at x -276 (fence at -275/-274). The fence runs along x -282, z 574 (door at -278, plank at -279/-277, cobble at -274) and z 578; a dirt bank closes the east side at x -273. Modded block 3855 sits at (-281, 64, 576). The old "7×3" interior above missed the x -274 column on rows 576-577. Count at the gate: **9 sheep, all in the pen**. From 20 blocks away, just after arriving, the same pen showed only 7, so counts are taken from within 16 blocks.

## Update — 2026-12-12: the doorway counts

A count of 8 in the pen and 1 loose, with 9 in the pen, came from a sheep standing in the doorway at (-278, 64, 574), behind the closed door. The door's panel closes on the north edge of its block, so the doorway cell is on the pen side. The count now includes sheep in that cell; walking still treats the doorway as the threshold. Checked at the gate: 9 sheep, one of them in the doorway.
