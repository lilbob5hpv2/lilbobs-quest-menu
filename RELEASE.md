Anti Report now reacts to anyone close to a report button, and there is a host
lockdown that keeps the lobby instead of emptying it. Download
`lilbobsclient.js` below and load it with Frida.

**It reacts to proximity, not to a press.** Nothing about another player's
press is on the wire - their client posts it to the server - so the trigger is
how close a player is to a report button: both **hands** (0.6 m), the **head**
(0.75 m) and the **chest**, the rig lifted 1.25 m along its own up axis
(1.1 m). The chest is read every frame; hands and head only for a player
within 2.5 m, so it is still one call per player a frame.

**New: Anti Ban (Host).** This is what a PC menu's anti-ban does, and the
reason theirs feels reliable:

- takes the **host** and keeps it - asked for again every 400 ms if it is lost,
- keeps the room **closed to joins** - set again every 2 s, so a player who is
  not in the room cannot report what happens in it,
- **kicks** anyone who walks up to a report button, before they press it,
- and the lobby **stays** - you do not lose it, the reporter does.

Turn it off and the room is opened again: it was this button that closed it.

**Anti Report and Anti Ban share one watch**, so they cannot fight over the
board. With both on, the reporter is kicked and you leave anyway. With Anti
Report alone, the player at the board is kicked on the way out when you
already hold the host, and you leave.

**The leave is checked, not assumed.** `ReturnToSinglePlayer`, then its static,
then `LeaveRoom(false)`, then `LeaveRoom()`, then `Disconnect()` - one at a
time, 700 ms apart, each only while the room is still there, giving up after
4.5 s and saying so. PUN answers a call whether or not the room goes, which is
why the old code only worked some of the time.

**Report Watch Info** now also says which reaction is armed and whether you
hold the host: `leave + host kick, 6 button(s), 8 player(s), nearest 0.42m,
host`.

**Still in this build:** the third-play soundboard crash fix, the faster
adaptive load, the mic-level Volume and the file-level monitor, the Kick Gun,
the disconnect quiet and the real leave.

Load it in Frida, then press the menu button as usual.
