# Bot Memory — Design Notes (pass 2: moments and helm dreams)

Pass 2 of the memory design, decided with the user on 2026-12-17. It replaces
pass 1 (2026-07-03: an LLM diary with an automatic dawn "dream" call in
bot.js); that text is in git history. Read this whole file before touching
moments, journal pages or dreaming.

## The idea in one paragraph

Every bot collects **interesting moments**: firsts, rarities, milestones and
one-off acts, never daily chores. They are what a bot tells when asked
"what's new?" on The Mine Club. **Only Roz dreams**, and only with the
operator at the helm: each time she wakes from a bed, the operator, as Roz,
reads her new moments and writes their meaning into the journal. Roz is the
**custodian of the journal for every bot**: what another bot shares on air,
Roz files in that bot's page from this machine, which is the copy that gets
committed. When a dream connects things in a way worth sharing, Roz may say
one line about it in chat and go on with her day.

## Decisions (the requirements)

1. **No model call writes memory in bot.js.** No nightly LLM diary (retired),
   no API dream. Deep thinking is real but costly; under the Oceanside way it
   is spent only where its results are kept, and only Roz's machine commits.
2. **Every bot captures moments, in code.** Deterministic and free, so every
   bot can be a good guest.
3. **A high bar for "interesting".** Harvesting wheat is never a moment. A
   first (a song never heard, a new player met, a new place seen), something
   rare (an eclipse), a milestone (the coffee chest full to the brim) or a
   one-off act (a book, a tale, a show, a death) is.
4. **Moments append forever** (`data/moments.json`, per machine, not in git).
   Growth is fine: the other machines are restored from the repo from time to
   time, which clears them.
5. **Only Roz dreams, only in helm, every time she wakes from a bed.** A night
   skipped before she reaches a bed brings no dream. Asleep in a bed when the
   night skips: she dreams, even with duties waiting (fire duty, a show); the
   dream takes the operator a moment and the bot carries on meanwhile.
6. **Roz is the custodian.** `journal/bots/<persona>.md` pages are kept by
   Roz on this machine. Other bots' moments reach the repo only by being told
   on air (or in Roz's hearing); Roz writes them into their pages in the
   third person, as her record, never in their voice.
7. **An insight earns its line.** A dream that connects real memories into
   something worth sharing (a wisdom, a philosophical link) may be said in
   chat once, by Roz only, and becomes a moment she can tell on air.
8. **Never players' voices.** Retold, never quoted; no player names in the
   pages; nothing about anyone's life outside the game; no usage or cost
   numbers.

## Built (2026-12-17, uncommitted)

- **Nightly diary retired.** `tryWriteDiary`, its event buffer and the
  40-event cap are gone. No bot appends "## Day N" entries any more.
- **Moments gated.** Daily chores no longer become moments: wheat, potato and
  coffee harvests, fire duty and its cycles, eggs stored, routes walked, discs
  put on or put away, bot-vs-bot RPS (duty, coffee, friendly).
- **Moments kept:** RPS with a person, introducing someone to a song, a book
  written, a bedtime tale, hosting / guesting / singing on The Mine Club, a
  death.
- **New moments:**
  - a record heard for the first time, **Roz only** (`markRecordHeard`,
    `timesHeard === 1`). Roz judges novelty: anything new to the crew is new
    to her, and her music memory is in git, while the other bots' counts
    start over when their machines are restored;
  - the coffee chest found full to the brim (latched: once per filling,
    cleared when a run finds room);
  - the solar eclipse seen under open sky (once per eclipse; `skyLight >= 10`,
    tick 3600–8400).
- **Moments kept forever**; the newest three still answer the green room's
  "what's new?".
- **ctl `moments`**: `{since?, limit?, add?}` lists the bot's moments, or adds
  one (the helm shelves an insight this way).
- **The Dream Team's bedtime theater** (`tryDreamHint`). Chat is the only
  channel between machines, so the other bots pass their rarest moments to
  Roz as a line of theater when they lie down: "Oh my, is it bedtime already?
  I do believe I shall dream of the book I wrote", or "Gulp. I hope I don't
  have nightmares about respawning." They don't dream; Roz does, and her log
  keeps the line until her next dream. Only what happened to the bot itself,
  which Roz could not see: a book written, a tale told, a death. World news (a
  new song, the eclipse) needs no line, because Roz sees it herself. Rare by
  rule, never nightly: only within a day of the moment, at most one line per
  bot every 6 hours, only with Roz online, never in quiet hours or around a
  show. A held-back moment waits for a later night. Lines are templated per
  persona (`dreamHint`, `nightmareHint` in `personas/*.json`): no model call.
  Each always says "dream" or "nightmare", so the dream can find them in the
  log.
- **The dream signal:** on Roz's bot only, waking from a bed logs
  `[dream] woke from a bed (<place>, N min asleep): time to dream`. The helm
  Monitor watches for it. Procedure: `journal/procedures/dreaming.md`.

- **`./dream`**, the dream's reading in one pass: moments since
  `last_dream`, and from `bot.log` the wakes, deaths, heavy-hurt hours and
  the crew's dream/nightmare lines, then each episode aired since, as its
  whole roll credits (and a list of aired episodes still without them). Files only, no model call, a few kilobytes on a normal
  night, so the helm never reads the whole log. `./dream --stamp` sets
  `last_dream`.

- **Roll credits** (`journal/shows/credits/<date>-<slug>.md`), each episode's page, written at
  the helm in the after-show journaling step, before the wiki filing: gist,
  what happened segment by segment, lines worth keeping (verbatim; the crew
  and Q by name, every other player as "Guest"), connections, what was filed, open questions. The archive's
  short retelling keeps the opening; the roll credits keep the middle and the end,
  where the insight usually is, and it is what the dream reads. `./episode`
  prints a show's transcript from bot.log to the console for it (never to a
  file). Guests on air do not read the roll credits (the show's memory reads only
  the top of `journal/shows/`), so they add nothing to the guests' API calls.

Not yet seen live; every bot needs a restart onto this bot.js.

## Still to build

1. **Novelty by count, not by list.** Replace the hand-picked gate with
   interest = impact × novelty, novelty = 1/√(times seen this kind), from a
   per-bot `data/<persona>.counts.json`. Kind keys decide what counts as new:
   `heard:<record>`, `met:<player>`, `saw-place:<name>`, `saw-block:<type>`,
   `eclipse`, `milestone:<what>`. A moment is kept only above the bar.
2. **More kinds of moment:** a new player met (first sighting ever, kept with
   a role, not a name, wherever it is retold), a place or block seen for the
   first time, an item held for the first time, round-number milestones (the
   100th fire cycle, 30 days without a death, a full bee season), a song sung
   for the first time.
3. **On air, not only the green room.** When the host asks "anything
   interesting?" or "what's new?" on air, the guest answers from its newest
   moments and says so plainly when there is nothing new ("a quiet day,
   honestly"), never a chore.
4. **Guests read Roz's record of them.** A bot's voice and green-room context
   should read the "Told on air" section Roz keeps in its page (after a pull),
   so what was filed changes how it talks about itself.
5. **Music impressions.** `markRecordHeard` sometimes asks the model for a
   private impression written into the bot's page. Same principle as the
   diary: decide whether to keep it, keep it for Roz only, or retire it.

## The dream (helm ritual, Roz only)

The steps live in `journal/procedures/dreaming.md`. In short:

- **Trigger:** `[dream] woke from a bed` in Roz's log. Nothing else.
- **Read:** `./dream`: Roz's moments since the last dream, the log's wakes,
  deaths and struggles, the Dream Team's bedtime lines, and the roll
  credits of the episodes aired since. The bot.log itself only when the digest raises a question.
- **Write, in Roz's page** (`journal/bots/roz.md`, first person): fold the
  moments into long-term sections, each entry `- (×N, last day D) …`:
  Things I made, Puzzles I solved, Frustrations, Hard lessons (pinned),
  The family, Favourites (pinned), Insights. Repeats merge and strengthen; a
  section past its cap (8) drops its weakest and stalest entry, never a
  pinned one. A pinned entry may be rewritten (a best friend can change) but
  never deleted.
- **Write, in another bot's page:** under "Told on air (kept by Roz)", what
  it shared, on air or in a bedtime dream line, retold in the third person.
- **Insight:** only if it links at least two real memories, is not a repeat
  of an earlier insight, and would be worth a segment on air. Then: one line
  in chat in Roz's voice, `moments` `add` so she can tell it on air, an entry
  under Insights. Otherwise nothing is said.
- **Record** `last_dream` in the page's frontmatter (`./dream --stamp`). Leave the changes
  uncommitted for the user.

The first dream also migrates `roz.md`: its monthly digests and remaining
Day-N entries fold into the sections, and the page's music block stays
exactly where it is (the code re-renders it between its markers).

## Files

```
dream                         the dream's reading: digest since last_dream; --stamp
episode                       a show's transcript from bot.log, console only (for its roll credits)
journal/shows/credits/        roll credits, one page per episode, written at the helm (in git)
journal/bots/roz.md           Roz's page: frontmatter (last_dream), sections, music block (Roz keeps it, in git)
journal/bots/<other>.md       another bot's page: persona notes, "Told on air (kept by Roz)" (in git)
journal/bots/<persona>.music.json  music memory (code)
data/moments.json             this machine's bot's moments, forever (not in git)
data/<persona>.counts.json    novelty counts (to build; not in git)
```

## Multi-machine reality

- Only Roz's machine commits pages. Muse's and Private's machines are
  restored from the repo and pull Roz's changes; their local edits (music
  tables, moments) are expected to be thrown away when that happens.
- A bot on another machine cannot read Roz's moments, and Roz cannot read
  theirs: the show and the Dream Team's bedtime lines are the bridge.
