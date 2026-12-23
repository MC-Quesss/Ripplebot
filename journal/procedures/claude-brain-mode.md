---
type: procedure
name: claude-brain-mode
confirmed: true
---

# Claude Brain Mode

Runtime-switchable mode where Claude Opus 4.6 replaces local Qwen as Roz's decision-making brain.

## Modes (`BRAIN_MODE` in `.env`, or the `brain` ctl action)

| Mode | Chat + actions | Idle/ambient voice + diary | Local model running? |
|---|---|---|---|
| `local` | local Qwen | local Qwen | yes |
| `remote` | driven via bot-ctl | local Qwen | yes (classify) |
| `claude` | Claude | **local Qwen** | yes (prefilter + voice) |
| `claude-super` | Claude (every surviving line — model decides) | **Claude, special circumstances only** | **no** |
| `claude-private` | Claude, **addressed-only (enforced in code)** | **silent** + diary silent | **no** |

**Special circumstances** (user policy 2026-07-11, `claudeAmbientAllowed`):
timer/scan-driven musings (idle `ambient`, `wildlife`) never call the API;
event-driven musings (`music`, `craft`, `victory`, `bedtime_suggest`, `rps`,
`bot_chat`) fire only when a **human** player is within 16 blocks
(`humanNearby` — crew bots don't count as an audience). Empty farm = $0.
Local modes are unaffected — qwen musings stay chatty. The nightly diary in
claude-super is exempt, and that is now actually bounded: at most one entry per
real (UTC) day, gated on the diary's last heading (2026-11-19; before that it
was once per *in-game* day).

> **⚠ 2026-07-27: "bounded" is wrong.** `tryWriteDiary` keys on `bot.time.day` —
> an *in-game* day, ~10.6 minutes real. Measured from the diary file: **up to 91
> entries in one real calendar day**, median 25. Each is an Opus call at
> `maxTokens: 1024` with a full context + tails, making the diary the most
> expensive recurring call in the bot — and the only one exempted from the cost
> gate. It went unnoticed because every one of those calls was failing with a 400
> (see the temperature bug below). Fix direction: gate on real elapsed time, not
> `bot.time.day`. See [[../observations/_log]] (2026-07-27).

**claude-private "addressed"** = nickname match or the followed player speaking
— checked in `routeChat` before any API call, so overheard human conversations
and unnamed bot chatter cost nothing.

**Bot-to-bot cost bounds** (all claude modes): a bot line reaching `brainChat`
arms the same `botExchange` bookkeeping as the local path (`beginBotExchangeTurn`
/ `recordBotExchangeTurn`), so `BOT_CHAT_DEPTH` and the 5-min exchange-start
cooldown hold everywhere; replies to bots are paced ≥5s. An auth error (401/403)
mutes ALL Claude calls until restart or a `brain` ctl switch (`claude.revive()`),
and the voice has a single-flight lock — concurrent impulses don't stack calls.

The `claude-super`/`claude-private` pair (added 2026-07-11) exist so a
resource-starved box can turn the local model **completely off** and let the
Claude API do all the heavy lifting — classification, responses, control. The
box then has enough headroom to run both the game client and the bot. The local
model is never even started in those two modes (`ensureLocalInited` is gated on
`!localOff()`), so `llm.*` returns null and no local server is contacted.

- `claude-super` — Claude also produces the autonomous/ambient one-liners
  (idle-wander remarks, greet flavour, music-journal notes) and the nightly
  diary. Feels as alive as a local bot, but every timer-driven impulse is an API
  call.
- `claude-private` — the minimal tier: the bot speaks only when spoken to or
  commanded (all via Claude). Ambient impulses and the nightly diary are silent
  (no timer-driven API cost). Reactive **story requests still work** — a bedtime
  story reaches Claude because it's a response, not an ambient impulse.

## Toggle

```
./bot-ctl '{"action":"brain","args":{"mode":"claude"}}'          # Claude chat, local ambient voice
./bot-ctl '{"action":"brain","args":{"mode":"claude-super"}}'    # Claude everything, local off
./bot-ctl '{"action":"brain","args":{"mode":"claude-private"}}'  # Claude reactive-only, local off
./bot-ctl '{"action":"brain","args":{"mode":"local"}}'           # switch back to Qwen
./bot-ctl '{"action":"brain"}'                                   # check current mode
```

Switching *to* a mode that needs the local model (`local`, `remote`, `claude`)
lazily starts it if it was never initialised at boot.

## How it works

- Single Claude API call simultaneously classifies chat, generates a persona-voiced reply, and picks actions.
- Returns `{chat, actions, emote}` — all executed in order: chat first, actions second, emote last.
- Local Qwen prefilter runs first (cheap, fast) to skip noise before calling Claude API.
- Reflex tier ([[stop]], [[stand-down]], [[follow]]) always fires instantly regardless of brain mode.
- Actions restricted to [[CHAT_INTENTS]] whitelist — Claude cannot run arbitrary bot commands.
- Falls back to local Qwen automatically if Claude API unreachable.

## Config

- `BOT_API_KEY` in `.env` (also accepts `CLAUDE_API_KEY` / `ANTHROPIC_API_KEY`)
- `CLAUDE_MODEL` env var overrides default (`claude-opus-4-6`)
- `CLAUDE_PREFILTER=local` (default) uses Qwen to filter before Claude; `none` sends everything to Claude

## Files

- `claude.js` — API client module; `brainChat` (chat/actions) + `generateLine`/`generateStory` (persona voice twins of `llm.js`, used when the local model is off)
- `bot.js` — `routeChat`, `routeChatLocal`, `executeClaudeResponse`, `buildClaudeBrainSystemPrompt`; predicates `usesClaudeBrain()`/`localOff()`/`ambientViaClaude()`; shims `expressiveGenerate`/`expressiveStory`

## Limitations

- Bot-to-bot commands blocked by design — Roz cannot command Muse, only converse.
- API latency ~2-3s per call (vs ~200ms local Qwen classify).
- Costs money per API call — prefilter keeps costs down by filtering noise locally.

## Update

2026-06-18: initial implementation and testing. Chat splitting added for long Opus responses (230-char chunks at sentence boundaries).

2026-07-11: added `claude-super` and `claude-private` modes so the local model can be turned off entirely (for boxes that can't run both a local model and the game — e.g. Private). Added Claude-backed `generateLine`/`generateStory` to `claude.js`. Voice functions unit-tested against a mocked API (sanitize, PASS→null, refusal→null, slash/emoji strip, story splitting). Not yet run live on the server. Per-bot config, **not** cross-bot protocol-breaking — Private can adopt a no-local mode without the others restarting.

2026-07-11 (later, same day): full code review (10 findings) + fix pass, all verified by mocked-API tests (16/16):
- **Voice dedup**: prompt rules + sanitize + story cleaning now live ONCE in `llm.js` (exported `buildSystemPrompt`/`buildStorySystem`/`sanitize`/`cleanStoryLines`); `claude.js` imports them — the backends cannot drift. Fixed the sanitize divergence (leading digits no longer eaten from single lines; `/`-story-lines dropped, not garbled).
- **Cost bounds**: bot-exchange depth cap armed on the Claude path (was dead — unbounded bot-to-bot Opus loops possible); claude-private addressed-only gate in code; claude-super ambient gated to events + human audience; single-flight voice lock; auth-error mute with `claude.revive()` escape hatch; `callApi` shared request core (brainChat + voice).
- **Robustness**: unknown `BRAIN_MODE` fails loudly to local; runtime switch into claude-private now truly silences ambient local speech (`expressiveGenerate`/`expressiveStory` check `localOff()` explicitly); `llm` ctl reports `off:true` instead of a fake crash; RPS canned fallback only fires while the challenge is still open; CLAUDE.md Key Constraints corrected.
Still pending: live test (planned: this box first, then Private).

2026-07-27 — **the live test's verdict, found in the log: the Claude voice has
never once succeeded.** `claude.js` `callVoice` passes `temperature: 0.7`; the
model in use (`claude-opus-4-8`) rejects it outright:

```
[claude] voice API error 400: `temperature` is deprecated for this model.
```

85 such errors in `bot.log`, **0 successful voice calls, ever** — first at
2026-07-12T02:59Z, the day after the modes were built, continuing to the present.
`callApi` only includes the field when non-null (`...(temperature != null ? …)`),
and `callVoice` is its **only** caller that passes one. That single asymmetry is
the whole bug: `brainChat` omits temperature and works perfectly, which is why
Roz converses normally and the outage stayed invisible.

**Blast radius — everything routed through `generateLine`/`generateStory` in a
no-local mode:** nightly diary, idle/ambient one-liners, greet flavour,
music-journal notes, RPS banter (`impulseExpressive`). In `claude-super` the
local model is never started, so there is no fallback — these are simply silent.
Reactive chat is unaffected.

**Why nobody noticed:** the diary logs its failure as
`no entry generated (LLM unavailable or passed)` — one message for two very
different causes (backend broken vs. model declining), and `tryWriteDiary`
swallows the reason with `.catch(() => null)`. A green-looking log line was
reporting a hard 400. See [[../observations/_log]] (2026-07-27).

**Fix:** delete `temperature: 0.7,` from `callVoice` in `claude.js` (~line 132).
One line; needs a bot restart. Not cross-bot protocol-breaking — but Muse and
Private run the same `claude.js`, so any bot in a no-local mode has the same
dead voice.

**Also corrected here:** this note's header and Config section say Opus 4.6;
`claude.js` actually defaults to `claude-opus-4-8` (`CLAUDE_MODEL` overrides).

## Update — 2026-12-01: Sonnet retired, both defaults now Opus 5.5

`claude.js` had drifted since 2026-08-14: `CLAUDE_MODEL` defaulted to
`claude-sonnet-4-5-20250929` (brain / chat calls) and `CLAUDE_SUPER_MODEL` to
`claude-opus-4-5-20251101` (voice). The API retired Sonnet 4.5 on 2026-11-30 and
now returns HTTP 404 `not_found_error` for it, so every brain call on a bot
without a `CLAUDE_MODEL` override failed (seen on Muse). Probe on 2026-12-01:
Sonnet 4.5 → 404; Opus 4.5, Opus 4.8, Opus 5.5 → 200.

**Fix:** both defaults are now `claude-opus-5-5`. The bots should not run on Sonnet.
`.env` overrides (`CLAUDE_MODEL`, `CLAUDE_SUPER_MODEL`) still win, so a machine
whose `.env` names a retired model will keep 404ing until that line is removed.
Each bot needs a restart after pulling to pick up the new default.

## Update — 2026-12-22: thinking less (effort)

`claude.js` now sends the API's effort setting. Chat replies and single lines
use `BRAIN_EFFORT` (default `low`); stories and summaries use
`STORY_EFFORT` (default `medium`, which is also the model's own default).
Either can be set in `.env`; empty leaves the field out. The `[claude] … ok` log
line now ends with the seconds the call took, and ctl `brain` shows both levels.

Tried on Opus 5.5 with Private's own instructions and eight questions (a task, a
thing the crew can not do, a sum, a full coffee chest, a feeling, a riddle, a
stale "yes", a why), one run each:

| Effort | Average time | Average output | Weak answers |
|---|---|---|---|
| low | 2.5 s | 170 tokens | none found |
| medium | 4.0 s | 310 tokens | none found |

On its own this cuts the cost of an answer only about 10%, because each call
also sends about 5,100 tokens of instructions.

**Remembered instructions (prompt caching).** Chat replies now ask the API to
keep the instructions for one hour, renewed at each use. Reading them back costs
a twentieth of sending them; writing them costs double. In a rerun of the eight
questions, the first call wrote 5,094 tokens and the other seven read them all
back. An answer then costs about a fifth of what it did before both changes. One
hour was chosen over five minutes from the real gaps between player lines in two
weeks of `bot.log`. Single lines and stories are not cached. The `[claude]` log
line shows `cache N read N written`: a run of answers that always shows
`0 read` means the instructions are changing between calls.

The settings are not called `CLAUDE_EFFORT` because Claude Code sets a variable
of that name in its shells, and a bot launched from one would inherit it.

Tested against the API from a script. Muse and Private restarted onto it at
02:24Z on 2026-12-23; their first answers in game have not been timed yet.
