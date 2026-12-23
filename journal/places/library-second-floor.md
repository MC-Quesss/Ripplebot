---
type: place
name: Library, second floor (floor plan)
coords: (-363…-330, 70, 478…512)
confirmed: false
---

# Library second floor: floor plan

Surveyed block by block from the studio, read-only, on world day 61934 (every block from y 68 to 71 between x -363…-330 and z 478…512). The raw survey is `data/surveys/library-second-floor.json`; labels are in `library-second-floor.marks.json` beside it. Drawn with the room-map skill; the PDF is [[library-second-floor.pdf]]. Part of [[library]]; the floor below is [[library-ground-floor]].

North is up. One character is one block at standing height (feet y 70); the ruler gives the last digit of x, from x -363 to x -330.

```
      3210987654321098765432109876543210
z 478                                   
z 479                                   
z 480                                   
z 481   #  #   #  #                     
z 482                                   
z 483                                   
z 484      #   #  ##################    
z 485   ####   ####................#    
z 486   #  #   #  #................#    
z 487   #         #................#    
z 488   #         #................#    
z 489   #         ###..#############    
z 490   #         ###..##f##########    
z 491   #         ###..#?.........?#    
z 492   #         #__..#....???...?#    
z 493   #         #....#....???...?#    
z 494   #  #   #  #....#..........b#    
z 495   #^^#   #^^##...#???#???#??b#### 
z 496   #  #   # ,_................#    
z 497   #        ,_..T.............#    
z 498   #          ................#    
z 499   #          ....B...B...B...#### 
z 500   #        ^_....B.K.B...B..f##.. 
z 501   #        ^_....B...B..?B....... 
z 502   #          ....B...B^?^B...##.. 
z 503   #          ....B.L.BB.BB...##   
z 504   #          ....B...B^.^B...##   
z 505   #          ....B...?^f^?...##   
z 506   #          ....B.M.B^^^B...##   
z 507   #          ....B...BB?BB...##   
z 508   #          ................##   
z 509 ###          ................##   
z 510 ###   ####   ################## ##
z 511 ..#####  ###################### ##
z 512      #####                      ##
```

| Mark | Meaning |
|---|---|
| `.` | Floor (walkable) |
| `,` | Lower floor (one step down) |
| `_` | Step: stairs or slab (partial block) |
| `#` | Wall / railing / solid block |
| `^` | Head-height block in the way |
| `b` | Bed |
| `f` | Furniture |
| `?` | Modded block (unnamed) |
| `B` | Shelf row (thought to be bookshelves; unconfirmed) |
| `K` | Looking at the books: usual spot |
| `L` | Books spot 2 (a second bot) |
| `M` | Books spot 3 |
| `T` | Top of the stairs (landing) |
| (blank) | Outside the room, or a drop of two blocks or more |

## Moving around the floor

- **Up the stairs** to the landing (`land`) by the proven climb; see [[library]].
- **At the books:** the usual spot is `B1`, in the aisle between the shelf rows, facing east. A second or third bot takes the next free spot down the aisle (`B2`, `B3`). Bots keep about a block and a half apart.
- **Down** by the careful line from the landing; never a different route.

## Open questions

- Answered on day 63075: the two shelf rows are bookshelves for show only, type 2950 (`quark:custom_bookshelf`) and 2114 (`chisel:bookshelf_jungle`). They hold no books. The books are in the bookcases on the [[library-ground-floor|ground floor]].
- The unnamed blocks: 2125 (a row at z 495), 3056 and 3058 (x -341…-339, z 492–493), 1286, 3093, 566, 3527, 366 (a mailbox, [[../procedures/the-post]]) and 367 (a trade station).
- The blank area west of x -352 is open to the floor below (a drop), not floor.
- Not yet checked with a picture from the players.
