The soundboard no longer lags the game when you play a sound, the Volume
buttons set the level everyone else hears, what plays in your own ears is the
file itself at a quieter level, and the Kick Gun takes the host before it
kicks. Download `lilbobsclient.js` below and load it with Frida.

**Fixed: the lag on play.** The track was decoded, then read back and rewritten
in a levelling pass, then resampled, in 128k-sample blocks: every frame of a
load did half a megabyte of native reads, a 128k-sample JS loop and a write,
which is a visible stutter for the length of it. The levelling pass is gone (the
clip now holds the file's own samples), the block is a quarter of what it was,
and a level change no longer rewrites the whole track on the button press - the
microphone route scales each clip as it copies it instead.

**Changed: what you hear, and what everyone else hears.**

- The local monitor plays the file itself, untouched, at a fixed 70%: no
  levelling up of a quiet recording into your ears, and the +/- buttons never
  drive it.
- Volume + / Volume - set the level of the **microphone**, which is what the
  other players receive. It is applied as the track is written into the mic
  clip, so a change is heard on the next write instead of on the next track.
- The microphone route now comes first when it is on, because that is the route
  the level can be changed on live; the voice channel is the fallback, and its
  clip is built once per track (a change there lands on the next one).
- The voice-channel clip is taken from the block-by-block build the decode
  already made, instead of the whole track being read back and resampled in one
  call on every play, which was a freeze of its own.

**Fixed: the Kick Gun.** It asked for the host and for the kick in the same
frame, and PUN refuses a kick from a client that is not already the master - so
in every lobby the user did not host, nothing happened. One pull now names the
player, and the kick goes out on the frame the host lands (or the game mode's
kick RPC on a build that carries one), with a message that says what happened.
Crash All still tries each player once, now with the same ownership check.

**Also in this build**

- The mic clip is written once per clip length, and the level is one multiply
  per write over that clip, not a pass over the track.
- The disconnect quiet from v1.6.6, the real leave and the anti report from
  v1.6.5, the soundboard memory fixes from v1.6.4 and the mod fixes from
  v1.6.2 are all still in.

Load it in Frida, then press the menu button as usual.
