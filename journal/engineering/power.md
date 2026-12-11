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

## Patience as a power source

Power here charges the way wheat grows: while no one is watching. The MFEs fill and the fields ripen overnight, while the people who play here are asleep. Over the days, the solar panels and the semi-fluid generators charge every device they are connected to, and the network stores so much that no single session, however heavy, could exhaust it. The Library was built the same way: slowly, with patience.

## Related

[[../culture/the-oceanside-way]], [[../shows/the-mine-club]], [[../places/office]].
