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

The **steam line** runs from the llama farm to the [[../places/mud-hut|Loam Lodge]] (the mud hut).

Everything along the electric line was crafted in survival: the pipes, the semifluid generators, and the tin that goes into them, hustled for.

## The gear (the one piece that could not be crafted)

Told on THE MINE CLUB, beta episode "the gear" ([[../shows/the-mine-club-episodes]]).

- The **Electric Locomotive** recipe (JEI): a redstone lamp and a steel plate on top; two motors with an electrical block between them; and along the bottom a minecart between **two Steel Gears**. The tooltip names the gears' mod: **Railcraft**.
- The Railcraft steel gear is grey with an orange centre, its **gear bushing**.
- **No recipe makes Railcraft's steel gear in this pack** (searched in JEI and the wikis, many patterns tried). The likely cause sits in the pack's own setup: **UniDict** unifies every mod's gears (`childrenOfMetals` includes `gear`), and its `ownerOfEveryThing` list puts minecraft, **thermalfoundation**, ic2 and immersiveengineering first, so gear recipes yield **Thermal Foundation's** steel gear. The locomotive accepts only Railcraft's. The same mismatch was reported in older Railcraft packs.
- So the gears for the four electric trains (and a few spares) were spawned in with operator power. It is the one exception to survival rules in Oceanside's railway, and it fills a gap in the pack, not a shortcut around work.
- The Oracle cannot read Railcraft 12's recipes: they are defined in its code, not in the jar's data files. The jar's language file names five gears (iron, steel, bronze, brass, invar) and the gear bushing; bronze is the all-orange one.

## Open questions

- Could a Thermal steel gear be turned into a Railcraft one some other way (a different machine, a CraftTweaker line in the pack)?
- What the steam locomotives burn, and how many there are; where the steam line runs besides the mud hut.
- Where the two trains above the llama farm run to.
