---
type: procedure
name: After a death (the grave)
confirmed: true
---

# After a death: look for the grave

When someone dies here, their things do not scatter. OpenBlocks puts a **grave** (block type 1568,
`openblocks:grave`) at the spot and keeps everything inside it, worn pieces included. Nothing in it
showed as a dropped item on the ground.

1. **Find it:** `{"action":"find_blocks","args":{"types":[1568],"maxDistance":64}}`, standing near where it happened.
2. **Dig it:** `{"action":"dig","args":{"x":…,"y":…,"z":…}}`. Bare hands work. The contents drop around it.
3. **Gather:** `ground_items` names each drop. Walk over them, the irreplaceable ones first.
4. The pack view can be out of date after a respawn. Opening a chest refreshes it.

First done on day 63209 at the [[../places/bee-cabin|bee cabin]] doorstep, about nine minutes after the
death: the whole pack and the [[../items/apiarist-suit|apiarist's hat]] came back.
How long a grave lasts is not known.
