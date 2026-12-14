The Tag Gun stops storming the network, the Kick Gun and Crash All go
through a real host-first kick queue, and a rig that hid its net player is
found again. Download `lilbobsclient.js` below and load it with Frida.

**Fixed: the Tag Gun lag.** Every tag moved your networked rig under the
target and then flushed **every networked view three times** (`RunViewUpdate`)
with `SendAllOutgoingCommands` two or three more times around it - and the gun
repeats twice a second while the trigger is held. That is the lag. Now a tag on
someone **already within tag range moves nothing and flushes nothing**; a far
target is the only case that moves the rig, and that flushes once each way.
**Tag All** tags **one player a frame** instead of all of them in one frame.

**Fixed: the Tag Gun finding nobody.** Two guns bailed out when the beam hit
nothing (`if (!ray) return`) before the aim was ever read, so a beam that hit
a wall instead of a player did nothing. Both now read the beam's own line, and
the net player behind a rig is found a third way: its view's actor number,
then `NetworkSystem.GetPlayer`, for a build that renamed the creator field.

**The aim is wider, and it reads the fields this build has.** The hands are
read from the rig's `leftHandTransform` / `rightHandTransform` as well as its
`leftHand` / `rightHand` VRMap (the punch mod in the old menu reads the
transform, so this build keeps it), the head from `head` / `headTransform`,
and the rig itself is lifted to head height as one more point. The beam's
reach is **0.9 m** instead of 0.5 - a beam on the head is about half a metre
from the chest, and half a metre could not call that a hit.

**Fixed: the Kick Gun and Crash All.** Both now go through **one kick queue**:

- the host is asked for every frame until it lands (`SetMasterClient`, which
  PUN only answers while you are *not* the master),
- then one player is closed every 250 ms, ten seconds of grace,
- the log names each one: `Kick: NAME closed, N left`, or `Kick: NAME refused`.

Crash All used to try every player in one frame without asking for the host at
all - which is why it reported `closed 0` every time. The Kick Gun used to
give up after 5 s with one message; it now says what happened per player.

**Still in:** the beam aim for all fourteen guns, the report watch that no
longer walks the scene, the forced kick-out at the board, the anti-ban host
lockdown, the no-clip fly, the one-shot Spoof ID and the soundboard fixes.

Load it in Frida, then press the menu button as usual.
