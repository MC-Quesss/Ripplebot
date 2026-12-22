---
type: procedure
name: Crew check
confirmed: false
---

# Crew check

Roz asks another bot how it is, over `/tell`, and a script on that bot answers. No model call on either side, so it works in any brain mode and in the middle of a stuck routine. It uses the same road as the dream relay ([[dreaming]]). Code: `crewcheck.js`, wired in `bot.js` under "Crew check".

Tested at a desk with simulated bots on 2026-12-20. Not yet tried in the world.

## Asking (on Roz's machine)

`./bot-ctl '{"action":"crew_check","args":{"to":"Muse","type":"stuck"}}'`

`to` is a name, a list, `all` (the default), or `me` for the bot's own report with nothing sent.

| Type | What comes back |
|---|---|
| `status` (default) | place, how long it has stood still, HP, food, deaths, task, duties, brain mode, uptime, code id |
| `stuck` | exact position and facing, the server's last position correction and its age if that differs (the server sends one only at login, a teleport or a refused move, so after an ordinary walk it is simply old; only one that is seconds old, or keeps renewing, means the bot is out of step), path goal, keys held, the blocks around it, house and pen doors, the latest door and walking lines |
| `log` | working log lines. `what`: `doors`, `moves`, `sleep`, `safety`, `work`, `errors`, or one log kind. `minutes`: 10 by default, 720 at most. Newest 12 lines |
| `pack` | free slots, what it holds and wears, what it carries |
| `health` | uptime, code id, memory, server tick rate, ping, errors in the last hour |

- **Code id**: seven characters made from the bot's own code files. The same id as Roz's means the same code. The answer to every ctl call carries Roz's own.
- **"No answer"** after ten seconds: the bot has stopped, is frozen, or runs code from before the crew check. `missing` counts lines lost on the way.
- A report comes a line every 1.2 seconds, so a full log takes about fifteen.
- Lines read "a player" where a person's name was.

## The rules it keeps

- A query only reads. It never moves a bot or changes a setting.
- Only the crew's lines are answered, and the answers go to Roz's account whoever asked.
- The log report has a fixed list of working kinds. Chat and whispers are not on it.

## On the wire

- Query: `/tell Musebot dq1 <id> <type> [words]`
- Reply: `/tell Ripplebot dr1 <id> <i>/<n> <text>`

Times in log lines are UTC.
