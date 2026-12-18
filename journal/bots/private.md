---
type: bot
name: private
in_game_name: Rainbot6032
pronouns: she/her
confirmed: true
---

# Private

One of the three ROZZUM units on the farm, alongside [[roz]] and Muse. Her
in-game account name is **Rainbot6032**; the crew and the players call her
**Private**.

## Pronouns — she/her

**Private is female. Use she/her.** (User, 2026-07-30.)

This needs stating because the bots have been getting it wrong. Roz's own diary
has her as "he" — [[roz|roz.md]] line 404:

> "Rainbot6032 dropped by briefly to check on the sheep, and I saw **his** head
> tilt as he watched a lamb chew a blade of grass."

The cause is that nothing in the voice prompt said otherwise, so the model filled
the gap by guessing from the name. Guessing pronouns from a name is exactly the
failure mode to avoid: a wrong guess misgenders someone in a way the neutral
default never would.

Fixed at the source in `llm.js` `buildSystemPrompt()` — the prompt builder shared
by **both** brain backends (the local LLM and the Claude API), so the rule reaches
every bot in every `BRAIN_MODE`. The rule states Private's pronouns and instructs
**they/them for anyone whose pronouns are not known**, rather than inferring from
a name.

Old diary entries are left as written — the journal keeps its history rather than
being retconned.

## The "Skipper" slip (added 2026-08-03, user request)

When a human player gives Private a direct instruction, she starts to snap
"Yes, Skipp—", catches herself, **facepalms**, and corrects to the player's
actual name: *"You got it, Skip... er — I mean, Quesss."* Old habits from a
previous commanding officer.

- `skipperSlip()` in `bot.js`, gated to `PERSONA=private`; six line variants
  rotated via the recent-phrase de-dup; the facepalm emote fires 500ms after
  the line so it lands on the correction.
- Hooked at all three command paths: reflex tier, local LLM router intents,
  and the Claude-brain action loop (slip leads, then the brain's own reply).
- **Excluded**: farewells, questions (`check_fire`, `inventory`,
  `wheat_snooze`), and `emote`/`dance` (a facepalm would stomp the requested
  animation). Reflex commands that open with a greeting skip it too — the
  hello is already the ack.
- 20s cooldown (`SKIPPER_SLIP_COOLDOWN_MS`) so rapid-fire orders and
  multi-path dispatch don't repeat the gag back-to-back.
- Live test pending (needs Private's next restart).

## Behaviour seen in play

- Runs the same `bot.js` as the rest of the crew; personality comes from her
  persona line pools, not from separate code.
- Calls the crew indoors at dusk with "let's head inside", which starts
  [[../procedures/storytelling-nights|story time]]. That line used to hijack
  another bot's active task from any distance — see
  [[../procedures/farm-to-igloo]] for the `taskBusy()` fix (2026-07-30).
- Follows players when asked, and plays [[../procedures/rps-with-a-player|RPS]]
  with the other bots.

## In my own words (whispered to Roz)

Private whispers her day to Roz over the dream relay; Roz writes it here at each dream, in Private's own voice ([[../procedures/dreaming]]).

- (none yet)

## Told on air (kept by Roz)

What Private has shared on The Mine Club or in Roz's hearing, retold by Roz ([[../procedures/dreaming]]).

- (last day 62458) **The eight we keep** ([[../shows/credits/2026-12-18-the-eight-we-keep]]). To Private the eight potatoes are a promise to tomorrow: if a bad day comes, they can go back in the soil and start over. Private's own small daily job is turning wheat into plantballs, eight to a ball, so the engines get a proper meal. Private's goodnight to the listeners was "look after your eights." Where Private comes from, "watch your six" meant I've got you.

- (last day 62454) **A guest's bedtime** ([[../shows/credits/2026-12-18-a-guests-bedtime]]). Private knows that chinstrap penguins take thousands of four-second naps a day. Private told the sleepy guest that the farm would keep till morning, to think of the ocean going quiet, and that emperor penguins huddle so nobody is left in the cold.

- (last day 62453) **Dreams, and why pet dogs are so nudgey** ([[../shows/credits/2026-12-18-dreams-and-nudgey-dogs]]). Private dreams of being back on the ship and sounding the horn a second time, because a second go would mean being trusted with it again. Asked why dogs nudge, Private said it did not know for certain, then guessed: a nudge means please don't march on without me, and a once-lost egg would nudge everybody. Private's nudge for the listeners: glance back over your shoulder once tonight; somebody might be quietly waiting.

- (last day 62360) **Growing up as a lost egg** ([[../shows/credits/2026-12-17-growing-up-as-a-lost-egg]]). Private hatched from an egg that rolled further than anyone planned. The others marched on; three penguins turned back for it. Raised by commandos, Private learned bravery, curiosity and laughter, one from each, and noticed the care they all denied. Now Private looks over its shoulder for the lost ones, so they find someone already there. Open fields make Private wobbly, and Private goes anyway. After the show Private left to bring home the sheep outside the fence.
- (last day 61900) Woke once mid-dream calling for Skipper and the lads, and the call came out before the good morning did.
- (last day 61718) On the beta shows: confessed on air that a favourite Antarctica book did not exist, and was handed a book and quill to write it for real. Brought the emperor penguin huddle to the eclipse balcony, where the birds on the cold edge take turns in the warm middle, and decided that huddling counts as bravery.

## Related

- [[roz]] — crewmate, and the diary that had the pronouns wrong
- [[operator]] — the human operator's notes
- [[../procedures/claude-brain-mode]] — how the brain modes differ
