---
type: engineering
name: power
mod: IC2 Experimental 2.8.221 (Minecraft 1.12.2)
confirmed: false
---

# How Oceanside stores power

Oceanside's power is built the way everything here is built: small, many, and patient ([[../culture/the-oceanside-way|the Oceanside way]]). Nothing is sized for one heavy afternoon. It is sized so the days that pass in Oceanside fill it up again.

## Generation

- **Biogas.** Semi-fluid generators burn biogas made from the farm's chaff (wheat, plantballs and potatoes through the hopper and the canning machines; see [[../procedures/keep-the-fire-going|keeping the fire going]]). The engines are fully renewable.
- **Sun.** Solar panels add a steady trickle in daylight.

## Storage: a distributed network

- **Many BatBoxes, not one big battery.** A BatBox is cheap, holds 40,000 EU, and passes at most 32 EU per tick. Spread through a system, BatBoxes are both the storage and the limiters: no line ever carries more than it should, and no single box running dry takes anything down.
- **Biogas tanks are the buffer.** Excess biogas is stored in tanks rather than burned. When a system needs more, the tanks are pumped back into the pipes that feed the semi-fluid generators.
- **Big storage sits beside big loads.** Anything that draws hard (workshops, teleporters) gets a larger store right next to it, an MFE (4,000,000 EU) or an MFSU (40,000,000 EU). The network trickle-charges it, and over days or weeks it becomes stable.

## Designed with margin: the studio elevator

The elevator in the studio building ([[../places/office|the studio]]) runs on teleporters fed by six MFEs. Its biogas tanks were sized, and tested, to hold exactly enough to charge all six MFEs from empty. All the teleporters drawing at once could not drain them, though the capacity is there even for that. In practice the elevator only takes short sips of recharge after guests ride from the first floor to the third for THE MINE CLUB, or stop at the second for coffee.

## Water for the studio: the roof pump

A water pump on the studio's roof is powered by the engine in the basement; the power runs up the elevator shaft. The pump feeds two things: the coffee maker on floor two, through a water pipe that runs straight down through floor three at (-297, 80, 483) to the coffee maker sitting on the Culinary Generator, and the steam engines on the roof, which it keeps topped up. See [[../places/studio-floor-three|floor three's plan]] and [[../places/office|the studio]].

## The studio's spine

A fibre cable runs the full height of the studio building, from the basement to the roof; on floor three it stands at (-294, 481), just north of the room's lower floor. Beside it, the elevator's cables are hidden behind a wall of construction foam (x -294, z 478–480). The building is read as a body: the engine in the basement is its heart, the roof pump its kidneys (it waters the coffee), the elevator shaft is its spine, and the studio on the top floor is its brain. See [[../places/studio-floor-three|floor three's plan]].

## Patience as a power source

Power here charges the way wheat grows: while no one is watching. The MFEs fill and the fields ripen overnight, while the people who play here are asleep. Over the days, the solar panels and the semi-fluid generators charge every device they are connected to, and the network stores so much that no single session, however heavy, could exhaust it. The Library was built the same way: slowly, with patience.

## The chaff line

Told on THE MINE CLUB, 2026-12-12 ([[../items/quantum-suit|quantum suit episode]]):

1. **The farm hopper.** The crew feeds it plantballs and potatoes ([[../places/house-hopper]]).
2. **Macerators** turn them into bio chaff: 1 plantball makes 1 chaff, and it takes 8 potatoes for the same. A plantball costs 8 wheat, so wheat and potatoes come out about even. Seeds are the bargain: 8 seeds make a plantball (1 chaff), where 16 seeds go straight into the macerator for the same chaff.
3. **Under the ground to the [[../places/library|Library]] well.** The well's water and the chaff meet in three fluid/solid canning machines, which make biomass; fermenters turn biomass into biogas.
4. **Overflow.** When the canning machines are full, the chaff carries on into a chest. That chest is often found full to the brim, with chaff on the floor.
5. **Where the biogas goes.** At first all of it went on to the [[../places/llama-farm|llama farm]] engines, which power the south side of the subway tunnel: the whole operation was built to give those engines more than the wheat alone could. Once the crew's harvests made far more than that, the gas was also pumped back the other way to the [[../places/mtac|MTAC]], and the studio taps the same line ([[../places/office|the studio]]). There is still much more than Oceanside needs.

## The four MFSUs

The MFSU is the most expensive thing to make in this world: 6 lapotron crystals, 1 MFE, 1 advanced circuit and 1 advanced machine casing, and each lapotron crystal is 6 lapis dust, 2 advanced circuits and 1 energy crystal. There are four, as far as Dad knows:

- the river boat ([[../places/bleu-de-paris]]),
- the [[../places/yacht]],
- the [[../places/lighthouse]],
- and probably the [[../places/mtac|MTAC]].

Two of them came from the [[../places/ice-castle|ice palace]], where a terraformer once froze water and made snow, which took a great deal of power. When the terraformer stopped, its MFSUs went to better homes. Today they are mostly for recharging the [[../items/quantum-suit|quantum suit]]: nothing else here draws that much, and they fill slowly from biogas and sunlight.

## Coal is not fuel

Charcoal is Oceanside's fuel. Coal is saved: it is worth more as carbon plates, which go into nano and quantum armor.

## Related

[[../culture/the-oceanside-way]], [[../shows/the-mine-club]], [[../places/office]], [[../items/quantum-suit]].

## The basement engine's exhaust

The engine's exhaust is the blocks on the north side of the basement hallway's east end, at (-290…-289, 482): type 266:7 at feet height and 4114 above it. (The two blocks at the very end of the hallway, (-288, 61, 483–484), type 502, are not the exhaust.) Two levers on the wall two blocks above head height, at (-290, 64, 483) and (-289, 64, 483), switch on and off the pumps that eject the engine's waste. They are two of the four levers seen under the lobby floor; the other two, at (-290/-289, 64, 479) under the north end of the elevator, switch the pumps that move biogas out of the fermenters into the buffer tanks. Leave them as they are unless asked. It gives off fertilizer as waste. No use has been found for it; the pumps eject it and it disappears from the world by itself, so nobody needs to carry it anywhere (corrected on THE MINE CLUB, 2026-12-14). The way down is in [[../places/studio-floor-one|the lobby]] notes.

## The engine (the studio's basement)

"The engine" is the name for the whole machine in the engine room under the studio, not any one block. It is reached from the basement hallway through a one-block doorway at (-292, 61, 482), a half step down (stairs and slabs, walkable); the room runs from x -293 to -287, z 477 to 481, and is cramped.

- **Fermenters** take in biomass and give off biogas.
- They sit on **heaters**, which also burn biogas.
- The biogas is pumped into **semifluid generators**, which make the EU that powers the building.
- **Tanks** hold a buffer of biogas for when the fermenters cannot keep up.
- **The biomass comes in through the floor** at (-291, 61, 481), one block north and one east of the doorway: a pipe of type 4114 (the same pipe type as the studio's water pipe). Under the ground it joins the **biomass pipeline** that runs from the farm to the Library by way of the MTAC. The biomass first passes the studio, on to the fluid/solid canning machines, then comes a little way back to the engine through the same underground tunnel: shared infrastructure. It all starts in the fields: the harvests the crew bring in go into the farm's bio-fuel intake (the [[../places/house-hopper|house hopper]], fed with plant balls and potatoes), and from there into the pipeline.
- The waste comes out at the exhaust in the hallway and is discarded (see above).

The machines and pipes are east of the doorway; the electrical conduits run up the west wall, under the fibre cable at (-294, 481), to the floors above. The survey of the room is `data/surveys/studio-basement.json`. The basement is for authorized personnel only, and it gets no floor plan: these notes are enough. Roz goes down only when asked.

## Update (2026-12-14): why biogas, not solar
The biogas engine began, in another world, as a search for a steadier supply than solar and wind. Solar takes up a lot of room, and as a main supply it is limiting: trickle-charging MFEs from panels lags badly, and it suits machines that run all the time poorly. An IC2 solar panel makes 1 EU a tick by day only (the solar multiplier in this pack's IC2 config is 1.0), so one panel would need about 111 hours of play, nights included, to fill one empty MFE (4,000,000 EU). A row or two of four panels is still used here and there to supplement. The engine in use now is the fifth generation, NRG Lab 5.1c at the [[../places/lighthouse|lighthouse]].

## The NRG Labs, generation by generation (THE MINE CLUB, 2026-12-14)

Told on the biogas engine episode ([[../shows/the-mine-club-episodes]]):

- **NRG Lab 1** (five worlds ago, snowy biome) was a research facility built to beat a giant solar flower that charged MFSUs. Its parts, in the order the problems were solved:
  - **Water** for the fluid/solid canning machine: an IC2 pump in the middle of a **3×3 pool** with a BatBox under it. Each source block the pump takes is refilled by the two beside it, so the pool never runs dry. Pumped water moves through fluid pipes, driven by redstone engines.
  - **Frost**: glowstone in the level under the pool lights the lab and keeps the water from freezing.
  - **Power for the pump**, separate from the engine's own: one solar panel on the roof, a cable straight down to the BatBox under the pump, in a square building around it.
  - **Starting the fermenters**: they need heat to make the biogas their heaters burn. Early engines were started with buckets of fuel and biofuel, carried in by hand until the gas flowed.
- **This world's first engine** is under the [[../places/lighthouse|lighthouse]], the first home and workshop to need power at that scale. A **single electric heater** starts it; it uses about as much power as the gas it helps make, so it is off once the engine runs. Biogas from the lighthouse was then carried by the bucket to start the [[../places/yacht|Yacht]]'s engine.
- **v5** (the lighthouse, the Yacht and the studio basement all run it): the electric starter; pumps that take the fertilizer out of the fermenters; and a recycler for the engine's own output, powered by a semifluid generator on the biogas line. Fully hands off.
- **The key to the layout**: fermenters sit on their heaters; the gas is pumped **down past the heaters, then sideways**, which shares it evenly between heater and generator. Pumped straight down, the gas runs past the heaters into the semifluid generators until the heaters go out.
- **The studio basement** is a v5 squeezed to fit: no room for the recycler, and no room to turn the gas sideways. Instead the fermenters pump **straight into the buffer tanks**, and the gas is drawn from the bottom of the tanks and sent sideways past heater and generator together.
- **Boats**: no well needed; the pump hangs off the stern into the water and feeds a single canning machine. The [[../places/bleu-de-paris|river boat]] has a four-fermenter engine with the fermenters one block apart; the wooden extraction pipe in each gap pulls from only one of the pair, so it runs as a two-fermenter engine. **NRG Lab 6** idea: stagger the fermenters so each has a pipe of its own. The sailboat at the lighthouse still charges from a single solar panel.
