**v1.11.71 - server bots are sent with the game's own Photon instantiate.**

`Spawn Bot` in a room now sends the game's own networked spawn:

```csharp
// VRRigCache.InstantiateNetworkObject - the call GT makes for its own player
NetworkSystem.Instance.NetInstantiate(prefab, pos, rot, false, 0, {r, g, b});
// prefab = PhotonPrefabPool entry "Player Network Controller"
```

and from here that is `PhotonNetwork.Instantiate("Player Network Controller", pos,
identityQuaternion, 0, floatArray([r, g, b]))` - the same prefab pool, the same
instantiation data (three boxed colour floats, which `VRRigSerializer` reads as
`instantiationData[0..2]`). That instantiate event is broadcast by Photon, so
every other client builds the rig object too: it is the one server-sided spawn
a single client has.

Outside a room there is nothing to send to, so `Spawn Bot` keeps the local copy
of your gorilla and says so in the notification. `Clear Bots` destroys server
bots through `PhotonNetwork.Destroy` and local ones through `Object.Destroy`.
`Bots Info` reports the two counts and whether you are in a room.

What this cannot be - and the reason the local bot exists at all - is an extra
*actor* in the room's player list: that list is held by Photon's server, so the
instantiate is owned by your actor. GT binds one rig per player, so the room may
render this as your own rig being re-bound by the new serializer rather than as
a second gorilla; the log lines `[Lilbobs] bot: server instantiate sent` and any
`bot server` error name what happened.


**v1.11.70 - Bots: what Photon allows from inside this script, and what it does not.**

Server-sided photon bots cannot be made from a Frida script in the game's own
process, and this is the whole reason:

- Photon's room player list lives on the server. A client cannot add an actor
  to it: `PhotonNetwork.RaiseEvent` is stamped with the sender's own actor
  number by the server, and the join/leave events (255/254) are the server's.
- Gorilla Tag's own rig serializer drops a rig that is not owned by a player in
  the room: `VRRigSerializer.OnSpawnSetupCheck` asks
  `NetworkSystem.GetPlayer(senderID)`, and `NetworkSystemPUN.GetPlayer` answers
  null when that actor is not in `PhotonNetwork.CurrentRoom.Players`.
- A second connection on the same account is refused: Photon keys a player by
  its user id (and the game's Photon auth - PlayFab ticket + single-use
  Mothership nonce - is account-bound anyway).

Every working "photon bot" engine is a separate program fronting one Steam
account per bot (Steam -> Mothership -> PlayFab -> Photon), then joins the room
and sends PUN Instantiate (event 202) for the "Player Network Controller"
prefab plus rig serialization. That is not something one connection can do.

So what this build adds is a **local bot** (with a real gorilla rig, not a
placeholder):

- **Spawn Bot** (Fun): copies your own rig - current pose frozen - and places
  it 1.2 m in front of you. The copy's PhotonViews are destroyed (the same view
  ids as your rig would otherwise be registered twice) and every script on it
  is switched off (it has no network player behind it to read).
- **Bots Follow**: the bots walk behind you (1.2 m apart) as you move.
- **Clear Bots**: removes every bot.
- **Bots Info**: how many bots exist, and what they are.

Local only: you see the bits, the room does not. The log line is
`[Lilbobs] bot: spawned (local only), N bot(s), at x, y, z`.


**v1.11.69 - the check that guarded the destroy could itself fail open.**
Double-checking v1.11.68 found the last place a clip can still be freed while
something points at it: the guard asks the local source for `get_clip` and the
recorder for `get_AudioClip`, and if either getter **throws** it recorded
`null` - which read as "nothing is holding this clip, safe to destroy". A build
that renames the property, or a source caught mid-destruction, would therefore
free a clip still attached to it: the exact native crash the guard exists to
prevent, through the guard itself.

Now a getter that fails marks the source **unknown**, and an unknown source
blocks the free: the clip waits and is re-checked. Only a source that answered,
and answered with a different clip, lets one go. A clip still blocked after
thirty seconds is unpinned rather than destroyed, so nothing leaks.

Clean elsewhere in the read: the window handover path, the recorder hand-back,
the loop replay, and the stop path all order their detach-then-free the same
way, and every clip they touch is read off the object holding it.


**v1.11.68 - the park was on a timer, and a timer is not proof.** Double-checking
v1.11.67 found the park's own hole: it destroyed a parked clip three seconds
after the window boundary, and three seconds is a guess. The recorder keeps the
voice clip it was handed until the **next window's clip arrives**, and the local
source keeps the track clip until it is replaced - so a handover that took longer
than three seconds (a slow decode, a seek landing badly, a frame hitch) would
have destroyed a clip still attached to one of them. That is the same native
crash the park exists to prevent, just with a longer fuse.

The flush now checks first: a parked clip that is still the local source's clip,
or still the recorder's clip, is **held and re-checked a second later** instead
of destroyed. Only a clip nothing points at is freed. And a clip still held
after half a minute is let go unpinned rather than destroyed, so a stale
reference cannot leak a whole window for the rest of the session.

Every other number in that path is read, not assumed: the clips come from
`get_clip` and `get_AudioClip` on the objects that own them.


**v1.11.67 - the random crash is a clip destroyed under a reader.** v1.11.66
freed a finished window by destroying its clip immediately, on the frame the
window ended. Two things are wrong with that at a window boundary:

1. **Photon Voice reads the clip on its own thread.** Destroying it in the same
   frame the handover happens is a native use-after-free in the encoder - no
   JavaScript exception, nothing catchable, just a crash at a moment that looks
   random. That is what "randomly crash" is.
2. **The local monitor was stopped and detached** as part of freeing the window,
   which is also wrong at a boundary: the next window is what should be playing.

The fix is a deferred free. At a window boundary the finished window's clips are
**parked**, not destroyed: they are unpinned and destroyed three seconds later
from the frame loop, when nothing can still be reading them. A stop, a new track
and a failed load still free everything immediately - the reader is gone by
then. At most two windows of memory exist at any moment.


**v1.11.66 - the crash a minute and a half in was pinned memory, one window at
a time.** v1.11.65 fixed the handover dying, but it did it by *keeping* the
previous window alive. Two things piled up from that:

1. **Every window pinned its own clip.** `soundboard.track` holds the window's
   clip with `holdObj` (a Frida `ref()`), and a handover left the old one
   pinned and never let it go. A sixty-second stereo window is about thirty
   megabytes, so a long sound pinned roughly thirty megabytes a minute with
   nothing able to reclaim it - the app is killed for memory a minute or two
   in. That is the crash.
2. **Every window retained its own MediaCodec and MediaExtractor.** They were
   stopped and released (correct) but the `Java.retain` pins were never
   unretained, so forty of them accumulated over a twenty-minute sound.

Fixed by going back to releasing the finished window - which is safe, because a
handover happens when the window has **ended**, so nothing of it is still
playing - plus the pieces that were missing:

- `soundJobCancel()` releases the whole track at the start of a new window:
  clip unpinned and destroyed, voice clip let go, and the microphone route's
  resampled samples dropped. Those samples are a second thirty-megabyte copy
  per window and were never released on a handover either.
- `soundboardRelease()` clears `micRoute.samples` / `micRoute.mono` itself, so
  the biggest allocation of a window cannot outlive it.
- `soundMp3Release()` **unretains** the decoder and the extractor after
  releasing them, so the Java handles do not accumulate across windows.

So a long sound now holds one window's memory at a time, which is what the
chain was built for in the first place.


**v1.11.65 - the sound stopped at sixty seconds because the handover killed
itself.** A long sound plays as a chain of sixty-second windows, and every
handover called `soundMp3Start`, which did this, in this order:

```js
soundMp3Release();      // releases the decoder
... create the new MediaCodec, retain it into soundMp3St.dec ...
soundJobCancel();       // -> soundMp3Release() -> releases the NEW decoder
```

So the new decoder was created and then immediately released. The pump found
`soundMp3St.dec` null, answered "done" with no audio, and the job threw *"the
OS decoder returned no audio"*. The first window played, the handover at sixty
seconds died, and the track ended there. That is "sounds stop after about a
minute", exactly.

Two fixes:

1. **The old job is cancelled first, before the new decoder exists.**
   `soundJobCancel(true)` runs at the top of `soundMp3Start`, so nothing can
   release the decoder that was just made.
2. **A handover no longer releases the track that is still playing.**
   `soundJobCancel` gained `keepPlaying`: a window handover clears the job but
   leaves the playing clip, the voice clip and the microphone samples alone.
   Before, the handover released and destroyed the clip that was in your ears
   and the samples the microphone route was writing - so even a handover that
   worked would have cut the sound.
3. **A handover that fails says so**: `chain: part N would not start - track
   ends here`, plus a notification with the second it stopped at, instead of a
   long sound going quiet with nothing on screen.


**v1.11.64 - the microphone route was writing into a clip nothing recorded from.**
The route works by filling the game's microphone clip with the track, so the
game's own recorder picks it up and Photon Voice sends it. But the recorder is
left on the **AudioClip** source by the voice-channel route - and a recorder on
`AudioClip` is not reading the microphone, so every sample written into that
clip went nowhere. This device played the file from its own AudioSource and the
room heard silence. That is the whole complaint.

1. **The route now puts the recorder back on the microphone** before it starts
   writing, using the enum member read off the runtime enum (`Microphone`), and
   restarts the recording so the switch takes. If the switch fails the route
   says so and hands the track to the voice channel instead of writing into a
   clip nobody reads.
2. **And it is re-checked once a second while the route runs**, because the
   voice-channel route can leave the recorder on the clip again mid-track.
3. **Transmission is switched on for the route too.** A recorder with transmit
   off is a microphone nobody hears, whatever is written into it; it is put back
   as it was found when the track ends.
4. The voice-channel route no longer leaves the recorder's source changed
   behind it - it says so in the code, and the microphone route owns that
   switch now.

If the room still hears nothing after this, the log line
`[soundboard] mic route: recorder put back on the microphone` says the switch
happened, and `[soundboard] recorder: source N, ... transmit true` says what the
recorder was doing. Those two lines together decide whether the failure is the
source, the transmit flag, or the game's own voice setting.


**v1.11.63 - the sound that played to the room forever, and never here.** When
the microphone route's write failed, the fallback handed the track to the
voice channel **but left the failing route on** - so it failed and fell back
again on every clip period, re-sending the whole track to the room for as
long as the failure lasted, minutes on end, while this device heard only its
first pass. The failing route is switched off with the fallback now: the
track goes out through the voice channel **once**, and ends like any other.
Two more: the end-of-track stop keeps your **Mic Route** choice for the next
track instead of switching the button off with every sound, and the
Sound Loop replay path was already correct.

**v1.11.62 - Sound Loop.** A switch in the sound tab: when a track ends it
**v1.11.62 - Sound Loop.** A switch in the sound tab: when a track ends it
starts again from its top, through the same routes it took - voice channel,
microphone route or local. A long chained sound goes back to its first window
and plays the whole chain again. The replay is the same play path as pressing
the file again, so the volume, the level buttons and the routes all behave
the same on every pass. Press Stop, or switch the loop off, to end it; a file
that stops loading replays nothing further rather than notifying forever.

**v1.11.61 - sounds up to twenty minutes, played as a chain.** Twenty minutes
**v1.11.61 - sounds up to twenty minutes, played as a chain.** Twenty minutes
of float PCM is over two hundred megabytes, and one clip of it is the memory
wall that killed the app in the crash era - so a long sound is not one clip.
It is a **chain of sixty-second windows** through the OS decoder: decode a
window, route it, play it, and when it ends the next window is decoded in its
place - `chain: part 3 from 120s of 1200s` in the log - until the file's last
one has played. Memory stays at one window however long the file is, so the
length is bounded by the file, not by the headset. Each handover is a small
hiccup in the sound, once a minute; that is the cost of a track this long
surviving.

With this:

- a stop ends the chain - pressing Stop, or playing another sound, is a full
  stop;
- the end-of-track watch drives the chain on **every route** - the voice
  channel, the microphone route and local-only alike. One change that comes
  with it: a track on the microphone route now plays **once and ends** (or
  chains to its next window) instead of looping forever until Stop;
- the engine routes (a container only Unity could decode) are still one clip
  at their own length, since their clip is built by the engine.

**v1.11.60 - the transmit switch that was never switched.** The recorder route
**v1.11.60 - the transmit switch that was never switched.** The recorder route
only forced transmission **on** when the getter had answered "off" before the
track. When that getter **fails** - which it does on this build - the answer
was recorded as "unknown" and transmission was left exactly as it was: if
that was off, the track played in your own ears and **nobody in the room
heard anything**, with no error anywhere. Transmission is switched on for the
track now whatever the getter answered (and left alone when it was already
on), and the log line after a start says what the recorder is really doing -
`recorder: source 1, 42.0s, transmit true`. At stop, "off" goes back off and
an unknown one stays on, which is the game's own talking state.

**v1.11.59 - the cut-out was our own ceiling, not the game's.** Every sound
**v1.11.59 - the cut-out was our own ceiling, not the game's.** Every sound
was truncated at **30 seconds** at decode - the cap set after the original
crash, when a whole track was read in one frame. The block loader already
spreads the decode over frames, so the cap's original job (no frozen frame)
is done by the loader, and the number was still sitting where the crash era
left it. It is **90 seconds** now, and the sample ceiling raised with it
(eight million samples - a ninety-second stereo track, a hundred-ish
megabytes at the very worst with the voice and mic copies on top, which the
headset takes). A sound longer than that still truncates, and now it says so:
`os decode: capped at 90s of 154s` in the log and on screen.

So: sounds up to a minute and a half play end to end now, server route and
local. If yours are longer than that, the notification names the real length.

**v1.11.58 - the double-check of the OS decoder, and one bug it caught.** The
**v1.11.58 - the double-check of the OS decoder, and one bug it caught.** The
read-through of the MediaCodec pump found that a decoder output buffer bigger
than one frame's block budget was **released with its unwritten tail still in
it** - the rest of that buffer's audio thrown away, a dropout at every block
boundary on a long mp3. MediaCodec's output buffers stay valid until they are
released, so the unfinished buffer is kept now and finished on the next
frame, and only then handed back to the codec. Everything else in the pump
came back correct: the constants inlined are the numbers the Android API
fixes them at, the clip is made from the decoder's own output format, the
duration read is capped by the same ceiling the wav loader has, the EOS path
ends the pump exactly once, and a decoder that returns no audio is a stated
error, not a silent one.

**v1.11.57 - MP3 support, by the phone's own decoder.** An mp3 went to Unity's
**v1.11.57 - MP3 support, by the phone's own decoder.** An mp3 went to Unity's
MPEG decoder, and on this build that decoder answers with nothing - which is
why mp3 was listed but never played. The **OS's own decoder** is used now:
`MediaExtractor` hands the file's frames to `MediaCodec` - the same decoder
every music app on the phone runs - and the PCM it returns is written into the
clip's own float array **one block a frame**, exactly the way the wav loader
works: nothing is read or decoded in one go, so pressing an mp3 does not
freeze the game.

What this covers: **mp3, m4a and aac, ogg, flac** - every container the phone
carries a decoder for. The clip is made on the decoder's first output, when
its sample rate and channel count are known for certain, and its length comes
from the file's own duration. The voice clip (server route) and the
microphone route build from it downstream the same way they do from a wav.

Order of the routes on a press: **wav decoded here → the OS's decoder → the
engine's routes** (which still carry a build where they work). The Test Local
Sound button takes the same two routes. If the OS decoder says no - a file
with no audio track, or a codec the phone lacks - the log names it
(`os decode: no audio track in the file`) and the engine routes get their
try as before.

**v1.11.56 - the lag, three pieces.**
**v1.11.56 - the lag, three pieces.**

1. **Anti Tag serialized the whole room every frame.** Its hide works by
   moving the rig away, running one `serialize()` - a full pass over every
   PhotonView in the room - and moving it back, and it did that **per frame**
   while the mod was on. That is a lag source of its own, and it ran the
   whole time the switch was on. It runs ten times a second now, which keeps
   the rig hidden for the tag checks without the pass on every frame.
2. **The armed-snowball check walked the dock array every frame** per hand
   while a grip held (Snowballs Everywhere), each entry a `GetComponent`
   into the game. The cheap check comes first now - a held snowball still
   published at its own maker index is armed already, and the array is not
   walked - so the common frame does one field read instead of a walk.
3. **The lag names itself now.** A frame that eats more than 20 ms logs
   `[Lilbobs] slow frame: N ms in <step>`, and a mod that eats more than 8 ms
   logs `[mods] NAME is slow: N ms` (once every five seconds). One log line
   points at the step that is eating the frame, which is how the next lag
   fix is exact instead of a guess.

**v1.11.55 - the read-through of the whole file, and one regression caught in
it.** Every mod was read against what this session learned about the game's
**v1.11.55 - the read-through of the whole file, and one regression caught in
it.** Every mod was read against what this session learned about the game's
own code, and the sweep found one bug in the unstick tick shipped in v1.11.54:
it checked the rig's published snowball index, which the **game** also sets
when a snowball is picked up by hand - so offline, a snowball the player was
legitimately holding would have been ripped out of the hand every half
second. Only what **this menu armed** is released now (its own flag is the
only thing read); a snowball the game itself put in the hand is the player's,
and stays. Everything else came back correct: the send path refuses to count
a throw the room is not told about, the arm verifies the published index
against the snowball's own maker index, the disarm clears both hands and the
arm's memory, and the launch, tracker and colour paths match the decompiled
flow.

**v1.11.54 - the pace, and the ball stuck in the hand.**
**v1.11.54 - the pace, and the ball stuck in the hand.**

**Faster firing.** Two clocks were stacked on every throw - the mod's own
interval and the room's budget - and the second one restarted the first, so
the sustained rate was the setting stretched by whatever the room's budget
made it wait. The room's budget is the only shared clock now: a frame that
arrives before it frees is skipped **without spending the interval**, in both
Snowball Spam and Snowballs Everywhere (which also means the two hands no
longer slow each other down - one hand's throw does not eat the other's
wait). The budget itself is paced at 2% under the room's own
`callHistoryLength / timeCooldown` instead of 5%, so the setting sits as
close to what the room actually draws as the limiter allows. The first throw
on a press is still instant.

**Nothing stuck in the hand without a lobby.** The arm - the rig's published
snowball index the room reads - anchors a snowball to the hand, and nothing
outside a snowball mod ever let it go, so a ball armed in a lobby stayed in
the hand after the room was left. Two pieces:

- arming needs a room: with none, `snowballKeepArmed` lets the hand go
  instead of arming it, so a throw that cannot be sent never leaves
  anything holding on;
- the frame runs an unstick tick twice a second that checks for a published
  snowball index with no room and lets the hand go if it finds one - a ball
  stuck from before this build is cleaned the moment the frame loop is
  running with no lobby.

In a lobby nothing changes: the hand stays armed between throws, because
that is what the room's receiver needs to draw them.

**v1.11.53 - the Snowball Gun named a function that was not there.** The
**v1.11.53 - the Snowball Gun named a function that was not there.** The
`snowballDirFrom` helper was lost in a rewrite of the snowball section, and
the Snowball Gun was the only mod left calling it - so pressing its trigger
threw a `not defined` every time and did nothing. It aims with the ballistic
solver the other guns use (`snowballAimVelocity`) now, so it shares the same
arc, the same Power and the game's own gravity as Fling Gun. **v1.11.52 has
this bug in it: skip it.** (Its `check` job failed after the release had
already gone out - the release job only parses the file with `node --check`,
which does not catch an undefined name; the lint pass does. From now on the
lint has to pass before a release ships, not after.)

**v1.11.51 - three things the room needs were wrong, and all three were read
off the game instead of guessed.**
**v1.11.52 - the whole file swept for the bugs this session kept finding.**
Every mod was read against the four bug classes that had actually broken mods
this session, and the one hit is fixed:

- **`invoke(null)` into a native pointer parameter** - Frida rejects a JS null
  for a pointer outright, so the call never happened and the exception ate
  whatever it was clearing. Five sites did it, all clearing an audio clip
  (`set_clip` on the soundboard's source, `set_AudioClip` on the recorder) -
  exactly the calls whose failure was the "clip still attached when destroyed"
  crash. A real null pointer (`globalThis.ptr(0)`, the same fix the snowball
  owner got) is passed now, at every one of the five.
- Everything else came back clean: no `GetComponent` asked with the wrong
  parameter count before its generic type, no instance method invoked bound to
  a class handle (the `Launch` bug is gone from the snowball path), and the
  `PhotonNetwork`/`NetworkSystem` calls that remain on the class handle are
  its statics, which is correct.

**v1.11.51 - three things the room needs were wrong, and all three were read
off the game instead of guessed.**
**v1.11.51 - three things the room needs were wrong, and all three were read
off the game instead of guessed.**

1. **The source a throw is sent as was 0 - ProjectileWeapon - on every throw.**
   `RoomSystem.DeserializeLaunchProjectile` switches on it:

```csharp
switch (projectileSource) {
default:               return;                              // <- nothing spawned
case ProjectileSource.ProjectileWeapon: ...                  // the weapon path
case ProjectileSource.LeftHand:
    tempThrowableGO = targetRig.myBodyDockPositions.GetLeftHandThrowable();  break;
case ProjectileSource.RightHand:
    tempThrowableGO = targetRig.myBodyDockPositions.GetRightHandThrowable(); break;
}
```

   and the values are `ProjectileWeapon = 0, LeftHand = 1, RightHand = 2`. Every
   throw went out as source 0, which is the branch the receiver only takes for a
   `ProjectileWeapon`, so the hand path never ran and nothing was ever drawn -
   which is exactly "no one can see the snowballs". The numbers are the game's own
   declaration order now, and the nested enum is read once and cross-checked
   against them.
2. **The throw was launched from a different snowball than the rig published.**
   The receiver builds its copy from the throwable it ARMS:
   `tempThrowableRef.ProjectileHash` -> `ObjectPools.instance.Instantiate(num)`,
   so a launch from another rig's snowball was the wrong size and the wrong
   prefab. The throw now arms the rig's own dock snowball first and launches
   from that same object (`snowball.armedThrowable`).
3. **The rate was a hard-coded 0.3 s.** The real budget is
   `FXSystemSettings.callSettings[(int)FXType.Projectile]`, a `CallLimiter` with
   `callHistoryLength` and `timeCooldown`, and the receive rate is
   `callHistoryLength / timeCooldown` throws a second. That is read off the rig at
   runtime now - a hair under it, because sending exactly on the budget leaves the
   limiter dropping every other one - and the Rate button prints what the room
   will actually draw.

`Snowballs Info` now reads `source N`, `budget N/s`, `every Ns`, `arm N (left
N)`, `sent N` for a throw that is sent, and `local` for the game's own launch
method. Those five numbers end the guessing.

Arming is checked against the live published index (`snowballArmedIndex`) rather
than a remembered flag, so the game clearing the index (its own release, an
equipment change, the other hand's pickup) cannot leave the rig empty.


**v1.11.50 - the room's own FX limiter is the ceiling, so the throws are paced
to it.** This is what `FXSystem` does with a projectile event on the receiving
end:

```csharp
public static void PlayFXForRig(FXType fxType, IFXContext context, PhotonMessageInfoWrapped info) {
    FXSystemSettings settings = context.settings;              // the sender rig's
    if (settings.forLocalRig) context.OnPlayFX();
    else if (CheckCallSpam(settings, (int)fxType, info.SentServerTime)) context.OnPlayFX();
}
```

and `CheckCallSpam` is a `CallLimiter` - a ring of timestamps with a cooldown
per FX type. Past that budget `OnPlayFX` is never called, so the snowball is
never spawned on their machine. Nothing about the event changes that: it is
discarded before anything looks at it.

So sending faster was never more snowballs - it was the same few drawn and the
rest thrown away, and every discarded one still counted against the receiver's
own `MonkeAgent` RPC counter. What changed:

1. **One throw per 0.3 s, shared by every snowball mod.** `snowballThrow` is the
   single gate, and it spends one slot on the room's budget per throw instead of
   twenty that get dropped. 0.3 s is the rate that showed up best when it was
   tested - that was the limiter talking, not the mod.
2. **Bursts are gone.** Crash Gun's five-in-a-frame and Fling Gun's fan of three
   were spending three and five limiter slots in the same instant to draw one
   snowball. Both throw one now.
3. **The Rate button says both numbers.** Anything under 0.3 s reads
   `0.05s (0.3s to the room)`, because below that the label would be promising a
   stream that will not arrive.
4. `Snowballs Info` gained `sent N.Ns ago`: whether a throw has ever gone out,
   and how long since the last one the room was told about.


**v1.11.49 - the launch is the game's own method now, not a rebuild of it.**
Instead of assembling `ObjectPools.Instantiate` -> `GetComponent` ->
`ProjectileTracker.AddAndIncrementLocalProjectile` -> `Launch` here - four calls
whose argument order, overload and binding I have now got wrong more than
once - the throw calls the game's own **`LaunchSnowballLocal`**:

```csharp
protected virtual SlingshotProjectile LaunchSnowballLocal(
    Vector3 location, Vector3 velocity, float scale, bool randomColour, Color colour)
{
    var component = ObjectPools.instance.Instantiate(randomModelSelection
        ? localModels[randModelIndex].GetProjectilePrefab() : projectilePrefab)
        .GetComponent<SlingshotProjectile>();
    component.Launch(
        projectileCount: ProjectileTracker.AddAndIncrementLocalProjectile(component, velocity, location, scale),
        position: location, velocity: velocity, player: NetworkSystem.Instance.LocalPlayer,
        blueTeam: false, orangeTeam: false, scale: scale,
        shouldOverrideColor: randomColour, overrideColor: colour);
    ...
    return component;
}
```

One call, the velocity passed is the velocity launched, and the projectile it
returns carries `myProjectileCount` - the index the room rebuilds the throw
from. So the send is `RoomSystem.SendLaunchProjectile(position, velocity,
RightHand, thatProjectile.myProjectileCount, ...)`, with the game's own count
rather than one looked up separately.

The rebuilt four-call path stays as the fallback (a build whose
`LaunchSnowballLocal` is missing or throws), and both paths send through the
same `snowballSendLaunch`.

`Snowballs Info` gained `local yes/NONE`: whether the game's own launch method
was found. `local NONE` means the throw is on the rebuilt path.


**v1.11.48 - the blackout in 1.11.47 was mine, and `BodyDockPositions` says why.**
I read the dock's own code this time and the room's lookup is an **array
subscript**, not a search:

```csharp
internal GameObject GetRightHandThrowable()
    => GetRightHandThrowable(myRig.RightThrowableProjectileIndex);

internal GameObject GetRightHandThrowable(int throwableIndex) {
    if (throwableIndex < 0 || throwableIndex >= rightHandThrowables.Length) { ... return null; }
    return rightHandThrowables[throwableIndex];
}
```

So the receiver takes the sender rig's published index and reads
`rightHandThrowables[index]`. 1.11.47 armed a snowball it had found by walking
the **scene**, which is not in that array at all: the index published pointed
past the end (or at a growing entry), `GetRightHandThrowable()` answered null,
and the room drew **nothing**. That is the "no one can see the snowballs".

1. Fixed. Only a snowball out of the rig's own `rightHandThrowables` array is
   ever armed - that array is the only set the published index can point into -
   and the plain one is picked over the growing one, because `RoomSystem`
   refuses a `GrowingSnowballThrowable` outright. Nothing in the scene is
   armed any more.
2. `Snowballs Info` gained `arm N`: the index this rig publishes right now.
   `arm NONE` means your hand is empty, and an empty hand is a throw nobody
   draws. That one number is the whole question.

If `held` says GROWING and `arm` shows a number, the room is being handed a
growing snowball and will skip it - the season's own snowball is the growing
one, and a plain one has to be in your dock's right-hand list for the room to
draw anything at all.


**v1.11.47 - the guns, the arc, and why the room barely saw a snowball.** I read
`RoomSystem.cs` (the receiver) and `ProjectileTracker.cs` out of the same
decompile, and both answers were in there.

1. **The room only draws a snowball from a rig that is HOLDING one.**
   `LaunchProjectileContainer.OnPlayFX` asks the *sender's* rig for
   `myBodyDockPositions.GetRightHandThrowable()`, and if that answers nothing it
   returns without spawning anything. It also refuses a
   `GrowingSnowballThrowable` outright. v1.11.46 stopped switching the hand's
   snowball on at all, so every throw went out from an empty hand and the room
   drew almost none of them. One snowball is now kept armed - a single broadcast
   when it changes, not one per throw - and a plain snowball is preferred over
   the growing one, since the growing one is refused.
2. **The velocity was aimed like a laser.** It was the direction times the
   power plus a flat 2 m/s lift, and a snowball falls: at 18 m/s over 10 m it is
   in the air for more than half a second and drops about 1.5 m, so every gun
   shot under the player it was aimed at. The throw is ballistic now - the power
   is the flat speed and the vertical speed is solved so the ball arrives at the
   target - using the game's own `Physics.gravity`, so a low-gravity lobby
   throws flat without being told to. Guns aim at the **chest**, not the feet.
3. **Kick Gun and Crash Gun never found the player they were aiming at.**
   `photonPlayerByActor` still went through the bare `PhotonNetwork` class
   handle, which is null on this build - everything else on the kick path was
   moved to `photonNet()` and that one was missed, so the lookup threw and the
   gun answered "no connection for that player". It goes through `photonNet()`
   now.
4. **A successful kick was being reported as refused.** `hostKick` set
   `closed = CloseConnection(...)` and then called `sendAllOutgoing()`, which
   threw on the same null class handle - so the throw discarded a kick that had
   already gone through. The flush is now incapable of throwing, and
   `hostAsk` reports the host request separately from the flush.
5. **Fling Gun shared its cooldown with the Tag Gun** (`tagGunDelay`), so
   whichever fired first blocked the other. It has its own timer now, throws
   three in a fan instead of one, and goes where you look when nothing is on the
   beam.
6. Kick Gun no longer dies when the beam cannot be drawn, and says whether the
   beam is on nobody instead of failing silently.

`Snowballs Info` now reads `held plain / GROWING / none` - `GROWING` is the one
state in which the room will not draw your throws at all.


**v1.11.46 - Launch was called on the class, so it never ran once.** I read the
real signatures out of the game's decompile this time rather than guessing at
them, and the throw had a bug that made every single one of its "verified"
improvements dead code.

1. **`p.Launch(position, velocity, player, blueTeam, orangeTeam, projectileCount,
   scale, shouldOverrideColor, overrideColor)`** is an instance method, and the
   code took it off the *class* (`projCls.tryMethod("Launch", 9)`) and invoked it
   with no projectile behind it. The bridge refuses that call. So route 1 threw
   on every throw and fell through to route 2, the game's own
   `PerformSnowballThrowAuthority`, which takes its velocity from the
   **hand-speed estimator** and clamps it to `maxLinSpeed = 12` - which is why
   the Power setting did nothing whatsoever and a still hand threw a snowball at
   its own feet. Launch is bound to the projectile now, so the velocity the mod
   asks for is the velocity that goes out, and the argument order is the one the
   method declares (confirmed against `SlingshotProjectile.cs`, not inferred).
2. **The rig is no longer poked on every throw.** `SetSnowballActiveLocal` plays
   the pickup sound, pulses haptics, writes the rig's thrown index (broadcast)
   and changes the hand's equipment. The old throw called it twice per throw -
   at the fastest rate, well over a hundred of those a second, which is what
   made fast settings worse than slow ones. It is called once per held snowball
   now, because the pooled projectile never needed the hand's snowball at all.
3. **A throw that cannot be sent is no longer counted.** If
   `RoomSystem.SendLaunchProjectile` is missing or you are not in a room, the
   projectile is deactivated again and the throw counts as missed, instead of
   leaving a snowball only you can see and claiming it went out.
4. **Failed throws stop retrying 72 times a second.** They wait their own
   interval. Each failed attempt was a pool lookup plus a tracker call.
5. **Colour:** the rig answers with a `Color32` and `Launch` takes a `Color`.
   Those are different structs, so a `Color32` is no longer handed to it; the
   bytes go to the send, and white is used for the override colour.
6. Scale is the throwable's own world scale, the way the game launches, so Big
   Snowballs and a resized rig both change the size on the wire.

`Snowballs Info` gained `room yes/no` and `send yes/NONE`, which are the two
things a throw actually needs.


**v1.11.45 - the route order, and why the Power setting did nothing.** The
room can see the spam throws now, but two things still fought it, both from
the order the throw tried its routes:

1. **Velocity.** The throw tried the snowball's own name-matched methods
   first, and one of them is the game's own `PerformSnowballThrowAuthority` -
   which takes its velocity from the **estimator on the held snowball**, not
   from the throw. So every throw it answered went out at the estimator's
   speed and the Power setting was ignored completely. The game's own flow
   (pool -> tracker -> Launch -> `RoomSystem.SendLaunchProjectile`) goes
   **first** now, at the velocity the throw is given - the Power setting is
   what the room sees. The estimator throw is the fallback, not the route.
   (Note the game's own clamp on a hand throw is `maxLinSpeed = 12` - the
   event carries the velocity straight, so higher Power should still fly
   faster remotely.)
2. **Rate.** A throw that answered nothing still ate its interval - a failed
   throw waited a whole Snowball Rate before the next try, which is part of
   why the visible rate sagged under the setting. A throw that answers
   nothing is retried on the next frame now, in both Snowball Spam and
   Snowballs Everywhere, so the rate set is the rate the room is offered.
   The rig's held-ball index is also broadcast before every throw (the
   game's own switch-on), the way a real throw has the ball held first.

**v1.11.44 - the throw is the game's real flow, read from its decompiled
source.** I found a public decompile of Assembly-CSharp
(`git.hamburbur.org/ZlothY/Assembly-CSharp`, `SnowballThrowable.cs`) and read
what the game actually does when a snowball is thrown. Three things were
wrong in every build before this one:

1. **`RoomSystem.SendLaunchProjectile` was never called.** That is the
   server-sided send - the event every other client rebuilds the throw from.
   Nothing before this build sent it, which is why the room saw none of the
   throws. It is called now, with the game's own arguments:
   position, velocity, hand (`RoomSystem.ProjectileSource.RightHand`),
   projectile count, randomizeColor, and the colour's r/g/b/a.
2. **`Launch` was called with the arguments in a guessed order**, so the call
   threw every time and the route never ran. The arguments are matched by
   their own types now, in the order the method declares them - position,
   velocity, `NetworkSystem.Instance.LocalPlayer`, blue/orange, scale,
   shouldOverrideColor, colour, projectile count.
3. **The pool was given a hash**, but the game instantiates the throwable's
   own `projectilePrefab` **object**. It is read off the snowball in your
   hand now, and the pool's prefab overload is asked for by type.

The full flow, verbatim from the game: pool `Instantiate(prefab)` ->
`SlingshotProjectile` -> `ProjectileTracker.AddAndIncrementLocalProjectile`
(the count) -> `Launch(...)` -> **`RoomSystem.SendLaunchProjectile(...)`** ->
`SetSnowballActiveLocal(false)`. Every step is the game's own call, so the
throw is server-sided: the room is told, and it rebuilds that snowball.

Every snowball mod goes through this - Snowball Spam, Snowballs Everywhere,
Crotch Spam, Snowball Gun, Big Snowballs, the crash and fling guns. If your
build is missing one of the calls, the log names it
(`no RoomSystem.SendLaunchProjectile`, `no NetworkSystem.Instance.LocalPlayer`,
`the tracker gave no count`) instead of throwing a projectile only you see.

**v1.11.43 - the spam launches them forwards.** Snowball Spam did two separate
things before: it picked a snowball up into your right hand once per press,
and then waited for the game to throw it when you let go - which meant the
trigger held nothing but a pickup. Now the hold itself fires: one snowball
leaves the right palm **forwards** - the hand's own forward, with a little
lift, the same launch the grip throw uses - every Snowball Rate, at Snowball
Power, for as long as the trigger holds. The pickup stays once per press, so
the game's snowballs are not spent, and every throw goes out through the
game's own routes from v1.11.42, so the room sees them.

**v1.11.42 - why the room saw one snowball, and the fix.** The room rebuilds a
throw into the pool slot that its **index** names. The pool route launched
with a made-up index whenever the game's tracker did not hand one back, so
every throw drew over the same slot on their client - one snowball seen,
however many went out. The tracker's index is **mandatory** now: no index, no
launch, and the miss is counted and said (`snowball index: the tracker gave no
index`) instead of a throw that shows the room one ball.

Also:

- the snowball's own throw is **re-armed after it answers** (`SetSnowballActiveLocal`
  again, the way picking one up arms it) - a snowball that has just been thrown
  sits in its thrown state, so the spam's next throw found one that answered
  nothing: one throw, then silence;
- the **first time each route answers, the log says which** (`snowball throw:
  route 1/2/3`), so a run names its own route instead of a counter alone;
- the **game's own tracker is hooked**: throw a snowball by hand once and the
  log gets `snowball tracker: the game returned index N` - the real index
  sequence every throw here has to match, three hits then one per ten seconds;
- `Snowballs Info` now says `tracker yes/NONE` and `pool N` alongside the rest.

**v1.11.41 - the throw is the game's own routes, and nothing else.** A throw
now tries, in order, and every route is one the game itself sends, so every
one of them is server-sided when it answers:

1. the snowball's **own throw method**, on the snowball in your hand, made
   live first (its own `SetSnowballActiveLocal`, the way picking one up makes
   it live - a switched-off snowball's method can answer nothing);
2. the **hand's maker's own throw** - the maker is what the winter map throws
   with, and its method is bound to the maker your hand keeps;
3. the game's **own pooled projectile through its own tracker**
   (`ProjectileTracker.AddAndIncrementLocalProjectile`, then
   `SlingshotProjectile.Launch` with a real null pointer as the owner) - the
   tracker is the game's own networking for a projectile.

When all three answer nothing, **nothing is thrown**: a clone or a white ball
is this client's alone, and that was never server-sided. Every one of those
client-sided throw paths is deleted from the script - there is no white ball
in it any more.

The hand-built Photon event is gone for good. It was already off the throw
path; its code is deleted now, so nothing in the file can ever raise an event
this client assembled itself - that is what crashed the app.

**Snowballs Info is ground truth now.** Press it and the log gets
`[Lilbobs] snowball methods: …` - **every method** the snowball's class and
its bases really have, with their argument counts, plus the info line with
`server N` (game routes that went out), `game N` (the snowball's own method),
`missed N` (all three routes answered nothing) and `event <code>`. That log
names the throw that works instead of another guess at it.

**v1.11.40 and before** - the throw was the game's own method only, and when
this build answered it with nothing, nothing was thrown at all; that is why
the spam fired nothing.

Swapping map to map no longer hitches, leaving works from Virtual Stump, and
there are real snowballs from the crotch and from a gun. Download
`lilbobsclient.js` below (the latest release) and load it with Frida.
(v1.8.5 published with a name error in the map quiet and does not work: skip
it.)

**Fixed: the hitch on a map change.** A map change is a scene load: every rig,
the player and the objects the mods hold are rebuilt for it, and the mods read
through that rebuild. The frame is now left alone for two seconds after a room
change (`__modsMapQuiet`, set by `lobbyPause`), so nothing is read while the
scene is being built. A leave has its own longer quiet; this is only for a room
to room change.

**Leaving Virtual Stump.** The leave used the network system's call only, and
Virtual Stump does not answer it here. The computer's own
`ReturnToSinglePlayer` is tried right after it (the same path GT uses to go back
to the stump), and there is a **Leave to Stump** button in the same tab as
Disconnect, so the way out is named where you look for it.

**New snowballs - the map's own, not a sound.** The winter map's snowballs are
the game's own throwables. Nothing is guessed:

- the class is resolved once, by name (`SnowballThrowable`, then `Snowball`,
  then `GorillaThrowable`),
- the prefab is an object of it **in the room** - a map without snowballs
  answers none and the button says so,
- a throw clones that object, places it, and launches it through the game's own
  call when this build has one, with its rigidbody as the fallback,
- **Snowball Crotch Spam**: throws from your crotch, up and forward, while it
  is on, 0.3 s apart; **Snowball Gun**: grab and trigger with the right hand
  throws one where you aim.
- The oldest are let go past 24, and each throw is 0.3 s apart, so a spam
  cannot pile them up until the map runs out of memory.

The Tap sound "Snowball Spam" (85) is still there - that is the sound, not a
snowball.

**Still in:** the cosmetics unlock and its saved choice, the report watch, the
forced kick-out, the kick queue, the beam aim, the Tag Gun, the no-clip fly and
the soundboard fixes.

**Fixed: the cosmetics toggle did nothing.** Two things were wrong, both in
the part that fills the game's list:

- every item was copied into the unlocked list one at a time, and a list of
  **structs refuses a boxed item** through the bridge: every `Add` failed and
  the list stayed empty. The whole catalogue is now **handed over as the list
  itself** - one assignment - with the item-by-item copy only as a fallback,
- the catalogue was asked for on the **instance** only, and `allCosmetics` is
  **static** on this build: it is asked for on the instance and then on the
  class, and the Info button names which one answered.

It also says what it did, and the log is the read-out: `[Lilbobs] all
cosmetics: toggle on`, `hooked NAME (N arg)` for every unlock call it finds,
`unlockedCosmetics -> the whole catalogue (N)` with `on the class` or `on the
instance`, and the count on screen.

**Fixed: the board watch firing with nobody at the board.** One of the
objects it was watching is not the board - a panel on a player, or a
scoreboard set to follow the hand - so a player standing anywhere near you
kept it tripped. **A board does not move**: each object's position is
remembered, and from the second scan on, one that moved more than 0.35 m is
dropped as "not a board". The first scan only remembers, so nothing fires
until the watch has seen the room twice (about six seconds).

**And the reach is tighter**, on the hand that presses: a hand within
**0.35 m**, a head over the button **0.45 m**, a chest **0.5 m**. A press is
inside that; someone standing at the board is not.

**Fixed: the report watch found the wrong buttons.** The report buttons are
not loose objects in the scene - the game keeps **one line per player on the
scoreboard**, and each line carries the buttons that report that player. The
buttons for you are the ones on **your own line**, read off your player id.
That is exactly where the game's own menu looks, and it is why every scan for
an object named for a report found nothing (the button class has no instances
until the scoreboard is built).

The log now names it: `[mods] anti report: N scoreboard line(s), M yours,
K button(s)` and the first button's position, once whenever the numbers change.
`0 yours` means the scoreboard has lines but none is yours; `no scoreboard
list in this build` means the updater was not found.

**New: Crash Gun** in the same tab as Kick Gun. Hold grab, aim the beam at a
player, pull the trigger: their connection is closed through the same kick
queue - host first, one player at a time, 250 ms apart. One pull a half
second, so a held trigger does not queue the same player over and over, and
the log says which step answered (`Kick: NAME closed`).

**New: client-sided ports from Hamburbur** (its source is public on GitHub;
these need **no host**, because nothing in them is sent to another player):

- **Gravity: Low / High / Off** - the game's own `Physics.gravity`, scaled:
  every client has its own copy.
- **Ender Pearl** - three metres where you look, through the game's own
  teleport.
- **Fly Towards Gun** - grab and aim at a player: pulled towards them.
- **Beyblade** - spins your rig.
- **Giant / Tiny** - twice, or half, your size.

**About "no host":** a kick, a crash or anything that closes another
player's connection is **host authority in PUN** - no client can make it
without the host, and nothing in a client mod can change that. The kick
queue asks for the host and says which step answered (`Kick: NAME closed`,
`refused`, or `no host`), and everything above is fully usable without it.

**New: the Suggested tab**, first in the menu. It is built from the switches
that are already in the other tabs, **by name** - the same entry, not a second
copy of it, so a switch is on in both places at once and off in both:

Anti Report, Board Watch, Anti Ban (Host), Joystick Fly, Noclip Joystick Fly,
Long Arms, Speed Boost, Fly, Noclip Fly, Trigger Fly, Noclip Trigger Fly,
Iron Man, Noclip Iron Man, Gravity: Low, Ender Pearl, Disconnect.

Anything a tab can do, this one can: the list is read after every tab is
built, and a name that no tab carries is simply skipped.

**Ender Pearl is a throw now, and it does not lag.** Turn it on, **hold
grip**: a pearl sits in your right hand. **Swing your arm and let go**: it is
thrown the way you swung, and you are carried with it (2-25 m, one throw a
second). One ball is made once and moved to the hand every frame - a new
sphere per frame was the lag - and no swing worth the name falls back to where
you look.

**Cosmetics: one more line and I can name the field.** **Cosmetics Fields**
prints every field the game's controller has, with how many items each one
holds - `unlockedCosmetics(312) allCosmetics(312) …`. Paste that line: it
names the field the unlocked list is really in, and I stop guessing at it.

**New: anti crash, on from the first frame.** A crash sent to this client
arrives as an RPC and its name is all this client sees - kick, ban, disconnect
or crash. `PhotonView.RPC` is hooked **at load**, before any button can be
pressed, because a drop that has landed cannot be undone. The log says
`[mods] anti crash: on (PhotonView.RPC, always)`; there is no toggle to
forget.

**Fixed: the cosmetics controller was never found.** `tryClass` matches the
**exact** name, and a build puts a class in a namespace
(`GorillaNetworking.CosmeticsController`) - so the plain name found nothing
and the whole unlock did nothing at all. Every class lookup now also matches
by the **end of the name**, and says which one it found:
`[mods] class found elsewhere: CosmeticsController -> GorillaNetworking.CosmeticsController`.

**Kick Gun: the client itself was the problem.** Every host call read
`PhotonNetwork` directly, and that class handle is null on a build that names
it elsewhere - so `set_IsMasterClient`, `SetMasterClient` and
`CloseConnection` all threw, and the gun answered nothing. They all go through
the same resolve the rest of the script uses now. **Kick Info** (same tab)
prints `client, host (or not host), N player(s), N queued` - that line is what
says why a kick does nothing.

**What I will not port: Hamburbur's `CrashManager`.** I read it: it is not a
kick. It reads the player's `mothershipId` custom property, finds their voice
actor in `PhotonVoiceNetwork`, and runs a `Crashy` object against the **voice
channel** to crash their app. That is an attack on another person's device, not
the game's own host authority, and I won't ship it. The Kick Gun's kick is the
game's own `CloseConnection`, which requires the host.

**New: two of Hamburbur's snowball mods, ported from its own source.**
These are the game's own calls, so **nothing here needs the host**:

- **Snowballs Everywhere** - the game's maker only switches a snowball on
  when one is picked up from the map; this keeps one in your hand while you
  grab (`SnowballMaker.PostTick` -> `SetSnowballActiveLocal(true)` at the
  hand).
- **Big Snowballs** - the growing snowball is enlarged as it is created
  (`GrowingSnowballThrowable.OnEnable` -> `IncreaseSize(5)`).

Both log when their hook is installed, and a map without snowballs answers
`no SnowballMaker.PostTick in this build` instead of doing nothing.

**Fixed: the snowball mods never switched a ball on.** The maker's snowballs
are an **array** (`SnowballThrowable[]`), and the hook read them with `Get(i)`
— a **List** call — so it threw on every frame and nothing ever happened.
The array is read the way the rest of the script reads one now, it says
`[Lilbobs] snowballs: in hand (N in the maker)` the first time it works, and
**Snowballs Info** prints whether `SnowballMaker`, `GrowingSnowballThrowable`
and `SnowballThrowable` were found, how many makers are in the room, and
whether the hooks are in — that line is what names the missing half.

**Fixed: the pearl pushed your hand.** The ball is a primitive sphere, and
a primitive comes with a **collider** — that collider shoved your own hand out
of it every frame, which is the collision you felt. The collider is destroyed
when the ball is made (it is a picture of a pearl, not a body), and the log
says `[Lilbobs] ender pearl: ball made once, no collider`.

Download **`Lilbobsclient.js`** below and load it with Frida, then press the
menu button as usual.


**Fixed: every snowball mod, on the game's real calls.** The snowball in your
hand is not a prefab in the scene. It is the throwable the game keeps for each
hand, and it is switched **off** until one is picked up - which is why
`FindObjectsOfType` always answered none, and the old clone had nothing to
clone. It is read where the game keeps it now:

- `VRRig.LocalRig.myBodyDockPositions.GetRightHandThrowable()` (the left
  hand's own for the left), then `SnowballMaker.rightHandInstance.snowballs`,
- a throw is the game's own projectile: `ObjectPools.instance.Instantiate` of
  the throwable's `ProjectileHash`, then `SlingshotProjectile.Launch` -
  client-sided, so it needs no host, and it is seen by you,
- when the build has no such pool, a white ball of the client's own is thrown
  at the same velocity, so **Snowball Gun** and **Snowball Crotch Spam** always
  throw something,
- **Snowballs Everywhere** switches that hand's throwable on with the game's
  own `SetSnowballActiveLocal(true)` while you grab, and the game throws it
  when you let go,
- **Big Snowballs** sets the growing snowball to the largest level the build
  has (`SetSizeLevelAuthority(GetValidSizeLevel(MaxSizeLevel))`), and one the
  mods throw is four times the size.

**Snowballs Info** prints `right snowball, left snowball, class, growing,
maker, pool, own N`: the two hands first, then every class a throw needs. A
`none` in that line names exactly what is missing in that build.


**Fixed: every component the mods ask for.** `GetComponent`, `AddComponent`
and `GetComponentsInChildren` were looked up with a **parameter** count of 1,
which is the overload that takes a `System.Type` - and that overload has no
generic parameter, so the bridge's `inflate` refused it and the call **threw**
on every use. The generic call takes no parameters, so the count is 0:

- `getComponent` / `addComponent` / `getComponentsInChildren` are the generic
  calls now, and every hand-written `GetComponent(... , 1).inflate(...)` went
  the same way (the rig's PhotonView, the audio source, the rigidbody, the
  chameleon renderer),
- what was dead on that one number: the pearl and every ball the mods make,
  the gun's beam and pointer, the platforms, the host board, the tagged look
  and the soundboard's own `AudioSource`,
- `GetComponentInParent` was already written with 0, which is why the gun's
  aim at a player worked while everything that draws did not.

The release job also parses the file with `node --check` before it publishes
now, so a syntax error cannot go out with an asset again (v1.8.5 did).


**Big Snowballs leans on the game's own level check.** The sizes are an array
in the game, so the size it is given goes through `GetValidSizeLevel` first -
an index past the end of that array is not one of its sizes.


**A ball with no shader is a ball nobody sees.** Every object the mods make
was given `GorillaTag/UberShader` by name, and a build that does not answer
that name left the material with **no shader at all** - which draws nothing.
The primitive's own shader is kept when the game's is not found, so a pearl or
a snowball is still visible either way.


**The tabs say what they are.** **Fun** holds the snowballs now (Snowball Crotch
Spam, Snowball Gun, Snowballs Info, Snowballs Everywhere, Big Snowballs,
Snowball Spam), and **Troll** carries the troll weapons (Fling Gun, Crash Gun,
Kick Gun, Kick Info, Crash All). Each entry is moved, not copied, so one switch
is on in one place.

**Fling Gun did nothing at all.** It pushed a `Rigidbody` on the player it
aimed at, and a remote rig has no body here - its transform is written from the
network - so that force went nowhere. It throws the game's own snowball at that
player from your chest now, which is what knocks a player around in this game.
That throw is **client-sided**: you see it, and moving them needs the game's
networked throw event, which this client does not raise.

**Kicks and crashes are the host's.** Closing a player's connection is
`PhotonNetwork.CloseConnection`, and Photon only takes that from the master
client - there is no client-side call for it, and the only "no host kick" trick
is crashing their app, which I will not ship. Kick Gun, Crash Gun and Crash All
say **host only** in their tooltip, and the queue gives up with `Kick failed -
no host` instead of looking broken.


**The ball itself was the bug.** `createObject` made the object and then
**threw** on its rotation: `identityQuaternion` and `oneVector` are fields this
build may not answer, and a `null` handed to `set_rotation` ends the call after
the object was already made - so the pearl, the gun's beam and every ball the
mods throw died inside the factory, every time. Every step of it is guarded now,
with `[0,0,0]`, `[0,0,0,1]` and `[1,1,1]` when a value is missing.

**The guns throw a ball you can see.** A ball that was given a velocity through
a `Rigidbody` this build may not give it never moved, and one that never moved
was a dot inside your hand. The snowball is a white ball now, carried by hand in
`snowballBallsTick` from the frame itself: it flies with gravity, it keeps going
after the gun is switched off, it is let go after twelve seconds, and never more
than forty are in the air. The game's own pooled projectile is still thrown
alongside it when the build answers it.

**Fling Gun, Snowball Gun and Crash Gun aim like the other guns.** All three
draw the same beam and aim through `gunAimRig(ray, "right")`, and none of them
dies when the beam cannot be drawn: with nothing aimed at, the ball goes where
the hand points, so the trigger always throws one. Crash Gun kicks as host and
throws a burst of snowballs at the aimed player when you are not, because
closing a connection is the host's call.


**Snowball Spam is on the right trigger.** Hold the trigger: a snowball is
thrown from the right hand every 0.15 s, where you aim - or straight down the
hand when the beam cannot be drawn. It used to broadcast hand tap 85, which is
a sound and not a snowball at all.

**A snowball is the game's own snowball now.** Every gun clones the snowball
the rig holds for that hand (the rig's own throwable, then
`SnowballMaker.rightHandInstance.snowballs`), switches it on, and takes the
throwable script off the clone so nothing can pull it back into the hand - then
the clone is carried by hand from frame to frame. What flies is that mesh, not
a sphere of ours; the pooled projectile is tried next, and a white ball of the
client's is the last resort only, when the build has no snowball to clone.


**Anti Report: it no longer takes the app down on a lobby change.** The press
hook looked the reporting player up **inside** Photon's own event dispatch - a
`FindObjectsOfType` walk of a scene that was being torn down - and the watch
then read the report button's scoreboard lines from the room that had just been
freed. That is a native crash, not an error this script can catch. Now:

- the hook only keeps the **actor number** of the press (one field read), and
  the rig behind it is looked up a frame later, on the frame itself,
- a rig, a scoreboard line, its player and a report button are all checked
  with `liveUnity` before anything is read or called on them, so an object from
  the lobby that was freed is skipped instead of used,
- a lobby change clears the press that was being resolved, and the board scan
  waits two seconds for the next room's scoreboard instead of reading the old
  one on the first frame - which is the "every other lobby" crash,
- nothing is read at all while the game is leaving or building a room.


**Snowballs are the game's own throw now, not a copy of ours.** A throw calls
the game's **own throw method** on the snowball in your hand - the method the
game runs when one leaves it, found by name and by a velocity as its first
parameter (`Throw`, `Launch` or `Release`, with one to three arguments). The
game sends that throw itself, so it is **server-sided**: everyone in the room
sees it, and it is the game's snowball, not a sphere of the client's.
**Snowballs Info** prints `throw <name>/<args>` - the method it found, or
`NONE` when this build answers none of them; then the game's snowball is
cloned, then its pooled projectile, and a ball of the client's only last.

**Snowball Spam is a throw from the palm.** Hold the right trigger and the
game's snowball leaves your right hand every 0.15 s, straight out of the palm
along the hand with a little lift. No beam, no aim and no grab - it is not a
gun any more.


**The throw is looked for on the whole class, not just its own body.** A
class's method list says nothing about the class it derives from, and a throw
is as likely to sit on the throwable's base - so the search walks the class
and its parents, keeps one argument (a velocity alone, the one that can be
aimed) first, then two and three, and a throw that takes no velocity last.


**Server-sided snowballs: the game's own throw event is what is sent now.** A
snowball in the hand carries its own throw event, and the game sends that
event on a channel the whole room listens to - every client builds the same
snowball from it. That is the only thing that puts a real snowball in front of
everyone, so the mods raise that event themselves, in the game's own shape and
order: the event's own id, the place, the velocity and the projectile index,
on `PhotonEvent.PHOTON_EVENT_CODE` with `ReceiverGroup.All` and
`SendOptions.SendReliable`.

- **Snowballs Info** now prints `server N` (how many went out as the game's own
  event) and `event <code>` (the channel, or `NONE`), so one line says whether
  the room is seeing them,
- when the event cannot be built, nothing is sent at all - a failure is silent
  here rather than an error in someone else's event handler - and the throw
  falls back to the game's own method, then its cloned snowball, then the
  pooled projectile, and our own ball only last.

**Snowball Spam sends that same server-sided throw from the palm**, on the
right trigger, every 0.15 s, with no beam and no aim.


**The event goes out on `PhotonNetwork`, not on the client.** `RaiseEvent` is
the static network class's call: the client handle this build resolves through
`photonNet()` has no such method, and raising it there would have thrown every
time. The send options are the game's own `SendOptions.SendReliable`, and the
receivers are the whole room.


**The values are boxed the way this script already boxes a float.** `new()` on a
value type's class hands back a boxed instance, and its own fields are written
into it - `Vector3.new()` with `x`/`y`/`z`, and `System.Int32.new()` with
`m_value`. That is the same pattern the colour RPC has used all along, so no
bridge API beyond class, field and new is asked for.


**Two settings you set from the menu: `Snowball Rate` and `Snowball Power`.**
Both sit in **Fun** with the snowballs, cycle on a press, and show the value in
use in their own label:

- **Snowball Rate** - the seconds between two throws: 1, 0.5, 0.3, 0.2, 0.15,
  0.1, 0.05, 0.02. One press changes Snowball Spam, Snowball Gun, Snowball
  Crotch Spam, the Fling Gun and the Crash Gun together, because they all fire
  on that interval,
- **Snowball Power** - the speed a snowball leaves the hand with: 6, 10, 14,
  18, 25, 35, 50. It is the velocity handed to the game's own throw, and the
  crotch spam throws at half of it, since that one goes up as well as forward.

The label reads `Snowball Rate: 0.15s` / `Snowball Power: 25`, and a
notification repeats it, so the setting is readable without opening anything.


**The game's own projectile never launched: a JS `null` was handed to a native
call.** `SlingshotProjectile.Launch` takes the owner as a `NetPlayer`, and a
plain `null` for a pointer parameter is rejected by Frida itself - the call
threw before it did anything, so the pool made a snowball on every throw and
it was never launched. Every throw then fell through to a ball of the client's,
which is the white ball you saw. The owner is a real null pointer now
(`ptr(0)`), which is the same "no owner" the game's own local launch uses.

The order is the game's own first, too: its throw event, its throw method, its
pooled projectile - the game's own mesh with the game's own flight - and only
then its snowball cloned, and the client's own ball last. Nothing of the
client's is thrown while any of the game's answers.


**The snowball is found even when the rig's dock and the maker are not.** The
game keeps a snowball switched **off** until one is picked up, and
`FindObjectsOfType` without its second argument skips exactly those - which is
why every lookup of this menu answered nothing. It now asks the overload that
takes a bool (`FindObjectsOfType(Type, true)`), so switched off throwables are
in the list as well, with the plain generic call as the fallback for a build
without that overload. If a build names neither the rig's dock nor the maker,
the first throwable in the scene is the one thrown - it is the game's own
snowball either way.


**The null pointer goes through `globalThis`.** `ptr` is Frida's own global, not
this file's, so the lint pass read it as an undefined name and failed the
`check` job while the release passed. Reaching it as `globalThis.ptr(0)` keeps
the same value and stops a false failure in the check.


**The pool's `Instantiate` is picked by its parameter types.** `ObjectPools` has
two of them that take two arguments - one for an object prefab, one for a
prefab hash - and picking by the count alone hands the hash to the one that
wants a pointer. The hash's own overload is asked for by name
(`overload("System.Int32", "System.Boolean")`) and the plain two-argument call
is only the fallback.


**The snowball is found by its object name now.** The menu you linked does
exactly what this one does - clone a `Snowball` if one can be found, else a
white sphere - and the difference is how it finds it: by the object's **name**,
not by its class. `Resources.FindObjectsOfTypeAll` hands over everything the
game has loaded, switched off prefabs included, and the object called
`Snowball` in that set is the game's own snowball whatever its class is named.
That one is cloned, switched on, given a body when its prefab has none, and
thrown at the velocity of the throw - its own mesh, not a sphere of ours.

A ball with a body of the game's own is flown by the game's physics and the
hand flight leaves it alone; one without is carried by hand as before. Both are
let go after twelve seconds, and never more than forty are in the air.


**Snowballs Info names the template.** The line now carries
`template yes` or `template NONE`: that is the game's own snowball, found by
its object name in everything the game has loaded. `yes` means the real
snowball is there to clone, `NONE` means this build loads none under that
name - and then the line's `own N` is what you are seeing instead.


**When the game's snowball is found, the throw is server-sided.** A snowball
found on the hand, or on the object the game loaded under that name, carries
the throwable the event lives on - so the event is raised first now, and that
is the throw the whole room rebuilds. The local throws are only reached when
the build answers none of that.

The event's index is the game's own too: `ProjectileTracker.
AddAndIncrementLocalProjectile` registers the throw and hands back the number
the event carries, so every client rebuilds the same snowball from it. A
number made up here is a snowball the room cannot rebuild.

`Snowballs Info` carries it all in one line: `template yes/NONE` says whether
the game's snowball was found by name, `server N` says how many throws went
out as that event, `event <code>` says the channel, and `own N` says how many
of the client's were used because nothing of the game's answered.


**The server-sided attempt is pulled: it crashed the app.** Two parts of it
could not be safe on a build they were not written for:

- `ProjectileTracker.AddAndIncrementLocalProjectile` was handed a component
  built on a bare `GameObject`, and the game keeps what it is given - a holder
  that is destroyed afterwards is a reference the game reads later, which is a
  native crash,
- the throw event's payload was assembled here and raised on the game's own
  channel with values this bridge boxes; a payload the game cannot rebuild is
  a crash in the client that receives it, your own included.

Neither is called now. The throw is the game's own throw method, then its
pooled projectile, then its own snowball cloned - by the hand, or by the name
the game loaded it under - and a ball of the client's only when none of those
answers.

A server-sided snowball *is* the game's own throw event, and that is where
this stands: I cannot check a payload against the real one without taking your
app down again, so it stays off until I can.


**The trigger's freeze: a walk of everything the game has loaded, on every
throw.** The snowball was looked for by name in `Resources.FindObjectsOfTypeAll`
- tens of thousands of objects, each one a call into the game to read its name -
and a build where nothing matches re-ran that walk on the next throw, and the
next. That is the lag that left you unable to do anything when the trigger was
pulled.

- the scene's own object is tried by its **exact name** first
  (`GameObject.Find("Snowball")`), which is one lookup and not a walk,
- the loaded set is walked **once**, and a miss is remembered for half a
  minute instead of being asked again on the next throw,
- the walk stops at the first match instead of scoring every name,
- the walk of every throwable in the scene is done every fifteen seconds, not
  every two,

and the throw itself no longer calls into the game at all: its throw method,
its pool and its event are all off that path, so what a trigger does is clone
the game's own snowball - the object in the hand, or the one the game loaded
under that name - give it a body and a velocity, and nothing else.


**The clone's throwable script is taken off on every throw as well.** That
script's authority call (`SetSizeLevelAuthority`) is a network call, and it was
made once per clone - on the trigger, at seven a second. The clone comes on
with its own object, so the script goes at once and nothing is called but
`Instantiate`, `SetActive`, the position and the velocity.


**The download is `lilbobsclient.js` again.** The release uploaded the file
under a display name with a capital in it (`Lilbobsclient.js`), which is what
renamed every download. The asset now goes up under the file's own name, so
what you get is `lilbobsclient.js` again.


**A clone whose renderers are off is a throw that does nothing.** The game
switches a snowball's renderers off together with the snowball, and a clone
carries that state: `SetActive` on the object switched the object on, but every
`Renderer` inside it stayed off - so the snowball was there, flying, and
invisible. That is exactly "I pull the trigger and nothing happens".

`snowballShowRenderers` switches on every renderer on the clone and under it
(`GetComponentsInChildren<Renderer>()`), and both clones go through it - the
one taken from the hand and the one found by name. Nothing of the game's is
called to do it: it is the same kind of call the menu already uses.


**Snowball Spam is the game's own pickup now.** Holding the right trigger
switches the snowball in your hand on with the game's own call - the same one
grabbing a snowball off the ground makes - so it is in your hand like a
picked-up one. Letting go is the game's own throw: the game sends it, so it is
server-sided and everyone in the room sees it, with no host and nothing built
by this client.

That is the one route to a real server-sided snowball that exists in this game:
the player throws it. A throw this client makes cannot be server-sided, and
the game's own event for it is the thing that took your app down.


**The game's own throw runs now: it was never really called.** The throw calls
were collected off the **class**, and the bridge refuses to invoke an instance
method taken off its class - there is no object behind it - so that call threw
before it reached the game and every throw fell through to a clone. The calls
are bound to the snowball in your hand now (`t.method(name, argc)`), so the
game's own throw is what goes out, at the velocity the throw is.

**Snowball Spam fires again, at the rate and the power you set.** Holding the
right trigger picks a snowball up into the hand with the game's own call and
sends one out of the palm every `Snowball Rate`, at `Snowball Power` - so those
two buttons do what their labels say again. The pickup is the game's, the throw
is the game's when it answers, and a clone only when it does not.


**The pickup works again after a minute: the rig is left alone.** Holding the
trigger poked the game's own snowball on the rig seven times a second - the
pickup call and its throw method - and that is what used the game's snowballs
up until none could be picked up at all. Nothing on the rig is poked by a throw
now:

- **Snowball Spam** is the game's own pickup and nothing else, once per press
  of the trigger: the snowball is in your hand the way one grabbed off the
  ground is, and the game throws it when you let go - server-sided,
- a throw of the guns clones the game's snowball and touches nothing on the
  rig: the one in the hand is never switched, never thrown and never spent.


**The pickup is once per press now, not once per frame.** The last build
guarded the spam on the trigger but not on the press: the game's own pickup call
ran on **every frame** the trigger was held - about seventy a second - and that
is what used the game's snowballs up until none were left to pick up. It runs
once when the trigger goes down, and not again until it is let go.


**Everything leaves the right hand now.** The Fling Gun and the Crash Gun
threw from your chest (`headCollider`) - a snowball from the wrong place, and
not where the beam comes from. Both throw from the right hand now, which is
where the Snowball Gun, the spam's pickup and the beam already were.


**From the log: the maker has no `snowballs` field, and the scene has five
throwables.** Two of its lines named the problem exactly:

- `snowball maker: couldn't find non-static field snowballs in hierarchy of
  class SnowballMaker` - the maker's own storage is not called `snowballs` on
  this build, so every path through it threw, and the rig's dock answered
  nothing either,
- `snowballs: 5 throwable(s) in the scene` - `SnowballThrowable` and the
  include-inactive finder both work.

So a throw was cloning the **first** of those five, which is not the one in
your hand: the five are one per rig plus the templates. It now takes the one
**nearest the right hand**, and the maker is asked without an error
(`tryField`).

**The renderer walk skipped inactive children.** `GetComponentsInChildren`
without its bool leaves out every renderer on a child the game switched off,
and that is exactly where a snowball's mesh sits, so a clone came out with
everything still off. It passes `true` now, with the plain walk as fallback.

**The anti-report noise in the log is gone too.** The board was walked every
3.5 s, and its line printed on every walk even when the count had not changed:
the walk is every 10 s, and the line only prints when the count changes.


**Hold grip and it launches snowballs forwards.** Snowballs Everywhere picks
the snowball up with the game's own call while that hand grabs, and now throws
it forwards too: one out of the palm along the hand every `Snowball Rate`, at
`Snowball Power`, for as long as the grip is held. Both hands do it.

**The game's own throw goes out with every throw.** When a snowball is in the
hand, the game's own throw is called on it as well as the clone - that is the
one the whole room renders - so a throw is server-sided when this build answers
that call, and the clone is what you see when it does not. Neither stops the
other, which is why nothing went out before: the game's call used to decide
whether a ball was thrown at all.


**Entirely server-sided: nothing of the client's is thrown any more.** A throw
is the game's own throw on the snowball in your hand, and **only** that. The
clone and the client's own ball are off that path: a clone is this client's
alone, so it is not a server-sided snowball, and it is no longer thrown when
the game's own throw answers nothing.

That leaves one honest outcome, and the Info line names it: `game N` climbing
means the throws are the game's own and the room renders them; `throw NONE`
means this build has no throw method for me to call, and then **nothing** is
thrown - which is the truth rather than a white ball of mine.

The grip's pickup is still the game's own call, so letting go is still a real
throw by the game even when it answers no method.
