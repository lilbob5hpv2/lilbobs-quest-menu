Board Watch and Anti Report no longer hitch the game: the watch stops walking
the scene. Download `lilbobsclient.js` below and load it with Frida.

**Why it lagged that hard.** Every scan did **three whole-scene walks** - every
class in every assembly looking for one named "report", every MeshCollider in
the room, then the whole scene again for the board object - and on a build
where the report button has no instances (yours: `GorillaReportButton` is in
the build, no objects) the first walk always found nothing and the scan ran
again **half a second later**. Two of those walks a second is the hitch you
felt with the watch armed.

Now:

- the button class is **resolved once** and kept,
- the board object is **kept while it lives** and only looked for again when
  its handle is dead - the board does not move,
- a class that answered nothing three times is **not asked again** (the report
  button has no instances on this build), so nothing walks the scene for it,
- the collider walk is gone entirely,
- the board is scanned **every three seconds**, not every half second,
- the rig list is refreshed every **45** frames, not 20,
- each player's up axis is read with the rig list, not on every frame: the
  frame now reads one position per player and nothing else, and the hands and
  head only for a player within 2.5 m of a button.

The log says what it resolved once: `[mods] anti report class: … (resolved
once)`, then `[mods] anti report: N report button(s)` every three seconds.

**Everything else from the last builds is in:** the beam aim for all fourteen
guns, the forced kick-out at a report button, the anti-ban host lockdown, the
no-clip fly variants, the one-shot Spoof ID, the quiet report hooks, the
third-play soundboard crash fix, the faster adaptive load and the mic-level
Volume.

Load it in Frida, then press the menu button as usual.
