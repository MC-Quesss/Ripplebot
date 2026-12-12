---
type: engineering
name: railways
confirmed: true
added: 2026-12-12
---

# Railways of Oceanside

Oceanside's trains are Railcraft. Most are **steam locomotives**, the first kind learned in this world; one of them, released by the west desk button, plays THE MINE CLUB jingle on the [[../places/office|studio]] roof. Four are **electric locomotives**:

- **Two in the subway** under the ocean, between the [[../places/lighthouse]] and the [[../places/llama-farm]]. The tunnel's generators run on bio-diesel: the lighthouse pumps into the north end, the farm hopper fire ([[../places/house-hopper]]) the south end.
- **Two above the llama farm.**

- **A third subway, south to the [[../places/ice-castle|ice palace]].** It runs from the llama farm in line with the lighthouse subway, which goes north. It carries a **steam locomotive**: the steel gears an electric one needs were too scarce and costly. It burns **coal coke** from a reserve, not the bee cabin charcoal.

The **steam line** runs from the llama farm to the [[../places/mud-hut|Loam Lodge]] (the mud hut).

Everything along the electric line was crafted in survival: the pipes, the semifluid generators, and the tin that goes into them, hustled for.

## The gear (the one piece that could not be crafted)

Told on THE MINE CLUB, beta episode "the gear" ([[../shows/the-mine-club-episodes]]).

- The **Electric Locomotive** recipe (JEI): a redstone lamp and a steel plate on top; two motors with an electrical block between them; and along the bottom a minecart between **two Steel Gears**. The tooltip names the gears' mod: **Railcraft**.
- The Railcraft steel gear is grey with an orange centre, its **gear bushing**.
- **No recipe makes Railcraft's steel gear in this pack** (searched in JEI and the wikis, many patterns tried). The likely cause sits in the pack's own setup: **UniDict** unifies every mod's gears (`childrenOfMetals` includes `gear`), and its `ownerOfEveryThing` list puts minecraft, **thermalfoundation**, ic2 and immersiveengineering first, so gear recipes yield **Thermal Foundation's** steel gear. The locomotive accepts only Railcraft's. The same mismatch was reported in older Railcraft packs.
- So the gears for the four electric trains (and a few spares) were spawned in with operator power. It is the one exception to survival rules in Oceanside's railway, and it fills a gap in the pack, not a shortcut around work.
- The Oracle cannot read Railcraft 12's recipes: they are defined in its code, not in the jar's data files. The jar's language file names five gears (iron, steel, bronze, brass, invar) and the gear bushing; bronze is the all-orange one.

## Fuel: charcoal from the bee cabin

The **jingle trains** are the steam locomotives sent off by the studio desk buttons; one plays THE MINE CLUB jingle. They burn charcoal. It comes from the bee cabin: birch from the grove there goes into the north furnace, and the charcoal and charcoal blocks are stowed in the cabin chest. Fuel is fetched from that chest in stacks. See [[bee-cabin]].

## Why two fuels

The jingle trains run far more often, so they burn charcoal: it grows back, birch after birch. Coal coke is slow and costly. As far as the crew knows it is made only from real coal, not charcoal, so every coke competes with the coal that becomes **carbon fibre** (see [[power]]), and the coke oven takes a very long time. The coke reserve is kept for the ice palace line.

The coke oven gives a byproduct, **creosote**. It is a fuel as well, and it treats planks (treated wood for track). As a fuel it is not practical: full bottles stack only to 16. Burning it leaves the empty bottle behind.

What else takes creosote (read from the mod jars):
- **Immersive Engineering:** 8 planks around creosote make 8 treated wood; wool, creosote and 3 sticks make 12 torches; it insulates medium-voltage wire coils.
- **Thermal Expansion:** the Compression Dynamo burns it for power (40,000 per bucket). The pyrolysis furnace gives it off as a byproduct: a log makes charcoal plus 100 mB, 8 sugar cane make charcoal plus 50 mB, and coal makes coal coke plus 250 mB. So a second way to coke exists, and sugar cane can become charcoal.

## Open questions

- Could a Thermal steel gear be turned into a Railcraft one some other way (a different machine, a CraftTweaker line in the pack)?
- What the steam locomotives burn, and how many there are; where the steam line runs besides the mud hut.
- Where the two trains above the llama farm run to.
