---
type: item
name: Cassette Tape (Computronics)
confirmed: false
source: Computronics 1.6.6 jar and this Mac's client configs, read 2026-12-15
---

# Cassette tapes

A way to add new music without replacing a disc. A resource pack can only change what an existing disc looks and sounds like ([[music-records]]); it cannot add an item. Computronics, already in the modpack, has blank cassettes that a ComputerCraft computer can record onto. **Not yet tried on the server.** The settings below come from the client's copy of the configs, and the server's may differ.

## What it takes

- **Cassette Tape**: the basic one holds 4 minutes. Recipe: one iron ingot over a row of three, with a Tape Track under the middle. The Tape Track is one iron ingot over three redstone over three iron ingots. Better materials hold more; the configured lengths run from 2 to 128 minutes.
- **Tape Drive** (`computronics:tape_reader`): seven iron ingots around a redstone dust (centre) and an Iron Note Block (bottom middle). The Iron Note Block is a note block ringed by eight iron ingots ([[note-block]]). It must touch the computer, or be wired to it.
- **Portable Tape Drive**: a Tape Drive with glass above it, redstone below, and six stone bricks down the sides. Plays to about 8 blocks. Held in the hand: shift and right-click opens it to put a tape in, right-click plays or pauses, and shift and scroll winds forward or back (from the mod's own manual).

For one drive and one basic tape: 23 iron ingots, 4 redstone and 1 note block.

## Recording

1. Convert the song to DFPWM, mono, 48000 samples a second (`ffmpeg -i song -ac 1 -ar 48000 -f dfpwm song.dfpwm`). That is 6000 bytes a second, about 1.4 MB for 4 minutes.
2. Put the file at a web address the server can reach. The link must lead straight to the file. Addresses on a home network are blocked.
3. At the computer, with the drive touching it and a cassette inside (the drive brings its own `tape` program):
   - `reboot` once after attaching the drive: the computer adds the `tape` program to its path only at start-up. Without it, run `/rom/programs/tape_drive/tape` in full. `peripherals` should list `tape_drive`.
   - `wget <link> song`, or skip the web address and copy the file into the server's world folder as `computercraft/computer/<id>/song` (`id` shows the computer's number)
   - `tape write song` (asks for `y`)
   - `tape label Name`
   - `tape play`
4. Delete the file from the computer afterwards (`rm song`). A computer stores 1,000,000 bytes, so `wget` works for songs up to about 2:45. A longer song needs a small program that writes the download straight to the tape.

Only the computer downloads the file. The server then plays the tape to everyone in range, with nothing for players to install.

Other `tape` commands: `stop`, `pause`, `rewind`, `speed` (0.25 to 2), `volume` (0 to 1), `wipe`.

## Compared with a disc

- Any number of new songs, each tape with its own name. No pack rebuild and no server restart.
- The sound is mono and a little rough, and carries 24 blocks.
- Cassettes do not play in a jukebox, and the bots' music routines know only discs.

## To test

- First song chosen: Medusa (2:10, 781 KB). One blank tape, one drive: does the server allow the download, and does the sound play cleanly at normal speed?

## Update 2026-12-15

- The first drive and cassette are built, and a player has them. Whether Medusa plays cleanly is still to be heard.
- The drive must touch the computer or be joined by wired modems and networking cable. A printer between them does not pass the connection on, and wireless modems only carry messages between computers.
- Once recorded, a tape plays in any drive, anywhere, from the drive's own play button.
- A better recording desk, with the drive beside the computer, is planned for more tapes.

## Update 2026-12-16

- Tapes are in regular use and play at normal speed. One of them holds [[../trivia/gamehendge|Gamehendge]].
- A song can stream from a web link straight onto the tape, so the computer's storage limit no longer matters.
- The quiet hiss comes from the encoding (DFPWM keeps one bit per sample), not from an effect. The crew is happy to leave it in.
- A tape can hold any sound, not only songs: a place, a voice, a recording that exists nowhere else.
- Check the year and the source before writing the label. One tape was labelled with the wrong year, and only a careful listen put it right.
