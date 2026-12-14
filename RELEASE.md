The Disconnect button leaves the lobby for real now, and Anti Report takes you
out the moment anyone comes near a report button or sends a report on you.
Download `lilbobsclient.js` below and load it with Frida.

**Fixed: Disconnect did nothing.** The button asked Photon to leave with
`LeaveRoom(true)`, which is the rejoin variant: it marks you inactive in the
room instead of leaving it. The button now leaves the way the game does,
`NetworkSystem.ReturnToSinglePlayer`, and falls back on `LeaveRoom(false)`,
then `LeaveRoom()`, then `Disconnect()` on a build that has none of those. Every
step is logged with the one that worked.

**Fixed: the leave could wait forever.** The leave is handed to the next frame
so it never runs inside the menu's own draw - doing that and closing the socket
in the same frame is what crashed the app before. That queue was drained after
the hand rig was looked up, so a throw in the rig lookup skipped the queue and
the button silently did nothing. The queue now drains first, on its own.

**Fixed: Anti Report.** It only hooked this client's own report button, so it
did nothing about anyone else reporting you. It now watches the room: every
other player's body, head and both hands are read, and the frame one of them
comes within 0.6 m of a report button the lobby is left. It reads the same
report board the old Board Watch used, at half a metre more, and it stays armed
through every lobby instead of switching itself off. A report fired from this
client is still dropped, and one that names you leaves the room.

**Board Watch** keeps its old behaviour - it watches the board and switches
itself off after one leave - on the same watch, so the two cannot fight over
the board.

**Also in this build**

- The leave stays one leave: a second one inside 4 seconds is dropped, since
  the room is still being left for a frame or two.
- A room change arms the watch again instead of scanning the board twice or
  announcing it twice.
- The report hooks are installed once; a room change used to hook `SendReport`
  again on top of the hook already there.
- The board is scanned every 3 seconds, not every 10, and the rig list every
  30 frames, so a lobby with 10 players still reads 30 positions a frame.
- The soundboard fixes from v1.6.4 and the mod fixes from v1.6.2 are all still
  in.

Load it in Frida, then press the menu button as usual.
