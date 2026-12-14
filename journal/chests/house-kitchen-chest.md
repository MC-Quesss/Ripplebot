---
type: chest
name: house_kitchen_chest
coords: [-266, 67, 569]
approach_from: [-267, 65, 570]
approach_range: 1
purpose: records_and_food
container_size: 27
double_chest: false
confirmed: true
---

# House Kitchen Chest

> **Current layout (2026-12-14): records, baked potatoes and iron only.** Bread-making
> is retired: the pot, bakeware, mixing bowl, water, salt, flour and dough are gone
> from this chest and from the code (`runBake`, the "bake bread" reflex, the
> `bake_bread`/`mix_dough` intents and the ctl `bake` were removed). The slot tables
> further down are history.
>
> | Slots | Holds |
> |---|---|
> | 0, 1, 9 | baked potatoes (food safety; scanned by name) |
> | 4–8 | Carol of the Bells, Far, Wait, I Will Follow You into the Dark (Chirp), Tezeta (Mall) |
> | 13–17 | White Christmas, Blocks, Cat, War Pigs (Stal), Harvest Moon (Strad) |
> | 18 | iron ingots, for new shears (`CHEST_SLOTS.iron`) |
> | 22–26 | kept free for records still to come (`RECORD_SPARE_HOME_SLOTS`) |


Right of [[house-bed]]. Holds the [[../recipes/bread|bread]]-baking ingredients and
tools (a Pam's HarvestCraft two-stage recipe), plus iron, bread, and baked potatoes.

**Slot rule:** Only modded items that report as `unknown` in mineflayer's registry get
fixed slot indices. Vanilla items (bread, baked_potato, iron_ingot, etc.) can land in
any slot and must be found by **scanning all container slots by item name**, never by
hardcoded index. The fixed indices are only needed because the bot literally cannot
tell modded items apart except by position.

- **Block coords:** (-266, 67, 569)
- **Approach:** pathfind to (-267, 65, 570) range=1 — still reaches the new block (~2.4 blocks, verified 2026-05-30).
- **Capacity:** **27 slots (single chest).**

## Cooperative handoff surface (user, 2026-05-30)

This chest is the **shared handoff point between the user and the bot** — neither side can reach
into the other's inventory directly, so the chest is how items pass between them. This shapes how
to treat it:

- **Bot → user:** the bot deposits here what the user can't pull from its "pockets." Surplus
  [[../procedures/deposit-seeds|seeds]] land here (they can't go in the [[../places/house-hopper|hopper]]
  — only wheat feeds the bio-fuel machine). Commands like **"stash everything"** / **"stash
  unknown"** exist precisely so the user can recover something the bot picked up
  (`runStashAll` / `runStashUnknown`).
- **User → bot:** the user **prepares the bread ingredients** (flour/salt/water/bowl/bakeware)
  and **keeps iron stocked** so the bot can craft new shears when needed. So the bot should
  *expect* to find these staged here and not be surprised by them appearing/refilling.
- **Reserved slots** (below) exist so both parties agree on what each modded `unknown` item is —
  the fixed indices are the shared contract, not just a bot convenience.

It is **cooperative and dynamic**: contents change from both sides between sessions. Always read
live state before relying on a count; the slot *roles* are stable, the *amounts* are not.

## Slot layout (re-mapped 2026-05-30)

Mirrors `CHEST_SLOTS` in `bot.js`. A single 27-slot chest is a 3-row × 9-column grid
(row 0 = 0–8, row 1 = 9–17, row 2 = 18–26).

### Fixed-slot items (modded `unknown` — identified by position only)

| Slot | Item | Notes |
|---|---|---|
| 7 | **pot** | salt-making station, user-managed. **DO NOT TOUCH** — not in `CHEST_SLOTS`. Moved 6→7 on 2026-08-08. |
| 8 | bakeware | reusable, returns here after craft (`unknown`) |
| 16 | water | fresh water, user keeps topped up (`unknown`) |
| 17 | mixing bowl | reusable, returns here after craft (`unknown`) |
| 25 | salt | user keeps topped up (`unknown`). Moved from slot 7 on 2026-08-08. |
| 26 | flour | wheat flour, user keeps topped up (`unknown`) |

Dough no longer has a reserved slot — bots go from flour all the way to bread
in one pass (`mode='both'`), so dough never needs to be stored. Removed from
`CHEST_SLOTS` on 2026-08-08.

### Vanilla items (no fixed slot — scan by name)

Bread, baked potatoes, iron ingots, and any other vanilla item can be in **any slot**.
The bot finds them by scanning all container slots for matching `item.name`. Never
hardcode a slot index for a vanilla item.

### Music records — the one vanilla exception (user, 2026-07-02; per-disc slots 2026-07-03)

Records (`record_*`) are vanilla but **each disc has its own assigned slot** in the
home block: columns 4–6 of the three rows (slots 3–5, 12–14, 21–23), then column 7 from the top (slot 6). Mirrors
`RECORD_HOME_SLOTS` in `bot.js`:

| Slot | Record | Color |
|---|---|---|
| 3 | Carol of the Bells | festive green |
| 4 | I Will Follow You into the Dark (Chirp) | red |
| 5 | Far | lime |
| 12 | White Christmas | festive red |
| 13 | Blocks | orange |
| 14 | Cat | green |
| 21 | War Pigs (Stal) | black |
| 22 | Tezeta (Mall) | purple |
| 23 | Harvest Moon (Strad) | white |
| 6 | Wait | blue |

## Update — 2026-12-14: Wait gets a home

A live read found ten discs. The tenth, Wait (blue), sat in slot 6, at the top of
column 7 just right of Far, and was given that slot as its permanent home. The
3×3 block is now the 3×3 plus slot 6. Other contents seen at the same read: baked
potatoes in slots 0 and 9, bread in 15 and 24, iron in 18, and modded items of
types 11995 (slot 7), 11105 (slots 16 and 25) and 8186:2 (slot 26). Bakeware and
the mixing bowl were not in slots 8 and 17.

Superseded the same hour: the chest was re-laid as records in slots 4–8 and 13–17 (see the current layout at the top).

## Update — 2026-12-12

Table brought up to date from a live read of the chest. War Pigs was given its
permanent home, slot 21 (where it already sat), completing the 3×3 disc block
(Quesss). Three other modded items (types 11992, 11995, 11997) sit in slots 7, 8
and 17 without assigned homes.

Layout reshuffled 2026-08-08 after a mystery visitor took Far (and other items).
Blocks replaces Far in the collection. Live-verified via screenshot + API read.
`runPlayRecord` finds discs by name scan so playback is unaffected.

Rules:

- Records are **never junk** — `getJunkItems` in `bot.js` excludes `record_*`, so
  "stash junk / stash all" won't scatter them (a stash-junk did exactly that on
  2026-07-02, prompting this convention).
- `runStopRecord` returns a collected disc to **its own slot**; if that slot is
  occupied it falls back to another free home slot, and to any empty slot only
  as a last resort (both fallbacks logged).
- `runPlayRecord` still finds discs by name scan, so it works regardless of slot.
- Disc titles, colors, and factoids: see [[../items/music-records]].

Iron is in `CHEST_SLOTS` as a legacy convenience for shear crafting (the user stages it
at slot 18 by convention) but this is a soft expectation, not a hard contract.

## Update 2026-05-30 — double → single, re-mapped

The chest **was a 54-slot double** at (-267, 67, 569) + (-266, 67, 569). The user removed
the **left half** (-267), leaving a single 27-slot chest at **(-266, 67, 569)**. This
renumbered every slot, so the whole layout was re-mapped using a **white bed as a visible
cursor**: the user placed the bed in a target slot, the bot read back its index (the bed
is vanilla and visible), then the modded item was swapped in. Verified slot-by-slot.

`bot.js` changes (same session):
- `KITCHEN_CHEST` and `HARVEST_WAYPOINTS.kitchen_chest`: (-267,67,569) → (-266,67,569).
- `CHEST_SLOTS`: `{bread:15,dough:21,water:22,salt:23,flour:24,bowl:25,bakeware:26,iron:45}`
  → `{dough:25,water:16,salt:7,flour:26,bowl:17,bakeware:8,iron:18}` (bread removed 2026-06-19 — vanilla items found by name scan, not fixed slot).
- Approach coords left at (-267,65,570) — still in reach.

### Prior history (pre-2026-05-30, double chest)
Was upgraded single→double on 2026-05-14 (27→54). All deposit code is vanilla-deposit-API
based (`win.deposit`) or computes the chest portion as `win.slots.length - 36`, so it
adapts to the slot count automatically; only the fixed `CHEST_SLOTS` indices and the
block coords needed manual re-mapping.

## Used by
- [[../procedures/bake-potatoes]] / bread bake routine — fixed-slot ingredient staging
- [[../procedures/stash-wheat]], [[../procedures/deposit-named]] — dynamic deposits (slot-agnostic)
- [[../procedures/right-click-harvest]] — harvest deposit tail (now keeps wheat on hand instead; see log)
- `runStashUnknown` — stashes modded `unknown` items here

## Related
- [[house-crafting-chest]] — separate chest above the [[../places/house-crafting-table]]
- [[../recipes/bread]]
