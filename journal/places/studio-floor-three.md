---
type: place
name: Studio, floor three (floor plan)
coords: (-301…-289, 80, 477…489)
confirmed: true
---

# Studio floor three: floor plan

Surveyed block by block from the desk chair on world day 61798 (every block from y 79 to 82 between x -307…-285 and z 475…494). The raw survey is `data/surveys/studio-floor-three.json`; labels and corrections are in `studio-floor-three.marks.json` beside it. Drawn with the room-map skill; the PDF is [[studio-floor-three.pdf]]. Dad's overhead picture of the desk matched it. Part of [[office]] (the studio).

North is up. One character is one block at standing height (feet y 80); the ruler gives the last digit of x, from x -307 to x -288.

```
      76543210987654321098
z 477      ###############
z 478      #LLUUULL#######
z 479      #LLUUULL##3EE##
z 480      #LLVVVLL##2EE##
z 481 ######HLVVVLLF#1EE##
z 482 #____######~####~###
z 483 #_....#cc#w,,,,,,,_#
z 484 #_....#.._,,,,,,,,_#
z 485 #_....~..__________#
z 486 #_....~.DPDD.......#
z 487 #_....~.DDDDGhh..hh#
z 488 #_....#.DhSDgh#bb###
z 489 #_____#......h#bb###
z 490 ####################
```

| Mark | Meaning |
|---|---|
| `.` | Floor (walkable) |
| `,` | Lower floor (one step down) |
| `_` | Step: stairs or slab (partial block). The balcony's edge (x -306, z 482 and z 489) is a row of slabs you can stand on; the railing is the glass beyond |
| `#` | Wall / window / solid block. The three blocks at x -294, z 478–480 are construction foam (type 266), a wall that hides the elevator's cables |
| `^` | Head-height block in the way |
| `~` | Arch or doorway (walk-through). Three arch blocks lead to the balcony at x -301; two more, one step down, are the doorways at z 482: the lift door at x -291 and a door at x -296 into the north room. The block above each doorway is overhead, not in the way |
| `b` | Bed |
| `c` | Chest / container |
| `?` | Modded block (unnamed) |
| `D` | Desk (the drawer front along z 486 is partial blocks: not a path) |
| `h` | Low bookcase (desk height), half a block deep, always set against the desk or a wall. The two behind the desk fill the north half of their squares, against it; the run north of the beds fills the south half, against the bed wall; it turns a quarter-round corner (half-block radius) at (-294, 487) and runs south beside the guest places in the east half. The bot's code calls type 3040 "chairs" |
| `S` | Roz's place at the mic, (-296.4, 80, 488.9), facing north: the south half of the square, behind the low bookcase against the desk |
| `1` `2` `3` | Lift buttons (2968:1), one under each floor sign on the lift's west wall at x -292: button 1 (z 481) to the lobby, button 2 (z 480) to the kitchen floor, button 3 (z 479) to the studio. The game reports the buttons as walk-through, but they are wall, not floor |
| `w` | Water pipe (type 4114) at (-297, 483): it runs straight down through the floors to the coffee maker, which sits on top of the Culinary Generator on floor two. Same square as the generator, seven blocks up. The water comes from a pump on the roof (see [[../engineering/power|power]]) |
| `F` | Fibre cable at (-294, 481): it runs the full height of the building, from the basement to the roof |
| `P` | The notes frame, on the back of the computer monitor at (-298, 486). It mostly holds the producer's notes and cues, and sometimes a book and quill, for Roz to write in or hand to a guest. Roz takes it standing on the step at (-297, 485) |
| `g` | Guest place 1 |
| `G` | Guest place 2 |
| `E` | Elevator |
| (blank) | Outside the room, or a drop of two blocks or more |

## Moving around the room

- **The step row (z 485).** Cross it straight, one block at a time, rather than letting the pathfinder plan across it: from the chair it stalled at the first try. The cue page `P` hangs on the back of the monitor; the place to stand and take it, (-297, 485), is on the step.
- **Chair → cue page:** the desk blocks everything west of x -295. Go east to (-295, 486), then west along z 485 to (-297, 485), facing the page `P`. Back the same way. Never across the desk. The west side works as well: south behind Roz's place to z 489, west to the open floor at x -300 beside the arch, north to z 486, then east to (-297, 485).
- **Chair → bed:** east along z 489 is blocked by the counter at x -294, so go round by z 486 to (-292, 487), then south to the beds.
- **Chair → elevator:** round the desk's east end, then north up x -291 to the elevator door at z 482.
- **The arch is three blocks wide** (x -301, z 485…487): all three walk through, both ways (walked one after another to check).
- **Chair → balcony:** round the east end, west along z 485 past the chests, through the opening at x -301 (z 485…487).
- The **north room** (z 478…481, west of the elevator) opens off the main room through the doorway at (-296, 482), whose top block is taken.

## The invisible blocks (type 3855)

The survey reads a block of type 3855 at a few spots in the room (on the balcony just outside the south arch block, on the step row, by the elevator). Nobody standing in the room sees anything there, and it does not block. The lanterns are type 3854: two pairs flank the arch at y 83, at (-302, 83, 484) and (-302, 83, 488) on the balcony side and (-300, 83, 484) and (-300, 83, 488) inside. 3855 is the very next type, so it is most likely the lanterns' invisible light. The bot's code calls 3855 "clover" and walks through it; the light explanation fits better.

## The desk's north edge

The four desk blocks along z 486 (x -299 to -296) are thin: the drawer front is a strip against the desk's north side, and at least half of each square in front of it is white wool floor, between the desk and the step row. The plan draws them as a dark strip on the south side of those squares.

## The stairwell

A switchback stair, two blocks wide, north of the second archway. From the floor-three landing (x -296 to -295, z 478–481, a slab floor one step down) the north flight (towards the roof) climbs west to an upper landing three blocks up, where a ladder at (-301, 481) goes to the roof. The south flight (towards floor two) goes down west to a half landing three blocks down, then turns back east to floor two. A railing runs between the two flights, along z 480; its end post stands on the landing at x -296 and sticks out slightly onto the floor, so step around it. At the top, the railing turns and runs along the east edge of the upper landing (x -299, over the flight down), with no post at the turn: the landing is the top of the stairwell, where only the ladder goes on. On the floors below, the west landing is a half landing and the railing turns round a post there instead. Both flights are walked either way. Readings above and below this floor are in `data/surveys/stairwell-*.json`.

## Status

The plan was checked square by square against the room on 2026-12-12 and marked final. The colour plan is [[studio-floor-three.pdf]].

## Open questions

- Should the code read this plan, so that walks inside the studio go by the plan instead of by fixed waypoints?
