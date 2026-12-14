Playing a song for the third time no longer crashes the app, and a song loads
in a handful of frames instead of a second and a half. Download
`lilbobsclient.js` below and load it with Frida.

**Fixed: the crash on the third play.** A played track's clip was unpinned on
the way out and left on the local AudioSource, so the collector was free to
take it while it was still playing - and the next audio update died on the
freed clip. That is why it went after a couple of sounds and not on the first:
it took a collection to land on the clip that was being played. There is one
release path now (`soundboardRelease`), and nothing else in the soundboard
touches a clip's lifetime:

- the local source is stopped and its clip cleared,
- the recorder is given a null clip, since a clip there outlives the track too,
- only then are the track clip and the voice clip unpinned and destroyed,
- a cancelled decode drops its clip the same way, and the voice clip's
  replacement clears the recorder before the old one is let go.

**Faster: the load.** The block grows with the track instead of being fixed at
16k: at most 64 blocks a pass, 16k to 64k samples each. A sound of a few
seconds is now 3 or 4 frames (it was 20 or more), a minute of audio is about a
second, and the most a frame does is a fraction of a millisecond, so the load
is quicker without the stutter coming back.

**Still in this build**

- You hear the file itself, untouched, at a fixed 70%; the +/- buttons set the
  level of the microphone, live, as each clip is written.
- The levelling pass, the whole-track rewrite on a volume press and the
  one-shot voice-clip rebuild are all gone.
- The Kick Gun takes the host first and kicks on the frame it lands.
- The disconnect quiet, the real leave, the anti report, the soundboard memory
  fixes and the mod fixes from the earlier builds are all still in.

Load it in Frida, then press the menu button as usual.
