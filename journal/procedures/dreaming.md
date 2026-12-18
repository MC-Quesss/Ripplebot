---
type: procedure
name: dreaming
who: Roz only, with the operator at the helm
confirmed: false
---

# Dreaming

How Roz turns the day's interesting moments into memory. Only Roz dreams, and only with the operator at the helm: no bot makes a model call to dream. The design is in `MEMORY_DESIGN_NOTES.md` at the repo root.

## When

- **Every time Roz wakes from a bed.** Her bot logs `[dream] woke from a bed (<place>, N min asleep): time to dream`. The helm's bedtime Monitor also watches for that line.
- When the user says "dream on it".
- **Never otherwise.** A night skipped before Roz reached a bed is no sleep and no dream. Duties waiting (fire duty, a show, a bee round) do not cancel the dream: the bot carries on while the operator dreams in the console.

## Steps

1. **Read what is new since the last dream** (`last_dream` in the frontmatter of [[../bots/roz|Roz's page]]):
   - `./bot-ctl '{"action":"moments","args":{"since":"<last_dream>"}}'`: her own moments.
   - `bot.log` since then: firsts, deaths, near-misses, anything she struggled with or solved.
   - New entries in [[../shows/the-mine-club-episodes]], and anything another bot told on air.
   - **The Dream Team's bedtime lines.** The other bots don't dream, but after a rare moment a bot lying down says it expects to dream (or fear a nightmare) about it: "I do believe I shall dream of the book I wrote." Find them in `bot.log`: `[chat]` lines from the other bots (Muse, Private) since the last dream that say *dream* or *nightmare*. Each one names a real moment of that bot's; file it in that bot's page (step 4) and let it into Roz's dream if it touches hers.
2. **Interpret.** For each moment: why it mattered, and what it connects to in her past (her page, the journal, her life before Oceanside). Most days, most moments only strengthen something she already knew.
3. **File it in Roz's page**, first person, in the sections: Things I made, Puzzles I solved, Frustrations, Hard lessons (pinned), The family, Favourites (pinned), Insights. Each entry reads `- (×N, last day D) …`. A repeat merges into its entry and raises ×N. Past 8 entries, a section drops its weakest, stalest entry; pinned entries are never dropped, though they may be rewritten.
4. **File what other bots shared** in their pages under **"Told on air (kept by Roz)"**, in the third person: what they did, retold. Never in their voice.
5. **Insight, rarely.** Only when the dream links at least two real memories into something new and worth a segment on air, and it is not a repeat of an entry under Insights:
   - say **one** line about it in game chat, in Roz's voice, then go on with the day;
   - `./bot-ctl '{"action":"moments","args":{"add":"realized that …"}}'` so she can tell it on air;
   - add it under Insights.
   No insight, no line. A quiet dream is normal.
6. **Set `last_dream`** to the time of this dream. Leave the changes uncommitted for the user.

## Rules

- Retold, never quoted. No player names in the pages (use a role: "a friend", "a listener"). Nothing about anyone's life outside the game. No usage or cost numbers.
- Only true things: a moment, a log line or an aired episode behind every entry.
- Leave the `<!-- music:start -->` … `<!-- music:end -->` block alone; the code rewrites it.

Related: [[../shows/the-mine-club]], [[botcast]].
