---
type: recipe
name: bread
output: bread
output_count: 1
inputs:
  - { item: flour, count: 1 }
  - { item: salt, count: 1 }
  - { item: water, count: 1 }
  - { item: bowl, count: 1 }
  - { item: bakeware, count: 1 }
station: bakeware
confirmed: true
---

# Bread

Modded two-stage baking pipeline. The bread comes from wheat one step removed: the flour is ground from wheat. The wheat Roz harvests in the field goes to plant balls / the hopper; the flour for bread is made separately.

## Pipeline (two stages)

**Stage 1 — dough:** flour + salt + water + bowl → dough
**Stage 2 — bread:** dough + bakeware → bread

Driven by `runBake('dough' | 'bread' | 'both')`. Inputs are pulled from chest slots:

| Item | Chest slot |
|---|---|
| bread | 24 |
| dough | 25 |
| water | 16 |
| salt | 7 |
| flour | 26 |
| bowl | 17 |
| bakeware | 8 |
| iron | 18 |

## Notes
- Wheat is not a direct input to the bread recipe, but flour is ground from wheat, so bread is wheat one step removed. The field's harvest itself feeds plant balls / the hopper.
- `runBake('both')` runs Stage 1 then Stage 2 end to end.


## Update 2026-12-11
The note used to say "Bread is not made from wheat". That was wrong: the flour is ground from wheat, so bread comes from wheat one step removed.

## Update (2026-12-14): bread-making retired
The kitchen chest no longer holds the bread tools or ingredients, and the bots no longer bake bread: the routine and its chat commands were removed. Food safety runs on baked potatoes. Bread already made can still be eaten. See [[../chests/house-kitchen-chest]].

