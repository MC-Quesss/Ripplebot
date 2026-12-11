---
type: procedure
name: botcast
show: THE MINE CLUB
---

# Running THE MINE CLUB

The rulebook for a show: what the host says, and what the guest and the other bots do in response. The code is the botcast section of `bot.js`; the topic bank is `data/botcast.json`; the studio itself is in [[../places/office]].

## Cast

- **Host:** Roz, usually from helm (the operator speaks for her), at the mic on floor three or from wherever she is. A player can host too.
- **Guest:** one crew bot (Muse or Private), or a player. A bot guest answers in its own voice; a player guest just talks.
- **Everyone else:** while a show is on air, the bots that are not the guest hold their ordinary chat and musings. Fire-duty codes and /me actions still go out, so chores carry on quietly. A helm bot is never held.

## The host's lines

The guest only reacts to these patterns, so use them as written.

| To do this | Say something like |
|---|---|
| Open the show, no bot guest | "Welcome to The Mine Club." / "We're on the air." / "The botcast is live." |
| Open and invite a bot guest | Name the bot **and** the show in one line: "Muse, will you be my guest on the show?", "Private, come on the botcast." |
| Book a guest for later | The same invite plus a time: "…tomorrow", "…in the morning", "…at dawn", "…tonight". Nobody goes on air; the guest walks to the studio at first light and waits. |
| Name the episode's topic | "Today: our new voices." / "Today's topic: the river." / "Let's talk about the bees." Any topic works, in the bank or not. |
| Ask the guest to pick | Use "topic", "story", "tell us", or "next segment" **without** naming one: the guest picks a fresh topic from the bank. |
| Take a listener's question | A listener names the guest in their line; the guest answers them. |
| Bring a second bot on | Invite it by name mid-show. |
| Wrap | "That's a wrap." / "That is a wrap." / "End of the show." / "We're off the air." / "Thank you for being on the show, Muse." Any player may wrap too. |

A host silent for 15 minutes ends the show by itself. ctl `botcast` shows the state; `{"action":"botcast","args":{"end":true}}` takes it off air.

## What the guest does

- **Hello:** one warm line on the invite.
- **Answers:** one reply per burst of host lines, at most about 230 characters, in its persona's voice. It draws on the host's named topic and on any bank topic whose keywords the host used. It invents no people, places or events, quotes no players, and says plainly when it doesn't know something.
- **Where it is:** told as fact each turn. By daylight (before tick 11000) it walks up to the guest place east of the host chair; otherwise it joins from where it is. If it said hello from elsewhere and walked up mid-show, it is told so, and it never claims to have been somewhere it wasn't.
- **Goodbye:** on the wrap, one thank-you line; then it walks home if it came to the studio by day, and fire duty resumes.
- **Orders by name** (stop, stand down, follow, walk home, walk to the studio) still reach it on air.

## Cost

A Claude-brain guest makes one API call per answer, about 9k input tokens each. A ten-exchange show is roughly 100k tokens. Keep shows to a handful of exchanges unless there is a reason to run long.

## Host checklist (helm)

1. By daylight, if the guest should be in the studio; at night it joins from where it is.
2. Opening line with the invite, then name the topic in your next line.
3. Wait for each answer before the next question: one burst gets one answer.
4. Wrap with a pattern from the table, then watch for the guest's goodbye.
5. Optional: the west button runs the jingle train at the open; the east button marks a segment.
