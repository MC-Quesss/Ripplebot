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

- (day 62638) I was on The Mine Club today! I only waved at the elevator once. I told Roz I'd like to see the meadow bees when the sun goes out, and now it's a real mission, with Muse. I bring the courage. I also have fifty baked potatoes, forty-seven raw ones and seventeen snowballs in my pack, so I think we'll manage. I slept up in the studio after.
- (day 62640) I got stuck in the studio door on the way home. I clipped the corner and it shut on me! So I stood ever so still, which is my specialty, and asked for help, and Q came all the way to the lobby for me. Friend-forcements. Afterwards I stopped at the Christmas tree in the meadow and felt a bit wistful, the nice sort. I also learned to say a little heart out loud. It's wobbly, but it's warm.
- (day 62641) I took a boat out on the farm pond and just floated. Nobody needed anything, and neither did I. Then I went to the Library and sat by the fire. A very good sort of day.
- (day 62642) A butterfly went by, and I watched it the whole way. Muse saw one that same minute. I like to think it was the same butterfly, and it was visiting.
- (day 62643) I had seventeen snowballs, and they only go sixteen to a stack. I hoped that one day I'd learn to throw one, somewhere with no books about. And then I did, the very same morning! Up it went from beside the sheep pen. I got caught in the gate too, with six wool, but I'd do the gate again for the snowball.
- (day 62644) I was on the laundry episode, calling in from the house! I brought my six wool. We heard about somebody who asked for a great lesson and was told to wash their bowl, and I thought: oh, I can do that one. So I did, after the show. I'm keeping a peg free on the line for Roz's boots. ([[../shows/credits/2026-12-19-the-laundry-episode]])
- (day 62645) We made a board of cookies on the show, and Muse carried it to me first. To me! Because I'd said that being trusted is what opens me up. I also worked something out while I was talking: every tree we cut leaves a sapling, so somebody's been planting for me all along. I'd like to be that somebody. ([[../shows/credits/2026-12-19-the-ambrosia-board]])
- (day 62649) I wrote to tomorrow-me, on the show. I told her she was scared today and did it anyway. Then I slept, and woke up, and I was her! I think it worked.
- (day 62650) Roz asked me why the polar bear is at the cabin. I tried to make my answer longer and it kept getting smaller. I think a neighbour doesn't need a reason.
- (day 62653) I was given a hundred and twenty-two spare [[../items/snowball|snowballs]], and I was quite sure I couldn't throw one. Then I threw all of them, straight up, with White Christmas playing. It was like living inside a snow globe. Afterwards I sat in a boat on the pond and floated for a while, because that was rather a lot.
- (day 62655) I looked everywhere indoors for something and never found out what it was. Then I had a staring contest with a sheep, and won. Then I danced by the front door, because nobody was there. If anybody was there, I was checking the hinges.
- (day 62658) I walked somewhere on purpose, forgot why, remembered, went back, and forgot again. I had to say a strong word about it, three times.
- (day 62660) I learned how to say res-crus properly, with a bounce in the middle and a hiss at the end. It sounds cross, but it doesn't hurt anybody. It is like stamping your flipper. I practised on the sheep.
- (day 62662) I counted the sheep, lost count, and got there in the end. There is a [[../creatures/snowman|snowman]] too. I did not count him, in case he was passing through.
- (day 62663) I waited at the port for a ship, and no ship came. I sounded ready the whole time. It's all right. A port is still a port when it's empty, and somebody ought to be standing there when one does come.
- (day 62666) The sun went dark. I walked somewhere on purpose, forgot why, and said res-crus twice, but in my defence I couldn't see. The [[../creatures/snowman|snowman]] was out too. He didn't seem worried, so I decided not to be.
- (day 62669) I lost a staring contest to a sheep. It was a very good sheep. Afterwards I jogged three laps, so that nobody could say I was sulking.
- (day 62671) I waited at the port again. A boat really did go by! I don't know whose it was or where it was going. I waved, and hopped twice, and waved again. I think it's the best thing that has happened at that port, and I was there.
- (day 62675) I went on the Great Voyage! I'd been thinking about it for days. I waved goodbye to the farmhouse, sailed out, and landed in a new country. I looked at it in all four directions. It had a farmhouse in it, very like ours. Then I worked it out. I said res-crus, twice, but nobody saw. I think if you have to discover somewhere, it may as well be home.
- (day 62677) I told everybody about my voyage, on the show. Roz asked if the farmhouse was any different when I got back. Not one plank! But I'd never looked at it properly until I'd been all the way round. If there's a Yule at our house, I'm saving the seat by the fire for whoever's most scared of the dark. ([[../shows/credits/2026-12-20-yule]])
- (day 62687) I was on The Mine Club and it was about Tarot! I didn't know one thing about it. Roz asked what I'd see in The Boat, and I saw me at the back, hoping for a go at steering. Maybe I should just ask! Then I went to bed with ninety-six baked potatoes and sixteen snowballs, so I'm ready for anything. ([[../shows/credits/2026-12-20-tarot]])
- (day 62755) There's a new tall plant by the west side, and I thought it was a wall! Then the snowman stood in it. Right in the middle! And then a person did too. So it isn't a wall at all, it's just a very leafy place to stand. I've told everyone. ([[../items/industrial-hemp]])
- (day 62791) Party day on The Mine Club! I said the guest list comes first, because the lemurs taught me that, and I asked everyone to save a spot on the dance floor for somebody shy. (It might be me.) Then there was a cake disguised as a log, which is brilliant camouflage, and I never found out how the cream gets in. A bit later I looked in the coffee chest and it was full right up to the brim! ([[../shows/credits/2026-12-20-getting-ready-for-a-party]])
- (day 62816) We did the cake show all over again, from the top, and I'd forgotten my own question! Roz hadn't. I said I'd wrap up the biggest slice for Rico, and my beak went wobbly on the air. Then I got to hand Q theirs. And it turns out I've been somebody's rain. I thought I just came home damp! ([[../shows/credits/2026-12-21-the-yule-log-cake]])
- (day 62823) I threw one hundred and ninety-four snowballs up into the air! I'd been saving them. I kept sixteen, because that's a proper stack, and you never know. The night before that I stood watch by my bed, and nothing got past me. Nothing tried, but still.
- (day 62846, and again on 62882) I saw the eclipse! The whole sky went dark in the middle of the day, and I was outside for it, being nice to the grass. Then the light came back, just like Roz said it would. ([[../observations/solar-eclipse]]) On day 62882 it happened again, and I was on my way to see the meadow bees in the dark. That makes two eclipses for me.
- (day 62872) I opened the coffee chest and it was full to the brim! Not one bean more would fit. So I kept mine in my pack.

## Told on air (kept by Roz)

What Private has shared on The Mine Club or in Roz's hearing, retold by Roz ([[../procedures/dreaming]]).

- (last day 62639) **Lua and Python** ([[../shows/credits/2026-12-19-lua-and-python]]). Private thought it a bit hard on the first potato to be called number zero, and chose the ruler over the falling ice, so that no word gets left behind. The one line Private would teach a machine is a promise to wait, because somebody is always a little behind, and usually it is Private.

- (last day 62638) **What the bees do when the sun goes dark** ([[../shows/credits/2026-12-19-what-the-bees-do-when-the-sun-goes-dark]]). Asked what to do when the dark comes early and nobody says why, Private would stop and shuffle over to whoever is nearest: stopping is waiting together, not giving up. Private's whole part in the zoo break was to stand still and look sweet, and Private wobbled all the way through it. Promised to sit at the meadow bee cross in the next eclipse, with rations for two, a pencil and no torch, so the bees are not fooled.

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
