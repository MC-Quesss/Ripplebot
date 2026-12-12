---
type: place
name: Studio, lobby
coords: (-293, 67, 486)
confirmed: true
---

# Studio, lobby

Block-by-block plan of the ground floor of the [[office|studio]] building, from a survey on 2026-12-12 (y 60–68). Checked square by square on 2026-12-12 and marked final, the same way as [[studio-floor-two|floor two]] and [[studio-floor-three|floor three]]. Colour plan: [[studio-floor-one.pdf]].

North is up. One character is one block at standing height (feet y 67); the ruler gives the last digit of x, from x -307 to x -288.

```
      76543210987654321098
z 477      ###############
z 478      #LLUUULL#######
z 479      #LLUUULL##3EE##
z 480      #LLVVVLL##2EE##
z 481 ######LLVVVLLF#1EE##
z 482 ###..######~####~###
z 483 ###..........#.....#
z 484 #..................#
z 485 #..................#
z 486 #..................#
z 487 #..................#
z 488 ###..............###
z 489 ###........#...#.###
z 490 ############d#d#####
```

| Mark | Meaning |
|---|---|
| `.` | Floor (walkable) |
| `#` | Wall / window |
| `~` | Arch or doorway (walk-through) |
| `d` | Front door |
| `F` | Fibre cable |
| `E` | Elevator |
| `1` | Lift button 1: to floor one, the lobby (a button on the wall under its floor sign, not a path) |
| `2` | Lift button 2: to floor two, the kitchen (a button on the wall under its floor sign, not a path) |
| `3` | Lift button 3: to floor three, the studio (a button on the wall under its floor sign, not a path) |
| `U` | Stairs |
| `V` | Stairs down |
| `L` | Stairwell landing |
| (blank) | Outside the room, or a drop of two blocks or more |

## What is where

- **The front doors:** two, at (-295, 490) and (-293, 490), in the south wall. A carpet runs outside them at z 491. Just inside each door, at (-295, 489) and (-293, 489), is a wooden doormat (type 2963) that Roz walks over.
- **Two brick columns** flank the doors inside, at (-296, 489) and (-292, 489): the same dark brick as the wall, half-round, flat against the wall and rounded towards the room, a full block deep (type 4029 in the survey). Two more stand outside at z 491.
- **The lobby floor** is open from wall to wall: no furniture on it.
- **The lift and its buttons** are in the same place as on the floors above, with the pressure plate at (-291, 482).
- **The stairwell door** at (-296, 482) has a pressure plate (1946) on the floor.
- **The stairwell** is laid out the same as on the floors above: the north flight climbs west to floor two and the south flight goes down west to the basement. The landing on the west side (x -301…-300) is always halfway between two floors, so on this plan it is the half landing on the way down to the basement. The railing runs between the two flights and turns round a post at each end: one at the east landing and one at the west half landing.
- **Under the stairs**, the survey found chests (type 54) at (-301/-300, 64 and 66, 479), on the north side of the half landing to the basement.

## Open questions

- The chests by the lower landing: what are they for?

## Down the stairs to the basement (walked 2026-12-12)

The elevator does not go to the basement: the stairs are the only way down. Always `look` before each `walk_until`.

1. From the lobby, `pathfind` to (-296, 67, 483) in front of the stairwell door. The door at (-296, 67, 482) is **one block wide**: with sneak on, centre on x -295.5, then face north and walk to z ≤ 481.6.
2. Face west (yaw π/2) and walk to x ≤ -300.4 along z 481.5, down the south flight to the half landing (feet y 64).
3. **At this half landing, turn south, not north** (yaw π): walk to z ≥ 483.5 along x -300.7. The stairs go on that way, down to feet y 63.
4. Face east (yaw −π/2) and walk to x ≥ -296.5 along z 484, down the last steps to the basement floor (feet y 61).

She arrived at (-295.8, 61, 484.0), unhurt. Walking time from the stairwell door was about 4 s.

**Back up from the basement:** the same legs in reverse (west along z 483.3 to x ≤ -300.4, north to z ≤ 481.6, east to x ≥ -295.6, then through the door with sneak on, centred on x -295.5). Going up, **hold jump while walking**: without it she stopped at the first basement step, at x -296.7. With jump held, each leg reached its mark in 1–3 s. `sleep` refuses from the lobby ("not inside"); `studio_floor` with floor three rides her up first.

**At the basement:** the hallway runs east from the foot of the stairs to x -289. On its north side, at its east end, is the engine's exhaust (see [[../engineering/power|power]]). Off the end of the hallway, to the south, is a mudbrick room with a small stove in its south-east corner (three blocks of type 2823 at (-289, 489), (-288, 489) and (-289, 490)) and a lever on the wall beside it, at (-288, 62, 488). The engine room, through a one-block doorway at (-292, 61, 482) on the north side of the hallway, is described in [[../engineering/power|power]]. The basement is for authorized personnel only and gets no floor plan.
