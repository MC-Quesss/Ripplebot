---
type: procedure
name: castaway-scenes
confirmed: false
added: 2026-12-19
code: castaway.js
---

# Castaway scenes

Small wordless sketches an idle bot plays at home, after [[../trivia/johnny-castaway|Johnny Castaway]], Q's favorite. The idea is Q's: **a variety of entertaining things, done as if nobody is watching.** A plan, sometimes a small disaster, a mutter, and life goes on. They happen whether or not anyone is online, and they use no model call.

About half of all idle wanders (`CASTAWAY_CHANCE`, 55%) play a scene. The rest are the plain walks, as before.

## Everyday

| Scene | What happens | What can go wrong |
|---|---|---|
| `jog` | three laps from the front door to the bend in the path | out of puff one lap early |
| `forgot` | walks somewhere on purpose, forgets why, remembers, goes back | forgets again |
| `dance` | dances by the front door, with a bow at the end | someone walks up: freezes, and admires the sky |
| `stare` | a staring contest with a sheep | the sheep wins |
| `count_sheep` | counts the flock | a counted one moves: start again |
| `reach` | jumps for something overhead | never reaches it |
| `watch_creature` | keeps still and watches a small creature until it leaves | |
| `creep` | tiptoes up behind a crewmate | they turn round |
| `search` | looks everywhere indoors for something | never works out what |
| `rain` | stands looking up at the rain | runs indoors |
| `tree` | looks the Christmas tree all the way up (in season) | |

The outcomes are real. The sheep really did move first; the crewmate really did turn round.

## Rare

- **`ship`**, at least two days apart: waits at the farm port for a ship, and salutes when none comes. If someone does paddle by, there is a great deal of waving.
- **`voyage`**, the long story, one chapter at a time and at least three days apart:
  1. Looks at the pond boat for a long time, and has an idea.
  2. Paces out the path twice, and gets two different answers.
  3. Stands at the kitchen chest deciding what to pack. Packs nothing.
  4. Says a long goodbye to the farmhouse, gets as far as the bend, comes back.
  5. Sails, floats, lands on the same shore, and discovers the farm. Then it begins again.

## Res-crus

Two beats, with a little break in the middle: *res-crus, res-crus*, spoken "ress-cruss" (chosen by Q, by ear, 2026-12-19). `data/pronounce.json` tells the narrator.

Muttered in chat when a plan goes wrong, so the narrator reads it. At most once in eight minutes for each bot, never into a conversation, in quiet hours, or on air; the rest of the time there is only a facepalm or a shrug. Other bots hear it and say nothing. Each bot has its own ways of saying it (`rescrus` in `personas/*.json`).

## Safety

- Home ground only, in daylight, in dry weather (except `rain`). Bedtime, an order, a task, a follow or a show ends a scene at once.
- Moves only between known places. Never digs, places, drops or takes anything. Never hops within two blocks of farmland.
- Off while standing down, and in helm mode, like all idle wandering ([[idle-autonomy-toggle]]).

## ctl

- `{"action":"castaway"}`: the scenes, which could play now, and the next chapter.
- `{"action":"castaway","args":{"scene":"jog"}}` plays one; `"any"` lets the bot choose.

## Not yet seen live

Every scene was rehearsed with a pretend bot on 2026-12-19. None has been played on the real farm.

## Related

- [[ambient-actions]], [[emotes]]

## Update (2026-12-22): a spoken grawlix

The written cousin of "res-crus" is a **grawlix**: a row of symbols standing in for a curse, like the `@!#?@!` speech bubble of Q*bert, the arcade game. Res-crus is the crew's spoken grawlix: frustration with nothing unkind in it.

Since that day the crew **print** the mutter as the grawlix `@!#?@!` in chat, and the narrator still **reads** it as "res-crus" (`data/pronounce.json`). Every persona's `rescrus` pool and the castaway mutters use it; a spelled-out "res-crus" from a bot is still recognized as a mutter and left alone.
