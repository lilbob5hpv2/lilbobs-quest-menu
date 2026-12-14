Anti Report now watches what a report is actually pressed with, and the leave
it fires is checked instead of assumed. Download `lilbobsclient.js` below and
load it with Frida.

**Why it only worked some of the time.** Two separate faults, both fixed:

1. **It was watching the wrong point of a player.** The distance was taken
   from the rig's own position, which sits on the **floor**. A report button
   is about a metre above the floor, so the vertical gap alone was wider than
   the 0.6 m reach - the watch could only fire if someone stood *on* the
   board. It now reads, for every other player: both **hands** (a press is a
   hand on the button, 0.6 m), the **head** (leaning over the board, 0.75 m),
   and the **chest** (the rig lifted 1.25 m along its own up axis, 1.1 m for
   standing at the board). The chest is read every frame; the hands and head
   only for a player within 2.5 m of a button, so the frame is still one call
   per player.

2. **The leave took any answer as a leave.** PUN answers a call whether or not
   the room actually goes, and the old code returned on the first answer. The
   leave is now stepped and read back: `ReturnToSinglePlayer`, then its static,
   then `LeaveRoom(false)`, then `LeaveRoom()`, then `Disconnect()` - one at a
   time, 700 ms apart, each only while the room is still there, giving up
   after 4.5 s with a message instead of silently staying in the lobby.

**Also in this fix**

- The board is found four ways: the button component, the scoreboard rows, any
  class this build names a report on, and any collider whose object says
  report. It keeps looking every half second while none is found, instead of
  stopping at one scan.
- **Report Watch Info** (Safety tab) prints what the watch is reading right
  now: buttons found, players watched, distance to the nearest. "No button"
  means the board was never found; a distance over 1.1 m means nobody is at it.
- The report hooks are unchanged: a report fired from this client is dropped,
  and one that names you leaves.

**Still in this build**

- The third-play soundboard crash fix and the faster load from v1.6.8, the
  mic-level Volume, the local file level, the Kick Gun, the disconnect quiet,
  the real leave, the soundboard memory fixes and the mod fixes.

Load it in Frida, then press the menu button as usual.
