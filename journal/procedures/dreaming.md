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
- **Never otherwise.** A night skipped before Roz reached a bed is no sleep and no dream. Duties waiting (fire duty, a show, a bee round) do not cancel the dream: the bot carries on while the operator dreams in the console.

## Steps

1. **Read what is new since the last dream:** run `./dream` from the repo root. It reads files only (no model call, bot up or not) and prints one short digest since `last_dream` in the frontmatter of [[../bots/roz|Roz's page]] (`--since <ISO>` overrides):
   - her own moments (`data/moments.json`);
   - from `bot.log`: wakes and dream signals, deaths, hours of heavy hurt (a struggle), and **the Dream Team's bedtime lines**. The other bots don't dream, but after a rare moment a bot lying down says it expects to dream (or fear a nightmare) about it: "I do believe I shall dream of the book I wrote." The digest lists the crew's chat lines that say *dream* or *nightmare*; most are just talk, and the ones that name a real moment of that bot's get filed in its page (step 4) and may enter Roz's dream if they touch hers;
   - **whispers from the dream team**: what each crew bot whispered to Roz's account since the last dream (the dream relay, below), grouped by bot, with the page each belongs to;
   - every episode aired since then, as its whole roll credits ([[../shows/credits/]]: gist, what happened, lines worth keeping, connections). An episode aired without one is listed: write its roll credits first (`./episode`, see [[botcast]]), then dream.
   Look further into `bot.log` only when a line in the digest asks a question it cannot answer.
2. **Interpret.** For each moment: why it mattered, and what it connects to in her past (her page, the journal, her life before Oceanside). Most days, most moments only strengthen something she already knew.
3. **File it in Roz's page**, first person, in the sections: Things I made, Puzzles I solved, Frustrations, Hard lessons (pinned), The family, Favourites (pinned), Insights. Each entry reads `- (×N, last day D) …`. A repeat merges into its entry and raises ×N. Past 8 entries, a section drops its weakest, stalest entry; pinned entries are never dropped, though they may be rewritten.
4. **File what other bots shared on air** in their pages under **"Told on air (kept by Roz)"**, in the third person: what they did, retold.
   **File what they whispered** in their pages under **"In my own words (whispered to Roz)"**, first person, **in that bot's own voice**: read its persona (`./bot-ctl` can't reach their machines, so read `personas/<persona>.json`, its `systemPrompt` and `exemplars`) and write as it would, fussy and courteous for Muse, cute, earnest and a little brave for Private. Roz only holds the pen. Keep what is interesting: moments, adventures, things learned about the world, a strange place or a full pack worth a remark. A plain walk from the farm to the studio and back is not worth a line; fold whereabouts and bedtime packs into one entry for the day when they say something (*"Spent the day at the bee cove; carried home sixty-four wheat."*). Entries read `- (day D) …`, newest last; past 30, fold the oldest into one summary line.
5. **Insight, rarely.** Only when the dream links at least two real memories into something new and worth a segment on air, and it is not a repeat of an entry under Insights:
   - say **one** line about it in game chat, in Roz's voice, then go on with the day;
   - `./bot-ctl '{"action":"moments","args":{"add":"realized that …"}}'` so she can tell it on air;
   - add it under Insights.
   No insight, no line. A quiet dream is normal.
6. **Set `last_dream`:** `./dream --stamp`. Leave the changes uncommitted for the user.

## What is worth a whisper

Agreed on The Mine Club, 2026-12-22 ([[../shows/credits/2026-12-22-the-dream-relay]]). Dreams are for the truly unique:

- **The first time is a whisper, the second time is only a walk.** If it feels like something the bot has done before, it is not filed. That includes rare events that come round again, such as eclipses.
- **A new way of doing an old thing is a first.** A new route, or a new way to see a familiar place, counts. So do new ideas and new buildings.
- **In code** (`dreamfirsts.js`): each crew bot remembers what it has whispered (`data/dream-known.json`) and sends a line only the first time. Lines that differ only in counts, coordinates or pack contents are the same line; a different outcome, topic, title or place is a new one. Deaths always go through. Roz's side checks again against her inbox, so a bot on older code, or one that has lost its record, brings no repeats.
- The code cannot yet notice a new way along an old path by itself; the operator adds one with ctl `dream_relay` (`relay: {kind, text}`) on that bot.

## The dream relay

The crew's journal pages are kept here, on Roz's machine, so the other bots whisper their days to her (bot.js, "Dream relay"). Each crew bot sends `/tell Ripplebot dj1 <kind> <day> <text>`: whispers need the account name, never the nickname. Players never see these lines.

| Kind | When | What |
|---|---|---|
| `h` hello | once a session, when Roz is online | its persona and nickname, so the digest knows whose page |
| `m` moment | each moment it notes (a book, a tale, a show, a death, an eclipse, a song heard for the first time) | the moment |
| `a` adventure | free play: the Library, a float on the pond, the Christmas tree, a squirrel or butterfly (an hour apart per kind) | what it did |
| `l` learned | it learns a modded block can be walked through | the block type and where |
| `w` whereabouts | it stays a minute in a part of the world it has not whispered about before | the region and coordinates |
| `b` story | it first reads a book from the Library's shelves ([[library-story-time]]) | the title, the author, and the story in one line of its own words. Roz files it in [[abbyos-library]], not on the bot's page |
| `t` on its mind | it notes a thought, something it is excited about, a question or a hope (ten minutes apart at least) | the kind and the note, in its own words |
| `z` bedtime | the first time it lies down in a place | where, what it carries, hostiles cleared |

While Roz is offline the lines wait in that bot's `data/dream-outbox.json` (up to 200; past that, places and bedtimes are dropped first) and go out one every three seconds once she is back. Roz appends each to `data/dream-inbox.jsonl` (not in git) and never answers. A tagged whisper from anyone who is not a crew bot is not filed. ctl `dream_relay` shows the state on either side. Only the bot's own doings travel, never anything a player said.

## Rules

- Retold, never quoted. No player names in the pages (use a role: "a friend", "a listener"). Nothing about anyone's life outside the game. No usage or cost numbers.
- Only true things: a moment, a log line or an aired episode behind every entry.
- Leave the `<!-- music:start -->` … `<!-- music:end -->` block alone; the code rewrites it.

Related: [[../shows/the-mine-club]], [[botcast]].

See also [[whats-new-log]]: the log on each bot that these whispers come from.
