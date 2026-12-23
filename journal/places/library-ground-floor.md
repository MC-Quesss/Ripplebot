---
type: place
name: Library, ground floor (floor plan)
coords: (-363…-330, 65–66, 478…512)
confirmed: false
---

# Library ground floor: floor plan

Surveyed block by block from the studio, read-only, on world day 61934 (every block from y 64 to 67 between x -363…-330 and z 478…512). The raw survey is `data/surveys/library-ground-floor.json`; labels are in `library-ground-floor.marks.json` beside it. Drawn with the room-map skill; the PDF is [[library-ground-floor.pdf]]. Part of [[library]]; the floor above is [[library-second-floor]].

North is up. One character is one block at standing height (feet y 66); the ruler gives the last digit of x, from x -363 to x -330.

```
      3210987654321098765432109876543210
z 478             ,,,                   
z 479             ,,#,,,,,,#,,,,,,#     
z 480             ,,,,,,,,,,,,,,,,,     
z 481   #..#   #..#,,,,,,,,,,,,,,,,     
z 482   ....,,,....,,,,,,,,,,,,,,,,     
z 483   ...........,,,,,,,,,,,,,,,,     
z 484   ...^.......,,,,,,,,,,,,,,,,     
z 485   ####...####,#,,,,,,,,,,,,,#     
z 486   #........f#,,,,,,,,,,,,,,,,     
z 487 ,,#........?#,,,,,,,,,,,,,,,,     
z 488  ,#.......###,#,,,,,,,,,,,,,#     
z 489  ,#.........#,#,,,,,,,,,,,,,#     
z 490 ,,#.........#,,,,,,,,,,,,,,,,     
z 491 ,,#.........#,,,,,,,,,,,,,,,,,,   
z 492 ,,#.......#d####d#########d###.   
z 493 ,,#.........#,,,,,,,,,,,,,,,,#,   
z 494 ,,#.........#,,,,,,,,,,,,,,,,#,   
z 495 ,,####...####,,,,,,,,,,,,,,,,#### 
z 496 ,,#......_^..,,,,,,,,,,,,,,,,.,,, 
z 497 ,.#......_^..,,,,,#,,,,,#,,,,.,,  
z 498 ..#.....S....,,,,,,,,,,,,,,,,.,,,,
z 499 ..#..........,,,,,,,,,,,,,,,,####,
z 500 ..#..........,,,,,,,,,,,,,,,,,#,,,
z 501 ..#..........,,,,,,,,,,,,,,E,,,,,,
z 502 ..#..........,,,,,,,,,,,,,,,,,#,,,
z 503 ..#..........,,,,,,,,,,,,,,,,##,,,
z 504 ..#..........,,,,,,,,,,,,,,,,##.,,
z 505 ..#..........,,,,,#,,,,,#,,,,##...
z 506 ###,,,G,,F,,H,,,,,,,,,,,,,,,,##...
z 507 ###,,,,,,,,,,,,,,,,,,,,,,,,,,##...
z 508 ###,,,,,J,,,,,,,,,,,,,,,,,,,,##...
z 509 ###,,,____,,,,,,,,,,,,,,,,,,,##...
z 510 ###,,,#__#,,,#,,,,#,,,,#,,,,###...
z 511 #######..#######################..
z 512 ################################..
```

| Mark | Meaning |
|---|---|
| `.` | Floor (walkable) |
| `,` | Lower floor (one step down) |
| `_` | Step: stairs or slab (partial block) |
| `#` | Wall / window / solid block |
| `^` | Head-height block in the way |
| `d` | Door |
| `f` | Furniture |
| `?` | Modded block (unnamed) |
| `F` | Gazing at the fire: usual spot |
| `G` | Fire spot 2 (a second bot) |
| `H` | Fire spot 3 |
| `J` | Fire spot 4 |
| `S` | Foot of the stairs |
| `E` | Just inside the east door |
| (blank) | Outside the room, or a drop of two blocks or more |

## Moving around the floor

- **In by the east door** (x -333, z 501), along the door's centre line to just inside (`in`), then a pathfind west across the east wing to the hearth. The entrance and exit legs are fixed; see [[library]].
- **At the fire:** the usual spot is `F1`, in front of the hearth. A second or third bot takes the next free spot along the strip (`F2`, `F3`, `F4`), each starting from its own place among the crew, and faces the hearth. Bots keep about a block and a half apart.
- **To the stairs:** from the fire to the foot of the stairs (`stairs`), on the raised living-rock floor beside the two-wide flight at z 496–497.

## The bookcases (day 63075)

Three groups of bookcases (BiblioCraft, type 3040, 16 books each) stand against the south wall, z 510, y 65–67: x -349…-346, x -344…-341 and x -339…-336. The middle group holds ABBYO's 145 books: see [[abbyos-library]]. From (-343, 65, 507), facing south, every case in the middle group is within reach. The other two groups have not been opened yet. How the crew read the books: [[library-story-time]].

## Open questions

- Type 3521 at (-352, 487), in the lobby: what is it?
- What is the open area north of the east wing (z 478–491, x -350…-334): a covered porch, or part of the room?
- Not yet checked with a picture from the players.
