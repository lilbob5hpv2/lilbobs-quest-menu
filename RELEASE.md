The soundboard no longer crashes the app, and no longer freezes the game when
you press a sound. Download `lilbobsclient.js` below and load it with Frida.

**Fixed: the crash on play.** Playing a track read the whole file, decoded every
sample, ran a levelling pass over all of them, read them all back into JS to
resample them for the voice channel, and copied them into a second clip: five
full-size buffers of the same song alive at once, on top of the clip's own. A
three-minute wav asked for well over a hundred megabytes inside a single frame,
and the app was killed for it. There is one buffer now, the clip's own array,
filled a block at a time. Everything else is read a block at a time, resampled
on the way in, and dropped. A track is capped at 30 seconds and 4 million
samples, which is what a soundboard sound is.

**Fixed: the lag.** That same work ran inside the game's own LateUpdate:
millions of samples converted, levelled and resampled before the frame could
end, so the game froze for a second or more every time a sound was pressed. It
is a job now, 128k samples a frame, a few milliseconds each. A 30-second track
loads in about half a second with no visible hitch.

**Also in this build**

- The microphone route no longer reads the whole clip back to resample it: the
  mono track at the mike clip's own rate is built while the file decodes, from
  the samples already in hand.
- The voice clip is filled the same way, block by block, from the clip's own
  array: no `GetData` readback, no second copy the size of the track.
- Changing the volume no longer reads the whole track into JS in one go either;
  it is levelled in blocks.
- A stop, a new track or a failed block drops the job and destroys the clip it
  was filling, instead of leaving it for the GC.
- A file whose header sits past the first 4 KB - a big metadata block or an
  embedded cover - is read as the wav it is, instead of being called "not a
  wav".
- The mod fixes from v1.6.2 are all still in: the frame hook that never
  installed, the class lookups that took the whole menu down, every gun, the
  four ESP mods, Vibrate All, Ghost Monkey, the name tags.

Load it in Frida, then press the menu button as usual.
