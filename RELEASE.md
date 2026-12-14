Anti Report now really kicks you out of the lobby, the Kick Gun finds the
player it is aimed at, and there is a no-clip version of every fly on the
menu. Download `lilbobsclient.js` below and load it with Frida.

**Anti Report: you are out, not asked to leave.** When anyone's hands, head or
chest come within reach of a report button, the lobby is left the way the game
leaves it, and if the room is still there 1.5 seconds later the connection is
dropped outright. A call that answers without leaving can no longer keep you in
the lobby - which is what "it works 25% of the time" was.

**Fixed: Kick Gun said "no connection for that player".** It only asked the
rig's own PhotonView for its owner, and on this build that view has none - it
is not the object the player is bound to. It now reads the actor number off
the view (owner, then creator) and off the net player, then finds the player
by that number three ways: the room's lookup, the room's player list, and its
player dictionary. The gun's kick itself is unchanged: host first, close on
the frame it lands, game-mode RPC as the fallback.

**New: no-clip fly, every variant.**

- **Noclip Fly** - hold A,
- **Noclip Trigger Fly** - hold left trigger,
- **Noclip Joystick Fly** - left stick to go, right stick up and down,
- **Noclip Iron Man** - A and X carry you along your hands.

Each one places the body instead of pushing it: physics is what makes flying
clip, so the body is set where it should be, its velocity is zeroed, and the
player's own rigidbody is told not to collide. That is four calls a frame and
one call when it is switched on or off - **not** a scan of every MeshCollider
in the scene per frame, which is what the old Noclip button does and what
makes a no-clip fly lag. Collisions come back when the last one is switched
off, and after a lobby change.

**Still in this build:** the anti-ban host lockdown (kick at the board, keep
the room closed), the third-play soundboard crash fix, the faster adaptive
load, the mic-level Volume and the file-level monitor, the disconnect quiet
and the real leave.

Load it in Frida, then press the menu button as usual.
