---
type: place
name: Studio, floor two (the kitchen)
coords: (-297, 73, 484)
confirmed: true
---

# Studio, floor two: the kitchen

Block-by-block plan of the kitchen floor of the [[office|studio]] building, from a survey on 2026-12-12 (y 71–74). Checked square by square on 2026-12-12 and marked final, the same way as [[studio-floor-three|floor three]]. Colour plan: [[studio-floor-two.pdf]].

North is up. One character is one block at standing height (feet y 73); the ruler gives the last digit of x, from x -307 to x -288.

```
      76543210987654321098
z 477      ###############
z 478      #LLUUULL#######
z 479      #LLUUULL##3EE##
z 480      #LLVVVLL##2EE##
z 481 ######LLVVVLLF#1EE##
z 482 ###..######~####~###
z 483 ###..K#kk#q.m#.....#
z 484 #CCC.Kt............#
z 485 #TTT.KKjsKK........#
z 486 #TTT.KKKKKK........#
z 487 #CCC...............#
z 488 ###..............###
z 489 ###..............###
z 490 ####################
```

| Mark | Meaning |
|---|---|
| `.` | Floor (walkable) |
| `#` | Wall / window |
| `~` | Arch or doorway (walk-through) |
| `C` | Chair |
| `F` | Fibre cable |
| `K` | Kitchen counter |
| `T` | Dining table |
| `j` | Cooking table |
| `k` | Fridge |
| `m` | Electric furnace |
| `q` | Coffee Maker: the coffee machine on top of the Culinary Generator that powers it |
| `s` | Sink |
| `t` | Crafting table |
| `E` | Elevator |
| `1` | Lift button 1: to floor one, the lobby (a button on the wall under its floor sign, not a path) |
| `2` | Lift button 2: to floor two, the kitchen (a button on the wall under its floor sign, not a path) |
| `3` | Lift button 3: to floor three, the studio (a button on the wall under its floor sign, not a path) |
| `U` | Stairs |
| `V` | Stairs to floor one |
| `L` | Stairwell landing |
| (blank) | Outside the room, or a drop of two blocks or more |

## What is where

- **Fridges:** two, at (-300, 483) and (-299, 483), two blocks tall. The food-safety run takes baked potatoes from here.
- **Culinary Generator** at (-297, 483), with the coffee maker on top and the water pipe coming down from floor three. The **electric furnace** is two blocks east, at (-295, 483).
- **The kitchen counter:** white blocks in an L, along x -302 (z 483–485) and z 486 (x -301 to -298). The row of kitchen blocks at z 485 sits in front of it. From the east: (-298, 485) is plain counter, with a fruit basket and granola bars on it; (-299, 485) is the sink (type 3522); (-300, 485) is the cooking table (type 3519); (-301, 485) is plain counter again.
- **Orientation blocks** (4029) at (-297, 485), (-297, 486) and (-302, 486) are the counter's rounded ends: quarter rounds with a full-block radius. The two at x -297 round off the counter's east end; the one at (-302, 486) is its outer corner. They are solid, and they are the landmarks for the walk to the fridge.
- **A dining table** in the west bay, three long and two wide, with three chairs on each long side.
- **The stairwell and the lift** are the same as on floor three, six blocks lower: the north flight climbs to floor three, the south flight goes down to floor one; the same railing, with end posts at both landings; buttons b1–b3 on the lift's west wall.

## By the stairs from floor three (walked 2026-12-12)

The first walk down went cleanly, in legs. Always `look` before each `walk_until`.

1. `pathfind` to the floor-three stairwell landing (-296, 79, 481), range 0. She arrived at (-295.5, 79, 481.7), through the second archway, one step down.
2. Face west (yaw π/2) and walk to x ≤ -300.4 along z 481.7, down the south flight to the half landing (feet y 76).
3. Face north (yaw 0) and walk to z ≤ 478.6 along x -300.7. Keep to the west column (x -301): the railing turns round its post at x -300.
4. Face east (yaw −π/2) and walk to x ≥ -295.6 along z 478.3, down the north flight to the floor-two landing (feet y 73).
5. Face south (yaw π) and walk to z ≥ 481.4 along x -295.
6. **The door at (-296, 73, 482) is one block wide**: centre on it first, at x -295.5, with sneak on so she does not overshoot. Then face south and walk to z ≥ 483.6. Without that, she stopped against the door frame at x -295.8.

From the landing to the kitchen took about 6 s of walking.

## Update (2026-12-14): the kitchen music button
A button (type 2968, the same kind as the lift buttons) on the east wall at head height, (-291, 74, 488), plays music in the kitchen. It sits beside a jukebox at (-291, 74, 489) and a dispenser at (-290, 74, 489); the records are handled by the machine itself, so nobody carries a disc here. Shown to Roz by the producer; Roz pressed it the same night. After a show she was on, coming down to rest on floor two, she presses it about half the time (once per show, within 30 minutes of the wrap; `maybeKitchenMusic` in bot.js).

## Update — 2026-12-14: hearing the song's name
The "Now Playing" text players see is drawn by each client from a world event (1010) that carries the disc's item id. The bot now listens for that event and logs `[music] now playing at x, y, z: <title>`, named from the record table; a disc it cannot name is logged with its item id so it can be added. First test at the kitchen button named Tezeta (the Mall disc). Each press plays a different song.
