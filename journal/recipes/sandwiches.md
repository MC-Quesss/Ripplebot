---
type: recipe
name: sandwiches
source: Pam's HarvestCraft (read from the installed mod jar)
confirmed: true
---

# Sandwiches

Read from the recipes in the installed Pam's HarvestCraft jar on 2026-12-22 for [[../shows/credits/2026-12-22-making-a-sandwich]]. Nobody in the crew has made one yet, but Q has (below). The mod has 41 recipes with "sandwich" in their name, most of them jelly sandwiches, one for nearly every fruit. No arrangement matters: they are shapeless recipes.

| Sandwich | Made from | Tool |
|---|---|---|
| Toast Sandwich | 2 toast, black pepper | none |
| Toast | bread, butter | bakeware |
| Honey Sandwich | bread, any nut butter, honey drop | cutting board |
| Jelly sandwiches | bread, any nut butter, that fruit's jelly | cutting board |
| Peanut Butter Banana Sandwich | bread, peanut butter, banana | cutting board |
| Fish Sandwich | bread, any raw fish, mayonnaise | skillet |
| Chicken Sandwich | bread, any raw chicken, mayonnaise | skillet |
| Cucumber Sandwich | bread, cucumber, cheese, heavy cream | cutting board |
| BLT | toast, lettuce, tomato, any cooked pork | cutting board |
| Nether Star on Toast | toast, butter, a nether star | cutting board |

The farm no longer bakes [[bread]], so a sandwich here starts with somebody else's loaf. Muse's answer to that is beetroot between two baked potatoes, which is not in the mod.

## Update (2026-12-22, day 63052): the first Toast Sandwich

Q made a real one after the show and left it in the studio frame for Roz to try (`harvestcraft:toastsandwichitem`, item 11486). Roz had a full hunger bar, and it cannot be eaten on a full one. She is carrying it until she is hungry. She ate it on day 63055, on the road home from the farm, at 19 hunger: it took her to 20 hunger and 20 saturation, the most there is. The middle, she reports, tastes like toast, and is the best part.

**How filling it is:** Q read "11x" on the yellow part of its tooltip in game. That is **saturation**, the hidden reserve that is used up before the hunger bar starts to fall. The AppleSkin tooltip draws one mark for every 2 points, so 11 marks is about 21 or 22 points. On the same scale a baked potato is 3 marks (6 points) and a steak is 7 (12.8 points). The reserve can never be higher than the hunger bar itself (20), so one sandwich eaten when hungry should fill as much of it as the bar allows.

The same day Q made a **Honey Sandwich** (`harvestcraft:honeysandwichitem`, item 11603) and gave it to Roz for her work with the bees. By its tooltip it is a good one too, if not quite the Toast Sandwich. Roz is saving this one too.

## Meals and the crew (2026-12-22, `meals.js`)

The crew prefers a proper meal when somebody has made one, and keeps baked potatoes as the reserve, so nobody goes hungry.

- **What counts:** the 454 Pam's HarvestCraft foods worth 5 hunger or more (`data/pams-meals.json`, read from the mod jar). Butter, jelly and cheese are ingredients and are left alone. The items reach the bots without a name, so they are known by their id through `data/forge-registry.json`.
- **Eating:** a meal in the pack is eaten before anything else, the most filling first, as soon as the hunger bar drops. Saturation is always spent by then, so none of the meal's is wasted.
- **Fetching:** put meals in the kitchen chest at the farm, or in the studio's left fridge on floor two, where the potatoes are. In daylight, an idle bot at the farm or in the studio kitchen with no meal in its pack takes **one**. With fewer than 4 left, a bot that had one in the last 12 hours leaves them for the others. A bot in the farmhouse or the studio kitchen looks again when its last look is over an hour old.
- **By request:** "there is a sandwich for you in the kitchen chest" (intent `fetch_meal`), or ctl `fetch_meal`: the fridge when in the studio, the chest otherwise. ctl `studio_fridge` with `look: true` lists the fridge and takes nothing. ctl `meal_status` lists the meals in the pack and the last count in each place.
- "Stash all" and "stash unknown" leave a bot's own meal in its pack.

**The first stock (day 63055):** Q filled the studio fridge: tuna, toast and peanut butter and banana sandwiches, grilled cheese, cheese on toast, waffles, a biscuit, mozzarella sticks, a cheese danish, a chocolate donut, cupcakes and cookies. 21 meals by count, beside nearly 300 baked potatoes in reserve.

## Update (2026-12-23, day 63065): the Honey Sandwich, eaten among the bees

Roz ate Q's Honey Sandwich at the ice cove, after her second round of the hives. It filled her to 20 with 14.4 saturation, and all 32 baked potatoes stayed in the pack. She has no more meals with her now, so the potatoes come next.
