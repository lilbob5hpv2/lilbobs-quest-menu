The report watch asks every class this build keeps a board on, drops the panel
that sits on you, and reaches twice as far. Download `lilbobsclient.js` below
and load it with Frida.

**Why Board Watch and Anti Report did nothing.** The watch was reduced to
asking **one** class for the board - `GorillaReportButton` - and on your build
that class has no instances, so no anchor was ever found and nothing could
fire. The single point your old log showed came from the walk over every
report class, and that walk was removed when the lag was fixed.

Now:

- every class this build could carry a board on is asked: the button, the
  scoreboard, `GorillaScoreboardTotalUpdater`, `GorillaMetaReport`, and every
  class with "scoreboard" or "report" in its name - resolved **once**,
- an object of one of them within **0.8 m of your own hands** is dropped: that
  is a panel on you, not a board in the room, and watching it is why the old
  point fired at random. Your head is not used for that - a board you are
  standing at is often a metre from it.
- a class that answers nothing twice is skipped, and every tenth scan all of
  them are asked again, so a board that appears once the room fills up is
  still found,
- the reach is **twice what it was**: hands 1.0 m, head 1.2 m, chest 1.6 m.
  The chest is the rig lifted 1.25 m, so a player standing at the board is
  inside it.

**The log now names the anchor.** Each class that has objects says
`[mods] anti report: NAME -> N object(s)` once, and each scan says
`[mods] anti report: N report button(s), first at x, y, z`. Report Watch Info
shows the same. If it says `0 button(s)`, that line is what tells me the board
is not a `GorillaReportButton` object on your build - paste those two lines.

**Everything else is in:** the forced kick-out, the host-first kick queue, the
beam aim, the Tag Gun's one-flush tagging, the no-clip fly, the soundboard
fixes.

Load it in Frida, then press the menu button as usual.
