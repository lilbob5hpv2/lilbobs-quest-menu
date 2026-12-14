The guns find the player they are pointed at, Spoof ID renames you once
instead of every frame, and the report-button hook no longer fills the log
with misses. Download `lilbobsclient.js` below and load it with Frida.

**Fixed: "not aimed at a remote player" while you were aiming at one.** Every
gun asked the collider its ray hit for a VRRig in that collider's parents, and
on this build a player's own colliders are not under their VRRig - the hit
belongs to nothing the rig can be reached from, so the answer was always
nothing. The aim is read off the **beam itself** now, with the collider check
still first:

- the hit's rig, when it has one (unchanged),
- otherwise the beam's line, and the nearest head or hand to it within 0.5 m,
  in front of you and up to 100 m out.

All fourteen guns that aim at a player go through it - Kick Gun, Tag Gun, TP
Gun, ID Gun, Mute Gun, Slow Gun, Freeze Gun, Untag Gun, Follow Gun, Lag Gun,
Confuse Gun and the rest - so they all aim where the beam points.

**Fixed: Spoof ID renamed you every frame.** It was registered as a toggle,
so switching it on ran it on every frame for the rest of the session (the log
in your paste is thousands of renames, and it ended in an access violation
when the player object was freed). It is a one-shot now, and it refuses to
rename twice inside a second.

**Fixed: ten "can't hook PressedReportButton" lines.** The report hook was
tried on every class with "report" in its name, and every class that does not
carry the call logged an error. Only the class that has it is hooked now.

**Still in this build:** the forced kick-out on the report board, the anti-ban
host lockdown, the no-clip fly variants, the third-play soundboard crash fix,
the faster adaptive load, the mic-level Volume, the Kick Gun's host-first kick
and the disconnect quiet.

Load it in Frida, then press the menu button as usual.

v1.7.3 is v1.7.2 with one line put right: the new aim helper called itself
before it fell back to the beam, so a gun that used it would have recursed.
Nothing else changed.
