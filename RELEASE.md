The whole cosmetic catalogue can be unlocked the way the game keeps it,
saved across restarts. Download `lilbobsclient.js` below - **v1.8.2** - and
load it with Frida. (v1.8.1 was published with a syntax error in the tab
list and does not load: skip it.)

**New: All Cosmetics (Server)** in the cosmetics category. It fills the list
the game's own cosmetics controller keeps for the wardrobe and asks it to
update:

- the controller's whole catalogue is read from the game itself,
- the **unlocked list is filled with every cosmetic** and the controller is
  asked to update, exactly as it does when you buy one,
- every "is this unlocked / can I wear it" call on the controller answers
  **yes** while the toggle is on (and the real answer when it is off - the
  hook is never reverted, since reverting a replaced body leaves the
  trampoline it installed behind),
- so the wardrobe shows everything owned and **other players see what you
  wear**, because the game writes your worn set into your Photon player
  properties itself.

**It is saved**, not lost on a restart: the choice goes into `PlayerPrefs`,
and it is applied again on the first frame the controller exists in the next
launch, then kept alive every five seconds (the game refills that list from
your account after a join or a purchase).

**All Cosmetics Info** says whether the controller and its catalogue were
found, how many cosmetics it knows, and whether the toggle is on, kept and
saved - that line is what tells a build where the controller is named
otherwise.

**Honest about "server-sided":** nothing is sent to PlayFab, so the cosmetics
are not unlocked *on your account* - that is a server operation a client mod
cannot make. What this does is make the game treat every one of them as owned
while the menu runs, and it applies itself again after the game is restarted.

Load it in Frida, then press the menu button as usual.
