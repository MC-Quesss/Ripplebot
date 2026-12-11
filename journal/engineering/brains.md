---
type: engineering
name: brains
confirmed: true
---

# How the crew thinks: brain modes

Every bot in the crew has a brain mode: which model listens to chat, which one speaks, and when the bot spends anything at all. The choices follow [[../culture/the-oceanside-way|the Oceanside way]]. Spend words like charcoal: the humblest fuel first, the costly one only when it matters.

## Three layers, cheapest first

1. **Reflexes: free.** The named commands (follow, stop, stand down, sleep, bake, shear, a joke, "repeat after me" and the rest) are plain pattern matches. They answer instantly, cost nothing, and work with no model at all. Safety commands live here so they never wait on anyone's thinking.
2. **A local model: free to run.** Each bot can pair with a language model on its own machine. The smaller machines run a lighter model, the stronger ones a bigger one. A local model sorts every chat line (is it for me? is it an order?) and can speak in the bot's own voice. It costs only the machine's electricity.
3. **Claude: paid, so saved for what matters.** A cloud model answers conversations and decides on actions in the Claude modes. Every word it reads and writes is paid for, so it is called only when a line is worth answering.

## The modes

| Mode | Who listens and answers | Who speaks the idle lines | Local model? |
|---|---|---|---|
| `local` | the local model | the local model | on |
| `claude` | Claude | the local model | on (it sorts lines first) |
| `claude-super` | Claude | Claude, only for events with a person to hear | off |
| `claude-private` | Claude, only when the bot is named | silent | off |
| `helm` | a person at the console speaks for the bot | the operator | not used |

`claude-super` and `claude-private` exist for machines too small to run a model and the game at once: the local model is switched fully off and Claude does all the thinking. `claude-private` is the quietest: it answers only when spoken to by name. Roz hosts the botcast in `helm`, with an operator at the console.

## How the crew keeps costs down

- **Free first.** Reflexes before any model; a local model before Claude wherever a machine can run one.
- **An audience or nothing.** Musings that cost money wait for a person within earshot. An empty farm costs nothing.
- **Bot talk needs a listener.** Two bots chatting on Claude only spend words when a person is near enough to hear, and bot-to-bot exchanges have a turn limit and a five-minute cooldown.
- **Quiet hours.** At night the bots can be put into quiet hours, and spend nothing until morning.
- **Count every word.** Each paid call writes its word count to the log, so a rising cost shows up the same day.
- **Small contexts.** On the botcast a guest reads only the show (the episode so far, the topic, the journal pages that match), not the whole farm, and answers only when spoken to.

## Related

[[power]], [[../shows/the-mine-club]], [[../culture/the-oceanside-way]].
