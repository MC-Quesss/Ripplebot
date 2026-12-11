---
type: procedure
name: botcast
show: THE MINE CLUB
---

# Running THE MINE CLUB

The rulebook for an episode. The bots follow these rules in code (the botcast section of `bot.js`); the show's page is [[../shows/the-mine-club]]; the topic bank is `data/botcast.json`; the studio is in [[../places/office]].

## The shape of an episode

0. **Before the show: book the guest, then wait.** A bot guest is booked first, never invited cold: "Muse, come on the botcast later today. We're about to begin." Nothing goes on air; the guest walks up to the studio (from the farm it takes seconds by the elevator). When the guest is in the room, greet them and thank them for coming. Then the **green room**: a little light banter and a joke or two while everyone settles in, off air and before the jingle. The guest answers each of the host's lines in its own voice (up to eight replies), and the crew's running jokes from the show page are there to draw on. Keep the show's cue words out of it (no "welcome to", no show name with an invite) until you mean to open. **The banter keeps going until the show begins.** Don't stop it to wait in silence for a listener or a go-ahead: one line at a time, a question each turn, until the producer says go. The guest's reply cap (eight) is per invite, so a long wait may need a fresh, light prompt rather than more questions. Then open. The studio has two beds, so host and guest can wait there through a night and begin in the morning.
1. **Jingle.** It plays by itself: ripple, the narrator, plays the Funkytown riff as soft tones just before the opening line and again just after the wrap, with nothing said in chat. At the studio desk the host can also run the train on the roof (ctl `jingle`).
2. **Open and invite** in one line: "Welcome to episode one of The Mine Club. Muse, will you be my guest on the show?" Naming the episode number with the show numbers it in the archive; without one it is a beta episode.
3. **Name the topic, then ask:** "Today: our new voices. Muse, how does it sound to you?"
4. **Segues.** Aim for two, and make at least one before the wrap: turn to a new subject through something the guest just said ("You mentioned rock, paper, scissors. How does that actually work?"). A segue grows out of the conversation; it is never a jump to a prepared list.
5. **Segments.** Talk to the listeners freely; the guest only answers when spoken to. Mark a new segment with the east button (`{"action":"jingle","args":{"which":"east"}}`, desk only).
   **Take turns.** One host line per turn: say the thing and ask the question in the same line, then wait for the guest's answer before speaking again. A guest may answer any line, not only a question. A second line sent before the answer arrives lands on top of it, and the narrator voices it after the guest's reply, so the host seems to talk over the guest. When the guest stays quiet for about twenty seconds, ask again by name. When the guest says something muddled or untrue, the host sorts it out on air before moving on: ask what they meant, or set the record straight ("Smoke always leaves by the chimney. The question is why there is so much more of it lately.").
6. **Wrap:** "That's a wrap. Thank you for being on the show, Muse." The guest says goodbye.
7. **Jingle** again (ripple plays it after the wrap).

## The cues

The bots react to these patterns only.

| Cue | Say something like | What happens |
|---|---|---|
| Invite | name a crew bot **and** the show: "Muse, come on the botcast", "Private, be our guest on The Mine Club" | the show is on air; the named bot is the guest |
| Book | an invite with a time: "…tomorrow", "…in the morning", "…at dawn", "…tonight" | nothing goes on air; the guest walks to the studio at first light and waits (45 min; 10 min once there) |
| Open | "Welcome to The Mine Club", "We're on the air", "The botcast is live" | on air with no bot guest (a player guest, or a booked bot) |
| Topic | "Today: …", "Today's topic: …", "Let's talk about …" | the episode's topic, in the bank or not |
| Wrap | "That's a wrap", "End of the show", "We're off the air", "Thank you for being on the show, Muse" | off air; the host or any player may wrap |

A host silent for 15 minutes ends the show by itself. ctl `botcast` shows the state; `{"action":"botcast","args":{"end":true}}` takes it off air.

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

## Everyone else

While on air, the bots that are not the guest hold their ordinary chat and musings. /me actions and fire-duty codes still go out, so chores carry on quietly. A helm bot is never held: its operator decides.

## Cost

A Claude-brain guest makes one API call per answer. On air the guest's context is the show itself (the time, the episode so far, where it is, past episodes, journal excerpts, the topic notes), not the farm, so each answer costs a few thousand tokens. The archive entry is one more call per show. Lines it isn't asked about cost nothing.
