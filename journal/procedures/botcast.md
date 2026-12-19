---
type: procedure
name: botcast
show: THE MINE CLUB
---

# Running THE MINE CLUB

The rulebook for an episode. The bots follow these rules in code (the botcast section of `bot.js`); the show's page is [[../shows/the-mine-club]]; the topic bank is `data/botcast.json`; the studio is in [[../places/office]].

## The shape of an episode

0. **Before the show: book the guest, then wait.** A bot guest is booked first, never invited cold: "Muse, please join me in the studio." (A crew name plus "join me in the studio" is always a booking. Never a bare "come on": the narrator reads it as "awww, c'mon".) Nothing goes on air; the guest walks up to the studio (from the farm it takes seconds by the elevator). When the guest is in the room, greet them and thank them for coming. Then the **green room**: a little light banter and a joke or two while everyone settles in, off air and before the jingle. **At least two or three exchanges before the show begins**, starting with catching up: how have you been since you were last on the show, what have you been up to (a trip to the Library, a harvest, what you last ate). The guest answers from its own true recent past (today's doings, its diary, its last meal, where it was before it walked up), so the answers are real. The guest answers each of the host's lines in its own voice (up to forty replies), and the crew's running jokes from the show page are there to draw on. Keep the show's cue words out of it (no "welcome to", no show name with an invite) until you mean to open. **The banter keeps going until the show begins.** Don't stop it to wait in silence for a listener or a go-ahead: one line at a time, a question each turn, until the producer says go. The guest's reply cap (eight) is per invite, so a long wait may need a fresh, light prompt rather than more questions. To end it, the host asks the guest whether they are ready to begin, and waits for the guest to say so before the jingle and the opening line. Then open. The studio has two beds, so host and guest can wait there through a night and begin in the morning.
1. **Jingle.** At the helm, the host is at the studio desk before the open: ctl `jingle` must answer `ok: true` (the button is within reach of the desk chair only) before "And we're back!" goes out. A failed press means walk to the chair and press again, never open without it. It plays by itself: ripple, the narrator, plays the Funkytown riff as soft tones just before the opening line and again just after the wrap, with nothing said in chat. At the studio desk the host can also run the train on the roof (ctl `jingle`).
2. **Open and introduce the guest** in one line. A guest already in the studio who has said they are ready is introduced, never invited again: "Welcome to The Mine Club. With me in the studio today is ABBYO." or "ABBYO is joining me today on floor three." Then name the subject in cue form ("Topic: magic.") so the archive takes its title. Keep a colon away from "today" in the introduction ("today: ABBYO" would be read as the topic). The invite form ("Muse, will you be my guest on the show?") is only for a guest who is not yet in the room. Naming the episode number with the show numbers it in the archive; without one it is a beta episode. **The host's opening flourishes:** start with "And we're back!" (a plain "And", never stretched), and introduce the guest as "a very special... special... SPECIAL guest", played differently every single time. Change the count, the pauses, the words around it and the build: "a special, a very special, a specially special guest", "special, and I mean special", "so special the penguins would roll out a red carpet, if penguins had carpets". Never repeat a version already used. **Write it for the narrator's ear:** spell "special" correctly every time. A stretched spelling ("SPEEECIAL") is read aloud as a different word ("especial"), so build the emphasis from repetition, commas and an image, never from extra letters. In the opening line use no word of time ("this morning", "tonight", "in a bit"): next to an invite it reads as a booking, and nobody goes on air. Two more cautions so the cues still read right: keep a full stop between "guest" and the show's name, or "guest ... Mine Club" reads as an invite; and no dash or colon straight after "today", or it reads as the topic.
3. **Name the topic, then ask:** "Today: our new voices. Muse, how does it sound to you?"
4. **Segues.** Aim for four, and make at least two before the wrap, so an episode runs long enough to go deep: turn to a new subject through something the guest just said ("You mentioned rock, paper, scissors. How does that actually work?"). A segue grows out of the conversation; it is never a jump to a prepared list.
- **The button is a call to the studio.** A desk button heard from far away means: wrap up what you are doing cleanly, then come back to the studio by the usual routes. Take your time; no shortcuts. From the bee cabin that is: finish the round, close up the bees, sail home, then walk the farm-to-studio route.
- **The buttons stay backstage.** Nobody on the show names the desk buttons or what they set off. To start, it's "let's begin" or "hit it".
5. **Segments.** Talk to the listeners freely; the guest only answers when spoken to. Mark a new segment with the east button (`{"action":"jingle","args":{"which":"east"}}`, desk only).
   **Take turns.** One host line per turn: say the thing and ask the question in the same line, then wait for the guest's answer before speaking again. A guest may answer any line, not only a question. A second line sent before the answer arrives lands on top of it, and the narrator voices it after the guest's reply, so the host seems to talk over the guest. When the guest stays quiet for about twenty seconds, ask again by name. When the guest says something muddled or untrue, the host sorts it out on air before moving on: ask what they meant, or set the record straight ("Smoke always leaves by the chimney. The question is why there is so much more of it lately.").
6. **Wrap:** "That's a wrap. Thank you for being on the show, Muse. This has been another episode of The Mine Club." The guest says goodbye. Close with either "This has been another episode of The Mine Club" or, now and then, "Thanks for listening to The Mine Club"; both are wrap cues. Never the shorter "This has been The Mine Club".
7. **Jingle** again, **together with the narrator's hum**: ripple hums the riff straight after reading the wrap line, and the desk button goes with it. At the helm, send ctl `{"action":"jingle","args":{"hum":true}}` right after the wrap line. It waits only until the narrator reaches the wrap, not for the guests' goodbyes, which come after the jingle.

## The cues

The bots react to these patterns only.

| Cue | Say something like | What happens |
|---|---|---|
| Invite | name a crew bot **and** the show: "Muse, come on the botcast", "Private, be our guest on The Mine Club" | the show is on air; the named bot is the guest |
| Remote | an invite that says so: "Muse, Private, please join me on The Mine Club, and call in from wherever you are" | on air as above, but the guests stay where they are; nobody walks to the studio and no desk button is pressed |
| Book | an invite with a time: "…tomorrow", "…in the morning", "…at dawn", "…tonight" | nothing goes on air; the guest walks to the studio at first light and waits (45 min; 10 min once there) |
| Open | "Welcome to The Mine Club", "We're on the air", "The botcast is live" | on air with no bot guest (a player guest, or a booked bot) |
| Topic | "Today: …", "Today's topic: …", "Let's talk about …" | the episode's topic, in the bank or not |
| Wrap | "That's a wrap", "That is the end of the show" (a bare "end of episode" mid-sentence is not a wrap), "We're off the air", "Thank you for being on the show, Muse" | off air; the host or any player may wrap |

A host silent for 15 minutes ends the show by itself. ctl `botcast` shows the state; `{"action":"botcast","args":{"end":true}}` takes it off air.

### The printed cue

The host can be cued silently, so the narrator speaker stays quiet: a page printed on the studio computer (ComputerCraft printer, item 8836) carries the episode's title and is handed to the host. A new page in the pack is read once and logged as `[printout] new page …` (ctl `read_printout` reads any page whole); the host opens the show from it.

**The page is the go.** With a printed cue the host does not wait for a spoken word: read the page, invite the guest it names (with please), a little green-room banter once the guest is in place, then the host starts the episode on her own.

**When an episode ends, its page is trash**, thrown out the way poison potatoes are (at the farm discard spot or behind the bee cabin, on the next trash run); a new page with the same words is a new cue.

**While the show is in beta, every printed page reads "Episode: 1".** The number is not a count: don't announce an episode number from it, and don't treat a repeated "Episode: 1" as a rerun.

## The guest

- **Speaks when spoken to.** One answer per burst of host lines that names it, asks a question, or asks for a story ("tell us…", "a topic", "next segment"). Lines to the listeners get no answer, so the host can do intros and transitions.
- **Two guests on air:** each answers only when named.
- **Listeners** reach the guest by naming it.
- **Topics.** It speaks to the host's named topic from what it knows, and says so when it doesn't know. Asked to pick, it takes a fresh topic from the bank and tells one small true vignette. It invents no people, places or events and quotes no players.
- **Where it is** is told to it each turn. By daylight it walks to the guest place east of the host chair; invited in the dark, it walks up at first light. It never claims to have been somewhere it wasn't.
- **Goodbye** on the wrap; then it walks home if it came up by day, and fire duty resumes.
- **Orders by name** (stop, stand down, follow, walk home, walk to the studio) reach it on air.

## The show's memory

- **The journal.** Each answer carries the journal paragraphs that best match what was just said (about 2,400 characters): show pages, places, creatures, stories, observations, diaries. Write a fact into the journal and the guests can use it on the next show, once the machine has pulled.
- **Past episodes.** Each answer also carries the episode list, the notes of the latest episode, and the notes of any episode the host names ("in episode one…", "last episode…"). So the host can say "last episode we talked about the river; let's go deeper" and the guest can follow.
- **The archive** is [[../shows/the-mine-club-episodes]]. The host's bot (Roz) adds an entry when a show goes off air (at least six lines): number or beta, date, guests, topic, and a short retelling. It quotes no one and names no players. Commit and push it so the other machines get it.
- **The episode so far.** Each answer carries the show's own transcript (the last 16 lines), so a guest does not repeat itself. The transcript is never written to disk.

## The second brain

The show is how the journal grows deep. An episode can be about something small, like holding a diamond sword next to an emeradic crystal one, and the small details are the point: each episode leaves the wiki richer than it found it.

- **After every episode**, the world it taught goes into the journal as wiki pages, not just the archive: facts into [[../places/]], [[../items/]], [[../recipes/]] or [[../culture/]] pages; values into [[../culture/the-oceanside-way]]; questions nobody could answer into the page's *Open questions* and into [[../shows/todo-episode-ideas]]. First example: [[../culture/trade-and-markets]].
- **Roll credits, first.** Before the wiki filing, the helm writes the episode's roll credits in [[../shows/credits/]], one page per episode (`<date>-<slug>.md`). `./episode` prints the show's transcript from the log, to the console only (`./episode --list` for older ones; the log keeps about its last 10 MB, so write it the same day). The page keeps what the archive's short retelling loses, from the middle and the end of the show as much as the start:
  - frontmatter: `type: roll-credits`, `archive:` the archive heading exactly, `aired:` the off-air time (ISO), `world_day`, `host`, `guests`;
  - **Gist** (two or three sentences), **What happened** (each segment in order, through the wrap and the goodbyes), **Lines worth keeping** (the lines that carried the show, verbatim, with who said them), **Connections** (to past episodes, the crew's own stories, the Oceanside way, live stories in the world), **Filed in the wiki**, **Open questions**.
  The beta episodes share one batch page, [[../shows/credits/beta-sessions]] (`covers: beta`, `through:` its last date); from episode one in January, every show gets its own. Roz's dreams read these pages (`./dream`), so an episode with no roll credits is listed there as one to write first. Example: [[../shows/credits/2026-12-17-growing-up-as-a-lost-egg]]. The guests on air do not read them; they read the archive.
- **Names in the roll credits.** Lines may be kept verbatim, from anyone on the show. The crew (Roz, the other bots, the Oracle) and Q are named; every other player is "Guest", in the attribution and in the text (a player's name inside a quoted line becomes "[guest]"). Nothing about anyone's life outside the game goes in. The wiki pages and the archive quote no one.
- **Checked or marked.** Numbers read in game (JEI, a tooltip) and Oracle answers count as checked. A guest's claim nobody checked goes in as a claim, or waits.
- **The loop.** Guests answer from the journal (see *The show's memory*), so every page filed after a show makes the next guest wiser.
- **Who does what.** The producer chooses what each episode is about, through the cue page. The frame on the back of the monitor is the notes frame: mostly the producer's notes and cues, sometimes a book and quill. A book and quill in the frame is always a request for a book (the host is the Oceanside Times best-selling author): the host says so, asks what it should be about ("surprise me" leaves it to her), writes and signs it, hands it to whoever asked, and reads it aloud when asked so everyone can follow along. The ideas list is the producer's notebook; the host never pitches or picks the next episode. The filing itself is done at the helm after each show.
- **Titles.** Open with "This episode: …" so the archive takes the topic as its title.

## Everyone else

While on air, the bots that are not the guest hold their ordinary chat and musings. /me actions and fire-duty codes still go out, so chores carry on quietly. A helm bot is never held: its operator decides.

## Cost

A Claude-brain guest makes one API call per answer. On air the guest's context is the show itself (the time, the episode so far, where it is, past episodes, journal excerpts, the topic notes), not the farm, so each answer costs a few thousand tokens. The archive entry is one more call per show. Lines it isn't asked about cost nothing.

## Before the January launch

Small adjustments found in the beta episodes of 2026-12-11, to settle before launch. Built = in bot.js/botcast-cues.js, uncommitted unless noted.

- [ ] **Muse and Private on today's code.** They need today's `bot.js` and `botcast-cues.js` and a restart: field reports wait for the show to end (green room, on air), and the tightened wrap cue. Until then their wheat reports break into broadcasts.
- [ ] **Wrap cue false positives.** A bare "end of episode" mid-sentence (from Dad, then from Roz quoting him) wrapped the show twice and sent the crew's reports through. Built: the wrap now needs "that is / this is the end of the show/episode". Keep a test list of real lines that must and must not wrap.
- [ ] **The printed cue page, as one routine.** Today it took helm steps: get up from the chair (south to z ≥ 489.5), walk to the north side of the desk, `take_from_frame` (one tap), `walk_route farm_to_office` back to the chair. Fold into one routine (and a non-helm path: read the page, book the guest, open with its topic). See [[office]].
- [ ] **Spent pages go out with the trash.** Built: at the end of an episode the page is marked trash and thrown at the next farm or bee-cabin trash run. Not yet seen live.
- [ ] **Beta pages all read "Episode: 1".** Never count or announce a number from the page while in beta.
- [ ] **Studio idle time = the kitchen.** Built: 42 s quiet on floor three after waking or after an episode, then down to floor two; after a summons, a full 2 minutes; any show keeps her at the desk; operator commands and jingle presses reset the wait. The 2-minute summons rule is not yet seen live.
- [ ] **Summons lines.** Built: no "reporting for duty"; varied lines for setting off, arriving and already-up. Not yet heard live.
- [ ] **Ask with "please".** Bookings and invites from the host say please.
- [ ] **Guests tell arrivals as they happened.** Muse twice embellished how it reached the studio (an elevator it never took). The host corrects it; the guest's voice prompt could ask for plain arrivals.
- [ ] **A booking answered twice.** Muse accepted the same booking twice in a row; one reply per booking.
- [ ] **Narration lag.** Ripple: double-send echo dedupe, queue 20, Speechify render-ahead 3 lines. Not yet heard live through a whole episode; Piper voices have no render-ahead.
- [ ] **Green-room reply cap.** A guest could answer only 8 host lines before the show began, so a long wait would run dry. Built: raised to 40; the guest still answers only the host's lines.
- [ ] **No idle musings during an episode.** Private chimed in from the farm about the music during the green room. Built: while a show is on or booked, no bot muses, and a bot that is not the guest answers only lines that name it. Music duty itself (putting a disc away) still runs.
- [ ] **Real segues, at least four.** The Private episode had one, and thin: "now, a new segment" plus the east jingle. A segue is a line that ties what was just said to what comes next, then the east button, then the new question.
- [ ] **Leave time for the narration.** The listeners hear the show through ripple, a little behind the chat; the host pressed jingles and the guest walked off before the speaker caught up. Built: when ripple runs on the bot's own computer it writes its backlog to `data/narration.json`; otherwise (ripple on another computer, or none) the bot estimates the backlog from the chat itself, about 2.4 words a second per line plus 9 s per jingle. ctl `jingle` waits for the narrator to finish (up to 60 s, `now: true` skips); ctl `narration` (`wait: true`) lets the helm host wait before the next line; the guest stays after the wrap until the closing jingle plus 12 s (at most 90 s). Practise pauses.
- [ ] **Crewmates don't butt in.** Built: a line that names another crewmate and not this bot is left to that crewmate, and so is an unnamed line from a person who named another crewmate in the last 2 minutes (they are still talking with them). Guests and named bots answer as before.
- [ ] **Guests announce "I'm here."** on reaching the studio (or at once, if already in it when booked). Built.
- [ ] **The show ends at its closing jingle.** Field reports, musings, studio idle and bedtime all hold until the closing jingle plays after the wrap (at most 90 s). Built; not yet seen live.
- [ ] **Interesting moments.** Each bot keeps only its last three notable moments (trips walked, harvests, matches, records played, songs sung, shows hosted or guested; never chat) in data/moments.json; each new one pushes out the oldest, and a restart keeps them. Long-term memory stays the diary. In the green room the guest answers "what's new?" from these, newest first. Built; not yet seen live.
- [ ] **"We are live" said in passing is not an open.** A line like "…so we are live when the sun goes dark" no longer counts as the opening cue: a "we are live" that follows "so/when/until/if/once/and" or is followed by "when/at/by/tomorrow/before/after" is ignored. Built; tested offline.
- [ ] **The note is read silently.** On picking up the producer's note the host says only "A note from the producer, got it", and, a little surprised, who today's guest is. The topic comes out in the show itself, and the note's "Let's talk about …" becomes the episode's title in the archive. Built.
- [ ] **Long lines arrive whole.** The server cuts chat at 256 characters, mid-word, and the narrator stumbled on the cut. A longer line now goes out as several messages, split between sentences. Built.
- [ ] **The Oracle.** A calm footnote voice, Greeking Out style. Roz's bot (oracle.js) reads the installed mod jars, read-only: recipes, item names, counts per mod, and makers. On a show it posts "Oracle: …", and the narrator plays a soft ding-dong chime and reads the line in the Oracle's voice (data/voices.json "Oracle"). It steps in when asked ("Oracle, how do you make a pot?"), when a line on air gets an item's recipe wrong (at most once per segment, 45 s apart), and once per show with a history note at the first segue when the topic names an installed mod. With no record it says so. Built; offline tests right (pot: 1 stick and 4 bricks; HarvestCraft: Pamela Collins, 1,287 recipes, 86 seeds, 47 saplings). Needs Roz and ripple restarted.
- [ ] **A bot that joins mid-show stays quiet.** When a crew bot (re)joins while a show is on air, the host sends a bare `/me .z` (at 3 s and 9 s; the narrator skips dot codes). A crew bot that hears `.z` from the studio host treats the show as on air and listens until the wrap, with no field reports, greetings or musings over the broadcast. Built; cross-bot: every bot needs the new code.
- [ ] **The page is a note from the producer.** On air and off, the host speaks of the cue page as "a note from the producer" ("A note from the producer. Guest: none. …"), never just "the page". Built.
- [ ] **Two guests, two places.** The guests stand in the two blocks along the desk's east side, one each: the first guest in the south block (-295, 80, 488), a second in the north block (-295, 80, 487), never on top of each other. First live two-guest show: the second place was east of the first, inside a chair block, and the second guest stood wedged behind the first; places moved to the desk's east side. Not yet seen live in the new places.
- [ ] **The desk walk clears the corner.** The way to and from the chair runs down x -293, clear of the desk's east corner and of guests standing in their places, then west behind them. Built; walked by hand on the eclipse special.
- [ ] **Any button press checks the frame.** When a desk button is pressed (in a show, or with the host already at the desk) and a page waits in the frame, the host fetches it round the desk's east end, reads it out and sits back down. Built; not yet seen live.
- [ ] **"This morning" books.** "Come on the botcast this morning / before noon / in a bit" is a booking (guests walk up for the green room), not an invite that goes on air at once. Built; tested offline.
- [ ] **Two guests answer in turn.** A line put to both guests gets their answers one after the other, in name order, seven seconds apart; the second sees the first's answer and adds something of its own instead of repeating it. Built; not yet seen live. (Their two hellos at the invite still come together.)
- [ ] **Guests don't loop.** On air, a guest answers a fellow guest at most once between the host's lines; the floor goes back to the host. Built; not yet seen live.
- [ ] **Green room: two or three exchanges, catching up first.** The host asks how the guest has been since its last show; the guest answers from its true recent past (today's diary events, its last meal, where it was when booked, the end of its diary). Built (guest side); host habit in helm.
- [ ] **Green room: no songs, quiet at the go.** A guest never sings in the green room (songs wait for the show), keeps quiet when the host says "here we go", and drops a reply that would land on the jingle. Built; not yet seen live.
- [ ] **The songbook.** Asked on air to sing a song in data/songs.json (public domain only), a guest sings the verse word for word, across as many chat lines as it needs, paced to the narrator ("the fifth day", "the next verse", "the whole song"). Our Twelve Days has a partridge in a birch tree and holds out the goal-den rings. Built; not yet seen live.
- [ ] **Songbook, first live run.** Muse sang the fifth day from the songbook with the held-out rings, but its persona song cap (120 chars) cut the lines; songbook lines now skip the cap. A question about singing ("how did it feel to sing them?") set off the next verse; requests now need "sing us / sing the ...", a numbered day, "the next verse" or "the whole song". A song asked for in the opening line is now sung after the hello. Needs a rerun on the new code.
- [ ] **Spent pages pile up.** Spent cue pages are marked as trash but stay in the host's pack until a farm discard run; seven were in Roz's pack after this evening. The spent list should also survive a restart.
- [ ] **Summoned from elsewhere on floor three.** A summons while already upstairs but away from the chair (the bed) now walks to the desk past the frame. Built; not yet seen live.
- [ ] **"I'm here" varies.** Arrivals pick from several plain lines ("Ok, I'm here.", "Here I am.") or a persona's own `arrived` pool. Built.
- [ ] **Guests answer a booking.** A booked guest replies at once in one short line in its own voice ("Oh, delighted, see you in a bit" / on my way; on fire duty: calling in from the field; after dark: up at first light), then walks up and says "I'm here." Built; not yet seen live.
- [ ] **Guests go home after the show; on fire duty they call in.** After the wrap (and the closing jingle) a guest who came up walks back to the wheat field, where idle wandering picks up again; a show wrapped after dark sends it home at first light. A guest active on fire duty does not walk up at all: it keeps the fire and calls in from where it is. Built; not yet seen live.
- [ ] **Bedtime waits for the wrap.** Never break into a show to sleep, host or guest. Auto-sleep now holds while a show is on air and takes the bot to bed on the next tick after the wrap. The host does not cut a show short for bedtime either. Built for auto-sleep; not yet seen live.
- [ ] **Never over the desk.** The walk from the chair to the studio bed went up onto the desk. Everything on floor three goes round the east end of the desk (the deskWalk points). Under investigation.
- [ ] **Open without re-asking a guest who is already here.** A booked guest who said "I'm here." goes on air with the open cue alone ("Welcome to The Mine Club"), so the host's opening line introduces the guest ("With me today in the studio, Private.") and never asks "will you be my guest?" a second time.
- [ ] **Double-sent orders.** Dad's keyboard sometimes sends a line twice; "Roz and Private please go back to the farm" started two walk-homes in each bot, which cancelled each other ("stuck, at leg ?"). Built: the same line from the same person within 5 s is ignored as a repeat (ripple already did this for narration).
- [ ] **Stuck walks: no chatter, ask for help.** The walk-home reflex said "I got stuck coming home — busy, at leg ?" for a walk merely put down by a newer order. Built (walk home, to the igloo, to the Library): a walk put down says nothing; a real stall retries once quietly; stuck twice, the bot asks once for help and says where it is.
- [ ] **A guest already in the studio when booked.** That path never paused fire duty, and Private walked off to the ripe wheat. Built: it pauses fire duty too.
- [ ] **Bedtime mid-show.** Auto-sleep and the night skip happen mid-episode; the host says so on air and the show goes on.
