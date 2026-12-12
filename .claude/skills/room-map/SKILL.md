---
name: room-map
description: Survey any room or floor in the Minecraft world block by block through the running bot, and draw it as a floor plan, as a text map for the journal and as a colour PDF. Use when the user asks for a map, floor plan or blueprint of a room, building or floor, or when the bot keeps snagging on furniture in a place it does not know block by block.
---

# Room map

Turns one floor of a room into a block-by-block floor plan: a text map in the journal (`journal/places/<name>.md`) and a colour PDF beside it (`journal/places/<name>.pdf`). The first one made was the studio's floor three (`studio-floor-three`). Use it as the example.

The bot must be running. The survey is **read-only**: it reads blocks through the control socket (`block_at`) and **the bot does not move**. It reads only loaded chunks, so the room has to be within the bot's view distance. Walking the bot somewhere just to survey it is a trip like any other: ask in game first (no unasked chores).

## 1. Pick the box and the floor

- **Box:** the room's x and z extent, plus one block of wall on every side. Read it from the journal's place note, or from `pos` while the bot stands in the corners.
- **Floor y:** the *feet* y of someone standing on the room's main floor. For example, 80 on studio floor three, where the floor blocks are at y 79.
- **Name:** kebab-case, the same name as the journal page: `<building>-<floor or room>`.

## 2. Survey

```
node .claude/skills/room-map/survey.js <name> <x1> <x2> <z1> <z2> <floorY>
```

It reads four layers: two below the feet (the floor, and the floor under a lower floor), the feet layer and the head layer. It writes `data/surveys/<name>.json`. If it reports unreadable blocks, those chunks were not loaded: survey from closer.

## 3. First look

```
python3 .claude/skills/room-map/roommap.py grid <name>
```

This prints the plan, then each **unnamed block type** (modded blocks report no name) with its positions. The rules for each cell, looking at feet and head height:

| Mark | Meaning |
|---|---|
| `.` | floor: feet and head clear, solid floor below |
| `,` | lower floor, one step down |
| `_` | a step: stairs or a slab, at floor or feet level |
| `#` | wall, window or other solid block |
| `^` | feet clear but a head-height block in the way |
| `=` | railing or fence |
| `d` | door or gate |
| `b` / `c` / `f` | bed / chest or container / vanilla furniture |
| `?` | an unnamed modded block |
| blank | outside, or a drop of two blocks or more |

## 4. Corrections and labels: the marks file

Write `data/surveys/<name>.marks.json` to name what the survey cannot (see the docstring in `roommap.py` and `studio-floor-three.marks.json`):

- `types`: a block type mapped to a character. Use it for modded walls (`"2179": "#"`), desks, chairs and so on, and give the new letter a `legend` entry.
- `passable`: modded types you can walk through, such as curtains and arches.
- `cells`: one block mapped to a character, when the type alone misleads. A log can be a desk leg, for example.
- `outside`: boxes to leave blank, for anything beyond the walls.
- `spots`: the named places the bot uses, such as a chair, a pickup spot, guest places or a lift, each with a label, a short tag drawn on the square, a colour and its cells.
- `colours`: a square colour for a character, when two colours are too alike to tell apart (squares carry no letters, only the named spots have labels).
- `rounded`: a quarter-round block (`"x,z": "se"`), naming the block's square corner; the curve is on the opposite one. Check the preview: the curve must bulge outward.
- `halfround`: a column against a wall (`"x,z": "s"`, naming the flat side against the wall): straight for half a square, then a half circle.
- `partial`: a thin block (`"x,z": "s"`), drawn as floor with a strip a third deep along that side; `"s:0.5"` makes the strip half a block deep.
- `key_groups`: titled groups for the PDF key, e.g. `[{"title": "Where you can be", "chars": [".", ",", "b"]}, {"title": "In the way", "chars": ["#", "c"]}]`; anything not named goes under "Other".
- `key_hide`: key lines to leave off the PDF (`" "` is the blank square); the squares still draw.
- `pdf_notes`: `false` leaves the notes off the PDF; they stay on the journal page.
- `lines` and `posts`: railings and newel posts in block coordinates (a cell's north-west corner is its own x, z): `"lines": [[x1, z1, x2, z2]]`, `"posts": [[x, z, size]]`.
- `compass`: `{"x": -306.5, "z": 477, "size": 4}` places the compass rose (`compass.png` beside this file, north up) with its top-left corner at that block position, `size` blocks across; put it in a blank corner of the map.
- `notes`: "getting around" lines printed beside the PDF.
- `title`.

Re-run `grid` until every `?` is either named or honestly unknown. **Ask the players** what the unknown blocks are. Don't guess, and keep `?` for anything nobody has confirmed. If the bot's code already names a type (for example a constant in `bot.js`), use that.

## 5. The journal page

```
python3 .claude/skills/room-map/roommap.py md <name>
```

This prints the intro line, the map block and the key as markdown. Put it in `journal/places/<name>.md` (front matter `type: place`, `confirmed: true` once checked), followed by:

- **Moving around the room:** the routes between the named spots, for example "round the desk's east end, never across it".
- **Open questions:** the unnamed blocks, and areas never walked.
- A link from the building's own place note, and one back to it.

The map block in the journal is the record. Hand corrections made later go into the page's map block, and into the marks file too if they should survive a re-survey.

## 6. The PDF

```
python3 .claude/skills/room-map/roommap.py pdf <name> --md journal/places/<name>.md --preview <scratchpad>/<name>.png
```

It prints `journal/places/<name>.pdf` with headless Chrome, drawn from the journal page's map block. **Always look at the preview PNG** (Read it) before handing the PDF over, and check it against what the players see. Then open the PDF for the user (`open journal/places/<name>.pdf`).

## 7. Check it with the players

Show the plan to the people who built the room, and ask for a screenshot from above or from the side. In the studio, the first pictures found a row of stairs the survey alone could not explain, and confirmed that a block type reported as walk-through was really solid. Each correction goes into the page and the marks file.

## Rules

- Read-only, and never move the bot for a survey without asking.
- Observe before describing: the map shows what the survey read. Areas nobody has walked are marked as such, not described.
- No player chat in the journal. Write the facts players give in your own words.
- Leave everything uncommitted.
