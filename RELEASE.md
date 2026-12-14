Disconnect leaves the lobby and no longer takes the app down with it, and
Anti Report takes you out the moment anyone comes near a report button.
Download `lilbobsclient.js` below and load it with Frida.

**Fixed: the crash on Disconnect.** v1.6.5 made the button leave for real,
and a real leave unloads the lobby scene: every rig, the player the mods hold
and everything they built go with it. The mods kept running through those
frames, the menu kept drawing, and the first mod that read a rig the game had
just freed killed the app. Now the whole script goes quiet from the press until
the game has landed in the next scene: the mods, the rig lookups, the menu and
the wrist anchoring all stop, and the leave is the last thing the frame does
instead of the first.

- The quiet ends when the room name goes empty and another 700 ms has passed,
  which is the scene that replaced the lobby. It never runs past 1.2 s on a
  leave that did not take, and never past 5 s at all, so a scene that hangs
  cannot leave the menu switched off.
- The mods were paused before the leave and are started again one per frame
  once the quiet is over, as they are on any room change.
- The notification is written before the leave, not after it.
- Every step of the leave is still logged with the one that worked:
  `[Lilbobs] left: NetworkSystem.ReturnToSinglePlayer`, then `LeaveRoom`,
  then `LeaveRoom()`, then `Disconnect()`.

**Anti Report** (from v1.6.5) reads every other player's body, head and both
hands and leaves the room when one of them comes within 0.6 m of a report
button. It stays armed through every lobby, drops any report sent from this
client, and leaves on a report that names you. Board Watch keeps its old
behaviour - the board only, off after one leave - on the same watch.

**Also in this build**

- The soundboard fixes from v1.6.4 are in: one buffer, decoded a block a frame.
- The mod fixes from v1.6.2 are in: the frame driver, the class lookups, the
  guns, the four ESP mods, Vibrate All, Ghost Monkey, the name tags.

Load it in Frida, then press the menu button as usual.
