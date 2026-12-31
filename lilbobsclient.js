// ---- on-device logs -----------------------------------------------------------
// What v1.6.3 fixes (the soundboard crashed the app on play, and hitched the
// game doing it):
//
//   1. The crash. Playing a sound read the whole file, decoded every sample, ran
//      a levelling pass over all of them, read them all back into JS again to
//      resample them for the voice channel, and copied them into a second clip -
//      five full-size buffers of the same track alive at once, on top of the
//      clip's own. A three-minute wav asked for well over a hundred megabytes in
//      one frame, and the app was killed for it. There is one buffer now: the
//      clip's own array, filled a block at a time. Everything else is read one
//      block at a time, resampled on the way in, and dropped. A track is capped
//      at 30 seconds and 4 million samples, which is what a soundboard sound is.
//   2. The lag. The same work ran inside the game's own LateUpdate: millions of
//      samples converted, levelled and resampled before the frame could end, so
//      the game froze for a second or more every time a sound was pressed. It is
//      a job now - 128k samples a frame, a few milliseconds - and the frame after
//      the press is normal. A 30-second track is loaded in about half a second
//      without a visible hitch.
//   3. The microphone route no longer reads the whole clip back to resample it:
//      the mono track at the mike clip's own rate is built while the file is
//      being decoded, from the samples already in hand.
//   4. The voice clip is filled the same way, block by block, from the clip's own
//      array: no GetData readback, no second Float32Array the size of the track.
//   5. A stop, a new track or a failed block drops the job and destroys the clip
//      it was filling, instead of leaving it to the GC.
//
// What v1.6.2 fixes (the build before that one passed syntax and lint and still
// had every one of these, which is why the menu looked fine and nothing in it
// worked):
//
//   1. Every mod was dead when the menu loaded before the game had built its
//      player object. The per-frame hook was resolved once at load; GTPlayer was
//      null then, so no hook was installed and not one mod ever ran for the rest
//      of the session. The hook is now attached as soon as the class answers,
//      retried from the frame loop, and never installed twice.
//   2. The class lookups at the top of the mod block were unguarded. A single
//      stripped or renamed assembly threw there, the throw was caught as
//      "Mods failed to load", and the whole mods half was dead with an empty
//      menu behind it. Every lookup now tolerates a missing class.
//   3. Every right-hand gun (Tag Gun, ID Gun, Kick Gun, Fling Gun, Slow Gun,
//      Freeze Gun, Untag Gun, Mute Gun, Jumpscare Gun, Report Gun, Follow Gun,
//      Lag Gun, Confuse Gun) threw on the first pull of the trigger:
//        - renderGun called op_Division / op_Addition / op_Multiply / op_Equality
//          and Lerp with no overload count, so the bridge looked for a
//          zero-argument version that does not exist;
//        - it walked the RaycastAll result with for...of, which an Il2Cpp array
//          does not answer, so it threw "not iterable" before the first hit;
//        - it dereferenced a null hand.
//      All three are fixed, and the left-hand gun got the same treatment.
//   4. The four ESP mods each walked the entire scene for VRRigs on their own
//      frame counter, and two of them shared one counter without ever advancing
//      it - so the pair ran every frame and reset each other's timing. All four
//      now read the one shared 150 ms rig list, which is what the frame time
//      was going on.
//   5. Vibrate All had its cooldown test the wrong way round and never sent
//      anything.
//   6. Ghost Monkey, the name tags and the soundboard's tab lookup dereferenced
//      objects a lobby change could have freed. Each is guarded now.
//   7. allRigList() could return null and every caller read .length off it; it
//      returns an empty list instead.
//
// The .ts beside this file is the older TypeScript source (v23) and is not what
// ships. This .js file is the client.
//
// The release workflow reads this one line to name the tag and the release, so a
// build can only ship under the number it says it is.
const CLIENT_VERSION = "1.11.71";
// ---- on-device logs -----------------------------------------------------------// Every console line is also written to a file in the game's own files folder,
// and a native crash writes a report there, so a run can be read off the
// headset without a computer. Each launch starts both files fresh.
const LOG_DIR = "/storage/emulated/0/Android/data/com.AnotherAxiom.GorillaTag/files";
const LOG_FILE = LOG_DIR + "/lilbobs-log.txt";
const CRASH_FILE = LOG_DIR + "/lilbobs-crash.txt";
const fileLog = (() => {
    const libc = (name, ret, args) => {
        const p = Module.findGlobalExportByName(name);
        return p ? new NativeFunction(p, ret, args) : null;
    };
    const c_open = libc("open", "int", ["pointer", "int", "int"]);
    const c_write = libc("write", "int", ["int", "pointer", "int"]);
    // O_WRONLY | O_CREAT | O_TRUNC, mode 0644
    const open = (path) => (c_open ? c_open(Memory.allocUtf8String(path), 577, 420) : -1);
    const logFd = open(LOG_FILE);
    const crashFd = open(CRASH_FILE);
    // UTF-8 byte length of a JS string (write() takes a byte count)
    function utf8Length(s) {
        let n = 0;
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            if (c < 0x80)
                n += 1;
            else if (c < 0x800)
                n += 2;
            else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
                n += 4;
                i++;
            }
            else
                n += 3;
        }
        return n;
    }
    // One buffer for every line. Memory.allocUtf8String made a new native
    // allocation per logged line and never freed it, so anything that logged
    // every frame was a leak that grew until the app died, with nothing in the
    // log to say why.
    const lineBuf = Memory.alloc(4096);
    function put(fd, text) {
        if (fd < 0 || !c_write)
            return;
        // the buffer is fixed, so a long line is cut rather than written past it
        const s = text.length > 1000 ? text.slice(0, 997) + "..." : text;
        try {
            lineBuf.writeUtf8String(s);
        }
        catch (_) {
            return;
        }
        c_write(fd, lineBuf, utf8Length(s));
    }

    function writeLine(fd, text) {
        put(fd, "[" + new Date().toTimeString().slice(0, 8) + "] " + text + "\n");
    }
    // A line that repeats (a mod failing every frame, a scene scan going wrong)
    // is written once every two seconds, and the file stops at 4 MB: a loop
    // cannot fill the card or spend every frame on a write.
    const FILE_LOG_MAX = 4 * 1024 * 1024;
    let fileWritten = 0, fileMuted = false, lastLine = "", lastLineAt = 0;
    const origLog = console.log;
    console.log = (...args) => {
        origLog(...args);
        try {
            const text = args.map((a) => String(a)).join(" ");
            const now = Date.now();
            if (fileMuted || (text === lastLine && now - lastLineAt < 2000))
                return;
            lastLine = text;
            lastLineAt = now;
            const line = "[" + new Date().toTimeString().slice(0, 8) + "] " + text + "\n";
            if (fileWritten > FILE_LOG_MAX) {
                fileMuted = true;
                put(logFd, "[log] file log stopped at 4 MB; the console keeps going\n");
                return;
            }
            fileWritten += utf8Length(line);
            put(logFd, line);
        }
        catch (_) { }
    };
    origLog("[log] file log: " + (logFd >= 0 ? LOG_FILE : "unavailable (could not open it)"));
    // A native crash (access violation, abort, illegal instruction...) is written
    // with its address and a symbolised backtrace; returning false keeps the
    // normal crash going after the report is saved.
    // ART raises SIGSEGV on purpose for Java null checks and catches it again,
    // and the VR runtime does the same; reporting those filled the log with
    // hundreds of "crashes" from a game that was still running. Only a fault in
    // the game's own native code is written down, and only a few of them.
    let crashReports = 0;
    Process.setExceptionHandler((details) => {
        try {
            const pc = details.context ? details.context.pc : null;
            if (pc == null)
                return false;
            let module = "";
            try {
                const mod = Process.findModuleByAddress(pc);
                module = mod ? mod.name : "";
            }
            catch (_) { }
            if (!/libil2cpp\.so|libunity\.so/i.test(module))
                return false;
            if (crashReports >= 8)
                return false;
            crashReports++;
            const lines = ["native crash: " + details.type + " at " + details.address + " in " + module];
            if (details.memory)
                lines.push("  memory " + details.memory.operation + " " + details.memory.address);
            // the step the script was in when it faulted, so a crash names the
            // mod or phase rather than only an address
            if (globalThis.__step)
                lines.push("  last step: " + globalThis.__step);
            lines.push("  pc " + details.context.pc + "  sp " + details.context.sp);
            lines.push("  backtrace:");
            for (const f of Thread.backtrace(details.context, Backtracer.ACCURATE))
                lines.push("    " + DebugSymbol.fromAddress(f).toString());
            writeLine(crashFd, lines.join("\n"));
            writeLine(logFd, "native crash: " + details.type + " at " + details.address + " in " + module +
                (globalThis.__step ? " while " + globalThis.__step : "") + " (see lilbobs-crash.txt)");
        }
        catch (_) { }
        return false;
    });
    return { logFd, crashFd };
})();
const MENU_TITLE = "Lilbobs Client";
const DISCORD_URL = "";
const MENU_VERSION = "v1.6.2";
const MENU_HOLD_X = false; // Open With -> Toggle X
const SHOW_LASER = true;
const THEME = "Yellow"; // base theme: the picture's dark pane, yellow controls
const ROW_LAYOUT = true; // rows only (Compact removed)
const WINDOW_WIDTH = 960;
const WINDOW_PATTERN = false;
const SPIRAL_SPIN = 30;
const SPIRAL_CENTER = 0.12;
const HUD_ENABLED = true;
const HUD_OFFSET = [0.30, 0.16, 1.0];
const HUD_FONT = 22;
const UI_SCALE = 0.00042;
const DEFAULT_SIZE = 149; // Menu Size % default
const WRIST_MENU = false; // Menu Position -> Floating
const WRIST_OFFSET = [0.12, 0.04, 0.02];
const ROUNDING = 7;
const PAGE_HEIGHT = 470;
const ALWAYS_ON_TOP = true;
const STABILIZE = true;
const SCROLL_SPEED = 900;
// How many frames may pass with nothing happening before the menu redraws
// itself anyway. Nothing on screen changes without input, so rebuilding every
// few frames was pure cost: at 20/40 the redraw only happens when the pointer
// moves or a value changes, and the frame time stays flat.
const UI_IDLE_RATE = 20;
const UI_STILL_RATE = 40;
const SHAPES = "mesh";
const SPAWN_DISTANCE = 0.45;
const RAY_PITCH_DEG = 0;
const TRIG_THRESH = 0.55;
const FONT_PREFERENCE = ["LiberationSans", "Roboto-Regular", "RobotoMono-Medium"];
const EXTRA_FRAME_HOOKS = ["HurricaneVR.Framework.Core.Player.HVRPlayerController",
    "UnityEngine.XR.Interaction.Toolkit.ActionBasedController", "UnityEngine.XR.Interaction.Toolkit.XRController",
    "UnityEngine.SpatialTracking.TrackedPoseDriver", "UnityEngine.InputSystem.XR.TrackedPoseDriver", "Valve.VR.SteamVR_Behaviour_Pose",
    "UnityEngine.EventSystems.EventSystem"];
const POINTER_MODE = "auto";
const OPEN_GESTURE = true;
const POKE_REACH = 0.06;
// the pointer and the cursor start at the fingers, not at the top of the hand
const FINGER_REACH = 0.09;
const CONTROLLER_COMPONENTS = [
    "UnityEngine.SpatialTracking.TrackedPoseDriver", "UnityEngine.InputSystem.XR.TrackedPoseDriver",
    "UnityEngine.XR.Interaction.Toolkit.ActionBasedController", "UnityEngine.XR.Interaction.Toolkit.XRController",
    "HurricaneVR.Framework.Core.Grabbers.HVRHandGrabber", "Valve.VR.SteamVR_Behaviour_Pose", "Autohand.Hand", "OVRGrabber",
];
const PLAYER_CLASS_CANDIDATES = ["GorillaLocomotion.GTPlayer", "Player"];
const PLAYER_HOOK_METHODS = ["LateUpdate", "Update"];
const HAND_MEMBERS = [
    ["get_leftHandAnchor", "get_rightHandAnchor"],
    ["leftHandTransform", "rightHandTransform"],
    ["get_LeftHand", "get_RightHand"],
    ["leftControllerTransform", "rightControllerTransform"],
];
function ref(v) { return { v }; }
const MOD_TABS = ["Suggested", "Movement", "Fun", "Tag", "Rig", "Visual", "FPS", "OP", "Master", "Safety", "Troll", "ESP", "Sound", "Computer"].map(title => ({ title, mods: [] }));
// ---- Computer tab state (written by the GT mod block, read by drawMenu) ----
const CI = {
    roomInput: { v: "" }, // text the user is typing for room join
    nameInput: { v: "" }, // text for name change
    screenCache: { v: "" }, // last read screen text
    currentRoom: { v: "" },
    // callbacks set by the mod block once Il2Cpp classes are resolved
    doJoinRoom: null,
    doSetName: null,
    doLeaveRoom: null,
    doQueueDef: null,
    doQueueMini: null,
    doQueueComp: null,
    doReadScreen: null,
    doStatus: null,
};
function onUpdate() { }
let MOD_ERROR = "";
let MOD_NOTIFY = () => { };
function drawMods(ui, mods) {
    if (MOD_ERROR) {
        ui.textColored([1, 0.45, 0.5, 1], "Mods failed to load: " + MOD_ERROR);
        return;
    }
    if (!mods.length) {
        ui.textDisabled("Loading...");
        return;
    }
    for (const m of mods) {
        if (!m.togglable) {
            if (ui.button(m.name)) {
                try {
                    m.run && m.run();
                    ui.notify(m.name);
                }
                catch (e) {
                    console.log("[mods] " + m.name + ": " + e);
                }
            }
            continue;
        }
        if (ui.checkbox(m.name, m.on, m.tip)) {
            m.enabled = m.on.v;
            // a mod the user switches on runs now, even if a lobby leave had
            // paused it and the queue had not reached it yet
            m.paused = false;
            try {
                if (m.enabled)
                    m.enable && m.enable();
                else
                    m.disable && m.disable();
            }
            catch (e) {
                console.log("[mods] " + m.name + (m.enabled ? " enable: " : " disable: ") + e);
            }
            ui.notify(m.name + (m.enabled ? " on" : " off"));
        }
    }
}
function drawComputerTab(ui) {
    // ---- current room banner ----
    ui.text("Room: " + (CI.currentRoom.v || "(none)"));
    ui.separator();
    // ---- join room ----
    ui.text("Join Room:");
    if (ui.inputText !== undefined) {
        ui.inputText("##room", CI.roomInput);
    }
    else {
        // fallback: show current value as disabled text (no inputText widget on this build)
        ui.textDisabled(CI.roomInput.v || "(type room in REPL: CI.roomInput.v = 'ROOM')");
    }
    if (ui.button("Join")) {
        const r = CI.roomInput.v.trim().toUpperCase();
        if (r && CI.doJoinRoom) {
            CI.doJoinRoom(r);
            ui.notify("Joining " + r);
        }
    }
    ui.sameLine();
    if (ui.button("Leave")) {
        if (CI.doLeaveRoom) {
            CI.doLeaveRoom();
            ui.notify("Left room");
        }
    }
    ui.separator();
    // ---- queue ----
    ui.text("Queue:");
    if (ui.button("DEFAULT")) {
        if (CI.doQueueDef) {
            CI.doQueueDef();
            ui.notify("Queue: DEFAULT");
        }
    }
    ui.sameLine();
    if (ui.button("MINIGAMES")) {
        if (CI.doQueueMini) {
            CI.doQueueMini();
            ui.notify("Queue: MINIGAMES");
        }
    }
    ui.sameLine();
    if (ui.button("COMPETITIVE")) {
        if (CI.doQueueComp) {
            CI.doQueueComp();
            ui.notify("Queue: COMPETITIVE");
        }
    }
    ui.separator();
    // ---- name change ----
    ui.text("Set Name:");
    if (ui.inputText !== undefined) {
        ui.inputText("##name", CI.nameInput);
    }
    else {
        ui.textDisabled(CI.nameInput.v || "(type in REPL: CI.nameInput.v = 'NAME')");
    }
    if (ui.button("Apply Name")) {
        const n = CI.nameInput.v.trim();
        if (n && CI.doSetName) {
            CI.doSetName(n);
            ui.notify("Name: " + n);
        }
    }
    ui.separator();
    // ---- screen readout ----
    if (ui.button("Read Screen")) {
        if (CI.doReadScreen) {
            CI.screenCache.v = CI.doReadScreen();
        }
    }
    if (CI.screenCache.v) {
        ui.textDisabled(CI.screenCache.v.substring(0, 120));
    }
}
// Which page the category strip has selected: a category, then Info, then Settings.
let menuSel = 0;
function drawMenu(ui) {
    MOD_NOTIFY = ui.notify;
    if (!ui.begin(MENU_TITLE))
        return;
    // The categories sit in a strip across the top and the page under it, which
    // is the layout of the panel in the reference picture.
    const infoSel = MOD_TABS.length, setSel = MOD_TABS.length + 1;
    ui.catBarBegin();
    const prevSel = menuSel;
    for (let i = 0; i < MOD_TABS.length; i++)
        if (ui.catBarItem(MOD_TABS[i].title, menuSel === i))
            menuSel = i;
    if (ui.catBarItem("Info", menuSel === infoSel))
        menuSel = infoSel;
    if (ui.catBarItem("Settings", menuSel === setSel))
        menuSel = setSel;
    // a page that is opened at the top, not where the last one was left
    if (menuSel !== prevSel)
        ui.pageReset();
    ui.catBarEnd();
    // the page is clipped to the panel and scrolls inside it, so it follows the
    // height the menu is set to
    ui.beginPage();
    if (menuSel >= setSel)
        ui.settings();
    else if (menuSel === infoSel)
        ui.info();
    else {
        const tab = MOD_TABS[menuSel];
        if (tab) {
            ui.heading(tab.title);
            if (tab.title === "Computer")
                drawComputerTab(ui);
            else
                drawMods(ui, tab.mods);
        }
    }
    ui.endPage();
    ui.end();
}
function drawHud(hud) {
    hud.line(hud.app);
    // the script's own cost is shown beside the FPS, so a lag can be read in the
    // headset without the log file
    const cost = Number(globalThis.__scriptCostMs);
    const c = hud.fps >= 65 ? hud.GOOD : hud.fps >= 45 ? hud.WARN : hud.BAD;
    hud.line("FPS: " + hud.col(hud.fps.toFixed(0), c) + (cost > 0 ? hud.col("  " + cost.toFixed(1) + " ms", cost < 3 ? hud.GOOD : cost < 6 ? hud.WARN : hud.BAD) : ""));
    if (hud.battery >= 0) {
        const pct = Math.round(hud.battery * 100);
        hud.line("BAT: " + hud.col(pct + "%", pct > 40 ? hud.GOOD : pct > 15 ? hud.WARN : hud.BAD));
    }
    hud.line(hud.session());
}
console.log("[imgui] loading");
// =====================================================================
//  Gorilla Tag mods - drawn by the tabs above
// =====================================================================
Il2Cpp.perform(() => {
    try {
        // This half of the script has its own logger and class lookup: the imgui
        // half has a log, an errOnce and a findClassAnywhere of its own, but the
        // two halves are separate scopes, so calling theirs from here threw and
        // left the mods doing nothing (and some of them failing to load).
        const log = (m) => console.log("[mods] " + m);
        const _errs = new Set();
        function errOnce(tag, e) {
            const k = tag + ": " + e;
            if (!_errs.has(k)) {
                _errs.add(k);
                log(k);
            }
        }
        function findClassAnywhere(name) {
            try {
                for (const a of Il2Cpp.domain.assemblies) {
                    try {
                        const c = a.image.tryClass(name);
                        if (c)
                            return c;
                    }
                    catch (_) { }
                }
            }
            catch (_) { }
            return null;
        }
        // The class with this name at the end of its full name. A build puts a
        // class in a namespace (GorillaNetworking.CosmeticsController), and
        // tryClass("CosmeticsController") answers nothing for it - which is why
        // the game's own cosmetics controller was never found at all.
        function findClassEndingWith(name) {
            const want = String(name).toLowerCase();
            try {
                for (const a of Il2Cpp.domain.assemblies) {
                    let classes = null;
                    try {
                        classes = a.image.classes;
                    }
                    catch (_) { }
                    if (!classes)
                        continue;
                    for (const k of classes) {
                        const n = String(k.name);
                        const tail = n.includes(".") ? n.slice(n.lastIndexOf(".") + 1) : n;
                        if (tail.toLowerCase() === want)
                            return k;
                    }
                }
            }
            catch (_) { }
            return null;
        }
        // ---- state ----------------------------------------------------
        let boardMaterial = null;
        let buttonClickDelay = 0.0;
        let menu = null;
        let reference = null;
        let referenceCollider = null;
        let leftPrimary = false;
        let leftSecondary = false;
        let rightPrimary = false;
        let rightSecondary = false;
        let leftGrab = false;
        let rightGrab = false;
        let leftTrigger = false;
        let rightTrigger = false;
        let deltaTime = 0.0;
        // how fast the left stick carries you, in metres per second at full tilt
        const JOYSTICK_FLY_SPEED = 14.0;
        // the speed Joystick Fly is easing towards, in each direction
        let flyVel = [0, 0, 0];
        // flying still sinks slowly, so it feels like flying instead of hanging
        // in the air: half a metre a second, which the up stick overcomes
        const FLY_FALL_SPEED = 0.5;
        let time = 0.0;
        let frameCount = 0;
        let buttonSound = 8;
        let LerpMenu = false;
        let menuscale = 0.76; // smaller default
        let previousGhostKey = false;
        let previousInvisKey = false;
        let previousNoclipKey = false;
        let perviousTeleportKey = false;
        let previousGhostMonkeyToggle = false;
        let ghostMonkeyActive = false;
        let ghostMonkeyRigPos = null;
        let ghostMonkeyRigRot = null;
        let ghostMonkeyNetRig = null;
        let walkPos = null;
        let walkNormal = null;
        let previousDash = false;
        let closePosition = null;
        let tagGunDelay = 0.0;
        let tagAuraAt = 0.0;
        let tagAllDelay = 0.0;
        let teleportGunDelay = 0.0;
        let idGunDelay = 0.0;
        let splashDelay = 0.0;
        let lagGunDelay = 0.0;
        let lastTime = 0.0;
        let oldSlide = null;
        let leftPlatform = null;
        let rightPlatform = null;
        let checkpoint = null;
        let positions = [];
        let lineRenderHolder = null;
        let isLineRenderQueued = false;
        let linePool = [];
        let lvT = null;
        let rvT = null;
        let buttonNotifications = true;
        let enabledRecent = false;
        let highPunchPower = false;
        let espCollide = false;
        let headDotPool = [];
        let dotRigCache = [];
        let dotFrameCount = 0;
        let bgColor = [0.86, 0.68, 0.10, 1.0]; // solid yellow
        let textColor = [1.0, 0.98, 0.86, 1.0]; // warm off-white text
        let buttonColor = [0.82, 0.64, 0.12, 1.0]; // yellow buttons
        let buttonPressedColor = [1.0, 0.86, 0.26, 1.0]; // bright yellow when pressed/enabled
        let menuName = "Lilbobs Client";
        let themeIndex = 0; // black + white text theme
        let buttonIndex = 0;
        let currentNotification = "";
        let notifactionResetTime = 0;
        // ---- il2cpp lookups ----------------------------------------------
        // One assembly that this build does not ship must not take the rest of
        // the menu with it, so each image is resolved on its own.
        const images = {};
        for (const name of ["Assembly-CSharp", "UnityEngine.CoreModule", "UnityEngine.PhysicsModule",
            "UnityEngine.UIModule", "UnityEngine.UI", "UnityEngine.TextRenderingModule",
            "PhotonUnityNetworking", "Unity.TextMeshPro"]) {
            try {
                const asm = Il2Cpp.domain.assembly(name);
                images[name] = asm ? asm.image : null;
            }
            catch (e) {
                console.log("[mods] assembly not in this build: " + name);
                images[name] = null;
            }
        }
        const AssemblyCSharp = images["Assembly-CSharp"];
        const UnityEngineCore = images["UnityEngine.CoreModule"];
        const UnityEnginePhysics = images["UnityEngine.PhysicsModule"];
        const UnityEngineUI = images["UnityEngine.UI"];
        const UnityEngineUIModule = images["UnityEngine.UIModule"];
        const UnityEngineTextRendering = images["UnityEngine.TextRenderingModule"];
        const PhotonUnityNetworking = images["PhotonUnityNetworking"];
        const UnityTextMeshPro = images["Unity.TextMeshPro"];
        // Resolved live on every call, not cached once: the poller is a scene
        // object and a lobby join destroys it. The old cached handle kept
        // pointing at the freed instance, and reading the grab fields from it
        // took the game down as the lobby scene loaded. One static field read
        // per frame costs nothing.
        const PollerCls = cls(AssemblyCSharp, "ControllerInputPoller");
        let pollerLast = null;
        function getPoller() {
            if (!PollerCls)
                return null;
            try {
                const p = PollerCls.field("instance").value;
                if (!p || p.isNull())
                    return null;
                if (pollerLast == null || !p.handle.equals(pollerLast.handle)) {
                    pollerLast = p;
                    // one line per scene load: the poller is recreated with the
                    // lobby, and this is the moment the old handle would have
                    // been read from
                    console.log("[mods] input poller: " + (pollerLast ? "instance ready" : "none"));
                }
                return p;
            }
            catch (_) {
                return null;
            }
        }
        // A class that isn't in this build must not take the whole menu down.
        // cls() returns null instead of throwing and get() swallows a missing
        // instance, so a renamed or stripped class only switches off the mods
        // that need it - the menu itself still opens.
        function cls(asmOrImage, name) {
            try {
                return asmOrImage.class(name);
            }
            catch (e) {
                console.log("[mods] class not in this build: " + name);
                return null;
            }
        }
        function get(fn, what) {
            try {
                const v = fn();
                if (v === undefined || v === null)
                    throw new Error("null");
                return v;
            }
            catch (e) {
                console.log("[mods] " + what + " unavailable (" + e + ")");
                return null;
            }
        }
        // A class this build moved to another image is still found: the whole
        // domain is searched once, and only when the assembly has no such name.
        function clsAny(asmOrImage, name) {
            const k = cls(asmOrImage, name);
            if (k)
                return k;
            const short = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
            // by the end of the name as well: a build that puts the class in a
            // namespace answers nothing for the plain name, and that is what
            // kept the cosmetics controller unseen
            const found = findClassAnywhere(name) || findClassAnywhere(short) ||
                findClassEndingWith(short) || null;
            if (found)
                console.log("[mods] class found elsewhere: " + name + " -> " + found.name);
            return found;
        }
        // GTPlayer has been Player on some builds
        const GorillaTaggerClass = clsAny(AssemblyCSharp, "GorillaTagger");
        const GTPlayerClass = clsAny(AssemblyCSharp, "GorillaLocomotion.GTPlayer") ?? clsAny(AssemblyCSharp, "Player");
        const VRRig = clsAny(AssemblyCSharp, "VRRig");
        const MonkeAgent = clsAny(AssemblyCSharp, "MonkeAgent");
        const GorillaParentClass = cls(AssemblyCSharp, "GorillaParent");
        const NetworkSystemClass = cls(AssemblyCSharp, "NetworkSystem");
        const GorillaReportButton = cls(AssemblyCSharp, "GorillaReportButton");
        // The scoreboard: every line holds a player and the buttons that report
        // that player. This is where the report buttons in this build are, and
        // the buttons for you are the ones on YOUR line.
        const ScoreboardUpdaterClass = clsAny(AssemblyCSharp, "GorillaScoreboardTotalUpdater");
        // The client that dispatches incoming Photon events: a report press is
        // an event (RPC_PlayHandTap with hand tap 67), so it is on the wire.
        const LoadBalancingClientClass = clsAny(PhotonUnityNetworking, "Photon.Realtime.LoadBalancingClient");
        const FreeHoverboardManager = get(() => cls(AssemblyCSharp, "FreeHoverboardManager").method("get_instance").invoke(), "FreeHoverboardManager");
        const GameMode = cls(AssemblyCSharp, "GorillaGameModes.GameMode");
        const FriendshipGroupDetection = get(() => cls(AssemblyCSharp, "GorillaTagScripts.FriendshipGroupDetection").method("get_Instance").invoke(), "FriendshipGroupDetection");
        const GorillaVelocityTracker = cls(AssemblyCSharp, "GorillaLocomotion.Climbing.GorillaVelocityTracker");
        const PhotonNetwork = clsAny(PhotonUnityNetworking, "Photon.Pun.PhotonNetwork");
        const RpcTarget = clsAny(PhotonUnityNetworking, "Photon.Pun.RpcTarget");
        const ScoreboardCls = (() => {
            for (const n of ["GorillaScoreboard", "GorillaScoreBoard", "GorillaPlayerScoreboardLine", "GorillaScoreboardLine", "GorillaReportButton"]) {
                const k = cls(AssemblyCSharp, n);
                if (k)
                    return k;
            }
            // last resort: whatever this build calls its scoreboard class
            try {
                for (const k of AssemblyCSharp.classes)
                    if (/score ?board/i.test(k.name))
                        return k;
            }
            catch (_) { }
            return null;
        })();
        // A class is only asked for when the assembly above it answered. The
        // image list tolerated a missing assembly, but every .class() below it
        // did not: one stripped or renamed assembly threw here, the throw was
        // caught by the outer handler as "Mods failed to load", and the whole
        // mods half was dead - every tab empty, every switch doing nothing -
        // while the menu itself still opened and looked healthy.
        const imgCls = (img, name) => {
            if (!img)
                return null;
            try {
                return img.class(name);
            }
            catch (_) {
                return null;
            }
        };
        const GameObject = imgCls(UnityEngineCore, "UnityEngine.GameObject");
        const Object = imgCls(UnityEngineCore, "UnityEngine.Object");
        const SystemObject = Il2Cpp.corlib.class("System.Object");
        const Thread = Il2Cpp.corlib.class("System.Threading.Thread");
        const Vector3 = imgCls(UnityEngineCore, "UnityEngine.Vector3");
        const Quaternion = imgCls(UnityEngineCore, "UnityEngine.Quaternion");
        const Time = imgCls(UnityEngineCore, "UnityEngine.Time");
        const Resources = imgCls(UnityEngineCore, "UnityEngine.Resources");
        const Material = imgCls(UnityEngineCore, "UnityEngine.Material");
        const Renderer = imgCls(UnityEngineCore, "UnityEngine.Renderer");
        const Shader = imgCls(UnityEngineCore, "UnityEngine.Shader");
        const Color = imgCls(UnityEngineCore, "UnityEngine.Color");
        const RectTransform = imgCls(UnityEngineCore, "UnityEngine.RectTransform");
        const LineRenderer = imgCls(UnityEngineCore, "UnityEngine.LineRenderer");
        const PlayerPrefs = imgCls(UnityEngineCore, "UnityEngine.PlayerPrefs");
        const MeshCollider = imgCls(UnityEnginePhysics, "UnityEngine.MeshCollider");
        const BoxCollider = imgCls(UnityEnginePhysics, "UnityEngine.BoxCollider");
        const SphereCollider = imgCls(UnityEnginePhysics, "UnityEngine.SphereCollider");
        const CapsuleCollider = imgCls(UnityEnginePhysics, "UnityEngine.CapsuleCollider");
        const Collider = imgCls(UnityEnginePhysics, "UnityEngine.Collider");
        const Rigidbody = imgCls(UnityEnginePhysics, "UnityEngine.Rigidbody");
        const Physics = imgCls(UnityEnginePhysics, "UnityEngine.Physics");
        const Ray = imgCls(UnityEngineCore, "UnityEngine.Ray");
        const RaycastHit = imgCls(UnityEnginePhysics, "UnityEngine.RaycastHit");
        const Canvas = imgCls(UnityEngineUIModule, "UnityEngine.Canvas");
        const CanvasScaler = imgCls(UnityEngineUI, "UnityEngine.UI.CanvasScaler");
        const GraphicRaycaster = imgCls(UnityEngineUI, "UnityEngine.UI.GraphicRaycaster");
        const Text = imgCls(UnityEngineUI, "UnityEngine.UI.Text");
        const Font = imgCls(UnityEngineTextRendering, "UnityEngine.Font");
        const TextMeshPro = cls(UnityTextMeshPro, "TMPro.TextMeshPro");
        // Handles the tabs below use that the original script never declared:
        // TextMesh for the name tags, MeshRenderer for chams, AudioSource for
        // the mute mods, Hashtable for the custom-properties spoof and the
        // scoreboard class the anti-report hook reads.
        const TextMesh = imgCls(UnityEngineTextRendering, "UnityEngine.TextMesh");
        const MeshRenderer = UnityEngineCore.class("UnityEngine.MeshRenderer");
        const AudioSource = (() => {
            try {
                const asm = Il2Cpp.domain.assembly("UnityEngine.AudioModule");
                return asm ? asm.image.class("UnityEngine.AudioSource") : null;
            }
            catch (_) {
                return null;
            }
        })();
        let Hashtable = Il2Cpp.corlib.class("System.Collections.Hashtable");
        let GorillaTagger = get(() => GorillaTaggerClass.field("_instance").value, "GorillaTagger");
        let GorillaParent = get(() => GorillaParentClass.field("instance").value, "GorillaParent");
        let MonkeAgentInst = get(() => MonkeAgent.field("instance").value, "MonkeAgent");
        let NetworkSystem = get(() => NetworkSystemClass.field("Instance").value, "NetworkSystem");
        let rigidbody = get(() => GorillaTagger.field("<rigidbody>k__BackingField").value, "local rigidbody");
        let LocalRig = get(() => GorillaTagger.field("offlineVRRig").value, "offlineVRRig");
        let GTPlayer = get(() => GTPlayerClass.field("_instance").value, "GTPlayer");
        const GorillaComputerCls = cls(AssemblyCSharp, "GorillaNetworking.GorillaComputer");
        let GorillaComputer = get(() => GorillaComputerCls.field("instance").value, "GorillaComputer");
        // ---- Computer Interface implementation (dump-verified) ----------------
        // screenText is a GorillaText object (field: currentText : string)
        // JoinQueue(string queue, bool leaveBeforeJoin) - real join method
        // SetGameModeWithoutButton(string) - sets currentGameMode + triggers matchmaking
        // currentQueue field (0x160) stores the active queue string
        // savedName/currentName (0x1F8/0x200) are plain string fields
        // UpdateColor(float,float,float) - exists at line 106165 of dump
        CI.doReadScreen = () => {
            try {
                const gt = GorillaComputerCls.field("instance").value;
                const gorillaText = gt.field("screenText").value;
                if (!gorillaText || gorillaText.isNull())
                    return "(no screen)";
                const cur = gorillaText.field("currentText").value;
                return cur ? cur.toString() : "(empty)";
            }
            catch (e) {
                return "(err: " + e + ")";
            }
        };
        CI.doSetName = (name) => {
            try {
                const gt = GorillaComputerCls.field("instance").value;
                gt.field("currentName").value = Il2Cpp.string(name);
                gt.field("savedName").value = Il2Cpp.string(name);
                PlayerPrefs.method("SetString").invoke(Il2Cpp.string("playerName"), Il2Cpp.string(name));
                PlayerPrefs.method("Save").invoke();
                PhotonNetwork.method("get_LocalPlayer").invoke().method("set_NickName").invoke(Il2Cpp.string(name));
                console.log("[CI] Name set: " + name);
            }
            catch (e) {
                console.log("[CI] setName failed: " + e);
            }
        };
        // JoinQueue(string queue, bool leaveBeforeJoin) - dump line 106069
        CI.doQueueDef = () => {
            try {
                GorillaComputerCls.field("instance").value.method("JoinQueue", 2).invoke(Il2Cpp.string("DEFAULT"), true);
            }
            catch (e) {
                console.log("[CI] JoinQueue DEFAULT failed: " + e);
            }
        };
        CI.doQueueMini = () => {
            try {
                GorillaComputerCls.field("instance").value.method("JoinQueue", 2).invoke(Il2Cpp.string("MINIGAMES"), true);
            }
            catch (e) {
                console.log("[CI] JoinQueue MINIGAMES failed: " + e);
            }
        };
        CI.doQueueComp = () => {
            try {
                GorillaComputerCls.field("instance").value.method("JoinQueue", 2).invoke(Il2Cpp.string("COMPETITIVE"), true);
            }
            catch (e) {
                console.log("[CI] JoinQueue COMPETITIVE failed: " + e);
            }
        };
        // joinRoom: write roomToJoin then call SetGameModeWithoutButton with the
        // full game-mode string the computer builds (e.g. "FOREST_MODE_DEFAULT_ROOM")
        // Fallback: construct the string ourselves and call SetGameModeWithoutButton.
        CI.doJoinRoom = (roomName) => {
            try {
                const gt = GorillaComputerCls.field("instance").value;
                // Write roomToJoin (0x130)
                gt.field("roomToJoin").value = Il2Cpp.string(roomName.toUpperCase());
                // Read current queue to build game-mode string: "<MAP>_MODE_<QUEUE>_<ROOM>"
                // SetGameModeWithoutButton handles the full game-mode string routing
                const queue = (() => {
                    try {
                        const q = gt.field("currentQueue").value;
                        return q ? q.toString() : "DEFAULT";
                    }
                    catch {
                        return "DEFAULT";
                    }
                })();
                const gameMode = "FOREST_MODE_" + queue + "_" + roomName.toUpperCase();
                gt.method("SetGameModeWithoutButton", 1).invoke(Il2Cpp.string(gameMode));
                console.log("[CI] SetGameModeWithoutButton: " + gameMode);
            }
            catch (e) {
                // Last-resort: PhotonNetwork.JoinRoom directly
                try {
                    PhotonNetwork.method("JoinRoom").overload("System.String", "System.String[]")
                        .invoke(Il2Cpp.string(roomName.toUpperCase()), Il2Cpp.array(Il2Cpp.corlib.class("System.String"), []));
                    console.log("[CI] PhotonNetwork.JoinRoom fallback: " + roomName.toUpperCase());
                }
                catch (e2) {
                    console.log("[CI] joinRoom failed: " + e2);
                }
            }
        };
        CI.doLeaveRoom = () => {
            try {
                PhotonNetwork.method("LeaveRoom", 1).invoke(true);
                console.log("[CI] Left room.");
            }
            catch (e) {
                console.log("[CI] leaveRoom failed: " + e);
            }
        };
        CI.doStatus = () => {
            try {
                const room = PhotonNetwork.method("get_CurrentRoom").invoke();
                CI.currentRoom.v = (room && !room.isNull()) ? room.method("get_Name").invoke().toString() : "(none)";
                console.log("[CI] Room: " + CI.currentRoom.v);
            }
            catch (e) {
                CI.currentRoom.v = "(err)";
            }
        };
        // Keep currentRoom updated each frame
        globalThis.__ciPrevRoom = "";
        // -----------------------------------------------------------------------
        const UberShader = Shader ? Shader.method("Find").invoke(Il2Cpp.string("GorillaTag/UberShader")) : null;
        // The shader every ESP line and label is drawn with. Shader.Find misses
        // on a build whose shaders are renamed or stripped, and setting a null
        // shader throws after the line was made but before it was kept - which is
        // why the whole ESP tab drew nothing. The first shader this build has is
        // used instead.
        const TextShader = (() => {
            for (const n of ["GUI/Text Shader", "Sprites/Default", "Unlit/Color", "Hidden/Internal-Colored", "UI/Default"]) {
                try {
                    const s = Shader.method("Find").invoke(Il2Cpp.string(n));
                    if (s && !s.isNull()) {
                        console.log("[mods] text shader: " + n);
                        return s;
                    }
                }
                catch (_) { }
            }
            console.log("[mods] text shader: none found - lines keep their own material");
            return null;
        })();
        const GorillaSurfaceOverride = cls(AssemblyCSharp, "GorillaSurfaceOverride");
        const zeroVector = Vector3.field("zeroVector").value;
        const oneVector = Vector3.field("oneVector").value;
        const identityQuaternion = Quaternion.field("identityQuaternion").value;
        let leftHandTransform = get(() => GorillaTagger.field("leftHandTransform").value, "leftHandTransform");
        let rightHandTransform = get(() => GorillaTagger.field("rightHandTransform").value, "rightHandTransform");
        let headCollider = get(() => GorillaTagger.field("headCollider").value, "headCollider");
        let bodyCollider = get(() => GorillaTagger.field("bodyCollider").value, "bodyCollider");
        // ---- late lookups -----------------------------------------------------
        // Every handle above is resolved once, at load. Load the menu before the
        // game has built these objects and they all come back null, and then
        // every mod that moves your rig, your hands or a player does nothing at
        // all - while the menu itself still opens, because it only needs the
        // head. So they are looked up again until they are all there, and again
        // after a lobby change rebuilds them.
        let globalsReady = false;
        function globalsFrame() {
            // the frame driver is looked for until the game has a player class
            // to hook; this runs every frame from the other half of the script,
            // so it is the right place to keep trying
            if (typeof attachModDriver === "function")
                try {
                    attachModDriver();
                }
                catch (_) { }
            if (globalsReady)
                return;
            const need = (v) => v == null || v.handle.isNull();
            if (need(GorillaTagger) && GorillaTaggerClass) {
                try {
                    GorillaTagger = GorillaTaggerClass.field("_instance").value;
                }
                catch (_) { }
            }
            if (need(GTPlayer) && GTPlayerClass) {
                try {
                    GTPlayer = GTPlayerClass.field("_instance").value;
                }
                catch (_) { }
            }
            if (!need(GorillaTagger)) {
                const fromTagger = (field) => {
                    try {
                        const v = GorillaTagger.field(field).value;
                        return v && !v.handle.isNull() ? v : null;
                    }
                    catch (_) {
                        return null;
                    }
                };
                if (need(rigidbody))
                    rigidbody = fromTagger("<rigidbody>k__BackingField") ?? rigidbody;
                if (need(LocalRig))
                    LocalRig = fromTagger("offlineVRRig") ?? LocalRig;
                if (need(leftHandTransform))
                    leftHandTransform = fromTagger("leftHandTransform") ?? leftHandTransform;
                if (need(rightHandTransform))
                    rightHandTransform = fromTagger("rightHandTransform") ?? rightHandTransform;
                if (need(headCollider))
                    headCollider = fromTagger("headCollider") ?? headCollider;
                if (need(bodyCollider))
                    bodyCollider = fromTagger("bodyCollider") ?? bodyCollider;
            }
            if (need(GorillaComputer) && GorillaComputerCls) {
                try {
                    GorillaComputer = GorillaComputerCls.field("instance").value;
                }
                catch (_) { }
            }
            if (need(GorillaParent) && GorillaParentClass) {
                try {
                    GorillaParent = GorillaParentClass.field("instance").value;
                }
                catch (_) { }
            }
            if (need(NetworkSystem) && NetworkSystemClass) {
                try {
                    NetworkSystem = NetworkSystemClass.field("Instance").value;
                }
                catch (_) { }
            }
            // GTPlayer is allowed to stay missing: some builds name it Player,
            // and waiting on it would keep these lookups running every frame
            globalsReady = !need(GorillaTagger) && !need(LocalRig) &&
                !need(leftHandTransform) && !need(rightHandTransform) && !need(bodyCollider);
            if (globalsReady)
                log("game handles ready: rig, player and hands found");
        }
        const punchLastLeft = [zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector];
        const punchLastRight = [zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector, zeroVector];
        let LPrev = Vector3.field("zeroVector").value;
        let RPrev = Vector3.field("zeroVector").value;
        let LVel = Vector3.field("zeroVector").value;
        let RVel = Vector3.field("zeroVector").value;
        let AvgVel = Vector3.field("zeroVector").value;
        let righthand = false;
        // Arial is stripped on a retail build, so this handle is allowed to come
        // back null instead of aborting the whole mod block at load.
        const arial = (() => {
            try {
                return Resources
                    .method("GetBuiltinResource", 1)
                    .inflate(Font)
                    .invoke(Il2Cpp.string("Arial.ttf"));
            }
            catch (_) {
                return null;
            }
        })();
        // ---- helpers ------------------------------------------------------
        // These are plain lookups again. The cached version that came before was
        // the first thing that went wrong here, and a lookup per call is what this
        // menu shipped with for every build the mods worked on.
        function boundMethod(o, name, argc = 0) {
            const m = o.method(name, argc);
            if (!m)
                throw new Error("no method " + name + " on this build");
            return m;
        }
        function boundGeneric(o, name, argc, type) {
            const m = o.method(name, argc).inflate(type);
            if (!m)
                throw new Error("no " + name + " on this build");
            return m;
        }
        function Destroy(object) {
            Object.method("Destroy", 1).invoke(object);
        }
        // The position of a component: the transform, then the position off it,
        // exactly as the older mods wrote it out by hand.
        function posOf(o) {
            const t = getTransform(o);
            return t ? t.method("get_position").invoke() : null;
        }
        // A generic call takes no parameter count of its own: the 1 here asked
        // for GetComponent(Type), which has no generic parameter at all, so
        // inflate refused it and every call threw - the pearl, the gun's beam,
        // the platforms and the soundboard's own source were all dead on it.
        function getComponent(obj, type) {
            return boundGeneric(obj, "GetComponent", 0, type).invoke();
        }
        function getComponentInParent(obj, type) {
            return boundGeneric(obj, "GetComponentInParent", 0, type).invoke();
        }
        // The player a beam is on. The collider the ray hit is asked for its
        // rig first. When that answers nothing - a player's own colliders are
        // not under their VRRig on this build, so the hit is a hand or a head
        // that belongs to nothing the rig can be found from - the beam's own
        // line is used instead, and the nearest head or hand to it is taken.
        // Without that, every gun that aims at a player said "not aimed at a
        // remote player" while it was pointed straight at one.
        // Where a gun should aim on a player. A rig's own transform sits at the
        // feet, and a snowball thrown at the feet lands in front of them, so the
        // chest is taken when the rig answers with one - the biggest part of a
        // player to hit from any angle.
        function aimPointOf(rig) {
            if (!rig || rig.isNull())
                return null;
            try {
                const chest = antiReportChest(antiReportRigTargets(rig));
                if (chest)
                    return [chest[0], chest[1] - 0.1, chest[2]];
            }
            catch (_) { }
            try {
                const p = posOf(rig);
                if (p)
                    return [p.field("x").value, p.field("y").value + 0.8, p.field("z").value];
            }
            catch (_) { }
            return null;
        }
        function gunAimRig(ray, hand) {
            try {
                if (ray) {
                    const hitRig = getComponentInParent(ray.method("get_collider").invoke(), VRRig);
                    if (hitRig && !hitRig.handle.isNull() && !playerIsLocal(hitRig))
                        return hitRig;
                }
            }
            catch (_) { }
            let o = null, d = null;
            try {
                const t = hand === "left" ? leftHandTransform : rightHandTransform;
                o = fingerPos(t) ?? posOf(t);
                d = t.method("get_forward").invoke();
            }
            catch (_) { }
            if (!o || !d)
                return null;
            const ox = o.field("x").value, oy = o.field("y").value, oz = o.field("z").value;
            const dx = d.field("x").value, dy = d.field("y").value, dz = d.field("z").value;
            const len = Math.hypot(dx, dy, dz) || 1;
            const ux = dx / len, uy = dy / len, uz = dz / len;
            // 0.9 m: a beam on the head is about half a metre from the chest,
            // and half a metre was too tight to call that a hit. Anything a
            // rig has - a hand, the head, the chest, the rig itself - inside
            // this of the beam counts.
            let best = null, bestD = 0.9;
            try {
                const all = allRigList();
                for (let i = 0; i < all.length; i++) {
                    const rig = all.get(i);
                    if (!rig || rig.isNull() || playerIsLocal(rig))
                        continue;
                    const t = antiReportRigTargets(rig);
                    const pts = [];
                    const chest = antiReportChest(t);
                    if (chest)
                        pts.push(chest);
                    for (const h of t.hands) {
                        const p = antiReportPos(h);
                        if (p)
                            pts.push(p);
                    }
                    const head = antiReportPos(t.head);
                    if (head)
                        pts.push(head);
                    const body = antiReportPos(t.t);
                    if (body)
                        pts.push([body[0], body[1] + 1.4, body[2]]);
                    for (const p of pts) {
                        const vx = p[0] - ox, vy = p[1] - oy, vz = p[2] - oz;
                        const along = vx * ux + vy * uy + vz * uz;
                        if (along <= 0 || along > 100)
                            continue;
                        const px = vx - ux * along, py = vy - uy * along, pz = vz - uz * along;
                        const dist = Math.sqrt(px * px + py * py + pz * pz);
                        if (dist < bestD) {
                            bestD = dist;
                            best = rig;
                        }
                    }
                }
            }
            catch (_) { }
            return best;
        }
        function addComponent(obj, type) {
            return boundGeneric(obj, "AddComponent", 0, type).invoke();
        }
        function getOrAddComponent(obj, type) {
            let returnType = getComponent(obj, type);
            if (returnType != null && returnType != undefined) {
                return returnType;
            }
            return addComponent(obj, type);
        }
        function getObject(obj) {
            return GameObject.method("Find", 1).invoke(Il2Cpp.string(obj));
        }
        function playerIsLocal(player) {
            if (player == null || player.handle.isNull())
                return false;
            try {
                return !!player.method("get_isLocal").invoke();
            }
            catch (_) { }
            // a rig has no isLocal of its own on some builds; the player behind
            // it does, and that is what it is asked instead. This throwing on
            // every rig is what left the ESP tab drawing nothing.
            try {
                const p = player.method("get_Creator").invoke();
                return !!p && !p.isNull() && !!p.method("get_isLocal").invoke();
            }
            catch (_) {
                return false;
            }
        }
        // Whether a rig's player is on the game mode's infection list: that list
        // is how the game itself tells the tagged players from the rest, so the
        // infection box and tracers are drawn from it.
        function rigIsTagged(rig) {
            if (!rig || rig.handle.isNull())
                return false;
            try {
                const gm = GameMode ? GameMode.method("get_Instance").invoke() : null;
                if (!gm || gm.isNull())
                    return false;
                const inf = gm.field("infection").value ?? gm.field("infectedPlayers").value;
                if (!inf)
                    return false;
                const p = rig.method("get_Creator").invoke();
                return !!p && !p.isNull() && !!inf.method("Contains", 1).invoke(p);
            }
            catch (_) {
                return false;
            }
        }
        // Everything the mods draw - the gun beam, tracers, boxes, dots and name
        // tags - uses the menu's own colour, read live from the theme the menu
        // publishes, so changing the theme repaints the mods too.
        const MOD_COLOR = [0.96, 0.82, 0.1, 1];
        // The tracers, boxes, infection views and name tags ask for a colour
        // once per player per frame, and every one of those made a new array.
        // That is garbage the collector has to stop the app to take back, which
        // is the hitch every couple of seconds while a visual mod is on. The
        // array for the current theme's colour is handed out instead, and it is
        // made again whenever the theme changes the values behind it.
        const colorMemo = new Map();
        function uiColor(key = "Accent", a = 1) {
            const all = globalThis.__uiColors, c = all ? all[key] : null;
            const v = Array.isArray(c) ? c : MOD_COLOR;
            let perAlpha = colorMemo.get(key);
            if (!perAlpha) {
                perAlpha = new Map();
                colorMemo.set(key, perAlpha);
            }
            const hit = perAlpha.get(a);
            if (hit && hit[0] === v[0] && hit[1] === v[1] && hit[2] === v[2])
                return hit;
            const out = [v[0], v[1], v[2], a];
            perAlpha.set(a, out);
            return out;
        }
        // One native scene scan per 100 ms instead of one per mod per frame:
        // every tag, mute and ESP mod asked FindObjectsOfType for the rig list
        // while it was switched on, and that scan is where the frame time went.
        // The list is only read, so sharing it between mods is safe.
        let rigListCache = null, rigListAt = 0;
        // An empty list, handed back instead of null when the scene scan failed.
        // Every caller reads .length and .get() straight off this, so a null
        // return - which is what a failed FindObjectsOfType gave - threw inside
        // whatever mod asked, and a mod that throws is a mod that does nothing.
        const NO_RIGS = { length: 0, get: () => null };
        // The scene scan itself is kept, not rebuilt: Object.method() and
        // inflate() were resolved again on every scan, so the scan was the
        // cheap half of the work. VRRig never moves inside a build.
        let rigFind = null;
        function allRigList() {
            const now = Date.now();
            // a rig that leaves is freed by the game straight away, so the list
            // is only trusted for a moment; it is shared by every mod, so this is
            // the one scene scan instead of one per mod
            if (rigListCache && now - rigListAt < 150)
                return rigListCache;
            rigListAt = now;
            // the scene scan itself. This called allRigList() again, i.e. itself,
            // so the first mod that ran went into infinite recursion and took the
            // app down without a crash report - which is why enabling any mod
            // crashed. It never reached a frame with a cached list to stop it.
            try {
                if (!VRRig)
                    return rigListCache = NO_RIGS;
                rigFind = rigFind ?? Object.method("FindObjectsOfType").inflate(VRRig);
                rigListCache = rigFind.invoke() ?? NO_RIGS;
            }
            catch (e) {
                errOnce("rig list", e);
                rigListCache = NO_RIGS;
            }
            return rigListCache;
        }
        // PhotonNetwork is looked up twice over, and the room also counts as
        // joined while CurrentRoom is still set. This build does not answer
        // InRoom, and every mod that bails out with "!inRoom()" then did
        // nothing at all - which is why the whole menu did nothing in a room.
        let photonNetCls;
        function photonNet() {
            if (photonNetCls === undefined)
                photonNetCls = PhotonNetwork || findClassAnywhere("Photon.Pun.PhotonNetwork") ||
                    findClassAnywhere("PhotonNetwork") || null;
            return photonNetCls;
        }
        function roomName() {
            const p = photonNet();
            if (!p)
                return "";
            try {
                const cr = p.method("get_CurrentRoom").invoke();
                return cr && !cr.isNull() ? String(cr.method("get_Name").invoke()) : "";
            }
            catch (_) {
                return "";
            }
        }
        function inRoom() {
            const p = photonNet();
            if (!p)
                return false;
            try {
                if (p.method("get_InRoom").invoke())
                    return true;
            }
            catch (_) { }
            return roomName() !== "";
        }
        function isFrozen() {
            try {
                return !!GTPlayer.field("disableMovement").value;
            }
            catch (_) {
                return false;
            }
        }
        function setPlayerName(name) {
            GorillaComputer.field("currentName").value = Il2Cpp.string(name);
            GorillaComputer.field("savedName").value = Il2Cpp.string(name);
            PlayerPrefs.method("SetString").invoke(Il2Cpp.string("playerName"), Il2Cpp.string(name));
            PlayerPrefs.method("Save").invoke();
            PhotonNetwork.method("get_LocalPlayer").invoke().method("set_NickName").invoke(Il2Cpp.string(name));
        }
        // ---- helpers for the new Overpowered tab (readable names, not obfuscated) ----
        // Photon.Pun is merged into Assembly-CSharp on some builds, so the
        // assembly lookup above comes back null there and an unguarded .class()
        // threw right here - which killed this whole block before the menu was
        // finished loading
        const PhotonView = clsAny(PhotonUnityNetworking, "Photon.Pun.PhotonView");
        let kickGunPrevTrigger = false;
        // the crash gun: one pull a half second, so a held trigger does not
        // queue the same player over and over
        let crashGunNext = 0;
        // the fling gun's own timer: it shared tagGunDelay with the Tag Gun, so
        // whichever fired first blocked the other
        let flingGunNext = 0;
        // one rename a second at most: the Spoof ID button is a one-shot now,
        // and this keeps a re-press from renaming twice in the same moment
        let spoofIdNext = 0;
        // The rig's own PhotonView, read off the field the game keeps it in, then
        // through GetComponent as the fallback.
        function rigPhotonView(rig) {
            try {
                let view = null;
                try {
                    view = rig.field("photonView").value;
                }
                catch (_) { }
                if (!view || view.isNull())
                    view = getComponent(rig, PhotonView);
                return view && !view.isNull() ? view : null;
            }
            catch (_) {
                return null;
            }
        }
        // The NetPlayer behind a rig: the property, then the field the game
        // keeps it in, since a build may strip one of the two.
        function rigNetPlayer(rig) {
            try {
                const np = rig.method("get_Creator").invoke();
                if (np && !np.isNull())
                    return np;
            }
            catch (_) { }
            for (const name of ["creator", "_creator", "Creator"]) {
                try {
                    const np = rig.field(name).value;
                    if (np && !np.isNull())
                        return np;
                }
                catch (_) { }
            }
            // the actor number off the rig's view, then the player the network
            // system keeps for it: a build that renamed the creator field
            // still answers this, and tagging needs a net player
            try {
                const view = rigPhotonView(rig);
                if (view) {
                    let actor = 0;
                    for (const name of ["get_OwnerActorNr", "get_CreatorActorNr"]) {
                        try {
                            actor = Number(view.method(name).invoke());
                        }
                        catch (_) { }
                        if (actor)
                            break;
                    }
                    if (actor && NetworkSystem) {
                        const np = NetworkSystem.method("GetPlayer", 1).invoke(actor);
                        if (np && !np.isNull())
                            return np;
                    }
                }
            }
            catch (_) { }
            return null;
        }
        // Kicking is master authority: PUN only closes a connection when the
        // client asking is the master. The old code asked for mastership and
        // for the kick in the same frame, so the kick was refused every time
        // this client was not already the host - which is every lobby it joined,
        // and is why the gun did nothing. The gun now names the player, and the
        // kick goes out on the frame the mastership lands.
        // The Photon player behind a rig, found as many ways as this build
        // gives. The gun said "no connection for that player" because it only
        // asked the rig's own view for its owner, and on this build that view
        // has none: it is not the object the player is bound to. The actor
        // number is read off the view and off the net player instead, and the
        // player is looked up by that number three ways.
        function photonPlayerByActor(actor) {
            if (!actor || actor === 0)
                return null;
            const same = (p) => {
                if (!p || p.isNull())
                    return false;
                try {
                    return Number(p.method("get_ActorNumber").invoke()) === actor;
                }
                catch (_) {
                    return true;
                }
            };
            // resolved through photonNet(), the same way every host call is:
            // PhotonNetwork is a null class handle on this build, so asking it
            // for the room threw here and the kick gun answered "no connection
            // for that player" while the player was standing in front of it
            const net = photonNet();
            if (!net)
                return null;
            let room = null;
            try {
                room = net.method("get_CurrentRoom").invoke();
            }
            catch (_) { }
            if (room && !room.isNull()) {
                for (const name of ["GetPlayer", "get_Player"]) {
                    try {
                        const p = room.method(name, 1).invoke(actor);
                        if (same(p))
                            return p;
                    }
                    catch (_) { }
                }
            }
            // the list of everyone in the room
            try {
                const list = net.method("get_PlayerList").invoke();
                for (let i = 0; list && i < list.length; i++) {
                    const p = list.get(i);
                    if (same(p))
                        return p;
                }
            }
            catch (_) { }
            // and the room's own dictionary
            if (room && !room.isNull()) {
                try {
                    const players = room.method("get_Players").invoke();
                    if (players && !players.isNull()) {
                        const p = players.method("get_Item", 1).invoke(actor);
                        if (same(p))
                            return p;
                    }
                }
                catch (_) { }
            }
            return null;
        }
        function kickPlayerPhoton(rig) {
            // 1. the rig's own view, when it has an owner
            try {
                const view = rigPhotonView(rig);
                if (view) {
                    const owner = view.method("get_Owner").invoke();
                    if (owner && !owner.isNull())
                        return owner;
                }
            }
            catch (_) { }
            // 2. the actor number: off the view, then off the net player
            let actor = 0;
            try {
                const view = rigPhotonView(rig);
                if (view) {
                    try {
                        actor = Number(view.method("get_OwnerActorNr").invoke());
                    }
                    catch (_) { }
                    if (!actor)
                        try {
                            actor = Number(view.method("get_CreatorActorNr").invoke());
                        }
                        catch (_) { }
                }
            }
            catch (_) { }
            if (!actor) {
                const np = rigNetPlayer(rig);
                if (np) {
                    for (const name of ["get_ActorNumber", "get_PlayerId"]) {
                        try {
                            actor = Number(np.method(name).invoke());
                        }
                        catch (_) { }
                        if (actor)
                            break;
                    }
                }
            }
            return photonPlayerByActor(actor);
        }
        function kickPlayerName(player) {
            try {
                return player ? String(player.method("get_NickName").invoke() ?? "") : "";
            }
            catch (_) {
                return "";
            }
        }
        // The name of the player a rig belongs to, for the guns' own messages:
        // the Photon player when it resolves, the rig's nametag text otherwise,
        // so a gun never says "player" when it knows who it is aiming at.
        function kickPlayerNamer(rigOrPlayer) {
            if (!rigOrPlayer)
                return "player";
            let name = kickPlayerName(rigOrPlayer.method ? rigOrPlayer : null);
            if (name)
                return name;
            try {
                const player = kickPlayerPhoton(rigOrPlayer);
                name = kickPlayerName(player);
                if (name)
                    return name;
            }
            catch (_) { }
            return "player";
        }
        // ---- kicking ---------------------------------------------------------
        // One queue for every kick this script asks for - the gun's target and
        // Crash All both go through it. A kick is only made by the host, and
        // taking the host is a round trip, so a kick asked for in one frame can
        // never be made in that frame. The old gun asked for both at once and
        // gave up 5 s later, and Crash All did not ask for the host at all, so
        // both reported nothing. This asks, reads it back, and closes one
        // player at a time, 250 ms apart, for ten seconds.
        const kickQueue = { list: [], until: 0, nextAt: 0 };
        function kickQueueAdd(rig) {
            if (!rig || rig.handle.isNull())
                return "";
            const player = kickPlayerPhoton(rig);
            const name = kickPlayerName(player);
            kickQueue.list.push({ rig, player, name });
            kickQueue.until = Date.now() + 10000;
            return name;
        }
        function kickTick() {
            if (!kickQueue.list.length)
                return;
            const now = Date.now();
            if (now > kickQueue.until) {
                const left = kickQueue.list.length;
                kickQueue.list = [];
                console.log("[Lilbobs Client] Kick: gave up with " + left + " left - no host");
                sendNotification("Kick failed - no host (" + left + " left)", false, 8);
                return;
            }
            if (now < kickQueue.nextAt)
                return;
            kickQueue.nextAt = now + 250;
            if (!hostIsMaster()) {
                hostAsk();
                return;
            }
            const job = kickQueue.list.shift();
            let player = job.player;
            if (!player || player.isNull())
                player = kickPlayerPhoton(job.rig);
            let closed = false;
            if (player && !player.isNull())
                closed = hostKick(player);
            if (!closed && player && !player.isNull())
                for (const name of gameModeRPCNames(/kick|disconnect/i))
                    if (sendGameModeRPC(name, [player])) {
                        closed = true;
                        break;
                    }
            console.log("[Lilbobs Client] Kick: " + (job.name || "player") + (closed ? " closed" : " refused") +
                ", " + kickQueue.list.length + " left");
            if (closed)
                sendNotification("Kicked " + (job.name || "a player"), false, 3);
            else if (!kickQueue.list.length)
                sendNotification("Kick refused by the server", false, 8);
        }
        let rgbMonkeHue = 0.0;
        // Frame-count throttle, not Unity Time.time: Time.time resets when the
        // scene reloads on a server hop, which stranded rgbMonkeAt in the old
        // timeline and paused the colour RPC for minutes. frameCount never
        // resets, and a room change re-arms an immediate send into the new room.
        let rgbMonkeNextSend = 0;
        let rgbMonkeNextSave = 0;
        let rgbMonkeRoom = null;
        function hueToRgb(h) {
            const i = Math.floor(h * 6) % 6;
            const f = h * 6 - Math.floor(h * 6);
            const rgb = [[1, f, 0], [1 - f, 1, 0], [0, 1, f], [0, 1 - f, 1], [f, 0, 1], [1, 0, 1 - f]][i];
            // 0..1: values above 1 are what the material does not expect
            return [Math.min(1, rgb[0]), Math.min(1, rgb[1]), Math.min(1, rgb[2])];
        }
        // Client-sided cosmetics: CosmeticSwapper.SwapInCosmetic renders a cosmetic on a rig
        // locally without the networked equip/ownership RPC, so only you see it and it isn't
        // saved or broadcast to other players.
        const CosmeticSwapperClass = cls(AssemblyCSharp, "GorillaTag.Cosmetics.CosmeticSwapper");
        function previewCosmeticLocally(cosmeticId) {
            try {
                const instances = Object.method("FindObjectsOfType").inflate(CosmeticSwapperClass).invoke();
                if (!instances || instances.length === 0) {
                    console.log("[Lilbobs Client] No CosmeticSwapper found (open your cosmetics menu once first).");
                    return;
                }
                instances.get(0).method("SwapInCosmeticWithReturn", 2).invoke(Il2Cpp.string(cosmeticId), LocalRig);
                console.log("[Lilbobs Client] Previewing '" + cosmeticId + "' locally (not synced to other players).");
            }
            catch (e) {
                console.log("[Lilbobs Client] Client-sided cosmetic preview failed: " + e);
            }
        }
        // Three separate halves, because the three are not equally expensive:
        // painting the local rig is free, writing PlayerPrefs hits the disk, and
        // the RPC goes over the network. Doing all three per frame is what made
        // the game stutter and die.
        const clampColor = (v) => v < 0 ? 0 : v > 1 ? 1 : v;
        function paintRig(color) {
            try {
                GorillaTagger.method("UpdateColor").invoke(color[0], color[1], color[2]);
            }
            catch (_) { }
        }
        // Disk write: only when a colour is settled on, never per frame.
        function saveColor(color) {
            try {
                PlayerPrefs.method("SetFloat").invoke(Il2Cpp.string("redValue"), clampColor(color[0]));
                PlayerPrefs.method("SetFloat").invoke(Il2Cpp.string("greenValue"), clampColor(color[1]));
                PlayerPrefs.method("SetFloat").invoke(Il2Cpp.string("blueValue"), clampColor(color[2]));
                PlayerPrefs.method("Save").invoke();
            }
            catch (e) {
                console.log("[Lilbobs Client] colour save: " + e);
            }
        }
        // Network: which VRRig method actually puts the colour out on this build.
        // Read off the class once instead of assumed, because the two possible
        // paths behave very differently:
        //  - the public sender (InitializeNoobMaterial) does the RPC itself and
        //    marshals its own (float, float, float) arguments, so the floats
        //    arrive as floats;
        //  - hand-building the RPC means passing a System.Object[], and a JS
        //    number boxed in there is a double, which the receiving [PunRPC]
        //    cannot cast to float, so it throws and drops the colour. That is
        //    what left the colour only showing after a hop, when the room
        //    re-initialised the rig from the saved colour instead.
        const colorSend = { sender: undefined, onTagger: false, rpc: undefined, path: "" };
        function resolveColorSend() {
            if (colorSend.sender !== undefined)
                return colorSend;
            colorSend.sender = null;
            colorSend.onTagger = false;
            colorSend.rpc = null;
            try {
                // the sender sits on VRRig on most builds and on the tagger on
                // some, so both classes are read once
                const scan = (klass) => {
                    if (!klass)
                        return false;
                    for (const m of klass.methods) {
                        if (!/noob ?material|initiali[sz]e ?noob/i.test(m.name))
                            continue;
                        // one line per candidate, so a build the colour still
                        // will not travel on shows exactly what it offered
                        console.log("[Lilbobs Client] colour candidate " + klass.name + "." + m.name + " (" + m.parameterCount + " args)");
                        if (/^rpc_/i.test(m.name)) {
                            // the Local/Offline handlers only repaint the
                            // sender's own rig, so they are not the broadcast
                            if (!/local|offline/i.test(m.name) && !colorSend.rpc)
                                colorSend.rpc = m.name;
                            continue;
                        }
                        // the Local/Offline variants only repaint your own rig,
                        // and a 4-argument one wants a PhotonMessageInfo we
                        // cannot build, so neither can carry the colour out
                        if (/local|offline/i.test(m.name) || m.parameterCount !== 3)
                            continue;
                        colorSend.sender = m.name;
                        return true;
                    }
                    return false;
                };
                if (!scan(VRRig) && scan(GorillaTaggerClass))
                    colorSend.onTagger = true;
            }
            catch (e) {
                console.log("[Lilbobs Client] colour send scan: " + e);
            }
            colorSend.path = colorSend.sender ? "sender " + colorSend.sender
                : colorSend.rpc ? "rpc " + colorSend.rpc : "none (saved colour only)";
            console.log("[Lilbobs Client] colour send path: " + colorSend.path);
            return colorSend;
        }
        // The TypeScript menu sends the colour with the rig's SendRPC wrapper and
        // Il2Cpp.reference(..., FLOAT) arguments, and a colour sent that way is
        // seen by everyone. That is the first path tried here; the game's own
        // sender and the bare PhotonView are the fallbacks for builds that no
        // longer carry that wrapper.
        // Boxing the floats is the part that decides whether anyone else sees
        // the colour. A plain JS number in a System.Object[] arrives as a double,
        // the receiving [PunRPC] takes floats, the cast throws on *their* client
        // and the colour is dropped - the sender sees no error at all. That is
        // exactly a colour that only shows up after a hop, when the room re-reads
        // the saved shade on join. Il2Cpp.reference(..., FLOAT) boxes correctly,
        // but it is not there in every bridge build, and the old fallback boxed
        // doubles, i.e. the broken case. So box by hand first: System.Single is a
        // value type whose only field is m_value, and object_new on it returns a
        // boxed instance. No bridge API beyond class/field is needed.
        let colorBoxHow = "not boxed yet";
        function boxFloat(v) {
            const single = Il2Cpp.corlib.class("System.Single");
            const boxed = single.new();
            boxed.field("m_value").value = v;
            return boxed;
        }
        function floatArray(values) {
            try {
                const arr = Il2Cpp.array(SystemObject, values.map(boxFloat));
                colorBoxHow = "System.Single";
                return arr;
            }
            catch (e) {
                logColorSend("box single", e);
            }
            try {
                const arr = Il2Cpp.array(SystemObject, values.map((v) => Il2Cpp.reference(v, Il2Cpp.Type.Enum.FLOAT)));
                colorBoxHow = "reference FLOAT";
                return arr;
            }
            catch (e) {
                logColorSend("box reference", e);
            }
            // last resort only: doubles, which a float RPC drops on receipt
            colorBoxHow = "raw doubles (colour will not arrive)";
            logColorSend("box", "no float boxing available on this bridge");
            return Il2Cpp.array(SystemObject, values);
        }
        // one line per failing path, not one per frame
        const colorSendLogged = {};
        function logColorSend(what, e) {
            if (colorSendLogged[what])
                return;
            colorSendLogged[what] = true;
            console.log("[Lilbobs Client] colour " + what + ": " + e);
        }
        // Every route that can carry the colour is sent, not just the first one
        // that does not throw: a wrong RPC name fails on the receiving client,
        // so the sender sees no error and a single guessed route silently does
        // nothing, which again looks like "only works on a hop". The sends are
        // once a second at most, so the extra attempts cost nothing.
        function sendColor(color) {
            if (!inRoom())
                return false;
            const rgb = [clampColor(color[0]), clampColor(color[1]), clampColor(color[2])];
            const path = resolveColorSend();
            const names = [];
            for (const n of [path.rpc, "RPC_InitializeNoobMaterial", "InitializeNoobMaterial"])
                if (n && names.indexOf(n) < 0)
                    names.push(n);
            let rig = null;
            try {
                rig = GorillaTagger.method("get_myVRRig").invoke();
                if (!rig || rig.isNull())
                    rig = null;
            }
            catch (e) {
                logColorSend("rig", e);
            }
            let sent = false;
            // 1. the rig's own SendRPC wrapper, the call the TypeScript menu
            //    makes: it resolves the overload and takes the arg array as is
            if (rig) {
                for (const name of names) {
                    try {
                        rig.method("SendRPC", 3)
                            .overload("System.String", "Photon.Pun.RpcTarget", "System.Object[]")
                            .invoke(Il2Cpp.string(name), 0, floatArray(rgb));
                        sent = true;
                    }
                    catch (e) {
                        logColorSend("send " + name, e);
                    }
                }
            }
            // 2. the game's own sender: it builds the RPC arguments itself, so
            //    the three floats are marshalled as floats by the game
            if (path.sender && (path.onTagger || rig)) {
                try {
                    (path.onTagger ? GorillaTagger : rig).method(path.sender, 3)
                        .invoke(rgb[0], rgb[1], rgb[2]);
                    sent = true;
                }
                catch (e) {
                    logColorSend("sender", e);
                }
            }
            // 3. the rig's PhotonView, for a rig whose wrapper is missing
            if (rig) {
                const view = rigPhotonView(rig);
                if (view) {
                    for (const name of names) {
                        try {
                            view.method("RPC", 4).overload("System.String", "Photon.Pun.RpcTarget", "System.Object[]")
                                .invoke(Il2Cpp.string(name), 0, floatArray(rgb));
                            sent = true;
                        }
                        catch (e) {
                            logColorSend("view " + name, e);
                        }
                    }
                }
            }
            // flush straight away, so the shade moves this frame instead of
            // waiting for Photon's next flush
            if (sent)
                sendAllOutgoing();
            return sent;
        }
        // Send === false paints this client only.
        function setPlayerColor(color, send = true) {
            paintRig(color);
            if (!send)
                return;
            saveColor(color);
            sendColor(color);
        }
        // The plain form this menu shipped with: whatever object it is given is
        // asked for its transform. The guard and the cache that were here for two
        // builds are gone with the rest of that change.
        function getTransform(obj) {
            return obj.method("get_transform").invoke();
        }
        function world2Player(position) {
            position = Vector3.method("op_Subtraction", 2).invoke(position, posOf(bodyCollider));
            position = Vector3.method("op_Addition", 2).invoke(position, posOf(GorillaTagger));
            return position;
        }
        function teleportPlayer(position) {
            GTPlayer.method("TeleportTo", 4).invoke(world2Player(position), getTransform(GTPlayer).method("get_rotation").invoke(), false, false);
        }
        function sendAllOutgoing() {
            // The flush is a nicety, so none of it may throw: `PhotonNetwork` is
            // a null class handle on this build, and the throw here used to
            // escape into hostKick, where it threw away the result of a
            // CloseConnection that had already succeeded - so a kick that went
            // through was reported as refused.
            try {
                MonkeAgentInst.field("rpcErrorMax").value = Number.MAX_SAFE_INTEGER;
                MonkeAgentInst.field("rpcCallLimit").value = Number.MAX_SAFE_INTEGER;
                MonkeAgentInst.field("logErrorMax").value = Number.MAX_SAFE_INTEGER;
            }
            catch (_) { }
            const p = photonNet();
            if (!p)
                return;
            try {
                p.method("set_MaxResendsBeforeDisconnect").invoke(Number.MAX_SAFE_INTEGER);
            }
            catch (_) { }
            try {
                p.method("set_QuickResends").invoke(Number.MAX_SAFE_INTEGER);
            }
            catch (_) { }
            try {
                p.method("SendAllOutgoingCommands").invoke();
            }
            catch (_) { }
        }
        function serialize() {
            PhotonNetwork.method("RunViewUpdate").invoke();
        }
        // ---- game mode calls that do not need master --------------------------
        // These go out on the GameMode(Clone) view with the master as the
        // target, so the master applies them for you. That is the same route the
        // TypeScript menu uses for RPC_ReportTag, and it is why tagging, freezing
        // and slowing work whatever your role in the room is.
        function gameModeObject() {
            try {
                const go = GameObject.method("Find", 1).invoke(Il2Cpp.string("Player Objects/RigCache/Network Parent/GameMode(Clone)"));
                if (go && !go.isNull())
                    return go;
            }
            catch (_) { }
            try {
                const gm = GameMode ? GameMode.method("get_Instance").invoke() : null;
                if (gm && !gm.isNull())
                    return gm.method("get_gameObject").invoke();
            }
            catch (_) { }
            return null;
        }
        function gameModeView() {
            try {
                const go = gameModeObject();
                if (!go)
                    return null;
                const view = getComponent(go, PhotonView);
                return view && !view.isNull() ? view : null;
            }
            catch (_) {
                return null;
            }
        }
        // target 2 is the master client
        function sendGameModeRPC(name, args, target = 2) {
            try {
                const view = gameModeView();
                if (!view)
                    return false;
                view.method("RPC", 4).overload("System.String", "Photon.Pun.RpcTarget", "System.Object[]")
                    .invoke(Il2Cpp.string(name), target, Il2Cpp.array(SystemObject, args));
                sendAllOutgoing();
                return true;
            }
            catch (e) {
                console.log("[mods] " + name + " failed: " + e);
                return false;
            }
        }
        // The RPC names this build actually carries, read off the class instead
        // of guessed.
        const gameModeRPCCache = {};
        function gameModeRPCNames(pattern) {
            const key = String(pattern);
            if (gameModeRPCCache[key])
                return gameModeRPCCache[key];
            const names = [];
            try {
                if (GameMode) {
                    for (const m of GameMode.methods) {
                        if (!/^rpc_/i.test(m.name) || !pattern.test(m.name))
                            continue;
                        names.push(m.name);
                    }
                }
            }
            catch (_) { }
            gameModeRPCCache[key] = names;
            if (!names.length)
                console.log("[mods] no game mode RPC matches " + key);
            return names;
        }
        // Tag a rig through the game mode, whatever your role is. The rig is put
        // under the target and flushed, so the master's range check passes, then
        // it is put back.
        function reportTagRig(rig) {
            if (!rig || rig.handle.isNull())
                return false;
            const netPlayer = rigNetPlayer(rig);
            if (!netPlayer) {
                // a rig with no net player cannot be tagged, and the gun said
                // nothing at all before this: one line names it
                console.log("[mods] tag: no net player for that rig");
                return false;
            }
            // Only the move is flushed, and once each way. This used to run
            // RunViewUpdate three times and SendAllOutgoing two or three times
            // per tag - a full flush of every networked view - and the Tag Gun
            // holds its trigger, so the game was doing all of that twice a
            // second while you played. That is the lag.
            // A tag on someone already within tag range needs no move at all:
            // the master's range check passes on the rig where it stands, so
            // nothing is flushed. Only a far target is tagged by moving the
            // rig under it, which is the one case that costs a flush.
            let reported = false;
            const targetPosition = posOf(rig);
            const myPosition = posOf(LocalRig);
            let close = false;
            try {
                const dx = myPosition.field("x").value - targetPosition.field("x").value;
                const dy = myPosition.field("y").value - targetPosition.field("y").value;
                const dz = myPosition.field("z").value - targetPosition.field("z").value;
                close = dx * dx + dy * dy + dz * dz < 9;
            }
            catch (_) { }
            if (close) {
                try {
                    GameMode.method("ReportTag", 1).invoke(netPlayer);
                    reported = true;
                }
                catch (_) { }
                if (!reported)
                    for (const name of gameModeRPCNames(/report ?tag/i)) {
                        if (sendGameModeRPC(name, [netPlayer])) {
                            reported = true;
                            break;
                        }
                    }
                if (reported)
                    tagLookUntil = time + TAG_LOOK_SECS;
                return reported;
            }
            let wasEnabled = true;
            try {
                wasEnabled = LocalRig.method("get_enabled").invoke();
            }
            catch (_) { }
            try {
                LocalRig.method("set_enabled").invoke(false);
                getTransform(LocalRig).method("set_position").invoke([
                    targetPosition.field("x").value,
                    targetPosition.field("y").value - 0.25,
                    targetPosition.field("z").value,
                ]);
                try {
                    getTransform(LocalRig).method("set_rotation").invoke(getTransform(rig).method("get_rotation").invoke());
                }
                catch (_) { }
                serialize();
                try {
                    GameMode.method("ReportTag", 1).invoke(netPlayer);
                    reported = true;
                }
                catch (_) { }
                if (!reported)
                    for (const name of gameModeRPCNames(/report ?tag/i)) {
                        if (sendGameModeRPC(name, [netPlayer])) {
                            reported = true;
                            break;
                        }
                    }
            }
            catch (e) {
                console.log("[mods] tag failed: " + e);
            }
            finally {
                try {
                    LocalRig.method("set_enabled").invoke(wasEnabled);
                    serialize();
                }
                catch (_) { }
                if (reported)
                    tagLookUntil = time + TAG_LOOK_SECS;
            }
            return reported;
        }
        // Tag All, one player a frame. Tagging every rig in one frame was a
        // run of full view flushes back to back, and the game froze for it.
        const tagAllQueue = { list: [], until: 0 };
        function tagAllTick() {
            if (!tagAllQueue.list.length)
                return;
            if (Date.now() > tagAllQueue.until) {
                tagAllQueue.list = [];
                return;
            }
            const rig = tagAllQueue.list.shift();
            try {
                if (rig && liveObj(rig) && !playerIsLocal(rig))
                    reportTagRig(rig);
            }
            catch (_) { }
        }
        // ---- tagged look, this screen only ------------------------------------
        // A tag feature tags the other player, and the game repaints your own rig
        // in your own colour as soon as the tag lands. So the infected look is
        // borrowed from an infected player's rig and kept on your own rig for a
        // few seconds: nothing is sent, it is only what you see.
        //
        // The liveness helpers below are this block's own: the imgui block has
        // one of each, but the two halves of the script do not share them, and
        // calling those from here threw on every frame and left the look dead.
        function liveObj(o) {
            if (!o)
                return false;
            try {
                if (o.isNull())
                    return false;
            }
            catch (_) { }
            try {
                return !!o.handle && !o.handle.isNull();
            }
            catch (_) {
                return true;
            }
        }
        function holdObj(o) {
            try {
                o.ref(false);
            }
            catch (_) { }
            return o;
        }
        // The other half of holdObj: a handle that was pinned is let go again, or a
        // played track stays in memory for the rest of the session and a few of them
        // are enough to run the headset out of it.
        function unhold(o) {
            if (!o)
                return;
            try {
                o.unref();
            }
            catch (_) { }
        }
        // liveObj only knows the handle is not null. This also asks Unity whether
        // the object behind it still exists, which is what a scene change breaks;
        // without it a destroyed Recorder or AudioSource is still "alive" here
        // and calling into it is what kills the app.
        let modsCachedPtrOff = -2;
        function liveUnity(o) {
            if (!liveObj(o))
                return false;
            if (modsCachedPtrOff === -2) {
                try {
                    modsCachedPtrOff = Object.field("m_CachedPtr").offset;
                }
                catch (_) {
                    modsCachedPtrOff = -1;
                }
            }
            if (modsCachedPtrOff < 0)
                return true;
            try {
                return !o.handle.add(modsCachedPtrOff).readPointer().isNull();
            }
            catch (_) {
                return false;
            }
        }
        const TAG_LOOK_SECS = 8.0;
        let tagLookUntil = 0.0, tagLookMat = null, tagLookAt = 0.0, tagLookRig = null;
        function taggedMaterial() {
            const now = Date.now();
            // the material belongs to another player's rig, so it is only used
            // while that rig is still there: a material from a rig that left is
            // freed memory, and putting it on your own rig killed the app
            // between lobbies
            if (tagLookMat && tagLookRig && liveUnity(tagLookRig) && liveUnity(tagLookMat) && now - tagLookAt < 250)
                return tagLookMat;
            tagLookAt = now;
            // the pin on the last borrowed material is let go, or the tagged look held
            // one material per refresh for as long as it ran
            unhold(tagLookMat);
            tagLookMat = null;
            tagLookRig = null;
            try {
                const gm = GameMode ? GameMode.method("get_Instance").invoke() : null;
                if (!gm || gm.isNull())
                    return null;
                const inf = gm.field("infection").value ?? gm.field("infectedPlayers").value;
                if (!inf)
                    return null;
                const all = allRigList();
                for (let i = 0; i < all.length; i++) {
                    const rig = all.get(i);
                    if (!rig || rig.handle.isNull() || playerIsLocal(rig))
                        continue;
                    let tagged = false;
                    try {
                        const p = rig.method("get_Creator").invoke();
                        tagged = !!p && !p.isNull() && !!inf.method("Contains", 1).invoke(p);
                    }
                    catch (_) { }
                    if (!tagged)
                        continue;
                    const r = rig.method("GetComponentInChildren", 0).inflate(Renderer).invoke();
                    if (r && !r.isNull()) {
                        tagLookMat = holdObj(r.method("get_material").invoke());
                        tagLookRig = rig;
                        if (tagLookMat)
                            return tagLookMat;
                    }
                }
            }
            catch (_) { }
            return null;
        }
        function tagLookTick() {
            if (time > tagLookUntil || !inRoom())
                return;
            // only while the rig this look was borrowed from is still here
            if (!tagLookRig || !liveUnity(tagLookRig) || !liveUnity(LocalRig))
                return;
            const mat = taggedMaterial();
            if (!liveUnity(mat))
                return;
            try {
                const r = boundGeneric(LocalRig, "GetComponentInChildren", 0, Renderer).invoke();
                if (r && !r.isNull())
                    r.method("set_material").invoke(mat);
            }
            catch (e) {
                errOnce("tagged look", e);
            }
        }
        // Freeze or slow a rig: the static call first, then the RPC the class
        // carries, so neither needs you to be master any more.
        function gameModeApply(kind, rig) {
            const netPlayer = rigNetPlayer(rig);
            if (!netPlayer)
                return false;
            const statics = kind === "freeze" ? ["FreezeTagger", "FreezePlayer"] : ["SlowPlayer", "SlowTagger"];
            for (const name of statics) {
                try {
                    const m = GameMode ? GameMode.tryMethod(name, 1) : null;
                    if (m) {
                        m.invoke(netPlayer);
                        sendAllOutgoing();
                        return true;
                    }
                }
                catch (_) { }
            }
            const pattern = kind === "freeze" ? /freeze/i : /slow/i;
            for (const name of gameModeRPCNames(pattern)) {
                if (sendGameModeRPC(name, [netPlayer]))
                    return true;
            }
            return false;
        }
        // ---- rig sounds, server sided ---------------------------------------
        // The sound goes out on your own rig's view with RpcTarget.All, so the
        // server relays it and every client plays it. Calling PlayHandTapLocal on
        // each rig locally, which this used to do, is only heard by you.
        function broadcastTap(tapIndex) {
            try {
                const rig = GorillaTagger.method("get_myVRRig").invoke();
                if (!rig || rig.isNull())
                    return false;
                const view = rigPhotonView(rig);
                if (!view)
                    return false;
                view.method("RPC", 4).overload("System.String", "Photon.Pun.RpcTarget", "System.Object[]")
                    .invoke(Il2Cpp.string("RPC_PlayHandTap"), 0, Il2Cpp.array(SystemObject, [tapIndex, false, 1.0]));
                return true;
            }
            catch (e) {
                console.log("[mods] tap RPC: " + e);
                return false;
            }
        }
        // Any RPC this build carries on the rig, found by pattern instead of
        // guessed, sent to everyone.
        const rigRPCCache = {};
        function sendRigRPC(pattern, args, target = 0) {
            try {
                const rig = GorillaTagger.method("get_myVRRig").invoke();
                if (!rig || rig.isNull())
                    return false;
                const view = rigPhotonView(rig);
                if (!view)
                    return false;
                const key = String(pattern);
                let name = rigRPCCache[key];
                if (name === undefined) {
                    name = null;
                    if (VRRig) {
                        for (const m of VRRig.methods) {
                            if (!/^rpc_/i.test(m.name) || !pattern.test(m.name))
                                continue;
                            name = m.name;
                            break;
                        }
                    }
                    rigRPCCache[key] = name;
                    if (!name)
                        console.log("[mods] no rig RPC matches " + key);
                }
                if (!name)
                    return false;
                view.method("RPC", 4).overload("System.String", "Photon.Pun.RpcTarget", "System.Object[]")
                    .invoke(Il2Cpp.string(name), target, Il2Cpp.array(SystemObject, args));
                return true;
            }
            catch (e) {
                console.log("[mods] rig RPC: " + e);
                return false;
            }
        }
        // ---- safety module --------------------------------------------------
        // What the Safety tab does, on this client only: it changes what this
        // client sends or shows, or hooks its own UI. Nothing here reaches
        // another player's machine.
        const safetyState = { antiTag: false, noTagUntil: 0 };
        const safetyHands = { L: null, R: null };
        const safetyHooks = { report: [], kick: [], platform: [], ping: [] };
        // the report hooks are installed once: a room change restarts the mods,
        // and hooking SendReport again on every restart chained a new hook on
        // top of the one already there
        let safetyReportOn = false;
        function safetyLocalPlayer() {
            try {
                const np = NetworkSystem.method("get_LocalPlayer").invoke();
                if (np && !np.isNull())
                    return np;
            }
            catch (_) { }
            try {
                return PhotonNetwork.method("get_LocalPlayer").invoke();
            }
            catch (_) {
                return null;
            }
        }
        function safetyInfection() {
            try {
                const gm = GameMode.method("get_Instance").invoke();
                if (!gm || gm.isNull())
                    return null;
                return gm.field("infection").value ?? gm.field("infectedPlayers").value ?? null;
            }
            catch (_) {
                return null;
            }
        }
        function safetyUntagSelf() {
            const me = safetyLocalPlayer(), inf = safetyInfection();
            if (!me || !inf)
                return false;
            try {
                inf.method("Remove", 1).invoke(me);
                return true;
            }
            catch (_) {
                return false;
            }
        }
        // Push the networked rig out of tag range, flush the view update, put it
        // back where the headset says it is - so no one's hit test lands on you.
        let safetyHideFrame = -1;
        function safetyHidePosition() {
            // a serialize is a pass over every PhotonView in the room, and this
            // ran one per frame while the mod was on - which is a lag source of
            // its own. Ten a second keeps the rig hidden for the tag checks
            // without the pass on every frame.
            if (frameCount - safetyHideFrame < 6)
                return;
            safetyHideFrame = frameCount;
            try {
                const t = getTransform(LocalRig);
                const real = t.method("get_position").invoke();
                if (!real || real.isNull())
                    return;
                t.method("set_position").invoke([real.field("x").value, -9999, real.field("z").value]);
                serialize();
                t.method("set_position").invoke(real);
            }
            catch (_) { }
        }
        // Hook one method into a bucket, so that bucket can be reverted on its own.
        function safetyHook(bucket, klass, name, argc, replacement) {
            if (klass == null)
                return false;
            try {
                const m = klass.method(name, argc);
                if (!m)
                    return false;
                const addr = m.virtualAddress;
                const orig = m.implementation;
                m.implementation = function (...args) {
                    return replacement(orig, this, args);
                };
                safetyHooks[bucket].push(addr);
                return true;
            }
            catch (e) {
                console.log("[mods] safety: can't hook " + name + " (" + e + ")");
                return false;
            }
        }
        function safetyUnhook(bucket) {
            for (const addr of safetyHooks[bucket]) {
                try {
                    Interceptor.revert(addr);
                }
                catch (_) { }
            }
            try {
                Interceptor.flush();
            }
            catch (_) { }
            safetyHooks[bucket] = [];
        }
        // Blocks the report button before its UI opens, on every class this build
        // still carries one on, and drops every report fired from this client.
        // A report goes out through MonkeAgent.SendReport(reason, userId,
        // nickName), which is the call the menu this was ported from blocks.
        // Blocking that is what actually stops a report; the report button only
        // opens the panel. A report that names the local player is not only
        // dropped: this client leaves the room on the spot.
        function safetyAntiReport(on) {
            if (!on) {
                safetyReportOn = false;
                safetyUnhook("report");
                return 0;
            }
            if (safetyReportOn)
                return safetyHooks.report.length;
            safetyReportOn = true;
            let hooked = 0;
            try {
                if (MonkeAgent && safetyHook("report", MonkeAgent, "SendReport", 3, (orig, self, args) => {
                    let mine = "";
                    try {
                        const lp = safetyLocalPlayer();
                        mine = lp ? String(lp.method("get_UserId", 0).invoke() ?? "") : "";
                    }
                    catch (_) { }
                    const id = String(args[1] ?? "");
                    console.log("[mods] anti report: a report from this client was dropped");
                    if (id && mine && id === mine)
                        antiReportFire("A report on you was sent - left");
                    return undefined;
                }))
                    hooked++;
            }
            catch (e) {
                console.log("[mods] anti report SendReport: " + e);
            }
            // also keep the panel from opening on this client. Only the class
            // that actually carries the call is hooked: asking every class
            // with "report" in its name used to fill the log with one error
            // per miss, which is what the ten "can't hook PressedReportButton"
            // lines in the log were.
            try {
                for (const k of ((AssemblyCSharp && AssemblyCSharp.classes) ?? [])) {
                    if (!/report/i.test(k.name))
                        continue;
                    let has = null;
                    try {
                        has = k.tryMethod("PressedReportButton", 0);
                    }
                    catch (_) { }
                    if (!has)
                        continue;
                    if (safetyHook("report", k, "PressedReportButton", 0, () => undefined))
                        hooked++;
                }
            }
            catch (e) {
                console.log("[mods] anti report scan: " + e);
            }
            return hooked;
        }
        // ---- anti report ----------------------------------------------------
        // A report is pressed by another player with their own hand. Nothing
        // about that press reaches this client: the report goes from the
        // reporting client straight to the server, so the only thing this
        // client can see is where the players are. The watch reads that and
        // leaves the room the frame one of them is at a report button.
        //
        // What it reads, and why each one is there:
        //   - the hands, because a press is a hand on the button (0.6 m);
        //   - the head, because a player leaning over the board is a press
        //     away (0.75 m);
        //   - the chest, the rig lifted along its own up axis, because the
        //     rig's position is on the floor and the button sits about a
        //     metre above it. That gap is why the body alone never came
        //     within reach, and why the watch only caught someone standing
        //     on the board.
        // The chest is read every frame, and the hands and the head only for
        // a player within 2.5 m of a button, so the frame is one call per
        // player and the fine check runs only where it can matter.
        const antiReport = {
            on: false,
            stay: false,     // armed again after a leave, or switched off (Board Watch)
            chest: 1.25,     // how far up the rig's own up axis the chest is
            // A press is a hand ON the button, so the hand is what counts and
            // it counts close: a lobby where everyone stands at the board was
            // tripping a wide reach on people who were only standing there.
            reachBody: 0.5,   // chest to button: standing right at it
            reachHand: 0.35,  // hand to button: pressing it, and no further
            reachHead: 0.45,  // head to button: leaning over it
            points: [],      // [x, y, z] of every report button this room has
            nextScan: 0,     // frameCount the buttons are found again on
            rigs: [],        // { t, hands, head } for every other player
            nextRigs: 0,     // frameCount those are looked up again on
            lastFire: 0,     // when the last leave was made, so it stays one leave
            armedAt: 0,      // when the watch was armed, so a restart keeps it
            classes: null,   // every board / report class, resolved once
            misses: {},      // per class: how many scans it answered nothing in
            anchors: new Map(), // per object: where it was on the last scan
            moving: {},      // per object: it moved, so it is not a board
        };
        function antiReportPos(t) {
            if (!t)
                return null;
            // an object the room that was just left freed is not asked
            // anything: its transform is gone, and a call into it is the
            // crash this watch used to take every other lobby
            if (!liveUnity(t))
                return null;
            try {
                const p = t.method("get_position").invoke();
                if (!p || p.isNull())
                    return null;
                return [p.field("x").value, p.field("y").value, p.field("z").value];
            }
            catch (_) {
                return null;
            }
        }
        function antiReportNearest(p, pts) {
            let best = 1e9;
            for (const q of pts) {
                const dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2];
                const d2 = dx * dx + dy * dy + dz * dz;
                if (d2 < best)
                    best = d2;
            }
            return best === 1e9 ? 1e9 : Math.sqrt(best);
        }
        // The chest of a player: the rig's own position lifted along the up
        // axis cached with it. The up vector is read with the rigs, every 45
        // frames, not every frame: a rig does not tilt, and two calls a frame
        // per player was the watch spending on nothing.
        function antiReportChest(rig) {
            if (!rig.t)
                return null;
            if (!liveUnity(rig.t))
                return null;
            try {
                const p = rig.t.method("get_position").invoke();
                if (!p || p.isNull())
                    return null;
                const up = rig.up;
                const x = p.field("x").value, y = p.field("y").value, z = p.field("z").value;
                if (up)
                    return [x + up[0] * antiReport.chest, y + up[1] * antiReport.chest, z + up[2] * antiReport.chest];
                return [x, y + antiReport.chest, z];
            }
            catch (_) {
                return null;
            }
        }
        // Every class this build could carry a report button or a board on,
        // resolved once: the button itself, the scoreboard, the scoreboard
        // updater, the meta report panel, and any class this build names a
        // report or a scoreboard on. The walk over every assembly happens
        // here, once - doing it on every scan is what made the watch lag.
        function antiReportClasses() {
            if (antiReport.classes)
                return antiReport.classes;
            const list = [];
            const add = (k) => {
                if (!k || list.includes(k))
                    return;
                list.push(k);
            };
            add(GorillaReportButton);
            add(ScoreboardCls);
            for (const name of ["GorillaScoreboardTotalUpdater", "GorillaScoreboard", "GorillaScoreBoard",
                "GorillaMetaReport", "GorillaPlayerScoreboardLine", "GorillaScoreboardLine"]) {
                try {
                    add(cls(AssemblyCSharp, name));
                }
                catch (_) { }
            }
            try {
                for (const a of Il2Cpp.domain.assemblies) {
                    let classes = null;
                    try {
                        classes = a.image.classes;
                    }
                    catch (_) { }
                    if (!classes)
                        continue;
                    for (const k of classes)
                        if (/score ?board|report/i.test(k.name))
                            add(k);
                }
            }
            catch (_) { }
            antiReport.classes = list;
            console.log("[mods] anti report: " + list.length + " class(es) to ask - " +
                list.map(k => k.name).slice(0, 10).join(", "));
            return list;
        }
        // Every report button in the room. The classes are resolved once, and
        // a class that answers nothing twice is not asked again - on this
        // build the button has no instances at all, and asking is a walk of
        // the whole scene each time. An object of one of these classes that
        // sits within a metre of your own head or hands is a panel on you,
        // not a board in the room, and it is dropped: that is why an anchor
        // on your wrist was being watched instead of the board.
        // A board does not move. An object of these classes that moves between
        // scans is a panel on a player - the Meta report panel, or a scoreboard
        // set to follow the hand - and a watch that took it fired at whoever
        // stood near it at all times, with nobody at the board. The first scan
        // only remembers where each one is; from the second on, an object that
        // stayed put is a board and one that moved is not.
        function antiReportStatic(o) {
            const p = antiReportPos(getTransform(o));
            if (!p)
                return null;
            const key = o.handle.toString();
            const was = antiReport.anchors.get(key);
            antiReport.anchors.set(key, p);
            if (!was)
                return null;
            const moved = Math.hypot(p[0] - was[0], p[1] - was[1], p[2] - was[2]) > 0.35;
            if (moved) {
                antiReport.moving[key] = true;
                console.log("[mods] anti report: an object moved, it is not a board");
            }
            return antiReport.moving[key] ? null : p;
        }
        // The buttons that report YOU: the game keeps one line per player on
        // the scoreboard, and each line carries the buttons that report that
        // player - so the ones for you are on your own line, read off the
        // player id. That is where the game puts them, and scanning the scene
        // for any object named for a report never found them (the button class
        // has no instances before the scoreboard is built).
        function antiReportScan() {
            const pts = [];
            let lines = null;
            try {
                if (ScoreboardUpdaterClass)
                    lines = ScoreboardUpdaterClass.field("allScoreboardLines").value;
            }
            catch (_) { }
            if (!lines || lines.isNull()) {
                if (!antiReport.misses["board"]) {
                    antiReport.misses["board"] = 1;
                    console.log("[mods] anti report: no scoreboard list in this build");
                }
                antiReport.points = pts;
                return 0;
            }
            let mine = "";
            try {
                const np = PhotonNetwork.method("get_LocalPlayer").invoke();
                mine = np && !np.isNull() ? String(np.method("get_UserId").invoke()) : "";
            }
            catch (_) { }
            let count = 0;
            try {
                count = Number(lines.method("get_Count", 0).invoke());
            }
            catch (_) {
                count = 0;
            }
            let linesCount = 0, myLines = 0;
            for (let i = 0; i < count; i++) {
                let line = null;
                try {
                    line = lines.method("get_Item", 1).invoke(i);
                }
                catch (_) {
                    continue;
                }
                if (!line || line.isNull() || !liveUnity(line))
                    continue;
                linesCount++;
                let lineId = "";
                try {
                    const lp = line.field("linePlayer").value;
                    // a line from the room that was just left is not read:
                    // its player was freed with that room
                    lineId = lp && !lp.isNull() && liveUnity(lp) ? String(lp.method("get_UserId").invoke()) : "";
                }
                catch (_) { }
                if (!mine || lineId !== mine)
                    continue;
                myLines++;
                for (const name of ["reportButton", "cheatingButton", "hateSpeechButton", "toxicityButton",
                    "cancelButton", "muteButton"]) {
                    try {
                        const b = line.field(name).value;
                        if (!b || b.isNull() || !liveUnity(b))
                            continue;
                        const p = antiReportPos(getTransform(b));
                        if (p)
                            pts.push(p);
                    }
                    catch (_) { }
                }
            }
            antiReport.points = pts;
            const key = linesCount + ":" + myLines;
            if (!antiReport.misses["said"] || antiReport.misses["said"] !== key) {
                antiReport.misses["said"] = key;
                console.log("[mods] anti report: " + linesCount + " scoreboard line(s), " + myLines +
                    " yours, " + pts.length + " button(s)");
            }
            if (pts.length)
                console.log("[mods] anti report: first button at " + pts[0].map(v => v.toFixed(1)).join(", "));
            return pts.length;
        }
        // A report press is on the wire. The report button plays hand tap 67,
        // which every client receives as RPC_PlayHandTap - the same signal the
        // game's own menu uses. Its sender is the player pressing it, so the
        // press is known without guessing: this is the trigger that catches a
        // press from across the room. The hook is installed once and answers
        // from a flag, so it is never reverted.
        const reportPress = { on: false, hooked: false, rig: null, actor: 0, at: 0 };
        function antiReportRigByActor(actor) {
            try {
                const all = allRigList();
                for (let i = 0; i < all.length; i++) {
                    const rig = all.get(i);
                    if (!rig || rig.isNull() || !liveUnity(rig) || playerIsLocal(rig))
                        continue;
                    try {
                        const np = rigNetPlayer(rig);
                        if (np && Number(np.method("get_ActorNumber").invoke()) === actor)
                            return rig;
                    }
                    catch (_) { }
                }
            }
            catch (_) { }
            return null;
        }
        function antiReportPressHook(on) {
            if (!LoadBalancingClientClass)
                return 0;
            if (!reportPress.hooked) {
                let m = null;
                for (const argc of [1, 2, 3]) {
                    if (m)
                        break;
                    try {
                        m = LoadBalancingClientClass.tryMethod("OnEvent", argc);
                    }
                    catch (_) { }
                }
                if (!m) {
                    console.log("[mods] anti report: no OnEvent on the client");
                    return 0;
                }
                const param = m.parameterCount;
                try {
                    Interceptor.attach(m.virtualAddress, {
                        onEnter(args) {
                            if (!reportPress.on)
                                return;
                            // nothing is read while the game is leaving or
                            // building a room: the event belongs to the
                            // lobby that is being torn down
                            try {
                                if (globalThis.__menuQuiet && globalThis.__menuQuiet())
                                    return;
                            }
                            catch (_) { }
                            try {
                                const data = args[param];
                                if (!data)
                                    return;
                                // EventData carries Code, CustomData and Sender
                                // as fields, not as properties
                                let code = -1;
                                try {
                                    code = Number(data.field("Code").value);
                                }
                                catch (_) {
                                    code = Number(data.method("get_Code", 0).invoke());
                                }
                                if (code !== 200)
                                    return;
                                let ht = null;
                                try {
                                    ht = data.field("CustomData").value;
                                }
                                catch (_) {
                                    ht = data.method("get_CustomData", 0).invoke();
                                }
                                if (!ht || ht.isNull())
                                    return;
                                const index = Number(ht.method("get_Item", 1).invoke(5));
                                const settings = PhotonNetwork.method("get_PhotonServerSettings").invoke();
                                const list = settings.field("RpcList").value;
                                if (!/PlayHandTap/i.test(String(list.get(index) ?? "")))
                                    return;
                                const rpcArgs = ht.method("get_Item", 1).invoke(4);
                                if (Number(rpcArgs.method("Get", 1).invoke(0)) !== 67)
                                    return;
                                let actor = 0;
                                try {
                                    actor = Number(data.field("Sender").value);
                                }
                                catch (_) {
                                    actor = Number(data.method("get_Sender", 0).invoke());
                                }
                                // the rig is NOT looked for here. This runs
                                // inside the client's own event dispatch, and
                                // walking the scene from it - across a lobby
                                // change above all - is what took the app
                                // down. The actor is kept, and the tick on
                                // the frame looks the rig up.
                                reportPress.actor = actor;
                                reportPress.at = Date.now();
                            }
                            catch (_) { }
                        },
                    });
                    reportPress.hooked = true;
                    console.log("[mods] anti report: press hook installed (" + param + " arg)");
                }
                catch (e) {
                    console.log("[mods] anti report: press hook: " + e);
                }
            }
            reportPress.on = !!on;
            return 1;
        }
        // The transforms a report is pressed from: both hands, the head, and
        // the rig itself for the chest. The hands come from the VRMap the rig
        // carries, and from the property of that name where a build has that
        // instead; a build with neither still gets the chest.
        function antiReportRigTargets(rig) {
            const hands = [];
            for (const name of ["leftHand", "rightHand"]) {
                let t = null;
                try {
                    const map = rig.field(name).value;
                    if (map && !map.isNull())
                        t = map.field("rigTarget").value;
                }
                catch (_) { }
                if (!t || t.isNull()) {
                    t = null;
                    // the transform itself, which is what this build keeps:
                    // the punch mod reads rightHandTransform off the rig, so
                    // the same field is tried here before the property
                    try {
                        t = rig.field(name + "Transform").value;
                    }
                    catch (_) {
                        t = null;
                    }
                }
                if (!t || t.isNull()) {
                    t = null;
                    try {
                        t = rig.method("get_" + name, 0).invoke();
                    }
                    catch (_) {
                        t = null;
                    }
                }
                if (t && !t.isNull())
                    hands.push(t);
            }
            let head = null;
            for (const name of ["head", "headTransform"]) {
                try {
                    const map = rig.field(name).value;
                    if (!map || map.isNull())
                        continue;
                    // a VRMap carries the transform on rigTarget, a plain
                    // transform is the transform
                    let t = null;
                    try {
                        t = map.field("rigTarget").value;
                    }
                    catch (_) { }
                    head = t && !t.isNull() ? t : map;
                    if (head && !head.isNull())
                        break;
                    head = null;
                }
                catch (_) { }
            }
            if (!head)
                try {
                    head = rig.method("get_head", 0).invoke();
                }
                catch (_) {
                    head = null;
                }
            const t = getTransform(rig);
            let up = null;
            try {
                const u = t && !t.isNull() ? t.method("get_up").invoke() : null;
                if (u && !u.isNull())
                    up = [u.field("x").value, u.field("y").value, u.field("z").value];
            }
            catch (_) { }
            return { rig, t: t && !t.isNull() ? t : null, hands, head, up };
        }
        function antiReportRefresh() {
            const rigs = [];
            try {
                const all = allRigList();
                for (let i = 0; i < all.length; i++) {
                    const rig = all.get(i);
                    if (!rig || rig.isNull() || !liveUnity(rig) || playerIsLocal(rig))
                        continue;
                    const t = antiReportRigTargets(rig);
                    if (t.t || t.hands.length || t.head)
                        rigs.push(t);
                }
            }
            catch (_) { }
            antiReport.rigs = rigs;
            return rigs.length;
        }
        // One leave, then quiet for a moment: the room is still being left for
        // a frame or two, and a second leave on the way out is what would take
        // the app down with it.
        function antiReportFire(why) {
            const now = Date.now();
            if (now - antiReport.lastFire < 4000)
                return;
            antiReport.lastFire = now;
            antiReport.points = [];
            antiReport.nextScan = 0;
            antiReport.rigs = [];
            antiReport.nextRigs = 0;
            if (!antiReport.stay)
                antiReport.on = false;
            console.log("[mods] anti report: " + why);
            let left = false;
            try {
                left = !!(globalThis.lilbobs && globalThis.lilbobs.disconnect(why));
            }
            catch (e) {
                console.log("[mods] anti report leave: " + e);
            }
            if (!left)
                sendNotification("Anti report: not in a room", false, 8);
        }
        // The board and the players, kept up to date for both reactions: the
        // leave and the host kick read the same board and the same players.
        function antiReportWatch() {
            if (frameCount >= antiReport.nextScan) {
                // the board is looked for every three seconds: the scan asks
                // one class at a time and keeps what answered, so this is one
                // walk of the scene, not ten
                // the board is looked for every ten seconds: the log showed the
                // walk repeated every three and a half, and its line repeating
                // on every walk for a count that had not changed
                antiReport.nextScan = frameCount + 900;
                // every tenth scan every class is asked again, so a board that
                // only appears once the room fills up is still found
                antiReport.scans = (antiReport.scans || 0) + 1;
                if (antiReport.scans % 10 === 0)
                    antiReport.misses = {};
                const found = antiReportScan();
                if (antiReport.said !== found) {
                    antiReport.said = found;
                    console.log("[mods] anti report: " + found + " report button(s)");
                }
            }
            if (!antiReport.points.length)
                return false;
            if (frameCount >= antiReport.nextRigs) {
                antiReport.nextRigs = frameCount + 45;
                antiReportRefresh();
            }
            return true;
        }
        // The nearest player at a report button, and what it was read from: the
        // closest of the hands, the head and the chest. Nothing about another
        // player's press is on the wire, so proximity to the button is the
        // trigger both reactions use.
        function antiReportNearestPlayer() {
            const pts = antiReport.points;
            if (!pts.length)
                return null;
            const far = 2.5 + antiReport.reachBody;
            let best = null;
            for (const rig of antiReport.rigs) {
                const chest = antiReportChest(rig);
                const d = chest ? antiReportNearest(chest, pts) : 1e9;
                if (chest && d > far)
                    continue;
                let why = "";
                for (const t of rig.hands) {
                    const p = antiReportPos(t);
                    if (p && antiReportNearest(p, pts) <= antiReport.reachHand) {
                        why = "A hand is at a report button";
                        break;
                    }
                }
                if (!why && rig.head) {
                    const p = antiReportPos(rig.head);
                    if (p && antiReportNearest(p, pts) <= antiReport.reachHead)
                        why = "A player is over a report button";
                }
                if (!why && chest && d <= antiReport.reachBody)
                    why = "A player is " + d.toFixed(2) + "m from a report button";
                if (!why)
                    continue;
                if (!best || d < best.d)
                    best = { rig, d, why };
            }
            return best;
        }
        function antiReportTick() {
            if (!antiReport.on && !lockdown.on)
                return;
            // a press that named itself on the wire: the actor is kept by the
            // hook, and the rig behind it is looked up here, on the frame. A
            // lookup inside the event dispatch is what crashed the app across
            // a lobby change; this one is a frame late and checks the object.
            if (reportPress.on && reportPress.actor && Date.now() - reportPress.at < 1000) {
                const actor = reportPress.actor;
                reportPress.actor = 0;
                try {
                    reportPress.rig = antiReportRigByActor(actor);
                }
                catch (_) {
                    reportPress.rig = null;
                }
            }
            if (reportPress.on && reportPress.rig) {
                const rig = reportPress.rig;
                reportPress.rig = null;
                // a rig from the room that was just left is not a rig: its
                // transform is freed, and asking it anything is the crash
                if (liveUnity(rig) && !playerIsLocal(rig)) {
                    antiReportFire("A report was pressed on you - left");
                    return;
                }
            }
            if (!antiReportWatch())
                return;
            const hit = antiReportNearestPlayer();
            if (!hit)
                return;
            const now = Date.now();
            // The host reaction first: the reporter is kicked, and the lobby
            // stays. It is only sent when this client already holds the host,
            // since taking the host is a round trip of its own.
            if (lockdown.on && now >= lockdown.nextKick && hostIsMaster()) {
                lockdown.nextKick = now + 1500;
                const player = kickPlayerPhoton(hit.rig);
                const name = kickPlayerName(player);
                if (player && hostKick(player)) {
                    console.log("[mods] anti ban: kicked " + (name || "player") + " at the board");
                    sendNotification("Kicked " + (name || "a player") + " at the board", false, 4);
                }
            }
            if (!antiReport.on)
                return;
            // and the leave, which is the reaction that always happens. The
            // player at the board is kicked on the way out as well, when this
            // client already holds the host.
            try {
                const player = kickPlayerPhoton(hit.rig);
                if (player && hostKick(player))
                    console.log("[mods] anti report: kicked the player at the board");
            }
            catch (_) { }
            antiReportFire(hit.why + " - left");
        }
        // ---- host lockdown (anti ban) ----------------------------------------
        // A report is a post from the reporting client, tied to the room it was
        // made in. A PC menu's anti-ban is a host reaction: take the host,
        // keep the room closed to joins, and kick whoever walks up to the
        // board, so there is nobody left in it to make the report. Both use
        // the watch above - proximity to a report button is the only thing
        // another player's press shows on this client.
        const lockdown = { on: false, closedAt: 0, nextAsk: 0, nextKick: 0 };
        // Everything below resolves the client through photonNet(): PhotonNetwork
        // is a class handle that is null on a build that names it elsewhere,
        // and a null there made every kick and every host call answer nothing.
        function hostIsMaster() {
            const p = photonNet();
            if (!p)
                return false;
            try {
                return !!p.method("get_IsMasterClient").invoke();
            }
            catch (_) {
                return false;
            }
        }
        function hostAsk() {
            const p = photonNet();
            if (!p)
                return false;
            try {
                p.method("SetMasterClient", 1).invoke(p.method("get_LocalPlayer").invoke());
            }
            catch (e) {
                console.log("[Lilbobs] SetMasterClient: " + e);
                return false;
            }
            // asked for, and only then flushed: the flush used to sit inside
            // the same try, so its own failure read as the request failing
            sendAllOutgoing();
            console.log("[Lilbobs] asked for the host");
            return true;
        }
        // What the kick is working with, right now: whether the client was
        // found, whether you hold the host, how many players are in the room,
        // and what is queued. This one line is what says why a kick does
        // nothing instead of another guess.
        function kickInfo() {
            const p = photonNet();
            let players = 0, queued = kickQueue.list.length, master = false;
            try {
                master = !!(p && p.method("get_IsMasterClient").invoke());
            }
            catch (_) { }
            try {
                const room = p ? p.method("get_CurrentRoom").invoke() : null;
                if (room && !room.isNull()) {
                    const list = room.method("get_Players").invoke();
                    players = list && !list.isNull() ? Number(list.method("get_Count", 0).invoke()) : 0;
                }
            }
            catch (_) { }
            const msg = (p ? "client" : "NO client") + (master ? ", host" : ", not host") +
                ", " + players + " player(s), " + queued + " queued";
            console.log("[mods] kick info: " + msg);
            return msg;
        }
        // The room is closed to joins: a player who is not in it cannot report
        // what happens in it. It is closed again every two seconds, since a
        // build can reset the flags.
        function hostCloseRoom() {
            let room = null;
            try {
                const p = photonNet();
                room = p ? p.method("get_CurrentRoom").invoke() : null;
            }
            catch (_) { }
            if (!room || room.isNull())
                return false;
            let ok = false;
            for (const name of ["set_IsOpen", "set_IsVisible"]) {
                try {
                    room.method(name, 1).invoke(false);
                    ok = true;
                }
                catch (_) { }
            }
            if (ok)
                try {
                    sendAllOutgoing();
                }
                catch (_) { }
            return ok;
        }
        // The room is opened again when the lockdown is switched off: it was
        // this button that closed it, so it is this button that opens it.
        function hostOpenRoom() {
            let room = null;
            try {
                const p = photonNet();
                room = p ? p.method("get_CurrentRoom").invoke() : null;
            }
            catch (_) { }
            if (!room || room.isNull())
                return false;
            let ok = false;
            for (const name of ["set_IsOpen", "set_IsVisible"]) {
                try {
                    room.method(name, 1).invoke(true);
                    ok = true;
                }
                catch (_) { }
            }
            if (ok)
                try {
                    sendAllOutgoing();
                }
                catch (_) { }
            return ok;
        }
        // The kick only a host can make: one player, now. Taking the host is a
        // round trip, so it is never mixed into the same call.
        function hostKick(player) {
            if (!player || player.isNull())
                return false;
            // the same resolve the rest uses: PhotonNetwork alone is null on a
            // build that names the class elsewhere, and a null there made every
            // kick answer nothing
            const p = photonNet();
            if (!p || !hostIsMaster())
                return false;
            try {
                const closed = !!p.method("CloseConnection", 1).invoke(player);
                // the flush cannot undo the close, and it must not report it as
                // one that did not happen
                try {
                    sendAllOutgoing();
                }
                catch (_) { }
                return closed;
            }
            catch (e) {
                console.log("[Lilbobs] CloseConnection: " + e);
                return false;
            }
        }
        // The host is kept and the room is kept closed: if the host is lost it
        // is asked for again, and if the room is opened it is closed again.
        function lockdownTick() {
            if (!lockdown.on)
                return;
            const now = Date.now();
            if (!hostIsMaster()) {
                if (now >= lockdown.nextAsk) {
                    lockdown.nextAsk = now + 400;
                    hostAsk();
                }
                return;
            }
            if (now >= lockdown.closedAt) {
                lockdown.closedAt = now + 2000;
                if (!hostCloseRoom())
                    console.log("[mods] anti ban: could not close the room");
            }
        }
        // What the watch is reading right now. This is what tells "the board
        // was never found" apart from "the board was found and nobody came
        // within reach", which are the two ways it used to look idle.
        function antiReportInfo() {
            if (!antiReport.on && !lockdown.on)
                return "off";
            if (!antiReport.points.length)
                antiReportScan();
            antiReportRefresh();
            let best = 1e9;
            for (const rig of antiReport.rigs) {
                const chest = antiReportChest(rig);
                if (!chest)
                    continue;
                const d = antiReportNearest(chest, antiReport.points);
                if (d < best)
                    best = d;
            }
            const mode = antiReport.on && lockdown.on ? "leave + host kick" : antiReport.on ? "leave" : "host kick";
            const msg = mode + ", " + antiReport.points.length + " button(s)" +
                (antiReport.points.length ? " at " + antiReport.points[0].map(v => v.toFixed(1)).join(", ") : "") +
                ", " + antiReport.rigs.length + " player(s)" +
                (best < 1e9 ? ", nearest " + best.toFixed(2) + "m" : ", nobody near") +
                (lockdown.on ? (hostIsMaster() ? ", host" : ", not host") : "");
            console.log("[mods] anti report: " + msg);
            return msg;
        }
        function antiReportArm(stay) {
            const now = Date.now();
            // Board Watch switches itself off when it fires. The room change
            // that follows restarts every mod a moment later, and that restart
            // leaves it off instead of arming the watch again: only a press of
            // its own comes back on.
            if (!stay && antiReport.lastFire && now - antiReport.lastFire < 3000) {
                antiReport.on = false;
                antiReport.stay = false;
                antiReport.lastFire = 0;
                return;
            }
            // A room change restarts every mod, so the watch is armed again
            // with the room that came in. It was already armed a moment ago,
            // so nothing is scanned or announced a second time, and the leave
            // it just made stays one leave.
            const again = antiReport.on && antiReport.stay === stay && now - antiReport.armedAt < 3000;
            antiReport.armedAt = now;
            antiReport.on = true;
            antiReport.stay = stay;
            if (again)
                return;
            antiReport.points = [];
            antiReport.nextScan = 0;
            antiReport.rigs = [];
            antiReport.nextRigs = 0;
            // Anti Report also blocks this client's own report panel and drops a
            // report fired from here; Board Watch only watches the board.
            let hooked = 0;
            if (stay) {
                try {
                    hooked = safetyAntiReport(true);
                }
                catch (e) {
                    console.log("[mods] anti report hooks: " + e);
                }
                // and the press on the wire: the event hook is installed once
                // and answers from a flag
                try {
                    antiReportPressHook(true);
                }
                catch (e) {
                    console.log("[mods] anti report press: " + e);
                }
            }
            const n = antiReportScan();
            console.log("[mods] anti report armed: " + n + " board point(s), " + hooked + " hook(s)");
            sendNotification(n ? "Watching " + n + " report button(s)" : "No button found yet - it keeps looking (see Report Watch Info)", n ? 4 : 8);
        }
        function antiReportDisarm() {
            antiReport.on = false;
            antiReport.stay = false;
            // the board and the players are shared with Anti Ban, so they are
            // only cleared when nothing else is watching them
            if (!lockdown.on) {
                antiReport.points = [];
                antiReport.rigs = [];
            }
            try {
                safetyAntiReport(false);
            }
            catch (_) { }
            try {
                antiReportPressHook(false);
            }
            catch (_) { }
            sendNotification("Anti report off");
        }
        // Drops kick / ban RPCs before this client acts on them.
        function safetyAntiRpcKick(on) {
            if (!on) {
                safetyUnhook("kick");
                return false;
            }
            const pv = cls(PhotonUnityNetworking, "Photon.Pun.PhotonView");
            return safetyHook("kick", pv, "RPC", 3, (orig, self, args) => {
                const n = String(args[0] ?? "").toLowerCase();
                if (/kick|disconnect|ban/.test(n))
                    return undefined;
                return orig.apply(self, args);
            });
        }
        // The platform a client reports is built from SystemInfo.deviceModel.
        function safetyPlatformSpoof(on) {
            const si = cls(UnityEngineCore, "UnityEngine.SystemInfo");
            if (!on) {
                safetyUnhook("platform");
                return false;
            }
            return safetyHook("platform", si, "get_deviceModel", 0, () => Il2Cpp.string("Quest 2"));
        }
        // The ping the scoreboard reads comes from PhotonNetwork.GetPing.
        function safetyPingSpoof(on, extra = 120) {
            if (!on) {
                safetyUnhook("ping");
                return false;
            }
            return safetyHook("ping", PhotonNetwork, "GetPing", 0, (orig, self) => {
                try {
                    return (Number(orig.call(self)) || 0) + extra;
                }
                catch (_) {
                    return extra;
                }
            });
        }
        // ---- what the title bar and the console call -------------------------
        // Where each way out of the room is read, in the order it is tried:
        //   0. NetworkSystem.ReturnToSinglePlayer - the call GT's own Disconnect
        //      makes. It leaves the room, closes the connection and drops the
        //      player back to the single-player menu.
        //   1. the same call on the class, for a build whose instance is gone
        //      but whose static is still there
        //   2. PhotonNetwork.LeaveRoom(false) asks Photon to leave without
        //      being kept on as an inactive player. LeaveRoom(true), which this
        //      button used to call, marks the player inactive in the room
        //      instead of leaving it.
        //   3. LeaveRoom() with no argument, for a build whose overload takes
        //      none
        //   4. PhotonNetwork.Disconnect(), the whole connection, last resort.
        //
        // The steps are tried one at a time, and the room is read again a
        // moment later to see whether the step took. A call that answers
        // without leaving is why the button and the watch only worked some of
        // the time: the old code took the first answer as the leave. Whichever
        // step takes, the rest are never sent.
        const leave = { step: 0, at: 0, until: 0, startAt: 0, forced: false, why: "" };
        function leaveInRoom() {
            try {
                const p = photonNet();
                if (p) {
                    try {
                        if (p.method("get_InRoom", 0).invoke())
                            return true;
                    }
                    catch (_) { }
                }
            }
            catch (_) { }
            try {
                return !!roomName();
            }
            catch (_) {
                return false;
            }
        }
        // Whether a leave is still being tried. The menu stays quiet while it
        // is: it is the same transition, and it ends when the leave lands.
        globalThis.__modsLeaveActive = () => !!leave.until;
        function leaveStep() {
            leave.at = Date.now();
            const step = leave.step++;
            if (step <= 0) {
                try {
                    if (NetworkSystem) {
                        NetworkSystem.method("ReturnToSinglePlayer", 0).invoke();
                        console.log("[Lilbobs] leave: NetworkSystem.ReturnToSinglePlayer");
                        return;
                    }
                }
                catch (e) {
                    console.log("[Lilbobs] leave: ReturnToSinglePlayer: " + e);
                }
                // the computer's own leave, which is the path Virtual Stump
                // answers when the network system does not answer it here
                try {
                    if (GorillaComputer) {
                        GorillaComputer.method("ReturnToSinglePlayer", 0).invoke();
                        console.log("[Lilbobs] leave: GorillaComputer.ReturnToSinglePlayer");
                        return;
                    }
                }
                catch (e) {
                    console.log("[Lilbobs] leave: GorillaComputer: " + e);
                }
            }
            if (step <= 1) {
                try {
                    if (NetworkSystemClass) {
                        NetworkSystemClass.method("ReturnToSinglePlayer", 0).invoke();
                        console.log("[Lilbobs] leave: ReturnToSinglePlayer (static)");
                        return;
                    }
                }
                catch (e) {
                    console.log("[Lilbobs] leave: ReturnToSinglePlayer (static): " + e);
                }
            }
            const p = photonNet();
            if (!p)
                return;
            if (step <= 2) {
                try {
                    p.method("LeaveRoom", 1).invoke(false);
                    console.log("[Lilbobs] leave: LeaveRoom(false)");
                    return;
                }
                catch (e) {
                    console.log("[Lilbobs] leave: LeaveRoom(false): " + e);
                }
            }
            if (step <= 3) {
                try {
                    p.method("LeaveRoom", 0).invoke();
                    console.log("[Lilbobs] leave: LeaveRoom()");
                    return;
                }
                catch (e) {
                    console.log("[Lilbobs] leave: LeaveRoom(): " + e);
                }
            }
            try {
                p.method("Disconnect", 0).invoke();
                console.log("[Lilbobs] leave: Disconnect()");
            }
            catch (e) {
                console.log("[Lilbobs] leave: Disconnect(): " + e);
            }
        }
        // One leave at a time. It starts on the frame it is asked for, each
        // frame after that reads the room again, and the next step is only
        // tried while the room is still there. It gives up after six seconds
        // rather than trying forever, and it says what happened either way.
        function leaveStart(why) {
            leave.why = why || "";
            if (!leaveInRoom()) {
                leave.until = 0;
                return false;
            }
            leave.step = 0;
            leave.at = 0;
            leave.startAt = Date.now();
            leave.forced = false;
            leave.until = Date.now() + 4500;
            leaveStep();
            return true;
        }
        function leaveTick() {
            if (!leave.until)
                return;
            const now = Date.now();
            if (!leaveInRoom()) {
                leave.until = 0;
                sendNotification(leave.why || "Disconnected", false, 4);
                return;
            }
            if (now > leave.until) {
                leave.until = 0;
                sendNotification("Could not leave - still in the room", false, 8);
                return;
            }
            // A leave that has not landed after a second and a half is forced:
            // the connection is dropped outright. A report board leaves you out
            // of the lobby on the spot, and a step that answers without
            // leaving must not be able to keep you in it.
            if (!leave.forced && now - leave.startAt > 1500) {
                leave.forced = true;
                try {
                    const p = photonNet();
                    if (p) {
                        p.method("Disconnect", 0).invoke();
                        console.log("[Lilbobs] leave: forced disconnect");
                    }
                }
                catch (e) {
                    console.log("[Lilbobs] leave: forced disconnect: " + e);
                }
            }
            if (now - leave.at >= 700)
                leaveStep();
        }
        globalThis.__modsLeaveTick = leaveTick;
        globalThis.lilbobs = {
            // The leave is handed to the next frame, which runs outside both the
            // menu's draw and the mods' own frame: leaving from inside the draw
            // and closing the socket in the same frame is what crashed the app,
            // and leaving from inside the mods' frame frees the rigs while the
            // rest of that frame still reads them. One frame later is 14 ms.
            disconnect: (why = "") => {
                const job = () => {
                    // The quiet starts before anything else: the frames after
                    // this one read nothing but the menu itself until the game
                    // has landed in the scene the leave loads.
                    try {
                        globalThis.__menuLeaveQuiet && globalThis.__menuLeaveQuiet();
                    }
                    catch (_) { }
                    try {
                        globalThis.__modsLobbyPause && globalThis.__modsLobbyPause();
                    }
                    catch (_) { }
                    try {
                        globalThis.__modsRoomReset && globalThis.__modsRoomReset();
                    }
                    catch (_) { }
                    // the leave is stepped and checked from here on, and it
                    // says when it lands: a call that answers without
                    // leaving is not taken as left
                    const left = leaveStart(why);
                    if (!left) {
                        try {
                            globalThis.__menuLeaveCancel && globalThis.__menuLeaveCancel();
                        }
                        catch (_) { }
                        sendNotification("Not in a room", false, 8);
                    }
                    return left;
                };
                try {
                    if (globalThis.__imguiMain) {
                        globalThis.__imguiMain(job, 0);
                        return true;
                    }
                }
                catch (_) { }
                return job();
            },
            reconnect: () => {
                try {
                    const room = PhotonNetwork.method("get_CurrentRoom").invoke();
                    const name = room && !room.isNull() ? room.method("get_Name").invoke().toString() : "";
                    PhotonNetwork.method("LeaveRoom", 1).invoke(true);
                    if (!name)
                        return false;
                    setTimeout(() => {
                        try {
                            PhotonNetwork.method("ReconnectAndRejoin").invoke();
                        }
                        catch (_) {
                            try {
                                PhotonNetwork.method("JoinRoom", 1).invoke(Il2Cpp.string(name));
                            }
                            catch (_) { }
                        }
                    }, 1500);
                    console.log("[Lilbobs] Reconnecting to " + name);
                    return true;
                }
                catch (e) {
                    console.log("[Lilbobs] Reconnect failed: " + e);
                    return false;
                }
            },
            untagSelf: safetyUntagSelf,
        };
        console.log("[Lilbobs] safety ready: lilbobs.disconnect() / lilbobs.reconnect() / lilbobs.untagSelf()");
        function createMaterial(shader) {
            const material = Material.new();
            return Material.method("CreateWithShader").invoke(material, shader);
        }
        // One object, and never a throw: a value this build does not answer,
        // or a setter it answers differently, leaves the object that was made
        // rather than ending the mod that asked for it. A primitive that was
        // made and then thrown away on its rotation is what kept the pearl,
        // the gun's beam and every ball the mods throw from ever showing.
        function createObject(pos = null, rot = null, scale = null, primitiveType = 3, colorArr = [1, 1, 1, 1], parent = null) {
            let obj = null;
            try {
                obj = GameObject.method("CreatePrimitive").invoke(primitiveType);
            }
            catch (e) {
                errOnce("create object", e);
            }
            if (!obj || obj.isNull())
                return null;
            try {
                const renderer = getComponent(obj, Renderer);
                if (renderer && !renderer.isNull()) {
                    if (colorArr[3] == 0) {
                        renderer.method("set_enabled", 1).invoke(false);
                    }
                    else {
                        const material = renderer.method("get_material").invoke();
                        // a build that has no GorillaTag/UberShader keeps the
                        // primitive's own shader: setting one that was not
                        // found leaves the material with no shader at all, and
                        // a ball with no shader is a ball nobody sees
                        if (UberShader)
                            material.method("set_shader").invoke(UberShader);
                        material.method("set_color").invoke(colorArr);
                    }
                }
            }
            catch (e) {
                errOnce("create object colour", e);
            }
            try {
                const transform = getTransform(obj);
                if (parent != null) {
                    transform.method("SetParent", 2).invoke(parent, false);
                }
                transform.method("set_position").invoke(pos ?? zeroVector ?? [0, 0, 0]);
                transform.method("set_rotation").invoke(rot ?? identityQuaternion ?? [0, 0, 0, 1]);
                transform.method("set_localScale").invoke(scale ?? oneVector ?? [1, 1, 1]);
            }
            catch (e) {
                errOnce("create object place", e);
            }
            return obj;
        }
        function sendNotification(text = "", _reload = true, _clear = 5) {
            try {
                MOD_NOTIFY(String(text).replace(/<[^>]+>/g, ""), 5);
            }
            catch (_) { }
        }
        // The hands hand back the top of the hand; the pointer beam and the guns
        // belong at the fingers instead, so they start a little way out along the
        // hand's own forward axis.
        const FINGER_REACH = 0.09;
        function fingerPos(hand) {
            if (!hand)
                return null;
            try {
                const p = hand.method("get_position").invoke();
                const f = hand.method("get_forward").invoke();
                if (!p || !f)
                    return p;
                return Vector3.method("op_Addition", 2).invoke(p, Vector3.method("op_Multiply", 2).invoke(f, FINGER_REACH));
            }
            catch (_) {
                return null;
            }
        }
        let gunLocked = false;
        let lockTarget = null;
        let GunPointer = null;
        let GunLine = null;
        function renderGun(overrideLayerMask = null) {
            // the hand is allowed to be missing: every caller runs a gun mod,
            // and a gun with no hand to point from has nothing to draw
            if (!rightHandTransform)
                return { ray: null, gunPointer: null };
            const StartPosition = fingerPos(rightHandTransform) ?? posOf(rightHandTransform);
            const Direction = rightHandTransform.method("get_forward").invoke();
            // the overload counts are given here, as the left-hand twin always
            // did: method("op_Division") with no count asks this build for a
            // zero-argument divide, which it has not got, so this threw before
            // the first ray was cast
            const DirectionDivided = Vector3.method("op_Division", 2).invoke(Direction, 4);
            const rayStartPosition = Vector3.method("op_Addition", 2).invoke(StartPosition, DirectionDivided);
            const layerMask = overrideLayerMask ?? -3180559;
            const hits = Physics.method("RaycastAll", 4).invoke(rayStartPosition, Direction, 512.0, layerMask);
            let finalDistance = Infinity;
            let finalRay = null;
            // an Il2Cpp array is read by index, the way every other scene list in
            // this script is read. Walking it with for...of, which it does not
            // answer, threw "hits is not iterable" on the first pull of the
            // trigger - which is why every right-hand gun did nothing at all
            for (let i = 0; i < hits.length; i++) {
                const hit = hits.get(i);
                const distance = Vector3.method("Distance", 2).invoke(hit.method("get_point").invoke(), StartPosition);
                if (distance < finalDistance) {
                    finalRay = hit;
                    finalDistance = distance;
                }
            }
            let EndPosition = null;
            if (gunLocked && lockTarget != null && !lockTarget.isNull()) {
                EndPosition = posOf(lockTarget);
            }
            else if (finalRay != null) {
                EndPosition = finalRay.method("get_point").invoke();
            }
            // nothing hit: aim the pointer out into the sky instead of throwing on a null ray
            if (EndPosition == null) {
                EndPosition = Vector3.method("op_Addition", 2).invoke(StartPosition, Vector3.method("op_Multiply", 2).invoke(Direction, 512));
            }
            if (Vector3.method("op_Equality", 2).invoke(EndPosition, zeroVector)) {
                const farDirection = Vector3.method("op_Multiply", 2).invoke(Direction, 512);
                EndPosition = Vector3.method("op_Addition", 2).invoke(StartPosition, farDirection);
            }
            if (GunPointer == null) {
                GunPointer = createObject(EndPosition, identityQuaternion, [0.1, 0.1, 0.1], 0, [1, 1, 1, 1]);
            }
            GunPointer.method("SetActive").invoke(true);
            const pointerTransform = getTransform(GunPointer);
            pointerTransform.method("set_position").invoke(EndPosition);
            const PointerRenderer = getComponent(GunPointer, Renderer);
            const material = PointerRenderer.method("get_material").invoke();
            try { material.method("set_shader").invoke(TextShader); } catch (_) { }
            const pointerColor = uiColor((gunLocked || rightTrigger) ? "Text" : "Accent");
            material.method("set_color").invoke(pointerColor);
            const collider = getComponent(GunPointer, Collider);
            if (collider != null) {
                Destroy(collider);
            }
            if (GunLine == null) {
                const lineObj = createObject(zeroVector, identityQuaternion, oneVector, 0, [0, 0, 0, 0]);
                GunLine = addComponent(lineObj, LineRenderer);
            }
            else {
                GunLine.method("get_gameObject").invoke().method("SetActive").invoke(true);
            }
            const lineMaterial = GunLine.method("get_material").invoke();
            try { lineMaterial.method("set_shader").invoke(TextShader); } catch (_) { }
            GunLine.method("set_startColor").invoke(uiColor("Accent"));
            GunLine.method("set_endColor").invoke(uiColor("Accent"));
            const lineWidth = 0.025;
            GunLine.method("set_startWidth").invoke(lineWidth);
            GunLine.method("set_endWidth").invoke(lineWidth);
            GunLine.method("set_positionCount").invoke(2);
            GunLine.method("set_useWorldSpace").invoke(true);
            GunLine.method("set_numCapVertices").invoke(10);
            GunLine.method("SetPosition").invoke(0, StartPosition);
            GunLine.method("SetPosition").invoke(1, EndPosition);
            if (rightTrigger || gunLocked) {
                const Step = 10;
                GunLine.method("set_positionCount").invoke(Step);
                GunLine.method("SetPosition").invoke(0, StartPosition);
                for (let i = 1; i < (Step - 1); i++) {
                    const t = i / (Step - 1);
                    const Position = Vector3.method("Lerp", 3).invoke(StartPosition, EndPosition, t);
                    const randomValue = Math.random();
                    let offset = zeroVector;
                    if (randomValue > 0.75) {
                        offset = [
                            (Math.random() * 0.2) - 0.1,
                            (Math.random() * 0.2) - 0.1,
                            (Math.random() * 0.2) - 0.1
                        ];
                    }
                    const finalPosition = Vector3.method("op_Addition", 2).invoke(Position, offset);
                    GunLine.method("SetPosition").invoke(i, finalPosition);
                }
                GunLine.method("SetPosition").invoke(Step - 1, EndPosition);
            }
            return { ray: finalRay, gunPointer: GunPointer };
        }
        function renderGunLeft(overrideLayerMask = null) {
            // same guard as the right hand: a gun with no hand has nothing to aim
            if (!leftHandTransform)
                return { ray: null, gunPointer: null };
            const StartPosition = fingerPos(leftHandTransform) ?? posOf(leftHandTransform);
            const Direction = leftHandTransform.method("get_forward").invoke();
            const DirectionDivided = Vector3.method("op_Division", 2).invoke(Direction, 4);
            const rayStartPosition = Vector3.method("op_Addition", 2).invoke(StartPosition, DirectionDivided);
            const layerMask = overrideLayerMask ?? -3180559;
            const hits = Physics.method("RaycastAll", 4).invoke(rayStartPosition, Direction, 512.0, layerMask);
            let finalDistance = Infinity;
            let finalRay = null;
            for (let _i = 0; _i < hits.length; _i++) {
                const hit = hits.get(_i);
                const distance = Vector3.method("Distance", 2).invoke(hit.method("get_point").invoke(), StartPosition);
                if (distance < finalDistance) {
                    finalRay = hit;
                    finalDistance = distance;
                }
            }
            const zeroVec = Vector3.field("zeroVector").value;
            const EndPosition = finalRay
                ? finalRay.method("get_point").invoke()
                : Vector3.method("op_Addition", 2).invoke(StartPosition, Vector3.method("op_Multiply", 2).invoke(Direction, 512));
            if (GunPointer == null)
                GunPointer = createObject(EndPosition, identityQuaternion, [0.1, 0.1, 0.1], 0, [1, 1, 1, 1]);
            GunPointer.method("SetActive").invoke(true);
            getTransform(GunPointer).method("set_position").invoke(EndPosition);
            const pr = getComponent(GunPointer, Renderer);
            const pm = pr.method("get_material").invoke();
            try { pm.method("set_shader").invoke(TextShader); } catch (_) { }
            pm.method("set_color").invoke(uiColor(leftTrigger ? "Text" : "Accent"));
            const col = getComponent(GunPointer, Collider);
            if (col != null)
                Destroy(col);
            if (GunLine == null) {
                const lineObj = createObject(zeroVec, identityQuaternion, oneVector, 0, [0, 0, 0, 0]);
                GunLine = addComponent(lineObj, LineRenderer);
            }
            else {
                GunLine.method("get_gameObject").invoke().method("SetActive").invoke(true);
            }
            const lm = GunLine.method("get_material").invoke();
            try { lm.method("set_shader").invoke(TextShader); } catch (_) { }
            GunLine.method("set_startColor").invoke(uiColor("Accent"));
            GunLine.method("set_endColor").invoke(uiColor("Accent"));
            GunLine.method("set_startWidth").invoke(0.025);
            GunLine.method("set_endWidth").invoke(0.025);
            GunLine.method("set_positionCount").invoke(2);
            GunLine.method("set_useWorldSpace").invoke(true);
            GunLine.method("set_numCapVertices").invoke(10);
            GunLine.method("SetPosition").invoke(0, StartPosition);
            GunLine.method("SetPosition").invoke(1, EndPosition);
            return { ray: finalRay, gunPointer: GunPointer };
        }
        function toggleColliders(enabled) {
            const meshColliders = Object.method("FindObjectsOfType").inflate(MeshCollider).invoke();
            for (let i = 0; i < meshColliders.length; i++) {
                const meshCollider = meshColliders.get(i);
                meshCollider.method("set_enabled").invoke(enabled);
            }
        }
        // ---- noclip fly -------------------------------------------------------
        // A no-clip fly places the body instead of pushing it: physics is what
        // makes flying clip, so the body is set where it should be and its
        // velocity is zeroed, and the player's own rigidbody is told not to
        // collide. That is one call when it is switched on and one when it is
        // switched off - what it is NOT is a scan of every MeshCollider in the
        // scene per frame, which is what toggleColliders above does and what
        // made a no-clip fly sluggish.
        const NOCLIP_SPEED = 25;
        const noclip = { count: 0, detectOrig: undefined };
        function noclipSet(on) {
            noclip.count = Math.max(0, noclip.count + (on ? 1 : -1));
            try {
                if (!rigidbody)
                    return;
                if (noclip.detectOrig === undefined) {
                    try {
                        noclip.detectOrig = !!rigidbody.method("get_detectCollisions").invoke();
                    }
                    catch (_) {
                        noclip.detectOrig = true;
                    }
                }
                rigidbody.method("set_detectCollisions", 1).invoke(noclip.count > 0 ? false : !!noclip.detectOrig);
            }
            catch (e) {
                console.log("[Lilbobs] noclip: " + e);
            }
        }
        // One step of a no-clip fly: four calls a frame - read the body, zero
        // its velocity, set it back - and nothing that grows with the scene.
        function noclipMove(dx, dy, dz) {
            try {
                const p = rigidbody.method("get_position").invoke();
                if (!p || p.isNull())
                    return;
                rigidbody.method("set_velocity").invoke([0, 0, 0]);
                rigidbody.method("set_position").invoke([p.field("x").value + dx, p.field("y").value + dy, p.field("z").value + dz]);
            }
            catch (_) { }
        }
        // The body's collisions go back on when the last no-clip variant is
        // switched off, and after a lobby change, which rebuilds the body.
        function noclipRestore() {
            noclip.count = 0;
            try {
                if (rigidbody && noclip.detectOrig !== undefined)
                    rigidbody.method("set_detectCollisions", 1).invoke(!!noclip.detectOrig);
            }
            catch (_) { }
            noclip.detectOrig = undefined;
        }
        // ---- snowballs --------------------------------------------------------
        // The game's own throwables are read where the game keeps them: the
        // snowball in each hand is on the local rig's body dock, and each
        // hand's maker holds its own copies. A throw is server-sided only
        // when the game itself sends it, so the throw tries the game's own
        // routes in order and nothing of the client's: first its own throw
        // method on the snowball in the hand, then the hand's maker's own
        // throw, then the game's own pooled projectile through its own
        // tracker - the tracker is what carries a projectile to the room. If
        // all three answer nothing, nothing is thrown: a clone or a white
        // ball is this client's alone, and that is not what this menu throws.
        const snowball = {
            throwable: undefined, growing: undefined, maker: undefined, pools: undefined, proj: undefined,
            hash: null, made: 0, pool: 0, sized: {}, funFrame: -1, spamNext: 0, stickFrame: -1,
            throwCalls: null, gameThrows: 0, server: 0, sent: 0, missed: 0, dumped: false,
            routes: {}, tracker: undefined,
            // the room's own FX budget, read off the rig: what it will draw
            budget: undefined,
            eventCode: undefined,
            // the two the user sets: seconds between two throws, and metres a
            // second a thrown snowball leaves the hand with
            spamEvery: 0.15, power: 18, pressed: false, gripNext: 0,
            // the game's own snowball, found by its object name
            template: undefined, templateAt: 0,
            on: false, next: 0, said: "",
            // the throwable each hand holds, and the prefab the game spawns:
            // both are resolved once and kept, because at the fastest rate a
            // throw happens many times a second and every lookup inside it was
            // a walk of the rig, the maker and the scene
            heldRight: undefined, heldLeft: undefined, prefab: undefined, prefabAt: 0,
            // the game's own launch into the room, and the client it sits on
            sender: undefined, source: undefined, sourceLeft: undefined, sourceChecked: false,
            // the held snowball is switched on once per press, not per throw
            armedKey: "", armed: false, armAt: 0,
            // when the last throw the room was told about went out: the FX
            // limiter on the receiving end is the ceiling, so this is what
            // keeps the stream at a rate it will actually draw
            lastAt: 0,
        };
        function snowballThrowableClass() {
            if (snowball.throwable === undefined)
                snowball.throwable = clsAny(AssemblyCSharp, "SnowballThrowable");
            return snowball.throwable;
        }
        function snowballGrowingClass() {
            if (snowball.growing === undefined)
                snowball.growing = clsAny(AssemblyCSharp, "GrowingSnowballThrowable");
            return snowball.growing;
        }
        function snowballPoolClass() {
            if (snowball.pools === undefined)
                snowball.pools = clsAny(AssemblyCSharp, "ObjectPools");
            return snowball.pools;
        }
        function snowballProjectileClass() {
            if (snowball.proj === undefined)
                snowball.proj = clsAny(AssemblyCSharp, "SlingshotProjectile");
            return snowball.proj;
        }
        function snowballIsGrowing(t) {
            try {
                return /growing/i.test(String(t.class.name));
            }
            catch (_) {
                return false;
            }
        }
        // A static field or property, whichever this build has it as.
        function snowballStatic(klass, field, getter) {
            try {
                const v = klass.field(field).value;
                if (v && !v.isNull())
                    return v;
            }
            catch (_) { }
            try {
                const v = klass.method(getter, 0).invoke();
                if (v && !v.isNull())
                    return v;
            }
            catch (_) { }
            return null;
        }
        // The maker on one hand: the game's own, one per hand.
        function snowballMakerOn(left) {
            const k = clsAny(AssemblyCSharp, "SnowballMaker");
            if (!k)
                return null;
            return snowballStatic(k, left ? "leftHandInstance" : "rightHandInstance",
                left ? "get_leftHandInstance" : "get_rightHandInstance");
        }
        // Every throwable in the scene, the switched off ones included. The
        // game keeps a snowball switched off until one is picked up, and
        // FindObjectsOfType without its second argument skips exactly those -
        // which is why the first lookup of this menu always answered nothing.
        // This asks for them by the class that takes a bool, so a build that
        // names neither the dock nor the maker still hands one over.
        function snowballFindThrowables(refresh) {
            // a walk of every object in the scene is not cheap, and a build
            // with none of them is not asked again for fifteen seconds: this
            // ran on every throw, and it is what made the trigger stutter
            if (!refresh && snowball.foundAt && frameCount - snowball.foundAt < 900)
                return snowball.found;
            snowball.found = [];
            snowball.foundAt = frameCount;
            const c = snowballThrowableClass();
            if (!c)
                return snowball.found;
            try {
                const m = Object.tryMethod("FindObjectsOfType", 2);
                if (m) {
                    const arr = m.invoke(c.type.object, true);
                    const n = arr ? Number(arr.length) : 0;
                    for (let i = 0; i < n; i++) {
                        const o = arr.get(i);
                        if (o && !o.isNull())
                            snowball.found.push(o);
                    }
                }
            }
            catch (e) {
                errOnce("snowball find", e);
            }
            if (!snowball.found.length) {
                // the build without that overload: the plain generic call
                try {
                    const arr = Object.method("FindObjectsOfType", 0).inflate(c).invoke();
                    const n = arr ? Number(arr.length) : 0;
                    for (let i = 0; i < n; i++) {
                        const o = arr.get(i);
                        if (o && !o.isNull())
                            snowball.found.push(o);
                    }
                }
                catch (_) { }
            }
            if (snowball.found.length && snowball.said !== "found")
                console.log("[Lilbobs] snowballs: " + snowball.found.length + " throwable(s) in the scene");
            if (snowball.found.length)
                snowball.said = snowball.said === "in hand" ? snowball.said : "found";
            return snowball.found;
        }
        // The snowball this hand holds: the rig's own throwable, then the
        // maker's copies. The dock hands back the throwable's object, so its
        // component is read off it.
        function snowballOnHand(left) {
            try {
                const rig = LocalRig;
                if (rig && !rig.handle.isNull()) {
                    const dock = rig.field("myBodyDockPositions").value;
                    if (dock && !dock.isNull()) {
                        const go = dock.method(left ? "GetLeftHandThrowable" : "GetRightHandThrowable", 0).invoke();
                        const c = snowballThrowableClass();
                        if (go && !go.isNull() && c) {
                            const t = getComponent(go, c);
                            if (t && !t.isNull())
                                return t;
                        }
                    }
                }
            }
            catch (e) {
                errOnce("snowball dock", e);
            }
            const maker = snowballMakerOn(left);
            if (!maker)
                return snowballFirstThrowable();
            try {
                // the maker's own storage is not called snowballs on every
                // build - the log said so: "couldn't find non-static field
                // snowballs in hierarchy of class SnowballMaker" - so it is
                // asked for without an error, and the scene's own throwables
                // answer when the maker has none
                const f = maker.tryField("snowballs");
                if (!f)
                    return snowballFirstThrowable();
                const list = f.value;
                if (!list || list.isNull())
                    return snowballFirstThrowable();
                const n = Number(list.length);
                for (let i = 0; i < n; i++) {
                    const s = list.get(i);
                    if (s && !s.isNull())
                        return s;
                }
            }
            catch (e) {
                errOnce("snowball maker", e);
            }
            return snowballFirstThrowable();
        }
        // The throwable being held: the one nearest the right hand. The scene's
        // five are not all in your hand - a build keeps one per rig, plus the
        // templates - and the first of them was the wrong snowball, which is
        // why a clone came off some other player's rig.
        function snowballFirstThrowable() {
            const all = snowballFindThrowables(false);
            let hand = null;
            try {
                hand = posOf(rightHandTransform);
            }
            catch (_) { }
            const hx = hand ? hand.field("x").value : 0;
            const hy = hand ? hand.field("y").value : 0;
            const hz = hand ? hand.field("z").value : 0;
            let best = null, bestD = -1;
            for (let i = 0; i < all.length; i++) {
                const t = all[i];
                if (!liveUnity(t))
                    continue;
                let d = 0;
                if (hand) {
                    const p = antiReportPos(getTransform(t));
                    if (p) {
                        const dx = p[0] - hx, dy = p[1] - hy, dz = p[2] - hz;
                        d = dx * dx + dy * dy + dz * dz;
                    }
                }
                if (!best || d < bestD) {
                    bestD = d;
                    best = t;
                }
            }
            return best;
        }
        // The game's own call that leaves a snowball on: it is off until one
        // is picked up, which is what the winter map does when you grab one.
        function snowballShow(t, on) {
            if (!t || t.isNull())
                return false;
            try {
                t.method("SetSnowballActiveLocal", 1).invoke(!!on);
                return true;
            }
            catch (_) { }
            try {
                t.method("SetSnowballActive", 1).invoke(!!on);
                return true;
            }
            catch (_) { }
            return false;
        }
        // The throwable this hand holds, kept between throws. Resolving it walks
        // the rig's dock, then the hand's maker, then the scene's throwables -
        // and that whole walk used to happen inside every single throw.
        function snowballHeld(left) {
            const key = left ? "heldLeft" : "heldRight";
            const t = snowball[key];
            if (t && liveUnity(t))
                return t;
            snowball[key] = snowballOnHand(!!left);
            return snowball[key];
        }
        // The snowball in the hand switched on, once: SetSnowballActiveLocal
        // plays the pickup sound, pulses haptics, sets the rig's thrown index
        // and changes the hand's equipment, so calling it on every throw of a
        // spam was dozens of those a second. It is called when the hand's
        // snowball changes, not otherwise.
        //
        // The index it publishes is the whole of what the room reads:
        // RoomSystem's receiver calls GetRightHandThrowable(), which is
        // `rightHandThrowables[myRig.RightThrowableProjectileIndex]`. Plenty of
        // things that are not this menu clear that index - the game's own
        // release, an equipment change, the other hand's pickup - and a cached
        // "already armed" flag survived every one of them, so once it went to
        // -1 the rig stayed empty and every later throw was drawn on nobody
        // else's screen. snowballArm checks the live index against the
        // snowball's own throwableMakerIndex and only touches the rig when it
        // is wrong, so an armed hand costs nothing.
        function snowballDockLength(left) {
            try {
                const dock = LocalRig.field("myBodyDockPositions").value;
                if (!dock || dock.isNull())
                    return -1;
                const f = dock.tryField(left ? "leftHandThrowables" : "rightHandThrowables");
                const arr = f ? f.value : null;
                if (!arr || arr.isNull())
                    return -1;
                return Number(arr.length);
            }
            catch (_) {
                return -1;
            }
        }
        // Which hand a throwable belongs to, from its own field: a snowball's
        // maker index only means something against the array for its own hand.
        function snowballIsLeft(t) {
            try {
                return !!t.field("isLeftHanded").value;
            }
            catch (_) { }
            return false;
        }
        function snowballArm(t) {
            if (!t || t.isNull())
                return false;
            const left = snowballIsLeft(t);
            let makerIndex = NaN;
            try {
                makerIndex = Number(t.field("throwableMakerIndex").value);
            }
            catch (_) { }
            if (!Number.isFinite(makerIndex) || makerIndex < 0) {
                // no maker index to check the published one against: the
                // object's own key is all there is to go on
                let key = "";
                try {
                    key = String(t.handle);
                }
                catch (_) {
                    return false;
                }
                if (snowball.armedKey === key && snowball.armed && snowballArmedIndex(left) >= 0)
                    return true;
                const on = snowballShow(t, true);
                snowball.armedKey = key;
                snowball.armed = !!on;
                return on;
            }
            const len = snowballDockLength(left);
            if (len > 0 && makerIndex >= len) {
                errOnce("snowball arm", "this snowball's throwableMakerIndex is " + makerIndex +
                    " but that hand holds " + len + " throwables - the room would index past the end");
                return false;
            }
            if (snowball.armed && snowballArmedIndex(left) === makerIndex)
                return true;
            snowball.armedKey = String(t.handle);
            snowball.armed = !!snowballShow(t, true) && snowballArmedIndex(left) === makerIndex;
            if (!snowball.armed)
                errOnce("snowball arm", "the rig still publishes " + snowballArmedIndex(left) +
                    " after arming a snowball whose maker index is " + makerIndex);
            return snowball.armed;
        }
        // Whether this client is in a room: the game sends a throw to the room
        // only when it is, and a launch outside one has nothing to send to.
        function snowballInRoom() {
            try {
                const ns = clsAny(AssemblyCSharp, "NetworkSystem")
                    ?? findClassEndingWith("NetworkSystem");
                const inst = ns ? snowballStatic(ns, "Instance", "get_Instance") : null;
                if (!inst)
                    return false;
                try {
                    return !!(inst.field("InRoom").value);
                }
                catch (_) { }
                return !!(inst.method("get_InRoom", 0).invoke());
            }
            catch (_) {
                return false;
            }
        }
        // The right-hand throwables this rig carries, off the game's own dock
        // array. This is the whole of what the room can draw: RoomSystem's
        // receiver calls the sender rig's GetRightHandThrowable(), and that is
        // `return rightHandThrowables[myRig.RightThrowableProjectileIndex]` -
        // the rig's index, used as an index into THIS array. A snowball found
        // anywhere else in the scene is not in this array at all, so arming one
        // publishes an index that points at no snowball and the room draws
        // nothing. That is what broke the throws completely.
        function snowballDockThrowables() {
            const out = [];
            try {
                const dock = LocalRig.field("myBodyDockPositions").value;
                if (!dock || dock.isNull())
                    return out;
                const f = dock.tryField("rightHandThrowables");
                const arr = f ? f.value : null;
                if (!arr || arr.isNull())
                    return out;
                const c = snowballThrowableClass();
                if (!c)
                    return out;
                const n = Number(arr.length);
                for (let i = 0; i < n; i++) {
                    const go = arr.get(i);
                    if (!go || go.isNull())
                        continue;
                    const t = getComponent(go, c);
                    if (t && !t.isNull())
                        out.push(t);
                }
            }
            catch (e) {
                errOnce("snowball dock list", e);
            }
            return out;
        }
        // The index this rig publishes as the snowball it holds: the room reads
        // exactly this. -1 means the hand is empty, and an empty hand is a throw
        // nobody draws. It is a property (`RightThrowableProjectileIndex`) over
        // `reliableState.rThrowableProjectileIndex`, so both are tried, and -2
        // says this build answered neither.
        function snowballArmedIndex(left) {
            try {
                const v = Number(LocalRig.method(left ? "get_LeftThrowableProjectileIndex"
                    : "get_RightThrowableProjectileIndex", 0).invoke());
                if (Number.isFinite(v))
                    return v;
            }
            catch (_) { }
            try {
                const v = Number(LocalRig.field(left ? "LeftThrowableProjectileIndex"
                    : "RightThrowableProjectileIndex").value);
                if (Number.isFinite(v))
                    return v;
            }
            catch (_) { }
            try {
                const st = LocalRig.field("reliableState").value;
                if (st && !st.isNull()) {
                    const v = Number(st.field(left ? "lThrowableProjectileIndex"
                        : "rThrowableProjectileIndex").value);
                    if (Number.isFinite(v))
                        return v;
                }
            }
            catch (_) { }
            return -2;
        }
        // The hand let go: the rig's thrown index goes back to none and the
        // snowball the arm was holding is switched off. This is what un-sticks
        // a snowball from the hand.
        function snowballDisarm() {
            for (const left of [false, true]) {
                try {
                    const held = snowballHeld(left);
                    if (held)
                        snowballShow(held, false);
                }
                catch (_) { }
            }
            snowball.armed = false;
            snowball.armedThrowable = null;
        }
        // One of the dock's own snowballs is kept switched on, and a plain one is
        // picked over the growing one, because RoomSystem refuses a
        // GrowingSnowballThrowable outright. Only ever from the dock array: that
        // is the only set the rig's index can point into.
        function snowballKeepArmed() {
            try {
                // with no room there is no throw to send the arm for: the arm
                // anchors a snowball to the hand, and offline that is a
                // snowball stuck in the hand - so offline the hand is let go
                // instead of armed
                if (!inRoom()) {
                    if (snowball.armed)
                        snowballDisarm();
                    return false;
                }
                // the cheap check first: a held snowball still published at its
                // own maker index is armed already, and the dock array is not
                // walked - which ran once a frame per hand while a grip held
                const held = snowballHeld(false);
                if (held && snowball.armed) {
                    let idx = -2, maker = -1;
                    try {
                        idx = snowballArmedIndex(false);
                    }
                    catch (_) { }
                    try {
                        maker = Number(held.field("throwableMakerIndex").value);
                    }
                    catch (_) { }
                    if (Number.isFinite(idx) && idx === maker && maker >= 0) {
                        snowball.armedThrowable = held;
                        return true;
                    }
                }
                const docked = snowballDockThrowables();
                if (!docked.length)
                    return held ? snowballArm(held) : false;
                let pick = null;
                for (const t of docked)
                    if (!snowballIsGrowing(t)) {
                        pick = t;
                        break;
                    }
                if (!pick) {
                    // every snowball this rig can hold is a growing one: the room
                    // refuses those, and there is nothing else to arm
                    pick = docked[0];
                    errOnce("snowball growing",
                        "every right-hand snowball this rig carries is a GrowingSnowballThrowable - RoomSystem draws none of them for the room");
                }
                if (held && String(held.handle) === String(pick.handle)) {
                    snowball.armedThrowable = pick;
                    return snowballArm(held);
                }
                // switching: the hand's snowball goes off first, or the rig is
                // left holding two
                if (held)
                    snowballShow(held, false);
                snowball.armed = false;
                // and the held snowball this file remembers is the one that was
                // just switched off, which is still a live object: without this
                // the next throw would launch the old one
                snowball.heldRight = pick;
                snowball.armedThrowable = pick;
                return snowballArm(pick);
            }
            catch (e) {
                errOnce("snowball arm", e);
                return false;
            }
        }
        // A ball this menu armed that stayed in the hand after the room was
        // left: the arm anchors it, and only a snowball mod ever let it go.
        // This runs on the frame itself, about twice a second, and lets the
        // hand go when there is no room to throw into. Only what THIS menu
        // armed is released - a snowball the game itself put in the hand (a
        // real pickup offline) is the player's, and the index alone does not
        // say who armed it, so the flag is the only thing read here.
        function snowballUnstickTick() {
            if (snowball.stickFrame >= 0 && frameCount - snowball.stickFrame < 30)
                return;
            snowball.stickFrame = frameCount;
            if (inRoom())
                return;
            try {
                if (snowball.armed)
                    snowballDisarm();
            }
            catch (_) { }
        }
        function snowballMaxSize(t) {
            try {
                return Number(t.field("MaxSizeLevel").value);
            }
            catch (_) { }
            try {
                return Number(t.method("get_MaxSizeLevel", 0).invoke());
            }
            catch (_) { }
            return 0;
        }
        // The growing snowball's own size, by its own level: 0 is the small
        // one, and the largest the build has is the big one. Setting the size
        // sends one, so a size is set once, not on every frame.
        function snowballSize(t, big) {
            if (!t || t.isNull())
                return;
            let key = "";
            try {
                key = String(t.handle);
            }
            catch (_) {
                return;
            }
            if (snowball.sized[key] === big)
                return;
            snowball.sized[key] = big;
            try {
                // the game's own level: the largest the build has, and it is
                // asked to make that a valid level before it is set - the
                // sizes are an array, and an index past its end is not one
                let level = big ? snowballMaxSize(t) : 0;
                if (big) {
                    try {
                        const v = t.method("GetValidSizeLevel", 1).invoke(level);
                        if (v !== undefined && v !== null)
                            level = Number(v);
                    }
                    catch (_) { }
                }
                t.method("SetSizeLevelAuthority", 1).invoke(level);
            }
            catch (e) {
                errOnce("snowball size", e);
            }
        }
        // The game's own throw, called on the snowball in your hand: the
        // method the game runs when one leaves the hand - found by its name and
        // by a velocity as its first parameter. It is the game's own call, so
        // the game sends the throw itself: everyone in the room sees that
        // snowball, and nothing is hand-built on the wire.
        function snowballThrowCalls(t) {
            if (snowball.throwCalls)
                return snowball.throwCalls;
            const out = [];
            // the class and every class it derives from: a throw is as likely
            // to sit on the throwable's base as on the throwable itself, and
            // a class's own method list says nothing about its parent's
            try {
                let k = t.class;
                for (let depth = 0; k && depth < 6; depth++) {
                    for (const m of k.methods) {
                        if (!/throw|launch|release|yeet|toss|fire|serve|send/i.test(m.name))
                            continue;
                        if (m.parameterCount < 0 || m.parameterCount > 3)
                            continue;
                        if (m.parameterCount > 0) {
                            let first = "";
                            try {
                                first = String(m.parameters[0].type.name);
                            }
                            catch (_) { }
                            if (!/Vector3/.test(first))
                                continue;
                        }
                        if (!out.some(o => o.name === m.name && o.argc === m.parameterCount))
                            out.push({ name: m.name, argc: m.parameterCount });
                    }
                    try {
                        k = k.parent;
                    }
                    catch (_) {
                        k = null;
                    }
                }
            }
            catch (e) {
                errOnce("snowball throw scan", e);
            }
            // one argument first: that is the velocity alone, which is the
            // throw that can be aimed. The rest are tried after it, and a
            // throw with no velocity at all is the last of them
            const rank = (c) => c.argc === 1 ? 0 : c.argc === 2 ? 1 : c.argc === 3 ? 2 : 3;
            out.sort((a, b) => rank(a) - rank(b));
            snowball.throwCalls = out;
            console.log("[Lilbobs] snowball throw: " + (out.length
                ? out.map(c => c.name + "/" + c.argc).join(", ")
                : "none in this build"));
            return out;
        }
        function snowballGameOwnThrow(t, vel) {
            for (const c of snowballThrowCalls(t)) {
                // the call is bound to the snowball itself: a method taken off
                // the class has no instance behind it, and the bridge refuses
                // to invoke one - which is why the game's own throw never ran
                let m = null;
                try {
                    m = t.method(c.name, c.argc);
                }
                catch (_) {
                    continue;
                }
                if (!m)
                    continue;
                try {
                    if (c.argc === 1)
                        m.invoke(vel);
                    else if (c.argc === 2)
                        m.invoke(vel, false);
                    else if (c.argc === 3)
                        m.invoke(vel, false, false);
                    else
                        m.invoke();
                    return m;
                }
                catch (_) { }
            }
            return null;
        }
        // ---- the throw the game itself sends ---------------------------------
        // The channel the game's own throw is relayed on, read for the Info
        // line only. The event itself is never assembled here: a payload this
        // client built by hand is the one that crashed the app, so the only
        // thing raised is what the game's own methods raise themselves.
        function snowballEventCode() {
            if (snowball.eventCode !== undefined)
                return snowball.eventCode;
            snowball.eventCode = null;
            try {
                const k = findClassEndingWith("PhotonEvent") ?? clsAny(AssemblyCSharp, "PhotonEvent");
                if (k)
                    snowball.eventCode = Number(k.field("PHOTON_EVENT_CODE").value);
            }
            catch (_) { }
            console.log("[Lilbobs] snowball event code: " +
                (snowball.eventCode === null ? "none in this build" : snowball.eventCode));
            return snowball.eventCode;
        }
        // ---- how fast they fire, and how hard they are thrown ----------------
        // Two settings the menu itself shows: the seconds between two throws,
        // and the speed a snowball leaves the hand with. Each is a button that
        // cycles on press, and its own label carries the value in use, so what
        // is set is readable without opening anything.
        const SNOWBALL_RATES = [1, 0.5, 0.3, 0.2, 0.15, 0.1, 0.05, 0.02];
        const SNOWBALL_POWERS = [6, 10, 14, 18, 25, 35, 50];
        function snowballEntry(prefix) {
            for (const tab of MOD_TABS)
                for (const m of tab.mods)
                    if (m.name === prefix || m.name.startsWith(prefix + ":"))
                        return m;
            return null;
        }
        function snowballLabel(prefix, label) {
            const e = snowballEntry(prefix);
            if (e)
                e.name = label;
        }
        function snowballCycle(list, value, step) {
            let i = list.indexOf(value);
            if (i < 0)
                i = 0;
            i = (i + step + list.length) % list.length;
            return list[i];
        }
        function snowballRateNext(step) {
            snowball.spamEvery = snowballCycle(SNOWBALL_RATES, snowball.spamEvery, step);
            // the rate the room is told is the one its own FX limiter draws at:
            // below that the extra events are dropped on the receiving end, so
            // the label says both rather than promising a stream that will not
            // arrive
            const room = snowballRoomEvery();
            const eff = snowballEveryNow();
            snowballLabel("Snowball Rate",
                "Snowball Rate: " + snowball.spamEvery + "s" +
                (eff > snowball.spamEvery ? " (" + eff + "s to the room)" : ""));
            sendNotification("Snowballs every " + eff + "s" +
                (eff > snowball.spamEvery ? " (the room's limit)" : ""), false, 4);
            console.log("[Lilbobs] snowballs: every " + snowball.spamEvery + "s, " +
                eff + "s to the room" + (room > 0 ? "" : " (no limit read)"));
        }
        function snowballPowerNext(step) {
            snowball.power = snowballCycle(SNOWBALL_POWERS, snowball.power, step);
            snowballLabel("Snowball Power", "Snowball Power: " + snowball.power);
            sendNotification("Snowball power: " + snowball.power, false, 4);
            console.log("[Lilbobs] snowballs: power " + snowball.power);
        }
        // The hand's maker, asked to throw the way the game does: its own
        // throw method, bound to the maker this hand keeps, with a velocity
        // as its one argument. The maker is what the winter map throws with,
        // so this is the game's own route when the snowball itself answers
        // no method.
        function snowballMakerThrow(vel) {
            for (const left of [false, true]) {
                const maker = snowballMakerOn(left);
                if (!maker)
                    continue;
                try {
                    let k = maker.class;
                    for (let depth = 0; k && depth < 3; depth++) {
                        for (const m of k.methods) {
                            if (!/throw|launch|release/i.test(m.name))
                                continue;
                            if (m.parameterCount !== 1)
                                continue;
                            let first = "";
                            try {
                                first = String(m.parameters[0].type.name);
                            }
                            catch (_) { }
                            if (!/Vector3/.test(first))
                                continue;
                            try {
                                maker.method(m.name, 1).invoke(vel);
                                return true;
                            }
                            catch (_) { }
                        }
                        try {
                            k = k.parent;
                        }
                        catch (_) {
                            k = null;
                        }
                    }
                }
                catch (_) { }
            }
            return false;
        }
        // One snowball, thrown. Every route here is the game's own, so every
        // one of them is server-sided when it answers - the game sends the
        // throw, the whole room rebuilds it, and nothing of the client's goes
        // out. In order:
        //   1. the game's own flow, verbatim from its decompiled code: pool,
        //      tracker, Launch, and the RoomSystem send the room rebuilds the
        //      throw from - at the velocity this throw was given, so the
        //      Power setting is what the room sees;
        //   2. the snowball's own methods, found by name - one of them is the
        //      game's PerformSnowballThrowAuthority, whose velocity is its
        //      own estimator's, not the one this throw was given, which is
        //      why it is not first: a throw there ignores the Power setting;
        //   3. the hand's maker's own throw.
        // When all three answer nothing, nothing is thrown: a clone or a
        // white ball is this client's alone, and that is not server-sided.
        // Which route a throw went out on, said once into the log: the first
        // time each answers is the interesting one, and after that the counters
        // carry it.
        function snowballRoute(n) {
            if (snowball.routes[n])
                return;
            snowball.routes[n] = true;
            console.log("[Lilbobs] snowball throw: route " + n + " answered");
        }
        // ---- how fast the room will actually draw a throw -------------------
        // The receiver never looks at a projectile event directly: it hands it
        // to FXSystem.PlayFXForRig, which is
        //
        //   if (settings.forLocalRig) context.OnPlayFX();
        //   else if (CheckCallSpam(settings, (int)fxType, info.SentServerTime)) ...
        //
        // and CheckCallSpam is a CallLimiter - a ring of `callHistoryLength`
        // timestamps, each written as `now + timeCooldown`. A call is dropped
        // unless `callHistoryLength` calls fit in one `timeCooldown`. So the
        // rate that is actually drawn is
        //
        //     callHistoryLength / timeCooldown   throws per second
        //
        // and anything faster than that is not more snowballs on their screen,
        // it is the same handful drawn and the rest discarded - plus RPC count
        // against the receiver's own MonkeAgent. The numbers are read off this
        // build's own FXSystemSettings (the same asset every rig's copy is made
        // from), because a hard-coded guess at them is what made the rate
        // setting useless: it was below the real budget on some builds and far
        // above it on others.
        function snowballFxBudget() {
            if (snowball.budget !== undefined)
                return snowball.budget;
            snowball.budget = null;
            let why = "no fxSettings on the rig";
            try {
                const settings = LocalRig ? LocalRig.field("fxSettings").value : null;
                if (settings && !settings.isNull()) {
                    // FXType.Projectile is 4 in the game's own enum order, and
                    // callSettings is indexed by it
                    const arr = settings.field("callSettings").value;
                    if (!arr || arr.isNull())
                        why = "no callSettings array";
                    else {
                        const entry = arr.get(4);
                        if (!entry || entry.isNull())
                            why = "no limiter for projectiles";
                        else {
                            const limiter = entry.field("CallLimitSettings").value;
                            if (!limiter || limiter.isNull())
                                why = "no CallLimiter for projectiles";
                            else {
                                const len = Number(limiter.field("callHistoryLength").value);
                                const cool = Number(limiter.field("timeCooldown").value);
                                if (Number.isFinite(len) && len > 0 && Number.isFinite(cool) && cool >= 0) {
                                    // a hair under the budget, not exactly on
                                    // it: sent at exactly N/C the phase drifts
                                    // and the limiter drops every other one
                                    const every = cool > 0 ? (cool / len) * 1.02 : 0;
                                    snowball.budget = { len, cool, every };
                                    console.log("[Lilbobs] snowball rate: the room draws " +
                                        (every > 0 ? (1 / every).toFixed(2) : "unlimited") +
                                        "/s (" + len + " per " + cool + "s)");
                                }
                                else
                                    why = "callHistoryLength " + len + ", timeCooldown " + cool;
                            }
                        }
                    }
                }
            }
            catch (e) {
                why = String(e);
            }
            if (!snowball.budget) {
                errOnce("snowball rate", "the room's FX budget could not be read (" + why +
                    "), pacing at 0.3s");
                snowball.budget = { len: 1, cool: 0.3, every: 0.3 };
            }
            return snowball.budget;
        }
        // The shortest gap the room will draw at. A zero cooldown is an
        // unlimited limiter, and then only the setting matters.
        function snowballRoomEvery() {
            const b = snowballFxBudget();
            return b.every > 0 ? b.every : 0;
        }
        // The gap a throw is actually sent at: the setting, unless the room's
        // own budget is slower than it.
        function snowballEveryNow() {
            const room = snowballRoomEvery();
            return room > snowball.spamEvery ? room : snowball.spamEvery;
        }
        function snowballSendDue() {
            return Date.now() - (snowball.lastAt || 0) >= snowballEveryNow() * 1000;
        }
        function snowballThrow(pos, vel) {
            // the budget is the room's, not ours: spend one throw on it, not
            // twenty that it discards
            if (!snowballSendDue())
                return false;
            if (snowballGameThrow(pos, vel)) {
                snowball.server++;
                snowball.lastAt = Date.now();
                snowballRoute(1);
                return true;
            }
            // the rig's own dock snowball, kept armed: the room's receiver
            // reads the rig's published index, and an empty hand is a throw it
            // draws nothing for - so the throw goes out only when the rig is
            // actually holding one
            const t = snowball.armedThrowable ?? snowball.heldRight ?? snowballHeld(false);
            if (t) {
                if (snowballGameOwnThrow(t, vel)) {
                    snowball.gameThrows++;
                    snowball.server++;
                    snowball.lastAt = Date.now();
                    snowballRoute(2);
                    // the game's own throw switches the snowball off as it
                    // sends it, so the hand is armed again on the next throw
                    // and not on this one: arming twice here was two
                    // broadcasts, a pickup sound and a haptic pulse per throw
                    snowball.armed = false;
                    return true;
                }
            }
            if (snowballMakerThrow(vel)) {
                snowball.server++;
                snowball.lastAt = Date.now();
                snowballRoute(3);
                return true;
            }
            snowball.missed++;
            return false;
        }
        // The game's own snowball, found by the name its object carries. A
        // name is on the object whatever its class is called, and the game's
        // loaded set holds the prefabs that are switched off too - so this
        // finds the snowball on a build where every class lookup answered
        // nothing, which is what the other menus do: find one called
        // "Snowball" and clone it.
        function snowballTemplate(refresh) {
            // Everything the game has loaded is a long list, and reading a name
            // off each object is a call into the game: doing that on a throw is
            // what froze the app when the trigger was pulled. It is done once,
            // a miss is remembered for half a minute, and the scene's own
            // object by its exact name is tried first because that is cheap.
            if (!refresh && snowball.templateAt && frameCount - snowball.templateAt < 1800)
                return snowball.template;
            snowball.templateAt = frameCount;
            snowball.template = null;
            for (const name of ["Snowball", "Snowball(Clone)", "snowball"]) {
                try {
                    const go = GameObject.method("Find", 1).invoke(Il2Cpp.string(name));
                    if (go && !go.isNull()) {
                        snowball.template = go;
                        console.log("[Lilbobs] snowballs: template " + name);
                        return go;
                    }
                }
                catch (_) { }
            }
            try {
                const all = Resources.method("FindObjectsOfTypeAll", 1).invoke(GameObject.type.object);
                const n = all ? Number(all.length) : 0;
                for (let i = 0; i < n && i < 12000; i++) {
                    const go = all.get(i);
                    if (!go || go.isNull())
                        continue;
                    let name = "";
                    try {
                        name = String(go.method("get_name").invoke());
                    }
                    catch (_) {
                        continue;
                    }
                    if (!/snowball/i.test(name))
                        continue;
                    // a name with any of these on it is the maker, the class
                    // or an effect: the snowball itself is the plain one
                    if (/maker|throwable|throw|manager|spawn|color|colour|particle|sound|canvas|text|button|icon/i.test(name))
                        continue;
                    snowball.template = go;
                    break;
                }
            }
            catch (e) {
                errOnce("snowball template", e);
            }
            if (snowball.template)
                console.log("[Lilbobs] snowballs: template found in the loaded set");
            return snowball.template;
        }
        // The throwable on the game's own snowball, found by name: the event
        // a throw is relayed on lives there, so a build whose dock and maker
        // are unknown still has the server-sided route.
        function snowballTemplateThrowable() {
            try {
                const tpl = snowballTemplate(false);
                const c = snowballThrowableClass();
                if (!tpl || !c)
                    return null;
                const t = getComponent(tpl, c);
                if (t && !t.isNull())
                    return t;
            }
            catch (e) {
                errOnce("snowball template throwable", e);
            }
            return null;
        }
        // The game's own tracker, resolved once: it is what numbers a throw.
        function snowballTrackerMethod() {
            if (snowball.tracker !== undefined)
                return snowball.tracker;
            snowball.tracker = null;
            try {
                const k = clsAny(AssemblyCSharp, "ProjectileTracker")
                    ?? findClassEndingWith("ProjectileTracker");
                if (k)
                    snowball.tracker = k.tryMethod("AddAndIncrementLocalProjectile", 4);
            }
            catch (_) { }
            return snowball.tracker;
        }
        // The game's own throw, as its own code does it - read from the
        // decompiled SnowballThrowable.PerformSnowballThrowAuthority flow:
        //
        //   ObjectPools.instance.Instantiate(throwable.projectilePrefab)
        //   -> GetComponent<SlingshotProjectile>()
        //   -> ProjectileTracker.AddAndIncrementLocalProjectile(p, velocity,
        //      location, scale)  -> the projectile's count
        //   -> p.Launch(position, velocity, NetworkSystem.Instance.LocalPlayer,
        //      blue, orange, scale, shouldOverrideColor, colour, count)
        //   -> RoomSystem.SendLaunchProjectile(position, velocity, hand, count,
        //      randomizeColor, r, g, b, a)   <- the send the room receives
        //   -> SetSnowballActiveLocal(false)
        //
        // SendLaunchProjectile is the server-sided half: it is the event every
        // other client rebuilds the throw from. It was never called before,
        // which is why the room saw none of these throws.
        function snowballLocalPlayer() {
            try {
                const ns = clsAny(AssemblyCSharp, "NetworkSystem")
                    ?? findClassEndingWith("NetworkSystem");
                if (!ns)
                    return null;
                const inst = snowballStatic(ns, "Instance", "get_Instance");
                if (!inst)
                    return null;
                try {
                    const p = inst.field("LocalPlayer").value;
                    if (p && !p.isNull())
                        return p;
                }
                catch (_) { }
                const p = inst.method("get_LocalPlayer", 0).invoke();
                return p && !p.isNull() ? p : null;
            }
            catch (_) {
                return null;
            }
        }
        // The source a throw is sent as, and this is the whole reason nobody
        // saw a snowball. RoomSystem's receiver switches on it:
        //
        //   case ProjectileSource.RightHand:
        //       tempThrowableGO = targetRig.myBodyDockPositions.GetRightHandThrowable();
        //   default:
        //       return;                      // <- nothing is ever spawned
        //
        // and the three values are `ProjectileWeapon = 0, LeftHand = 1,
        // RightHand = 2` in the game's own order. Reading them off the nested
        // enum answered nothing on this build, so every throw went out as
        // source 0 - ProjectileWeapon - and the receiver took its `default:
        // return` branch and drew nothing at all. The numbers are the game's
        // own declaration order now, with the enum cross-checked when it does
        // answer.
        function snowballProjectileSource(left) {
            // resolved once: this is on the throw path, and a class walk there
            // is a class walk per throw
            if (snowball.sourceChecked)
                return left ? snowball.sourceLeft : snowball.source;
            snowball.sourceChecked = true;
            // the game's own declaration order is ProjectileWeapon = 0,
            // LeftHand = 1, RightHand = 2, and a throw with the wrong one is a
            // throw the receiver drops
            snowball.source = 2;
            snowball.sourceLeft = 1;
            try {
                const k = clsAny(AssemblyCSharp, "RoomSystem") ?? findClassEndingWith("RoomSystem");
                let src = null;
                if (k) {
                    try {
                        src = clsAny(AssemblyCSharp, "RoomSystem.ProjectileSource");
                    }
                    catch (_) { }
                    if (!src) {
                        try {
                            src = k.nested("ProjectileSource");
                        }
                        catch (_) { }
                    }
                }
                if (src) {
                    const right = Number(src.field("RightHand").value);
                    const lft = Number(src.field("LeftHand").value);
                    if (Number.isFinite(right) && right >= 0)
                        snowball.source = right;
                    if (Number.isFinite(lft) && lft >= 0)
                        snowball.sourceLeft = lft;
                }
            }
            catch (_) { }
            console.log("[Lilbobs] snowball source: the room is told " + snowball.source +
                " (right hand) and " + snowball.sourceLeft + " (left)" +
                (snowball.source === 2 ? " - the game's own declaration order" : " - read off the enum"));
            return left ? snowball.sourceLeft : snowball.source;
        }
        // The colour a throw goes out with. The rig answers with a Color32 and
        // Launch takes a Color: those are different structs, and a Color32
        // passed where a Color belongs is a call that throws - so only a Color
        // is handed on, and white is used when the rig does not give one.
        function snowballThrowColour(t, left) {
            try {
                const c = LocalRig.method("GetThrowableProjectileColor", 1).invoke(!!left);
                if (!c || c.isNull())
                    return null;
                let name = "";
                try {
                    name = String(c.class.name);
                }
                catch (_) { }
                if (/Color/.test(name) && !/Color32/.test(name))
                    return c;
            }
            catch (_) { }
            return null;
        }
        // The four numbers the room is told the snowball is, off the same
        // struct: Color32's bytes when that is what the rig answered, white
        // otherwise.
        function snowballColourBytes(t, left) {
            const read = (c, k) => {
                try {
                    return Number(c.field(k).value);
                }
                catch (_) { }
                try {
                    return Number(c[k]);
                }
                catch (_) { }
                return NaN;
            };
            try {
                const c = LocalRig.method("GetThrowableProjectileColor", 1).invoke(!!left);
                if (c && !c.isNull()) {
                    const v = [read(c, "r"), read(c, "g"), read(c, "b"), read(c, "a")];
                    if (v.every(n => Number.isFinite(n)))
                        return v.map(n => n <= 1 ? Math.round(n * 255) : n);
                }
            }
            catch (_) { }
            return [255, 255, 255, 255];
        }
        // Launch's parameters are matched by their own types, in the order the
        // method declares them: the named call in the decompile does not show
        // the declaration order, and a wrong order is a call that throws.
        function snowballLaunchArgs(launch, pos, vel, player, scale, colour, randomColour, count) {
            const bools = [false, false, !!randomColour];
            const args = [];
            let vec = 0;
            for (const prm of launch.parameters) {
                let ty = "";
                try {
                    ty = String(prm.type.name);
                }
                catch (_) { }
                if (/Vector3/.test(ty))
                    args.push(vec++ === 0 ? pos : vel);
                else if (/Int32|Byte/.test(ty))
                    args.push(count);
                else if (/Single/.test(ty))
                    args.push(scale);
                else if (/Color/.test(ty))
                    args.push(colour);
                else if (/Player/.test(ty))
                    args.push(player);
                else if (/Boolean/.test(ty))
                    args.push(bools.length ? bools.shift() : false);
                else
                    args.push(null);
            }
            return args;
        }
        // The game's own launch into the room, shared by both launch paths: the
        // event every other client rebuilds the snowball from. Without it a
        // throw exists on this client only.
        function snowballSendLaunch(t, pos, vel, count) {
            if (!snowballInRoom())
                return false;
            try {
                const send = snowballSendMethod();
                if (!send)
                    return false;
                const src = snowballProjectileSource(false);
                const c = snowballColourBytes(t, false);
                send.invoke(pos, vel, src, count, false, c[0], c[1], c[2], c[3]);
                snowball.sent++;
                return true;
            }
            catch (e) {
                errOnce("snowball send", e);
                return false;
            }
        }
        // The game's own local launch, in ONE call. From its decompiled body,
        // LaunchSnowballLocal does the whole thing:
        //
        //   ObjectPools.instance.Instantiate(projectilePrefab)
        //     .GetComponent<SlingshotProjectile>()
        //   .Launch(ProjectileTracker.AddAndIncrementLocalProjectile(p, vel,
        //           pos, scale), pos, vel, LocalPlayer, false, false, scale,
        //           randomColour, colour)
        //
        // Rebuilding those calls here is where this kept going wrong - a wrong
        // argument order, a method taken off the class, a prefab read as a hash.
        // The game's own method does it, and the projectile it returns carries
        // myProjectileCount, which is the number the room needs.
        function snowballLocalLaunchMethod(t) {
            try {
                return t ? t.tryMethod("LaunchSnowballLocal", 5) : null;
            }
            catch (_) {
                return null;
            }
        }
        function snowballGameLaunchLocal(t, pos, vel, scale) {
            try {
                const m = snowballLocalLaunchMethod(t);
                if (!m)
                    return null;
                const colour = snowballThrowColour(t, false) ?? [1, 1, 1, 1];
                const p = m.invoke(pos, vel, scale, false, colour);
                return p && !p.isNull() ? p : null;
            }
            catch (e) {
                errOnce("snowball local launch", e);
                return null;
            }
        }
        function snowballGameThrow(pos, vel) {
            const pools = snowballPoolClass();
            const projCls = snowballProjectileClass();
            // the arm the room reads: it draws a throw only from a rig that is
            // holding a snowball, and it is one broadcast, not one per throw.
            // This runs FIRST because the throwable it arms is the one the
            // throw is launched from: the room builds its own copy of the
            // projectile from THAT throwable's own projectilePrefab, so a
            // launch from a different snowball than the rig publishes is a
            // snowball of the wrong size and shape on their screen.
            snowballKeepArmed();
            const t = snowball.armedThrowable ?? snowball.heldRight ?? snowballHeld(false);
            if (!t) {
                errOnce("snowball hand", "no snowball on the hands in this build");
                return false;
            }
            if (!pools || !projCls)
                return false;
            // Nothing on the rig is switched here. The game's own throw does
            // switch the held snowball off, but it is throwing THAT snowball:
            // this launches a pooled projectile instead, and switching the hand
            // on and off around every throw was a pickup sound, a haptic pulse,
            // a rig thrown-index change and a hand-equipment change - all of it
            // broadcast - dozens of times a second, which is what made the
            // fastest rates worse than the slow ones.
            // the size the game itself launches with: the throwable's own world
            // scale, so a big rig throws a big snowball, and Big Snowballs
            // multiplies it the way its own size level does to the held one
            let scale = 1;
            try {
                const ls = getTransform(t).method("get_lossyScale").invoke();
                const sx = Number(ls.field("x").value);
                if (Number.isFinite(sx) && sx > 0)
                    scale = sx;
            }
            catch (_) { }
            if (snowballFun.big)
                scale *= 4;
            // 1. the game's own launch, in one call, then its own send. This is
            // the whole of what the room needs, and it cannot get the arguments
            // wrong because it is the game's own code that builds them.
            try {
                const p = snowballGameLaunchLocal(t, pos, vel, scale);
                if (p) {
                    let count = -1;
                    try {
                        count = Number(p.field("myProjectileCount").value);
                    }
                    catch (_) { }
                    if (Number.isFinite(count) && count >= 0 && snowballSendLaunch(t, pos, vel, count)) {
                        snowball.pool++;
                        snowballRoute(1);
                        return true;
                    }
                    // made here and now, but the room was not told: take it back
                    // out of the world rather than leave a snowball only this
                    // client has hanging in the air
                    try {
                        p.method("Deactivate", 0).invoke();
                    }
                    catch (_) { }
                }
            }
            catch (e) {
                errOnce("snowball local launch", e);
            }
            try {
                // the prefab is the throwable's own field: the game instantiates
                // the prefab itself, not a hash of it. It is the same object for
                // every throw of the session, so it is read once and kept - and
                // a miss is not remembered, because a throw with no prefab is a
                // throw that cannot be launched at all.
                let prefab = null;
                let key = "";
                try {
                    key = String(t.handle);
                }
                catch (_) { }
                if (snowball.prefab && snowball.prefabAt === key)
                    prefab = snowball.prefab;
                else
                    try {
                        const f = t.tryField("projectilePrefab");
                        prefab = f ? f.value : null;
                        if (prefab && !prefab.isNull()) {
                            snowball.prefab = prefab;
                            snowball.prefabAt = key;
                        }
                    }
                    catch (_) { }
                if (!prefab || prefab.isNull())
                    try {
                        const go = t.method("get_gameObject").invoke();
                        prefab = go;
                    }
                    catch (_) { }
                if (!prefab || prefab.isNull()) {
                    errOnce("snowball prefab", "the throwable has no projectilePrefab");
                    return false;
                }
                // the pool's one-argument overload takes the prefab object
                const pool = snowballStatic(pools, "instance", "get_instance");
                if (!pool) {
                    errOnce("snowball pool", "no ObjectPools.instance in this build");
                    return false;
                }
                let make = null;
                try {
                    make = pool.method("Instantiate", 1).overload("UnityEngine.GameObject");
                }
                catch (_) { }
                if (!make)
                    try {
                        make = pool.method("Instantiate", 1).overload("GameObject");
                    }
                    catch (_) { }
                if (!make)
                    try {
                        make = pool.method("Instantiate", 1);
                    }
                    catch (_) { }
                const go = make ? make.invoke(prefab) : null;
                // the projectile component off the pooled object, by the same
                // generic call the rest of the file uses: GetComponent(Type)
                // has no generic parameter, so inflate on it throws
                const p = go && !go.isNull() ? getComponent(go, projCls) : null;
                if (!p || p.isNull()) {
                    errOnce("snowball launch", "the pool made no projectile");
                    return false;
                }
                // the tracker's count is the game's own, and it is what the
                // room rebuilds the throw from
                const m = snowballTrackerMethod();
                let count = null;
                if (m) {
                    try {
                        const n = Number(m.invoke(p, vel, pos, scale));
                        if (Number.isFinite(n))
                            count = n;
                    }
                    catch (e) {
                        errOnce("snowball index", e);
                    }
                }
                if (count === null) {
                    errOnce("snowball index",
                        "the tracker gave no count - the throw is dropped rather than sent into a slot the room already owns");
                    return false;
                }
                const player = snowballLocalPlayer();
                if (!player) {
                    errOnce("snowball player", "no NetworkSystem.Instance.LocalPlayer in this build");
                    return false;
                }
                let randomColour = false;
                try {
                    const f = t.tryField("randomizeColor");
                    if (f)
                        randomColour = !!f.value;
                }
                catch (_) { }
                const colour = snowballThrowColour(t, false) ?? [1, 1, 1, 1];
                // Launch, matched by parameter type in its own declared order:
                // (position, velocity, player, blueTeam, orangeTeam,
                //  projectileCount, scale, shouldOverrideColor, overrideColor)
                let launch = null;
                try {
                    launch = p.method("Launch", 9);
                }
                catch (_) { }
                if (!launch) {
                    errOnce("snowball launch", "no Launch on the projectile in this build");
                    return false;
                }
                launch.invoke.apply(launch, snowballLaunchArgs(launch, pos, vel, player,
                    scale, colour, randomColour, count));
                // and the send the room receives - this is what makes the throw
                // server-sided. Without it the projectile exists here only.
                if (!snowballSendLaunch(t, pos, vel, count)) {
                    errOnce("snowball send", "no RoomSystem.SendLaunchProjectile - the room is not told about this throw");
                    try {
                        p.method("Deactivate", 0).invoke();
                    }
                    catch (_) { }
                    return false;
                }
                snowball.pool++;
                return true;
            }
            catch (e) {
                errOnce("snowball launch", e);
            }
            return false;
        }
        // The game's own tracker, watched once: when a snowball is thrown by
        // hand, this logs the index the game itself returns - the ground truth
        // every throw here has to match. Three hits, then one every ten
        // seconds, so a spam cannot flood the log.
        (() => {
            try {
                const m = snowballTrackerMethod();
                if (!m)
                    return;
                let hits = 0, last = 0;
                Interceptor.attach(m.virtualAddress, {
                    onLeave(ret) {
                        const now = Date.now();
                        if (hits < 3 || now - last > 10000) {
                            hits++;
                            last = now;
                            console.log("[Lilbobs] snowball tracker: the game returned index " + ret.toInt32());
                        }
                    },
                });
                console.log("[Lilbobs] snowball tracker: hooked");
            }
            catch (e) {
                console.log("[Lilbobs] snowball tracker: not hooked: " + e);
            }
        })();
        // Every method the snowball's class (and its bases) really has, into
        // the log, once: this is the ground truth a throw scan is guessed
        // from, and one line of it ends the guessing - the throw that works
        // is named in it.
        function snowballDumpMethods(t) {
            if (snowball.dumped)
                return;
            snowball.dumped = true;
            const out = [];
            try {
                let k = t.class;
                for (let depth = 0; k && depth < 6; depth++) {
                    for (const m of k.methods)
                        out.push(k.name + "." + m.name + "/" + m.parameterCount);
                    try {
                        k = k.parent;
                    }
                    catch (_) {
                        k = null;
                    }
                }
            }
            catch (_) { }
            console.log("[Lilbobs] snowball methods: " +
                (out.length ? out.join(", ") : "none"));
        }
        // The game's own launch into the room, resolved once: SendLaunchProjectile
        // is the event every other client rebuilds a snowball from, and it is
        // the whole difference between a throw the room sees and one only this
        // client has.
        function snowballSendMethod() {
            if (snowball.sender != null)
                return snowball.sender;
            try {
                const k = clsAny(AssemblyCSharp, "RoomSystem")
                    ?? findClassEndingWith("RoomSystem");
                if (k)
                    snowball.sender = k.tryMethod("SendLaunchProjectile", 9);
            }
            catch (_) { }
            return snowball.sender;
        }
        function snowballsInfo() {
            const r = snowballOnHand(false), l = snowballOnHand(true);
            if (r)
                snowballDumpMethods(r);
            const calls = r ? snowballThrowCalls(r) : [];
            const b = snowballFxBudget();
            return "right " + (r ? "snowball" : "none") + ", left " + (l ? "snowball" : "none") +
                ", throw " + (calls.length ? calls.map(c => c.name + "/" + c.argc).join("+") : "NONE") +
                ", tracker " + (snowballTrackerMethod() ? "yes" : "NONE") +
                ", room " + (snowballInRoom() ? "yes" : "no") +
                ", send " + (snowballSendMethod() ? "yes" : "NONE") +
                ", source " + snowballProjectileSource(false) +
                ", budget " + (b.every > 0 ? (1 / b.every).toFixed(1) + "/s" : "none") +
                ", every " + snowballEveryNow() + "s" +
                ", held " + (r ? (snowballIsGrowing(r) ? "GROWING (the room will not draw it)" : "plain") : "none") +
                ", arm " + (snowballArmedIndex(false) < 0 ? "NONE" : snowballArmedIndex(false)) +
                " (left " + (snowballArmedIndex(true) < 0 ? "NONE" : snowballArmedIndex(true)) + ")" +
                ", local " + (r && snowballLocalLaunchMethod(r) ? "yes" : "NONE") +
                ", server " + snowball.server +
                ", sent " + snowball.sent +
                ", game " + snowball.gameThrows +
                ", pool " + snowball.pool +
                ", missed " + snowball.missed;
        }
        function snowballAim() {
            try {
                const gunData = renderGun();
                const ray = gunData && gunData.ray;
                const p = ray && !ray.isNull() ? ray.method("get_point").invoke() : null;
                if (p && !p.isNull())
                    return [p.field("x").value, p.field("y").value, p.field("z").value];
            }
            catch (_) { }
            return null;
        }
        // The velocity that carries a snowball to a point. What was here aimed
        // like a laser - the direction times the power, plus a flat 2 m/s lift -
        // and a snowball falls: at 18 m/s across 10 m it is in the air for over
        // half a second and drops about a metre and a half, so every gun shot
        // under the player it was aimed at and the Power setting looked dead.
        // This solves the arc instead: the power is the flat speed, and the
        // vertical speed is whatever makes the ball arrive at the target after
        // the time that flat speed takes.
        function snowballAimVelocity(from, to, speed) {
            const g = snowballGravity();
            const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
            const flat = Math.hypot(dx, dz);
            const v = Math.max(2, speed);
            // straight up or straight down: there is no flat term to time it by
            const t = Math.max(0.04, flat / v);
            let vy = (dy + 0.5 * g * t * t) / t;
            // a lob is a lob, not a mortar: past this the ball is still thrown
            // flat and falls short, which looks better than firing at the sky
            const cap = Math.max(12, v * 1.6);
            if (vy > cap)
                vy = cap;
            if (vy < -cap)
                vy = -cap;
            return [dx / t, vy, dz / t];
        }
        // The gravity a thrown snowball actually falls under, from the game's
        // own Physics.gravity, so a low-gravity lobby throws flat without being
        // told to.
        function snowballGravity() {
            try {
                const g = Physics.method("get_gravity").invoke();
                const y = Number(g.field("y").value);
                if (Number.isFinite(y) && y < -0.1)
                    return Math.abs(y);
            }
            catch (_) { }
            return 9.81;
        }
        // ---- client-sided, no host needed --------------------------------------
        // The game's own gravity, scaled here: Physics.gravity is the world's,
        // and every client has its own copy - so nothing here needs the host.
        const gravitySaved = {};
        function gravitySet(y) {
            try {
                if (gravitySaved.y === undefined) {
                    const g = Physics.method("get_gravity").invoke();
                    gravitySaved.y = g && !g.isNull() ? Number(g.field("y").value) : -9.81;
                }
                if (y === null) {
                    Physics.method("set_gravity").invoke([0, gravitySaved.y, 0]);
                    gravitySaved.y = undefined;
                    return;
                }
                Physics.method("set_gravity").invoke([0, y, 0]);
                console.log("[Lilbobs] gravity: " + y);
            }
            catch (e) {
                console.log("[Lilbobs] gravity: " + e);
            }
        }
        let beybladeOn = false;
        function rigScaleSet(s) {
            try {
                if (s === null) {
                    getTransform(GorillaTagger).method("set_localScale").invoke(oneVector);
                    return;
                }
                getTransform(GorillaTagger).method("set_localScale").invoke([s, s, s]);
            }
            catch (e) {
                console.log("[Lilbobs] scale: " + e);
            }
        }
        // ---- ender pearl ------------------------------------------------------
        // Held: one ball, made once and moved to the right hand every frame -
        // nothing is allocated while you hold it, which is the lag a new sphere
        // per frame would be. Thrown: the hand's own swing is the direction,
        // and the game's own teleport carries you after it - like a snowball
        // leaving the hand.
        const pearl = { on: false, ball: null, held: false, next: 0, trail: [] };
        function pearlBall() {
            if (pearl.ball && liveUnity(pearl.ball))
                return pearl.ball;
            pearl.ball = null;
            try {
                const go = createObject(zeroVector, identityQuaternion, [0.12, 0.12, 0.12], 0, [1.0, 0.6, 0.1, 1.0]);
                if (go && !go.isNull()) {
                    // the sphere is a picture of a pearl, not a body: a
                    // primitive comes with a collider, and that collider pushed
                    // your own hand out of it every frame - which is the
                    // collision the ball had with your hand
                    try {
                        const col = getComponent(go, Collider);
                        if (col && !col.isNull())
                            Destroy(col);
                    }
                    catch (e) {
                        console.log("[Lilbobs] ender pearl: collider: " + e);
                    }
                    pearl.ball = holdObj(go);
                    go.method("SetActive", 1).invoke(false);
                    console.log("[Lilbobs] ender pearl: ball made once, no collider");
                }
            }
            catch (e) {
                console.log("[Lilbobs] ender pearl: " + e);
            }
            return pearl.ball;
        }
        function pearlTick() {
            if (!pearl.on)
                return;
            const ball = pearlBall();
            if (!ball)
                return;
            let hand = null;
            try {
                hand = posOf(rightHandTransform);
            }
            catch (_) { }
            if (!hand || hand.isNull())
                return;
            const now = Date.now();
            const h = [hand.field("x").value, hand.field("y").value, hand.field("z").value];
            if (rightGrab) {
                if (!pearl.held) {
                    pearl.held = true;
                    pearl.trail = [];
                    ball.method("SetActive", 1).invoke(true);
                }
                try {
                    getTransform(ball).method("set_position").invoke(h);
                }
                catch (_) { }
                // the last quarter second of the hand, for the swing
                pearl.trail.push([now, h[0], h[1], h[2]]);
                while (pearl.trail.length > 2 && now - pearl.trail[0][0] > 250)
                    pearl.trail.shift();
                return;
            }
            if (!pearl.held)
                return;
            pearl.held = false;
            ball.method("SetActive", 1).invoke(false);
            if (now < pearl.next)
                return;
            pearl.next = now + 1000;
            // the swing: from where the hand was a moment ago to where it is
            let d = [0, 0, 0], swing = 0;
            if (pearl.trail.length) {
                const p = pearl.trail[0];
                d = [h[0] - p[1], h[1] - p[2], h[2] - p[3]];
                swing = Math.hypot(d[0], d[1], d[2]);
            }
            pearl.trail = [];
            if (swing < 0.15) {
                // no swing worth the name: the pearl goes where you look
                try {
                    const f = getTransform(headCollider).method("get_forward").invoke();
                    d = [f.field("x").value, f.field("y").value, f.field("z").value];
                    swing = 3;
                }
                catch (_) { }
            }
            const len = Math.hypot(d[0], d[1], d[2]) || 1;
            const dist = Math.max(2, Math.min(25, swing * 2));
            try {
                teleportPlayer([h[0] + d[0] / len * dist, h[1] + d[1] / len * dist, h[2] + d[2] / len * dist]);
                sendNotification("Ender Pearl: thrown " + dist.toFixed(1) + "m", false, 2);
            }
            catch (e) {
                console.log("[Lilbobs] ender pearl: " + e);
            }
        }
        // ---- snowballs in the hand --------------------------------------------
        // Snowballs Everywhere: the game's own throwable is switched on while
        // that hand grabs - its own SetSnowballActiveLocal, the same call the
        // winter map makes when a snowball is picked up from it - so it is held
        // ready and thrown by the game itself. Big Snowballs is that same
        // throwable at the largest size the build has, by its own size level.
        // Both are the game's own calls, so nothing needs the host.
        const snowballFun = { on: false, big: false };
        function snowballFunTick() {
            if (!snowballFun.on && !snowballFun.big)
                return;
            // both buttons run this, and one frame does it once
            if (snowball.funFrame === frameCount)
                return;
            snowball.funFrame = frameCount;
            for (const left of [true, false]) {
                const t = snowballOnHand(left);
                if (t && snowballFun.big && snowballIsGrowing(t))
                    snowballSize(t, true);
                if (!snowballFun.on || !(left ? leftGrab : rightGrab))
                    continue;
                // The rig's own dock snowball, kept armed: the room's receiver
                // reads the rig's published index for the hand the throw names,
                // and an empty hand is a throw it draws nothing for. The throw
                // goes out as the RIGHT hand whatever hand threw it, so it is
                // the right dock snowball the room builds: the right hand is
                // what stays armed either way.
                if (!snowballKeepArmed()) {
                    errOnce("snowballs everywhere",
                        "no right-hand snowball could be armed - the room draws nothing for this throw");
                    continue;
                }
                if (snowball.said !== "in hand") {
                    snowball.said = "in hand";
                    console.log("[Lilbobs] snowballs everywhere: in hand, arm " + snowballArmedIndex(false));
                    sendNotification("Snowballs Everywhere: in hand", false, 2);
                }
                // and it is launched forwards, at the rate and the power the
                // menu shows: the hand itself is the throw, so a snowball goes
                // out of the palm along it every interval while the grip holds.
                // Each hand keeps its own clock, or one hand's throw spends the
                // other hand's interval too.
                const key = left ? "gripNextLeft" : "gripNextRight";
                // the room's budget is the only shared clock here too: a frame
                // before it frees is skipped without spending this hand's
                // interval, which is what made two hands slower than one
                if (time < snowball[key] || !snowballSendDue())
                    continue;
                try {
                    const h = left ? leftHandTransform : rightHandTransform;
                    const p = posOf(h);
                    if (!p)
                        continue;
                    const from = [p.field("x").value, p.field("y").value, p.field("z").value];
                    const f = h.method("get_forward").invoke();
                    // one interval per attempt, thrown or not
                    snowball[key] = time + snowballEveryNow();
                    snowballThrow(from, [f.field("x").value * snowball.power,
                        f.field("y").value * snowball.power + 2.0, f.field("z").value * snowball.power]);
                }
                catch (e) {
                    errOnce("snowballs everywhere throw", e);
                }
            }
        }
        class ButtonInfo {
            constructor(config) {
                this.buttonText = config.buttonText;
                this.method = config.method;
                this.enableMethod = config.enableMethod;
                this.disableMethod = config.disableMethod;
                this.isTogglable = config.isTogglable ?? config.isToggable ?? config.togglable ?? true;
                this.toolTip = config.toolTip ?? undefined;
                this.enabled = config.enabled ?? false;
            }
        }
        // ---- Bots ----------------------------------------------------------
        // Two kinds, and only one of them is something the room receives.
        //
        // Server bots: the game spawns a player's rig in the room with one call
        // - VRRigCache.InstantiateNetworkObject does
        // `NetworkSystem.Instance.NetInstantiate(prefab, pos, rot, false, 0,
        // {r, g, b})` where prefab is the PhotonPrefabPool entry named
        // "Player Network Controller" and the three floats are the rig colour.
        // PhotonNetwork.Instantiate with that same name goes through the same
        // prefab pool and sends the same instantiate event to the room, so
        // every other client builds the rig object too. That is the one
        // server-sided spawn a single client has.
        //
        // Local bots: a copy of your own gorilla that only you draw, for when
        // there is no room to send anything to.
        const botState = { list: [], follow: false, frame: -1 };
        const botServerList = [];

        function botServerSpawn(at) {
            try {
                if (!inRoom())
                    return null;
                if (!PhotonNetwork)
                    return null;
                let inst = null;
                try {
                    inst = PhotonNetwork.tryMethod("Instantiate", 5);
                }
                catch (_) { }
                if (!inst) {
                    errOnce("bot server", "no PhotonNetwork.Instantiate(string, Vector3, Quaternion, byte, object[]) in this build");
                    return null;
                }
                let r = 0.4, g = 0.6, b = 1.0;
                try {
                    const c = LocalRig.field("playerColor").value;
                    r = Number(c.field("r").value);
                    g = Number(c.field("g").value);
                    b = Number(c.field("b").value);
                }
                catch (_) { }
                // the game's own instantiation data for a rig: three colour
                // floats, boxed - VRRigSerializer reads them back as float[3]
                const data = floatArray([r, g, b]);
                const go = inst.invoke(Il2Cpp.string("Player Network Controller"), at, identityQuaternion, 0, data);
                if (!go || go.isNull())
                    return null;
                botServerList.push(go);
                console.log("[Lilbobs] bot: server instantiate sent (" + botServerList.length + " in the room)");
                return go;
            }
            catch (e) {
                errOnce("bot server", e);
                return null;
            }
        }

        function botClone() {
            let rigGo = null;
            let rigWasActive = false;
            try {
                if (!LocalRig || LocalRig.handle.isNull())
                    return null;
                rigGo = getTransform(LocalRig).method("get_gameObject").invoke();
                if (!rigGo || rigGo.isNull())
                    return null;
                // the source is switched off for the copy. An active rig's copy
                // wakes up holding the same PhotonView ids as the original, and
                // PUN registers a view the moment it wakes - two views on one id
                // is the game's own lookup broken. Off, nothing wakes until the
                // ids have been taken off it.
                try {
                    rigWasActive = !!rigGo.method("get_activeSelf").invoke();
                }
                catch (_) { }
                if (rigWasActive)
                    rigGo.method("SetActive").invoke(false);
                let copy = null;
                try {
                    copy = boundGeneric(Object, "Instantiate", 1, GameObject).invoke(rigGo);
                }
                catch (e) {
                    errOnce("bot clone generic", e);
                }
                if (!copy || copy.isNull()) {
                    try {
                        copy = Object.method("Instantiate", 1).invoke(rigGo);
                    }
                    catch (e) {
                        errOnce("bot clone", e);
                    }
                }
                if (!copy || copy.isNull())
                    return null;
                try {
                    if (PhotonView) {
                        const views = boundGeneric(copy, "GetComponentsInChildren", 1, PhotonView).invoke(true);
                        for (let i = 0; i < views.length; i++) {
                            const v = views.get(i);
                            if (v && !v.isNull())
                                Destroy(v);
                        }
                    }
                }
                catch (e) {
                    errOnce("bot views", e);
                }
                // every script on the copy is switched off: it is a statue of
                // the pose it was copied in. Left running, VRRig reads the
                // network player behind the rig - and a copy has none.
                try {
                    const mbClass = findClassAnywhere("UnityEngine.MonoBehaviour") || findClassEndingWith("MonoBehaviour");
                    if (mbClass) {
                        const scripts = boundGeneric(copy, "GetComponentsInChildren", 1, mbClass).invoke(true);
                        for (let i = 0; i < scripts.length; i++) {
                            const s = scripts.get(i);
                            if (s && !s.isNull())
                                s.method("set_enabled").invoke(false);
                        }
                    }
                }
                catch (e) {
                    errOnce("bot scripts", e);
                }
                copy.method("SetActive").invoke(true);
                return copy;
            }
            catch (e) {
                errOnce("bot clone", e);
                return null;
            }
            finally {
                if (rigGo && rigWasActive) {
                    try {
                        rigGo.method("SetActive").invoke(true);
                    }
                    catch (_) { }
                }
            }
        }

        function botSpawn() {
            try {
                if (!LocalRig || !liveUnity(LocalRig))
                    return "";
                const me = posOf(LocalRig);
                const fwd = getTransform(LocalRig).method("get_forward").invoke();
                const fx = Number(fwd.field("x").value), fz = Number(fwd.field("z").value);
                const len = Math.hypot(fx, fz) || 1;
                const at = [
                    Number(me.field("x").value) + (fx / len) * 1.2,
                    Number(me.field("y").value),
                    Number(me.field("z").value) + (fz / len) * 1.2,
                ];
                // in a room the game's own Photon instantiate goes out, and that
                // event is what every other client receives
                if (inRoom() && botServerSpawn(at))
                    return "server";
                const b = botClone();
                if (!b)
                    return "";
                getTransform(b).method("set_position").invoke(at);
                botState.list.push(b);
                console.log("[Lilbobs] bot: spawned (local only), " + botState.list.length + " bot(s), at " +
                    at.map((n) => n.toFixed(1)).join(", "));
                return "local";
            }
            catch (e) {
                errOnce("bot spawn", e);
                return "";
            }
        }

        function botClear() {
            for (let i = 0; i < botState.list.length; i++) {
                try {
                    const b = botState.list[i];
                    if (b && !b.isNull())
                        Destroy(b);
                }
                catch (_) { }
            }
            botState.list.length = 0;
            for (let i = 0; i < botServerList.length; i++) {
                try {
                    const s = botServerList[i];
                    if (!s || s.isNull())
                        continue;
                    try {
                        PhotonNetwork.method("Destroy", 1).invoke(s);
                    }
                    catch (_) {
                        Destroy(s);
                    }
                }
                catch (_) { }
            }
            botServerList.length = 0;
        }

        function botsTick() {
            if (botState.frame === frameCount)
                return;
            botState.frame = frameCount;
            if (!botState.list.length)
                return;
            // a scene change takes the copies with it: drop the handles that
            // point at nothing now
            for (let i = botState.list.length - 1; i >= 0; i--) {
                if (!liveUnity(botState.list[i]))
                    botState.list.splice(i, 1);
            }
            if (!botState.follow || !botState.list.length)
                return;
            if (!LocalRig || !liveUnity(LocalRig))
                return;
            try {
                const me = posOf(LocalRig);
                const fwd = getTransform(LocalRig).method("get_forward").invoke();
                const fx = Number(fwd.field("x").value), fz = Number(fwd.field("z").value);
                const len = Math.hypot(fx, fz) || 1;
                for (let i = 0; i < botState.list.length; i++) {
                    const b = botState.list[i];
                    if (!b || b.isNull())
                        continue;
                    const back = 1.2 * (i + 1);
                    getTransform(b).method("set_position").invoke([
                        Number(me.field("x").value) - (fx / len) * back,
                        Number(me.field("y").value),
                        Number(me.field("z").value) - (fz / len) * back,
                    ]);
                }
            }
            catch (e) {
                errOnce("bots follow", e);
            }
        }
        let currentCategory = 0;
        let currentPage = 0;
        // ---- mods ---------------------------------------------------------
        const MOVEMENT = [

            new ButtonInfo({
                buttonText: "Exit Movement Mods",
                method: () => {
                    currentCategory = 0;
                    currentPage = 0;
                },
                isTogglable: false,
                toolTip: "Returns you back to the main category."
            }),
            new ButtonInfo({
                buttonText: "Teleport Gun",
                method: () => {
                    if (leftGrab) {
                        const gunData = renderGunLeft();
                        const gunPointer = gunData.gunPointer;
                        if (leftTrigger && time > teleportGunDelay) {
                            teleportGunDelay = time + 1.0;
                            const hitPos = posOf(gunPointer);
                            rigidbody.method("set_velocity").invoke(Vector3.field("zeroVector").value);
                            getTransform(GorillaTagger).method("set_position").invoke([
                                hitPos.field("x").value,
                                hitPos.field("y").value + 1,
                                hitPos.field("z").value,
                            ]);
                        }
                    }
                },
                isTogglable: true,
                toolTip: "Point LEFT hand and pull LEFT trigger to teleport. 1s cooldown."
            }),
            new ButtonInfo({
                buttonText: "Platforms",
                method: () => {
                    if (leftGrab) {
                        if (leftPlatform == null) {
                            const handTransform = leftHandTransform;
                            leftPlatform = createObject(handTransform.method("get_position").invoke(), handTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor);
                        }
                    }
                    else {
                        if (leftPlatform != null) {
                            Destroy(leftPlatform);
                            leftPlatform = null;
                        }
                    }
                    if (rightGrab) {
                        if (rightPlatform == null) {
                            const handTransform = rightHandTransform;
                            rightPlatform = createObject(handTransform.method("get_position").invoke(), handTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor);
                        }
                    }
                    else {
                        if (rightPlatform != null) {
                            Destroy(rightPlatform);
                            rightPlatform = null;
                        }
                    }
                },
                toolTip: "Spawns platforms when pressing grip."
            }),
            new ButtonInfo({
                buttonText: "Trigger Platforms",
                method: () => {
                    if (leftTrigger) {
                        if (leftPlatform == null) {
                            const handTransform = leftHandTransform;
                            leftPlatform = createObject(handTransform.method("get_position").invoke(), handTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor);
                        }
                    }
                    else {
                        if (leftPlatform != null) {
                            Destroy(leftPlatform);
                            leftPlatform = null;
                        }
                    }
                    if (rightTrigger) {
                        if (rightPlatform == null) {
                            const handTransform = rightHandTransform;
                            rightPlatform = createObject(handTransform.method("get_position").invoke(), handTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor);
                        }
                    }
                    else {
                        if (rightPlatform != null) {
                            Destroy(rightPlatform);
                            rightPlatform = null;
                        }
                    }
                },
                toolTip: "Spawns platforms when pressing trigger."
            }),
            new ButtonInfo({
                buttonText: "Sticky Platforms",
                isTogglable: true,
                toolTip: "Grip to pin a platform in place - grip again to hang from it.",
                method: () => {
                    // Left hand
                    if (leftGrab) {
                        if (leftPlatform == null) {
                            leftPlatform = createObject(posOf(leftHandTransform), leftHandTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor);
                        }
                        else {
                            // Lock player body so left hand stays at platform position
                            const playerPos = posOf(GorillaTagger);
                            const handPos = posOf(leftHandTransform);
                            const platPos = getTransform(leftPlatform).method("get_position").invoke();
                            rigidbody.method("set_velocity").invoke(Vector3.field("zeroVector").value);
                            getTransform(GorillaTagger).method("set_position").invoke([
                                platPos.field("x").value - (handPos.field("x").value - playerPos.field("x").value),
                                platPos.field("y").value - (handPos.field("y").value - playerPos.field("y").value),
                                platPos.field("z").value - (handPos.field("z").value - playerPos.field("z").value),
                            ]);
                        }
                    }
                    else {
                        if (leftPlatform != null) {
                            Destroy(leftPlatform);
                            leftPlatform = null;
                        }
                    }
                    // Right hand
                    if (rightGrab) {
                        if (rightPlatform == null) {
                            rightPlatform = createObject(posOf(rightHandTransform), rightHandTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor);
                        }
                        else {
                            const playerPos = posOf(GorillaTagger);
                            const handPos = posOf(rightHandTransform);
                            const platPos = getTransform(rightPlatform).method("get_position").invoke();
                            rigidbody.method("set_velocity").invoke(Vector3.field("zeroVector").value);
                            getTransform(GorillaTagger).method("set_position").invoke([
                                platPos.field("x").value - (handPos.field("x").value - playerPos.field("x").value),
                                platPos.field("y").value - (handPos.field("y").value - playerPos.field("y").value),
                                platPos.field("z").value - (handPos.field("z").value - playerPos.field("z").value),
                            ]);
                        }
                    }
                    else {
                        if (rightPlatform != null) {
                            Destroy(rightPlatform);
                            rightPlatform = null;
                        }
                    }
                },
                disableMethod: () => {
                    if (leftPlatform != null) {
                        Destroy(leftPlatform);
                        leftPlatform = null;
                    }
                    if (rightPlatform != null) {
                        Destroy(rightPlatform);
                        rightPlatform = null;
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Fly",
                isTogglable: true,
                method: () => {
                    if (!rightPrimary)
                        return;
                    // flown with velocity instead of moving the rig about: the
                    // rig stays under the game's own physics, which is what
                    // stopped the drifting and the snapping about
                    try {
                        let v = Vector3.method("op_Multiply", 2).invoke(getTransform(headCollider).method("get_forward").invoke(), 25.0);
                        v = Vector3.method("op_Addition", 2).invoke(v, [0, -FLY_FALL_SPEED, 0]);
                        rigidbody.method("set_velocity").invoke(v);
                    }
                    catch (_) { }
                },
                toolTip: "Lets you fly around while holding A, sinking slowly."
            }),
            new ButtonInfo({
                buttonText: "Noclip Fly",
                isTogglable: true,
                toolTip: "Fly, but through walls: the body is placed instead of pushed, with your own collisions off and no sink. Hold A to carry straight through anything.",
                enableMethod: () => noclipSet(true),
                disableMethod: () => noclipSet(false),
                method: () => {
                    if (!rightPrimary)
                        return;
                    try {
                        const f = getTransform(headCollider).method("get_forward").invoke();
                        const dt = Math.max(0.001, Math.min(0.05, deltaTime));
                        noclipMove(f.field("x").value * NOCLIP_SPEED * dt,
                            f.field("y").value * NOCLIP_SPEED * dt,
                            f.field("z").value * NOCLIP_SPEED * dt);
                    }
                    catch (_) { }
                },
            }),
            new ButtonInfo({
                buttonText: "Trigger Fly",
                method: () => {
                    if (!leftTrigger)
                        return;
                    // velocity again, so the rig stays under the game's physics
                    try {
                        let v = Vector3.method("op_Multiply", 2).invoke(getTransform(headCollider).method("get_forward").invoke(), 25.0);
                        v = Vector3.method("op_Addition", 2).invoke(v, [0, -FLY_FALL_SPEED, 0]);
                        rigidbody.method("set_velocity").invoke(v);
                    }
                    catch (_) { }
                },
                toolTip: "Lets you fly around while holding trigger, sinking slowly."
            }),
            new ButtonInfo({
                buttonText: "Noclip Trigger Fly",
                isTogglable: true,
                toolTip: "Trigger Fly, but through walls: the body is placed instead of pushed, with your own collisions off and no sink. Left trigger carries you straight through anything.",
                enableMethod: () => noclipSet(true),
                disableMethod: () => noclipSet(false),
                method: () => {
                    if (!leftTrigger)
                        return;
                    try {
                        const f = getTransform(headCollider).method("get_forward").invoke();
                        const dt = Math.max(0.001, Math.min(0.05, deltaTime));
                        noclipMove(f.field("x").value * NOCLIP_SPEED * dt,
                            f.field("y").value * NOCLIP_SPEED * dt,
                            f.field("z").value * NOCLIP_SPEED * dt);
                    }
                    catch (_) { }
                },
            }),
            new ButtonInfo({
                buttonText: "Joystick Fly",
                isTogglable: true,
                method: () => {
                    const readL = globalThis.__uiLeftStick, readR = globalThis.__uiRightStick;
                    const ax = readL ? readL() : null;
                    const rx = readR ? readR() : null;
                    const dead = 0.15;
                    const lx = ax ? ax.x : 0, ly = ax ? ax.y : 0;
                    // left stick: whichever way it is pushed, that way you go -
                    // a diagonal push walks diagonally rather than being cut
                    // down to straight ahead or straight across
                    const y = Math.abs(ly) > dead ? ly : 0;
                    const side = Math.abs(lx) > dead ? lx : 0;
                    // right stick: up and down
                    const up = rx && Math.abs(rx.y) > dead ? rx.y : 0;
                    try {
                        const tr = getTransform(GorillaTagger);
                        const hf = getTransform(headCollider).method("get_forward").invoke();
                        // the flat way you are looking, so forward does not lift
                        let fx = hf.field("x").value, fz = hf.field("z").value;
                        let fl = Math.hypot(fx, fz);
                        if (fl < 0.2) {
                            const rf = tr.method("get_forward").invoke();
                            fx = rf.field("x").value;
                            fz = rf.field("z").value;
                            fl = Math.hypot(fx, fz) || 1;
                        }
                        fx /= fl;
                        fz /= fl;
                        // right of where you look is (fz, 0, -fx), so pushing
                        // the right stick right carries you to the right
                        const speed = Math.max(2, globalThis.__uiFlySpeed ? globalThis.__uiFlySpeed() : 14);
                        const want = [
                            (fx * y + fz * side) * speed,
                            // a slow sink, which the up stick overcomes
                            up * speed * 0.8 - FLY_FALL_SPEED,
                            (fz * y - fx * side) * speed,
                        ];
                        // eased into, so the sticks feel smooth instead of
                        // snapping you about, and it stops on its own
                        const dt = Math.max(0.001, deltaTime);
                        const ease = Math.min(1, 10 * dt);
                        for (let i = 0; i < 3; i++)
                            flyVel[i] += (want[i] - flyVel[i]) * ease;
                        if (Math.abs(flyVel[0]) + Math.abs(flyVel[1]) + Math.abs(flyVel[2]) < 0.05) {
                            flyVel[0] = flyVel[1] = flyVel[2] = 0;
                            return;
                        }
                        // flown with velocity instead of moving the rig about:
                        // the rig stays under the game's own physics, which is
                        // what stopped the flying bugging out
                        rigidbody.method("set_velocity").invoke([flyVel[0], flyVel[1], flyVel[2]]);
                    }
                    catch (e) {
                        console.log("[Lilbobs] Joystick Fly: " + e);
                    }
                },
                toolTip: "Left stick: push it whichever way you want to go. Right stick: up and down. Eased, so it is smooth.",
            }),
            new ButtonInfo({
                buttonText: "Noclip Joystick Fly",
                isTogglable: true,
                toolTip: "Joystick Fly, but through walls: left stick whichever way you want to go, right stick up and down, the body placed instead of pushed, with your own collisions off.",
                enableMethod: () => noclipSet(true),
                disableMethod: () => noclipSet(false),
                method: () => {
                    const readL = globalThis.__uiLeftStick, readR = globalThis.__uiRightStick;
                    const ax = readL ? readL() : null;
                    const rx = readR ? readR() : null;
                    const dead = 0.15;
                    const lx = ax ? ax.x : 0, ly = ax ? ax.y : 0;
                    const y = Math.abs(ly) > dead ? ly : 0;
                    const side = Math.abs(lx) > dead ? lx : 0;
                    const up = rx && Math.abs(rx.y) > dead ? rx.y : 0;
                    if (!y && !side && !up)
                        return;
                    try {
                        const hf = getTransform(headCollider).method("get_forward").invoke();
                        let fx = hf.field("x").value, fz = hf.field("z").value;
                        let fl = Math.hypot(fx, fz);
                        if (fl < 0.2) {
                            const rf = getTransform(GorillaTagger).method("get_forward").invoke();
                            fx = rf.field("x").value;
                            fz = rf.field("z").value;
                            fl = Math.hypot(fx, fz) || 1;
                        }
                        fx /= fl;
                        fz /= fl;
                        const speed = Math.max(2, globalThis.__uiFlySpeed ? globalThis.__uiFlySpeed() : 14);
                        const dt = Math.max(0.001, Math.min(0.05, deltaTime));
                        noclipMove((fx * y + fz * side) * speed * dt,
                            up * speed * 0.8 * dt,
                            (fz * y - fx * side) * speed * dt);
                    }
                    catch (e) {
                        console.log("[Lilbobs] Noclip Joystick Fly: " + e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Slow Time",
                method: () => {
                    const speed = -0.15;
                    let disp = Vector3.method("op_Addition", 2).invoke(rigidbody.method("get_linearVelocity").invoke(), Physics.method("get_gravity").invoke());
                    disp = Vector3.method("op_Multiply", 2).invoke(disp, Time.method("get_fixedDeltaTime").invoke() * speed);
                    rigidbody.method("MovePosition").invoke(Vector3.method("op_Addition", 2).invoke(rigidbody.method("get_position").invoke(), disp));
                },
                toolTip: "Slows down physics."
            }),
            new ButtonInfo({
                buttonText: "Quick Time",
                method: () => {
                    const speed = 0.15;
                    let disp = Vector3.method("op_Addition", 2).invoke(rigidbody.method("get_linearVelocity").invoke(), Physics.method("get_gravity").invoke());
                    disp = Vector3.method("op_Multiply", 2).invoke(disp, Time.method("get_fixedDeltaTime").invoke() * speed);
                    rigidbody.method("MovePosition").invoke(Vector3.method("op_Addition", 2).invoke(rigidbody.method("get_position").invoke(), disp));
                },
                toolTip: "Speeds up physics."
            }),
            new ButtonInfo({
                buttonText: "Size Changer",
                disableMethod: () => {
                    GTPlayer.field("nativeScale").value = 1;
                    getTransform(LocalRig).method("set_localScale").invoke(Vector3.field("one").value.method("op_Multiply").invoke(LocalRig.field("NativeScale").value));
                },
                method: () => {
                    if (rightTrigger) {
                        GTPlayer.field("nativeScale").value += 0.01;
                        getTransform(LocalRig).method("set_localScale").invoke(Vector3.field("one").value.method("op_Multiply").invoke(LocalRig.field("NativeScale").value));
                    }
                    if (leftTrigger) {
                        GTPlayer.field("nativeScale").value -= 0.01;
                        getTransform(LocalRig).method("set_localScale").invoke(Vector3.field("one").value.method("op_Multiply").invoke(LocalRig.field("NativeScale").value));
                    }
                },
                toolTip: "Makes you able to change size with triggers."
            }),
            new ButtonInfo({
                buttonText: "No Tag Freeze",
                method: () => GTPlayer.field("disableMovement").value = false,
                toolTip: "Disables tag freeze on your character.",
            }),
            new ButtonInfo({
                buttonText: "Low Gravity",
                method: () => {
                    const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, (deltaTime * (6.66 / deltaTime)));
                    rigidbody.method("AddForce", 2).invoke(force, 5);
                },
                toolTip: "Makes gravity lower on your character."
            }),
            new ButtonInfo({
                buttonText: "Zero Gravity",
                method: () => {
                    const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, (deltaTime * (9.81 / deltaTime)));
                    rigidbody.method("AddForce", 2).invoke(force, 5);
                },
                toolTip: "Makes gravity lower on your character."
            }),
            new ButtonInfo({
                buttonText: "High Gravity",
                method: () => {
                    const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("downVector").value, (deltaTime * (7.77 / deltaTime)));
                    rigidbody.method("AddForce", 2).invoke(force, 5);
                },
                toolTip: "Makes gravity higher on your character."
            }),
            new ButtonInfo({
                buttonText: "Weak Wall Walk",
                method: () => {
                    if (GTPlayer.method("IsHandTouching").invoke(true) || GTPlayer.method("IsHandTouching").invoke(false)) {
                        const ray = GTPlayer.field("lastHitInfoHand").value;
                        walkPos = ray.method("get_point").invoke();
                        walkNormal = ray.method("get_normal").invoke();
                    }
                    if (walkPos != Vector3.field("zeroVector").value && rightGrab) {
                        const force = Vector3.method("op_Multiply", 2).invoke(walkNormal, -5);
                        rigidbody.method("AddForce").invoke(force, 5);
                        const zeroForce = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, (deltaTime * (9.81 / deltaTime)));
                        rigidbody.method("AddForce", 2).invoke(zeroForce, 5);
                    }
                },
                toolTip: "Makes you get brought towards any wall you touch when holding grip, but weaker."
            }),
            new ButtonInfo({
                buttonText: "Wall Walk",
                method: () => {
                    if (GTPlayer.method("IsHandTouching").invoke(true) || GTPlayer.method("IsHandTouching").invoke(false)) {
                        const ray = GTPlayer.field("lastHitInfoHand").value;
                        walkPos = ray.method("get_point").invoke();
                        walkNormal = ray.method("get_normal").invoke();
                    }
                    if (walkPos != Vector3.field("zeroVector").value && rightGrab) {
                        const force = Vector3.method("op_Multiply", 2).invoke(walkNormal, -9.81);
                        rigidbody.method("AddForce").invoke(force, 5);
                        const zeroForce = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, (deltaTime * (9.81 / deltaTime)));
                        rigidbody.method("AddForce", 2).invoke(zeroForce, 5);
                    }
                },
                toolTip: "Makes you get brought towards any wall you touch when holding grip."
            }),
            new ButtonInfo({
                buttonText: "Dash",
                method: () => {
                    if (rightPrimary && !previousDash) {
                        const leftRightVector = getTransform(headCollider).method("get_forward").invoke();
                        const leftForce = Vector3.method("op_Multiply", 2).invoke(leftRightVector, 10.0);
                        rigidbody.method("AddForce", 2).invoke(leftForce, 2);
                    }
                    previousDash = rightPrimary;
                },
                toolTip: "Flings your character forwards when pressing A."
            }),
            new ButtonInfo({
                buttonText: "Iron Man",
                method: () => {
                    if (leftPrimary) {
                        const leftRightVector = leftHandTransform.method("get_right").invoke();
                        const leftForce = Vector3.method("op_Multiply", 2).invoke(leftRightVector, -15.0 * deltaTime);
                        rigidbody.method("AddForce", 2).invoke(leftForce, 2);
                    }
                    if (rightPrimary) {
                        const leftRightVector = rightHandTransform.method("get_right").invoke();
                        const leftForce = Vector3.method("op_Multiply", 2).invoke(leftRightVector, 15.0 * deltaTime);
                        rigidbody.method("AddForce", 2).invoke(leftForce, 2);
                    }
                },
                toolTip: "Turns you into iron man. Use A and X to fly."
            }),
            new ButtonInfo({
                buttonText: "Noclip Iron Man",
                isTogglable: true,
                toolTip: "Iron Man, but through walls: A and X carry you along your hands, the body placed instead of pushed, with your own collisions off.",
                enableMethod: () => noclipSet(true),
                disableMethod: () => noclipSet(false),
                method: () => {
                    try {
                        const dt = Math.max(0.001, Math.min(0.05, deltaTime));
                        let dx = 0, dy = 0, dz = 0;
                        if (leftPrimary) {
                            const r = leftHandTransform.method("get_right").invoke();
                            dx -= r.field("x").value * NOCLIP_SPEED * dt;
                            dy -= r.field("y").value * NOCLIP_SPEED * dt;
                            dz -= r.field("z").value * NOCLIP_SPEED * dt;
                        }
                        if (rightPrimary) {
                            const r = rightHandTransform.method("get_right").invoke();
                            dx += r.field("x").value * NOCLIP_SPEED * dt;
                            dy += r.field("y").value * NOCLIP_SPEED * dt;
                            dz += r.field("z").value * NOCLIP_SPEED * dt;
                        }
                        if (dx || dy || dz)
                            noclipMove(dx, dy, dz);
                    }
                    catch (_) { }
                },
            }),
            new ButtonInfo({
                buttonText: "Ghost Monkey",
                isTogglable: true,
                toolTip: "Freezes your rig in place - others see you frozen while you move invisible. Press B to toggle.",
                enableMethod: () => {
                    // Armed state - actual toggle via B press
                },
                disableMethod: () => {
                    previousGhostMonkeyToggle = false;
                    ghostMonkeyRigPos = null;
                    ghostMonkeyRigRot = null;
                    LocalRig.method("set_enabled").invoke(true);
                },
            }),
            new ButtonInfo({
                buttonText: "Noclip",
                method: () => {
                    if (rightTrigger && !previousNoclipKey) {
                        toggleColliders(false);
                    }
                    if (!rightTrigger && previousNoclipKey) {
                        toggleColliders(true);
                    }
                    previousNoclipKey = rightTrigger;
                },
                toolTip: "Lets you clip through objects while holding right trigger."
            }),
            new ButtonInfo({
                buttonText: "Legit Long Arms",
                method: () => {
                    getTransform(GorillaTagger).method("set_localScale").invoke([1.08, 1.08, 1.08]);
                },
                disableMethod: () => {
                    getTransform(GorillaTagger).method("set_localScale").invoke(oneVector);
                },
                toolTip: "Gives you slightly longer arms."
            }),
            new ButtonInfo({
                buttonText: "Long Arms",
                method: () => {
                    getTransform(GorillaTagger).method("set_localScale").invoke([1.25, 1.25, 1.25]);
                },
                disableMethod: () => {
                    getTransform(GorillaTagger).method("set_localScale").invoke(oneVector);
                },
                toolTip: "Gives you longer arms."
            }),
            new ButtonInfo({
                buttonText: "Speed Boost",
                method: () => {
                    GTPlayer.field("maxJumpSpeed").value = 9.0;
                    GTPlayer.method("set_jumpMultiplier").invoke(1.5);
                },
                toolTip: "Gives you a speed boost."
            }),
            // ---- client-sided, no host needed (Hamburbur ports) -------------
            new ButtonInfo({
                buttonText: "Gravity: Low",
                isTogglable: true,
                toolTip: "Half gravity for this client only. Off puts the game's gravity back.",
                enableMethod: () => { gravitySet(-4.9); },
                disableMethod: () => { gravitySet(null); },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Gravity: High",
                isTogglable: true,
                toolTip: "Double gravity for this client only. Off puts the game's gravity back.",
                enableMethod: () => { gravitySet(-19.6); },
                disableMethod: () => { gravitySet(null); },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Gravity: Off",
                isTogglable: true,
                toolTip: "No gravity for this client only. Off puts the game's gravity back.",
                enableMethod: () => { gravitySet(0); },
                disableMethod: () => { gravitySet(null); },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Ender Pearl",
                isTogglable: true,
                toolTip: "Hold grip: a pearl sits in your right hand. Swing your arm and let go: it is thrown the way you swung, and you are carried with it. One throw a second.",
                enableMethod: () => {
                    pearl.on = true;
                    pearl.trail = [];
                    sendNotification(pearlBall() ? "Ender Pearl on - hold grip" : "Ender Pearl on - no ball", false, 4);
                },
                disableMethod: () => {
                    pearl.on = false;
                    pearl.trail = [];
                    if (pearl.ball && liveUnity(pearl.ball))
                        pearl.ball.method("SetActive").invoke(false);
                    sendNotification("Ender Pearl off");
                },
                method: () => {
                    pearlTick();
                },
            }),
            new ButtonInfo({
                buttonText: "Fly Towards Gun",
                isTogglable: true,
                toolTip: "Hold grab, aim at a player: you are pulled towards them while the trigger is held. Client-sided.",
                method: () => {
                    if (!rightGrab || !rightTrigger)
                        return;
                    const target = gunAimRig(null);
                    if (!target)
                        return;
                    try {
                        const from = posOf(GorillaTagger);
                        const to = posOf(target);
                        const dx = to.field("x").value - from.field("x").value;
                        const dy = to.field("y").value - from.field("y").value;
                        const dz = to.field("z").value - from.field("z").value;
                        const len = Math.hypot(dx, dy, dz) || 1;
                        const s = 20.0;
                        rigidbody.method("set_velocity").invoke([dx / len * s, dy / len * s, dz / len * s]);
                    }
                    catch (_) { }
                },
            }),
            new ButtonInfo({
                buttonText: "Beyblade",
                isTogglable: true,
                toolTip: "Spins your rig round. Only you see the spin, and it is off when you switch it off.",
                method: () => {
                    if (!beybladeOn)
                        return;
                    try {
                        const t = getTransform(LocalRig);
                        const q = t.method("get_rotation").invoke();
                        const spin = Quaternion.method("Euler", 3).invoke(0, 720 * Math.max(0.001, Math.min(0.05, deltaTime)), 0);
                        t.method("set_rotation").invoke(Quaternion.method("op_Multiply", 2).invoke(q, spin));
                    }
                    catch (_) { }
                },
                enableMethod: () => { beybladeOn = true; },
                disableMethod: () => { beybladeOn = false; },
            }),
            new ButtonInfo({
                buttonText: "Giant",
                isTogglable: true,
                toolTip: "Scales you to twice your size. Client-sided, so only what the game draws of you at home is changed.",
                enableMethod: () => { rigScaleSet(2.0); },
                disableMethod: () => { rigScaleSet(null); },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Tiny",
                isTogglable: true,
                toolTip: "Scales you to half your size. Client-sided.",
                enableMethod: () => { rigScaleSet(0.5); },
                disableMethod: () => { rigScaleSet(null); },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Predictions",
                enableMethod: () => {
                    lvT = createObject(zeroVector, identityQuaternion, zeroVector, 0, [0.0, 0.0, 0.0, 0.0]);
                    Destroy(getComponent(lvT, BoxCollider));
                    addComponent(lvT, GorillaVelocityTracker);
                    rvT = createObject(zeroVector, identityQuaternion, zeroVector, 0, [0.0, 0.0, 0.0, 0.0]);
                    Destroy(getComponent(rvT, BoxCollider));
                    addComponent(rvT, GorillaVelocityTracker);
                },
                method: () => {
                    let predCount = 0.02;
                    getTransform(lvT).method("set_position").invoke(Vector3.method("op_Subtraction", 2).invoke(posOf(headCollider), posOf(leftHandTransform)));
                    getTransform(rvT).method("set_position").invoke(Vector3.method("op_Subtraction", 2).invoke(posOf(headCollider), posOf(rightHandTransform)));
                    let leftHandPosition = posOf(leftHandTransform);
                    let rightHandPosition = posOf(rightHandTransform);
                    let leftHandVelocity = getComponent(lvT, GorillaVelocityTracker).method("GetAverageVelocity").invoke(true, 0.0, false);
                    let rightHandVelocity = getComponent(rvT, GorillaVelocityTracker).method("GetAverageVelocity").invoke(true, 0.0, false);
                    leftHandVelocity = Vector3.method("op_Multiply", 2).invoke(leftHandVelocity, predCount);
                    rightHandVelocity = Vector3.method("op_Multiply", 2).invoke(rightHandVelocity, predCount);
                    leftHandPosition = Vector3.method("op_Subtraction", 2).invoke(leftHandPosition, leftHandVelocity);
                    rightHandPosition = Vector3.method("op_Subtraction", 2).invoke(rightHandPosition, rightHandVelocity);
                    leftHandTransform.method("set_position").invoke(leftHandPosition);
                    rightHandTransform.method("set_position").invoke(rightHandPosition);
                },
                disableMethod: () => {
                    Destroy(lvT);
                    Destroy(rvT);
                },
                toolTip: "Gives your controllers higher predictions."
            }),
        ];

        const FUN = [
            new ButtonInfo({
                buttonText: "Exit Fun Mods",
                method: () => {
                    currentCategory = 0;
                    currentPage = 0;
                },
                isTogglable: false,
                toolTip: "Returns you back to the main category."
            }),
            new ButtonInfo({
                buttonText: "Spawn Hoverboard",
                method: () => {
                    GTPlayer.method("SetHoverAllowed").invoke(true, true);
                    FreeHoverboardManager.method("SendDropBoardRPC").invoke(posOf(rightHandTransform), identityQuaternion, zeroVector, zeroVector, bgColor);
                },
                isTogglable: false,
                toolTip: "Spawns you in a hoverboard."
            }),
            new ButtonInfo({
                buttonText: "Become chaim",
                method: () => {
                    setPlayerName("chaim");
                    setPlayerColor([5.0, 0.0, 0.0]);
                },
                isTogglable: false,
                toolTip: "Turns you into chaim."
            }),
            new ButtonInfo({
                buttonText: "Become sexybilly",
                method: () => {
                    setPlayerName("sexybilly");
                    setPlayerColor([0.0, 0.0, 0.0]);
                },
                isTogglable: false,
                toolTip: "Turns you into sexybilly."
            }),
            new ButtonInfo({
                buttonText: "Get ID Gun",
                method: () => {
                    if (rightGrab) {
                        const gunData = renderGun();
                        const ray = gunData.ray;
                        // no surface under the beam is fine: gunAimRig reads
                        // the beam's own line, so a miss on a wall no longer
                        // means a miss on the player
                        if (rightTrigger) {
                            const gunTarget = gunAimRig(ray);
                            if (gunTarget && !gunTarget.handle.isNull() && time > idGunDelay) {
                                if (!playerIsLocal(gunTarget)) {
                                    idGunDelay = time + 0.5;
                                    const id = gunTarget.method("get_Creator").invoke().method("get_UserId").invoke();
                                    sendNotification("ID: " + String(id));
                                }
                            }
                        }
                    }
                },
                isTogglable: true,
                toolTip: "Logs the ID of whoever your hand desires."
            }),
            new ButtonInfo({
                buttonText: "Max Quest Score",
                method: () => {
                    LocalRig.method("SetQuestScore")?.invoke(999999);
                },
                isTogglable: false,
                toolTip: "Sets your quest score to max"
            }),
            new ButtonInfo({
                buttonText: "Max Ranked Level",
                method: () => {
                    LocalRig.method("SetRankedInfo", 4)?.invoke(4000.0, 7, 7, true);
                },
                isTogglable: false,
                toolTip: "Sets your ranked level to max"
            }),
            new ButtonInfo({
                buttonText: "Tap Spam",
                isTogglable: true,
                toolTip: "Spams hand tap sounds for everyone in the room while holding trigger.",
                method: () => {
                    if (rightTrigger || leftTrigger) {
                        const tapSounds = [8, 66, 67, 84, 106];
                        const idx = frameCount % tapSounds.length;
                        const idA = tapSounds[idx];
                        const idB = tapSounds[(idx + 2) % tapSounds.length];
                        // one RPC each, relayed by the server: everyone hears it
                        broadcastTap(idA);
                        broadcastTap(idB);
                        GorillaTagger.method("StartVibration").invoke(false, 0.6, 0.05);
                        GorillaTagger.method("StartVibration").invoke(true, 0.6, 0.05);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Crystal Spam",
                isTogglable: true,
                toolTip: "Spams crystal ping sounds for everyone in the room while holding trigger.",
                method: () => {
                    if (rightTrigger || leftTrigger) {
                        const crystalSounds = [100, 102, 105, 108, 110, 114, 117, 120];
                        const idx = frameCount % crystalSounds.length;
                        // relayed by the server, so the room hears it
                        broadcastTap(crystalSounds[idx]);
                        broadcastTap(crystalSounds[(idx + 3) % crystalSounds.length]);
                        GorillaTagger.method("StartVibration").invoke(false, 0.3, 0.04);
                        GorillaTagger.method("StartVibration").invoke(true, 0.3, 0.04);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Spawn Bot",
                isTogglable: false,
                toolTip: "Spawns a bot in front of you. In a room it is sent to the whole room with the game's own Photon instantiate ('Player Network Controller'); outside a room it is a copy only you see.",
                method: () => {
                    const b = botSpawn();
                    sendNotification(b === "server" ? "Bot spawned (server - sent to the room)"
                        : b === "local" ? "Bot spawned (local - not in a room)" : "Bot failed - see the log", false, 2);
                },
            }),
            new ButtonInfo({
                buttonText: "Bots Follow",
                isTogglable: true,
                toolTip: "The local bots walk behind you as you move. Local only - a server bot is driven by the game's own rig serializer.",
                enableMethod: () => { botState.follow = true; },
                disableMethod: () => { botState.follow = false; },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Clear Bots",
                isTogglable: false,
                toolTip: "Removes every bot you spawned, local and server alike.",
                method: () => {
                    const n = botState.list.length + botServerList.length;
                    botClear();
                    sendNotification("Cleared " + n + " bot(s)", false, 2);
                },
            }),
            new ButtonInfo({
                buttonText: "Bots Info",
                isTogglable: false,
                toolTip: "Says how many bots exist and which kind: server bots were sent to the room with the game's own Photon instantiate, local ones only you see.",
                method: () => {
                    console.log("[Lilbobs] bots: " + botServerList.length + " server, " + botState.list.length +
                        " local, follow " + botState.follow + ", in room " + inRoom());
                    sendNotification(botServerList.length + " server, " + botState.list.length + " local bot(s)", false, 3);
                },
            }),
        ];
        const TAG = [
            new ButtonInfo({
                buttonText: "Exit Tag Mods",
                method: () => {
                    currentCategory = 0;
                    currentPage = 0;
                },
                isTogglable: false,
                toolTip: "Returns you back to the main category."
            }),
            new ButtonInfo({
                buttonText: "Tag Gun",
                method: () => {
                    if (rightGrab) {
                        const gunData = renderGun();
                        const ray = gunData.ray;
                        // the beam is read even when the ray hit nothing, so
                        // "nothing under the beam" is not "nothing under the
                        // player"
                        if (rightTrigger) {
                            const gunTarget = gunAimRig(ray);
                            if (gunTarget && !gunTarget.handle.isNull() && time > tagGunDelay) {
                                if (!playerIsLocal(gunTarget)) {
                                    tagGunDelay = time + 0.5;
                                    reportTagRig(gunTarget);
                                }
                            }
                        }
                    }
                },
                isTogglable: true,
                toolTip: "Tags whoever your hand desires, whatever your role in the room is."
            }),
            new ButtonInfo({
                buttonText: "Tag All",
                method: () => {
                    if (time <= tagAllDelay)
                        return;
                    tagAllDelay = time + 2.0;
                    // one player a frame: tagging all of them in one frame was
                    // a run of full view flushes back to back, which froze the
                    // game for the length of it
                    tagAllQueue.list = [];
                    const allRigs = allRigList();
                    for (let i = 0; i < allRigs.length; i++) {
                        const rig = allRigs.get(i);
                        if (!rig || rig.isNull() || playerIsLocal(rig))
                            continue;
                        tagAllQueue.list.push(rig);
                    }
                    tagAllQueue.until = Date.now() + 5000;
                },
                isTogglable: true,
                toolTip: "Tags every player in the lobby every 2 seconds, one at a time, whatever your role in the room is."
            }),
        ];
        const RIG = [
            new ButtonInfo({
                buttonText: "Exit Rig Mods",
                method: () => {
                    currentCategory = 0;
                    currentPage = 0;
                },
                isTogglable: false,
                toolTip: "Returns you back to the main category."
            }),
            new ButtonInfo({
                buttonText: "Rig Gun",
                disableMethod: () => {
                    LocalRig.method("set_enabled").invoke(true);
                },
                method: () => {
                    if (!rightGrab)
                        return;
                    // the rig is only moved while it is there: moving a rig the
                    // game has freed, or pinning it to a point nothing was hit
                    // at, is what crashed the app when the trigger was pulled
                    if (!LocalRig || LocalRig.handle.isNull())
                        return;
                    try {
                        const gunData = renderGun();
                        const gunPointer = gunData && gunData.gunPointer;
                        if (!rightTrigger) {
                            LocalRig.method("set_enabled").invoke(true);
                            return;
                        }
                        if (!gunPointer || gunPointer.isNull())
                            return;
                        const hitPos = posOf(gunPointer);
                        if (!hitPos || hitPos.isNull())
                            return;
                        LocalRig.method("set_enabled").invoke(false);
                        getTransform(LocalRig).method("set_position").invoke(
                            Vector3.method("op_Addition", 2).invoke(hitPos, [0, 1, 0]));
                    }
                    catch (e) {
                        console.log("[Lilbobs] Rig Gun: " + e);
                    }
                },
                isTogglable: true,
                toolTip: "Pins your rig to wherever you point."
            }),
            new ButtonInfo({
                buttonText: "Grab Rig",
                disableMethod: () => { LocalRig.method("set_enabled").invoke(true); },
                method: () => {
                    // nothing is moved unless the rig and both hands are there,
                    // and every move is guarded: a rig the game has just freed
                    // was what crashed the app while grab was held
                    if (!LocalRig || LocalRig.handle.isNull())
                        return;
                    try {
                        if (rightGrab && rightHandTransform && !rightHandTransform.isNull()) {
                            LocalRig.method("set_enabled").invoke(false);
                            getTransform(LocalRig).method("set_position").invoke(posOf(rightHandTransform));
                            getTransform(LocalRig).method("set_rotation").invoke(rightHandTransform.method("get_rotation").invoke());
                        }
                        else {
                            LocalRig.method("set_enabled").invoke(true);
                        }
                        if (leftGrab && leftHandTransform && !leftHandTransform.isNull()) {
                            LocalRig.method("set_enabled").invoke(false);
                            getTransform(LocalRig).method("set_position").invoke(posOf(leftHandTransform));
                            getTransform(LocalRig).method("set_rotation").invoke(leftHandTransform.method("get_rotation").invoke());
                        }
                    }
                    catch (e) {
                        console.log("[Lilbobs] Grab Rig: " + e);
                    }
                },
                isTogglable: true,
                toolTip: "Lets you grab your rig"
            }),
            new ButtonInfo({
                buttonText: "Spaz Rig",
                method: () => {
                    const trackingRotationOffset = LocalRig.field("head").value.field("trackingRotationOffset").value;
                    trackingRotationOffset.field("x").value = Math.random() * 360.0;
                    trackingRotationOffset.field("y").value = Math.random() * 360.0;
                    trackingRotationOffset.field("z").value = Math.random() * 360.0;
                },
                disableMethod: () => {
                    const trackingRotationOffset = LocalRig.field("head").value.field("trackingRotationOffset").value;
                    trackingRotationOffset.field("x").value = 0.0;
                    trackingRotationOffset.field("y").value = 0.0;
                    trackingRotationOffset.field("z").value = 0.0;
                },
                toolTip: "Spazzes your rig out."
            }),
            new ButtonInfo({
                buttonText: "Spin Head X",
                method: () => {
                    const trackingRotationOffset = LocalRig.field("head").value.field("trackingRotationOffset").value;
                    trackingRotationOffset.field("x").value += 15.0;
                },
                disableMethod: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("x").value = 0.0;
                },
                toolTip: "Rotate head around the X axis."
            }),
            new ButtonInfo({
                buttonText: "Spin Head Y",
                method: () => {
                    const trackingRotationOffset = LocalRig.field("head").value.field("trackingRotationOffset").value;
                    trackingRotationOffset.field("y").value += 15.0;
                },
                disableMethod: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 0.0;
                },
                toolTip: "Rotate head around the Y axis."
            }),
            new ButtonInfo({
                buttonText: "Spin Head Z",
                method: () => {
                    const trackingRotationOffset = LocalRig.field("head").value.field("trackingRotationOffset").value;
                    trackingRotationOffset.field("z").value += 15.0;
                },
                disableMethod: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 0.0;
                },
                toolTip: "Rotate head around the Z axis."
            }),
            new ButtonInfo({
                buttonText: "Upside Down Head",
                method: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 180.0;
                },
                disableMethod: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 0.0;
                },
                toolTip: "Flip your head upside down."
            }),
            new ButtonInfo({
                buttonText: "Broken Neck",
                method: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 90.0;
                },
                disableMethod: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 0.0;
                },
                toolTip: "Tilt your head sideways."
            }),
            new ButtonInfo({
                buttonText: "Backwards Head",
                method: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 180.0;
                },
                disableMethod: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 0.0;
                },
                toolTip: "Turn your head backwards."
            }),
            new ButtonInfo({
                buttonText: "Sideways Head",
                method: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 90.0;
                },
                disableMethod: () => {
                    LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 0.0;
                },
                toolTip: "Rotate your head sideways."
            }),
        ];

        const VISUAL = [
            new ButtonInfo({
                buttonText: "Exit Visual Mods",
                method: () => {
                    currentCategory = 0;
                    currentPage = 0;
                },
                isTogglable: false,
                toolTip: "Returns you back to the main category."
            }),
            new ButtonInfo({
                buttonText: "Head Dot Esp",
                isTogglable: true,
                toolTip: "Shows a dot at every player's head, visible through walls.",
                enableMethod: () => {
                    // LineRenderer + TextShader: renders through walls, no depth clip
                    for (let i = 0; i < 20; i++) {
                        const host = createObject(zeroVector, identityQuaternion, oneVector, 3, [0, 0, 0, 0]);
                        const lr = addComponent(host, LineRenderer);
                        const mat = lr.method("get_material").invoke();
                        try { mat.method("set_shader").invoke(TextShader); } catch (_) { }
                        lr.method("set_startColor").invoke(uiColor("Accent"));
                        lr.method("set_endColor").invoke(uiColor("Accent"));
                        lr.method("set_startWidth").invoke(0.15);
                        lr.method("set_endWidth").invoke(0.15);
                        lr.method("set_numCapVertices").invoke(8);
                        lr.method("set_positionCount").invoke(2);
                        lr.method("set_useWorldSpace").invoke(true);
                        // Park off-screen until a player is assigned
                        lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                        lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                        headDotPool.push(lr);
                    }
                },
                method: () => {
                    // Refresh rig list every 45 frames - FindObjectsOfType is expensive
                    if (dotFrameCount++ % 45 === 0) {
                        const all = allRigList();
                        dotRigCache = [];
                        for (let i = 0; i < all.length; i++) {
                            const rig = all.get(i);
                            if (!playerIsLocal(rig))
                                dotRigCache.push(rig);
                        }
                    }
                    // Park all dots off-screen first (cheaper than SetActive)
                    for (const lr of headDotPool) {
                        lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                        lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                    }
                    // Place dots at VRRig root (already at head height in GT)
                    const count = Math.min(dotRigCache.length, headDotPool.length);
                    for (let i = 0; i < count; i++) {
                        let pos;
                        try {
                            pos = posOf(dotRigCache[i]);
                        }
                        catch (_) {
                            // a rig that left since the last rebuild: rebuild on the next frame
                            dotFrameCount = 0;
                            continue;
                        }
                        const x = pos.field("x").value;
                        const y = pos.field("y").value;
                        const z = pos.field("z").value;
                        const lr = headDotPool[i];
                        lr.method("SetPosition").invoke(0, [x, y, z]);
                        lr.method("SetPosition").invoke(1, [x, y + 0.001, z]);
                    }
                },
                disableMethod: () => {
                    for (const lr of headDotPool) {
                        Destroy(lr.method("get_gameObject").invoke());
                    }
                    headDotPool = [];
                    dotRigCache = [];
                    dotFrameCount = 0;
                },
            }),
        ];
        const OP = [
            new ButtonInfo({
                buttonText: "RGB Monke",
                isTogglable: true,
                toolTip: "Cycles your colour through the rainbow. Your rig is painted every frame and the colour goes to everyone once a second.",
                enableMethod: () => {
                    // paint, save and send straight away, and say which VRRig
                    // path this build offered, so a build where the colour still
                    // will not travel shows it in the log
                    const path = resolveColorSend();
                    const rgb = hueToRgb(rgbMonkeHue);
                    paintRig(rgb);
                    saveColor(rgb);
                    const sent = inRoom() ? sendColor(rgb) : false;
                    sendNotification("RGB Monke: " + path.path + " via " + colorBoxHow + (sent ? ", sent" : ", no room"));
                },
                method: () => {
                    rgbMonkeHue = (rgbMonkeHue + 0.06 * Math.max(0.001, deltaTime)) % 1.0;
                    const rgb = hueToRgb(rgbMonkeHue);
                    // paint every frame: that costs nothing
                    paintRig(rgb);
                    // Re-arm as soon as the room changes (server hop), so the
                    // new room gets the current colour straight away. The shade
                    // is saved here too, once per hop: a room initialises your
                    // rig from the saved colour, and the hop happens before the
                    // send below can reach the new room.
                    if (frameCount % 30 === 0) {
                        let room = "";
                        try {
                            const cr = PhotonNetwork.method("get_CurrentRoom").invoke();
                            room = (cr && !cr.isNull()) ? String(cr.method("get_Name").invoke()) : "";
                        }
                        catch (_) { }
                        if (room !== rgbMonkeRoom) {
                            rgbMonkeRoom = room;
                            rgbMonkeNextSend = 0;
                            saveColor(rgb);
                        }
                    }
                    // The saved shade is what a hop re-reads on join, so keep it
                    // recent: one disk write every few seconds, never per frame
                    // (the per-frame write is what made this stutter before).
                    if (frameCount >= rgbMonkeNextSave) {
                        rgbMonkeNextSave = frameCount + 300;
                        saveColor(rgb);
                    }
                    // the network about once a second, on every route the build
                    // answers to
                    if (frameCount >= rgbMonkeNextSend && sendColor(rgb))
                        rgbMonkeNextSend = frameCount + 60;
                },
                disableMethod: () => {
                    saveColor(hueToRgb(rgbMonkeHue));
                },
            }),
            new ButtonInfo({
                buttonText: "Kick Gun",
                isTogglable: true,
                toolTip: "Hold grab, aim the beam at a player, pull trigger to kick. Host only: closing a player's connection is the host's call. The gun asks for the host itself and says if the beam is on nobody.",
                method: () => {
                    if (!rightGrab)
                        return;
                    // the beam is drawn by the shared gun renderer, and a build
                    // that will not draw it must not take the gun down with it:
                    // the throw below uses the hand when there is no beam
                    let ray = null;
                    try {
                        ray = renderGun()?.ray ?? null;
                    }
                    catch (e) {
                        errOnce("kick gun beam", e);
                    }
                    if (rightTrigger && !kickGunPrevTrigger) {
                        kickGunPrevTrigger = true;
                        try {
                            const gunTarget = gunAimRig(ray, "right");
                            if (!gunTarget) {
                                console.log("[Lilbobs Client] Kick Gun: no player on the beam (" +
                                    (ray ? "the hit is not a rig" : "nothing hit") + ")");
                                sendNotification("Kick: nobody on the beam", false, 4);
                                return;
                            }
                            // the player behind the rig, resolved here so the gun
                            // can say whether it has one before queueing: the
                            // queue re-resolves it on the frame the host lands,
                            // because a rig that answers nothing now may answer
                            // then
                            const player = kickPlayerPhoton(gunTarget);
                            const name = kickPlayerNamer(player || gunTarget);
                            kickQueueAdd(gunTarget);
                            console.log("[Lilbobs Client] Kick Gun: " + name + " queued" +
                                (hostIsMaster() ? " (host)" : " - asking for the host"));
                            sendNotification("Kick: " + name +
                                (hostIsMaster() ? "" : " (asking for host)"), false, 4);
                        }
                        catch (e) {
                            console.log("[Lilbobs Client] Kick Gun failed: " + e);
                            sendNotification("Kick failed: " + e, false, 6);
                        }
                    }
                    if (!rightTrigger)
                        kickGunPrevTrigger = false;
                },
            }),
            new ButtonInfo({
                buttonText: "Crash Gun",
                isTogglable: true,
                toolTip: "Hold grab, aim at a player, pull the trigger: the game's own snowball is thrown at their chest along the arc gravity will carry it, at the fastest rate the room will draw. Host only for a real kick - as host it closes their connection instead, because closing a connection is the host's call.",
                method: () => {
                    if (!rightGrab || !rightTrigger || time < crashGunNext)
                        return;
                    crashGunNext = time + Math.max(snowball.spamEvery, 0.1);
                    let ray = null;
                    try {
                        ray = renderGun()?.ray ?? null;
                    }
                    catch (_) { }
                    try {
                        const target = gunAimRig(ray, "right");
                        if (!target || target.handle.isNull() || playerIsLocal(target))
                            return;
                        if (hostIsMaster()) {
                            const name = kickQueueAdd(target);
                            console.log("[Lilbobs Client] Crash Gun: " + (name || "player") + " queued");
                            sendNotification("Crash: " + (name || "player"), false, 3);
                            return;
                        }
                        // no host: what a client can do to another player is
                        // the game's own snowball, out of the right hand and at
                        // their chest. One throw, not a burst: the room's FX
                        // limiter discards everything past its budget, so four
                        // more in the same frame were four wasted events
                        const mine = posOf(rightHandTransform) ?? posOf(headCollider);
                        const to = aimPointOf(target);
                        if (!mine || !to)
                            return;
                        const from = [mine.field("x").value, mine.field("y").value, mine.field("z").value];
                        snowballThrow(from, snowballAimVelocity(from, to, snowball.power));
                        sendNotification("Crash Gun: a snowball at them (no host)", false, 3);
                    }
                    catch (e) {
                        errOnce("crash gun", e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Kick Info",
                isTogglable: false,
                toolTip: "Says what the kick has to work with right now: whether the Photon client was found, whether you hold the host, how many players are in the room, and how many kicks are queued. That line is what says why a kick does nothing.",
                method: () => {
                    sendNotification(kickInfo(), false, 10);
                },
            }),
            new ButtonInfo({
                buttonText: "Crash All",
                toolTip: "Attempts to disconnect every other player through the kick queue. Host only: closing a connection is the host's call, and without the host the queue gives up and says so.",
                method: () => {
                    try {
                        const allRigs = allRigList();
                        let queued = 0;
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (!rig || rig.isNull() || playerIsLocal(rig))
                                continue;
                            if (kickQueueAdd(rig) !== null)
                                queued++;
                        }
                        console.log("[Lilbobs Client] Crash All: queued " + queued + " kick(s), host first");
                        sendNotification(queued ? "Kicking " + queued + " player(s) - host first" : "Nobody to kick", false, queued ? 4 : 8);
                    }
                    catch (e) {
                        console.log("[Lilbobs Client] Crash All failed: " + e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Spoof ID",
                isTogglable: false,
                toolTip: "Randomizes your in-game name once. Does not change your PlayFab account - that isn't something a client-side mod can spoof.",
                method: () => {
                    // once, not every frame: this was registered as a toggle,
                    // so switching it on renamed the player on every frame of
                    // the session and the log filled with it
                    if (time < spoofIdNext)
                        return;
                    spoofIdNext = time + 1.0;
                    const id = "Player" + Math.floor(Math.random() * 999999);
                    setPlayerName(id);
                    console.log("[Lilbobs Client] Spoofed name to '" + id + "'.");
                },
            }),
            // ── Client-Sided Cosmetics ──────────────────────────────────────────
            // Equipping is entirely local: SwapInCosmeticWithReturn writes to
            // VRRig renderer slots on your machine only.  No RPC is sent to the
            // vanilla server, so official players never see these cosmetics.
            //
            // Peer sync: when you equip a cosmetic we send a custom Photon Event
            // (code 88) that other Lilbobs Client users listen for and render on
            // your rig client-side on their own machines.  This means two people
            // running the menu will see each other's equipped cosmetics.
            // Anyone not running the menu sees nothing unusual.
            // ────────────────────────────────────────────────────────────────────
            (() => {
            // ---- server-sided cosmetics ------------------------------------------
            // The game's own cosmetics controller holds what your account has
        // unlocked, and it writes the worn set into your Photon player
        // properties - which is what every other player renders on your rig.
        // Filling the list it keeps and asking it to update is what the game
        // itself does when you buy a cosmetic: nothing is sent to PlayFab, so
        // this does not unlock them on the account, but the game treats every
        // one as owned and everyone sees what you wear.
        //
        // The choice is saved in PlayerPrefs and applied again on the next
        // launch and every few seconds after that, so it is still on after the
        // game is restarted - as far as anything that runs on this device can.
        const CosmeticsControllerClass = clsAny(AssemblyCSharp, "CosmeticsController");
        const allCosmetics = { on: false, next: 0, saved: undefined, savedField: undefined, hooked: false, said: 0 };
        // the saved choice is applied once, on the first frame the game's
        // cosmetics controller exists - and only then is it called done
        let allCosmeticsBootDone = false;
        function cosmeticsController() {
            if (!CosmeticsControllerClass)
                return null;
            for (const name of ["instance", "Instance"]) {
                try {
                    const c = CosmeticsControllerClass.field(name).value;
                    if (c && !c.isNull())
                        return c;
                }
                catch (_) { }
            }
            try {
                const c = Object.method("FindObjectOfType")?.inflate(CosmeticsControllerClass)?.invoke();
                if (c && !c.isNull())
                    return c;
            }
            catch (_) { }
            return null;
        }
        // A field on the controller: the instance's first, then the class's.
        // allCosmetics is static on some builds and an instance field on
        // others, and asking the wrong one alone answered nothing.
        function cosmeticsField(cc, names, count) {
            for (const name of names) {
                try {
                    const list = cc && !cc.isNull() ? cc.field(name).value : null;
                    if (list && !list.isNull() && (!count || list.method("get_Count", 0).invoke() > 0))
                        return { name, list, onClass: false };
                }
                catch (_) { }
                try {
                    const list = CosmeticsControllerClass ? CosmeticsControllerClass.field(name).value : null;
                    if (list && !list.isNull() && (!count || list.method("get_Count", 0).invoke() > 0))
                        return { name, list, onClass: true };
                }
                catch (_) { }
            }
            return null;
        }
        function cosmeticsUnlockedField(cc) {
            return cosmeticsField(cc, ["unlockedCosmetics", "unlockedItems", "unlocked"], true);
        }
        // Every cosmetic this build knows, off the controller itself.
        function cosmeticsCatalogue(cc) {
            const field = cosmeticsField(cc, ["allCosmetics", "cosmetics", "allItems"], true);
            return field ? field.list : null;
        }
        // Every method the controller answers "is this unlocked" with, hooked to
        // answer yes: the wardrobe asks this for each item it draws, so the
        // window between a join and the list being filled again shows them too.
        function unlockAllHook(on) {
            if (!CosmeticsControllerClass)
                return 0;
            if (allCosmetics.hooked) {
                // the hook answers from the flag, so it is left in place and
                // never reverted: reverting a replaced body leaves the
                // trampoline it installed behind
                return 1;
            }
            allCosmetics.hooked = true;
            let hooked = 0;
            try {
                for (const m of CosmeticsControllerClass.methods) {
                    if (!/is ?item ?unlocked|isunlocked|can ?try ?on|canwear|checkif|in ?inventory/i.test(m.name))
                        continue;
                    if (m.parameterCount > 2)
                        continue;
                    try {
                        const orig = m.implementation;
                        m.implementation = function (...args) {
                            if (allCosmetics.on)
                                return true;
                            return orig.apply(this, args);
                        };
                        hooked++;
                        console.log("[Lilbobs] all cosmetics: hooked " + m.name + " (" + m.parameterCount + " arg)");
                    }
                    catch (_) { }
                }
            }
            catch (_) { }
            console.log("[Lilbobs] all cosmetics: " + hooked + " unlock call(s) hooked");
            return hooked;
        }
        function unlockAllCosmetics() {
            const cc = cosmeticsController();
            if (!cc) {
                console.log("[Lilbobs] all cosmetics: no CosmeticsController in this build");
                return 0;
            }
            const all = cosmeticsCatalogue(cc);
            if (!all) {
                console.log("[Lilbobs] all cosmetics: no catalogue in this build");
                return 0;
            }
            const count = all.method("get_Count", 0).invoke();
            const field = cosmeticsUnlockedField(cc);
            if (field) {
                // The list it keeps is handed the catalogue itself: the whole
                // catalogue is unlocked with one assignment. Copying item by
                // item is what did nothing - a list of structs refuses a
                // boxed item through the bridge, so every Add failed and the
                // list stayed empty.
                if (allCosmetics.saved === undefined || allCosmetics.savedField !== field.name) {
                    allCosmetics.saved = holdObj(field.list);
                    allCosmetics.savedField = field.name;
                }
                let placed = false;
                try {
                    if (field.onClass)
                        CosmeticsControllerClass.field(field.name).value = all;
                    else
                        cc.field(field.name).value = all;
                    placed = true;
                }
                catch (e) {
                    console.log("[Lilbobs] all cosmetics: assign " + field.name + ": " + e);
                }
                if (!placed) {
                    // the assignment refused: the list is copied item by item
                    try {
                        field.list.method("Clear", 0).invoke();
                    }
                    catch (_) { }
                    let added = 0;
                    for (let i = 0; i < count; i++) {
                        try {
                            field.list.method("Add", 1).invoke(all.get(i));
                            added++;
                        }
                        catch (_) { }
                    }
                    console.log("[Lilbobs] all cosmetics: " + added + "/" + count + " added one by one");
                }
                console.log("[Lilbobs] all cosmetics: " + field.name + " -> the whole catalogue (" + count + ")" +
                    (field.onClass ? " on the class" : " on the instance"));
            }
            else {
                // no list to fill: each item is marked as unlocked instead
                for (let i = 0; i < count; i++) {
                    try {
                        all.get(i).field("isUnlocked").value = true;
                    }
                    catch (_) { }
                }
            }
            for (const name of ["UpdateWearableState", "UpdateCosmetics", "SaveCosmetics", "UpdateWardrobe",
                "LoadCosmetics", "RefreshCosmetics", "UpdateCosmetic"]) {
                try {
                    cc.method(name, 0).invoke();
                }
                catch (_) { }
            }
            if (count !== allCosmetics.said) {
                allCosmetics.said = count;
                console.log("[Lilbobs] all cosmetics: " + count + " cosmetic(s) unlocked" +
                    (field ? " in " + field.name : " by item"));
            }
            return count;
        }
        // Off: the list the game had is put back, as far as it was kept.
        function unlockAllRestore() {
            unlockAllHook(false);
            const cc = cosmeticsController();
            const field = cc ? cosmeticsUnlockedField(cc) : null;
            if (cc && field && allCosmetics.saved !== undefined) {
                try {
                    if (field.onClass)
                        CosmeticsControllerClass.field(field.name).value = allCosmetics.saved;
                    else
                        cc.field(field.name).value = allCosmetics.saved;
                }
                catch (_) { }
                for (const name of ["UpdateWearableState", "UpdateCosmetics"]) {
                    try {
                        cc.method(name, 0).invoke();
                    }
                    catch (_) { }
                }
            }
            allCosmetics.saved = undefined;
            allCosmetics.said = 0;
        }
        // The upkeep: the game refills this list from the account after a join
        // or a purchase, so it is filled again every five seconds while it is
        // on, and once at the start if it was saved on.
        function allCosmeticsTick() {
            if (!allCosmetics.on)
                return;
            if (time < allCosmetics.next)
                return;
            allCosmetics.next = time + 5.0;
            unlockAllCosmetics();
        }
        function allCosmeticsBoot() {
            if (allCosmeticsBootDone)
                return;
            if (!allCosmeticsSaved())
                return;
            // the controller is built a few frames in: the saved choice is
            // applied once it is there, so it is on again after a restart
            if (!cosmeticsController())
                return;
            allCosmeticsBootDone = true;
            allCosmetics.on = true;
            allCosmetics.next = 0;
            unlockAllHook(true);
            const n = unlockAllCosmetics();
            console.log("[Lilbobs] all cosmetics: saved choice restored, " + n + " cosmetic(s)");
            sendNotification("All cosmetics: saved choice restored", false, 4);
        }
        function allCosmeticsSaved() {
            try {
                return PlayerPrefs.method("GetInt", 2).invoke(Il2Cpp.string("lilbobs_all_cosmetics"), 0) === 1;
            }
            catch (_) {
                return false;
            }
        }
        function allCosmeticsSave(on) {
            try {
                PlayerPrefs.method("SetInt", 2).invoke(Il2Cpp.string("lilbobs_all_cosmetics"), on ? 1 : 0);
                PlayerPrefs.method("Save").invoke();
            }
            catch (_) { }
        }
            // this half of the script is a block of its own (the menu's tab
            // list is an array), so what the buttons and the frame need is
            // handed over here
            globalThis.__allCosmetics = {
                tick: allCosmeticsTick,
                boot: allCosmeticsBoot,
                enable: () => {
                    allCosmetics.on = true;
                    allCosmetics.next = 0;
                    allCosmeticsSave(true);
                    console.log("[Lilbobs] all cosmetics: toggle on");
                    unlockAllHook(true);
                    return unlockAllCosmetics();
                },
                disable: () => {
                    allCosmetics.on = false;
                    console.log("[Lilbobs] all cosmetics: toggle off");
                    allCosmeticsSave(false);
                    unlockAllRestore();
                },
                info: () => {
                    const cc = cosmeticsController();
                    const all = cc ? cosmeticsCatalogue(cc) : null;
                    const n = all ? Number(all.method("get_Count", 0).invoke()) : 0;
                    return (cc ? "controller" : "NO controller") + ", " +
                        (all ? n + " cosmetic(s)" : "NO catalogue") +
                        ", " + (allCosmetics.on ? "on" : "off") +
                        (allCosmeticsSaved() ? ", saved" : ", not saved");
                },
                // every field the game's controller has, with how many items it
                // holds: this is what names the field the unlocked list is in,
                // instead of guessing at its name
                fields: () => {
                    const cc = cosmeticsController();
                    if (!cc)
                        return CosmeticsControllerClass ? "no instance" : "no class";
                    let out = "";
                    try {
                        for (const f of CosmeticsControllerClass.fields) {
                            let n = "";
                            try {
                                const v = cc.field(f.name).value;
                                if (v && !v.isNull() && v.method("get_Count", 0))
                                    n = "(" + v.method("get_Count", 0).invoke() + ")";
                            }
                            catch (_) { }
                            out += (out ? " " : "") + f.name + n;
                        }
                    }
                    catch (e) {
                        out += "fields: " + e;
                    }
                    return out || "no fields";
                },
            };
        })(),
        // ---- full cosmetic catalogue (all standard GT cosmetic IDs) --------
        new ButtonInfo({
            buttonText: "All Cosmetics (Server)",
            isTogglable: true,
            toolTip: "The game treats every cosmetic as unlocked and sends what you wear to the room, so everyone sees it. Not a PlayFab unlock - the account is unchanged. Saved: it is applied again after a restart.",
            enableMethod: () => {
                const n = globalThis.__allCosmetics.enable();
                sendNotification(n ? "All cosmetics: " + n + " (server-sided)" : "All cosmetics: no catalogue here", n ? 4 : 8);
            },
            disableMethod: () => {
                globalThis.__allCosmetics.disable();
                sendNotification("All cosmetics off");
            },
            method: () => { },
        }),
        new ButtonInfo({
            buttonText: "Cosmetics Fields",
            isTogglable: false,
            toolTip: "Says every field the game's cosmetics controller has, and how many items each one holds. That line names the field this build keeps the unlocked list in, instead of guessing at its name.",
            method: () => {
                const msg = globalThis.__allCosmetics.fields();
                console.log("[Lilbobs] cosmetics fields: " + msg);
                sendNotification(msg.slice(0, 220), false, 12);
            },
        }),
        new ButtonInfo({
            buttonText: "All Cosmetics Info",
            isTogglable: false,
            toolTip: "Says whether the cosmetics controller and its catalogue were found, how many it knows, and whether the unlock is on and saved.",
            method: () => {
                const msg = globalThis.__allCosmetics.info();
                console.log("[Lilbobs] all cosmetics: " + msg);
                sendNotification(msg, false, 10);
            },
        }),
        // ---- full cosmetic catalogue (all standard GT cosmetic IDs) --------
            // Hat / head slot
            ...[
                ["CS_Hat_Birthday", "Birthday Hat"],
                ["CS_Hat_Cowboy", "Cowboy Hat"],
                ["CS_Hat_Crown", "Crown"],
                ["CS_Hat_Fez", "Fez"],
                ["CS_Hat_Pirate", "Pirate Hat"],
                ["CS_Hat_Santa", "Santa Hat"],
                ["CS_Hat_Tophat", "Top Hat"],
                ["CS_Hat_Witch", "Witch Hat"],
                ["CS_Hat_Beanie", "Beanie"],
                ["CS_Hat_Chef", "Chef Hat"],
                ["CS_Hat_Jester", "Jester Hat"],
                ["CS_Hat_Mining", "Mining Helmet"],
                ["CS_Hat_Party", "Party Hat"],
                ["CS_Hat_Viking", "Viking Helmet"],
                ["CS_Hat_Hardhat", "Hard Hat"],
                // Face
                ["CS_Face_Monocle", "Monocle"],
                ["CS_Face_Glasses", "Glasses"],
                ["CS_Face_Sunglasses", "Sunglasses"],
                ["CS_Face_Eyepatch", "Eyepatch"],
                ["CS_Face_Bandana", "Bandana"],
                // Badge / chest
                ["CS_Badge_Sheriff", "Sheriff Badge"],
                ["CS_Badge_Heart", "Heart Badge"],
                ["CS_Badge_Star", "Star Badge"],
                // Left hand
                ["CS_LeftHand_Gauntlet", "Gauntlet (L)"],
                ["CS_LeftHand_Glove", "Glove (L)"],
                // Right hand
                ["CS_RightHand_Gauntlet", "Gauntlet (R)"],
                ["CS_RightHand_Glove", "Glove (R)"],
                // Misc / full-body
                ["LimeKong", "Lime Kong"],
                ["CS_Holding_Scepter", "Scepter"],
                ["CS_Holding_Torch", "Torch"],
                ["CS_Holding_Wand", "Wand"],
            ].map(([id, label]) => new ButtonInfo({
                buttonText: "Cosm: " + label,
                isTogglable: false,
                toolTip: "Client-sided. Only you and other menu users see this. Not saved.",
                method: () => {
                    previewCosmeticLocally(id);
                    // --- peer sync via Photon custom event 88 ---
                    try {
                        const RaiseEventOptions = PhotonUnityNetworking.class("Photon.Pun.RaiseEventOptions");
                        const opts = RaiseEventOptions.new();
                        // Receivers.All = 0; use AllViaServer so the sender
                        // also processes it (lets us confirm locally too)
                        opts.field("Receivers").value = 0;
                        const payload = Il2Cpp.array(SystemObject, [
                            Il2Cpp.string(id),
                            Il2Cpp.string(PhotonNetwork.method("get_LocalPlayer").invoke()
                                .method("get_ActorNumber").invoke().toString()),
                        ]);
                        PhotonNetwork.method("RaiseEvent").invoke(88, payload, opts, 1);
                    }
                    catch (_) { /* peer sync unavailable - local-only still works */ }
                },
            })),
            // ---- listen for peer cosmetic events from other menu users ---------
            (() => {
                try {
                    const PunCallbackTargets = PhotonUnityNetworking.class("Photon.Pun.PhotonNetwork");
                    // Hook OnEvent at the network layer to intercept event code 88
                    const NetworkingClient = PunCallbackTargets.field("NetworkingClient").value;
                    if (NetworkingClient) {
                        const dispatch = NetworkingClient.method("DispatchIncomingCommands", 0);
                        if (dispatch) {
                            // attach, not implementation: the old replacement
                            // called DispatchIncomingCommands back to run the
                            // original, which walked the trampoline it had just
                            // installed and recursed forever
                            Interceptor.attach(dispatch.virtualAddress, {
                                onLeave() {
                                    // process any buffered custom events
                                    try {
                                        const eventQueue = globalThis.__lilbobsCosmeticQueue;
                                        if (eventQueue) {
                                            for (const [cosId, actorStr] of eventQueue) {
                                                const actorNum = parseInt(actorStr, 10);
                                                const allRigs = allRigList();
                                                for (let i = 0; i < allRigs.length; i++) {
                                                    const rig = allRigs.get(i);
                                                    try {
                                                        const view = rig.method("GetComponent", 0)
                                                            .inflate(PhotonUnityNetworking.class("Photon.Pun.PhotonView"))
                                                            .invoke();
                                                        const owner = view.method("get_Owner").invoke();
                                                        if (owner && owner.method("get_ActorNumber").invoke() === actorNum && !playerIsLocal(rig)) {
                                                            const swapper = Object.method("FindObjectsOfType")
                                                                .inflate(CosmeticSwapperClass).invoke();
                                                            if (swapper && swapper.length > 0) {
                                                                swapper.get(0).method("SwapInCosmeticWithReturn", 2)
                                                                    .invoke(Il2Cpp.string(cosId), rig);
                                                            }
                                                        }
                                                    }
                                                    catch (_) { }
                                                }
                                            }
                                            globalThis.__lilbobsCosmeticQueue = [];
                                        }
                                    }
                                    catch (_) { }
                                },
                            });
                        }
                    }
                    // Register custom event callback via PhotonNetwork.NetworkingClient event pipe
                    globalThis.__lilbobsCosmeticQueue = [];
                    const LoadBalancingClient = NetworkingClient;
                    if (LoadBalancingClient) {
                        const onEventField = LoadBalancingClient.method("add_OnEventReceived", 1);
                        if (onEventField) {
                            // Best-effort: Frida delegate shim
                            // If this path fails, the queue is filled by the
                            // Photon UDP packet parse hook instead (next attempt).
                            onEventField.invoke(Il2Cpp.delegate("Photon.Realtime.EventData", (eventData) => {
                                try {
                                    if (eventData.field("Code").value === 88) {
                                        const arr = eventData.field("CustomData").value;
                                        if (arr && arr.length >= 2) {
                                            const cosId = arr.get(0).toString();
                                            const actor = arr.get(1).toString();
                                            globalThis.__lilbobsCosmeticQueue.push([cosId, actor]);
                                        }
                                    }
                                }
                                catch (_) { }
                            }));
                        }
                    }
                }
                catch (e) {
                    console.log("[Lilbobs Client] Cosmetic peer-sync hook: " + e + " (local preview still works)");
                }
                return null;
            })(),
            // "Clear all cosmetics" utility button
            new ButtonInfo({
                buttonText: "Clear Cosmetics",
                isTogglable: false,
                toolTip: "Strips all locally previewed cosmetics from your rig.",
                method: () => {
                    try {
                        const swapper = Object.method("FindObjectsOfType").inflate(CosmeticSwapperClass).invoke();
                        if (!swapper || swapper.length === 0) {
                            console.log("[Lilbobs Client] No CosmeticSwapper - open the cosmetics menu once first.");
                            return;
                        }
                        // CosmeticSwapper.ClearCosmetics() removes all swapped-in slots
                        swapper.get(0).method("ClearCosmetics", 1).invoke(LocalRig);
                        console.log("[Lilbobs Client] Cosmetics cleared.");
                    }
                    catch (e) {
                        console.log("[Lilbobs Client] Clear cosmetics failed: " + e);
                    }
                },
            }),
        ];
        const FPS = [
            new ButtonInfo({
                buttonText: "Exit Fps Mods",
                method: () => {
                    currentCategory = 0;
                    currentPage = 0;
                },
                isTogglable: false,
                toolTip: "Returns you back to the main category."
            }),
            new ButtonInfo({
                buttonText: "72 FPS",
                method: () => {
                    const targetDelta = 1 / 72;
                    const elapsed = Time.method("get_realtimeSinceStartup").invoke() - lastTime;
                    if (elapsed < targetDelta) {
                        const sleepMs = Math.floor((targetDelta - elapsed) * 1000);
                        if (sleepMs > 0)
                            Thread.method("Sleep").invoke(sleepMs);
                    }
                    lastTime = Time.method("get_realtimeSinceStartup").invoke();
                },
                isTogglable: true,
                toolTip: "Caps your FPS at 72 frames per second."
            }),
            new ButtonInfo({
                buttonText: "120 FPS",
                method: () => {
                    const targetDelta = 1 / 120;
                    const elapsed = Time.method("get_realtimeSinceStartup").invoke() - lastTime;
                    if (elapsed < targetDelta) {
                        const sleepMs = Math.floor((targetDelta - elapsed) * 1000);
                        if (sleepMs > 0)
                            Thread.method("Sleep").invoke(sleepMs);
                    }
                    lastTime = Time.method("get_realtimeSinceStartup").invoke();
                },
                isTogglable: true,
                toolTip: "Caps your FPS at 120 frames per second."
            }),
            new ButtonInfo({
                buttonText: "35 FPS",
                method: () => {
                    const targetDelta = 1 / 35;
                    const elapsed = Time.method("get_realtimeSinceStartup").invoke() - lastTime;
                    if (elapsed < targetDelta) {
                        const sleepMs = Math.floor((targetDelta - elapsed) * 1000);
                        if (sleepMs > 0)
                            Thread.method("Sleep").invoke(sleepMs);
                    }
                    lastTime = Time.method("get_realtimeSinceStartup").invoke();
                },
                isTogglable: true,
                toolTip: "Caps your FPS at 35 frames per second."
            }),
            new ButtonInfo({
                buttonText: "100 FPS",
                method: () => {
                    const targetDelta = 1 / 100;
                    const elapsed = Time.method("get_realtimeSinceStartup").invoke() - lastTime;
                    if (elapsed < targetDelta) {
                        const sleepMs = Math.floor((targetDelta - elapsed) * 1000);
                        if (sleepMs > 0)
                            Thread.method("Sleep").invoke(sleepMs);
                    }
                    lastTime = Time.method("get_realtimeSinceStartup").invoke();
                },
                isTogglable: true,
                toolTip: "Caps your FPS at 100 frames per second."
            }),
            new ButtonInfo({
                buttonText: "20 FPS",
                method: () => {
                    const targetDelta = 1 / 20;
                    const elapsed = Time.method("get_realtimeSinceStartup").invoke() - lastTime;
                    if (elapsed < targetDelta) {
                        const sleepMs = Math.floor((targetDelta - elapsed) * 1000);
                        if (sleepMs > 0)
                            Thread.method("Sleep").invoke(sleepMs);
                    }
                    lastTime = Time.method("get_realtimeSinceStartup").invoke();
                },
                isTogglable: true,
                toolTip: "Caps your FPS at 20 frames per second."
            }),
            new ButtonInfo({
                buttonText: "60 FPS",
                method: () => {
                    const targetDelta = 1 / 60;
                    const elapsed = Time.method("get_realtimeSinceStartup").invoke() - lastTime;
                    if (elapsed < targetDelta) {
                        const sleepMs = Math.floor((targetDelta - elapsed) * 1000);
                        if (sleepMs > 0)
                            Thread.method("Sleep").invoke(sleepMs);
                    }
                    lastTime = Time.method("get_realtimeSinceStartup").invoke();
                },
                isTogglable: true,
                toolTip: "Caps your FPS at 60 frames per second."
            }),
            new ButtonInfo({
                buttonText: "45 FPS",
                method: () => {
                    const targetDelta = 1 / 45;
                    const elapsed = Time.method("get_realtimeSinceStartup").invoke() - lastTime;
                    if (elapsed < targetDelta) {
                        const sleepMs = Math.floor((targetDelta - elapsed) * 1000);
                        if (sleepMs > 0)
                            Thread.method("Sleep").invoke(sleepMs);
                    }
                    lastTime = Time.method("get_realtimeSinceStartup").invoke();
                },
                isTogglable: true,
                toolTip: "Caps your FPS at 45 frames per second."
            }),
        ];

        // =========================================================================
        // MASTER - requires master client
        // =========================================================================
        const MASTER = [
            new ButtonInfo({
                buttonText: "Tag Aura",
                isTogglable: true,
                toolTip: "Tags anyone inside three metres, whatever your role in the room is.",
                method: () => {
                    if (!inRoom() || isFrozen())
                        return;
                    if (time < tagAuraAt)
                        return;
                    tagAuraAt = time + 0.5;
                    const allRigs = allRigList();
                    const myPos = posOf(LocalRig);
                    for (let i = 0; i < allRigs.length; i++) {
                        const rig = allRigs.get(i);
                        if (playerIsLocal(rig))
                            continue;
                        const p = posOf(rig);
                        const dx = p.field("x").value - myPos.field("x").value;
                        const dy = p.field("y").value - myPos.field("y").value;
                        const dz = p.field("z").value - myPos.field("z").value;
                        if (dx * dx + dy * dy + dz * dz < 9.0)
                            reportTagRig(rig);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Tag Self",
                isTogglable: false,
                toolTip: "Tags yourself onto the nearest player, whatever your role in the room is.",
                method: () => {
                    const allRigs = allRigList();
                    for (let i = 0; i < allRigs.length; i++) {
                        const rig = allRigs.get(i);
                        if (playerIsLocal(rig))
                            continue;
                        if (reportTagRig(rig))
                            break;
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Untag All",
                isTogglable: false,
                toolTip: "Untags every player in the room (master only).",
                method: () => {
                    try {
                        const gm = GameMode ? GameMode.method("get_Instance").invoke() : null;
                        if (!gm || gm.isNull())
                            return;
                        const infList = gm.field("infection").value ?? gm.field("infectedPlayers").value;
                        if (infList)
                            infList.method("Clear", 0).invoke();
                        sendAllOutgoing();
                        // the list itself is only authoritative on master, so say
                        // when this client is rewriting a copy
                        sendNotification(hostIsMaster() ? "Untagged all" : "Untag is master only", false, 4);
                    }
                    catch (e) {
                        console.log("[Lilbobs] Untag All: " + e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Untag Gun",
                isTogglable: true,
                toolTip: "Untags whoever you aim at (master only).",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 0.5;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target)) {
                                const gm = Object.method("FindObjectOfType")?.inflate(GameMode)?.invoke();
                                if (gm == null)
                                    return;
                                const infList = gm.field("infection").value ?? gm.field("infectedPlayers").value;
                                const player = target.method("get_Creator").invoke();
                                if (infList)
                                    infList.method("Remove", 1).invoke(player);
                                sendAllOutgoing();
                            }
                        }
                        catch (e) {
                            console.log("[Lilbobs] Untag Gun: " + e);
                        }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Spam Tag All",
                isTogglable: true,
                toolTip: "Rapidly tags every player, whatever your role in the room is.",
                method: () => {
                    if (time > tagAllDelay) {
                        tagAllDelay = time + 1.5;
                        const allRigs = allRigList();
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            reportTagRig(rig);
                        }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Spam Tag Gun",
                isTogglable: true,
                toolTip: "Spam tags whoever you aim at, whatever your role in the room is.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 0.3;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target))
                                reportTagRig(target);
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Invert Tags",
                isTogglable: false,
                toolTip: "Flips who is tagged - tagged become untagged and vice versa (master only).",
                method: () => {
                    try {
                        const allRigs = allRigList();
                        const gm = Object.method("FindObjectOfType")?.inflate(GameMode)?.invoke();
                        if (gm == null)
                            return;
                        const infList = gm.field("infection").value ?? gm.field("infectedPlayers").value;
                        const tagged = [];
                        const untagged = [];
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            const player = rig.method("get_Creator").invoke();
                            try {
                                if (infList.method("Contains", 1).invoke(player))
                                    tagged.push(player);
                                else
                                    untagged.push(player);
                            }
                            catch (_) { }
                        }
                        for (const p of tagged)
                            try {
                                infList.method("Remove", 1).invoke(p);
                            }
                            catch (_) { }
                        for (const p of untagged)
                            try {
                                infList.method("Add", 1).invoke(p);
                            }
                            catch (_) { }
                        sendAllOutgoing();
                    }
                    catch (e) {
                        console.log("[Lilbobs] Invert Tags: " + e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Instant Tag",
                isTogglable: true,
                toolTip: "Removes tag cooldown so you can tag every frame.",
                enableMethod: () => {
                    try {
                        const tagger = Object.method("FindObjectOfType")?.inflate(GorillaTagger)?.invoke();
                        if (tagger)
                            tagger.field("tagCooldown").value = 0.0;
                    }
                    catch (_) { }
                },
                disableMethod: () => {
                    try {
                        const tagger = Object.method("FindObjectOfType")?.inflate(GorillaTagger)?.invoke();
                        if (tagger)
                            tagger.field("tagCooldown").value = 0.5;
                    }
                    catch (_) { }
                },
                method: () => {
                    try {
                        const tagger = Object.method("FindObjectOfType")?.inflate(GorillaTagger)?.invoke();
                        if (tagger)
                            tagger.field("tagCooldown").value = 0.0;
                    }
                    catch (_) { }
                },
            }),
            new ButtonInfo({
                buttonText: "Freeze All",
                isTogglable: true,
                toolTip: "Freezes every player, whatever your role in the room is.",
                method: () => {
                    if (time > tagAllDelay) {
                        tagAllDelay = time + 1.5;
                        try {
                            const allRigs = allRigList();
                            for (let i = 0; i < allRigs.length; i++) {
                                const rig = allRigs.get(i);
                                if (playerIsLocal(rig))
                                    continue;
                                gameModeApply("freeze", rig);
                            }
                        }
                        catch (e) {
                            console.log("[Lilbobs] Freeze All: " + e);
                        }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Freeze Gun",
                isTogglable: true,
                toolTip: "Freezes whoever you aim at, whatever your role in the room is.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 1.0;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target))
                                gameModeApply("freeze", target);
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Fling All",
                isTogglable: true,
                toolTip: "Flings every player upward using guardian physics.",
                method: () => {
                    if (time > tagAllDelay) {
                        tagAllDelay = time + 0.5;
                        try {
                            const allRigs = allRigList();
                            for (let i = 0; i < allRigs.length; i++) {
                                const rig = allRigs.get(i);
                                if (playerIsLocal(rig))
                                    continue;
                                try {
                                    const rb = getComponent(rig, Rigidbody) ?? rig.method("GetComponent", 0).inflate(Rigidbody).invoke();
                                    if (rb && !rb.handle.isNull())
                                        rb.method("AddForce", 2).invoke([0, 25, 0], 1);
                                }
                                catch (_) { }
                            }
                        }
                        catch (e) {
                            console.log("[Lilbobs] Fling All: " + e);
                        }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Fling Gun",
                isTogglable: true,
                toolTip: "Hold grab, aim at a player, pull the trigger: one of the game's own snowballs leaves your right hand, arced onto their chest, at the fastest rate the room will draw. With nothing on the beam it goes where you look.",
                method: () => {
                    if (!rightGrab || !rightTrigger || time < flingGunNext)
                        return;
                    flingGunNext = time + snowball.spamEvery;
                    // the beam the other guns draw: a build that will not
                    // draw it leaves the aim to the hand, never the gun dead
                    let ray = null;
                    try {
                        ray = renderGun()?.ray ?? null;
                    }
                    catch (_) { }
                    try {
                        // a remote rig has no body of its own here - its
                        // transform is written from the network - so a force on
                        // it was never applied to anything. What reaches another
                        // player from a client is the game's own snowball, out of
                        // the right hand, which is where the guns aim from
                        const mine = posOf(rightHandTransform) ?? posOf(headCollider);
                        if (!mine)
                            return;
                        const from = [mine.field("x").value, mine.field("y").value, mine.field("z").value];
                        const target = gunAimRig(ray, "right");
                        let to = target && !playerIsLocal(target) ? aimPointOf(target) : null;
                        if (!to) {
                            // nothing on the beam: it goes where you look, so the
                            // trigger always throws
                            const f = getTransform(headCollider).method("get_forward").invoke();
                            to = [from[0] + f.field("x").value * 10, from[1] + f.field("y").value * 10,
                                from[2] + f.field("z").value * 10];
                        }
                        // one throw per pull, at the rate the room will draw:
                        // a fan of three in the same frame spent three of its
                        // limiter slots and showed the same one snowball
                        const speed = snowball.power * 1.4;
                        snowballThrow(from, snowballAimVelocity(from, to, speed));
                    }
                    catch (e) {
                        errOnce("fling gun", e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Slow All",
                isTogglable: true,
                toolTip: "Slows every player, whatever your role in the room is.",
                method: () => {
                    if (time > tagAllDelay) {
                        tagAllDelay = time + 0.6;
                        try {
                            const allRigs = allRigList();
                            for (let i = 0; i < allRigs.length; i++) {
                                const rig = allRigs.get(i);
                                if (playerIsLocal(rig))
                                    continue;
                                gameModeApply("slow", rig);
                            }
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Slow Gun",
                isTogglable: true,
                toolTip: "Slows whoever you aim at, whatever your role in the room is.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 1.0;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target))
                                gameModeApply("slow", target);
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Vibrate All",
                isTogglable: true,
                toolTip: "Sends controller vibration to all players.",
                method: () => {
                    // the guard was the wrong way round: tagAllDelay is the time
                    // until which this must stay quiet, so "time > delay" meant
                    // return before the first delay had even been set, and this
                    // mod never sent a thing
                    if (time < tagAllDelay)
                        return;
                    tagAllDelay = time + 0.3;
                    // the vibration RPC name is read off the class, not guessed
                    let name = "StartVibration";
                    try {
                        for (const m of VRRig.methods) {
                            if (/^rpc_/i.test(m.name) && /vibrat/i.test(m.name)) {
                                name = m.name;
                                break;
                            }
                        }
                    }
                    catch (_) { }
                    try {
                        const allRigs = allRigList();
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            const view = rigPhotonView(rig);
                            if (!view)
                                continue;
                            try {
                                view.method("RPC", 4).overload("System.String", "Photon.Pun.RpcTarget", "System.Object[]")
                                    .invoke(Il2Cpp.string(name), 1, Il2Cpp.array(SystemObject, [0.8, 0.15]));
                            }
                            catch (_) { }
                        }
                    }
                    catch (e) { }
                },
            }),
        ];

        // =========================================================================
        // SAFETY - anti-cheat / protection
        // =========================================================================
        const SAFETY = [
            new ButtonInfo({
                buttonText: "Anti Tag",
                isTogglable: true,
                toolTip: "Keeps your networked rig out of tag range, so a tag never lands. Runs on this client only.",
                enableMethod: () => {
                    safetyState.antiTag = true;
                    sendNotification("Anti Tag on");
                },
                disableMethod: () => {
                    safetyState.antiTag = false;
                    sendNotification("Anti Tag off");
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "No Tag On Join",
                isTogglable: true,
                toolTip: "Pulls you back out of the infection list for five seconds after you switch it on, so joining mid-round does not stick.",
                enableMethod: () => {
                    safetyState.noTagUntil = time + 5.0;
                    sendNotification("No tag on join: 5s");
                },
                disableMethod: () => {
                    safetyState.noTagUntil = 0;
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Board Watch",
                isTogglable: true,
                toolTip: "Leaves the lobby the moment another player's body or hand comes within reach of a report button, then switches itself off.",
                enableMethod: () => {
                    antiReportArm(false);
                },
                disableMethod: () => {
                    antiReportDisarm();
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Anti Report",
                isTogglable: true,
                toolTip: "Watches every other player's hands, head and chest against every report button in the room and kicks you out of the lobby the moment one of them is at it - leaving through the game, and dropping the connection outright if that does not land in a second and a half. Stays armed through every lobby.",
                enableMethod: () => {
                    antiReportArm(true);
                },
                disableMethod: () => {
                    antiReportDisarm();
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Report Watch Info",
                isTogglable: false,
                toolTip: "Says what the watch is reading right now: how many report buttons were found, how many players are watched, and how far the nearest one is. 'No button' means the board was not found; a distance over 1.1 m means nobody is at it.",
                method: () => {
                    sendNotification(antiReportInfo(), false, 10);
                },
            }),
            new ButtonInfo({
                buttonText: "Anti Ban (Host)",
                isTogglable: true,
                toolTip: "Takes the host, keeps the room closed to joins, and kicks anyone who walks up to a report button before they press it. The lobby stays - the reporter does not. This is what a PC menu's anti-ban does, on the same watch as Anti Report.",
                enableMethod: () => {
                    lockdown.on = true;
                    lockdown.closedAt = 0;
                    lockdown.nextAsk = 0;
                    lockdown.nextKick = 0;
                    if (!hostIsMaster())
                        hostAsk();
                    const closed = hostCloseRoom();
                    console.log("[mods] anti ban on, host " + hostIsMaster() + ", room closed " + closed);
                    sendNotification(closed ? "Anti Ban: host, room closed" : "Anti Ban on - host not held yet", closed ? 4 : 8);
                },
                disableMethod: () => {
                    lockdown.on = false;
                    hostOpenRoom();
                    sendNotification("Anti Ban off - room open again", false, 3);
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Semi Anti Ban",
                isTogglable: true,
                toolTip: "Holds down the Photon resend paths that your own client uses to build a case against you.",
                enableMethod: () => {
                    try {
                        globalThis.__origMaxResends = PhotonNetwork.method("get_MaxResendsBeforeDisconnect")?.invoke() ?? 3;
                        PhotonNetwork.method("set_MaxResendsBeforeDisconnect")?.invoke(2147483647);
                    }
                    catch (_) { }
                },
                disableMethod: () => {
                    try {
                        const v = globalThis.__origMaxResends ?? 3;
                        PhotonNetwork.method("set_MaxResendsBeforeDisconnect")?.invoke(v);
                    }
                    catch (_) { }
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Anti Predictions",
                isTogglable: true,
                toolTip: "Eases your hand positions onto a slower path, so anything predicting them has less to go on.",
                method: () => {
                    try {
                        // the reported hands trail the real ones instead of being
                        // scaled toward the world origin
                        const ease = 0.35;
                        for (const hand of [{ t: leftHandTransform, k: "L" }, { t: rightHandTransform, k: "R" }]) {
                            const p = hand.t.method("get_position").invoke();
                            const real = [p.field("x").value, p.field("y").value, p.field("z").value];
                            const prev = safetyHands[hand.k];
                            const sm = prev
                                ? [prev[0] + (real[0] - prev[0]) * ease, prev[1] + (real[1] - prev[1]) * ease, prev[2] + (real[2] - prev[2]) * ease]
                                : [real[0], real[1], real[2]];
                            safetyHands[hand.k] = sm;
                            hand.t.method("set_position").invoke(sm);
                        }
                    }
                    catch (_) { }
                },
                disableMethod: () => {
                    safetyHands.L = null;
                    safetyHands.R = null;
                },
            }),
            new ButtonInfo({
                buttonText: "Anti RPC Kick",
                isTogglable: true,
                toolTip: "Drops RPCs whose name says kick, disconnect or ban before this client acts on them.",
                enableMethod: () => {
                    sendNotification(safetyAntiRpcKick(true) ? "Anti RPC Kick on" : "Anti RPC Kick: no PhotonView", 6);
                },
                disableMethod: () => {
                    safetyAntiRpcKick(false);
                    sendNotification("Anti RPC Kick off");
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Platform Spoof",
                isTogglable: true,
                toolTip: "Reports Quest 2 as your headset: SystemInfo.deviceModel is hooked and the custom property is rewritten.",
                enableMethod: () => {
                    const ok = safetyPlatformSpoof(true);
                    try {
                        const lp = PhotonNetwork.method("get_LocalPlayer").invoke();
                        if (lp && !lp.isNull()) {
                            const ht = Hashtable.new();
                            ht.method("set_Item", 2).invoke(Il2Cpp.string("platform"), Il2Cpp.string("Quest 2"));
                            lp.method("SetCustomProperties", 1).invoke(ht);
                        }
                    }
                    catch (_) { }
                    sendNotification(ok ? "Platform: Quest 2" : "Platform: no SystemInfo", ok ? 4 : 8);
                },
                disableMethod: () => {
                    safetyPlatformSpoof(false);
                    sendNotification("Platform spoof off");
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Ping Spoof",
                isTogglable: true,
                toolTip: "Adds 120 ms to the ping the scoreboard reads.",
                enableMethod: () => {
                    sendNotification(safetyPingSpoof(true, 120) ? "Ping +120 ms" : "Ping spoof: no GetPing", 6);
                },
                disableMethod: () => {
                    safetyPingSpoof(false);
                    sendNotification("Ping spoof off");
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Delay Players",
                isTogglable: true,
                toolTip: "Holds every position and hands it over late - others move behind real-time.",
                enableMethod: () => { globalThis.__delayCache = {}; },
                disableMethod: () => { globalThis.__delayCache = {}; },
                method: () => {
                    try {
                        const allRigs = allRigList();
                        const cache = globalThis.__delayCache ?? {};
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            const key = i.toString();
                            const curPos = posOf(rig);
                            const delayed = cache[key];
                            if (delayed)
                                getTransform(rig).method("set_position").invoke(delayed);
                            cache[key] = [curPos.field("x").value, curPos.field("y").value, curPos.field("z").value];
                        }
                        globalThis.__delayCache = cache;
                    }
                    catch (_) { }
                },
            }),
            new ButtonInfo({
                buttonText: "Disconnect",
                isTogglable: false,
                toolTip: "Leaves the lobby this frame, the way the game's own Disconnect does.",
                method: () => {
                    try {
                        if (!globalThis.lilbobs.disconnect())
                            sendNotification("Not in a room", false, 8);
                    }
                    catch (e) {
                        sendNotification("Disconnect failed - see the log", false, 8);
                        console.log("[mods] disconnect button: " + e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Leave to Stump",
                isTogglable: false,
                toolTip: "Gets you out of whatever room you are in - Virtual Stump included - back to the stump, through the game's own leave, the computer's one if the network system's answers nothing.",
                method: () => {
                    try {
                        if (!globalThis.lilbobs.disconnect("Back to the stump"))
                            sendNotification("Not in a room", false, 8);
                    }
                    catch (e) {
                        sendNotification("Leave failed - see the log", false, 8);
                        console.log("[mods] leave to stump: " + e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Reconnect",
                isTogglable: false,
                toolTip: "Leaves and rejoins the room you were in.",
                method: () => {
                    let ok = false;
                    try {
                        ok = globalThis.lilbobs.reconnect();
                    }
                    catch (_) { }
                    sendNotification(ok ? "Reconnecting" : "No room to rejoin", 4);
                },
            }),
        ];
        // =========================================================================
        // TROLL - lobby chaos mods
        // =========================================================================
        const TROLL = [
            new ButtonInfo({
                buttonText: "Mute Gun",
                isTogglable: true,
                toolTip: "Mutes the voice of whoever you aim at.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 1.0;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target)) {
                                const au = target.method("GetComponent", 0).inflate(AudioSource).invoke();
                                if (au && !au.handle.isNull())
                                    au.method("set_mute").invoke(true);
                            }
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Mute Everyone",
                isTogglable: true,
                toolTip: "Mutes all other players locally.",
                enableMethod: () => {
                    try {
                        const allRigs = allRigList();
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            const au = rig.method("GetComponent", 0).inflate(AudioSource).invoke();
                            if (au && !au.handle.isNull())
                                au.method("set_mute").invoke(true);
                        }
                    }
                    catch (_) { }
                },
                disableMethod: () => {
                    try {
                        const allRigs = allRigList();
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            const au = rig.method("GetComponent", 0).inflate(AudioSource).invoke();
                            if (au && !au.handle.isNull())
                                au.method("set_mute").invoke(false);
                        }
                    }
                    catch (_) { }
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Follow All",
                isTogglable: true,
                toolTip: "Teleports you to every player's position once per second.",
                method: () => {
                    if (time > tagAllDelay) {
                        tagAllDelay = time + 1.0;
                        try {
                            const allRigs = allRigList();
                            for (let i = 0; i < allRigs.length; i++) {
                                const rig = allRigs.get(i);
                                if (playerIsLocal(rig))
                                    continue;
                                getTransform(GorillaTagger).method("set_position").invoke(posOf(rig));
                                break;
                            }
                        }
                        catch (_) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Follow Gun",
                isTogglable: true,
                toolTip: "Teleports you to whoever you aim at.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 0.5;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target)) {
                                getTransform(GorillaTagger).method("set_position").invoke(posOf(target));
                            }
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Jumpscare All",
                isTogglable: false,
                toolTip: "Snaps everyone's view to face you for one frame.",
                method: () => {
                    try {
                        const allRigs = allRigList();
                        const myPos = posOf(GorillaTagger);
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            try {
                                const head = rig.field("headMesh").value ?? rig.field("head").value;
                                if (head)
                                    getTransform(head).method("LookAt").invoke(myPos);
                            }
                            catch (_) { }
                        }
                    }
                    catch (e) {
                        console.log("[Lilbobs] Jumpscare All: " + e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Jumpscare Gun",
                isTogglable: true,
                toolTip: "Snaps the aimed player's view to face you.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 0.5;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target)) {
                                const myPos = posOf(GorillaTagger);
                                const head = target.field("headMesh").value ?? target.field("head").value;
                                if (head)
                                    getTransform(head).method("LookAt").invoke(myPos);
                            }
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Lag All",
                isTogglable: true,
                toolTip: "Sends a flood of empty RPCs to spike everyone's network lag.",
                method: () => {
                    if (time > tagAllDelay) {
                        tagAllDelay = time + 0.1;
                        try {
                            const allRigs = allRigList();
                            for (let i = 0; i < allRigs.length; i++) {
                                const rig = allRigs.get(i);
                                if (playerIsLocal(rig))
                                    continue;
                                try {
                                    const pv = rig.method("GetComponent", 0).inflate(PhotonView).invoke();
                                    if (pv)
                                        for (let j = 0; j < 5; j++)
                                            pv.method("RPC", 3)?.invoke(Il2Cpp.string(""), 0, Il2Cpp.array(SystemObject, []));
                                }
                                catch (_) { }
                            }
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Lag Gun",
                isTogglable: true,
                toolTip: "Floods RPCs to whoever you aim at.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger) {
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target)) {
                                const pv = target.method("GetComponent", 0).inflate(PhotonView).invoke();
                                if (pv)
                                    for (let j = 0; j < 5; j++)
                                        pv.method("RPC", 3)?.invoke(Il2Cpp.string(""), 0, Il2Cpp.array(SystemObject, []));
                            }
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Confuse All",
                isTogglable: true,
                toolTip: "Sends a screen-space splash to every player's view.",
                method: () => {
                    if (time > tagAllDelay) {
                        tagAllDelay = time + 0.5;
                        try {
                            const allRigs = allRigList();
                            for (let i = 0; i < allRigs.length; i++) {
                                const rig = allRigs.get(i);
                                if (playerIsLocal(rig))
                                    continue;
                                try {
                                    const creator = rig.method("get_Creator").invoke();
                                    const randPos = [Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1];
                                    GorillaTagger.method("ApplySplatter", 2)?.invoke(Il2Cpp.array(Vector3, randPos), creator);
                                }
                                catch (_) { }
                            }
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Confuse Gun",
                isTogglable: true,
                toolTip: "Sends a screen-space splash to whoever you aim at.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 0.5;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target)) {
                                const creator = target.method("get_Creator").invoke();
                                const randPos = [Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1];
                                GorillaTagger.method("ApplySplatter", 2)?.invoke(Il2Cpp.array(Vector3, randPos), creator);
                            }
                        }
                        catch (e) { }
                    }
                },
            }),

            new ButtonInfo({
                buttonText: "Stare At Nearby",
                isTogglable: true,
                toolTip: "Turns your rig's head to face the closest player.",
                method: () => {
                    try {
                        const allRigs = allRigList();
                        const myPos = posOf(GorillaTagger);
                        let closestRig = null, closestDist = Infinity;
                        for (let i = 0; i < allRigs.length; i++) {
                            const rig = allRigs.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            const p = posOf(rig);
                            const dx = p.field("x").value - myPos.field("x").value;
                            const dy = p.field("y").value - myPos.field("y").value;
                            const dz = p.field("z").value - myPos.field("z").value;
                            const d = dx * dx + dy * dy + dz * dz;
                            if (d < closestDist) {
                                closestDist = d;
                                closestRig = rig;
                            }
                        }
                        if (closestRig) {
                            const head = LocalRig.field("head").value;
                            if (head)
                                getTransform(head).method("LookAt").invoke(posOf(closestRig));
                        }
                    }
                    catch (_) { }
                },
            }),
            new ButtonInfo({
                buttonText: "Report Gun",
                isTogglable: true,
                toolTip: "Reports whoever you aim at.",
                method: () => {
                    if (!rightGrab)
                        return;
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (rightTrigger && time > tagGunDelay) {
                        tagGunDelay = time + 2.0;
                        try {
                            const target = gunAimRig(ray);
                            if (target && !target.handle.isNull() && !playerIsLocal(target)) {
                                const player = target.method("get_Creator").invoke();
                                PhotonNetwork.method("ReportPlayer", 1)?.invoke(player);
                            }
                        }
                        catch (e) { }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Snowball Rate",
                isTogglable: false,
                toolTip: "Press to change how often a snowball is fired: 1, 0.5, 0.3, 0.2, 0.15, 0.1, 0.05, 0.02 s between two throws. The room's own FX limiter drops anything faster than its budget, which is read off your rig - the label shows the setting and what the room will actually draw.",
                method: () => {
                    snowballRateNext(1);
                },
            }),
            new ButtonInfo({
                buttonText: "Snowball Power",
                isTogglable: false,
                toolTip: "Press to change how fast a thrown snowball leaves the hand: 6, 10, 14, 18, 25, 35, 50. Its label shows the one in use.",
                method: () => {
                    snowballPowerNext(1);
                },
            }),
            new ButtonInfo({
                buttonText: "Snowball Spam",
                isTogglable: true,
                toolTip: "Hold the right trigger: a snowball is picked up into your right hand, and one leaves the palm forwards every Snowball Rate, at Snowball Power, while you hold - the game's own routes, so the room sees them.",
                method: () => {
                    if (!rightTrigger) {
                        snowball.pressed = false;
                        return;
                    }
                    // the pickup once per press, not on every frame: this is
                    // the game's own pickup, and calling it seventy times a
                    // second used the game's snowballs up until none were
                    // left to pick up at all
                    if (!snowball.pressed) {
                        snowball.pressed = true;
                        snowball.spamNext = 0;
                        // the rig's own dock snowball, kept armed: the room
                        // reads the rig's published index, and an empty hand is
                        // a throw nobody draws
                        snowballKeepArmed();
                    }
                    // and while the trigger holds, one leaves the palm
                    // forwards, at the rate and the power the menu shows: the
                    // hand's own forward, with a little lift, the way the
                    // grip throw launches them
                    // the room's budget is the only shared clock: a frame that
                    // arrives before it frees is skipped without spending this
                    // interval, so the setting is the pace instead of the pace
                    // plus a second wait stacked on top of it
                    if (time < snowball.spamNext || !snowballSendDue())
                        return;
                    try {
                        const h = rightHandTransform;
                        const p = posOf(h);
                        if (!p)
                            return;
                        const from = [p.field("x").value, p.field("y").value, p.field("z").value];
                        const f = h.method("get_forward").invoke();
                        // one interval per attempt, thrown or not: a throw
                        // waits exactly one, and a failure waits its own
                        // instead of retrying hundreds of times a second
                        snowball.spamNext = time + snowballEveryNow();
                        snowballThrow(from, [f.field("x").value * snowball.power,
                            f.field("y").value * snowball.power + 2.0,
                            f.field("z").value * snowball.power]);
                    }
                    catch (e) {
                        errOnce("snowball spam throw", e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Snowball Crotch Spam",
                isTogglable: true,
                toolTip: "Throws a snowball from your crotch, up and forward, every Snowball Rate while this is on: the game's own routes, so the room sees them.",
                enableMethod: () => {
                    snowball.on = true;
                    snowball.next = 0;
                    sendNotification("Snowball spam on", false, 4);
                },
                disableMethod: () => {
                    snowball.on = false;
                    sendNotification("Snowball spam off");
                },
                method: () => {
                    if (!snowball.on || time < snowball.next)
                        return;
                    snowball.next = time + snowballEveryNow();
                    try {
                        const p = posOf(bodyCollider);
                        const f = getTransform(headCollider).method("get_forward").invoke();
                        snowballThrow([p.field("x").value, p.field("y").value + 0.5, p.field("z").value],
                            [f.field("x").value * snowball.power * 0.5, 7.0, f.field("z").value * snowball.power * 0.5]);
                    }
                    catch (_) { }
                },
            }),
            new ButtonInfo({
                buttonText: "Snowball Gun",
                isTogglable: true,
                toolTip: "Hold grab with the right hand and pull the trigger: a snowball is thrown from that hand where you aim, and it flies. With no beam, it goes where the hand points.",
                method: () => {
                    if (!rightGrab || !rightTrigger || time < snowball.next)
                        return;
                    snowball.next = time + snowballEveryNow();
                    // the same beam the other guns draw, and the same hammer:
                    // a throw that cannot be aimed still goes somewhere
                    let ray = null;
                    try {
                        ray = renderGun()?.ray ?? null;
                    }
                    catch (_) { }
                    try {
                        const p = posOf(rightHandTransform);
                        if (!p)
                            return;
                        const from = [p.field("x").value, p.field("y").value, p.field("z").value];
                        let to = null;
                        if (ray && !ray.isNull()) {
                            const q = ray.method("get_point").invoke();
                            if (q && !q.isNull())
                                to = [q.field("x").value, q.field("y").value, q.field("z").value];
                        }
                        if (!to) {
                            const f = rightHandTransform.method("get_forward").invoke();
                            to = [from[0] + f.field("x").value * 10, from[1] + f.field("y").value * 10,
                                from[2] + f.field("z").value * 10];
                        }
                        snowballThrow(from, snowballAimVelocity(from, to, snowball.power));
                    }
                    catch (e) {
                        errOnce("snowball gun", e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Snowballs Info",
                isTogglable: false,
                toolTip: "Says whether the game's snowball in each hand, its growing size, its maker and its projectile pool were found. That line names what a snowball mod is missing.",
                method: () => {
                    const msg = snowballsInfo();
                    console.log("[Lilbobs] snowballs info: " + msg);
                    sendNotification(msg, false, 10);
                },
            }),
            new ButtonInfo({
                buttonText: "Snowballs Everywhere",
                isTogglable: true,
                toolTip: "The game's own snowball is held in your hand while you grab - its own SetSnowballActiveLocal, the call the winter map makes - and the game throws it when you let go.",
                enableMethod: () => {
                    snowballFun.on = true;
                    snowball.said = "";
                    sendNotification("Snowballs Everywhere on", false, 4);
                },
                disableMethod: () => {
                    snowballFun.on = false;
                    sendNotification("Snowballs Everywhere off");
                },
                method: () => {
                    snowballFunTick();
                },
            }),
            new ButtonInfo({
                buttonText: "Big Snowballs",
                isTogglable: true,
                toolTip: "The growing snowball is at the largest size the build has - its own size level - and one thrown by a snowball mod is four times the size.",
                enableMethod: () => {
                    snowballFun.big = true;
                    for (const left of [true, false]) {
                        const t = snowballOnHand(left);
                        if (t && snowballIsGrowing(t))
                            snowballSize(t, true);
                    }
                    sendNotification("Big Snowballs on", false, 4);
                },
                disableMethod: () => {
                    snowballFun.big = false;
                    for (const left of [true, false]) {
                        const t = snowballOnHand(left);
                        if (t && snowballIsGrowing(t))
                            snowballSize(t, false);
                    }
                    sendNotification("Big Snowballs off");
                },
                method: () => {
                    snowballFunTick();
                },
            }),
            new ButtonInfo({
                buttonText: "Hoverboard Spam",
                isTogglable: true,
                toolTip: "Spams hoverboard spawns, filling the lobby.",
                method: () => {
                    if (time > tagAllDelay) {
                        tagAllDelay = time + 0.3;
                        try {
                            FreeHoverboardManager.method("SendDropBoardRPC").invoke(posOf(LocalRig), identityQuaternion, zeroVector, zeroVector, bgColor);
                        }
                        catch (e) {
                            console.log("[Lilbobs] Hoverboard Spam: " + e);
                        }
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Bracelet Spam",
                isTogglable: true,
                toolTip: "Spams bracelet sounds for everyone while holding trigger.",
                method: () => {
                    if ((rightTrigger || leftTrigger) && time > tagAllDelay) {
                        tagAllDelay = time + 0.1;
                        const bIds = [1, 2, 3, 4, 5];
                        // relayed by the server, so the whole room plays it
                        broadcastTap(bIds[frameCount % bIds.length]);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Lock Room",
                isTogglable: false,
                toolTip: "Sets the Photon room to closed so nobody new can join (master only).",
                method: () => {
                    try {
                        const room = PhotonNetwork.method("get_CurrentRoom")?.invoke();
                        if (room) {
                            room.method("set_IsOpen")?.invoke(false);
                            room.method("set_IsVisible")?.invoke(false);
                        }
                        console.log("[Lilbobs] Room locked.");
                    }
                    catch (e) {
                        console.log("[Lilbobs] Lock Room: " + e);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Unlock Room",
                isTogglable: false,
                toolTip: "Re-opens the room.",
                method: () => {
                    try {
                        const room = PhotonNetwork.method("get_CurrentRoom")?.invoke();
                        if (room) {
                            room.method("set_IsOpen")?.invoke(true);
                            room.method("set_IsVisible")?.invoke(true);
                        }
                        console.log("[Lilbobs] Room unlocked.");
                    }
                    catch (e) {
                        console.log("[Lilbobs] Unlock Room: " + e);
                    }
                },
            }),
        ];
        // =========================================================================
        // ESP - wallhacks / visual info
        // =========================================================================
        let boneEspLines = [];
        // Every renderer that reads a remote rig or a hand goes through this.
        // A rig or a hand that a lobby change left behind returns null, so the
        // mod does nothing this frame instead of calling into freed memory.
        function pos3(obj) {
            if (!liveUnity(obj))
                return null;
            try {
                const tr = getTransform(obj);
                if (!tr)
                    return null;
                const p = boundMethod(tr, "get_position", 0).invoke();
                const x = Number(p.field("x").value), y = Number(p.field("y").value), z = Number(p.field("z").value);
                if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
                    return null;
                // a position in non-finite or impossible territory breaks a
                // renderer as well as the game it is drawn into
                if (Math.abs(x) > 1e5 || Math.abs(y) > 1e5 || Math.abs(z) > 1e5)
                    return null;
                return [x, y, z];
            }
            catch (_) {
                return null;
            }
        }
        function liveLine(lr) {
            return liveUnity(lr);
        }
        let tracerLines = [];
        // the infection views: a box and a line per player, told apart by whether
        // that player is on the game mode's infection list
        let infBoxLines = [], infTracerLines = [], infRigCache = [], infFrameCount = 0;
        let nameTagObjects = [];
        let espFrameCount = 0;
        let espRigCache = [];
        let chamsFrameCount = 0;
        let nameTagFrameCount = 0, nameTagCount = -1;
        let chamsRigs = [];
        // Apply the through-wall shader to every remote rig and remember who was
        // touched, so the disable path can put the normal shader back.
        function chamsApply() {
            const all = allRigList();
            // rigs that left are dropped: this list was only ever appended to, so
            // a long session held a wrapper for every player it had ever seen
            if (chamsRigs.length > 12)
                chamsRigs = chamsRigs.filter((r) => liveUnity(r));
            for (let i = 0; i < all.length; i++) {
                const rig = all.get(i);
                // a rig that left the room between the scan and here is skipped:
                // reading its renderers is what a lobby change used to kill the
                // app on
                if (!liveUnity(rig) || playerIsLocal(rig))
                    continue;
                let known = false;
                for (const r of chamsRigs)
                    if (r.handle.equals(rig.handle)) {
                        known = true;
                        break;
                    }
                if (known)
                    continue;
                chamsRigs.push(rig);
                try {
                    const renderers = boundGeneric(rig, "GetComponentsInChildren", 0, MeshRenderer).invoke();
                    for (let r = 0; r < renderers.length; r++) {
                        const mat = renderers.get(r).method("get_material").invoke();
                        try { mat.method("set_shader").invoke(TextShader); } catch (_) { }
                    }
                }
                catch (_) { }
            }
        }
        // Rebuild the name tags: 20 labels at most, and it picks up players who
        // joined after the toggle. The host stays opaque so the renderer that
        // TextMesh drives is never disabled, unlike the alpha-0 version.
        function refreshNameTags() {
            for (const entry of nameTagObjects)
                try {
                    Destroy(entry.host);
                }
                catch (_) { }
            nameTagObjects = [];
            const all = allRigList();
            for (let i = 0; i < all.length; i++) {
                const rig = all.get(i);
                if (playerIsLocal(rig) || !liveUnity(rig))
                    continue;
                const host = createObject(zeroVector, identityQuaternion, oneVector, 3, [1, 1, 1, 1]);
                const label = addComponent(host, TextMesh);
                if (!label)
                    continue;
                const name = rig.method("get_Creator")?.invoke()?.method("get_NickName")?.invoke()?.toString() ?? "Player";
                label.method("set_text")?.invoke(Il2Cpp.string(name));
                label.method("set_characterSize")?.invoke(0.07);
                label.method("set_color")?.invoke(uiColor("Text"));
                const mr = getComponent(host, MeshRenderer);
                if (mr) {
                    mr.method("set_enabled").invoke(true);
                    try { mr.method("get_material").invoke().method("set_shader").invoke(TextShader); } catch (_) { }
                }
                nameTagObjects.push({ host, rig });
            }
            nameTagCount = nameTagObjects.length;
        }
        const ESP = [
            new ButtonInfo({
                buttonText: "Tracers",
                isTogglable: true,
                toolTip: "Draws a line from your left hand to every other player.",
                enableMethod: () => {
                    for (let i = 0; i < 20; i++) {
                        const host = createObject(zeroVector, identityQuaternion, oneVector, 3, [0, 0, 0, 0]);
                        const lr = addComponent(host, LineRenderer);
                        const mat = lr.method("get_material").invoke();
                        try { mat.method("set_shader").invoke(TextShader); } catch (_) { }
                        lr.method("set_startColor").invoke(uiColor("Accent"));
                        lr.method("set_endColor").invoke(uiColor("Accent"));
                        lr.method("set_startWidth").invoke(0.03);
                        lr.method("set_endWidth").invoke(0.03);
                        lr.method("set_numCapVertices").invoke(4);
                        lr.method("set_positionCount").invoke(2);
                        lr.method("set_useWorldSpace").invoke(true);
                        lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                        lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                        tracerLines.push(lr);
                    }
                },
                method: () => {
                    // The whole scene is not walked every frame. FindObjectsOfType
                    // over VRRig is a full scene scan, and four ESP mods doing it on
                    // four different frame counters meant a scan every frame while
                    // any of them was on, which is what made the menu stutter and
                    // the frame time climb. allRigList() already serves a shared
                    // list refreshed on its own 150 ms timer, so every visual mod
                    // reads that one scan instead of making its own.
                    if (espFrameCount++ % 3 !== 0)
                        return;
                    const all = allRigList();
                    if (!all) {
                        espRigCache = [];
                        return;
                    }
                    espRigCache = [];
                    for (let i = 0; i < all.length; i++) {
                        const rig = all.get(i);
                        if (!playerIsLocal(rig))
                            espRigCache.push(rig);
                    }
                    const hp = pos3(leftHandTransform);
                    for (const lr of tracerLines) {
                        if (!liveLine(lr))
                            continue;
                        try {
                            lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                            lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                        }
                        catch (_) { }
                    }
                    if (!hp)
                        return;
                    const count = Math.min(espRigCache.length, tracerLines.length);
                    for (let i = 0; i < count; i++) {
                        const pos = pos3(espRigCache[i]);
                        if (!pos || !liveLine(tracerLines[i]))
                            continue;
                        try {
                            tracerLines[i].method("SetPosition").invoke(0, hp);
                            tracerLines[i].method("SetPosition").invoke(1, pos);
                        }
                        catch (_) { }
                    }
                },
                disableMethod: () => {
                    for (const lr of tracerLines)
                        try {
                            Destroy(lr.method("get_gameObject").invoke());
                        }
                        catch (_) { }
                    tracerLines = [];
                    espRigCache = [];
                    espFrameCount = 0;
                },
            }),
            new ButtonInfo({
                buttonText: "Infection ESP",
                isTogglable: true,
                toolTip: "A red box round the tagged players and a green one round the rest, so you can see who is it.",
                enableMethod: () => {
                    for (let i = 0; i < 20; i++) {
                        const lines = [];
                        for (let e = 0; e < 4; e++) {
                            const host = createObject(zeroVector, identityQuaternion, oneVector, 3, [0, 0, 0, 0]);
                            const lr = addComponent(host, LineRenderer);
                            const mat = lr.method("get_material").invoke();
                            try { mat.method("set_shader").invoke(TextShader); } catch (_) { }
                            lr.method("set_startColor").invoke([1, 0.3, 0.3, 1]);
                            lr.method("set_endColor").invoke([1, 0.3, 0.3, 1]);
                            lr.method("set_startWidth").invoke(0.04);
                            lr.method("set_endWidth").invoke(0.04);
                            lr.method("set_positionCount").invoke(2);
                            lr.method("set_useWorldSpace").invoke(true);
                            lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                            lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                            lines.push(lr);
                        }
                        infBoxLines.push(lines);
                    }
                },
                method: () => {
                    if (infFrameCount++ % 3 !== 0)
                        return;
                    // the shared rig list, not a scene scan per mod per frame
                    const all = allRigList();
                    infRigCache = [];
                    if (all)
                        for (let i = 0; i < all.length; i++) {
                            const rig = all.get(i);
                            if (!playerIsLocal(rig))
                                infRigCache.push(rig);
                        }
                    // the ESP rig cache is kept alongside this one, or this mod
                    // drew from whatever player list the other ESP mods last left
                    espRigCache = infRigCache;
                    for (const lines of infBoxLines)
                        for (const lr of lines)
                            try {
                                lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                                lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                            }
                            catch (_) { }
                    const count = Math.min(espRigCache.length, infBoxLines.length);
                    const hw = 0.35, hh = 0.75;
                    for (let i = 0; i < count; i++) {
                        const rig = infRigCache[i];
                        const pos = pos3(rig);
                        if (!pos)
                            continue;
                        const x = pos[0], y = pos[1], z = pos[2];
                        const lines = infBoxLines[i];
                        // red for tagged, green for the rest
                        const c = rigIsTagged(rig) ? [1, 0.25, 0.3, 1] : [0.3, 1, 0.45, 1];
                        try {
                            for (const lr of lines) {
                                lr.method("set_startColor").invoke(c);
                                lr.method("set_endColor").invoke(c);
                            }
                            lines[0].method("SetPosition").invoke(0, [x - hw, y + hh, z]);
                            lines[0].method("SetPosition").invoke(1, [x + hw, y + hh, z]);
                            lines[1].method("SetPosition").invoke(0, [x - hw, y - hh, z]);
                            lines[1].method("SetPosition").invoke(1, [x + hw, y - hh, z]);
                            lines[2].method("SetPosition").invoke(0, [x - hw, y - hh, z]);
                            lines[2].method("SetPosition").invoke(1, [x - hw, y + hh, z]);
                            lines[3].method("SetPosition").invoke(0, [x + hw, y - hh, z]);
                            lines[3].method("SetPosition").invoke(1, [x + hw, y + hh, z]);
                        }
                        catch (_) { }
                    }
                },
                disableMethod: () => {
                    for (const lines of infBoxLines)
                        for (const lr of lines)
                            try {
                                Destroy(lr.method("get_gameObject").invoke());
                            }
                            catch (_) { }
                    infBoxLines = [];
                    infRigCache = [];
                    infFrameCount = 0;
                },
            }),
            new ButtonInfo({
                buttonText: "Infection Tracers",
                isTogglable: true,
                toolTip: "Lines from your left hand to every tagged player.",
                enableMethod: () => {
                    for (let i = 0; i < 20; i++) {
                        const host = createObject(zeroVector, identityQuaternion, oneVector, 3, [0, 0, 0, 0]);
                        const lr = addComponent(host, LineRenderer);
                        const mat = lr.method("get_material").invoke();
                        try { mat.method("set_shader").invoke(TextShader); } catch (_) { }
                        lr.method("set_startColor").invoke([1, 0.25, 0.3, 1]);
                        lr.method("set_endColor").invoke([1, 0.25, 0.3, 1]);
                        lr.method("set_startWidth").invoke(0.03);
                        lr.method("set_endWidth").invoke(0.03);
                        lr.method("set_positionCount").invoke(2);
                        lr.method("set_useWorldSpace").invoke(true);
                        lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                        lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                        infTracerLines.push(lr);
                    }
                },
                method: () => {
                    // the counter is advanced here, never left still: this mod
                    // tested infFrameCount without incrementing it, so it ran
                    // every frame and, sharing that counter with Infection ESP,
                    // kept resetting it - the two of them starved each other and
                    // both flickered
                    if (infFrameCount++ % 3 !== 0)
                        return;
                    const all = allRigList();
                    infRigCache = [];
                    if (all)
                        for (let i = 0; i < all.length; i++) {
                            const rig = all.get(i);
                            if (!playerIsLocal(rig) && rigIsTagged(rig))
                                infRigCache.push(rig);
                        }
                    const hp = pos3(leftHandTransform);
                    for (const lr of infTracerLines) {
                        if (!liveLine(lr))
                            continue;
                        try {
                            lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                            lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                        }
                        catch (_) { }
                    }
                    if (!hp)
                        return;
                    const count = Math.min(infRigCache.length, infTracerLines.length);
                    for (let i = 0; i < count; i++) {
                        const pos = pos3(infRigCache[i]);
                        if (!pos || !liveLine(infTracerLines[i]))
                            continue;
                        try {
                            infTracerLines[i].method("SetPosition").invoke(0, hp);
                            infTracerLines[i].method("SetPosition").invoke(1, pos);
                        }
                        catch (_) { }
                    }
                },
                disableMethod: () => {
                    for (const lr of infTracerLines)
                        try {
                            Destroy(lr.method("get_gameObject").invoke());
                        }
                        catch (_) { }
                    infTracerLines = [];
                    infRigCache = [];
                    infFrameCount = 0;
                },
            }),
            new ButtonInfo({
                buttonText: "Box ESP",
                isTogglable: true,
                toolTip: "Draws a coloured box around every player, visible through walls.",
                enableMethod: () => {
                    for (let i = 0; i < 20; i++) {
                        const lines = [];
                        // 4 lines for a simple bounding box (8 corners -> 12 edges, simplified to 4 for performance)
                        for (let e = 0; e < 4; e++) {
                            const host = createObject(zeroVector, identityQuaternion, oneVector, 3, [0, 0, 0, 0]);
                            const lr = addComponent(host, LineRenderer);
                            const mat = lr.method("get_material").invoke();
                            try { mat.method("set_shader").invoke(TextShader); } catch (_) { }
                            lr.method("set_startColor").invoke(uiColor("Accent"));
                            lr.method("set_endColor").invoke(uiColor("Accent"));
                            lr.method("set_startWidth").invoke(0.04);
                            lr.method("set_endWidth").invoke(0.04);
                            lr.method("set_positionCount").invoke(2);
                            lr.method("set_useWorldSpace").invoke(true);
                            lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                            lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                            lines.push(lr);
                        }
                        boneEspLines.push(lines);
                    }
                },
                method: () => {
                    if (espFrameCount++ % 3 !== 0)
                        return;
                    const all = allRigList();
                    espRigCache = [];
                    if (all)
                        for (let i = 0; i < all.length; i++) {
                            const rig = all.get(i);
                            if (!playerIsLocal(rig))
                                espRigCache.push(rig);
                        }
                    // Park all
                    for (const lines of boneEspLines)
                        for (const lr of lines)
                            try {
                                lr.method("SetPosition").invoke(0, [0, -9999, 0]);
                                lr.method("SetPosition").invoke(1, [0, -9999, 0.001]);
                            }
                            catch (_) { }
                    const count = Math.min(espRigCache.length, boneEspLines.length);
                    const hw = 0.35, hh = 0.75; // half-width and half-height of the box
                    for (let i = 0; i < count; i++) {
                        const pos = pos3(espRigCache[i]);
                        if (!pos)
                            continue;
                        const x = pos[0], y = pos[1], z = pos[2];
                        const lines = boneEspLines[i];
                        // top, bottom, left, right edges
                        try {
                            lines[0].method("SetPosition").invoke(0, [x - hw, y + hh, z]);
                            lines[0].method("SetPosition").invoke(1, [x + hw, y + hh, z]);
                            lines[1].method("SetPosition").invoke(0, [x - hw, y - hh, z]);
                            lines[1].method("SetPosition").invoke(1, [x + hw, y - hh, z]);
                            lines[2].method("SetPosition").invoke(0, [x - hw, y - hh, z]);
                            lines[2].method("SetPosition").invoke(1, [x - hw, y + hh, z]);
                            lines[3].method("SetPosition").invoke(0, [x + hw, y - hh, z]);
                            lines[3].method("SetPosition").invoke(1, [x + hw, y + hh, z]);
                        }
                        catch (_) { }
                    }
                },
                disableMethod: () => {
                    for (const lines of boneEspLines)
                        for (const lr of lines)
                            try {
                                Destroy(lr.method("get_gameObject").invoke());
                            }
                            catch (_) { }
                    boneEspLines = [];
                },
            }),
            new ButtonInfo({
                buttonText: "Chams",
                isTogglable: true,
                toolTip: "Renders all other players in their own colour through walls.",
                enableMethod: () => {
                    chamsFrameCount = 0;
                    chamsRigs = [];
                    try {
                        chamsApply();
                    }
                    catch (e) {
                        console.log("[Lilbobs] Chams: " + e);
                    }
                },
                // re-run the sweep so players who join later get the shader too
                method: () => {
                    if (chamsFrameCount++ % 45 !== 0)
                        return;
                    try {
                        chamsApply();
                    }
                    catch (e) { }
                },
                disableMethod: () => {
                    try {
                        const all = allRigList();
                        for (let i = 0; i < all.length; i++) {
                            const rig = all.get(i);
                            if (playerIsLocal(rig))
                                continue;
                            const renderers = boundGeneric(rig, "GetComponentsInChildren", 0, MeshRenderer).invoke();
                            for (let r = 0; r < renderers.length; r++) {
                                const rend = renderers.get(r);
                                const mat = rend.method("get_material").invoke();
                                mat.method("set_shader").invoke(Shader.method("Find").invoke(Il2Cpp.string("GorillaTag/UberShader")));
                            }
                        }
                    }
                    catch (e) { }
                    chamsRigs = [];
                },
            }),
            new ButtonInfo({
                buttonText: "NameTag ESP",
                isTogglable: true,
                toolTip: "Shows player names above their heads, visible through walls.",
                enableMethod: () => {
                    nameTagFrameCount = 0;
                    try {
                        refreshNameTags();
                    }
                    catch (e) {
                        console.log("[Lilbobs] NameTag ESP enable: " + e);
                    }
                },
                method: () => {
                    // rebuilt only when the players change: tearing down and
                    // remaking twenty labels and their objects every ninety
                    // frames was a hitch every second and a half
                    if (nameTagFrameCount++ % 30 === 0) {
                        let count = -1;
                        try {
                            count = allRigList().length;
                        }
                        catch (_) { }
                        if (count !== nameTagCount) {
                            nameTagCount = count;
                            try {
                                refreshNameTags();
                            }
                            catch (_) { }
                        }
                    }                    // A player leaving destroys their rig, and the list is only
                    // rebuilt every 90 frames: drop tags whose rig is gone first,
                    // so no frame reads a freed transform.
                    nameTagObjects = nameTagObjects.filter((entry) => {
                        try {
                            if (!entry.rig || entry.rig.handle.isNull())
                                throw new Error("rig gone");
                            const pos = posOf(entry.rig);
                            getTransform(entry.host).method("set_position").invoke([pos.field("x").value, pos.field("y").value + 0.5, pos.field("z").value]);
                            return true;
                        }
                        catch (_) {
                            try {
                                Destroy(entry.host);
                            }
                            catch (_) { }
                            return false;
                        }
                    });
                },
                disableMethod: () => {
                    for (const entry of nameTagObjects)
                        try {
                            Destroy(entry.host);
                        }
                        catch (_) { }
                    nameTagObjects = [];
                },
            }),
        ];
        // =========================================================================
        // SOUND - server-sided soundboard, scanned out of the Downloads folder
        // =========================================================================
        // Every container the phone can decode is listed: Unity's AudioType per
        // extension, and when one fails the next type for that extension is tried,
        // so an m4a that is really an mp3 still plays. Server-sided means the
        // clip is handed to the Photon Voice recorder, which the server relays,
        // so everyone in the room hears it. Off, it plays locally only.
        // The game's own files folder needs no storage permission, so it is walked
        // first; Download is only readable when this build holds all-files access.
        const SOUND_ROOTS = [
            { dir: "/sdcard/Android/data/com.AnotherAxiom.GorillaTag/files/Music", max: 3 },
            { dir: "/storage/emulated/0/Android/data/com.AnotherAxiom.GorillaTag/files/Music", max: 3 },
            { dir: "/sdcard/Android/data/com.AnotherAxiom.GorillaTag/files/il2cpp/soundboard", max: 2 },
            { dir: "/sdcard/Android/data/com.AnotherAxiom.GorillaTag/files", max: 3 },
            { dir: "/sdcard/Download", max: 3 },
            { dir: "/sdcard/Downloads", max: 3 },
            { dir: "/storage/emulated/0/Download", max: 3 },
            { dir: "/storage/emulated/0/Downloads", max: 3 },
            { dir: "/storage/emulated/0/Music", max: 2 },
            { dir: "/sdcard/Music", max: 2 },
            { dir: "/sdcard", max: 2 },
            { dir: "/storage/emulated/0", max: 2 },
        ];
        // Created at load so there is somewhere to drop music on a fresh install.
        // files/il2cpp/soundboard is the folder the menu already reads from.
        const SOUND_MKDIRS = [
            "/sdcard/Android/data/com.AnotherAxiom.GorillaTag/files/il2cpp/soundboard",
            "/sdcard/Android/data/com.AnotherAxiom.GorillaTag/files/Music",
            "/storage/emulated/0/Android/data/com.AnotherAxiom.GorillaTag/files/Music",
        ];
        // Folders that hold no music and would eat the walk.
        const SOUND_SKIP = new Set(["Android", "DCIM", "Pictures", ".thumbnails", "Movies", "Alarms", "Ringtones", "Notifications"]);
        // MPEG 13, OGGVORBIS 14, WAV 20, AIFF 2, ACC 1, XM 21, IT 10, MOD 12, S3M 17, VAG 23
        const SOUND_TYPES = {
            mp3: [13, 20, 14], ogg: [14, 20, 13], oga: [14, 20, 13], wav: [20, 14, 13],
            aif: [2, 20, 14], aiff: [2, 20, 14], m4a: [1, 13, 20], aac: [1, 13, 20],
            mp4: [1, 13, 20], m4b: [1, 13, 20], xm: [21, 12, 13], it: [10, 12, 13],
            mod: [12, 13, 20], s3m: [17, 12, 13], vag: [23, 20, 14],
        };
        const SOUND_PAGE_SIZE = 18;
        const soundboard = {
            files: [], page: 0, volume: 1.0, server: true, status: "not scanned", error: "", root: "", loop: false,
            request: null, types: [], name: "", path: "", method: null, lastError: "", size: 0, plainUrl: false,
            clip: null, audio: null, recorder: null, recorderOrig: null, transmitOrig: undefined, until: 0,
            lastType: 13, recWarned: false, track: null, trackClip: null,
            voiceClip: null, voiceClipKey: "", voiceDetectOrig: undefined, voiceThresholdOrig: undefined,
        };
        let soundboardTrackSerial = 0;
        // ---- folder walking --------------------------------------------------
        // libc first: opendir/readdir need neither the Java bridge nor System.IO,
        // so the walk works whatever this build strips.
        const soundboardLibc = { opendir: null, readdir: null, closedir: null, checked: false };
        function soundboardExport(name) {
            try {
                if (typeof Module.findGlobalExportByName === "function")
                    return Module.findGlobalExportByName(name);
            }
            catch (_) { }
            try {
                if (typeof Module.findExportByName === "function")
                    return Module.findExportByName(null, name);
            }
            catch (_) { }
            return null;
        }
        function soundboardLibcReady() {
            if (soundboardLibc.checked)
                return soundboardLibc.opendir != null;
            soundboardLibc.checked = true;
            try {
                const op = soundboardExport("opendir");
                const rd = soundboardExport("readdir");
                const cl = soundboardExport("closedir");
                if (op && rd) {
                    soundboardLibc.opendir = new NativeFunction(op, "pointer", ["pointer"]);
                    soundboardLibc.readdir = new NativeFunction(rd, "pointer", ["pointer"]);
                    soundboardLibc.closedir = cl ? new NativeFunction(cl, "int", ["pointer"]) : null;
                }
            }
            catch (e) {
                console.log("[soundboard] libc: " + e);
            }
            return soundboardLibc.opendir != null;
        }
        function soundboardListDir(dir) {
            if (!soundboardLibcReady())
                return null;
            const handle = soundboardLibc.opendir(Memory.allocUtf8String(dir));
            if (handle.isNull())
                return null;
            const files = [], subs = [];
            try {
                for (let i = 0; i < 4000; i++) {
                    const ent = soundboardLibc.readdir(handle);
                    if (ent.isNull())
                        break;
                    const type = ent.add(18).readU8();
                    const name = ent.add(19).readUtf8String() ?? "";
                    if (!name || name === "." || name === "..")
                        continue;
                    const full = dir + "/" + name;
                    if (type === 4) {
                        subs.push(full);
                    }
                    else if (type === 8) {
                        files.push(full);
                    }
                    else {
                        // d_type unknown on some filesystems: a folder is one
                        // that opendir accepts
                        const probe = soundboardLibc.opendir(Memory.allocUtf8String(full));
                        if (probe.isNull()) {
                            files.push(full);
                        }
                        else {
                            subs.push(full);
                            if (soundboardLibc.closedir)
                                soundboardLibc.closedir(probe);
                        }
                    }
                }
            }
            finally {
                if (soundboardLibc.closedir)
                    soundboardLibc.closedir(handle);
            }
            return { files, subs };
        }
        // System.IO, then java.io, for a folder libc refused.
        function soundboardOtherListDir(dir) {
            const files = [], subs = [];
            try {
                const Dir = Il2Cpp.corlib.class("System.IO.Directory");
                const f = Dir.method("GetFiles", 2).invoke(Il2Cpp.string(dir), Il2Cpp.string("*"));
                for (let i = 0; i < f.length; i++)
                    files.push(String(f.get(i).toString()));
                const d = Dir.method("GetDirectories", 1).invoke(Il2Cpp.string(dir));
                for (let i = 0; i < d.length; i++)
                    subs.push(String(d.get(i).toString()));
                if (files.length || subs.length)
                    return { files, subs };
            }
            catch (e) {
                soundboard.error = "System.IO " + dir + ": " + e;
            }
            try {
                Java.perform(() => {
                    const JFile = Java.use("java.io.File");
                    const root = JFile.$new(dir);
                    if (!root.exists())
                        return;
                    const list = root.listFiles();
                    if (list == null)
                        return;
                    for (let i = 0; i < list.length; i++) {
                        const entry = list[i];
                        if (entry.isDirectory())
                            subs.push(entry.getAbsolutePath());
                        else
                            files.push(entry.getAbsolutePath());
                    }
                });
            }
            catch (e) {
                soundboard.error = "java.io " + dir + ": " + e;
            }
            return files.length || subs.length ? { files, subs } : null;
        }
        // Walk a folder and keep only the audio it holds, so the cap counts
        // songs rather than every file on the phone.
        function soundboardCollect(dir, depth, max, out) {
            if (depth > max || out.length > 400)
                return out;
            let listing = null;
            try {
                listing = soundboardListDir(dir);
            }
            catch (e) {
                soundboard.error = "list " + dir + ": " + e;
            }
            if (!listing)
                listing = soundboardOtherListDir(dir);
            if (!listing)
                return out;
            for (const p of listing.files) {
                const dot = p.lastIndexOf(".");
                const ext = dot < 0 ? "" : p.slice(dot + 1).toLowerCase();
                if (!SOUND_TYPES[ext] || out.includes(p))
                    continue;
                out.push(p);
            }
            for (const s of listing.subs) {
                if (SOUND_SKIP.has(s.slice(s.lastIndexOf("/") + 1)))
                    continue;
                soundboardCollect(s, depth + 1, max, out);
            }
            return out;
        }
        // The app's own files folder, straight from Unity, so the path is right
        // whatever the package name is.
        let soundboardBaseDir = null;
        function soundboardBase() {
            if (soundboardBaseDir !== null)
                return soundboardBaseDir;
            soundboardBaseDir = "";
            try {
                const App = cls(UnityEngineCore, "UnityEngine.Application");
                if (App) {
                    const p = App.method("get_persistentDataPath").invoke();
                    if (p && !p.isNull())
                        soundboardBaseDir = String(p.content);
                }
            }
            catch (_) { }
            if (!soundboardBaseDir)
                soundboardBaseDir = "/storage/emulated/0/Android/data/com.AnotherAxiom.GorillaTag/files";
            return soundboardBaseDir;
        }
        function soundboardMusicDir() {
            return soundboardBase() + "/Music";
        }
        // Create the folder music goes in, so it exists on a fresh install.
        function soundboardEnsureDirs() {
            const mk = soundboardExport("mkdir");
            if (!mk)
                return 0;
            const dirs = [soundboardMusicDir(), ...SOUND_MKDIRS];
            let made = 0;
            for (const dir of dirs) {
                try {
                    const fn = new NativeFunction(mk, "int", ["pointer", "int"]);
                    if (fn(Memory.allocUtf8String(dir), 0o771) === 0)
                        made++;
                }
                catch (e) {
                    soundboard.error = "mkdir " + dir + ": " + e;
                }
            }
            return made;
        }
        function soundboardScan() {
            const paths = [];
            soundboard.error = "";
            soundboard.root = "";
            soundboardEnsureDirs();
            const roots = [
                { dir: soundboardMusicDir(), max: 3 },
                { dir: soundboardBase(), max: 3 },
                { dir: soundboardBase() + "/il2cpp/soundboard", max: 2 },
                ...SOUND_ROOTS,
            ];
            for (const root of roots) {
                const before = paths.length;
                soundboardCollect(root.dir, 0, root.max, paths);
                if (paths.length > before && !soundboard.root)
                    soundboard.root = root.dir;
            }
            const files = [];
            for (const p of paths) {
                const dot = p.lastIndexOf(".");
                const ext = dot < 0 ? "" : p.slice(dot + 1).toLowerCase();
                if (!SOUND_TYPES[ext])
                    continue;
                files.push({ path: p, name: p.slice(p.lastIndexOf("/") + 1), ext });
            }
            files.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
            soundboard.files = files;
            soundboard.page = 0;
            soundboard.status = files.length + " files" + (files.length ? " from " + soundboard.root : "");
            console.log("[soundboard] " + files.length + " audio files found" + (files.length ? " in " + soundboard.root : ""));
            if (files.length)
                console.log("[soundboard] first: " + files[0].path);
            else if (soundboard.error)
                console.log("[soundboard] " + soundboard.error);
            else
                console.log("[soundboard] nothing readable in " + soundboardMusicDir());
            return files.length;
        }
        // Class lookup with three passes, because a stripped build can move a
        // type or drop it: exact name in every image first, then a scan by full
        // name (which also catches a type kept under another assembly). Results
        // are cached, misses included, since these are asked for on every play.
        const soundboardClasses = new Map();
        function soundboardFindClass(name) {
            if (soundboardClasses.has(name))
                return soundboardClasses.get(name);
            let found = null;
            for (const asm of Il2Cpp.domain.assemblies) {
                try {
                    const c = asm.image.tryClass(name);
                    if (c) {
                        found = c;
                        break;
                    }
                }
                catch (_) { }
            }
            if (!found)
                for (const asm of Il2Cpp.domain.assemblies) {
                    try {
                        for (const k of asm.image.classes) {
                            if (k.fullName === name || k.name === name) {
                                found = k;
                                break;
                            }
                        }
                    }
                    catch (_) { }
                    if (found)
                        break;
                }
            soundboardClasses.set(name, found);
            if (!found)
                console.log("[soundboard] class not in this build: " + name);
            return found;
        }
        // Take the string overload: the class also has (Uri, AudioType), and
        // handing it a string is what makes the call throw. Some builds only keep
        // the three-argument form, which also takes streamAudio, so that one is
        // tried as well.
        function soundboardGetAudioClip(uwrm) {
            if (soundboard.method)
                return soundboard.method;
            const tries = [
                () => uwrm.method("GetAudioClip", 2).overload("System.String", "UnityEngine.AudioType"),
                () => uwrm.method("GetAudioClip", 2),
                () => uwrm.method("GetAudioClip", 3).overload("System.String", "UnityEngine.AudioType", "System.Boolean"),
                () => uwrm.method("GetAudioClip", 3),
            ];
            for (let i = 0; i < tries.length; i++) {
                try {
                    const m = tries[i]();
                    if (m) {
                        soundboard.method = m;
                        return m;
                    }
                }
                catch (e) {
                    if (i === tries.length - 1) {
                        console.log("[soundboard] GetAudioClip: " + e);
                        soundboard.lastError = "GetAudioClip: " + e;
                    }
                }
            }
            soundboard.method = null;
            return null;
        }
        // The AudioType as the runtime enum member, so the value matches this build.
        const SOUND_TYPE_NAMES = {
            1: "ACC", 2: "AIFF", 10: "IT", 12: "MOD", 13: "MPEG", 14: "OGGVORBIS",
            17: "S3M", 20: "WAV", 21: "XM", 22: "XMA", 23: "VAG", 24: "AUDIOQUEUE",
        };
        // Unity's AudioType numbers are fixed by its serialisation ABI, so the
        // number is passed through as is. Reading the enum member off the class
        // was the risky part: those members are literals, a literal has no
        // storage, and a read that came back wrong made every request fail.
        function soundboardAudioType(m, type) {
            return type;
        }
        // Every path segment is escaped, so a '#' or '?' or '%' or a space in a
        // track's name cannot cut the URL short or corrupt it.
        function soundboardFileUrl(path) {
            const abs = path.startsWith("/") ? path : "/" + path;
            return "file://" + abs.split("/").map(encodeURIComponent).join("/");
        }
        // ---- what this build can load a file with -----------------------------
        // GT is built with engine code stripping, so the web-audio classes are
        // often gone (that is the "no UnityWebRequestMultimedia" line). Each
        // route is probed once and the first that exists is used; when none
        // does, WAV files are decoded here instead of by the engine.
        const soundboardLoaders = { tried: false, kind: "", method: null, uwrm: null, req: null, dh: null, www: null };
        // A constructor, found by walking the class rather than by asking the
        // object for ".ctor": that lookup is what raised "couldn't find
        // non-static method .ctor in hierarchy of ..." on this build.
        function soundboardCtor(klass, count) {
            if (!klass)
                return null;
            try {
                for (const m of klass.methods) {
                    if (m.name === ".ctor" && m.parameterCount === count)
                        return m;
                }
            }
            catch (_) { }
            return null;
        }
        function soundboardProbe() {
            if (soundboardLoaders.tried)
                return soundboardLoaders;
            soundboardLoaders.tried = true;
            const uwrm = soundboardFindClass("UnityEngine.Networking.UnityWebRequestMultimedia");
            const m = uwrm ? soundboardGetAudioClip(uwrm) : null;
            if (m) {
                soundboardLoaders.kind = "webrequest";
                soundboardLoaders.uwrm = uwrm;
                soundboardLoaders.method = m;
            }
            else {
                soundboardLoaders.req = soundboardFindClass("UnityEngine.Networking.UnityWebRequest");
                soundboardLoaders.dh = soundboardFindClass("UnityEngine.Networking.DownloadHandlerAudioClip");
                soundboardLoaders.www = soundboardFindClass("UnityEngine.WWW");
                // a route is only chosen when its constructor can actually be
                // found: asking for it later is what raised "couldn't find
                // non-static method .ctor" and left the request dead
                if (soundboardLoaders.req && soundboardLoaders.dh && soundboardCtor(soundboardLoaders.dh, 2))
                    soundboardLoaders.kind = "handler";
                else if (soundboardLoaders.www && soundboardCtor(soundboardLoaders.www, 1))
                    soundboardLoaders.kind = "www";
                else
                    soundboardLoaders.kind = "wav";
            }
            console.log("[soundboard] loader: " + soundboardLoaders.kind +
                " (webrequest " + (uwrm ? "yes" : "no") +
                ", handler " + (soundboardLoaders.dh ? "yes" : "no") +
                ", www " + (soundboardLoaders.www ? "yes" : "no") +
                ", audioclip " + (soundboardFindClass("UnityEngine.AudioClip") ? "yes" : "no") +
                ", create " + (soundboardCanCreateClip() ? "yes" : "no") + ")");
            return soundboardLoaders;
        }
        // The WAV route needs both halves of AudioClip: creating one and filling
        // it with samples.
        function soundboardCanCreateClip() {
            const clipCls = soundboardFindClass("UnityEngine.AudioClip");
            if (!clipCls)
                return false;
            try {
                return !!clipCls.method("Create", 5) && !!clipCls.method("SetData", 2);
            }
            catch (_) {
                return false;
            }
        }
        // ---- WAV, decoded here -------------------------------------------------
        // No engine decoder needed: libc reads the bytes, the RIFF chunks are
        // parsed in JS, and the samples go into an AudioClip created at runtime.
        const wavLib = { tried: false, fopen: null, fseek: null, ftell: null, fread: null, fclose: null };
        function wavLibReady() {
            if (wavLib.tried)
                return wavLib.fopen != null;
            wavLib.tried = true;
            try {
                const fopen = soundboardExport("fopen");
                const fseek = soundboardExport("fseek");
                const ftell = soundboardExport("ftell");
                const fread = soundboardExport("fread");
                const fclose = soundboardExport("fclose");
                if (fopen && fseek && ftell && fread) {
                    wavLib.fopen = new NativeFunction(fopen, "pointer", ["pointer", "pointer"]);
                    wavLib.fseek = new NativeFunction(fseek, "int", ["pointer", "int64", "int"]);
                    wavLib.ftell = new NativeFunction(ftell, "int64", ["pointer"]);
                    wavLib.fread = new NativeFunction(fread, "pointer", ["pointer", "size_t", "size_t", "pointer"]);
                    wavLib.fclose = fclose ? new NativeFunction(fclose, "int", ["pointer"]) : null;
                }
            }
            catch (e) {
                console.log("[soundboard] wav libc: " + e);
            }
            return wavLib.fopen != null;
        }
        function wavReadBytes(path, offset, count) {
            if (!wavLibReady())
                throw new Error("no libc file read");
            const fp = wavLib.fopen(Memory.allocUtf8String(path), Memory.allocUtf8String("rb"));
            if (fp.isNull())
                throw new Error("cannot open the file");
            try {
                if (offset > 0)
                    wavLib.fseek(fp, offset, 0);
                const buf = Memory.alloc(count);
                const got = Number(wavLib.fread(buf, 1, count, fp));
                if (got <= 0)
                    throw new Error("nothing read");
                return new Uint8Array(buf.readByteArray(got));
            }
            finally {
                if (wavLib.fclose)
                    wavLib.fclose(fp);
            }
        }
        function wavHeader(bytes) {
            const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
            if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE")
                throw new Error("not a RIFF/WAVE file");
            let pos = 12, fmt = null, dataStart = -1, dataLen = 0;
            while (pos + 8 <= bytes.length) {
                const id = tag(pos);
                const size = dv.getUint32(pos + 4, true);
                const body = pos + 8;
                if (id === "fmt " && body + 16 <= bytes.length) {
                    fmt = {
                        format: dv.getUint16(body, true),
                        channels: dv.getUint16(body + 2, true),
                        rate: dv.getUint32(body + 4, true),
                        bits: dv.getUint16(body + 14, true),
                    };
                }
                else if (id === "data") {
                    dataStart = body;
                    // a streaming writer writes 0xFFFFFFFF here; the length is
                    // the rest of the file in that case
                    dataLen = size > (1 << 30) ? 0x7fffffff : size;
                }
                pos = body + size + (size & 1);
                if (fmt && dataStart >= 0)
                    break;
            }
            if (!fmt || dataStart < 0)
                throw new Error("no fmt/data chunk");
            const ch = Math.max(1, fmt.channels | 0), bits = fmt.bits | 0, rate = fmt.rate | 0;
            if (!rate)
                throw new Error("bad sample rate");
            const bytesPer = Math.max(1, bits >> 3);
            let frames = Math.floor(dataLen / (bytesPer * ch));
            // a sound is not a whole song, and this is what keeps the samples
            // (four bytes each, in the clip's own array) inside what the headset
            // will hand out
            const maxFrames = Math.min(rate * SOUND_MAX_SECONDS, Math.floor(SOUND_MAX_SAMPLES / ch));
            if (frames > maxFrames)
                frames = maxFrames;
            if (!frames)
                throw new Error("no samples");
            return { format: fmt.format, channels: ch, bits, rate, bytesPer, dataStart, frames };
        }
        // ---- loudness ---------------------------------------------------------
        // Three levels, kept apart:
        //   - the clip holds the file's own samples, and this is what the local
        //     monitor plays, at SOUND_LOCAL_GAIN and nothing else;
        //   - the microphone route lifts the track to sit above speech (a voice
        //     channel is judged on average level, not on peaks) and then scales
        //     it by the level the +/- buttons set, as it copies it;
        //   - the voice channel clip is built once, in the game's own voice
        //     format, at the same lift and the same setting.
        // Nothing is re-levelled in the clip itself. That was a whole-track read
        // and write on a button press, which is a hitch of its own, and it is
        // what made a quiet recording painful to play in your own ears.
        // What a sound played here is heard at: the file's own samples, at this
        // fixed level. It is never lifted and the +/- buttons never touch it.
        const SOUND_LOCAL_GAIN = 0.7;
        function soundboardTanh(x) {
            if (Math.tanh)
                return Math.tanh(x);
            const e = Math.exp(2 * x);
            return (e - 1) / (e + 1);
        }
        // Above 0.7 the curve bends instead of clipping, so a boosted track gets
        // louder without the hard clipping a plain multiply would give it.
        // ---- decoding a track, one block a frame ------------------------------
        // A whole file used to be read, decoded, levelled, resampled and copied
        // into the game's own array inside the game's own frame: four full copies
        // of the track alive at once, seconds of frozen game, and on a longer
        // file the app killed for the memory it asked for. It is a job now: one
        // block of samples a frame, straight into the clip's own array, and
        // nothing bigger than that block held in JS on the way.
        const SOUND_MAX_SECONDS = 90;
        // Whatever the rate, one track holds at most this many samples: at four
        // bytes a sample, this is the ceiling on what pressing a sound can ask
        // the app for. Eight million is a ninety-second stereo track, and the
        // voice clip and the mic track built from it land near another hundred
        // megabytes on top of that at the very worst - which the headset takes,
        // and the block loader spreads the decode so the frame never freezes.
        const SOUND_MAX_SAMPLES = 8000000;
        // Samples a frame. The block grows with the track, so a load is over in
        // about a second even for a long file and the per-frame cost stays at a
        // fraction of a millisecond: at most 64 blocks a pass, 16k to 64k
        // samples each. A sound of a few seconds is a handful of frames.
        const WAV_BLOCK_MIN = 1 << 14;
        const WAV_BLOCK_MAX = 1 << 16;
        const WAV_BLOCK_COUNT = 64;
        function soundBlockSize(total) {
            const want = Math.ceil((total || 0) / WAV_BLOCK_COUNT);
            return Math.max(WAV_BLOCK_MIN, Math.min(WAV_BLOCK_MAX, want || WAV_BLOCK_MIN));
        }
        const soundJob = {
            phase: "", local: false, name: "", path: "", info: null,
            clip: null, arr: null, base: null, frames: 0, channels: 1, total: 0, pos: 0, block: 0,
            peak: 0, sumSq: 0, rms: 0, gain: 1, seconds: 0, tmp: null,
            wantVoice: false, wantMono: false,
            voice: null, voiceArr: null, voiceClipRef: null, voiceRate: 0,
            mono: null, monoRate: 0, monoGain: 1,
        };
        // The mono track built while it decoded, kept past the job so the
        // microphone route - which may only be picked up frames later - does not
        // read the whole track back a second time.
        let soundPrepared = null;
        function soundJobClear() {
            soundJob.phase = "";
            soundJob.local = false;
            soundJob.name = "";
            soundJob.path = "";
            soundJob.info = null;
            soundJob.clip = null;
            soundJob.arr = null;
            soundJob.base = null;
            soundJob.voice = null;
            soundJob.voiceArr = null;
            soundJob.voiceClipRef = null;
            soundJob.mono = null;
            soundJob.frames = 0;
            soundJob.total = 0;
            soundJob.pos = 0;
            soundJob.block = 0;
            soundJob.tmp = null;
        }
        // A null pointer, not JS null: a native call that wants a pointer
        // rejects a JS null outright, and the call never happens - the clip
        // would stay on the source, and the crash this clear was here to
        // prevent comes back. Every place that clears an audio clip uses this.
        const nativeNull = (() => {
            try {
                return globalThis.ptr(0);
            }
            catch (_) {
                return null;
            }
        })();
        // One clip let go. The local source is stopped and its clip cleared
        // first when it is holding this one, so nothing plays a clip that is
        // being destroyed.
        function soundJobDrop(clip) {
            if (!clip || !liveUnity(clip))
                return;
            try {
                if (liveUnity(soundboard.audio)) {
                    const held = soundboard.audio.method("get_clip").invoke();
                    if (held && !held.isNull() && held.handle.equals(clip.handle)) {
                        soundboard.audio.method("Stop", 0).invoke();
                        soundboard.audio.method("set_clip").invoke(nativeNull);
                    }
                }
            }
            catch (_) { }
            try {
                Destroy(clip);
            }
            catch (_) { }
        }
        // Everything this script was holding for one track is let go here, and
        // this is the only place that does it. The clip is detached from the
        // local source and from the recorder before it is destroyed: a clip
        // that is still on either of them when it is destroyed - or when the
        // collector takes it back - is a native crash on the next audio
        // update, which is what killed the app on the third sound in a row.
        // Before this, a played track's clip was unpinned and left on the
        // source, so the collector was free to take it while it was playing.
        // A clip is not destroyed the moment its window ends: Photon Voice
        // streams that clip on its own thread, and destroying it under a reader
        // is a native crash with nothing catchable - which is a crash at a
        // random moment during a long sound, not at a fixed point. The window
        // that has ended is parked here and destroyed a few seconds later, once
        // nothing can still be reading it. Two windows of memory at most.
        const soundGrave = [];
        const SOUND_GRAVE_MS = 3000;
        function soundGraveBury(clip) {
            if (!clip)
                return;
            soundGrave.push({ clip, at: Date.now() + SOUND_GRAVE_MS });
        }
        function soundGraveFlush() {
            if (!soundGrave.length)
                return;
            const now = Date.now();
            // A parked clip is only destroyed once NOTHING holds it. The recorder
            // keeps the voice clip it was handed until the next window's arrives,
            // and the local source keeps the track clip until it is replaced - so
            // a handover that took longer than the park's delay would have
            // destroyed a clip still on one of them, which is the same native
            // crash the park was added to stop. Held ones wait another second.
            //
            // A source whose clip cannot be READ is treated as holding it: a
            // getter that throws - a build that renamed the property, a source
            // mid-destruction - leaves us not knowing, and "not knowing" must not
            // mean "safe to destroy". That is the same crash by another route.
            let audioClip = null, recClip = null, audioKnown = false, recKnown = false;
            try {
                if (liveUnity(soundboard.audio)) {
                    audioClip = soundboard.audio.method("get_clip").invoke();
                    audioKnown = true;
                }
            }
            catch (_) { }
            try {
                const rec = soundboard.recorder;
                if (liveUnity(rec)) {
                    recClip = rec.method("get_AudioClip").invoke();
                    recKnown = true;
                }
            }
            catch (_) { }
            const held = (clip, by) => {
                try {
                    return !!(by && !by.isNull() && by.handle && clip.handle && by.handle.equals(clip.handle));
                }
                catch (_) {
                    return false;
                }
            };
            const blocked = (clip) =>
                held(clip, audioClip) || held(clip, recClip) ||
                (!audioKnown && liveUnity(soundboard.audio)) ||
                (!recKnown && liveUnity(soundboard.recorder));
            for (let i = soundGrave.length - 1; i >= 0; i--) {
                const g = soundGrave[i];
                if (now < g.at)
                    continue;
                if (blocked(g.clip)) {
                    // still on a source or the recorder, or a source that will
                    // not say: not yet
                    g.at = now + 1000;
                    if (g.waits === undefined)
                        g.waits = 0;
                    // a clip that is still held after half a minute is a stale
                    // reference, not a live read: let it go then rather than
                    // leaking a whole window for the life of the session
                    if (++g.waits > 30) {
                        soundGrave.splice(i, 1);
                        try {
                            unhold(g.clip);
                        }
                        catch (_) { }
                    }
                    continue;
                }
                soundGrave.splice(i, 1);
                try {
                    unhold(g.clip);
                    soundJobDrop(g.clip);
                }
                catch (_) { }
            }
        }
        function soundboardRelease(deferClips) {
            const track = soundboard.trackClip;
            const voice = soundboard.voiceClip;
            soundboard.trackClip = null;
            soundboard.voiceClip = null;
            soundboard.voiceClipKey = "";
            soundboard.track = null;
            soundboard.clip = null;
            // a window of a long sound is thirty megabytes of samples once it is
            // resampled for the microphone route: it is let go here with the clip,
            // or a handover leaves the old window's samples alive beside the new
            // one's and the app is killed for memory a minute or two in
            micRoute.samples = null;
            micRoute.mono = null;
            micRoute.pos = 0;
            if (deferClips) {
                // A window boundary is not a stop: the local source and the
                // recorder are left exactly as they are, and the next window's
                // clip simply replaces what they hold. Clearing them here stopped
                // the monitor and detached a clip Photon Voice can be reading on
                // its own thread, which is the random crash during a long sound.
                for (const c of [track, voice]) {
                    if (c)
                        soundGraveBury(c);
                }
                return;
            }
            try {
                if (liveUnity(soundboard.audio)) {
                    soundboard.audio.method("Stop", 0).invoke();
                    soundboard.audio.method("set_clip").invoke(nativeNull);
                }
            }
            catch (_) { }
            try {
                const rec = soundboard.recorder;
                if (liveUnity(rec))
                    rec.method("set_AudioClip").invoke(nativeNull);
            }
            catch (_) { }
            // only now are they let go, and destroyed
            for (const c of [track, voice]) {
                if (!c)
                    continue;
                unhold(c);
                soundJobDrop(c);
            }
        }
        // A job that is stopped or replaced lets go of everything it was holding:
        // the clip goes back, since nothing plays it, and the samples it was being
        // filled from are unpinned. Called at the start of a new window too: a
        // handover happens when the window has ended, so nothing of the old one is
        // still playing, and holding it would pin a window's worth of samples per
        // minute for the length of the sound.
        //
        // handedOver: this is a window boundary, not a stop. The ended window's
        // clips are parked rather than destroyed here, because Photon Voice can
        // still be reading one on its own thread and destroying it there is a
        // native crash - a crash at a random moment, which is what a long sound
        // does now.
        function soundJobCancel(handedOver) {
            const clip = soundJob.clip;
            soundMp3Release();
            soundJobClear();
            soundboardRelease(!!handedOver);
            if (!handedOver)
                soundJobDrop(clip);
            soundPrepared = null;
        }
        // Start decoding a wav into its own clip, one block per frame. A file
        // that is not a wav answers false, so another loader still gets tried.
        function soundWavStart(path, name, local) {
            if (!path || !wavLibReady())
                return false;
            let info = null;
            try {
                // 64 KB of head, not 4: a file with a big LIST or an embedded
                // cover has its fmt/data chunks well past the first few hundred
                // bytes, and reading too little is what said "not a wav"
                info = wavHeader(wavReadBytes(path, 0, 65536));
            }
            catch (_) {
                return false;   // not a RIFF/WAVE file: another route may carry it
            }
            const clipCls = soundboardFindClass("UnityEngine.AudioClip");
            if (!clipCls || !soundboardCanCreateClip()) {
                soundboard.lastError = "this build cannot make an AudioClip";
                return false;
            }
            soundJobCancel();
            const ch = Math.max(1, info.channels);
            const size = soundboard.size > 0 ? soundboard.size : 0;
            let frames = info.frames;
            if (size > info.dataStart)
                frames = Math.min(frames, Math.floor((size - info.dataStart) / (info.bytesPer * ch)));
            frames = Math.min(frames, Math.floor(SOUND_MAX_SAMPLES / ch));
            if (frames <= 0) {
                soundboard.lastError = "no samples";
                return false;
            }
            try {
                const clip = clipCls.method("Create", 5)
                    .invoke(Il2Cpp.string(name), frames, info.channels, info.rate, false);
                if (!clip || clip.isNull())
                    throw new Error("AudioClip.Create returned null");
                const made = soundboardFloatArray(frames * info.channels);
                const job = soundJob;
                job.phase = "decode";
                job.local = !!local;
                job.name = name;
                job.path = path;
                job.info = info;
                job.clip = clip;
                job.arr = made.arr;
                job.base = made.base;
                job.frames = frames;
                job.channels = info.channels;
                job.total = frames * info.channels;
                // the block grows with the track: a short sound is a few blocks,
                // a long one is still about a second of loading
                job.block = soundBlockSize(job.total);
                job.pos = 0;
                job.peak = 0;
                job.sumSq = 0;
                job.gain = 1;
                job.seconds = frames / info.rate;
                job.wantVoice = !local && soundboard.server;
                // the microphone track is built whenever that route is on, even
                // with the server route also on: the microphone is the route the
                // +/- buttons pay out on, since its level is applied as it is
                // written, so it is the one that answers straight away
                job.wantMono = micRoute.on;
                soundboard.clip = clip;
                soundboard.status = "loading " + name;
                console.log("[soundboard] decode: " + name + " " + job.seconds.toFixed(1) + "s, " +
                    frames + " x" + info.channels + " at " + info.rate + " Hz, " +
                    Math.ceil(job.total / (job.block || WAV_BLOCK_MIN)) + " blocks");
                return true;
            }
            catch (e) {
                soundboard.lastError = "decode: " + e;
                console.log("[soundboard] decode start: " + e);
                soundJobCancel();
                return false;
            }
        }
        // ---- MP3 and the other containers the OS decodes -----------------------
        // Unity's own MPEG decoder does not answer on this build - an mp3 went to
        // the engine routes and came back as nothing - so the OS's decoder is
        // used instead: MediaExtractor hands the file's frames to MediaCodec,
        // which is the decoder every Android music app runs, and the PCM it
        // hands back is written into the clip's own float array one block a
        // frame, the way the wav loader does. This covers every container the
        // phone carries a decoder for: mp3, m4a and aac, ogg, flac.
        // The codec's own constants are inlined as the numbers the Android API
        // fixes them at (EOS 4, TRY_AGAIN -1, FORMAT_CHANGED -2, BUFFERS_CHANGED
        // -3), and the MediaFormat keys as their own strings, so nothing here
        // depends on a Java static field reading correctly.
        const soundMp3St = { ex: null, dec: null, mime: "", jbuf: null, inputDone: false, outputDone: false, made: false, pending: null, totalUs: 0 };
        // A long sound is played as a chain of windows, not as one clip: twenty
        // minutes of float PCM is over two hundred megabytes, and one clip of it
        // is the memory wall that killed the app in the crash era. A window is
        // sixty seconds - about thirty megabytes at the worst rate - decoded,
        // routed, played, and the next window picked up when it ends. Memory
        // stays at one window however long the file is.
        const SOUND_CHAIN_WINDOW_US = 60000000;
        const soundChain = { on: false, path: "", name: "", local: false,
            startUs: 0, endUs: 0, totalUs: 0, seq: 0 };
        function soundMp3Release() {
            const m = soundMp3St;
            if (!m.dec && !m.ex)
                return;
            try {
                Java.perform(() => {
                    try {
                        if (m.dec) {
                            m.dec.stop();
                            m.dec.release();
                        }
                    }
                    catch (_) { }
                    try {
                        if (m.ex)
                            m.ex.release();
                    }
                    catch (_) { }
                    // and the JS handles are let go, where this bridge has the
                    // call: Java.retain pins a Java object for the life of the
                    // script unless it is unretained, and every window of a long
                    // sound retained a fresh decoder and extractor. Guarded by a
                    // type check - a build of the bridge without it would throw
                    // here, and there is nothing to fall back on.
                    if (typeof Java.unretain === "function") {
                        try {
                            if (m.dec)
                                Java.unretain(m.dec);
                        }
                        catch (_) { }
                        try {
                            if (m.ex)
                                Java.unretain(m.ex);
                        }
                        catch (_) { }
                    }
                });
            }
            catch (_) { }
            m.dec = null;
            m.ex = null;
            m.jbuf = null;
            m.pending = null;
            m.inputDone = false;
            m.outputDone = false;
            m.made = false;
        }
        function soundMp3Start(path, name, local, winStartUs, winEndUs) {
            if (!path || !Java.available)
                return false;
            // The old job goes FIRST, and the finished window is let go with it.
            // soundJobCancel releases the OS decoder, so calling it after the new
            // decoder was created released the new one as well - soundMp3St.dec
            // came back null, the pump answered "done" with no audio, and the job
            // threw "the OS decoder returned no audio". A long sound's first
            // window played and the handover at sixty seconds died, which is a
            // track that stops after a minute.
            //
            // Releasing the whole track here is safe because a handover happens
            // when the window has ENDED: nothing of it is playing. Keeping it was
            // the crash - every window pinned its own clip (holdObj) and the old
            // one was never let go, so a long sound pinned thirty megabytes a
            // minute until the app was killed, which is the crash after a minute
            // and a half.
            soundJobCancel(true);
            let ok = false, why = "", totalUs = 0;
            Java.perform(() => {
                try {
                    const MediaExtractor = Java.use("android.media.MediaExtractor");
                    const MediaCodec = Java.use("android.media.MediaCodec");
                    const ex = MediaExtractor.$new();
                    ex.setDataSource(path);
                    let track = -1, mime = "", fmt = null;
                    for (let i = 0; i < ex.getTrackCount(); i++) {
                        const f = ex.getTrackFormat(i);
                        const km = String(f.getString("mime") ?? "");
                        if (km.indexOf("audio/") === 0) {
                            track = i;
                            mime = km;
                            fmt = f;
                            break;
                        }
                    }
                    if (track < 0) {
                        why = "no audio track in the file";
                        return;
                    }
                    try {
                        const dur = Number(fmt.getLong("durationUs"));
                        if (Number.isFinite(dur) && dur > 0)
                            totalUs = dur;
                    }
                    catch (_) { }
                    ex.selectTrack(track);
                    // the second window and every one after it seeks to its
                    // start; the closest sync point is at most a fraction of a
                    // second away from it
                    if (Number.isFinite(winStartUs) && winStartUs > 0)
                        try {
                            ex.seekTo(winStartUs, 2);   // SEEK_TO_CLOSEST_SYNC
                        }
                        catch (_) { }
                    const dec = MediaCodec.createDecoderByType(mime);
                    dec.configure(fmt, null, null, 0);
                    dec.start();
                    soundMp3St.ex = Java.retain(ex);
                    soundMp3St.dec = Java.retain(dec);
                    soundMp3St.mime = mime;
                    soundMp3St.totalUs = totalUs;
                    ok = true;
                }
                catch (e) {
                    why = String(e);
                }
            });
            if (!ok) {
                console.log("[soundboard] os decode: " + (why || "no decoder for this file"));
                return false;
            }
            const job = soundJob;
            job.phase = "mp3";
            job.local = !!local;
            job.name = name;
            job.path = path;
            job.info = null;
            soundboard.clip = null;
            soundboard.status = "loading " + name + " (os)";
            // a fresh start of a long file opens the chain; a window asked for
            // by the chain keeps the chain's own bounds
            if (Number.isFinite(winStartUs)) {
                soundChain.startUs = winStartUs;
                soundChain.endUs = winEndUs;
            }
            else {
                soundChain.on = totalUs > SOUND_CHAIN_WINDOW_US;
                soundChain.path = path;
                soundChain.name = name;
                soundChain.local = !!local;
                soundChain.startUs = 0;
                soundChain.totalUs = totalUs;
                soundChain.endUs = soundChain.on ? Math.min(totalUs, SOUND_CHAIN_WINDOW_US) : totalUs;
                if (soundChain.on)
                    console.log("[soundboard] chain: " + Math.round(totalUs / 1000000) +
                        "s as " + Math.ceil(totalUs / SOUND_CHAIN_WINDOW_US) + " parts");
            }
            console.log("[soundboard] os decode: " + name + " (" + soundMp3St.mime + ")");
            return true;
        }
        // One pump of the OS decoder, one block a frame. The clip is made on the
        // first PCM the decoder hands back, because only then are its rate and
        // its channel count known for certain: they are read off the decoder's
        // own output format, and the length from the file's own duration.
        function soundMp3Block() {
            const m = soundMp3St;
            const job = soundJob;
            if (!m || !m.dec)
                return true;
            let done = false, err = "";
            Java.perform(() => {
                try {
                    done = soundMp3Pump(m, job);
                }
                catch (e) {
                    err = String(e);
                }
            });
            if (err) {
                soundboard.lastError = "os decode: " + err;
                throw new Error(err);
            }
            return done;
        }
        function soundMp3Pump(m, job) {
            const dec = m.dec, ex = m.ex;
            const Bi = Java.use("android.media.MediaCodec$BufferInfo");
            const bi = Bi.$new();
            // feed: up to four frames of the file into the decoder's input, and
            // never past this window's end
            for (let i = 0; i < 4 && !m.inputDone; i++) {
                if (soundChain.on && ex.getSampleTime() >= soundChain.endUs) {
                    // the window's audio is all fed: end of stream for the
                    // decoder, and the rest of the file belongs to the next
                    // window
                    const idx = dec.dequeueInputBuffer(0);
                    if (idx >= 0)
                        dec.queueInputBuffer(idx, 0, 0, 0, 4);   // BUFFER_FLAG_END_OF_STREAM
                    m.inputDone = true;
                    break;
                }
                const idx = dec.dequeueInputBuffer(0);
                if (idx < 0)
                    break;
                const buf = dec.getInputBuffer(idx);
                const size = ex.readSampleData(buf, 0);
                if (size < 0) {
                    dec.queueInputBuffer(idx, 0, 0, 0, 4);   // BUFFER_FLAG_END_OF_STREAM
                    m.inputDone = true;
                }
                else {
                    dec.queueInputBuffer(idx, 0, size, ex.getSampleTime(), 0);
                    ex.advance();
                }
            }
            // drain: the PCM that came back, into the clip's own array. A buffer
            // bigger than this frame writes is kept and finished next frame -
            // releasing it here would throw away the rest of its audio, which
            // was a dropout at every block boundary. MediaCodec's output
            // buffers stay valid until they are released, so holding one across
            // a frame is safe.
            let written = 0, spins = 0;
            for (;;) {
                if (++spins > 32)
                    break;
                let oi, from, n, eos;
                if (m.pending) {
                    oi = m.pending.oi;
                    from = m.pending.pos;
                    n = m.pending.n;
                    eos = m.pending.eos;
                }
                else {
                    oi = dec.dequeueOutputBuffer(bi, 0);
                    if (oi === -2)
                        continue;   // INFO_OUTPUT_FORMAT_CHANGED, once
                    if (oi < 0)
                        break;      // TRY_AGAIN_LATER (-1) or BUFFERS_CHANGED (-3)
                    n = bi.size;
                    eos = (bi.flags & 4) !== 0;
                }
                if (n > 0 && !m.made) {
                    const of = dec.getOutputFormat();
                    const rate = Number(of.getInteger("sample-rate")) || 44100;
                    const ch = Math.max(1, Number(of.getInteger("channel-count")) || 2);
                    let frames = 0;
                    if (soundChain.on) {
                        // a window's length is its own bounds, not the file's
                        frames = Math.max(1, Math.round((soundChain.endUs - soundChain.startUs) / 1000000 * rate));
                    }
                    else {
                        try {
                            const dur = Number(of.getLong("durationUs"));
                            if (Number.isFinite(dur) && dur > 0)
                                frames = Math.round(dur / 1000000 * rate);
                        }
                        catch (_) { }
                    }
                    const cap = Math.min(rate * SOUND_MAX_SECONDS, Math.floor(SOUND_MAX_SAMPLES / ch));
                    if (!(frames > 0))
                        frames = cap;
                    const full = frames;
                    frames = Math.min(frames, cap);
                    if (full > cap && !soundChain.on) {
                        console.log("[soundboard] os decode: capped at " +
                            Math.round(cap / rate) + "s of " + Math.round(full / rate) + "s (" + job.name + ")");
                        sendNotification("Sound capped at " + Math.round(cap / rate) +
                            "s of " + Math.round(full / rate) + "s", false, 4);
                    }
                    if (frames <= 0) {
                        m.outputDone = true;
                        dec.releaseOutputBuffer(oi, false);
                        break;
                    }
                    const clipCls = soundboardFindClass("UnityEngine.AudioClip");
                    if (!clipCls || !soundboardCanCreateClip())
                        throw new Error("this build cannot make an AudioClip");
                    const clip = clipCls.method("Create", 5)
                        .invoke(Il2Cpp.string(job.name), frames, ch, rate, false);
                    if (!clip || clip.isNull())
                        throw new Error("AudioClip.Create returned null");
                    const made = soundboardFloatArray(frames * ch);
                    job.clip = clip;
                    job.arr = made.arr;
                    job.base = made.base;
                    job.frames = frames;
                    job.channels = ch;
                    job.total = frames * ch;
                    job.block = soundBlockSize(job.total);
                    job.pos = 0;
                    job.peak = 0;
                    job.sumSq = 0;
                    job.gain = 1;
                    job.seconds = frames / rate;
                    job.info = { channels: ch, rate, bits: 16, bytesPer: 2, dataStart: 0 };
                    job.wantVoice = !job.local && soundboard.server;
                    job.wantMono = micRoute.on;
                    soundboard.clip = clip;
                    console.log("[soundboard] os decode: " + frames + " x" + ch + " at " + rate +
                        " Hz (" + Math.ceil(job.total / (job.block || WAV_BLOCK_MIN)) + " blocks)");
                    m.made = true;
                }
                if (m.made && n > 0 && job.pos < job.total) {
                    const buf = dec.getOutputBuffer(oi);
                    buf.position(from);
                    buf.limit(n);
                    if (!m.jbuf)
                        m.jbuf = Java.retain(Java.array('byte', new Array(65536).fill(0)));
                    const leftSamples = Math.min(job.total - job.pos, WAV_BLOCK_MAX - written);
                    const avail = n - from;
                    const take = Math.max(0, Math.min(avail, leftSamples * 2, 65536));
                    const even = take - (take % 2);
                    if (even > 0) {
                        buf.get(m.jbuf, 0, even);
                        const tmp = job.tmp || (job.tmp = new Float32Array(WAV_BLOCK_MAX + 8));
                        let peak = job.peak, sumSq = job.sumSq;
                        const samples = Math.min(even >> 1, job.total - job.pos);
                        for (let s = 0; s < samples; s++) {
                            const o = s * 2;
                            let t = (m.jbuf[o] & 0xff) | (m.jbuf[o + 1] << 8);
                            if (t & 0x8000)
                                t |= -65536;
                            const v = t / 32768;
                            tmp[s] = v;
                            const mag = v < 0 ? -v : v;
                            if (mag > peak)
                                peak = mag;
                            sumSq += v * v;
                        }
                        job.base.add(job.pos * 4).writeByteArray(tmp.buffer.slice(0, samples * 4));
                        job.peak = peak;
                        job.sumSq = sumSq;
                        job.pos += samples;
                        written += samples;
                    }
                    const consumed = from + even;
                    if (consumed < n) {
                        // this buffer is not finished: keep it, finish it on the
                        // next frame, and only then give it back to the codec
                        m.pending = { oi, pos: consumed, n, eos };
                        break;
                    }
                }
                dec.releaseOutputBuffer(oi, false);
                m.pending = null;
                if (eos || job.pos >= job.total) {
                    m.outputDone = true;
                    break;
                }
                if (written >= WAV_BLOCK_MIN)
                    break;
            }
            return m.outputDone;
        }
        // Decode one block: convert the file's samples straight into the clip's
        // float array, tracking peak and loudness as they go. NaN, Inf and
        // out-of-range samples, legal in a float wav, become silence instead of a
        // bad frame in the mixer.
        function soundDecodeBlock() {
            const job = soundJob, info = job.info, ch = job.channels;
            const left = job.total - job.pos;
            if (left <= 0)
                return true;
            let n = Math.min(job.block || WAV_BLOCK_MIN, left);
            if (n < left)
                n -= n % ch;                // a block never splits a frame
            if (n <= 0) { job.pos = job.total; return true; }
            const firstFrame = job.pos / ch;
            const bytesPerFrame = info.bytesPer * ch;
            const bytes = wavReadBytes(job.path, info.dataStart + firstFrame * bytesPerFrame,
                (n / ch) * bytesPerFrame);
            const got = Math.floor(bytes.length / bytesPerFrame);
            if (got <= 0) { job.pos = job.total; return true; }
            if (got * ch < n)
                n = got * ch;
            if (!job.tmp)
                job.tmp = new Float32Array(WAV_BLOCK_MAX + 8);
            const tmp = job.tmp;
            let peak = job.peak, sumSq = job.sumSq;
            const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const i16 = info.bits === 16 ? new Int16Array(bytes.buffer, bytes.byteOffset, n) : null;
            const u8 = info.bits === 8 ? new Uint8Array(bytes.buffer, bytes.byteOffset, n) : null;
            for (let i = 0; i < n; i++) {
                let v;
                if (i16)
                    v = i16[i] / 32768;
                else if (u8)
                    v = (u8[i] - 128) / 128;
                else if (info.format === 3 && info.bits === 32)
                    v = dv.getFloat32(i * info.bytesPer, true);
                else if (info.bits === 24) {
                    const o = i * 3;
                    let t = bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16);
                    if (t & 0x800000)
                        t |= -16777216;
                    v = t / 8388608;
                }
                else if (info.bits === 32)
                    v = dv.getInt32(i * 4, true) / 2147483648;
                else if (info.bits === 16)
                    v = dv.getInt16(i * 2, true) / 32768;
                else
                    throw new Error("unsupported " + info.bits + "-bit wav");
                const kept = Number.isFinite(v) ? (v < -1 ? -1 : v > 1 ? 1 : v) : 0;
                tmp[i] = kept;
                const mag = kept < 0 ? -kept : kept;
                if (mag > peak)
                    peak = mag;
                sumSq += kept * kept;
            }
            job.base.add(job.pos * 4).writeByteArray(tmp.buffer.slice(0, n * 4));
            job.peak = peak;
            job.sumSq = sumSq;
            job.pos += n;
            return job.pos >= job.total;
        }
        // Resample one block of the track to dstRate, mixed to mono. Dest is
        // written interleaved into a clip array, or into a JS array when the
        // microphone route just wants samples. Reading the source range the block
        // needs in one go, interpolating between the samples around each
        // destination: no whole-track copy at any point.
        function soundResampleBlock(dest, rate, gain) {
            const job = soundJob, srcCh = job.channels, sf = job.frames, srcRate = job.info.rate;
            const left = dest.frames - dest.pos;
            if (left <= 0)
                return true;
            const n = Math.min(job.block || WAV_BLOCK_MIN, left);
            const ratio = srcRate / rate;
            const p0 = dest.pos * ratio;
            const p1 = (dest.pos + n - 1) * ratio + 1;
            const a = Math.max(0, Math.min(sf - 1, Math.floor(p0)));
            const b = Math.max(a + 1, Math.min(sf, Math.ceil(p1) + 1));
            const count = b - a;
            const raw = job.base.add(a * srcCh * 4).readByteArray(count * srcCh * 4);
            if (!raw)
                return true;
            const src = new Float32Array(raw, 0, Math.min(count * srcCh, raw.byteLength / 4));
            const have = Math.max(1, Math.floor(src.length / srcCh));
            const out = dest.out || new Float32Array(n * dest.channels);
            const bend = gain > 1.001;
            for (let i = 0; i < n; i++) {
                const p = (dest.pos + i) * ratio - a;
                const i0 = Math.max(0, Math.min(have - 1, Math.floor(p)));
                const i1 = i0 + 1 < have ? i0 + 1 : have - 1;
                const f = Math.max(0, Math.min(1, p - i0));
                let v = 0;
                if (srcCh === 1)
                    v = src[i0] + (src[i1] - src[i0]) * f;
                else
                    for (let c = 0; c < srcCh; c++)
                        v += src[i0 * srcCh + c] + (src[i1 * srcCh + c] - src[i0 * srcCh + c]) * f;
                if (srcCh > 1)
                    v /= srcCh;
                v = micRouteShape(v * gain);
                const at = (dest.pos + i) * dest.channels;
                for (let c = 0; c < dest.channels; c++)
                    out[at + c] = v;
            }
            if (dest.base)
                dest.base.add(dest.pos * dest.channels * 4).writeByteArray(out.buffer.slice(0, n * dest.channels * 4));
            dest.pos += n;
            return dest.pos >= dest.frames;
        }
        // The clip sent through Photon is built at the game's own voice format in
        // the same block-by-block way: one copy of the track, no readback of it
        // into JS, and no second copy of it.
        function soundVoiceBegin() {
            const job = soundJob;
            try {
                const rec = soundboardRecorder();
                const fmt = rec ? voiceFormat(rec) : null;
                if (!fmt)
                    return false;
                if (fmt.rate === job.info.rate && fmt.channels === job.channels)
                    return false;      // already in that format, nothing to build
                const frames = Math.max(1, Math.floor(job.frames * fmt.rate / job.info.rate));
                const clipCls = soundboardFindClass("UnityEngine.AudioClip");
                if (!clipCls)
                    return false;
                const clip = clipCls.method("Create", 5)
                    .invoke(Il2Cpp.string("lilbobs_voice"), frames, fmt.channels, fmt.rate, false);
                if (!clip || clip.isNull())
                    return false;
                const made = soundboardFloatArray(frames * fmt.channels);
                // the earlier one is let go first, or every track played leaves a
                // clip pinned for the rest of the session
                unhold(soundboard.voiceClip);
                soundboard.voiceClip = holdObj(clip);
                const t = soundboard.track;
                soundboard.voiceClipKey = (t ? t.id : 0) + ":" + fmt.rate + "x" + fmt.channels;
                job.voice = { base: made.base, frames, channels: fmt.channels, pos: 0 };
                job.voiceArr = made.arr;
                job.voiceClipRef = clip;
                job.voiceRate = fmt.rate;
                // the same lift the microphone route gets: a track levelled to its
                // peaks can still sit under speech on average, and the voice channel
                // is judged on average level
                let gain = MIC_VOICE_GAIN;
                if (job.rms > 0.0001 && job.rms < MIC_RMS)
                    gain = Math.min(MIC_GAIN_MAX, MIC_RMS / job.rms) * MIC_VOICE_GAIN;
                // and the microphone level the +/- buttons set, baked in here:
                // this clip is built once, so a change mid-track lands on the
                // next one (the mic route applies it as it copies)
                gain *= soundboard.volume;
                job.voiceGain = gain;
                console.log("[soundboard] voice: " + frames + " frames x" + fmt.channels + " at " + fmt.rate +
                    " Hz, level x" + gain.toFixed(2) + " (" + Math.ceil(frames / (job.block || WAV_BLOCK_MIN)) + " blocks)");
                return true;
            }
            catch (e) {
                console.log("[soundboard] voice: " + e);
                return false;
            }
        }
        // Build the mono track at the microphone clip's own rate while it decodes,
        // so the mic route never reads the whole clip back.
        function soundMonoBegin() {
            const job = soundJob;
            const target = micRouteTarget();
            if (!target)
                return false;
            try {
                const rate = Number(target.method("get_frequency").invoke());
                if (!rate)
                    return false;
                const frames = Math.max(1, Math.floor(job.frames * rate / job.info.rate));
                let gain = MIC_VOICE_GAIN;
                if (job.rms > 0.0001 && job.rms < MIC_RMS)
                    gain = Math.min(MIC_GAIN_MAX, MIC_RMS / job.rms) * MIC_VOICE_GAIN;
                job.mono = { out: new Float32Array(frames), frames, channels: 1, pos: 0 };
                job.monoRate = rate;
                job.monoGain = gain;
                return true;
            }
            catch (_) { return false; }
        }
        // Drive the job one block at a time, over as many frames as it needs.
        function soundJobRun() {
            const job = soundJob;
            switch (job.phase) {
            case "mp3": {
                if (soundMp3Block()) {
                    if (!job.clip)
                        throw new Error("the OS decoder returned no audio");
                    // the loudness is over what actually decoded, which can be
                    // shorter than the clip when the file's own duration
                    // overshot: the rest of the clip is silence either way
                    job.rms = job.pos > 0 ? Math.sqrt(job.sumSq / job.pos) : 0;
                    soundboard.track = { id: ++soundboardTrackSerial, clip: holdObj(job.clip), path: job.path, name: job.name, gain: 1, peak: job.peak, total: job.total };
                    soundboard.trackClip = soundboard.track.clip;
                    job.pos = 0;
                    job.phase = "voice0";
                }
                return;
            }
            case "decode": {
                if (soundDecodeBlock()) {
                    job.rms = job.frames > 0 ? Math.sqrt(job.sumSq / Math.max(1, job.total)) : 0;
                    soundboard.track = { id: ++soundboardTrackSerial, clip: holdObj(job.clip), path: job.path, name: job.name, gain: 1, peak: job.peak, total: job.total };
                    soundboard.trackClip = soundboard.track.clip;
                    job.pos = 0;
                    // straight on: the clip holds the file's own samples, so
                    // nothing is levelled in it and nothing is read back for it.
                    // The lift to voice level is applied where the track goes
                    // out, not in the copy this device plays.
                    job.phase = "voice0";
                }
                return;
            }
            case "voice0": {
                if (!job.wantVoice || !soundVoiceBegin())
                    job.phase = "mono0";
                else
                    job.phase = "voice";
                return;
            }
            case "voice": {
                if (soundResampleBlock(job.voice, job.voiceRate, job.voiceGain)) {
                    try {
                        job.voiceClipRef.method("SetData", 2).invoke(job.voiceArr, 0);
                    }
                    catch (_) { }
                    job.pos = 0;
                    job.phase = "mono0";
                }
                return;
            }
            case "mono0": {
                if (!job.wantMono || !soundMonoBegin())
                    job.phase = "route";
                else
                    job.phase = "mono";
                return;
            }
            case "mono": {
                if (soundResampleBlock(job.mono, job.monoRate, job.monoGain)) {
                    soundPrepared = { rate: job.monoRate, out: job.mono.out, gain: job.monoGain, rms: job.rms };
                    job.mono = null;
                    job.phase = "route";
                }
                return;
            }
            case "route": {
                const clip = job.clip;
                const seconds = job.seconds;
                const local = job.local;
                try {
                    clip.method("SetData", 2).invoke(job.arr, 0);
                }
                catch (_) { }
                // the clip holds its own copy now, so the samples it was filled
                // from go straight away rather than waiting on the GC
                job.arr = null;
                job.voiceArr = null;
                soundJobClear();
                if (local) {
                    const ok = soundboardLocally(clip);
                    console.log("[soundboard] local: " + soundboard.name + " " + seconds.toFixed(1) + "s " + (ok ? "started" : "failed"));
                    if (!ok)
                        sendNotification("Loaded " + soundboard.name + " but no local sound - see log", false, 6);
                }
                else {
                    const heard = soundboardRoute(clip, seconds);
                    console.log("[soundboard] route: " + soundboard.name + " " + seconds.toFixed(1) + "s " + (heard ? "started" : "failed"));
                    if (!heard)
                        sendNotification("Loaded " + soundboard.name + " but nothing played it - see log", false, 6);
                }
                return;
            }
            }
        }
        // volume is the setting the samples are levelled at, into is an existing
        // clip to fill again (used when the volume is changed while it plays).
        function wavClip(read, name, volume, into) {
            throw new Error("wavClip is gone - decode through soundWavStart");
        }
        function soundboardHandlerRequest(url, type) {
            // the string overload, falling back to whichever one-argument Get
            // this build kept (the other takes a Uri)
            let req;
            try {
                req = soundboardLoaders.req.method("Get", 1).overload("System.String").invoke(Il2Cpp.string(url));
            }
            catch (_) {
                req = soundboardLoaders.req.method("Get", 1).invoke(Il2Cpp.string(url));
            }
            const handler = soundboardLoaders.dh.alloc();
            const ctor = soundboardCtor(soundboardLoaders.dh, 2);
            if (!ctor)
                throw new Error("no DownloadHandlerAudioClip constructor");
            const args = [Il2Cpp.string(url), soundboardAudioType(null, type)];
            try {
                ctor.bind(handler).invoke(...args);
            }
            catch (_) {
                handler.method(".ctor", 2).invoke(...args);
            }
            req.method("set_downloadHandler").invoke(handler);
            return req;
        }
        function soundboardWwwRequest(url) {
            const www = soundboardLoaders.www.alloc();
            const ctor = soundboardCtor(soundboardLoaders.www, 1);
            if (!ctor)
                throw new Error("no WWW constructor");
            try {
                ctor.bind(www).invoke(Il2Cpp.string(url));
            }
            catch (_) {
                www.method(".ctor", 1).invoke(Il2Cpp.string(url));
            }
            return www;
        }
        // A wav is decoded here, one block a frame, by the job above: nothing is
        // read or decoded synchronously, so pressing a sound does not freeze the
        // game. Anything that is not a wav falls through to an engine decoder.
        function soundboardStartWav() {
            return soundWavStart(soundboard.path, soundboard.name);
        }
        // Ask the build for the clip. A container it cannot decode comes back as
        // an error, so the next AudioType for that extension is tried instead.
        function soundboardStart() {
            const loaders = soundboardProbe();
            if (loaders.kind === "wav")
                return soundboardStartWav();
            while (soundboard.types.length) {
                const type = soundboard.types.shift();
                try {
                    // a file URI first, then the plain path: some builds answer
                    // only one of the two, and the plain path is the other way
                    // to hand a local file to Unity
                    const url = soundboard.plainUrl ? soundboard.path : soundboardFileUrl(soundboard.path);
                    let req = null;
                    let sent = false;
                    if (loaders.kind === "webrequest") {
                        // the AudioType is Unity's fixed number for the container,
                        // and the three-argument overload also wants streamAudio
                        const m = loaders.method;
                        const args = m.parameterCount >= 3
                            ? [Il2Cpp.string(url), soundboardAudioType(m, type), false]
                            : [Il2Cpp.string(url), soundboardAudioType(m, type)];
                        req = m.invoke(...args);
                    }
                    else if (loaders.kind === "handler") {
                        req = soundboardHandlerRequest(url, type);
                        sent = true;
                    }
                    else if (loaders.kind === "www") {
                        req = soundboardWwwRequest(url);
                        sent = true;
                    }
                    if (!req || req.isNull()) {
                        soundboard.lastError = "no request (" + (SOUND_TYPE_NAMES[type] ?? type) + ")";
                        console.log("[soundboard] no request for " + url);
                        continue;
                    }
                    console.log("[soundboard] request: " + url + " as " + (SOUND_TYPE_NAMES[type] ?? type));
                    soundboard.lastType = type;
                    if (!sent)
                        req.method("SendWebRequest").invoke();
                    soundboard.request = req;
                    soundboard.status = "loading " + soundboard.name;
                    return true;
                }
                catch (e) {
                    soundboard.lastError = String(e);
                    console.log("[soundboard] request failed (" + type + "): " + e);
                }
            }
            // the web routes could not carry it: a wav is still decoded here,
            // so a route that turned out to be dead does not kill the track
            if (/wav$/i.test(soundboard.path) && soundboardStartWav())
                return true;
            soundboard.status = "can't load " + soundboard.name;
            return false;
        }
        // which does not read the whole file. It is read here, in this block, and
        // not through the imgui block's File helper: that helper is not in scope
        // in this half of the script, so every track came back "unreadable" and
        // nothing in the soundboard ever played.
        function soundboardReadable(path) {
            // the size from libc first: it needs nothing from the build, while
            // the managed path below depends on types a stripped build may not
            // carry (which also produced the ".ctor" error before)
            try {
                if (wavLibReady()) {
                    const fp = wavLib.fopen(Memory.allocUtf8String(path), Memory.allocUtf8String("rb"));
                    if (!fp.isNull()) {
                        try {
                            wavLib.fseek(fp, 0, 2);
                            const n = Number(wavLib.ftell(fp));
                            if (n > 0)
                                return n;
                        }
                        finally {
                            if (wavLib.fclose)
                                wavLib.fclose(fp);
                        }
                    }
                }
            }
            catch (e) {
                console.log("[soundboard] size " + path + ": " + e);
            }
            try {
                const Info = Il2Cpp.corlib.class("System.IO.FileInfo");
                if (Info) {
                    const info = Info.alloc();
                    info.method(".ctor", 1).overload("System.String").invoke(Il2Cpp.string(path));
                    const len = Number(info.method("get_Length").invoke());
                    if (!isNaN(len) && len > 0)
                        return len;
                }
            }
            catch (e) {
                console.log("[soundboard] size " + path + ": " + e);
            }
            // the size could not be read, but the file may still be there and
            // readable by Unity; say so rather than refusing to play it
            try {
                const F = Il2Cpp.corlib.class("System.IO.File");
                if (F && F.method("Exists", 1).invoke(Il2Cpp.string(path)))
                    return 1;
            }
            catch (e2) {
                console.log("[soundboard] exists " + path + ": " + e2);
            }
            return -1;
        }
        function soundboardPlay(file) {
            // true: the old track stops but the user's Mic Route choice survives
            soundboardStop(true);
            soundboard.lastError = "";
            soundboard.size = 0;
            if (!file) {
                sendNotification("No file", false, 3);
                return;
            }
            soundboard.path = file.path;
            soundboard.name = file.name;
            const size = soundboardReadable(file.path);
            if (size <= 0) {
                soundboard.lastError = size < 0 ? "file unreadable (permission)" : "empty file";
                sendNotification("Can't load " + file.name + " - " + soundboard.lastError, false, 10);
                return;
            }
            soundboard.size = size;
            const ext = file.path.slice(file.path.lastIndexOf(".") + 1).toLowerCase();
            soundboard.types = (SOUND_TYPES[ext] ?? [13, 20, 14]).slice();
            // a wav is decoded here, one block a frame: pressing a sound no longer
            // freezes the game while the whole track is read, decoded and levelled
            // in one go. Anything else goes to whichever decoder this build kept.
            if (soundWavStart(file.path, file.name))
                return;
            // not a wav: the OS's own decoder, which is the one that carries
            // mp3, m4a/aac, ogg and flac on this build - Unity's own MPEG
            // decoder does not answer here, and the OS's is what every music
            // app on the phone runs
            if (soundMp3Start(file.path, file.name))
                return;
            if (!soundboardStart())
                sendNotification("Can't load " + file.name + (soundboard.lastError ? " - " + soundboard.lastError : "") +
                    " [loader " + soundboardProbe().kind + "]", false, 10);
        }
        // The request finishes on Unity's side, so this runs every frame until
        // it is done rather than blocking.
        function soundboardPoll() {
            // windows whose sound has ended are destroyed here, a few seconds
            // after they stopped, not while anything can still read them
            try {
                soundGraveFlush();
            }
            catch (_) { }
            if (soundJob.phase)
                try {
                    soundJobRun();
                }
                catch (e) {
                    // a block that will not decode is not retried: the track is
                    // dropped and the reason is said out loud
                    console.log("[soundboard] decode: " + e);
                    soundboard.lastError = String(e);
                    soundboard.status = "can't load " + soundboard.name;
                    const name = soundboard.name;
                    soundJobCancel();
                    sendNotification("Can't load " + name + " - " + e, false, 10);
                }
            if (soundboard.until)
                try {
                    soundboardWatch();
                }
                catch (e) {
                    console.log("[soundboard] watch: " + e);
                }
            const req = soundboard.request;
            if (!req)
                return;
            let done = false, error = "";
            try {
                done = !!req.method("get_isDone").invoke();
                try {
                    const e = req.method("get_error").invoke();
                    error = e && !e.isNull() ? String(e.toString()) : "";
                }
                catch (_) { }
            }
            catch (_) {
                return;
            }
            if (!done)
                return;
            soundboard.request = null;
            if (error || !soundboardGetClip(req)) {
                if (error)
                    soundboard.lastError = error;
                // the AudioTypes were used up by the first attempt, so they are
                // filled again from the extension for the retry; and a request
                // that failed is tried again with the other kind of path, since
                // a build can answer only one of the two
                const dot = soundboard.path.lastIndexOf(".");
                const ext = dot < 0 ? "" : soundboard.path.slice(dot + 1).toLowerCase();
                soundboard.types = (SOUND_TYPES[ext] ?? [13, 20, 14]).slice();
                soundboard.plainUrl = !soundboard.plainUrl;
                if (soundboardStart())
                    return;
                sendNotification("Can't decode " + soundboard.name + (soundboard.lastError ? " - " + soundboard.lastError : ""), false, 10);
                return;
            }
        }
        function soundboardGetClip(req) {
            try {
                // the old WWW API hands the clip back itself, and it needs the
                // AudioType that was used for the request
                if (soundboardLoaders.kind === "www") {
                    const clip = req.method("GetAudioClip", 3)
                        .invoke(false, false, soundboardAudioType(null, soundboard.lastType ?? 13));
                    if (!clip || clip.isNull()) {
                        soundboard.lastError = "no clip from WWW";
                        return false;
                    }
                    let seconds = 0;
                    try {
                        seconds = Number(clip.method("get_length").invoke());
                    }
                    catch (_) { }
                    console.log("[soundboard] clip: '" + soundboard.name + "' " + seconds.toFixed(1) + "s (www)");
                    soundboard.clip = clip;
                    soundboardRoute(clip, seconds);
                    return true;
                }
                const dh = soundboardFindClass("UnityEngine.Networking.DownloadHandlerAudioClip");
                if (!dh)
                    return false;
                const handler = req.method("get_downloadHandler").invoke();
                let clip = null;
                try {
                    // the handler carries the clip: get_audioClip() takes no argument
                    clip = handler.method("get_audioClip").invoke();
                }
                catch (_) { }
                if (!clip || clip.isNull()) {
                    // the property can answer null instead of throwing, so the
                    // static reader is tried whenever the clip did not arrive,
                    // not only when the property threw
                    try {
                        clip = dh.method("GetContent", 1).invoke(req);
                    }
                    catch (e) {
                        console.log("[soundboard] GetContent: " + e);
                    }
                }
                if (!clip || clip.isNull()) {
                    soundboard.lastError = "no clip in the response";
                    return false;
                }
                let seconds = 0;
                try {
                    seconds = Number(clip.method("get_length").invoke());
                }
                catch (_) { }
                console.log("[soundboard] clip: '" + soundboard.name + "' " + (isFinite(seconds) ? seconds.toFixed(1) : "?") + "s");
                soundboard.clip = clip;
                soundboardRoute(clip, seconds);
                return true;
            }
            catch (e) {
                console.log("[soundboard] clip: " + e);
                return false;
            }
        }
        // ---- mic routing -----------------------------------------------------
        // Writes the track's samples into the microphone clip the game itself
        // records from, so the voice pipeline sends it as your voice. That is the
        // route that goes through your mic rather than around it.
        // samples is the track as mono, at the microphone clip's own sample rate, with
        // the level the voice pipeline is fed at. count, channels and rate are the
        // microphone clip's own format, read off the clip itself: the route used to
        // write this track's sample count and rate into that clip, which is what left
        // it faint and half filled for everyone else.
        const micRoute = { on: false, clip: null, samples: null, gain: 1, count: 0, channels: 1, rate: 0, pos: 0, buf: null, bufBase: null, bufLen: 0, out: null, mono: null, nextAt: 0, retryAt: 0, frame: 0, checkAt: 0 };
        // An Il2Cpp float[] with its data pointer, for AudioClip GetData/SetData.
        function soundboardFloatArray(count) {
            const arr = Il2Cpp.array(Il2Cpp.corlib.class("System.Single"), Math.max(1, count));
            let base = null;
            try {
                base = arr.elements.handle;
            }
            catch (_) { }
            if (!base)
                base = arr.handle.add(Process.pointerSize * 4);
            return { arr, base };
        }
        // The microphone clip the game records from. Unity names those clips
        // "Microphone" or after the device, so they are found by name.
        function micRouteTarget() {
            if (liveUnity(micRoute.clip))
                return micRoute.clip;
            micRoute.clip = null;
            try {
                const clipCls = soundboardFindClass("UnityEngine.AudioClip") ?? cls(UnityEngineCore, "UnityEngine.AudioClip");
                const Res = cls(UnityEngineCore, "UnityEngine.Resources");
                if (!clipCls || !Res)
                    return null;
                const all = Res.method("FindObjectsOfTypeAll", 1).invoke(clipCls.type.object);
                for (let i = 0; i < all.length; i++) {
                    const c = all.get(i);
                    if (!c || c.isNull())
                        continue;
                    const name = String(c.method("get_name").invoke());
                    if (!/mic/i.test(name))
                        continue;
                    if (Number(c.method("get_length").invoke()) < 1.0)
                        continue;
                    micRoute.clip = holdObj(c);
                    console.log("[soundboard] mic clip: " + name);
                    break;
                }
            }
            catch (e) {
                console.log("[soundboard] mic clip: " + e);
            }
            if (!micRoute.clip)
                console.log("[soundboard] no microphone clip found yet");
            return micRoute.clip;
        }
        // ---- what the microphone route is fed ---------------------------------
        // A voice channel is judged by average level, not by peaks, and it sits well
        // below a music track. A track that peaks near full scale but averages low
        // comes out of the microphone route as a whisper, which is the complaint, so
        // it is lifted to a level above speech and then driven a little hotter again,
        // with the peaks bending instead of clipping.
        const MIC_RMS = 0.32;
        const MIC_GAIN_MAX = 8;
        // On top of levelling: everything that leaves through the microphone is
        // pushed this much harder, so a track is not merely level with your voice but
        // clearly above it.
        const MIC_VOICE_GAIN = 1.8;
        function micRouteShape(v) {
            const a = v < 0 ? -v : v;
            if (a <= 0.7)
                return v;
            const shaped = 0.7 + 0.3 * soundboardTanh((a - 0.7) / 0.3);
            return v < 0 ? -shaped : shaped;
        }
        // The track as mono at the microphone clip's own rate, built once when it
        // starts, so the frame only ever copies it. Channels are averaged rather than
        // taken as they come: interleaved stereo written into a mono microphone clip
        // is heard at the wrong speed and half the energy, which is the other half of
        // why it was faint.
        function micRouteBuild(src, srcChannels, srcRate, dstRate) {
            const ch = Math.max(1, srcChannels);
            const frames = Math.floor(src.length / ch);
            const want = Math.max(1, dstRate), from = Math.max(1, srcRate);
            const outFrames = Math.max(1, Math.floor(frames * want / from));
            const out = new Float32Array(outFrames);
            const step = from / want;
            let sum = 0;
            for (let i = 0; i < outFrames; i++) {
                const at = i * step;
                const i0 = Math.min(frames - 1, at | 0);
                const i1 = Math.min(frames - 1, i0 + 1);
                const f = at - i0;
                let a = 0, b = 0;
                for (let c = 0; c < ch; c++) {
                    a += src[i0 * ch + c];
                    b += src[i1 * ch + c];
                }
                const v = (a + (b - a) * f) / ch;
                out[i] = v;
                sum += v * v;
            }
            const rms = Math.sqrt(sum / outFrames);
            // the levelling, then the voice gain on top of it
            let gain = MIC_VOICE_GAIN;
            if (rms > 0.0001 && rms < MIC_RMS)
                gain = Math.min(MIC_GAIN_MAX, MIC_RMS / rms) * MIC_VOICE_GAIN;
            if (gain > 1.001)
                for (let i = 0; i < outFrames; i++)
                    out[i] = micRouteShape(out[i] * gain);
            return { out, gain, rms };
        }
        // Read the whole track once, at the microphone clip's own format, then keep
        // re-writing it into that clip.
        function micRouteStart(clip) {
            micRoute.samples = null;
            micRoute.mono = null;
            micRoute.pos = 0;
            micRoute.clip = null;
            micRoute.nextAt = 0;
            try {
                const target = micRouteTarget();
                if (!target) {
                    soundboard.lastError = "no microphone clip yet";
                    return false;
                }
                // the microphone clip's own format, which is what the game reads from
                const count = Number(target.method("get_samples").invoke());
                const channels = Math.max(1, Number(target.method("get_channels").invoke()));
                const rate = Number(target.method("get_frequency").invoke());
                if (!count || !rate) {
                    soundboard.lastError = "microphone clip has no format";
                    return false;
                }
                // the track was resampled while it decoded: the readback of the whole
                // clip into JS, and the second copy of it, are only for a track that
                // did not come through the job
                const prepared = soundPrepared && soundPrepared.rate === rate ? soundPrepared : null;
                let built;
                if (prepared)
                    built = { out: prepared.out, gain: prepared.gain, rms: prepared.rms };
                else {
                    const srcChannels = Math.max(1, Number(clip.method("get_channels").invoke()));
                    const srcRate = Number(clip.method("get_frequency").invoke());
                    const total = Number(clip.method("get_samples").invoke()) * srcChannels;
                    if (!total) {
                        soundboard.lastError = "track has no samples";
                        return false;
                    }
                    const { arr, base } = soundboardFloatArray(total);
                    clip.method("GetData", 2).invoke(arr, 0);
                    const src = new Float32Array(base.readByteArray(total * 4));
                    built = micRouteBuild(src, srcChannels, srcRate, rate);
                    unhold(arr);
                }
                micRoute.count = count;
                micRoute.channels = channels;
                micRoute.rate = rate;
                micRoute.samples = built.out;
                micRoute.gain = built.gain;
                // the game's own speech gate is off while this runs, so the track is
                // not judged to be noise and thrown away before it is sent
                try {
                    voiceGateOff(soundboardRecorder());
                }
                catch (_) { }
                // the route has to be switched on here, or nothing ever writes the
                // samples into the microphone clip and the track is silent
                micRoute.on = true;
                // and the recorder has to be reading the microphone while it is
                // written: a track that left it on the AudioClip source wrote the
                // samples into a clip nothing was recording from, which is a
                // track this device plays and the room never hears
                if (!micRouteTakeRecorder()) {
                    micRoute.on = false;
                    soundboard.lastError = "the recorder will not switch to the microphone";
                    console.log("[soundboard] mic route: the recorder is not on the microphone - " +
                        "the track would be written into a clip nothing records from");
                    return false;
                }
                micRoute.frame = 0;
                console.log("[soundboard] mic route: clip " + count + " x" + channels + " at " + rate +
                    " Hz, track " + built.out.length + " samples, level x" + built.gain.toFixed(2) +
                    " (rms " + built.rms.toFixed(3) + ")");
                sendNotification("Mic route: " + soundboard.name + " (level x" + built.gain.toFixed(2) + ")", false, 4);
                return true;
            }
            catch (e) {
                soundboard.lastError = "mic route: " + e;
                console.log("[soundboard] mic route start: " + e);
                return false;
            }
        }
        // The clip is filled on its own clock: once every clip length, so a full clip
        // of the track is laid down at the rate the game consumes it. Writing every
        // fourth frame instead meant a short clip was refilled several times faster
        // than it was played, which is heard as a rushed, thin, quiet version of the
        // track. The samples are already at the clip's rate and channel count, so a
        // write is one copy (plus one interleave for a stereo clip).
        function micRoutePoll() {
            if (!micRoute.on)
                return;
            micRoute.frame++;
            const now = Date.now();
            if (!micRoute.samples) {
                // The clip the game records from may not have existed when the track
                // started, and the route used to give up on it silently. It is picked
                // up as soon as it appears, twice a second.
                if (now >= micRoute.retryAt) {
                    micRoute.retryAt = now + 500;
                    if (soundboard.clip && liveUnity(soundboard.clip))
                        micRouteStart(soundboard.clip);
                }
                return;
            }
            const target = micRouteTarget();
            if (!target)
                return;
            // the recorder is checked while the route runs, not only when it
            // starts: the voice-channel route leaves it on the AudioClip source,
            // and a microphone clip written while nothing records from it is a
            // track this device plays and the room never hears
            if (now >= (micRoute.checkAt || 0)) {
                micRoute.checkAt = now + 1000;
                if (!micRouteTakeRecorder())
                    console.log("[soundboard] mic route: the recorder is not on the microphone");
            }
            if (now < micRoute.nextAt)
                return;
            try {
                const count = micRoute.count, channels = micRoute.channels;
                const total = count * channels;
                if (!micRoute.buf || micRoute.bufLen !== total || !micRoute.mono || micRoute.mono.length !== count) {
                    const made = soundboardFloatArray(total);
                    micRoute.buf = made.arr;
                    micRoute.bufBase = made.base;
                    micRoute.bufLen = total;
                    micRoute.mono = new Float32Array(count);
                    micRoute.out = null;
                }
                // one clip length of the track, wrapped, then looped if the track is
                // shorter than the clip so nothing stale is left in it
                const mono = micRoute.mono;
                const src = micRoute.samples, len = src.length;
                let at = micRoute.pos % len;
                const head = Math.min(len - at, count);
                mono.set(src.subarray(at, at + head), 0);
                if (head < count) {
                    let done = head;
                    while (done < count) {
                        const n = Math.min(len, count - done);
                        mono.set(src.subarray(0, n), done);
                        done += n;
                    }
                }
                // the level the +/- buttons set, applied as the clip is copied:
                // a change is heard on the next write, and nothing is read back
                // or rewritten for it
                const level = soundboard.volume;
                if (level !== 1)
                    for (let i = 0; i < count; i++)
                        mono[i] *= level;
                if (channels === 1) {
                    micRoute.bufBase.writeByteArray(mono.buffer);
                }
                else {
                    const out = micRoute.out && micRoute.out.length === total ? micRoute.out : (micRoute.out = new Float32Array(total));
                    for (let i = 0; i < count; i++) {
                        const v = mono[i], baseIndex = i * channels;
                        for (let c = 0; c < channels; c++)
                            out[baseIndex + c] = v;
                    }
                    micRoute.bufBase.writeByteArray(out.buffer);
                }
                target.method("SetData", 2).invoke(micRoute.buf, 0);
                // the track moves on by one clip, and the next write is due one clip
                // length from now: that is the rate this clip is read at, and it is
                // why the clip's own length is what sets the pace
                micRoute.pos = (micRoute.pos + count) % len;
                micRoute.nextAt = now + Math.max(15, (count / micRoute.rate) * 1000);
            }
            catch (e) {
                console.log("[soundboard] mic route: " + e);
                // a mic clip that will not take samples does not have to end the
                // track: it goes out through the voice channel instead - ONCE.
                // The route itself is switched off with it, or it failed and
                // fell back on every clip period, which re-sent the whole track
                // to the room for as long as the failure lasted, while this
                // device heard only its first pass.
                micRouteDisable();
                let fellBack = false;
                try {
                    if (soundboard.server && soundboard.clip) {
                        let len = 0;
                        try {
                            len = Number(soundboard.clip.method("get_length").invoke());
                        }
                        catch (_) { }
                        fellBack = soundboardToRecorder(soundboard.clip, len);
                    }
                }
                catch (_) { }
                sendNotification(fellBack ? "Mic route failed - using the voice channel" : "Mic route stopped: " + e, false, 6);
            }
        }
        // The Mic Route switch ends where its route ends: the toggle is switched
        // off with it, so it keeps claiming a route that is no longer running.
        function micRouteDisable() {
            micRoute.on = false;
            micRoute.samples = null;
            micRoute.pos = 0;
            micRoute.nextAt = 0;
            micRoute.retryAt = 0;
            const micEntry = MOD_TABS.find(t => t.title === "Sound").mods.find(e => e.name === "Mic Route");
            if (micEntry) {
                micEntry.enabled = false;
                micEntry.on.v = false;
            }
        }
        // The local AudioSource is what puts the sound in your ears, and it is
        // played no matter which route carries it to the room: the server route
        // streams the clip as your voice, which is not played back on this
        // device, and the mic route rewrites a clip nobody listens to here. So
        // it is always played here, and each route is only for the other players.
        function soundboardRoute(clip, seconds) {
            // whether this device actually started it is the return value, so the
            // caller can say so instead of claiming a sound nobody heard
            const heard = soundboardLocally(clip, true);
            const len = isFinite(seconds) && seconds > 0 ? seconds : 20;
            // the track's end is watched on every route, so a chained sound
            // picks up its next window whatever route carried it
            soundboard.until = Date.now() + len * 1000 + 700;
            // The microphone first: it is the route the +/- buttons change while
            // the track plays, because its samples are scaled as they are copied.
            // The voice channel is the fallback, since a clip there is built
            // once and a later change of level only lands on the next track.
            if (micRoute.on && micRouteStart(clip))
                return heard;
            if (soundboard.server && soundboardToRecorder(clip, seconds))
                return heard;
            if (heard)
                soundboard.status = "local only: " + soundboard.name;
            return heard;
        }
        // The recorder, kept alive and re-found after a scene change: a destroyed
        // Recorder still has a handle, and calling into it killed the app.
        function soundboardRecorder() {
            if (liveUnity(soundboard.recorder))
                return soundboard.recorder;
            soundboard.recorder = null;
            let recCls = null;
            for (const a of Il2Cpp.domain.assemblies) {
                try {
                    recCls = a.image.tryClass("Photon.Voice.Unity.Recorder");
                    if (recCls)
                        break;
                }
                catch (_) { }
            }
            if (!recCls) {
                console.log("[soundboard] no Photon.Voice.Unity.Recorder in this build");
                return null;
            }
            // three ways, because which of these a build keeps varies: the
            // generic one-argument lookup, the plural one, and the plain
            // FindObjectOfType(Type)
            let found = null;
            try {
                found = Object.method("FindObjectOfType").inflate(recCls).invoke();
            }
            catch (_) { }
            if (!liveUnity(found))
                try {
                    const many = Object.method("FindObjectsOfType").inflate(recCls).invoke();
                    if (many && many.length > 0)
                        found = many.get(0);
                }
                catch (_) { }
            if (!liveUnity(found))
                try {
                    found = Object.method("FindObjectOfType", 1).invoke(recCls.type.object);
                }
                catch (_) { }
            if (!liveUnity(found)) {
                soundboard.recorder = null;
                return null;
            }
            soundboard.recorder = holdObj(found);
            return soundboard.recorder;
        }
        // ---- the format the game's own voice runs at ---------------------------
        // The format the voice pipeline wants, read off the recorder itself first and
        // off the microphone clip it records from as the fallback. Handing Photon a
        // clip in that format is what stops it resampling or folding the track down on
        // the way out, which is heard as a thin, quiet version of it on the other end.
        function micClipFormat() {
            try {
                const target = micRouteTarget();
                if (!target)
                    return null;
                const channels = Math.max(1, Number(target.method("get_channels").invoke()));
                const rate = Number(target.method("get_frequency").invoke());
                if (!rate || !channels)
                    return null;
                return { rate, channels };
            }
            catch (_) {
                return null;
            }
        }
        function voiceFormat(rec) {
            let rate = 0, channels = 0;
            if (rec)
                try {
                    // Recorder.SamplingRate holds the rate itself and Recorder.Channels
                    // holds 1 or 2, so the numbers are the format and no enum name is
                    // needed for either
                    const r = Number(rec.method("get_SamplingRate").invoke());
                    if (r >= 8000 && r <= 96000)
                        rate = r;
                }
                catch (_) { }
            if (rec)
                try {
                    const c = Number(rec.method("get_Channels").invoke());
                    if (c >= 1 && c <= 2)
                        channels = c;
                }
                catch (_) { }
            if (!rate || !channels) {
                const mic = micClipFormat();
                if (mic) {
                    rate = rate || mic.rate;
                    channels = channels || mic.channels;
                }
            }
            if (!rate || !channels)
                return null;
            return { rate, channels };
        }
        // The current track rebuilt as a clip in that format, made once and kept, so
        // the recorder is fed something it can encode without touching the samples.
        function soundboardVoiceClip(fmt, clip) {
            const t = soundboard.track;
            // only the track that is being sent: the test tone and the engine-decoded
            // routes hand over a clip of their own, and building this from a track left
            // over from an earlier file would send the wrong sound
            if (!t || !liveUnity(t.clip) || !clip || !clip.handle || !t.clip.handle.equals(clip.handle))
                return null;
            const key = t.id + ":" + fmt.rate + "x" + fmt.channels;
            if (soundboard.voiceClip && soundboard.voiceClipKey === key && liveUnity(soundboard.voiceClip))
                return soundboard.voiceClip;
            try {
                const clipCls = soundboardFindClass("UnityEngine.AudioClip");
                if (!clipCls)
                    return null;
                const srcChannels = Math.max(1, Number(t.clip.method("get_channels").invoke()));
                const srcRate = Number(t.clip.method("get_frequency").invoke());
                const total = Number(t.clip.method("get_samples").invoke()) * srcChannels;
                if (!total || !srcRate)
                    return null;
                // already in the format the voice channel wants: hand it over as it
                // is rather than reading the whole track back and rebuilding it
                if (srcRate === fmt.rate && srcChannels === fmt.channels)
                    return clip;
                const { arr, base } = soundboardFloatArray(total);
                t.clip.method("GetData", 2).invoke(arr, 0);
                const src = new Float32Array(base.readByteArray(total * 4));
                const built = micRouteBuild(src, srcChannels, srcRate, fmt.rate);
                const frames = built.out.length;
                const voice = clipCls.method("Create", 5)
                    .invoke(Il2Cpp.string("lilbobs_voice"), frames, fmt.channels, fmt.rate, false);
                if (!voice || voice.isNull())
                    return null;
                const packed = soundboardFloatArray(frames * fmt.channels);
                const out = new Float32Array(frames * fmt.channels);
                for (let i = 0; i < frames; i++) {
                    const v = built.out[i], at = i * fmt.channels;
                    for (let c = 0; c < fmt.channels; c++)
                        out[at + c] = v;
                }
                packed.base.writeByteArray(out.buffer);
                voice.method("SetData", 2).invoke(packed.arr, 0);
                // the earlier one is let go first, and it is taken off the
                // recorder before that: a clip the recorder still holds when
                // the collector takes it back is a crash, not a warning
                try {
                    const oldRec = soundboard.recorder;
                    if (liveUnity(oldRec))
                        oldRec.method("set_AudioClip").invoke(nativeNull);
                }
                catch (_) { }
                unhold(soundboard.voiceClip);
                soundboard.voiceClip = holdObj(voice);
                soundboard.voiceClipKey = key;
                console.log("[soundboard] voice clip: " + frames + " frames x" + fmt.channels + " at " + fmt.rate +
                    " Hz, level x" + built.gain.toFixed(2));
                return soundboard.voiceClip;
            }
            catch (e) {
                console.log("[soundboard] voice clip: " + e);
                return null;
            }
        }
        // The speech gate, off for the length of a track and put back afterwards.
        // Both ways out need it: the recorder route feeds the encoder a clip, and the
        // microphone route feeds the clip the game records from, and Photon gates the
        // encoder's input either way. A music track is mostly not speech, so a gate
        // left on is heard as a track that fades in and out and never gets loud.
        function voiceGateOff(rec) {
            if (!liveUnity(rec))
                return false;
            if (soundboard.voiceDetectOrig === undefined) {
                try {
                    soundboard.voiceDetectOrig = !!rec.method("get_VoiceDetection").invoke();
                }
                catch (_) {
                    soundboard.voiceDetectOrig = null;
                }
            }
            if (soundboard.voiceThresholdOrig === undefined) {
                try {
                    soundboard.voiceThresholdOrig = Number(rec.method("get_VoiceDetectionThreshold").invoke());
                }
                catch (_) {
                    soundboard.voiceThresholdOrig = null;
                }
            }
            let off = false;
            try {
                rec.method("set_VoiceDetection", 1).invoke(false);
                off = true;
            }
            catch (_) { }
            if (!off)
                try {
                    // no detection switch on this build: the threshold is opened up
                    // instead, which is the same thing by another name
                    rec.method("set_VoiceDetectionThreshold").invoke(0.0);
                    off = true;
                }
                catch (_) { }
            return off;
        }
        // A member of the Recorder's source enum, read off the runtime enum the
        // setter takes. The value is what the game itself would pass, so a build
        // that numbers it differently still works.
        function recorderSourceMember(rec, name, fallback) {
            try {
                const v = rec.method("set_SourceType", 1).parameters[0].type.class.field(name).value;
                if (typeof v === "number")
                    return v;
            }
            catch (_) { }
            try {
                const cur = rec.method("get_SourceType").invoke();
                const v = cur.class.field(name).value;
                if (typeof v === "number")
                    return v;
            }
            catch (_) { }
            return fallback;
        }
        // The microphone route only reaches the room if the recorder is actually
        // reading the microphone. A track leaves it on the AudioClip source, and
        // the samples written into the microphone clip then go nowhere at all -
        // this device plays the file fine and nobody else hears a thing.
        function micRouteTakeRecorder() {
            const rec = soundboardRecorder();
            if (!rec)
                return false;
            const mic = recorderSourceMember(rec, "Microphone", 0);
            let cur = null;
            try {
                cur = rec.method("get_SourceType").invoke();
            }
            catch (_) { }
            if (cur === null || typeof cur !== "number" || cur !== mic) {
                try {
                    rec.method("set_SourceType").invoke(mic);
                }
                catch (e) {
                    console.log("[soundboard] mic route: recorder source: " + e);
                    return false;
                }
                try {
                    rec.method("RestartRecording", 1).invoke(true);
                }
                catch (_) { }
                console.log("[soundboard] mic route: recorder put back on the microphone");
            }
            // voice can be off in the game's own settings, and transmit off is a
            // microphone nobody in the room hears whatever is written into it.
            // It is switched on for the track and put back as it was at the end.
            if (soundboard.transmitOrig === undefined) {
                try {
                    soundboard.transmitOrig = !!rec.method("get_TransmitEnabled").invoke();
                }
                catch (_) {
                    soundboard.transmitOrig = null;
                }
            }
            if (soundboard.transmitOrig !== true)
                try {
                    rec.method("set_TransmitEnabled").invoke(true);
                }
                catch (_) { }
            return true;
        }
        // Server sided: the clip goes into the Photon Voice recorder, so the
        // server relays it to everyone. The enum member is read off the runtime
        // enum rather than guessed, so a build that numbers it differently works.
        function soundboardToRecorder(clip, seconds) {
            try {
                const rec = soundboardRecorder();
                if (!rec) {
                    soundboard.lastError = "no voice recorder found";
                    if (!soundboard.recWarned) {
                        soundboard.recWarned = true;
                        console.log("[soundboard] no voice recorder found: nothing to send the clip through");
                    }
                    return false;
                }
                let cur = null;
                try {
                    cur = rec.method("get_SourceType").invoke();
                }
                catch (e) {
                    console.log("[soundboard] recorder source: " + e);
                }
                if (soundboard.recorderOrig == null && cur != null)
                    soundboard.recorderOrig = cur;
                // the AudioClip member, read off the enum the setter takes: the
                // enum value itself has no class field on this build, so that
                // lookup failed and every track went out as the microphone
                let member = null;
                try {
                    member = rec.method("set_SourceType", 1).parameters[0].type.class.field("AudioClip").value;
                }
                catch (_) { }
                if (member == null || member === undefined || typeof member !== "number") {
                    try {
                        member = cur.class.field("AudioClip").value;
                    }
                    catch (_) { }
                }
                if (member == null || member === undefined || typeof member !== "number")
                    member = 1; // Microphone 0, AudioClip 1 where it is a plain int
                // voice can be off in the game's own settings: it is switched on
                // for the track and put back as it was when the track ends
                if (soundboard.transmitOrig === undefined) {
                    try {
                        soundboard.transmitOrig = !!rec.method("get_TransmitEnabled").invoke();
                    }
                    catch (_) {
                        soundboard.transmitOrig = null;
                    }
                }
                rec.method("set_SourceType").invoke(member);
                // the clip it is handed is rebuilt in the game's own voice format when
                // that differs from the file's, which is every real track: a 44.1 kHz
                // stereo file going into a 48 kHz mono voice pipeline loses half its
                // energy to the mix and is resampled by the encoder, and that is heard
                // as the track sitting far below your voice
                let send = clip;
                const fmt = voiceFormat(rec);
                if (fmt) {
                    // the job already built this track in that format, block by
                    // block, so that clip is handed over. soundboardVoiceClip
                    // reads the whole track back and resamples all of it in one
                    // call, which is a freeze on every play - it is only the
                    // fallback, for a track that did not come through the job
                    const t = soundboard.track;
                    const key = (t ? t.id : 0) + ":" + fmt.rate + "x" + fmt.channels;
                    let voice = null;
                    if (soundboard.voiceClip && soundboard.voiceClipKey === key && liveUnity(soundboard.voiceClip))
                        voice = soundboard.voiceClip;
                    else
                        voice = soundboardVoiceClip(fmt, clip);
                    if (voice)
                        send = voice;
                }
                rec.method("set_AudioClip").invoke(send);
                // the recorder is put back on the microphone by the route that
                // needs it (micRouteTakeRecorder); on the voice-channel route it
                // stays on the clip, which is what makes the server relay it
                // Photon Voice drops the frames it does not judge to be speech, and a
                // music track is mostly not speech: that is heard as a track that fades
                // in and out and never gets loud. Detection is switched off for the
                // length of the track and put back exactly as it was afterwards.
                voiceGateOff(rec);
                // Transmission is switched on for the track whatever the getter
                // answered: when the getter fails (transmitOrig null) it used to
                // be left exactly as it was, and transmit off is a track nobody
                // in the room hears while this device plays it fine in its own
                // ears. When it was already on, nothing is touched here, and at
                // stop it is restored - off goes back off, and an unknown one
                // stays on, which is the game's own talking state.
                if (soundboard.transmitOrig !== true)
                    try {
                        rec.method("set_TransmitEnabled").invoke(true);
                    }
                    catch (_) { }
                // the recorder is restarted, which is how the game picks a new
                // clip up; StartRecording alone leaves the old one running
                let started = false;
                try {
                    rec.method("RestartRecording", 1).invoke(true);
                    started = true;
                }
                catch (_) { }
                if (!started)
                    try {
                        rec.method("StartRecording").invoke();
                    }
                    catch (_) { }
                const len = isFinite(seconds) && seconds > 0 ? seconds : 20;
                // the microphone is handed back when the track is over: without
                // this the recorder stays on the clip, and your voice is gone
                // until Stop is pressed
                soundboard.until = Date.now() + len * 1000 + 700;
                soundboard.status = "server: " + soundboard.name;
                // what the recorder is actually doing, said into the log: this
                // is the line that says whether the room was being sent the
                // track or the route only played it here
                let tx = "?";
                try {
                    tx = String(!!rec.method("get_TransmitEnabled").invoke());
                }
                catch (_) { }
                console.log("[soundboard] recorder: source " + member + ", " + len.toFixed(1) + "s, transmit " + tx);
                sendNotification("Everyone hears " + soundboard.name, false, 4);
                return true;
            }
            catch (e) {
                console.log("[soundboard] recorder: " + e);
                return false;
            }
        }
        // Starts the clip on the local source, and when that source refuses to
        // start it again (which is what stopped a second sound from playing) the
        // host object is thrown away and a fresh source is made.
        // One place sets the loudness, and it is applied to the source that is
        // playing right now, so pressing the buttons mid-track is heard. The
        // microphone route is scaled as it is written, since that route never
        // goes through an AudioSource at all.
        function soundboardSetVolume(v) {
            // The +/- buttons set the level of the microphone, which is what the
            // other players hear, not the level of what you hear: the monitor
            // plays the file itself at SOUND_LOCAL_GAIN. Nothing is rewritten
            // here - the route scales each clip as it copies it, so a change is
            // heard on the next write instead of in a whole-track pass on the
            // button press, which was a hitch of its own.
            soundboard.volume = Math.max(0, Math.min(4, Math.round(v * 100) / 100));
            console.log("[soundboard] mic level " + Math.round(soundboard.volume * 100) + "%");
            return soundboard.volume;
        }
        // The local monitor always plays the file's own samples, at one fixed
        // level: a track recorded quietly stays quiet here instead of being
        // lifted into your ears, and the +/- buttons do not drive it.
        function soundboardSrcVolume() {
            return SOUND_LOCAL_GAIN;
        }
        function soundboardLocally(clip, quiet) {
            const attempt = (a) => {
                try {
                    a.method("set_clip").invoke(clip);
                    a.method("set_loop").invoke(false);
                    a.method("set_volume").invoke(soundboardSrcVolume());
                    const flag = (name, v) => {
                        try {
                            a.method(name, 1).invoke(v);
                        }
                        catch (_) { }
                    };
                    // 2D: heard wherever the listener is
                    flag("set_spatialBlend", 0.0);
                    // the game turns its own listener volume down and puts filters
                    // on it; a sound the user asked for is not part of that mix, and
                    // going through it is what left the board quiet and muffled
                    flag("set_ignoreListenerVolume", true);
                    flag("set_ignoreListenerPause", true);
                    flag("set_bypassEffects", true);
                    flag("set_bypassListenerEffects", true);
                    flag("set_bypassReverbZones", true);
                    flag("set_mute", false);
                    try {
                        a.method("set_priority").invoke(0);
                    }
                    catch (_) { }
                    a.method("Play", 0).invoke();
                    return !!a.method("get_isPlaying", 0).invoke();
                }
                catch (e) {
                    console.log("[soundboard] local play: " + e);
                    return false;
                }
            };
            try {
                if (liveUnity(soundboard.audio) && attempt(soundboard.audio))
                    return true;
                // the old source did not start: build a new host and try once
                if (liveUnity(soundboard.audio)) {
                    try {
                        const go = soundboard.audio.method("get_gameObject").invoke();
                        if (go && !go.isNull())
                            Destroy(go);
                    }
                    catch (_) { }
                    soundboard.audio = null;
                }
                const src = AudioSource ?? soundboardFindClass("UnityEngine.AudioSource");
                if (!src) {
                    console.log("[soundboard] local: no AudioSource in this build");
                    if (!quiet)
                        sendNotification("No local sound: AudioSource is not in this build", false, 6);
                    return false;
                }
                const host = GameObject.new();
                try {
                    host.method("set_name", 1).invoke(Il2Cpp.string("lilbobs_audio"));
                }
                catch (_) { }
                const made = addComponent(host, src);
                if (!liveUnity(made)) {
                    console.log("[soundboard] local: could not add an AudioSource");
                    if (!quiet)
                        sendNotification("No local sound: could not add an AudioSource", false, 6);
                    return false;
                }
                soundboard.audio = holdObj(made);
                if (attempt(soundboard.audio)) {
                    if (!quiet) {
                        soundboard.status = "local: " + soundboard.name;
                        sendNotification("Playing " + soundboard.name + " (local)", false, 4);
                    }
                    return true;
                }
                console.log("[soundboard] local: did not start");
                if (!quiet)
                    sendNotification("Local sound failed to start", false, 6);
                return false;
            }
            catch (e) {
                console.log("[soundboard] local: " + e);
                if (!quiet)
                    sendNotification("Local sound failed: " + e, false, 6);
                return false;
            }
        }
        function soundboardStop(keepMic) {
            // a stop ends the chain: a sound the user stopped does not keep
            // playing its next window
            soundChain.on = false;
            // a track that is still decoding never plays: its clip and the samples
            // it was being filled from are let go here rather than left to the GC
            soundJobCancel();
            try {
                if (liveUnity(soundboard.audio))
                    soundboard.audio.method("Stop", 0).invoke();
            }
            catch (_) { }
            const req = soundboard.request;
            if (req && !req.isNull())
                try {
                    // the request that was being decoded is let go, so its memory
                    // and its download handler do not pile up
                    req.method("Dispose").invoke();
                }
                catch (_) { }
            const rec = soundboard.recorder;
            // the recorder is only put back when this play actually took it over.
            // Restarting it on every play (even the first, before it was touched)
            // left it in a state where the next clip was ignored, which is what
            // made a sound play once and never again.
            if (liveUnity(rec) && soundboard.recorderOrig != null) {
                try {
                    rec.method("set_AudioClip").invoke(nativeNull);
                }
                catch (_) { }
                try {
                    rec.method("set_SourceType").invoke(soundboard.recorderOrig);
                }
                catch (_) { }
                try {
                    // voice is put back exactly as it was found: off stays off
                    if (soundboard.transmitOrig === false)
                        rec.method("set_TransmitEnabled").invoke(false);
                }
                catch (_) { }
                // the recording is restarted, so the microphone is picked up
                // again instead of the recorder staying on the old clip
                try {
                    rec.method("RestartRecording", 1).invoke(true);
                }
                catch (_) { }
            }
            // the speech gate is put back whether or not the recorder route was the
            // one that switched it off: the microphone route switches it off too, and
            // leaving your own voice ungated afterwards is not ours to decide
            if (liveUnity(rec)) {
                try {
                    if (soundboard.voiceDetectOrig === true)
                        rec.method("set_VoiceDetection", 1).invoke(true);
                }
                catch (_) { }
                try {
                    if (soundboard.voiceThresholdOrig !== null && soundboard.voiceThresholdOrig !== undefined)
                        rec.method("set_VoiceDetectionThreshold").invoke(soundboard.voiceThresholdOrig);
                }
                catch (_) { }
            }
            soundboard.recorderOrig = null;
            soundboard.transmitOrig = undefined;
            soundboard.voiceDetectOrig = undefined;
            soundboard.voiceThresholdOrig = undefined;
            soundboard.until = 0;
            soundboard.request = null;
            // the track's clips are let go here, after the recorder and the
            // local source have been given their clip back above: this is the
            // one place that detaches and destroys them, and it is what keeps
            // a played track from crashing the app on the third sound
            soundboardRelease();
            // hand the microphone back to your voice
            if (keepMic) {
                // the route the user chose is kept for the next track: only the
                // old track's samples go. Before this, playing a file switched
                // the Mic Route off on the way in, so it was never used at all
                micRoute.samples = null;
                micRoute.pos = 0;
                micRoute.nextAt = 0;
                micRoute.retryAt = 0;
            }
            else {
                micRouteDisable();
            }
        }
        // Hand the microphone back when the track is over. Without this the
        // recorder keeps the clip after it ends and your own voice stays dead
        // until Stop is pressed. A chained sound is not over when a window is:
        // the next window is decoded and routed in its place, until the file's
        // last one has played.
        function soundChainAdvance() {
            if (!soundChain.on)
                return false;
            if (soundChain.endUs >= soundChain.totalUs) {
                soundChain.on = false;
                return false;
            }
            const startUs = soundChain.endUs;
            const endUs = Math.min(soundChain.totalUs, startUs + SOUND_CHAIN_WINDOW_US);
            soundChain.seq++;
            console.log("[soundboard] chain: part " + soundChain.seq +
                " from " + Math.round(startUs / 1000000) + "s of " +
                Math.round(soundChain.totalUs / 1000000) + "s");
            soundChain.startUs = startUs;
            soundChain.endUs = endUs;
            const started = soundMp3Start(soundChain.path, soundChain.name, soundChain.local, startUs, endUs);
            if (!started) {
                soundChain.on = false;
                // a handover that fails ends the track there: say so instead of
                // letting a long sound go quiet with nothing on screen
                console.log("[soundboard] chain: part " + soundChain.seq + " would not start - track ends here");
                sendNotification("Sound stopped at " + Math.round(startUs / 1000000) + "s - see log", false, 8);
                return false;
            }
            return true;
        }
        function soundboardWatch() {
            if (!soundboard.until || Date.now() < soundboard.until)
                return;
            soundboard.until = 0;
            if (soundChainAdvance())
                return;
            // the loop switch: the track that just ended starts again from its
            // top, through the same routes it took - a chained long sound goes
            // back to its first window
            if (soundboard.loop && soundboard.path) {
                console.log("[soundboard] loop: replaying " + soundboard.name);
                soundboardPlay({ path: soundboard.path, name: soundboard.name });
                return;
            }
            console.log("[soundboard] track finished: microphone back");
            // the Mic Route choice is kept: it belongs to the next track, and
            // ending a sound is not the same as switching the route off
            soundboardStop(true);
            sendNotification("Sound finished", false, 2);
        }
        // Ten percent a step in the range where hearing the difference matters,
        // then fifty, up to the ceiling the samples take.
        function soundboardVolumeStep(up) {
            const v = soundboard.volume;
            const d = up ? (v >= 2 ? 0.5 : 0.1) : (v > 2 ? 0.5 : 0.1);
            return soundboardSetVolume(v + (up ? d : -d));
        }
        const SOUND = [
            new ButtonInfo({
                buttonText: "Rescan Downloads",
                isTogglable: false,
                toolTip: "Looks through /sdcard/Download and three levels of folders under it for audio files.",
                method: () => {
                    const n = soundboardScan();
                    rebuildSoundboard();
                    if (n)
                        sendNotification(n + " audio files, " + (Math.ceil(n / SOUND_PAGE_SIZE)) + " page(s)", false, 4);
                    else
                        sendNotification("0 files - put audio in files/Music" + (soundboard.error ? " (" + soundboard.error + ")" : ""), false, 10);
                },
            }),
            new ButtonInfo({
                buttonText: "Music Folder",
                isTogglable: false,
                toolTip: "The folder the game can always read. Drop audio there, then Rescan.",
                method: () => {
                    const dir = soundboardMusicDir();
                    console.log("[soundboard] put audio in " + dir);
                    sendNotification(dir, false, 10);
                },
            }),
            new ButtonInfo({
                buttonText: "Debug Sound",
                isTogglable: false,
                toolTip: "Prints the last track, its size, the path and what the load failed on.",
                method: () => {
                    const loaders = soundboardProbe();
                    const rec = soundboardRecorder();
                    let recState = "no voice recorder";
                    if (rec) {
                        let src = "?", tx = "?";
                        try {
                            const st = rec.method("get_SourceType").invoke();
                            src = String(Number(st.field("value__").value));
                        }
                        catch (_) { }
                        try {
                            tx = String(!!rec.method("get_TransmitEnabled").invoke());
                        }
                        catch (_) { }
                        recState = "recorder source " + src + ", voice " + tx;
                    }
                    // what the microphone route is actually feeding the voice channel:
                    // its clip format and the level the track was lifted to
                    let micState = "mic route off";
                    if (micRoute.on)
                        micState = micRoute.samples
                            ? "mic " + micRoute.count + " x" + micRoute.channels + " at " + micRoute.rate +
                                " Hz, level x" + micRoute.gain.toFixed(2) + ", writing"
                            : "mic route waiting for the mike clip";
                    // and what the voice channel itself was handed: a clip in the game's
                    // own format, with the speech detector off for the length of it
                    let voiceState = "voice clip: none";
                    if (soundboard.voiceClip && liveUnity(soundboard.voiceClip))
                        voiceState = "voice clip " + soundboard.voiceClipKey +
                            (soundboard.voiceDetectOrig === false ? ", detection was already off" : ", detection off for the track");
                    const msg = (soundboard.name || "(none)") + " " + (soundboard.size ? Math.round(soundboard.size / 1024) + "kb" : "0kb") +
                        " - " + soundboard.status + " - " + (soundboard.lastError || "no error") + " - " + recState + " - loader " + loaders.kind +
                        " - mic level " + Math.round(soundboard.volume * 100) + "%" +
                        (soundboard.track ? ", file level x" + soundboard.track.gain.toFixed(2) + " peak " + soundboard.track.peak.toFixed(2) : ", nothing playing") +
                        " - " + micState + " - " + voiceState;
                    console.log("[soundboard] " + msg + " - " + soundboard.path);
                    sendNotification(msg, false, 10);
                },
            }),
            new ButtonInfo({
                buttonText: "Test Tone",
                isTogglable: false,
                toolTip: "Plays a two-second beep through the voice recorder, so you can tell whether the server route works without any file.",
                method: () => {
                    try {
                        const clipCls = soundboardFindClass("UnityEngine.AudioClip");
                        if (!clipCls) {
                            sendNotification("No AudioClip in this build", false, 6);
                            return;
                        }
                        const rate = 22050, secs = 2, n = rate * secs;
                        const made = soundboardFloatArray(n);
                        const tone = new Float32Array(n);
                        for (let i = 0; i < n; i++)
                            tone[i] = Math.sin(2 * Math.PI * 440 * i / rate) * 0.6;
                        made.base.writeByteArray(tone.buffer);
                        // Create(name, lengthSamples, channels, frequency, stream)
                        const clip = clipCls.method("Create", 5)
                            .invoke(Il2Cpp.string("lilbobs_tone"), n, 1, rate, false);
                        if (!clip || clip.isNull()) {
                            sendNotification("Could not make a clip", false, 6);
                            return;
                        }
                        clip.method("SetData", 2).invoke(made.arr, 0);
                        soundboardStop(true);
                        soundboard.name = "test tone";
                        soundboard.path = "";
                        soundboard.size = n * 4;
                        if (!soundboardToRecorder(clip, secs))
                            soundboardLocally(clip);
                    }
                    catch (e) {
                        console.log("[soundboard] tone: " + e);
                        sendNotification("Tone failed: " + e, false, 6);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Test Local Sound",
                isTogglable: false,
                toolTip: "Plays the last track on this device only, no voice route, so a missing local sound is separated from the server route.",
                method: () => {
                    if (!soundboard.clip && !soundboard.path) {
                        sendNotification("Play a sound first", false, 3);
                        return;
                    }
                    if (soundboard.clip) {
                        const ok = soundboardLocally(soundboard.clip);
                        sendNotification(ok ? "Local sound: playing" : "Local sound: failed (see log)", false, 6);
                        return;
                    }
                    // no decoded clip in hand (the web routes): decode it here, in
                    // blocks over the next frames, and play only locally
                    soundboardStop(true);
                    const started = soundWavStart(soundboard.path, soundboard.name, true) ||
                        soundMp3Start(soundboard.path, soundboard.name, true);
                    sendNotification(started ? "Local test: loading " + soundboard.name : "Local test: not decodable here - see log", false, 6);
                },
            }),
            new ButtonInfo({
                buttonText: "Sound Loop",
                isTogglable: true,
                toolTip: "When a track ends it starts again from its beginning, through the same routes it took - a long chained sound goes back to its first part. Press Stop to end it.",
                enableMethod: () => {
                    soundboard.loop = true;
                    sendNotification("Sound loop on", false, 4);
                },
                disableMethod: () => {
                    soundboard.loop = false;
                    sendNotification("Sound loop off");
                },
            }),
            new ButtonInfo({
                buttonText: "Storage Access",
                isTogglable: false,
                toolTip: "Opens this app's storage settings, so all-files access can be granted and the real Downloads folder becomes readable.",
                method: () => {
                    try {
                        Java.perform(() => {
                            const Intent = Java.use("android.content.Intent");
                            const Uri = Java.use("android.net.Uri");
                            const ctx = Java.use("android.app.ActivityThread").currentApplication().getApplicationContext();
                            const i = Intent.$new("android.settings.MANAGE_APP_ALL_FILES_ACCESS_PERMISSION", Uri.parse("package:" + ctx.getPackageName()));
                            i.addFlags(0x10000000);
                            ctx.startActivity(i);
                        });
                        sendNotification("Grant all files access, then Rescan", false, 6);
                    }
                    catch (e) {
                        console.log("[soundboard] storage settings: " + e);
                        sendNotification("Couldn't open storage settings", false, 6);
                    }
                },
            }),
            new ButtonInfo({
                buttonText: "Scan Info",
                isTogglable: false,
                toolTip: "Says how many files were found and what the walk last failed on.",
                method: () => {
                    const first = soundboard.files[0];
                    sendNotification(soundboard.status + (first ? " - " + first.path : "") + (soundboard.error ? " - " + soundboard.error : "") + (soundboard.lastError ? " - " + soundboard.lastError : ""), false, 10);
                },
            }),
            new ButtonInfo({
                buttonText: "Stop Sound",
                isTogglable: false,
                toolTip: "Stops playback and hands the microphone back.",
                method: () => {
                    soundboardStop();
                    sendNotification("Stopped", false, 2);
                },
            }),
            new ButtonInfo({
                buttonText: "Replay",
                isTogglable: false,
                toolTip: "Plays the last file again.",
                method: () => {
                    if (!soundboard.path) {
                        sendNotification("Nothing played yet", false, 3);
                        return;
                    }
                    soundboardPlay({ path: soundboard.path, name: soundboard.name });
                },
            }),
            new ButtonInfo({
                buttonText: "Mic Route",
                isTogglable: true,
                toolTip: "On: the track is written into the microphone clip the game records from, at that clip's own rate and channel count and levelled to voice, so vanilla players hear it too, and the Volume buttons change it while it plays. Off: it goes out as a clip on the voice channel instead.",
                enableMethod: () => {
                    micRoute.on = true;
                    micRoute.retryAt = 0;
                    const clip = micRouteTarget();
                    sendNotification(clip ? "Mic route on" : "Mic route: no mic clip yet", clip ? 4 : 8);
                },
                disableMethod: () => {
                    micRoute.on = false;
                    micRoute.samples = null;
                    sendNotification("Mic route off", false, 3);
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Server-Sided",
                isTogglable: true,
                toolTip: "On: the clip goes through Photon Voice, so the server relays it and everyone hears it. Off: only you do.",
                enableMethod: () => {
                    soundboard.server = true;
                    sendNotification("Server sided", false, 3);
                },
                disableMethod: () => {
                    soundboard.server = false;
                    sendNotification("Local only", false, 3);
                },
                method: () => { },
            }),
            new ButtonInfo({
                buttonText: "Volume +",
                isTogglable: false,
                toolTip: "Louder through your microphone - the level everyone else hears - 10% a step to 200%, then 50% to 400%. It is applied as the track is written, so it is heard straight away. What you hear here is the file itself, at a fixed level.",
                method: () => {
                    const v = soundboardVolumeStep(true);
                    sendNotification("Mic level " + Math.round(v * 100) + "%", false, 2);
                },
            }),
            new ButtonInfo({
                buttonText: "Volume -",
                isTogglable: false,
                toolTip: "Quieter through your microphone, down to silent for everyone else. What you hear here is the file itself, at a fixed level, so your own ears do not change with it.",
                method: () => {
                    const v = soundboardVolumeStep(false);
                    sendNotification("Mic level " + Math.round(v * 100) + "%", false, 2);
                },
            }),
            new ButtonInfo({
                buttonText: "Next Page",
                isTogglable: false,
                method: () => {
                    const pages = Math.max(1, Math.ceil(soundboard.files.length / SOUND_PAGE_SIZE));
                    soundboard.page = (soundboard.page + 1) % pages;
                    rebuildSoundboard();
                    sendNotification("Page " + (soundboard.page + 1) + "/" + pages, false, 2);
                },
            }),
            new ButtonInfo({
                buttonText: "Prev Page",
                isTogglable: false,
                method: () => {
                    const pages = Math.max(1, Math.ceil(soundboard.files.length / SOUND_PAGE_SIZE));
                    soundboard.page = (soundboard.page + pages - 1) % pages;
                    rebuildSoundboard();
                    sendNotification("Page " + (soundboard.page + 1) + "/" + pages, false, 2);
                },
            }),
        ];
        const CATEGORIES = [
            ["Movement", MOVEMENT], ["Fun", FUN], ["Tag", TAG], ["Rig", RIG], ["Visual", VISUAL], ["FPS", FPS], ["OP", OP],
            ["Master", MASTER], ["Safety", SAFETY], ["Troll", TROLL], ["ESP", ESP], ["Sound", SOUND],
        ];

        const buttonMap = new Map();
        const allMods = [];
        // One place builds a menu entry, so the soundboard can add its own rows
        // once the folder has been scanned.
        function registerMod(title, b) {
            if (!b || b.buttonText.startsWith("Exit "))
                return null; // old in-world navigation buttons
            const tab = MOD_TABS.find(t => t.title === title);
            if (!tab)
                return null;
            buttonMap.set(b.buttonText, b);
            allMods.push(b);
            const entry = {
                name: b.buttonText, tip: b.toolTip ?? "", togglable: b.isTogglable, enabled: false, on: { v: false }, errs: 0,
                run: b.method, enable: b.enableMethod, disable: b.disableMethod,
            };
            entry.src = b;
            tab.mods.push(entry);
            return entry;
        }
        for (const [title, list] of CATEGORIES)
            for (const b of list.filter(Boolean))
                registerMod(title, b);
        // ---- Suggested: the switches every lobby needs -------------------------
        // Built from the entries that are already in the other tabs, by name,
        // and the same entry is put in this one - one switch, not a second
        // copy of it, so it is on in both places at once and off in both.
        const SUGGESTED = [
            "Anti Report",
            "Board Watch",
            "Anti Ban (Host)",
            "Joystick Fly",
            "Noclip Joystick Fly",
            "Long Arms",
            "Speed Boost",
            "Fly",
            "Noclip Fly",
            "Trigger Fly",
            "Noclip Trigger Fly",
            "Iron Man",
            "Noclip Iron Man",
            "Gravity: Low",
            "Ender Pearl",
            "Disconnect",
        ];
        (() => {
            const tab = MOD_TABS.find(t => t.title === "Suggested");
            if (!tab)
                return;
            for (const name of SUGGESTED) {
                for (const other of MOD_TABS) {
                    if (other === tab)
                        continue;
                    const entry = other.mods.find(m => m.name === name);
                    if (entry) {
                        tab.mods.push(entry);
                        break;
                    }
                }
            }
            for (const e of tab.mods)
                if (!e.tip)
                    e.tip = "One of the switches every lobby needs.";
            console.log("[mods] suggested: " + tab.mods.length + " mod(s) from the other tabs");
        })();
        // ---- the tab each of these belongs in --------------------------------
        // The snowballs are toys and the troll weapons are trolls. Each entry is
        // moved, not copied: it is taken out of the tab it was written in and
        // put in the tab it belongs in, so one switch is on in one place and
        // off in one place - a copy would leave two of them.
        const MOVED = [
            ["Fun", ["Snowball Rate", "Snowball Power", "Snowball Crotch Spam", "Snowball Gun", "Snowballs Info",
                "Snowballs Everywhere", "Big Snowballs", "Snowball Spam"]],
            ["Troll", ["Fling Gun", "Crash Gun", "Kick Gun", "Kick Info", "Crash All"]],
        ];
        (() => {
            for (const [title, names] of MOVED) {
                const tab = MOD_TABS.find(t => t.title === title);
                if (!tab)
                    continue;
                for (const name of names) {
                    if (tab.mods.some(m => m.name === name))
                        continue;
                    for (const other of MOD_TABS) {
                        if (other === tab)
                            continue;
                        const at = other.mods.findIndex(m => m.name === name);
                        if (at < 0)
                            continue;
                        tab.mods.push(other.mods.splice(at, 1)[0]);
                        break;
                    }
                }
            }
            console.log("[mods] moved: the snowballs to Fun, the troll weapons to Troll");
        })();
        // The fixed soundboard rows stay; the file rows are rebuilt per page.
        function rebuildSoundboard() {
            const tab = MOD_TABS.find(t => t.title === "Sound");
            if (!tab)
                return;
            for (let i = tab.mods.length - 1; i >= 0; i--)
                if (tab.mods[i].file) {
                    // the old page's rows are dropped from the shared lists too,
                    // or every rescan piles them up for as long as the menu runs
                    const gone = tab.mods.splice(i, 1)[0];
                    const at = allMods.indexOf(gone);
                    if (at >= 0)
                        allMods.splice(at, 1);
                    if (buttonMap.get(gone.name) === gone.src)
                        buttonMap.delete(gone.name);
                }
            const files = soundboard.files;
            const pages = Math.max(1, Math.ceil(files.length / SOUND_PAGE_SIZE));
            if (soundboard.page >= pages)
                soundboard.page = pages - 1;
            if (soundboard.page < 0)
                soundboard.page = 0;
            const from = soundboard.page * SOUND_PAGE_SIZE;
            const to = Math.min(files.length, from + SOUND_PAGE_SIZE);
            for (let i = from; i < to; i++) {
                const f = files[i];
                const label = f.name.length > 30 ? f.name.slice(0, 27) + "..." : f.name;
                const entry = registerMod("Sound", new ButtonInfo({
                    buttonText: label,
                    isTogglable: false,
                    toolTip: f.name + " - " + f.path,
                    method: () => soundboardPlay(f),
                }));
                if (entry)
                    entry.file = f.path;
            }
        }
        // Look at the folder at load, and start with server-sided on.
        try {
            soundboardScan();
            rebuildSoundboard();
            const serverEntry = MOD_TABS.find(t => t.title === "Sound").mods.find(e => e.name === "Server-Sided");
            if (serverEntry) {
                serverEntry.enabled = true;
                serverEntry.on.v = true;
            }
        }
        catch (e) {
            console.log("[soundboard] scan at load failed: " + e);
        }
        const getIndex = (t) => buttonMap.get(t);
        // keep ButtonInfo.enabled in sync with the checkbox state (the frame loop reads ButtonInfo.enabled)
        function syncEnabled() {
            for (const tab of MOD_TABS)
                for (const e of tab.mods)
                    e.src.enabled = e.togglable && e.enabled;
        }
        // ---- per-frame driver (same hook point the original client used) --------
        // Interceptor.attach, not method.implementation: a replacement body that
        // then calls the same method back goes through the trampoline the
        // replace just installed, so every frame recursed into itself and the
        // game died on the first frame after the menu loaded. attach lets the
        // original run and does the tick behind it.
        //
        // The method is looked up in the frame loop, not once here. It was read
        // once at load, and the menu is often injected before the game has built
        // GTPlayer: the handle came back null, no hook was installed, and from
        // then on every mod was silent - the switches went on and nothing
        // happened - while the menu itself drew perfectly. It is now attached as
        // soon as the class answers one, and the hook is installed exactly once.
        let driverHooked = false;
        let driverMissLogged = false;
        let lastModFrameMs = -1;
        // The clock is read on every frame, and each read was a name search
        // down UnityEngine.Time's method list - twice a frame for methods that
        // never move. Resolved once here, and the frame keeps its own time if
        // this build names them differently.
        const dtMethod = Time ? Time.tryMethod("get_deltaTime", 0) : null;
        const timeMethod = Time ? Time.tryMethod("get_time", 0) : null;
        function attachModDriver() {
            if (driverHooked)
                return true;
            // GTPlayerClass is already either GorillaLocomotion.GTPlayer or the
            // plain Player this build renamed it to. GorillaTagger is the other
            // per-frame MonoBehaviour that always exists, so it is the fallback
            // when a build has stripped the player's own Update. Both are single
            // objects in the scene, so neither can tick the mods twice a frame -
            // VRRig deliberately is not a candidate, since one of those exists
            // per player and the mods would then run once for every rig in the
            // room.
            const candidates = [GTPlayerClass, GorillaTaggerClass];
            for (const k of candidates) {
                if (!k)
                    continue;
                let m = null;
                try {
                    m = k.tryMethod("LateUpdate", 0) ?? k.tryMethod("Update", 0);
                }
                catch (_) { }
                if (!m)
                    continue;
                try {
                    Interceptor.attach(m.virtualAddress, { onLeave() { modFrame(); } });
                    driverHooked = true;
                    log("frame driver: " + k.name + "." + m.name);
                    return true;
                }
                catch (e) {
                    log("frame driver hook failed on " + k.name + ": " + e);
                }
            }
            if (!driverMissLogged) {
                driverMissLogged = true;
                log("frame driver: no player class yet - retrying until the game builds one");
            }
            return false;
        }
        // One frame of every mod. This body used to live inline as the hook's
        // onLeave, installed once at load; it is a named function now so the
        // hook can be attached late, as soon as the game has a player to hook.
        // A map change is a scene load. Every rig, the player and the objects
        // the mods hold are rebuilt for it, and the mods reading them through
        // that is the hitch when you swap map to map. The frame is left alone
        // for a moment after a room change - not a leave, which has its own
        // quiet. This lives here, in the block the frame runs in, and not with
        // the lobby loop: the other block's copy is not in this one's scope.
        let mapQuietUntil = 0;
        globalThis.__modsMapQuiet = (ms) => {
            mapQuietUntil = Date.now() + (ms || 1500);
        };
        function modFrame() {
                    // The hook is attached to one method, but a build can call
                    // that method more than once in a millisecond (a LateUpdate
                    // that also runs from a fixed tick). Running every mod twice
                    // per frame would double every force and every RPC, so a
                    // repeat inside the same millisecond is dropped.
                    const nowMs = Date.now();
                    if (nowMs === lastModFrameMs)
                        return;
                    lastModFrameMs = nowMs;
                    // a map change is a scene load: the rigs, the player and
                    // the objects the mods read are rebuilt for it, so nothing
                    // runs for a moment after one. That is the hitch when
                    // swapping map to map.
                    if (Date.now() < mapQuietUntil)
                        return;
                    // after a leave the lobby the mods were reading is gone:
                    // every mod, and every read of the rigs and the player, is
                    // skipped until the game has landed in the next scene. This
                    // is what took the app down when the leave was made while
                    // the mods kept running through it.
                    try {
                        if (globalThis.__menuQuiet && globalThis.__menuQuiet())
                            return;
                    }
                    catch (_) { }
                    // the crash report names the phase this frame was in
                    globalThis.__step = "input";
                    try {
                    const poller = getPoller();
            if (poller != null)
                // one guarded block: a field this build renamed leaves the
                // inputs stale instead of ending the frame before the mods run
                try {
                leftPrimary = poller.field("leftControllerPrimaryButton").value;
                leftSecondary = poller.field("leftControllerSecondaryButton").value;
                rightPrimary = poller.field("rightControllerPrimaryButton").value;
                rightSecondary = poller.field("rightControllerSecondaryButton").value;
                leftGrab = poller.field("leftGrab").value;
                rightGrab = poller.field("rightGrab").value;
                leftTrigger = poller.field("leftControllerIndexFloat").value > 0.5;
                rightTrigger = poller.field("rightControllerIndexFloat").value > 0.5;
                }
                catch (e) {
                    errOnce("input fields", e);
                }
            try {
                if (dtMethod)
                    deltaTime = dtMethod.invoke();
                if (timeMethod)
                    time = timeMethod.invoke();
            }
            catch (_) { }
            frameCount++;
            // every step below is guarded on its own. A throw in one of them
            // used to end this frame before the mods ran, which left every mod
            // doing nothing while the menu itself kept opening.
            try {
                syncEnabled();
            }
            catch (e) {
                errOnce("syncEnabled", e);
            }
            // safety: keep the networked rig out of tag range, and pull yourself
            // back out of the infection list for a moment after enabling it
            if (safetyState.antiTag)
                try {
                    safetyHidePosition();
                }
                catch (e) {
                    errOnce("anti tag", e);
                }
            if (time < safetyState.noTagUntil && frameCount % 5 === 0)
                try {
                    safetyUntagSelf();
                }
                catch (e) {
                    errOnce("untag self", e);
                }
            // soundboard: the clip request finishes on Unity's side
            globalThis.__step = "soundboard";
            try {
                soundboardPoll();
            }
            catch (e) {
                errOnce("soundboard", e);
            }
            globalThis.__step = "mic route";
            try {
                micRoutePoll();
            }
            catch (e) {
                errOnce("mic route", e);
            }
            // the kicks the gun and Crash All asked for: host first, one player
            // at a time, on the frame the host lands
            globalThis.__step = "kick queue";
            try {
                kickTick();
            }
            catch (e) {
                errOnce("kick queue", e);
            }
            // Tag All: one player a frame, not all of them in one frame
            globalThis.__step = "tag all";
            try {
                tagAllTick();
            }
            catch (e) {
                errOnce("tag all", e);
            }
            // the saved "All Cosmetics (Server)" choice, applied once
            globalThis.__step = "all cosmetics";
            try {
                globalThis.__allCosmeticsBoot && globalThis.__allCosmeticsBoot();
                globalThis.__allCosmeticsTick && globalThis.__allCosmeticsTick();
            }
            catch (e) {
                errOnce("all cosmetics", e);
            }
            // the host kept, and the room kept closed (Anti Ban)
            globalThis.__step = "lockdown";
            try {
                lockdownTick();
            }
            catch (e) {
                errOnce("lockdown", e);
            }
            // anyone on or near a report button
            globalThis.__step = "anti report";
            try {
                antiReportTick();
            }
            catch (e) {
                errOnce("anti report", e);
            }
            // a snowball stuck in the hand with no room to throw it from
            globalThis.__step = "snowball unstick";
            try {
                snowballUnstickTick();
            }
            catch (e) {
                errOnce("snowball unstick", e);
            }
            globalThis.__step = "bots";
            try {
                botsTick();
            }
            catch (e) {
                errOnce("bots", e);
            }
            globalThis.__step = "tag look";
            try {
                tagLookTick();
            }
            catch (e) {
                errOnce("tagged look tick", e);
            }
            globalThis.__step = "gun cleanup";
            try {
                if (GunPointer != null) {
                    if (!(GunPointer.method("get_activeSelf").invoke())) {
                        Destroy(GunPointer);
                        GunPointer = null;
                    }
                    else
                        GunPointer.method("SetActive").invoke(false);
                }
                let lineObj = GunLine != null ? GunLine.method("get_gameObject").invoke() : null;
                if (lineObj != null) {
                    if (!(lineObj.method("get_activeSelf").invoke())) {
                        Destroy(lineObj);
                        GunLine = null;
                    }
                    else
                        lineObj.method("SetActive").invoke(false);
                }
            }
            catch { }
            // a paused mod is one the last lobby leave stopped; nothing else
            // keeps a mod from running
            for (const tab of MOD_TABS) {
                for (const e of tab.mods) {
                    if (e.paused || !e.togglable || !e.enabled || !e.run)
                        continue;
                    // the crash report names the mod it was in, so a native fault
                    // points at one mod instead of the whole menu
                    globalThis.__step = "mod " + e.name;
                    try {
                        const runAt = Date.now();
                        e.run();
                        // a run that worked clears the streak
                        e.errs = 0;
                        globalThis.__step = "";
                        // a mod that eats the frame names itself into the log,
                        // once every five seconds - which is how the lag is
                        // found without a profiler
                        const runMs = Date.now() - runAt;
                        if (runMs > 8) {
                            const last = e.slowAt || 0;
                            if (nowMs - last > 5000) {
                                e.slowAt = nowMs;
                                console.log("[mods] " + e.name + " is slow: " + runMs + " ms");
                            }
                        }
                    }
                    catch (error) {
                        globalThis.__step = "";
                        if (e.errs++ < 3)
                            console.log("[mods] " + e.name + " error: " + error);
                    }
                }
            }
            // the game's own LateUpdate already ran: attach calls back after it
            // ---- CI: poll current room name every ~60 frames ----
            if (frameCount % 60 === 0) {
                globalThis.__step = "room name";
                try {
                    CI.currentRoom.v = roomName();
                }
                catch {
                    CI.currentRoom.v = "";
                }
            }
            // a frame that ate the budget names the phase it was in: this is
            // the line that says what the lag is, without a profiler
            try {
                const frameMs = Date.now() - nowMs;
                if (frameMs > 20)
                    console.log("[Lilbobs] slow frame: " + frameMs + " ms in " +
                        (globalThis.__step || "frame"));
            }
            catch (_) { }
            // Ghost Monkey: press B (rightSecondary) to toggle
            const btn = getIndex("Ghost Monkey");
            if (btn?.enabled) {
                if (rightSecondary && !previousGhostMonkeyToggle) {
                    previousGhostMonkeyToggle = true;
                    if (ghostMonkeyRigPos == null) {
                        // the rig can be gone for a frame across a lobby change
                        try {
                            if (LocalRig && !LocalRig.handle.isNull()) {
                                ghostMonkeyRigPos = posOf(LocalRig);
                                ghostMonkeyRigRot = getTransform(LocalRig).method("get_rotation").invoke();
                                ghostMonkeyNetRig = GorillaTagger.method("get_myVRRig").invoke();
                            }
                        }
                        catch (e) {
                            ghostMonkeyRigPos = null;
                            ghostMonkeyRigRot = null;
                            ghostMonkeyNetRig = null;
                        }
                    }
                    else {
                        ghostMonkeyRigPos = null;
                        ghostMonkeyRigRot = null;
                        ghostMonkeyNetRig = null;
                    }
                }
                else if (!rightSecondary) {
                    previousGhostMonkeyToggle = false;
                }
            }
            else if (ghostMonkeyRigPos != null) {
                ghostMonkeyRigPos = null;
                ghostMonkeyRigRot = null;
                ghostMonkeyNetRig = null;
            }
            if (btn?.enabled && ghostMonkeyRigPos != null) {
                globalThis.__step = "ghost monkey";
                // the rig can be gone for a frame across a lobby change, and this
                // ran unguarded: the throw took the rest of the frame with it
                try {
                    // the rig can be gone for a frame across a lobby change, so
                    // every part of this is only run when all three handles are
                    // still there. A return here would have cut the frame short.
                    if (LocalRig && !LocalRig.handle.isNull() && ghostMonkeyRigRot) {
                        LocalRig.method("set_enabled").invoke(false);
                        getTransform(LocalRig).method("set_position").invoke(ghostMonkeyRigPos);
                        getTransform(LocalRig).method("set_rotation").invoke(ghostMonkeyRigRot);
                        serialize();
                        LocalRig.method("set_enabled").invoke(true);
                        try {
                            LocalRig.method("set_syncPos").invoke(ghostMonkeyRigPos);
                        }
                        catch (e) { }
                        if (ghostMonkeyNetRig != null) {
                            try {
                                ghostMonkeyNetRig.method("set_syncPos").invoke(ghostMonkeyRigPos);
                            }
                            catch (e) { }
                        }
                        sendAllOutgoing();
                    }
                }
                catch (e) {
                    errOnce("ghost monkey", e);
                }
            }
            }
                    catch (e) {
                        console.log("[mods] frame error: " + e);
                    }
        }
        // Attached here, and again from the frame loop until the game has a
        // player class to hook: injecting before the game builds GTPlayer used
        // to mean no driver at all, and every mod stayed dead for the session.
        attachModDriver();
        // ---- anti crash: on from the first frame ------------------------------
        // A crash sent to this client arrives as an RPC, and its name is all
        // this client sees of it: kick, ban, disconnect or crash. PhotonView.RPC
        // is the way one arrives, so it is hooked here, at load, before any
        // button can be pressed - a drop that has already landed cannot be
        // undone, so this is the one protection that must not wait for a toggle.
        try {
            const antiCrashPv = clsAny(PhotonUnityNetworking, "Photon.Pun.PhotonView");
            const antiCrashM = antiCrashPv ? antiCrashPv.tryMethod("RPC", 3) : null;
            if (antiCrashM) {
                const antiCrashOrig = antiCrashM.implementation;
                antiCrashM.implementation = function (...args) {
                    try {
                        const name = String(args[0] ?? "");
                        if (/kick|ban|disconnect|crash/i.test(name)) {
                            console.log("[mods] anti crash: dropped " + name);
                            return undefined;
                        }
                    }
                    catch (_) { }
                    return antiCrashOrig.apply(this, args);
                };
                console.log("[mods] anti crash: on (PhotonView.RPC, always)");
            }
            else {
                console.log("[mods] anti crash: no PhotonView.RPC in this build");
            }
        }
        catch (e) {
            console.log("[mods] anti crash: " + e);
        }
        console.log("[mods] loaded " + allMods.length + " mods");
        // Custom boards and the motd text: this whole section is optional, so an
        // object path that differs on this build only loses the boards.
        try {
            let boardIndex = 0;
            const forest = getTransform(getObject("Environment Objects/LocalObjects_Prefab/TreeRoom"));
            const childCount = forest.method("get_childCount").invoke();
            for (let i = 0; i < childCount; i++) {
                const child = forest.method("GetChild").invoke(i);
                const gameObject = child.method("get_gameObject").invoke();
                if (gameObject.method("get_name").invoke().toString().includes("UnityTempFile")) {
                    boardIndex++;
                    if (boardIndex == 6) {
                        // A copy of the board's own material, not
                        // CreateWithShader(UberShader): when the shader lookup
                        // came back null this called CreateWithShader with a null
                        // shader, which dereferences it natively and takes the
                        // game down. A copy always carries a real shader.
                        const boardRenderer = getComponent(gameObject, Renderer);
                        const existing = boardRenderer ? boardRenderer.method("get_material").invoke() : null;
                        if (existing && !existing.isNull()) {
                            boardMaterial = Material.new();
                            try {
                                boardMaterial.method(".ctor", 1).overload("UnityEngine.Material").invoke(existing);
                            }
                            catch (_) {
                                if (!UberShader)
                                    throw new Error("no board shader in this build");
                                Material.method("CreateWithShader").invoke(boardMaterial, UberShader);
                            }
                            boardRenderer.method("set_material").invoke(boardMaterial);
                            boardMaterial.method("set_color").invoke([0.55, 1.0, 0.0, 1.0]); // lime, independent of the menu's own color
                        }
                        break;
                    }
                }
            }
            const modCount = allMods.length;
            const motdTitle = getComponent(getObject("Environment Objects/LocalObjects_Prefab/TreeRoom/motdHeadingText"), TextMeshPro);
            motdTitle.method("set_text").invoke(Il2Cpp.string("Welcome to Lilbobs Client"));
            const motdText = getComponent(getObject("Environment Objects/LocalObjects_Prefab/TreeRoom/motdBodyText"), TextMeshPro);
            motdText.method("set_fontSize").invoke(100);
            motdText.method("set_text").invoke(Il2Cpp.string(`Welcome to Lilbobs Client. There are a total of <b>${modCount}</b> mods on this menu. This menu runs completely standalone. <color=red>Using this menu may get you banned.</color> That's your responsibility.`));
            // Rewrite the official "Welcome to Gorilla Tag" / "Gorilla Code of Conduct" board.
            // Its exact object path isn't known here, so this finds it by matching its text
            // instead of a hardcoded path, same as the custom board above.
            try {
                // Fragments of the original rule lines, in case the board is built from several
                // separate text objects rather than one block - each matching object is cleared
                // so nothing from the original rules is left over.
                const leftoverRuleFragments = ["NO RACISM", "NO CHEATS OR MODS", "DO NOT HARASS",
                    "DO NOT TROLL", "PLEASE BE", "IF SOMEONE IS BREAKING"];
                const allTexts = Object.method("FindObjectsOfType").inflate(TextMeshPro).invoke();
                for (let i = 0; i < allTexts.length; i++) {
                    const textObject = allTexts.get(i);
                    let current = "";
                    try {
                        current = textObject.method("get_text").invoke().toString();
                    }
                    catch (_) {
                        continue;
                    }
                    const upper = current.toUpperCase();
                    if (upper.includes("WELCOME TO GORILLA TAG")) {
                        textObject.method("set_text").invoke(Il2Cpp.string("WELCOME TO LILBOBS CLIENT!"));
                        try {
                            textObject.method("set_fontSize").invoke(36);
                        }
                        catch (_) { }
                        try {
                            textObject.method("set_enableAutoSizing").invoke(false);
                        }
                        catch (_) { }
                    }
                    else if (upper.includes("GORILLA CODE OF CONDUCT")) {
                        textObject.method("set_text").invoke(Il2Cpp.string(`LILBOBS CLIENT

-No leaking this menu
`));
                        try {
                            textObject.method("set_fontSize").invoke(28);
                        }
                        catch (_) { }
                        try {
                            textObject.method("set_enableAutoSizing").invoke(false);
                        }
                        catch (_) { }
                    }
                    else if (leftoverRuleFragments.some(fragment => upper.includes(fragment))) {
                        // A leftover rule line living in its own text object - clear it.
                        textObject.method("set_text").invoke(Il2Cpp.string(""));
                    }
                }
            }
            catch (e) {
                console.log("[Lilbobs Client] Welcome/Code of Conduct board rewrite failed: " + e);
            }
        }
        catch (e) {
            console.log("[Lilbobs Client] boards/motd rewrite failed: " + e);
        }
        // ---- expose CI to REPL (ci.joinRoom / ci.setName / etc.) ----
        globalThis.ci = {
            joinRoom: (r) => CI.doJoinRoom && CI.doJoinRoom(r),
            setName: (n) => CI.doSetName && CI.doSetName(n),
            leaveRoom: () => CI.doLeaveRoom && CI.doLeaveRoom(),
            queueDef: () => CI.doQueueDef && CI.doQueueDef(),
            queueMini: () => CI.doQueueMini && CI.doQueueMini(),
            queueComp: () => CI.doQueueComp && CI.doQueueComp(),
            readScreen: () => CI.doReadScreen ? CI.doReadScreen() : "",
            status: () => CI.doStatus && CI.doStatus(),
            // direct field access for text input via REPL
            roomInput: CI.roomInput,
            nameInput: CI.nameInput,
        };
        console.log("[CI] API ready: ci.joinRoom('ROOM') | ci.setName('NAME') | ci.leaveRoom() | ci.queueDef/Mini/Comp() | ci.readScreen() | ci.status()");
        // ---- handed to the menu block -------------------------------------
        // The menu half of this script is its own Il2Cpp.perform block, so the
        // few things it needs from here are published on globalThis. Calling them
        // directly from that block threw on the first frame, and the menu never
        // opened because of it.
        globalThis.__modsGlobalsFrame = globalsFrame;
        // the hand transforms, for the pointer: handed over so the menu can be
        // pointed at with the right controller even when the hands are not found
        // by name, and read live so a re-looked-up hand is used
        globalThis.__modsLeftHand = () => leftHandTransform;
        globalThis.__modsRightHand = () => rightHandTransform;
        globalThis.__modsRoomName = roomName;
        globalThis.__modsPoller = getPoller;
        globalThis.__modsRoomReset = () => {
            rigListCache = null;
            rigListAt = 0;
            lockTarget = null;
            gunLocked = false;
            globalsReady = false;
            // the body the no-clip fly was driving was rebuilt with the room:
            // its collisions come back on, and the count starts again
            try {
                noclipRestore();
            }
            catch (_) { }
            // the board points and the rigs the anti-report watch read belonged
            // to the room that was just left: they are looked up again in
            // whichever room comes next, and the watch stays armed
            antiReport.points = [];
            // the board of the room that was just left is not on the next
            // room's scoreboard yet: the scan waits two seconds for it, so
            // nothing from the lobby that was freed is read
            antiReport.nextScan = frameCount + 120;
            antiReport.rigs = [];
            antiReport.nextRigs = 0;
            // a press that was being resolved goes with that room, and the
            // press hook's own last actor with it
            reportPress.rig = null;
            reportPress.actor = 0;
            reportPress.at = 0;
            // each class is asked again in the next room: the board there may
            // be the one this room did not carry
            antiReport.misses = {};
            // the objects of the room just left go with it: their handles are
            // not used in the next one
            antiReport.anchors = new Map();
            antiReport.moving = {};
            // anything borrowed from the room that was just left goes with it,
            // so nothing from it is used in the next one
            tagLookUntil = 0;
            tagLookMat = null;
            tagLookRig = null;
            flyVel[0] = flyVel[1] = flyVel[2] = 0;
            // sound: stop cleanly while the recorder is still there, so the next
            // room records the microphone instead of the clip that was playing,
            // then drop every handle that belonged to the room that just went
            try {
                soundboardStop();
            }
            catch (_) { }
            soundboard.recorder = null;
            soundboard.audio = null;
            micRoute.clip = null;
        };
    }
    catch (e) {
        MOD_ERROR = String(e);
        console.log("[mods] LOAD FAILED: " + e);
    }
});

Il2Cpp.perform(() => {
    // A throw while this block sets itself up used to leave the menu simply not
    // opening, with nothing said about it. Now the error is named on a line.
    try {
    const log = (m) => console.log("[imgui] " + m);
    log("setup: start");
    const _errs = new Set();
    function errOnce(tag, e) {
        const k = tag + ": " + e;
        if (!_errs.has(k)) {
            _errs.add(k);
            log(k);
        }
    }
    let _excHook = null;
    globalThis.rrexc = (on = true) => {
        if (!on) {
            if (_excHook) {
                _excHook.detach();
                _excHook = null;
            }
            return false;
        }
        if (_excHook)
            return true;
        try {
            const cxa = Il2Cpp.module.findExportByName("__cxa_throw") ?? Module.findGlobalExportByName("__cxa_throw");
            if (cxa)
                _excHook = Interceptor.attach(cxa, function (args) {
                    try {
                        const ex = new Il2Cpp.Object(args[0].readPointer());
                        let msg = "";
                        try {
                            const f = ex.tryField("_message");
                            msg = f?.value?.content ?? "";
                        }
                        catch { }
                        log("C# exception: " + ex.class.name + (msg ? ": " + msg : ""));
                    }
                    catch { }
                });
        }
        catch (e) {
            log("rrexc: " + e);
        }
        return !!_excHook;
    };
    function needAsm(name) {
        const a = Il2Cpp.domain.tryAssembly(name);
        if (!a)
            throw new Error("[imgui] LOAD FAILED: assembly " + name + " not in this game");
        return a.image;
    }
    function need(img, name) {
        const k = img.tryClass(name);
        if (!k)
            throw new Error("[imgui] LOAD FAILED: class " + name + " not in " + img.name + " (stripped?)");
        return k;
    }
    const asmCS = Il2Cpp.domain.tryAssembly("Assembly-CSharp")?.image ?? null;
    const asmCore = needAsm("UnityEngine.CoreModule");
    const asmPhys = Il2Cpp.domain.tryAssembly("UnityEngine.PhysicsModule")?.image ?? null;
    const asmUIM = needAsm("UnityEngine.UIModule");
    const asmUI = needAsm("UnityEngine.UI");
    const asmText = needAsm("UnityEngine.TextRenderingModule");
    const GameObject = need(asmCore, "UnityEngine.GameObject");
    const UEObject = need(asmCore, "UnityEngine.Object");
    const Vector3 = need(asmCore, "UnityEngine.Vector3");
    const Vector2 = need(asmCore, "UnityEngine.Vector2");
    const Quaternion = need(asmCore, "UnityEngine.Quaternion");
    const ColorCls = need(asmCore, "UnityEngine.Color");
    const Renderer = need(asmCore, "UnityEngine.Renderer");
    const Shader = need(asmCore, "UnityEngine.Shader");
    const Resources = need(asmCore, "UnityEngine.Resources");
    const Collider = asmPhys ? asmPhys.tryClass("UnityEngine.Collider") : null;
    const TransformCls = need(asmCore, "UnityEngine.Transform");
    const Canvas = need(asmUIM, "UnityEngine.Canvas");
    const CanvasScaler = need(asmUI, "UnityEngine.UI.CanvasScaler");
    const UIText = need(asmUI, "UnityEngine.UI.Text");
    const Font = need(asmText, "UnityEngine.Font");
    const Camera = asmCore.tryClass("UnityEngine.Camera");
    function hookMethodOf(k) {
        for (const n of PLAYER_HOOK_METHODS) {
            const m = k.tryMethod(n, 0);
            if (m)
                return m;
        }
        return null;
    }
    function findClassAnywhere(name) {
        const k = asmCS ? asmCS.tryClass(name) : null;
        if (k)
            return k;
        for (const a of Il2Cpp.domain.assemblies) {
            try {
                const c = a.image.tryClass(name);
                if (c)
                    return c;
            }
            catch { }
        }
        return null;
    }
    const _SKIP_ASM = /^(mscorlib|netstandard|System|Mono\.|UnityEngine|Unity\.|Newtonsoft)/;
    globalThis.rrfind = (pattern = "player|rig|locomotion|avatar|character", max = 40) => {
        const re = new RegExp(pattern, "i");
        let n = 0;
        for (const a of Il2Cpp.domain.assemblies) {
            if (_SKIP_ASM.test(a.name))
                continue;
            let classes = [];
            try {
                classes = a.image.classes;
            }
            catch {
                continue;
            }
            for (const k of classes) {
                try {
                    if (k.name.includes("<") || !re.test(k.name))
                        continue;
                    const upd = PLAYER_HOOK_METHODS.filter(m => { try {
                        return !!k.tryMethod(m, 0);
                    }
                    catch {
                        return false;
                    } });
                    const hands = [];
                    try {
                        for (const f of k.fields)
                            if (!f.isStatic && /hand|controller|anchor|eye|head/i.test(f.name))
                                hands.push(f.name);
                    }
                    catch { }
                    try {
                        for (const m of k.methods)
                            if (/^get_.*(hand|controller|anchor|eye|head)/i.test(m.name))
                                hands.push(m.name);
                    }
                    catch { }
                    console.log("  " + a.name + " :: " + k.type.name + "  [" + upd.join("/") + "]" + (hands.length ? "  " + hands.slice(0, 6).join(", ") : ""));
                    if (++n >= max)
                        return n + " shown";
                }
                catch { }
            }
        }
        return n + " found";
    };
    let PlayerCls = null;
    for (const n of PLAYER_CLASS_CANDIDATES) {
        const k = findClassAnywhere(n);
        if (k && hookMethodOf(k)) {
            PlayerCls = k;
            break;
        }
    }
    function M(o, name, argc) {
        const cache = o.__m ?? (o.__m = Object.create(null));
        const key = name + "#" + argc;
        let m = cache[key];
        if (m === undefined) {
            try {
                m = o.method(name, argc);
                m.__fails = 0;
            }
            catch (e) {
                errOnce(name, e);
                m = null;
            }
            cache[key] = m;
        }
        return m;
    }
    const paused = (m) => !!m.__until && Date.now() < m.__until;
    function call(obj, name, ...args) {
        const m = obj ? M(obj, name, args.length) : null;
        if (!m || paused(m))
            return null;
        try {
            const r = m.invoke(...args);
            m.__fails = 0;
            return r;
        }
        catch (e) {
            errOnce(name, e);
            if (++m.__fails >= 3) {
                m.__fails = 0;
                m.__until = Date.now() + 3000;
                if (!m.__warned) {
                    m.__warned = true;
                    log(name + " keeps failing (scene change?) - pausing it 3s at a time");
                }
            }
            return null;
        }
    }
    function get3(t, name) {
        const m = t ? M(t, name, 0) : null;
        if (!m || paused(m))
            return null;
        try {
            return xyz(m.invoke());
        }
        catch {
            return null;
        }
    }
    function keep(o) { try {
        o.ref(false);
    }
    catch { } return o; }
    function protectAsset(o) {
        try {
            o.method("set_hideFlags", 1).invoke(61);
        }
        catch { }
        try {
            persist(o);
        }
        catch { }
        return keep(o);
    }
    let cachedPtrOff = -2;
    function alive(o) {
        if (!o)
            return false;
        try {
            if (o.isNull())
                return false;
        }
        catch {
            return false;
        }
        if (cachedPtrOff === -2) {
            try {
                cachedPtrOff = UEObject.field("m_CachedPtr").offset;
            }
            catch {
                cachedPtrOff = -1;
            }
        }
        if (cachedPtrOff < 0)
            return true;
        try {
            return !o.handle.add(cachedPtrOff).readPointer().isNull();
        }
        catch {
            return false;
        }
    }
    const ddolM = UEObject.tryMethod("DontDestroyOnLoad", 1);
    function persist(go) { if (ddolM && go) {
        try {
            ddolM.invoke(go);
        }
        catch (e) {
            errOnce("DontDestroyOnLoad", e);
        }
    } }
    function destroy(o) { try {
        if (o && !o.isNull())
            UEObject.method("Destroy", 1).invoke(o);
    }
    catch { } }
    function vt(klass, floats) {
        const p = Memory.alloc(floats.length * 4);
        for (let i = 0; i < floats.length; i++)
            p.add(i * 4).writeFloat(floats[i]);
        return new Il2Cpp.ValueType(p, klass.type);
    }
    let structArrays = false, structProbed = false;
    const v3 = (x, y, z) => structArrays ? [x, y, z] : vt(Vector3, [x, y, z]);
    const v2 = (x, y) => structArrays ? [x, y] : vt(Vector2, [x, y]);
    const qt = (q) => structArrays ? q : vt(Quaternion, q);
    const col = (c) => structArrays ? c : vt(ColorCls, c);
    function probeStructArrays(t) {
        if (structProbed)
            return;
        structProbed = true;
        try {
            const set = M(t, "set_localPosition", 1), get = M(t, "get_localPosition", 0);
            if (set && get) {
                set.invoke([1.25, -2.5, 3.75]);
                const r = xyz(get.invoke());
                structArrays = Math.abs(r[0] - 1.25) < 1e-4 && Math.abs(r[1] + 2.5) < 1e-4 && Math.abs(r[2] - 3.75) < 1e-4;
            }
        }
        catch {
            structArrays = false;
        }
        try {
            M(t, "set_localPosition", 1).invoke(v3(0, 0, 0));
        }
        catch { }
        log("struct arguments: " + (structArrays ? "plain arrays (fast path)" : "ValueType"));
    }
    function xyz(v) {
        return [v.handle.readFloat(), v.handle.add(4).readFloat(), v.handle.add(8).readFloat()];
    }
    function bindTo(m, obj) {
        if (typeof m.bind === "function")
            return m.bind(obj);
        if (typeof m.withHolder === "function")
            return m.withHolder(obj);
        return null;
    }
    function typedOverload(klass, name) {
        for (const m of klass.methods)
            if (m.name === name && m.parameterCount === 1 && m.parameters[0].type.name === "System.Type")
                return m;
        return null;
    }
    const _compStrategy = {};
    function componentCall(name, go, klass) {
        const strategies = [
            () => { const m = go.method(name, 1); if (m.parameters[0].type.name !== "System.Type")
                throw 0; return m.invoke(klass.type.object); },
            () => { const b = bindTo(typedOverload(GameObject, name), go); if (!b)
                throw 0; return b.invoke(klass.type.object); },
            () => go.method(name, 0).inflate(klass).invoke(),
        ];
        const known = _compStrategy[name];
        if (known !== undefined) {
            try {
                return strategies[known]();
            }
            catch (e) {
                errOnce(name + "(" + klass.name + ")", e);
                return null;
            }
        }
        for (let i = 0; i < strategies.length; i++) {
            try {
                const r = strategies[i]();
                if (r && !r.isNull()) {
                    _compStrategy[name] = i;
                    return r;
                }
            }
            catch { }
        }
        errOnce(name, "no calling style worked for " + klass.name);
        return null;
    }
    const getComp = (go, k) => componentCall("GetComponent", go, k);
    const addComp = (go, k) => componentCall("AddComponent", go, k);
    function newGO(name) {
        try {
            const go = GameObject.new();
            try {
                go.method("set_name", 1).invoke(Il2Cpp.string(name));
            }
            catch { }
            return keep(go);
        }
        catch (e) {
            errOnce("GameObject.new", e);
        }
        const go = GameObject.method("CreatePrimitive", 1).invoke(3);
        const r = getComp(go, Renderer);
        if (r)
            call(r, "set_enabled", false);
        if (Collider)
            destroy(getComp(go, Collider));
        return keep(go);
    }
    let menuShader = null;
    let font = null;
    let fontVer = 0;
    let loadedFonts = [];
    let resReady = false;
    function initResources() {
        if (resReady)
            return;
        // resReady is only set once everything below has run: a failure now
        // retries on the next frame instead of leaving the menu fontless for
        // the rest of the session.
        for (const sn of ["GUI/Text Shader", "UI/Default", "Hidden/Internal-Colored", "Unlit/Color"]) {
            try {
                const s = Shader.method("Find").invoke(Il2Cpp.string(sn));
                if (s && !s.isNull()) {
                    menuShader = keep(s);
                    log("shader: " + sn);
                    break;
                }
            }
            catch { }
        }
        if (!menuShader)
            log("no unlit shader found - panels may render pink");
        try {
            // Object.FindObjectsOfType, not Il2Cpp.gc.choose: choose stops the
            // world and runs a full liveness pass over every managed object
            // (livenessCalculationBegin / gcStopWorld). On a Quest that freezes
            // the XR threads long enough to take the headset down, and this ran
            // exactly here - as the menu's text resources were loading.
            const all = UEObject.method("FindObjectsOfType").inflate(Font).invoke();
            for (let i = 0; i < all.length; i++) {
                try {
                    const f = all.get(i);
                    const n = String(f.method("get_name").invoke().content);
                    if (!loadedFonts.some(x => x.name === n))
                        loadedFonts.push({ name: n, font: keep(f) });
                }
                catch { }
            }
        }
        catch (e) {
            errOnce("font scan", e);
        }
        for (const pref of FONT_PREFERENCE) {
            const f = loadedFonts.find(x => x.name.toLowerCase() === pref.toLowerCase());
            if (f) {
                font = f.font;
                log("font: " + f.name);
                break;
            }
        }
        if (!font)
            for (const b of ["LegacyRuntime.ttf", "Arial.ttf"]) {
                try {
                    const f = Resources.method("GetBuiltinResource", 1).inflate(Font).invoke(Il2Cpp.string(b));
                    if (f && !f.isNull()) {
                        font = keep(f);
                        log("font: builtin " + b);
                        break;
                    }
                }
                catch { }
            }
        if (!font && loadedFonts.length) {
            font = loadedFonts[0].font;
            log("font: " + loadedFonts[0].name);
        }
        if (!font)
            // Android always carries system fonts, so a dynamic font keeps the
            // text readable on a build whose builtin font resource is stripped.
            for (const n of ["sans-serif", "Roboto"]) {
                try {
                    const f = Font.method("CreateDynamicFontFromOSFont", 2).invoke(Il2Cpp.string(n), 16);
                    if (f && !f.isNull()) {
                        font = keep(f);
                        log("font: os " + n);
                        break;
                    }
                }
                catch { }
            }
        if (!font)
            log("no font found - text won't render");
        fontVer++;
        resReady = true;
        // the background is built after the menu is usable, and on its own: it
        // used to run before resReady, so a throw there left the menu without
        // its fonts and the window never appeared at all
        try {
            if (WINDOW_PATTERN)
                patternUpdate(true);
        }
        catch (e) {
            log("background build failed: " + e);
        }
        try {
            appId = String(need(asmCore, "UnityEngine.Application").method("get_identifier").invoke().content);
        }
        catch {
            appId = "unknown app";
        }
    }
    let appId = "";
    const SystemInfo = asmCore.tryClass("UnityEngine.SystemInfo");
    const batteryM = SystemInfo ? SystemInfo.tryMethod("get_batteryLevel", 0) : null;
    const OutlineCls = asmUI.tryClass("UnityEngine.UI.Outline");
    const ovr = { btn: null, one: 1, axis: null, index: 1, L: 1, R: 2, stick: null, thumb: 1 };
    function enumVal(cls, name, fb) {
        try {
            const n = Number(cls.field(name).value);
            if (!isNaN(n))
                return n;
        }
        catch { }
        return fb;
    }
    try {
        const OVRIn = findClassAnywhere("OVRInput");
        if (OVRIn)
            for (const m of OVRIn.methods) {
                if (m.name !== "Get" || m.parameterCount !== 2)
                    continue;
                const t0 = m.parameters[0].type.name;
                if (/(^|[.+\/])Button$/.test(t0) && !ovr.btn) {
                    ovr.btn = m;
                    ovr.one = enumVal(m.parameters[0].type.class, "One", 1);
                    // the left stick press (L3), read off the same enum so this
                    // build's own number is used
                    ovr.l3 = enumVal(m.parameters[0].type.class, "PrimaryThumbstick", 8);
                    ovr.L = enumVal(m.parameters[1].type.class, "LTouch", 1);
                    ovr.R = enumVal(m.parameters[1].type.class, "RTouch", 2);
                }
                else if (/(^|[.+\/])Axis2D$/.test(t0) && !ovr.stick) {
                    ovr.stick = m;
                    ovr.thumb = enumVal(m.parameters[0].type.class, "PrimaryThumbstick", 1);
                }
                else if (/(^|[.+\/])Axis1D$/.test(t0) && !ovr.axis) {
                    ovr.axis = m;
                    ovr.index = enumVal(m.parameters[0].type.class, "PrimaryIndexTrigger", 1);
                }
            }
    }
    catch (e) {
        log("OVRInput setup err: " + e);
    }
    const ovrFails = { btn: 0, stick: 0, axis: 0 };
    function ovrFailed(k, e) {
        errOnce("OVRInput " + k, e);
        if (++ovrFails[k] >= 3) {
            ovr[k] = null;
            log("OVRInput " + k + " stopped answering - using the other inputs");
        }
    }
    function ovrX() {
        if (!ovr.btn)
            return false;
        try {
            const v = !!ovr.btn.invoke(ovr.one, ovr.L);
            ovrFails.btn = 0;
            return v;
        }
        catch (e) {
            ovrFailed("btn", e);
            return false;
        }
    }
    // the left stick pushed down (L3), which is the open button this menu uses
    function ovrLeftStick() {
        if (!ovr.btn || ovr.l3 === undefined)
            return false;
        try {
            const v = !!ovr.btn.invoke(ovr.l3, ovr.L);
            ovrFails.btn = 0;
            return v;
        }
        catch (e) {
            ovrFailed("btn", e);
            return false;
        }
    }
    function ovrRightStickY() {
        if (!ovr.stick)
            return 0;
        try {
            const v = ovr.stick.invoke(ovr.thumb, ovr.R);
            ovrFails.stick = 0;
            return v.handle.add(4).readFloat();
        }
        catch (e) {
            ovrFailed("stick", e);
            return 0;
        }
    }
    // The left stick, x sideways and y forward: OVRInput first, then the
    // HurricaneVR axes, wrapped so the mods can read it. It is handed over on
    // globalThis because the mods run in their own block.
    function ovrLeftStickAxes() {
        if (!ovr.stick)
            return null;
        try {
            const v = ovr.stick.invoke(ovr.thumb, ovr.L);
            ovrFails.stick = 0;
            return { x: v.handle.add(0).readFloat(), y: v.handle.add(4).readFloat() };
        }
        catch (e) {
            ovrFailed("stick", e);
            return null;
        }
    }
    function leftStickAxes() {
        const a = ovrLeftStickAxes();
        if (a)
            return a;
        if (hvrReady()) {
            const x = hvrRead(hvr.left, "JoystickAxis", "x"), y = hvrRead(hvr.left, "JoystickAxis", "y");
            if (x !== null || y !== null)
                return { x: x ?? 0, y: y ?? 0 };
        }
        return null;
    }
    // the right stick's own axes, x sideways and y up and down
    function ovrRightStickAxes() {
        if (!ovr.stick)
            return null;
        try {
            const v = ovr.stick.invoke(ovr.thumb, ovr.R);
            ovrFails.stick = 0;
            return { x: v.handle.add(0).readFloat(), y: v.handle.add(4).readFloat() };
        }
        catch (e) {
            ovrFailed("stick", e);
            return null;
        }
    }
    function rightStickAxes() {
        const a = ovrRightStickAxes();
        if (a)
            return a;
        if (hvrReady()) {
            const x = hvrRead(hvr.right, "JoystickAxis", "x"), y = hvrRead(hvr.right, "JoystickAxis", "y");
            if (x !== null || y !== null)
                return { x: x ?? 0, y: y ?? 0 };
        }
        return null;
    }
    globalThis.__uiLeftStick = leftStickAxes;
    // the right stick's up and down, and how fast flying is set to be: both are
    // read by the Joystick Fly mod, which runs in the other block
    globalThis.__uiRightStick = rightStickAxes;
    globalThis.__uiFlySpeed = () => setFlySpeed.v;
    function ovrRightTrigger() {
        if (!ovr.axis)
            return 0;
        try {
            const v = ovr.axis.invoke(ovr.index, ovr.R);
            ovrFails.axis = 0;
            return v;
        }
        catch (e) {
            ovrFailed("axis", e);
            return 0;
        }
    }
    // The right trigger, read every way this build might carry it: the game's own
    // poller, OVRInput, HurricaneVR and the old Unity input. Pressing a menu row
    // works whichever of them this build answers.
    function triggerDown() {
        let down = false;
        const gp = globalThis.__modsPoller;
        const p = gp ? gp() : null;
        if (p != null)
            try {
                down = down || p.field("rightControllerIndexFloat").value > 0.5;
            }
            catch (_) { }
        try {
            down = down || ovrRightTrigger() > TRIG_THRESH;
        }
        catch (_) { }
        try {
            down = down || hvrTrigger() > TRIG_THRESH;
        }
        catch (_) { }
        try {
            down = down || !!legacyKey(KEY_A);
        }
        catch (_) { }
        return down;
    }
    function asTransform(o) {
        if (!o || o.isNull())
            return null;
        return o.class.name === "Transform" ? o : o.method("get_transform", 0).invoke();
    }
    function readMember(obj, n) {
        return n.startsWith("get_") ? obj.method(n, 0).invoke() : obj.field(n).value;
    }
    function staticTypeOverload(klass, name) {
        for (const m of klass.methods)
            if (m.name === name && m.parameterCount === 1 && m.parameters[0].type.name === "System.Type")
                return m;
        return null;
    }
    const findOneM = staticTypeOverload(UEObject, "FindObjectOfType");
    const findAllM = staticTypeOverload(UEObject, "FindObjectsOfType");
    function objectsOf(klass) {
        if (!findAllM || !klass)
            return [];
        try {
            const arr = findAllM.invoke(klass.type.object), out = [];
            for (let i = 0; i < arr.length; i++) {
                const o = arr.get(i);
                if (o && !o.isNull())
                    out.push(o);
            }
            return out;
        }
        catch (e) {
            errOnce("FindObjectsOfType", e);
            return [];
        }
    }
    function objectOf(klass) {
        if (!klass)
            return null;
        if (findOneM) {
            try {
                const o = findOneM.invoke(klass.type.object);
                if (o && !o.isNull())
                    return o;
            }
            catch { }
        }
        return objectsOf(klass)[0] ?? null;
    }
    const nameOf = (o) => { try {
        return String(o.method("get_name", 0).invoke().content);
    }
    catch {
        return "";
    } };
    const posOf = (t) => get3(t, "get_position");

    const OVRRigCls = findClassAnywhere("OVRCameraRig");
    const controllerClasses = CONTROLLER_COMPONENTS.map(findClassAnywhere).filter(k => !!k);
    const rig = { head: null, left: null, right: null, headSrc: "", handSrc: "", nextScan: 0 };
    let leftT = null, rightT = null;
    function sideOf(name) {
        const n = name.toLowerCase();
        if (/left/.test(n) || /(^|[^a-z])l([^a-z]|$)/.test(n))
            return -1;
        if (/right/.test(n) || /(^|[^a-z])r([^a-z]|$)/.test(n))
            return 1;
        return 0;
    }
    function pairFrom(cands, head, headRight) {
        let best = [null, null], bestScore = [-1e9, -1e9];
        for (const c of cands) {
            const p = posOf(c.t);
            if (!p)
                continue;
            let side = sideOf(c.name), score = c.score;
            if (head) {
                const d = Math.hypot(p[0] - head[0], p[1] - head[1], p[2] - head[2]);
                if (d < 0.05 || d > 1.6)
                    continue;
                score -= d;
                if (!side && headRight)
                    side = ((p[0] - head[0]) * headRight[0] + (p[2] - head[2]) * headRight[2]) > 0 ? 1 : -1;
            }
            if (!side)
                continue;
            const i = side < 0 ? 0 : 1;
            if (score > bestScore[i]) {
                bestScore[i] = score;
                best[i] = c.t;
            }
        }
        return best[0] && best[1] && !best[0].handle.equals(best[1].handle) ? best : null;
    }
    function findHead() {
        if (OVRRigCls) {
            const inst = objectOf(OVRRigCls);
            if (inst)
                for (const n of ["get_centerEyeAnchor", "centerEyeAnchor"]) {
                    try {
                        const t = asTransform(readMember(inst, n));
                        if (t) {
                            rig.headSrc = "OVRCameraRig";
                            return t;
                        }
                    }
                    catch { }
                }
        }
        if (Camera) {
            try {
                const c = Camera.method("get_main", 0).invoke();
                if (c && !c.isNull()) {
                    rig.headSrc = "Camera.main";
                    return c.method("get_transform", 0).invoke();
                }
            }
            catch { }
            const cams = objectsOf(Camera);
            const named = cams.find(c => /eye|head|center|main|player/i.test(nameOf(c))) ?? cams[0];
            if (named) {
                rig.headSrc = "camera '" + nameOf(named) + "'";
                return named.method("get_transform", 0).invoke();
            }
        }
        return null;
    }
    function findHands(head) {
        const hp = head ? posOf(head) : null;
        let hr = null;
        try {
            if (head)
                hr = xyz(head.method("get_right", 0).invoke());
        }
        catch { }
        if (OVRRigCls) {
            const inst = objectOf(OVRRigCls);
            if (inst)
                for (const [l, r] of [["get_leftHandAnchor", "get_rightHandAnchor"], ["leftHandAnchor", "rightHandAnchor"]]) {
                    try {
                        const lt = asTransform(readMember(inst, l)), rt = asTransform(readMember(inst, r));
                        if (lt && rt) {
                            rig.handSrc = "OVRCameraRig anchors";
                            return [lt, rt];
                        }
                    }
                    catch { }
                }
        }
        for (const k of controllerClasses) {
            const cands = objectsOf(k).filter(o => !isRemote(o)).map(o => { try {
                const t = asTransform(o);
                return { t, name: nameOf(t), score: 5 };
            }
            catch {
                return null;
            } })
                .filter(c => !!c);
            const pair = pairFrom(cands, hp, hr);
            if (pair) {
                rig.handSrc = k.name + " components";
                return pair;
            }
        }
        if (PlayerCls) {
            const inst = objectOf(PlayerCls);
            if (inst)
                for (const [l, r] of HAND_MEMBERS) {
                    try {
                        const lt = asTransform(readMember(inst, l)), rt = asTransform(readMember(inst, r));
                        if (lt && rt) {
                            rig.handSrc = PlayerCls.name + "." + l.replace(/^get_/, "");
                            return [lt, rt];
                        }
                    }
                    catch { }
                }
        }
        const want = /(hand|controller|anchor|palm|wrist)/i, skip = /(bone|finger|thumb|index|middle|ring|pinky|mesh|model|visual|render|collider|ik|target|ui|canvas|grab|offset|attach|hint|pole|joint|tip|ray|line|pointer)/i;
        const cands = [];
        let pool = [];
        const rigRoot = head ? call(head, "get_root") : null;
        if (rigRoot && !rigRoot.isNull())
            pool = childTransforms(rigRoot);
        if (!pool.length)
            pool = objectsOf(TransformCls).slice(0, 4000);
        for (const t of pool) {
            const name = nameOf(t);
            if (!name || !want.test(name) || skip.test(name))
                continue;
            const score = (/anchor|controller/i.test(name) ? 3 : 0) + (/hand/i.test(name) ? 2 : 0) + (/palm|wrist/i.test(name) ? 1 : 0);
            cands.push({ t, name, score });
        }
        const pair = pairFrom(cands, hp, hr);
        if (pair) {
            rig.handSrc = "name scan (" + nameOf(pair[0]) + " / " + nameOf(pair[1]) + ")";
            return pair;
        }
        return null;
    }
    function isRemote(o) {
        try {
            if (o.method("get_IsMine", 0).invoke() === false)
                return true;
        }
        catch { }
        try {
            if (o.field("IsMine").value === false)
                return true;
        }
        catch { }
        return false;
    }
    function childTransforms(root) {
        try {
            const m = pickOverload(root, TransformCls, "GetComponentsInChildren", 2, ps => ps[0].type.name === "System.Type" && ps[1].type.name === "System.Boolean");
            const arr = m.invoke(TransformCls.type.object, true), out = [];
            for (let i = 0; i < arr.length && i < 3000; i++) {
                const t = arr.get(i);
                if (t && !t.isNull())
                    out.push(t);
            }
            return out;
        }
        catch (e) {
            errOnce("GetComponentsInChildren", e);
            return [];
        }
    }
    const HVRInputsCls = findClassAnywhere("HurricaneVR.Framework.ControllerInput.HVRPlayerInputs");
    const hvr = { inputs: null, left: null, right: null, next: 0, off: {} };
    function hvrReady() {
        if (!HVRInputsCls)
            return false;
        if (hvr.inputs && alive(hvr.inputs) && alive(hvr.left) && alive(hvr.right))
            return true;
        hvr.inputs = hvr.left = hvr.right = null;
        const now = Date.now();
        if (now < hvr.next)
            return false;
        hvr.next = now + 2000;
        for (const o of objectsOf(HVRInputsCls)) {
            if (isRemote(o))
                continue;
            const l = call(o, "get_LeftController"), r = call(o, "get_RightController");
            if (l && !l.isNull() && r && !r.isNull()) {
                hvr.inputs = keep(o);
                hvr.left = keep(l);
                hvr.right = keep(r);
                log("HurricaneVR input found");
                return true;
            }
        }
        return false;
    }
    function hvrRead(c, name, kind) {
        let off = hvr.off[name];
        if (off === undefined) {
            off = -1;
            for (const fn of [name, "<" + name + ">k__BackingField"]) {
                try {
                    const f = c.class.field(fn);
                    if (!f.isStatic) {
                        off = f.offset;
                        break;
                    }
                }
                catch { }
            }
            hvr.off[name] = off;
        }
        try {
            if (off > 0) {
                const p = c.handle.add(off);
                return kind === "bool" ? p.readU8() : kind === "float" ? p.readFloat() : p.add(4).readFloat();
            }
            let v;
            try {
                v = c.field(name).value;
            }
            catch {
                v = call(c, "get_" + name);
            }
            if (v === null || v === undefined)
                return null;
            return kind === "y" ? v.handle.add(4).readFloat() : Number(v);
        }
        catch {
            return null;
        }
    }
    const hvrX = () => hvrReady() && !!hvrRead(hvr.left, "PrimaryButton", "bool");
    const hvrTrigger = () => (hvrReady() && hvrRead(hvr.right, "Trigger", "float")) || 0;
    const hvrStickY = () => (hvrReady() && hvrRead(hvr.right, "JoystickAxis", "y")) || 0;
    function updateRig() {
        if (rig.head && !alive(rig.head))
            rig.head = null;
        if (rig.left && (!alive(rig.left) || !alive(rig.right)))
            rig.left = rig.right = null;
        const now = Date.now();
        if ((!rig.head || !rig.left) && now >= rig.nextScan) {
            rig.nextScan = now + 3000;
            const hadHands = !!rig.left;
            if (!rig.head) {
                const h = findHead();
                if (h) {
                    rig.head = keep(h);
                    log("head: " + rig.headSrc);
                }
            }
            if (!rig.left) {
                const hands = findHands(rig.head);
                if (hands) {
                    rig.left = keep(hands[0]);
                    rig.right = keep(hands[1]);
                    log("hands: " + rig.handSrc);
                }
                else if (!hadHands && !rig.handSrc) {
                    rig.handSrc = "none";
                    log("no hands found yet (retrying every 3s) - pointer falls back to gaze");
                }
            }
        }
        // the game's own hand transforms, from the other half of the script: the
        // pointer uses them when the hands were not found by name, which is what
        // left the right controller unable to point the menu at all
        leftT = rig.left ?? (globalThis.__modsLeftHand ? globalThis.__modsLeftHand() : null);
        rightT = rig.right ?? (globalThis.__modsRightHand ? globalThis.__modsRightHand() : null);
    }
    function headT() { return rig.head ?? leftT; }
    function headPose(withUp = false) {
        const t = headT();
        if (!t)
            return null;
        const p = get3(t, "get_position"), f = get3(t, "get_forward");
        if (!p || !f)
            return null;
        return { p, f, u: withUp ? (get3(t, "get_up") ?? [0, 1, 0]) : [0, 1, 0] };
    }
    const LegacyInput = Il2Cpp.domain.tryAssembly("UnityEngine.InputLegacyModule")?.image?.tryClass("UnityEngine.Input") ?? null;
    const legacyGetKey = LegacyInput ? LegacyInput.methods.find((m) => m.name === "GetKey" && m.parameterCount === 1 && /KeyCode$/.test(m.parameters[0].type.name)) ?? null : null;
    let legacyOK = legacyGetKey ? null : false;
    const KEY_A = 330, KEY_X = 332;
    function legacyKey(code) {
        if (!legacyGetKey || legacyOK === false)
            return false;
        try {
            const v = !!legacyGetKey.invoke(code);
            legacyOK = true;
            return v;
        }
        catch (e) {
            legacyOK = false;
            log("legacy input unavailable (game uses the new Input System): " + e);
            return false;
        }
    }
    const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const len = (a) => Math.sqrt(dot(a, a));
    const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    const clamp01 = (x) => x < 0 ? 0 : x > 1 ? 1 : x;
    // Rodrigues rotation of v around unit axis k by rad
    function rotAxis(v, k, rad) {
        const c = Math.cos(rad), s = Math.sin(rad);
        const kv = cross(k, v), kd = dot(k, v) * (1 - c);
        return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
    }
    function quatFromBasis(r, u, f) {
        const m00 = r[0], m10 = r[1], m20 = r[2], m01 = u[0], m11 = u[1], m21 = u[2], m02 = f[0], m12 = f[1], m22 = f[2];
        const tr = m00 + m11 + m22;
        if (tr > 0) {
            const s = 0.5 / Math.sqrt(tr + 1);
            return [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
        }
        if (m00 > m11 && m00 > m22) {
            const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
            return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
        }
        if (m11 > m22) {
            const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
            return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
        }
        const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
        return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
    }
    function basisFacing(f) {
        f = norm(f);
        let r = cross([0, 1, 0], f);
        if (len(r) < 1e-3)
            r = [1, 0, 0];
        r = norm(r);
        return { r, u: cross(f, r), f };
    }
    const RAINBOW = [
        // grey: near-black translucent panels with white text, the look in the
        // reference picture
        ["Mono", [0.42, 0.42, 0.42]],
        ["Red", [0.92, 0.16, 0.16]],
        ["Orange", [0.98, 0.52, 0.08]],
        ["Yellow", [0.96, 0.82, 0.10]],
        ["Green", [0.18, 0.78, 0.30]],
        ["Blue", [0.16, 0.46, 0.96]],
        ["Indigo", [0.36, 0.26, 0.82]],
        ["Violet", [0.68, 0.26, 0.90]],
        ["Brown", [0.62, 0.32, 0.10]],
    ];
    function makeTheme(c) {
        const sh = (k, a = 1) => [c[0] * k, c[1] * k, c[2] * k, a];
        const lt = (k, a = 1) => [c[0] + (1 - c[0]) * k, c[1] + (1 - c[1]) * k, c[2] + (1 - c[2]) * k, a];
        return {
            Text: lt(0.93), TextDisabled: lt(0.65, 0.85), TextOnActive: sh(0.2),
            WindowBg: sh(0.5, 0.84), Pattern: lt(0.5, 0.34), PopupBg: sh(0.27, 0.97), Border: lt(0.35, 0.55),
            TitleBg: sh(0.22, 0.95), TitleBgActive: sh(0.32, 0.98),
            RowBg: sh(0.12, 0.42), RowHover: sh(0.55, 0.62),
            FrameBg: sh(0.1, 0.72), FrameBgHovered: sh(0.36, 0.8), FrameBgActive: sh(0.55, 0.9),
            Check: lt(0.6), CheckMark: lt(0.6),
            SliderFill: sh(1, 0.75), SliderFillActive: lt(0.15, 0.95), SliderGrab: lt(0.45), SliderGrabActive: lt(0.7),
            Button: sh(0.66, 0.8), ButtonHovered: sh(0.92, 0.95), ButtonActive: lt(0.1),
            Header: sh(0.6, 0.7), HeaderHovered: sh(0.85, 0.9), HeaderActive: sh(1),
            Separator: lt(0.45, 0.25), Tab: sh(0.18, 0.82), TabHovered: sh(0.6, 0.9), TabActive: lt(0.72, 0.97),
            PlotHistogram: lt(0.4, 0.9), Cursor: [1, 1, 1, 1], Laser: sh(1, 0.7), Accent: lt(0.4),
            Grip: lt(0.5, 0.4), GripHovered: lt(0.5, 0.8), GripActive: lt(0.8),
            ModalDim: sh(0.06, 0.6), Discord: [0.35, 0.4, 0.95, 0.9], DiscordHovered: [0.45, 0.5, 1, 1],
        };
    }
    const THEMES = {};
    for (const [name, rgb] of RAINBOW)
        THEMES[name] = makeTheme(rgb);
    // The Mono theme is the panel from the reference picture: a near-black,
    // slightly see-through pane, thin light edges, white text and a faint web of
    // dots behind the rows.
    THEMES.Mono = (() => {
        const t = makeTheme([0.42, 0.42, 0.46]);
        t.WindowBg = [0.05, 0.05, 0.06, 0.9];
        t.PopupBg = [0.07, 0.07, 0.08, 0.97];
        t.TitleBg = [0.08, 0.08, 0.09, 0.95];
        t.TitleBgActive = [0.13, 0.13, 0.15, 0.97];
        t.RowBg = [0.1, 0.1, 0.11, 0.3];
        t.RowHover = [0.24, 0.24, 0.27, 0.5];
        t.FrameBg = [0.13, 0.13, 0.15, 0.75];
        t.FrameBgHovered = [0.22, 0.22, 0.25, 0.85];
        t.FrameBgActive = [0.3, 0.3, 0.34, 0.9];
        t.Border = [0.64, 0.64, 0.68, 0.32];
        t.Text = [0.93, 0.93, 0.95, 1];
        t.TextDisabled = [0.6, 0.6, 0.64, 0.9];
        t.Tab = [0.09, 0.09, 0.1, 0.85];
        t.TabHovered = [0.28, 0.28, 0.31, 0.9];
        t.TabActive = [0.86, 0.86, 0.89, 0.97];
        t.Button = [0.14, 0.14, 0.16, 0.85];
        t.ButtonHovered = [0.26, 0.26, 0.29, 0.95];
        t.ButtonActive = [0.38, 0.38, 0.42, 0.97];
        t.Separator = [0.52, 0.52, 0.57, 0.22];
        t.Accent = [0.9, 0.9, 0.94, 1];
        t.Laser = [0.9, 0.9, 0.94, 0.85];
        t.SliderFill = [0.26, 0.26, 0.29, 0.85];
        t.SliderFillActive = [0.62, 0.62, 0.67, 0.95];
        t.SliderGrab = [0.86, 0.86, 0.89, 1];
        t.SliderGrabActive = [1, 1, 1, 1];
        t.Check = [0.86, 0.86, 0.89, 1];
        t.CheckMark = [1, 1, 1, 1];
        t.Header = [0.2, 0.2, 0.23, 0.7];
        t.HeaderHovered = [0.3, 0.3, 0.34, 0.9];
        t.HeaderActive = [0.4, 0.4, 0.45, 0.97];
        return t;
    })();
    // Yellow is the base theme: the same near-black pane as the picture, with
    // the sliders, ticks, tabs, beam and the dots of the web in yellow.
    THEMES.Yellow = (() => {
        const t = makeTheme([0.96, 0.82, 0.1]);
        t.WindowBg = [0.06, 0.055, 0.04, 0.9];
        t.PopupBg = [0.08, 0.075, 0.05, 0.97];
        t.TitleBg = [0.1, 0.09, 0.05, 0.95];
        t.TitleBgActive = [0.15, 0.13, 0.07, 0.97];
        t.RowBg = [0.12, 0.11, 0.06, 0.34];
        t.RowHover = [0.3, 0.26, 0.1, 0.55];
        t.FrameBg = [0.14, 0.13, 0.08, 0.75];
        t.FrameBgHovered = [0.24, 0.21, 0.09, 0.85];
        t.FrameBgActive = [0.34, 0.29, 0.11, 0.9];
        t.Border = [0.96, 0.82, 0.3, 0.3];
        t.Text = [0.98, 0.96, 0.88, 1];
        t.TextDisabled = [0.7, 0.66, 0.5, 0.9];
        t.TextOnActive = [0.12, 0.1, 0.03, 1];
        t.Tab = [0.1, 0.09, 0.05, 0.85];
        t.TabHovered = [0.3, 0.26, 0.1, 0.9];
        t.TabActive = [0.97, 0.85, 0.3, 0.97];
        t.Button = [0.15, 0.14, 0.08, 0.85];
        t.ButtonHovered = [0.28, 0.25, 0.1, 0.95];
        t.ButtonActive = [0.42, 0.37, 0.14, 0.97];
        t.Separator = [0.9, 0.78, 0.36, 0.24];
        t.Accent = [0.98, 0.85, 0.28, 1];
        t.Laser = [0.98, 0.85, 0.28, 0.85];
        t.SliderFill = [0.42, 0.36, 0.09, 0.85];
        t.SliderFillActive = [0.86, 0.73, 0.18, 0.95];
        t.SliderGrab = [0.98, 0.86, 0.3, 1];
        t.SliderGrabActive = [1, 0.95, 0.6, 1];
        t.Check = [0.98, 0.86, 0.3, 1];
        t.CheckMark = [1, 0.97, 0.7, 1];
        t.Header = [0.22, 0.19, 0.09, 0.7];
        t.HeaderHovered = [0.34, 0.29, 0.11, 0.9];
        t.HeaderActive = [0.44, 0.38, 0.14, 0.97];
        t.Pattern = [0.98, 0.86, 0.4, 0.34];
        return t;
    })();
    const THEME_NAMES = Object.keys(THEMES);
    const style = {
        scale: UI_SCALE * DEFAULT_SIZE / 100, width: WINDOW_WIDTH, titleH: 28, pad: 10, spacingX: 8, spacingY: 6,
        frameH: 28, framePadX: 12, fontSize: 15, grabW: 14,
        rows: ROW_LAYOUT, rowH: 32, rowGap: 2, labelFrac: 0.42, tabsFill: true, opacity: 1, rounding: ROUNDING,
        wrist: WRIST_MENU, onTop: ALWAYS_ON_TOP, stabilize: STABILIZE,
        spin: SPIRAL_SPIN,
        pageMode: PAGE_HEIGHT > 0 ? 0 : 1, pageH: PAGE_HEIGHT > 0 ? PAGE_HEIGHT : 470,
        colors: {},
    };
    const C = style.colors;
    function applyTheme(name) { const t = THEMES[name] ?? THEMES.Green; for (const k in t)
        C[k] = t[k]; 
        // the mods draw in these colours too
        globalThis.__uiColors = C; }
    applyTheme(THEME);
    const fade = (c, m) => [c[0], c[1], c[2], c[3] * m];
    const CREATE_BUDGET = 16;
    const ALIGN_LEFT = 3, ALIGN_CENTER = 4, ALIGN_RIGHT = 5;
    const L_BG = 0, L_ROW = 1, L_FRAME = 2, L_FILL = 3, L_POPUP = 4, L_POPUPROW = 5, L_MODAL = 6, L_CURSOR = 7;
    const Q_PATTERN = 2981, Q_LASER = 2997;
    const TEX_FILL = 0, TEX_RING = 1;
    const ALL_CORNERS = 15, TOP_CORNERS = 3, BOTTOM_CORNERS = 12;
    const winRadius = () => style.rounding * 2;
    const PAT_N = 384, PAT_RINGS = 40;
    const patternBytes = new Uint8Array(PAT_N * PAT_N * 4);
    // ---- background texture ----------------------------------------------
    // "Dots" is the look in the picture: small points joined by faint lines,
    // drifting round as the menu spins. "Rings" is the spiral this menu had
    // before. The colour is written into the pixels, so one setting tints the
    // whole background without touching the material every window shares.
    const PAT_STYLES = ["Dots", "Rings"];
    const PAT_PRESETS = [
        ["White", 1, 1, 1], ["Purple", 0.72, 0.36, 1], ["Pink", 1, 0.52, 0.86],
        ["Blue", 0.42, 0.68, 1], ["Cyan", 0.4, 1, 1], ["Green", 0.45, 1, 0.55],
        ["Orange", 1, 0.66, 0.28], ["Red", 1, 0.42, 0.44],
    ];
    const PAT_PRESET_NAMES = PAT_PRESETS.map(p => p[0]);
    function patternRandom(seed) {
        let s = seed >>> 0;
        return () => {
            s = (s * 1664525 + 1013904223) >>> 0;
            return s / 4294967296;
        };
    }
    // one soft point, wrapped round the edges so a line or a dot that crosses an
    // edge carries on at the other side instead of stopping there
    function patternDot(alpha, x, y, radius, weight) {
        const N = PAT_N, r = Math.ceil(radius * 1.8), cx = Math.round(x), cy = Math.round(y);
        for (let dy = -r; dy <= r; dy++)
            for (let dx = -r; dx <= r; dx++) {
                const d = (dx * dx + dy * dy) / (radius * radius);
                if (d > 3.2)
                    continue;
                const v = Math.exp(-d) * weight;
                if (v <= 0.003)
                    continue;
                const px = ((cx + dx) % N + N) % N, py = ((cy + dy) % N + N) % N;
                const o = py * N + px;
                if (alpha[o] < v)
                    alpha[o] = v;
            }
    }
    function buildPattern(style0, col) {
        const N = PAT_N, alpha = new Float32Array(N * N);
        if (style0 === 1) {
            const TAU = Math.PI * 2;
            for (let j = 0; j < N; j++)
                for (let i = 0; i < N; i++) {
                    const dx = i / (N - 1) - 0.5, dy = j / (N - 1) - 0.5;
                    const r = Math.sqrt(dx * dx + dy * dy);
                    const line = Math.pow(0.5 + 0.5 * Math.cos((r * PAT_RINGS + Math.atan2(dy, dx) / TAU) * TAU), 8);
                    alpha[j * N + i] = (0.06 + 0.94 * line) * (0.3 + 0.7 * Math.max(0, 1 - r * 1.6));
                }
        }
        else {
            // a fixed seed, so the constellation is the same on every launch
            const rnd = patternRandom(0x51edc0de), pts = [];
            for (let i = 0; i < 42; i++)
                pts.push([rnd() * N, rnd() * N]);
            for (let i = 0; i < pts.length; i++) {
                const [x0, y0] = pts[i];
                const near = pts
                    .map(([x, y], j) => ({ j, d: (x - x0) * (x - x0) + (y - y0) * (y - y0) }))
                    .filter(o => o.j !== i)
                    .sort((a, b) => a.d - b.d)
                    .slice(0, 2);
                for (const o of near) {
                    const [x1, y1] = pts[o.j];
                    const steps = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0)));
                    for (let s = 0; s <= steps; s++) {
                        const t = s / steps;
                        patternDot(alpha, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 1.1, 0.4);
                    }
                }
            }
            for (const [x, y] of pts)
                patternDot(alpha, x, y, 2.4, 1);
        }
        const cr = Math.round(Math.min(1, Math.max(0, col[0])) * 255);
        const cg = Math.round(Math.min(1, Math.max(0, col[1])) * 255);
        const cb = Math.round(Math.min(1, Math.max(0, col[2])) * 255);
        for (let j = 0; j < N; j++)
            for (let i = 0; i < N; i++) {
                const dx = i / (N - 1) - 0.5, dy = j / (N - 1) - 0.5;
                const r = Math.sqrt(dx * dx + dy * dy);
                const edge = Math.max(0, Math.min(1, 1 - (r - 0.34) * 1.9));
                const o = (j * N + i) * 4;
                patternBytes[o] = cr;
                patternBytes[o + 1] = cg;
                patternBytes[o + 2] = cb;
                patternBytes[o + 3] = Math.min(255, Math.round(alpha[j * N + i] * edge * 255));
            }
    }
    const CIRC_N = 64;
    const circleBytes = new Uint8Array(CIRC_N * CIRC_N * 4);
    {
        const c = (CIRC_N - 1) / 2, R0 = CIRC_N / 2 - 1;
        for (let j = 0; j < CIRC_N; j++)
            for (let i = 0; i < CIRC_N; i++) {
                const d = Math.hypot(i - c, j - c), o = (j * CIRC_N + i) * 4;
                circleBytes[o] = circleBytes[o + 1] = circleBytes[o + 2] = 255;
                circleBytes[o + 3] = Math.round(255 * Math.min(1, Math.max(0, R0 - d + 0.5)));
            }
    }
    const ringBytes = new Uint8Array(CIRC_N * CIRC_N * 4);
    {
        const c = (CIRC_N - 1) / 2, R0 = CIRC_N / 2 - 1, Rin = R0 - 4;
        for (let j = 0; j < CIRC_N; j++)
            for (let i = 0; i < CIRC_N; i++) {
                const d = Math.hypot(i - c, j - c), o = (j * CIRC_N + i) * 4;
                const a = Math.min(1, Math.max(0, R0 - d + 0.5)) * Math.min(1, Math.max(0, d - Rin + 0.5));
                ringBytes[o] = ringBytes[o + 1] = ringBytes[o + 2] = 255;
                ringBytes[o + 3] = Math.round(255 * a);
            }
    }

    const wins = new Map();
    let cur = null;
    let budget = CREATE_BUDGET;
    const io = { rayO: [0, 0, 0], rayD: [0, 0, 1], hasRay: false, down: false, pressed: false, released: false, open: false, justOpened: false, scroll: 0 };
    let mouseWin = null, mouseX = -1, mouseY = -1, mouseT = 0;
    let activeId = "", activeWin = null;
    let dragWin = null, dragT = 0, dragLX = 0, dragLY = 0;
    let openPopup = null;
    const openHeaders = new Map();
    const tabSel = new Map();
    const tabCount = new Map();
    const tabNext = new Map();
    let bar = null;
    const sliderIds = new Set();
    let scrollDrag = null;
    let sbGrab = 0;
    const isDragWidget = (id) => sliderIds.has(id) || /##(resize|title|sb|collapse|close|discord)$/.test(id) || id.startsWith("##modal");
    let resizeStart = null;
    let modal = null;
    function confirm(title, body, yes, onYes, no = "Cancel") {
        const win = cur ? cur.title : MENU_TITLE;
        modal = { id: "##modal:" + title, win, title, body, yes, no, onYes };
        openPopup = modal.id;
    }
    function openUrl(url) {
        try {
            need(asmCore, "UnityEngine.Application").method("OpenURL", 1).invoke(Il2Cpp.string(url));
            log("opened " + url);
            return true;
        }
        catch (e) {
            errOnce("OpenURL", e);
            return false;
        }
    }
    let measuring = false;
    let fps = 0, lastMs = Date.now();
    function newWin(title) {
        return {
            title, order: wins.size, hud: false, root: null, rootT: null, canvas: null, canvasT: null, rootOn: false, pattern: null,
            buckets: [], rpool: [], tpool: [], clipOn: false, clipTop: 0, clipBot: 0, scroll: 0, scrollTarget: 0, sbVisible: false,
            P: [0, 0, 0], r: [1, 0, 0], u: [0, 1, 0], f: [0, 0, 1], q: [0, 0, 0, 1], poseDirty: true, appliedScale: 0,
            W: style.width, H: 200, hitH: 200, collapsed: false, placed: false, visible: false, wasVisible: false,
            rc: [], tc: [], cy: 0, rowY: 0, rowH: 0, lastX: 0, lastW: 0, sameLine: false, indent: 0,
            stripY: 0, stripH: 0, pageTop: 0, tabN: 0,
            popup: null, popupNext: null, grip: { hov: false, held: false },
        };
    }
    function faceAt(w, at, viewer) {
        const b = basisFacing(sub(at, viewer));
        w.r = b.r;
        w.u = b.u;
        w.f = b.f;
        w.q = quatFromBasis(b.r, b.u, b.f);
    }
    function winCenter(w) {
        return add(add(w.P, mul(w.r, w.W * style.scale / 2)), mul(w.u, -w.H * style.scale / 2));
    }
    class OneEuro {
        constructor(minCutoff, beta, dCutoff = 1) {
            this.minCutoff = minCutoff;
            this.beta = beta;
            this.dCutoff = dCutoff;
            this.x = null;
            this.dx = [0, 0, 0];
            this.t = 0;
        }
        reset() { this.x = null; }
        filter(v, nowMs) {
            const x = this.x;
            if (!x) {
                this.x = [v[0], v[1], v[2]];
                this.t = nowMs;
                return [v[0], v[1], v[2]];
            }
            const dt = (nowMs - this.t) / 1000;
            if (dt <= 0)
                return [x[0], x[1], x[2]];
            this.t = nowMs;
            const ad = 1 / (1 + 1 / (2 * Math.PI * this.dCutoff * dt)), dx = this.dx;
            for (let i = 0; i < 3; i++)
                dx[i] += ad * ((v[i] - x[i]) / dt - dx[i]);
            const fc = this.minCutoff + this.beta * Math.sqrt(dx[0] * dx[0] + dx[1] * dx[1] + dx[2] * dx[2]);
            const ax = 1 / (1 + 1 / (2 * Math.PI * fc * dt));
            for (let i = 0; i < 3; i++)
                x[i] += ax * (v[i] - x[i]);
            return [x[0], x[1], x[2]];
        }
    }
    const wristPosF = new OneEuro(1.0, 8), wristDirF = new OneEuro(0.5, 3);
    const rayPosF = new OneEuro(2.5, 12), rayDirF = new OneEuro(2.5, 12);
    let lateAt = 0;
    const lateActive = () => Date.now() - lateAt < 250;
    const isWrist = (w) => style.wrist && w.order === 0 && !w.hud;
    function anchorWrist(w) {
        if (!leftT)
            return false;
        const hand = get3(leftT, "get_position");
        const hp = hand ? headPose() : null;
        if (!hand || !hp)
            return false;
        const head = hp.p;
        const toFace = [head[0] - hand[0], 0, head[2] - hand[2]];
        const away = len(toFace) < 1e-3 ? [0, 0, 1] : mul(norm(toFace), -1);
        const right = norm(cross([0, 1, 0], away));
        const Wm = w.W * style.scale, Hm = w.H * style.scale;
        let center = add(add(hand, mul(right, WRIST_OFFSET[0])), add([0, WRIST_OFFSET[1] + Hm / 2, 0], mul(away, WRIST_OFFSET[2])));
        let facing = norm(sub(center, head));
        if (style.stabilize) {
            const now = Date.now();
            center = wristPosF.filter(center, now);
            facing = norm(wristDirF.filter(facing, now));
        }
        const b = basisFacing(facing);
        w.r = b.r;
        w.u = b.u;
        w.f = b.f;
        w.q = quatFromBasis(b.r, b.u, b.f);
        w.P = add(sub(center, mul(w.r, Wm / 2)), mul(w.u, Hm / 2));
        w.placed = true;
        w.poseDirty = true;
        return true;
    }
    function place(w) {
        if (isWrist(w))
            return anchorWrist(w);
        const hp = headPose();
        if (!hp)
            return false;
        let fwd = [hp.f[0], 0, hp.f[2]];
        fwd = len(fwd) < 0.2 ? norm(hp.f) : norm(fwd);
        const right = norm(cross([0, 1, 0], fwd));
        const Wm = w.W * style.scale, Hm = w.H * style.scale;
        const center = add(add(hp.p, mul(fwd, SPAWN_DISTANCE + Wm * 0.35)), add(mul(right, w.order * (Wm + 0.05)), [0, -0.08, 0]));
        faceAt(w, center, hp.p);
        w.P = add(sub(center, mul(w.r, Wm / 2)), mul(w.u, Hm / 2));
        w.placed = true;
        w.poseDirty = true;
        return true;
    }
    function outOfView(w) {
        const hp = headPose();
        if (!hp)
            return false;
        const d = sub(winCenter(w), hp.p);
        return len(d) > 1.8 || dot(norm(d), norm(hp.f)) < 0.35;
    }
    function project(w, bounded) {
        const denom = dot(io.rayD, w.f);
        if (denom < 1e-4)
            return null;
        const t = dot(sub(w.P, io.rayO), w.f) / denom;
        if (t <= 0)
            return null;
        const rel = sub(add(io.rayO, mul(io.rayD, t)), w.P);
        const x = dot(rel, w.r) / style.scale, y = -dot(rel, w.u) / style.scale;
        if (bounded && (x < 0 || y < 0 || x > w.W || y > w.hitH))
            return null;
        return { t, x, y };
    }
    function newFrame(inp) {
        io.scroll = inp.open ? inp.scroll : 0;
        const now = Date.now();
        const dt = Math.max(1, now - lastMs);
        lastMs = now;
        fps = fps * 0.9 + (1000 / dt) * 0.1;
        io.justOpened = inp.open && !io.open;
        io.open = inp.open;
        io.hasRay = !!(inp.rayO && inp.rayD);
        if (inp.rayO && inp.rayD) {
            io.rayO = inp.rayO;
            io.rayD = norm(inp.rayD);
        }
        const down = inp.down && io.hasRay && io.open;
        io.pressed = down && !io.down;
        io.released = !down && io.down;
        io.down = down;
        if (!io.open) {
            activeId = "";
            activeWin = null;
            dragWin = null;
            openPopup = null;
        }
        if (io.justOpened)
            for (const w of wins.values())
                if (w.placed && !isWrist(w) && outOfView(w))
                    place(w);
        if (dragWin && io.down) {
            const hit = add(io.rayO, mul(io.rayD, dragT));
            const hp = headPose();
            if (hp)
                faceAt(dragWin, hit, hp.p);
            dragWin.P = add(sub(hit, mul(dragWin.r, dragLX * style.scale)), mul(dragWin.u, dragLY * style.scale));
            dragWin.poseDirty = true;
        }
        mouseWin = null;
        mouseX = mouseY = -1;
        mouseT = 0;
        if (!io.hasRay || !io.open)
            return;
        if (activeWin && activeWin.wasVisible) {
            const p = project(activeWin, false);
            if (p) {
                mouseWin = activeWin;
                mouseX = p.x;
                mouseY = p.y;
                mouseT = p.t;
            }
            return;
        }
        let best = null;
        for (const w of wins.values()) {
            if (!w.wasVisible || !w.placed)
                continue;
            const p = project(w, true);
            if (p && (!best || p.t < best.t)) {
                best = p;
                mouseWin = w;
            }
        }
        if (best) {
            mouseX = best.x;
            mouseY = best.y;
            mouseT = best.t;
        }
    }
    function R(x, y, w, h, c, l, rot = 0, rad = 0, corners = ALL_CORNERS, tex = TEX_FILL) {
        if (!cur || measuring || w <= 0 || h <= 0)
            return;
        const win = cur;
        if (win.clipOn && l < L_POPUP) {
            if (rot) {
                const cy = y + h / 2;
                if (cy < win.clipTop || cy > win.clipBot)
                    return;
            }
            else {
                let y0 = y, y1 = y + h;
                if (y1 <= win.clipTop || y0 >= win.clipBot)
                    return;
                if (y0 < win.clipTop) {
                    y0 = win.clipTop;
                    corners &= ~TOP_CORNERS;
                }
                if (y1 > win.clipBot) {
                    y1 = win.clipBot;
                    corners &= ~BOTTOM_CORNERS;
                }
                y = y0;
                h = y1 - y0;
                if (h < 0.5)
                    return;
            }
        }
        win.rc.push({ x, y, w, h, c, l, rot, rad, corners, tex });
    }
    function RR(x, y, w, h, c, l, k = 1, corners = ALL_CORNERS) {
        R(x, y, w, h, c, l, 0, style.rounding * k, corners);
    }
    // A one pixel edge drawn round a rect, for the rows and tabs in the picture:
    // they are outlined, not only filled. Four thin bars instead of a filled rect
    // behind an inset one, so whatever the row already painted still shows.
    function outline(x, y, w, h, c, l = L_FRAME, t = 1) {
        if (w < 1 || h < 1)
            return;
        R(x, y, w, t, c, l, 0, 0);
        R(x, y + h - t, w, t, c, l, 0, 0);
        R(x, y + t, t, Math.max(0, h - t * 2), c, l, 0, 0);
        R(x + w - t, y + t, t, Math.max(0, h - t * 2), c, l, 0, 0);
    }
    // A filled rect with that edge round it in one call, for the tabs.
    function frameRect(x, y, w, h, fill, edge, k = 0.6) {
        RR(x, y, w, h, edge, L_FRAME, k);
        if (w > 2 && h > 2)
            RR(x + 1, y + 1, w - 2, h - 2, fill, L_FRAME, k);
    }
    function T(x, y, w, h, s, c, a, l, fs) {
        if (!cur || measuring || !s)
            return;
        const win = cur;
        if (win.clipOn && l < L_POPUP) {
            const vis = (Math.min(y + h, win.clipBot) - Math.max(y, win.clipTop)) / h;
            if (vis <= 0.45)
                return;
            if (vis < 1)
                c = fade(c, (vis - 0.45) / 0.55);
        }
        win.tc.push({ x, y, w, h, s, c, a, l, fs });
    }
    function textW(s, fs = style.fontSize) {
        let w = 0;
        for (const ch of s) {
            w += " il.,:;'|!".includes(ch) ? 0.3 : "mwMW@".includes(ch) ? 0.85
                : ch >= "A" && ch <= "Z" ? 0.66 : ch >= "0" && ch <= "9" ? 0.56 : 0.52;
        }
        return Math.ceil(w * fs);
    }
    function labelId(label) {
        const k = label.indexOf("###");
        if (k >= 0)
            return [label.slice(0, k), (cur ? cur.title : "") + "/" + label.slice(k + 3)];
        const i = label.indexOf("##");
        return [i >= 0 ? label.slice(0, i) : label, (cur ? cur.title : "") + "/" + label];
    }
    function fullW() { return cur ? cur.W - style.pad * 2 - cur.indent - (cur.clipOn && cur.sbVisible ? 14 : 0) : 0; }
    function item(w, h, gap = style.spacingY) {
        const win = cur;
        let x, y;
        if (win.sameLine) {
            x = win.lastX + win.lastW + style.spacingX;
            y = win.rowY;
            win.rowH = Math.max(win.rowH, h);
            win.sameLine = false;
        }
        else {
            x = style.pad + win.indent;
            y = win.cy;
            win.rowY = y;
            win.rowH = h;
        }
        win.cy = win.rowY + win.rowH + gap;
        win.lastX = x;
        win.lastW = w;
        return [x, win.clipOn ? y - Math.round(win.scroll) : y];
    }
    function inRect(px, py, r) {
        return !!r && px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h;
    }
    function underPopup(id) {
        const win = cur;
        return !!(win.popup && openPopup && !id.startsWith(openPopup) && inRect(mouseX, mouseY, win.popup));
    }
    function behavior(id, x, y, w, h) {
        if (measuring)
            return { hov: false, held: false, clicked: false };
        const win = cur;
        const clipped = win.clipOn && !(openPopup && id.startsWith(openPopup)) && (mouseY < win.clipTop || mouseY >= win.clipBot);
        const hov = mouseWin === win && !clipped && !underPopup(id) && (activeId === "" || activeId === id) && inRect(mouseX, mouseY, { x, y, w, h });
        if (hov && io.pressed && activeId === "") {
            activeId = id;
            activeWin = win;
        }
        const held = activeId === id && io.down;
        const clicked = activeId === id && io.released && hov;
        return { hov, held, clicked };
    }
    function row(id, label, hitWholeRow) {
        const fw = fullW(), h = style.rowH;
        const [x, y] = item(fw, h, style.rowGap);
        const b = hitWholeRow ? behavior(id, x, y, fw, h) : { hov: false, held: false, clicked: false };
        const lit = b.hov || (mouseWin === cur && !underPopup(id) && activeId === "" && inRect(mouseX, mouseY, { x, y, w: fw, h }));
        RR(x, y, fw, h, lit ? C.RowHover : C.RowBg, L_ROW);
        // the thin outline every row carries in the picture
        outline(x, y, fw, h, C.Border);
        const lw = Math.floor(fw * style.labelFrac);
        T(x + 12, y, lw - 12, h, label, C.Text, ALIGN_LEFT, L_FRAME);
        return { x, y, w: fw, h, cx: x + lw, cw: fw - lw - 10, b };
    }
    function line(ax, ay, bx, by, t, c, l) {
        const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
        R((ax + bx) / 2 - (L + t) / 2, (ay + by) / 2 - t / 2, L + t, t, c, l, Math.atan2(dy, dx) * 180 / Math.PI, t / 2);
    }
    // A dot moving at one speed that turns round at both walls: this triangle
    // wave is that bounce, so nothing has to remember a velocity.
    function patternBounce(phase, t, span) {
        const m = ((phase + t) % (2 * span) + 2 * span) % (2 * span);
        return m <= span ? m : 2 * span - m;
    }
    function tickMark(x, y, s, c) {
        const t = Math.max(2.5, s * 0.14);
        line(x + s * 0.2, y + s * 0.52, x + s * 0.42, y + s * 0.74, t, c, L_FILL);
        line(x + s * 0.42, y + s * 0.74, x + s * 0.82, y + s * 0.26, t, c, L_FILL);
    }
    function measure(fn) {
        const savedCur = cur, savedBar = bar;
        const m = newWin("__measure");
        m.W = savedCur ? savedCur.W : style.width;
        m.indent = savedCur ? savedCur.indent : 0;
        cur = m;
        bar = null;
        measuring = true;
        try {
            fn();
        }
        catch { }
        measuring = false;
        cur = savedCur;
        bar = savedBar;
        return m.cy;
    }
    function setMenuScale(sc) {
        style.scale = Math.min(UI_SCALE * 3, Math.max(UI_SCALE * 0.4, sc));
        setSize.v = Math.round(style.scale / UI_SCALE * 100);
    }
    function begin(title, open) {
        if (open && !open.v)
            return false;
        let w = wins.get(title);
        if (!w) {
            w = newWin(title);
            wins.set(title, w);
        }
        cur = w;
        w.visible = true;
        w.W = style.width;
        w.rc.length = 0;
        w.tc.length = 0;
        if (!w.placed)
            place(w);
        const th = style.titleH;
        const arrow = behavior(title + "/##collapse", 0, 0, th, th);
        if (arrow.clicked)
            w.collapsed = !w.collapsed;
        // the bar itself goes down first, so the buttons that sit on it draw over it
        const focused = mouseWin === w || dragWin === w;
        RR(0, 0, w.W, th, focused ? C.TitleBgActive : C.TitleBg, L_FRAME, 2, w.collapsed ? ALL_CORNERS : TOP_CORNERS);
        // a thin line under the bar, the way the edge under the title reads in
        // the picture
        if (!w.collapsed)
            line(0, th, w.W, th, 1, C.Separator, L_FRAME);
        // Disconnect sits right after the title, so it stays on screen even when
        // the window is wider than the view. The X stays at the right edge, for a
        // window opened with a close ref.
        const titleW = textW(title);
        let disW = 0;
        if (w.order === 0 && !w.hud) {
            disW = textW("Disconnect") + 20;
            const dx2 = th + titleW + 12, dh2 = th - 8;
            const db2 = behavior(title + "/##disconnect", dx2, 4, disW, dh2);
            RR(dx2, 4, disW, dh2, db2.held ? C.ButtonActive : db2.hov ? C.ButtonHovered : C.Button, L_FILL);
            T(dx2, 4, disW, dh2, "Disconnect", C.Text, ALIGN_CENTER, L_FRAME);
            if (db2.clicked) {
                try {
                    if (!globalThis.lilbobs || !globalThis.lilbobs.disconnect())
                        notify("Not in a room", 3);
                }
                catch (e) {
                    notify("Disconnect failed - see the log", 8);
                }
            }
            disW += 12;
        }
        let closeW = 0;
        if (open) {
            closeW = th;
            const cb = behavior(title + "/##close", w.W - closeW, 0, th, th);
            if (cb.hov)
                RR(w.W - closeW + 4, 4, th - 8, th - 8, cb.held ? C.ButtonActive : C.ButtonHovered, L_FILL);
            T(w.W - closeW, 0, th, th, "X", C.Text, ALIGN_CENTER, L_FRAME);
            if (cb.clicked)
                open.v = false;
        }
        let discordW = 0;
        if (w.order === 0 && DISCORD_URL) {
            discordW = textW("Discord") + 22;
            const dx = th + titleW + 12 + disW, dh = th - 8;
            const db = behavior(title + "/##discord", dx, 4, discordW, dh);
            RR(dx, 4, discordW, dh, db.hov || db.held ? C.DiscordHovered : C.Discord, L_FILL);
            T(dx, 4, discordW, dh, "Discord", C.Text, ALIGN_CENTER, L_FRAME);
            if (db.clicked) {
                confirm("Open Discord?", ["This opens " + DISCORD_URL.replace("https://", ""), "in your browser. The game will go to the background."], "Open", () => {
                    if (openUrl(DISCORD_URL))
                        notify("Opening Discord in your browser");
                    else
                        notify("Couldn't open a browser here - " + DISCORD_URL.replace("https://", ""), 10);
                });
            }
            discordW += 12;
        }
        const tbx = th + titleW + 12 + disW + discordW;
        const tb = behavior(title + "/##title", tbx, 0, w.W - tbx - closeW, th);
        if (tb.hov && io.pressed && activeId === title + "/##title" && !isWrist(w)) {
            dragWin = w;
            dragT = mouseT;
            dragLX = mouseX;
            dragLY = mouseY;
        }
        if (arrow.hov)
            RR(4, 4, th - 8, th - 8, C.ButtonHovered, L_FILL);
        T(0, 0, th, th, w.collapsed ? "\u25BA" : "\u25BC", C.Text, ALIGN_CENTER, L_FRAME);
        T(th, 0, titleW + 8, th, title, C.Text, ALIGN_LEFT, L_FRAME);
        if (MENU_VERSION)
            T(w.W - closeW - 90, 0, 80, th, MENU_VERSION, C.TextDisabled, ALIGN_RIGHT, L_FRAME);
        w.grip = { hov: false, held: false };
        if (!w.collapsed) {
            const gs = 22, gid = title + "/##resize";
            const gb = behavior(gid, w.W - gs, w.H - gs, gs, gs);
            if (gb.hov && io.pressed && activeId === gid)
                resizeStart = { scale: style.scale, mx: mouseX * style.scale, my: mouseY * style.scale };
            if (gb.held && resizeStart && mouseWin === w) {
                const mx = mouseX * style.scale, my = mouseY * style.scale;
                const d0 = resizeStart.mx * resizeStart.mx + resizeStart.my * resizeStart.my;
                if (d0 > 1e-6)
                    setMenuScale(resizeStart.scale * (mx * resizeStart.mx + my * resizeStart.my) / d0);
            }
            w.grip = { hov: gb.hov, held: gb.held };
        }
        w.cy = th + style.pad;
        w.rowY = w.cy;
        w.rowH = 0;
        w.sameLine = false;
        w.indent = 0;
        w.lastX = 0;
        w.lastW = 0;
        return !w.collapsed;
    }
    function end() {
        const w = cur;
        if (!w)
            return;
        // a fixed height when Menu Height is set, and the height of the rows
        // otherwise
        const autoH = Math.max(style.titleH + style.pad * 2, w.cy - style.spacingY + style.pad);
        const fixedH = Math.max(0, Math.min(900, setHeight.v | 0));
        w.H = w.collapsed ? style.titleH : fixedH > style.titleH + style.pad * 2 ? fixedH : autoH;
        if (modal && openPopup !== modal.id)
            modal = null;
        if (modal && modal.win === w.title)
            drawModal(w);
        w.popup = w.popupNext;
        w.popupNext = null;
        w.hitH = w.popup ? Math.max(w.H, w.popup.y + w.popup.h) : w.H;
        const wr = winRadius();
        R(0, 0, w.W, w.H, fade(C.WindowBg, style.opacity), L_BG, 0, wr);
        // the thin edge round the whole panel, the way its outside reads in the
        // picture; it sits above the dots so they cannot break it
        outline(0, 0, w.W, w.H, C.Border, L_ROW);
        // ---- moving dots ------------------------------------------------------
        // The field from the reference picture: small dots spread over the whole
        // pane, joined to their neighbours by thin lines so they read as a web,
        // and swaying so the web moves. They sit on the background layer, so the
        // rows draw over them, and the count is a setting.
        if (!w.hud && !w.collapsed && (w.order === 0 || mouseWin === w)) {
        const dotT = Date.now() / 1000, dotN = Math.max(0, Math.min(100, setDotCount.v | 0));
        const dotC = fade(C.Accent, 0.72), linkC = fade(C.Accent, 0.3);
        const edge = Math.max(4, style.rounding + 2);
        const left = edge, right = Math.max(left + 1, w.W - edge);
        const top = style.titleH + 2, bottom = Math.max(top + 1, w.H - edge);
        // Each dot travels in a straight line and turns round at the panel's own
        // edges, and on top of that every dot weaves at its own pace, so the
        // web drifts the whole time instead of standing still.
        const spanX = Math.max(1, right - left), spanY = Math.max(1, bottom - top);
        const dots = [];
        for (let i = 0; i < dotN; i++) {
            const sp = 30 + (i % 5) * 18;
            const dx = Math.sin(i * 12.9898) > 0 ? 1 : -1;
            const dy = Math.sin(i * 78.233) > 0 ? 1 : -1;
            const wa = 0.4 + (i % 4) * 0.22, wp = i * 2.399;
            const x = left + patternBounce(i * 41, dotT * sp * dx, spanX) + Math.sin(dotT * wa + wp) * 10;
            const y = top + patternBounce(i * 67, dotT * sp * 0.7 * dy, spanY) + Math.cos(dotT * wa * 0.9 + wp) * 8;
            dots.push([
                Math.max(left, Math.min(right, x)),
                Math.max(top, Math.min(bottom, y)),
                1.8 + (i % 3) * 0.6,
            ]);
        }
        // The cursor pulls on the dots it comes near, as if the web were tied to
        // the beam: a dot inside the reach leans towards the pointer, the closer
        // the further in, so the whole web swings round towards it.
        const cursorOn = mouseWin === w && mouseX >= 0;
        const cx = cursorOn ? Math.max(left + 1, Math.min(right - 1, mouseX)) : 0;
        const cy = cursorOn ? Math.max(top + 1, Math.min(bottom - 1, mouseY)) : 0;
        const reach = Math.max(90, Math.min(spanX, spanY) * 0.45);
        if (cursorOn)
            for (const d of dots) {
                const dx = cx - d[0], dy = cy - d[1], dist = Math.hypot(dx, dy);
                if (dist < 0.01 || dist > reach)
                    continue;
                const pull = (1 - dist / reach) * (1 - dist / reach) * 0.6;
                d[0] += dx * pull;
                d[1] += dy * pull;
            }
        // each dot is joined to a couple of neighbours, but only while they are
        // near each other, so the lines follow the dots instead of crossing the
        // whole panel
        const near = Math.min(spanX, spanY) * 0.45;
        for (let i = 0; i < dots.length; i++)
            for (let j = i + 1; j < Math.min(dots.length, i + 4); j++) {
                const ax = dots[i][0], ay = dots[i][1], bx = dots[j][0], by = dots[j][1];
                if (Math.hypot(bx - ax, by - ay) > near)
                    continue;
                // The strand bends where the beam touches it: its middle is drawn
                // pulled towards the cursor, so the line reaches out to the
                // pointer rather than lying still under it.
                const mx = (ax + bx) / 2, my = (ay + by) / 2;
                const md = cursorOn ? Math.hypot(cx - mx, cy - my) : 1e9;
                if (md < reach) {
                    const k = (1 - md / reach) * (1 - md / reach) * 0.8;
                    const px = mx + (cx - mx) * k, py = my + (cy - my) * k;
                    line(ax, ay, px, py, 1, linkC, L_BG);
                    line(px, py, bx, by, 1, linkC, L_BG);
                }
                else
                    line(ax, ay, bx, by, 1, linkC, L_BG);
            }
        // the dots near the cursor hang off the beam: the nearer, the brighter
        if (cursorOn)
            for (const d of dots) {
                const dist = Math.hypot(cx - d[0], cy - d[1]);
                if (dist > reach)
                    continue;
                const a = 1 - dist / reach;
                line(d[0], d[1], cx, cy, 1 + a * 1.5, fade(C.Accent, 0.1 + 0.6 * a), L_BG);
            }
        for (const [x, y, s] of dots)
            R(x - s / 2, y - s / 2, s, s, dotC, L_BG, 0, s / 2);
        // a small bright node where the beam meets the panel, so the end of the
        // cursor line is readable while it is over the web
        if (cursorOn)
            R(cx - 2.5, cy - 2.5, 5, 5, fade(C.Accent, 0.9), L_BG, 0, 2.5);
        }
        R(0, 0, w.W, w.H, C.Border, L_FILL, 0, wr, ALL_CORNERS, TEX_RING);
        if (!w.collapsed) {
            const gc = w.grip.held ? C.GripActive : w.grip.hov ? C.GripHovered : C.Grip;
            for (let k = 1; k <= 3; k++)
                line(w.W - 4 - k * 6, w.H - 4, w.W - 4, w.H - 4 - k * 6, 2.5, gc, L_FILL);
        }
        cur = null;
    }
    function drawModal(w) {
        const m = modal;
        w.popupNext = { x: 0, y: 0, w: w.W, h: w.H };
        R(0, 0, w.W, w.H, C.ModalDim, L_POPUP, 0, winRadius());
        const lh = style.fontSize + 8, bw = Math.min(520, w.W - 80);
        const bh = 16 + lh + 8 + m.body.length * lh + 14 + style.frameH + 16;
        const bx = (w.W - bw) / 2, by = Math.max(style.titleH + 8, (w.H - bh) / 2);
        RR(bx, by, bw, bh, C.PopupBg, L_POPUPROW, 1.6);
        R(bx, by, bw, bh, C.Border, L_MODAL, 0, style.rounding * 1.6, ALL_CORNERS, TEX_RING);
        let y = by + 16;
        T(bx + 18, y, bw - 36, lh, m.title, C.Accent, ALIGN_LEFT, L_MODAL, style.fontSize + 2);
        y += lh + 8;
        for (const line of m.body) {
            T(bx + 18, y, bw - 36, lh, line, C.Text, ALIGN_LEFT, L_MODAL);
            y += lh;
        }
        y += 14;
        const btnW = 120, gap = 10;
        const yesX = bx + bw - 18 - btnW, noX = yesX - gap - btnW;
        const nb = behavior(m.id + "/no", noX, y, btnW, style.frameH), yb = behavior(m.id + "/yes", yesX, y, btnW, style.frameH);
        RR(noX, y, btnW, style.frameH, nb.held ? C.FrameBgActive : nb.hov ? C.FrameBgHovered : C.FrameBg, L_MODAL);
        RR(yesX, y, btnW, style.frameH, yb.held ? C.ButtonActive : yb.hov ? C.ButtonHovered : C.Button, L_MODAL);
        T(noX, y, btnW, style.frameH, m.no, C.Text, ALIGN_CENTER, L_MODAL);
        T(yesX, y, btnW, style.frameH, m.yes, C.Text, ALIGN_CENTER, L_MODAL);
        if (nb.clicked) {
            modal = null;
            openPopup = null;
        }
        if (yb.clicked) {
            const f = m.onYes;
            modal = null;
            openPopup = null;
            try {
                f();
            }
            catch (e) {
                errOnce("confirm", e);
            }
        }
    }
    function text(s, c = C.Text) {
        const h = style.fontSize + 8;
        const [x, y] = item(textW(s), h);
        T(x + (style.rows ? 12 : 0), y, Math.max(textW(s), fullW()), h, s, c, ALIGN_LEFT, L_FRAME);
    }
    function button(label, width) {
        const [disp, id] = labelId(label);
        const bw = width ?? textW(disp) + style.framePadX * 2;
        let x, y, bh;
        if (style.rows) {
            const joined = cur.sameLine;
            [x, y] = item(bw, style.rowH, style.rowGap);
            if (!joined) {
                RR(x, y, fullW(), style.rowH, C.RowBg, L_ROW);
                outline(x, y, fullW(), style.rowH, C.Border);
            }
            bh = style.frameH;
            y += (style.rowH - bh) / 2;
            if (!joined)
                x += 6;
        }
        else {
            bh = style.frameH;
            [x, y] = item(bw, bh);
        }
        const b = behavior(id, x, y, bw, bh);
        RR(x, y, bw, bh, b.held ? C.ButtonActive : b.hov ? C.ButtonHovered : C.Button, L_FRAME);
        T(x, y, bw, bh, disp, C.Text, ALIGN_CENTER, L_FRAME);
        return b.clicked;
    }

    function checkbox(label, r, desc) {
        const [disp, id] = labelId(label);
        if (style.rows) {
            const rw = row(id, disp, true);
            if (rw.b.clicked)
                r.v = !r.v;
            const bs = style.frameH - 4, bx = rw.cx, by = rw.y + (rw.h - bs) / 2;
            RR(bx, by, bs, bs, rw.b.held ? C.FrameBgActive : rw.b.hov ? C.FrameBgHovered : C.FrameBg, L_FRAME, 0.7);
            if (r.v)
                tickMark(bx, by, bs, C.Check);
            if (desc)
                T(bx + bs + 10, rw.y, rw.cw - bs - 10, rw.h, desc, C.TextDisabled, ALIGN_LEFT, L_FRAME);
            return rw.b.clicked;
        }
        const sz = style.frameH, lw = textW(disp), gap = style.spacingX;
        const [x, y] = item(sz + gap + lw, sz);
        const b = behavior(id, x, y, sz + gap + lw, sz);
        if (b.clicked)
            r.v = !r.v;
        RR(x, y, sz, sz, b.held ? C.FrameBgActive : b.hov ? C.FrameBgHovered : C.FrameBg, L_FRAME, 0.7);
        if (r.v)
            tickMark(x, y, sz, C.Check);
        T(x + sz + gap, y, lw, sz, disp, C.Text, ALIGN_LEFT, L_FRAME);
        return b.clicked;
    }
    function slider(label, r, min, max, isInt, decimals) {
        const [disp, id] = labelId(label);
        const fmt = (v) => isInt ? String(Math.round(v)) : v.toFixed(decimals);
        let fx, fy, fw, fh, hy, hh;
        if (style.rows) {
            const rw = row(id, disp, false);
            fx = rw.cx;
            fw = rw.cw;
            fh = style.frameH - 4;
            fy = rw.y + (rw.h - fh) / 2;
            hy = rw.y;
            hh = rw.h;
        }
        else {
            fw = Math.max(80, Math.floor(fullW() * 0.62));
            fh = style.frameH;
            [fx, fy] = item(fw + style.spacingX + textW(disp), fh);
            hy = fy;
            hh = fh;
            T(fx + fw + style.spacingX, fy, textW(disp), fh, disp, C.Text, ALIGN_LEFT, L_FRAME);
        }
        sliderIds.add(id);
        const b = behavior(id, fx, hy, fw, hh);
        let changed = false;
        if (b.held && mouseWin === cur) {
            let v = min + clamp01((mouseX - fx) / fw) * (max - min);
            if (isInt)
                v = Math.round(v);
            if (v !== r.v) {
                r.v = v;
                changed = true;
            }
        }
        const f = clamp01((r.v - min) / (max - min || 1));
        RR(fx, fy, fw, fh, b.held ? C.FrameBgActive : b.hov ? C.FrameBgHovered : C.FrameBg, L_FRAME);
        RR(fx, fy, fw * f, fh, b.held ? C.SliderFillActive : C.SliderFill, L_FILL);
        // the value sits in the middle of the bar, and a small grab shows where
        // it is, the way the bar reads in the picture
        T(fx, fy, fw, fh, fmt(r.v), C.Text, ALIGN_CENTER, L_FRAME);
        RR(fx + Math.max(0, fw * f - 2), fy, 4, fh, b.held ? C.SliderGrabActive : C.SliderGrab, L_FILL, 0.6);
        return changed;
    }
    const sliderFloat = (label, r, min, max, decimals = 2) => slider(label, r, min, max, false, decimals);
    const sliderInt = (label, r, min, max) => slider(label, r, min, max, true, 0);
    function combo(label, r, items) {
        const [disp, id] = labelId(label);
        const win = cur;
        let fx, fy, fw, fh, b, popY;
        if (style.rows) {
            const rw = row(id, disp, true);
            fx = rw.cx;
            fw = rw.cw;
            fh = style.frameH - 4;
            fy = rw.y + (rw.h - fh) / 2;
            b = rw.b;
            popY = rw.y + rw.h;
        }
        else {
            fw = Math.max(80, Math.floor(fullW() * 0.62));
            fh = style.frameH;
            [fx, fy] = item(fw + style.spacingX + textW(disp), fh);
            b = behavior(id, fx, fy, fw, fh);
            popY = fy + fh + 2;
            T(fx + fw + style.spacingX, fy, textW(disp), fh, disp, C.Text, ALIGN_LEFT, L_FRAME);
        }
        if (b.clicked)
            openPopup = openPopup === id ? null : id;
        const isOpen = openPopup === id;
        RR(fx, fy, fw, fh, isOpen || b.held ? C.FrameBgActive : b.hov ? C.FrameBgHovered : C.FrameBg, L_FRAME);
        RR(fx + fw - fh, fy, fh, fh, b.hov || isOpen ? C.ButtonHovered : C.Button, L_FILL);
        T(fx + 8, fy, fw - fh - 8, fh, items[r.v] ?? "", C.Text, ALIGN_LEFT, L_FRAME);
        T(fx + fw - fh, fy, fh, fh, "\u25BC", C.Text, ALIGN_CENTER, L_FRAME);
        let changed = false;
        if (isOpen) {
            const rowH = style.frameH, pr = { x: fx, y: popY + 2, w: fw, h: items.length * rowH + 8 };
            if (io.pressed && !b.hov && (mouseWin !== win || !inRect(mouseX, mouseY, win.popup)))
                openPopup = null;
            if (openPopup === id) {
                win.popupNext = pr;
                RR(pr.x, pr.y, pr.w, pr.h, C.PopupBg, L_POPUP);
                for (let i = 0; i < items.length; i++) {
                    const iy = pr.y + 4 + i * rowH;
                    const ib = behavior(id + "/" + i, pr.x + 4, iy, pr.w - 8, rowH);
                    if (ib.hov || i === r.v)
                        RR(pr.x + 4, iy, pr.w - 8, rowH, ib.hov ? C.HeaderHovered : C.Header, L_POPUPROW);
                    T(pr.x + 12, iy, pr.w - 16, rowH, items[i], C.Text, ALIGN_LEFT, L_POPUPROW);
                    if (ib.clicked) {
                        r.v = i;
                        changed = true;
                        openPopup = null;
                    }
                }
            }
        }
        return changed;
    }
    function collapsingHeader(label, defaultOpen = false) {
        const [disp, id] = labelId(label);
        if (!openHeaders.has(id))
            openHeaders.set(id, defaultOpen);
        const fw = fullW(), fh = style.rows ? style.rowH : style.frameH;
        const [x, y] = item(fw, fh, style.rows ? style.rowGap : style.spacingY);
        const b = behavior(id, x, y, fw, fh);
        if (b.clicked)
            openHeaders.set(id, !openHeaders.get(id));
        const isOpen = !!openHeaders.get(id);
        RR(x, y, fw, fh, b.held ? C.HeaderActive : b.hov ? C.HeaderHovered : C.Header, L_FRAME);
        outline(x, y, fw, fh, C.Border);
        T(x, y, fh, fh, isOpen ? "\u25BC" : "\u25BA", C.Text, ALIGN_CENTER, L_FRAME);
        T(x + fh, y, fw - fh, fh, disp, C.Text, ALIGN_LEFT, L_FRAME);
        return isOpen;
    }
    function separator() { const [x, y] = item(fullW(), 2); R(x, y, fullW(), 2, C.Separator, L_FRAME, 0, 1); }
    function spacing() { item(0, style.spacingY); }
    function sameLine() { if (cur)
        cur.sameLine = true; }
    function indent(px = 16) { if (cur)
        cur.indent += px; }
    function unindent(px = 16) { if (cur)
        cur.indent = Math.max(0, cur.indent - px); }
    function progressBar(frac, overlay) {
        const fw = fullW(), fh = style.frameH;
        const [x, y] = item(fw, fh);
        RR(x, y, fw, fh, C.FrameBg, L_FRAME);
        RR(x, y, fw * clamp01(frac), fh, C.PlotHistogram, L_FILL);
        T(x, y, fw, fh, overlay ?? Math.round(clamp01(frac) * 100) + "%", C.Text, ALIGN_CENTER, L_FRAME);
    }
    function beginTabBar(id) {
        const h = style.rows ? style.frameH + 4 : style.frameH;
        const [, y] = item(fullW(), h, style.spacingY + 2);
        const win = cur;
        bar = { id: win.title + "/" + id, y, nx: style.pad + win.indent, h, n: 0, contentY: win.cy, pageH: Infinity };
        const next = tabNext.get(bar.id);
        if (next !== undefined) {
            tabSel.set(bar.id, next);
            tabNext.delete(bar.id);
            win.scroll = win.scrollTarget = 0;
        }
        if (!measuring && style.pageMode !== 2) {
            bar.pageH = style.pageMode === 0 ? style.pageH : measure(settings);
            win.clipOn = true;
            win.clipTop = bar.contentY;
            win.clipBot = bar.contentY + bar.pageH;
            win.scroll += (win.scrollTarget - win.scroll) * 0.35;
            if (Math.abs(win.scrollTarget - win.scroll) < 0.5)
                win.scroll = win.scrollTarget;
        }
        return true;
    }
    function tabItem(label) {
        if (!bar)
            return false;
        const [disp] = labelId(label);
        const tid = bar.id + "/" + label;
        if (!tabSel.has(bar.id))
            tabSel.set(bar.id, tid);
        const n = tabCount.get(bar.id) ?? 0, gap = 3;
        const tw = style.tabsFill && n > 0 ? (fullW() - gap * (n - 1)) / n : textW(disp) + style.framePadX * 2;
        const x = bar.nx;
        bar.nx += tw + gap;
        bar.n++;
        const win = cur, clip = win.clipOn;
        win.clipOn = false;
        const b = behavior(tid, x, bar.y, tw, bar.h);
        if (b.clicked)
            tabNext.set(bar.id, tid);
        const sel = tabSel.get(bar.id) === tid;
        RR(x, bar.y, tw, bar.h, sel ? C.TabActive : b.hov ? C.TabHovered : C.Tab, L_FRAME);
        T(x, bar.y, tw, bar.h, disp, sel ? C.TextOnActive : C.Text, ALIGN_CENTER, L_FRAME);
        win.clipOn = clip;
        return sel;
    }
    function endTabBar() {
        const win = cur;
        if (bar && win && !measuring) {
            tabCount.set(bar.id, bar.n);
            if (win.clipOn) {
                const used = win.cy - bar.contentY, pageH = bar.pageH, maxScroll = Math.max(0, used - pageH);
                if (io.scroll && (mouseWin === win || (!mouseWin && win.order === 0)))
                    win.scrollTarget += io.scroll;
                if (io.pressed && mouseWin === win && mouseY >= win.clipTop && mouseY < win.clipBot)
                    scrollDrag = { win, y: mouseY, start: win.scrollTarget, on: false };
                if (scrollDrag && scrollDrag.win === win) {
                    if (!io.down)
                        scrollDrag = null;
                    else if (mouseWin === win) {
                        const dy = mouseY - scrollDrag.y;
                        if (!scrollDrag.on && maxScroll > 0 && Math.abs(dy) > 14 && !isDragWidget(activeId)) {
                            scrollDrag.on = true;
                            activeId = "##scrolldrag";
                            activeWin = win;
                        }
                        if (scrollDrag.on)
                            win.scrollTarget = win.scroll = scrollDrag.start - dy;
                    }
                }
                win.clipOn = false;
                if (maxScroll > 0) {
                    const trackH = pageH - 14, tx = win.W - style.pad - 8, thumbH = Math.max(28, trackH * pageH / used);
                    const sid = win.title + "/##sb";
                    let ty = win.clipTop + (trackH - thumbH) * (win.scroll / maxScroll);
                    const sb = behavior(sid, tx - 6, ty, 20, thumbH);
                    if (sb.hov && io.pressed && activeId === sid)
                        sbGrab = mouseY - ty;
                    if (sb.held && mouseWin === win) {
                        win.scrollTarget = win.scroll = (mouseY - sbGrab - win.clipTop) / (trackH - thumbH) * maxScroll;
                    }
                    win.scrollTarget = Math.max(0, Math.min(maxScroll, win.scrollTarget));
                    win.scroll = Math.max(0, Math.min(maxScroll, win.scroll));
                    ty = win.clipTop + (trackH - thumbH) * (win.scroll / maxScroll);
                    R(tx, win.clipTop, 6, trackH, C.FrameBg, L_FRAME, 0, 3);
                    R(tx, ty, 6, thumbH, sb.held ? C.SliderFillActive : sb.hov ? C.SliderGrab : C.SliderFill, L_FILL, 0, 3);
                }
                else {
                    win.scrollTarget = win.scroll = 0;
                }
                win.sbVisible = maxScroll > 0;
                win.cy = bar.contentY + pageH;
                win.rowY = win.cy;
                win.rowH = 0;
                win.sameLine = false;
            }
            R(style.pad, bar.y + bar.h + 1, fullW(), 3, C.TabActive, L_FRAME, 0, 1.5);
        }
        bar = null;
    }
    const hudWin = newWin("__hud");
    hudWin.hud = true;
    hudWin.W = 700;
    let hudP = null, hudF = [0, 0, 1], hudY = 0;
    const notes = [];
    const t0 = Date.now();
    const two = (n) => (n < 10 ? "0" : "") + n;
    const hms = (sec) => two(Math.floor(sec / 3600)) + ":" + two(Math.floor(sec / 60) % 60) + ":" + two(Math.floor(sec) % 60);
    let fpsShown = 0, fpsAt = 0, batAt = 0, hudContentAt = 0;
    const hud = {
        app: "", fps: 0, battery: -1,
        GOOD: "#55ff66", WARN: "#ffd84a", BAD: "#ff5566",
        col: (s, hex) => "<color=" + hex + ">" + s + "</color>",
        session: () => hms((Date.now() - t0) / 1000),
        clock: () => { const d = new Date(); return two(d.getHours()) + ":" + two(d.getMinutes()) + ":" + two(d.getSeconds()); },
        line: (s, c = [1, 1, 1, 1], size = HUD_FONT) => { T(0, hudY, hudWin.W, size + 8, s, c, ALIGN_LEFT, L_FRAME, size); hudY += size + 8; },
        gap: (px = 8) => { hudY += px; },
    };
    function notify(s, secs = 4) {
        notes.push({ s, until: Date.now() + secs * 1000 });
        while (notes.length > 5)
            notes.shift();
        hudContentAt = 0;
    }
    function updateHud() {
        const now = Date.now();
        while (notes.length && notes[0].until < now)
            notes.shift();
        const show = setHud.v || notes.length > 0;
        const content = now - hudContentAt >= 100 || (show !== !!hudWin.shown);
        if (!show)
            return content;
        const t = headT();
        if (!t)
            return content;
        const p = get3(t, "get_position"), f = get3(t, "get_forward"), u = get3(t, "get_up");
        if (!p || !f || !u)
            return content;
        const right = norm(cross(u, f));
        const target = add(add(p, mul(f, HUD_OFFSET[2])), add(mul(right, HUD_OFFSET[0]), mul(u, HUD_OFFSET[1])));
        hudP = hudP ? add(hudP, mul(sub(target, hudP), 0.25)) : target;
        hudF = norm(add(hudF, mul(sub(f, hudF), 0.25)));
        faceAt(hudWin, hudP, sub(hudP, hudF));
        hudWin.P = hudP;
        hudWin.poseDirty = true;
        hudWin.placed = true;
        hudWin.visible = true;
        if (!content)
            return false;
        hudContentAt = now;
        if (now - fpsAt > 500) {
            fpsAt = now;
            fpsShown = fps;
        }
        if (batteryM && now - batAt > 10000) {
            batAt = now;
            try {
                hud.battery = batteryM.invoke();
            }
            catch {
                hud.battery = -1;
            }
        }
        hud.app = appId;
        hud.fps = fpsShown;
        cur = hudWin;
        hudWin.rc.length = 0;
        hudWin.tc.length = 0;
        hudY = 0;
        if (setHud.v) {
            try {
                drawHud(hud);
            }
            catch (e) {
                errOnce("drawHud", e);
            }
        }
        if (notes.length) {
            hud.gap(10);
            for (const n of notes)
                hud.line("\u25B8 " + n.s, C.Accent, HUD_FONT - 2);
        }
        cur = null;
        return true;
    }

    let hookOwner = null;
    function withOwner(pl, fn) {
        const prev = hookOwner;
        hookOwner = pl;
        try {
            return fn();
        }
        finally {
            hookOwner = prev;
        }
    }
    let attachOK = false, replaceOK = false;
    try {
        const realAttach = Interceptor.attach.bind(Interceptor);
        const w = function (target, cb, data) {
            const l = realAttach(target, cb, data);
            if (hookOwner && hookOwner.attaches)
                hookOwner.attaches.push(l);
            return l;
        };
        Interceptor.attach = w;
        attachOK = Interceptor.attach === w;
    }
    catch (e) { }
    try {
        const realReplace = Interceptor.replace.bind(Interceptor);
        const w = function (target, rep, data) {
            const r = realReplace(target, rep, data);
            if (hookOwner && hookOwner.replaced)
                hookOwner.replaced.push(target);
            return r;
        };
        Interceptor.replace = w;
        replaceOK = Interceptor.replace === w;
    }
    catch (e) { }
    let implHookOK = false;
    try {
        let proto = Il2Cpp.Method && Il2Cpp.Method.prototype, desc = null;
        while (proto && !(desc = Object.getOwnPropertyDescriptor(proto, "implementation")))
            proto = Object.getPrototypeOf(proto);
        if (desc && desc.set && desc.configurable !== false) {
            const origSet = desc.set;
            Object.defineProperty(proto, "implementation", {
                configurable: true, enumerable: desc.enumerable, get: desc.get,
                set(fn) {
                    if (hookOwner && hookOwner.impls) {
                        let addr = null;
                        try {
                            addr = this.virtualAddress;
                        }
                        catch { }
                        hookOwner.impls.push({ method: this, addr });
                    }
                    origSet.call(this, fn);
                },
            });
            implHookOK = true;
        }
    }
    catch (e) {
        log("plugins: can't wrap method.implementation (" + e + ")");
    }
    if (!attachOK || !replaceOK)
        log("plugins: this Frida won't let me track Interceptor hooks - a plugin that uses Interceptor.attach/replace directly will keep those hooks after you switch it off (restart frida to clear them). method.implementation hooks still untrack fine.");
    log("plugins: hook tracking - Interceptor.attach " + (attachOK ? "yes" : "NO") + ", Interceptor.replace " + (replaceOK ? "yes" : "NO") +
        ", method.implementation " + (implHookOK ? "yes" : "NO"));
    const pluginList = [];
    let pluginDir = "", pluginsScanned = false, pluginScanPending = false;
    function libc(name, ret, args) {
        const p = Module.findGlobalExportByName(name);
        return p ? new NativeFunction(p, ret, args) : null;
    }
    const c_opendir = libc("opendir", "pointer", ["pointer"]), c_readdir = libc("readdir", "pointer", ["pointer"]);
    const c_closedir = libc("closedir", "int", ["pointer"]), c_mkdir = libc("mkdir", "int", ["pointer", "int"]);
    function listJs(dir) {
        if (!c_opendir || !c_readdir)
            return null;
        const d = c_opendir(Memory.allocUtf8String(dir));
        if (d.isNull())
            return null;
        const out = [];
        try {
            for (let i = 0; i < 500; i++) {
                const ent = c_readdir(d);
                if (ent.isNull())
                    break;
                const type = ent.add(18).readU8(), name = ent.add(19).readUtf8String() ?? "";
                if ((type === 8 || type === 0) && /\.js$/i.test(name))
                    out.push(name);
            }
        }
        finally {
            if (c_closedir)
                c_closedir(d);
        }
        return out.sort();
    }
    // File access through corlib: nothing in this script reached the disk
    // directly before, so the plugin loader called a File that was never defined
    // and every plugin failed with "can't read". These two calls cover it.
    const File = (() => {
        const io = () => Il2Cpp.corlib.class("System.IO.File");
        return {
            readAllText: (path) => String(io().method("ReadAllText", 1).invoke(Il2Cpp.string(path))),
            writeAllText: (path, text) => io().method("WriteAllText", 2).invoke(Il2Cpp.string(path), Il2Cpp.string(text)),
        };
    })();
    // The game's own files folder - the one the soundboard and the plugins use.
    let filesDirCache = "";
    function filesDir() {
        if (filesDirCache)
            return filesDirCache;
        let base = "";
        try {
            base = String(need(asmCore, "UnityEngine.Application").method("get_persistentDataPath", 0).invoke().content);
        }
        catch { }
        if (!base && appId)
            base = "/sdcard/Android/data/" + appId + "/files";
        filesDirCache = base;
        return base;
    }
    const EXAMPLE_PLUGIN = [
        "// example_plugin.js - every .js file in this folder becomes a plugin in the Plugins tab.",
        "//",
        "// EASIEST WAY - declare your settings with props() and the menu draws the controls for you:",
        "//   type \"bool\"   -> checkbox      type \"float\" -> slider     type \"int\"    -> int slider",
        "//   type \"select\" -> dropdown      type \"text\"  -> text field  type \"button\" -> button",
        "//   type \"label\"  -> a line of text",
        "var p = props([",
        "    { type: \"bool\",   key: \"enabled\", label: \"Enabled\", default: false, desc: \"master switch\" },",
        "    { type: \"float\",  key: \"speed\",   label: \"Speed\",   min: 1, max: 20, default: 5, decimals: 1 },",
        "    { type: \"int\",    key: \"count\",   label: \"Count\",   min: 1, max: 30, default: 10 },",
        "    { type: \"select\", key: \"mode\",    label: \"Mode\",    options: [\"Normal\", \"Fast\", \"Insane\"], default: \"Normal\" },",
        "    { type: \"text\",   key: \"itemId\",  label: \"Item id\", default: \"Weapon_0100\" },",
        "    { type: \"button\", label: \"Do The Thing\", onClick: function () {",
        "        // read any setting as p.<key>:",
        "        notify(\"speed=\" + p.speed + \" mode=\" + p.mode + \" enabled=\" + p.enabled);",
        "    } },",
        "]);",
        "",
        "// read your settings anywhere with p.speed, p.mode, p.enabled, p.count, p.itemId ...",
        "onFrame(function () {",
        "    if (!p.enabled) return;",
        "    // runs every frame on Unity's main thread - keep it light",
        "});",
        "",
        "// You can STILL add your own custom widgets below the auto ones if you want:",
        "// tab(function (ui) { ui.text(\"custom row\"); });",
        "",
        "// undo work when the user switches this plugin off:",
        "onDisable(function () { /* put game values back here */ });",
        "",
        "log(\"example plugin loaded - open its section in the Plugins tab\");",
        "",
    ].join("\n");
    function runPlugin(pl, code) {
        const push = (m) => {
            const line = String(m);
            pl.logs.push(line.length > 90 ? line.slice(0, 90) + "..." : line);
            if (pl.logs.length > 6)
                pl.logs.shift();
            console.log("[" + pl.name + "] " + line);
        };
        const pconsole = { log: push, warn: push, error: push, info: push };
        pl.code = code;
        pl.attaches = [];
        pl.replaced = [];
        pl.impls = [];
        pl.timers = [];
        pl.cleanup = [];
        pl.fails = 0;
        pl.props = undefined;
        if (pl.enabled === undefined)
            pl.enabled = true;
        const api = {
            file: pl.file, name: pl.name,
            tab: (fn) => { pl.draw = typeof fn === "function" ? fn : null; },
            onFrame: (fn) => { pl.frame = typeof fn === "function" ? fn : null; },
            onDisable: (fn) => { if (typeof fn === "function")
                pl.cleanup.push(fn); },
            props: (defs) => makeProps(pl, Array.isArray(defs) ? defs : []),
        };
        const pIl2Cpp = new Proxy(Il2Cpp, { get(t, k) {
                if (k === "perform")
                    return (block, flag) => t.perform(() => withOwner(pl, block), flag);
                return Reflect.get(t, k, t);
            } });
        const pSetTimeout = (fn, ms, ...a) => { const id = setTimeout(() => { if (pl.enabled)
            withOwner(pl, () => fn(...a)); }, ms); pl.timers.push({ kind: "t", id }); return id; };
        const pSetInterval = (fn, ms, ...a) => { const id = setInterval(() => { if (pl.enabled)
            withOwner(pl, () => fn(...a)); }, ms); pl.timers.push({ kind: "i", id }); return id; };
        const pMain = (fn, ms) => globalThis.__imguiMain(() => { if (pl.enabled)
            withOwner(pl, fn); }, ms);
        try {
            const fn = new Function("tab", "onFrame", "onDisable", "props", "log", "notify", "ref", "ui", "plugin", "console", "mainThread", "Il2Cpp", "setTimeout", "setInterval", "clearTimeout", "clearInterval", code);
            withOwner(pl, () => fn(api.tab, api.onFrame, api.onDisable, api.props, push, notify, ref, ui, api, pconsole, pMain, pIl2Cpp, pSetTimeout, pSetInterval, clearTimeout, clearInterval));
            pl.status = "loaded";
        }
        catch (e) {
            pl.status = "error: " + e;
            push("load failed: " + e);
        }
    }
    function disablePlugin(pl) {
        if (pl.enabled === false)
            return;
        pl.enabled = false;
        for (const fn of pl.cleanup ?? []) {
            try {
                withOwner(pl, fn);
            }
            catch (e) {
                errOnce(pl.name + " onDisable", e);
            }
        }
        for (const t of pl.timers ?? []) {
            try {
                t.kind === "t" ? clearTimeout(t.id) : clearInterval(t.id);
            }
            catch { }
        }
        let n = 0;
        for (const l of (pl.attaches ?? []).slice().reverse()) {
            try {
                l.detach();
                n++;
            }
            catch (e) {
                errOnce(pl.name + " detach", e);
            }
        }
        const done = new Set();
        const targets = [...(pl.impls ?? []).map(r => r.addr), ...(pl.replaced ?? [])].reverse();
        for (const tgt of targets) {
            if (!tgt)
                continue;
            const key = String(tgt);
            if (done.has(key))
                continue;
            done.add(key);
            try {
                Interceptor.revert(tgt);
                n++;
            }
            catch (e) {
                errOnce(pl.name + " revert", e);
            }
        }
        try {
            Interceptor.flush();
        }
        catch { }
        pl.attaches = [];
        pl.replaced = [];
        pl.impls = [];
        pl.timers = [];
        pl.cleanup = [];
        pl.draw = null;
        pl.frame = null;
        pl.status = "off" + (n ? " (" + n + " hooks removed)" : "");
        log("plugin off: " + pl.file + (n ? " - " + n + " hooks removed" : ""));
    }
    function enablePlugin(pl) {
        if (pl.enabled)
            return;
        pl.enabled = true;
        if (pl.code !== undefined) {
            runPlugin(pl, pl.code);
            log("plugin on: " + pl.file + " - " + pl.status);
        }
    }
    function setPlugin(pl, on) {
        globalThis.__imguiMain(() => { on ? enablePlugin(pl) : disablePlugin(pl); if (pl.toggle)
            pl.toggle.v = !!pl.enabled; });
    }
    function scanPlugins() {
        if (!pluginDir)
            return 0;
        if (c_mkdir)
            try {
                c_mkdir(Memory.allocUtf8String(pluginDir), 0o771);
            }
            catch { }
        let files = listJs(pluginDir);
        if (files === null) {
            log("plugins: can't read " + pluginDir);
            return 0;
        }
        if (files.length === 0 && !pluginsScanned) {
            try {
                File.writeAllText(pluginDir + "/example_plugin.js", EXAMPLE_PLUGIN);
                files = ["example_plugin.js"];
            }
            catch (e) {
                log("plugins: couldn't write the example: " + e);
            }
        }
        pluginsScanned = true;
        let added = 0;
        for (const f of files) {
            if (pluginList.some(p => p.file === f))
                continue;
            let code = "";
            try {
                code = File.readAllText(pluginDir + "/" + f);
            }
            catch (e) {
                pluginList.push({ name: f, file: f, builtin: false, status: "can't read: " + e, logs: [], draw: null, frame: null, fails: 0 });
                continue;
            }
            const pl = { name: f.replace(/\.js$/i, "").replace(/^\d+_/, ""), file: f, builtin: false, status: "loading", logs: [], draw: null, frame: null, fails: 0 };
            pluginList.push(pl);
            globalThis.__imguiMain(() => runPlugin(pl, code));
            added++;
        }
        log("plugins: " + added + " loaded from " + pluginDir);
        return added;
    }
    function requestScan() {
        if (pluginScanPending || !pluginDir)
            return;
        pluginScanPending = true;
        setTimeout(() => Il2Cpp.perform(() => { try {
            scanPlugins();
        }
        finally {
            pluginScanPending = false;
        } }), 0);
    }
    function pluginsFrame() {
        if (!pluginDir) {
            const base = filesDir();
            if (base) {
                pluginDir = base + "/imgui_plugins";
                requestScan();
            }
        }
        for (const pl of pluginList) {
            if (!pl.frame || pl.enabled === false)
                continue;
            try {
                pl.frame();
                pl.fails = 0;
            }
            catch (e) {
                errOnce(pl.name + " onFrame", e);
                if (++pl.fails >= 3) {
                    pl.frame = null;
                    pl.status = "onFrame switched off: " + e;
                }
            }
        }
    }
    function makeProps(pl, defs) {
        pl.props = defs.filter(d => d && d.type);
        pl.propRefs = pl.propRefs ?? {};
        const bag = {};
        for (const d of pl.props) {
            if (!d.key || d.type === "button" || d.type === "label")
                continue;
            const def = d.default !== undefined ? d.default
                : d.type === "bool" ? false
                    : d.type === "select" ? (d.options?.[0] ?? "")
                        : d.type === "text" ? (d.values?.[0] ?? "")
                            : (d.min ?? 0);
            const r = pl.propRefs[d.key] ?? (pl.propRefs[d.key] = ref(d.type === "select" ? Math.max(0, (d.options ?? []).indexOf(def))
                : d.type === "text" ? Math.max(0, (d.values ?? [def]).indexOf(def))
                    : def));
            Object.defineProperty(bag, d.key, {
                enumerable: true,
                get: () => d.type === "select" ? (d.options ?? [])[r.v] ?? ""
                    : d.type === "text" ? ((d.values && d.values.length) ? d.values[r.v] ?? "" : (r.strv ?? def))
                        : r.v,
                set: (v) => {
                    if (d.type === "select") {
                        const i = (d.options ?? []).indexOf(v);
                        if (i >= 0)
                            r.v = i;
                    }
                    else if (d.type === "text") {
                        if (d.values && d.values.length) {
                            const i = d.values.indexOf(v);
                            if (i >= 0)
                                r.v = i;
                        }
                        else
                            r.strv = v;
                    }
                    else
                        r.v = v;
                },
            });
        }
        pl.propBag = bag;
        return bag;
    }
    function drawProps(pl) {
        if (!pl.props)
            return;
        for (const d of pl.props) {
            const r = d.key ? pl.propRefs[d.key] : null;
            try {
                switch (d.type) {
                    case "bool":
                        if (r)
                            checkbox(d.label ?? d.key, r, d.desc);
                        break;
                    case "float":
                        if (r)
                            sliderFloat(d.label ?? d.key, r, d.min ?? 0, d.max ?? 1, d.decimals ?? 2);
                        break;
                    case "int":
                        if (r)
                            sliderInt(d.label ?? d.key, r, d.min ?? 0, d.max ?? 10);
                        break;
                    case "select":
                        if (r)
                            combo(d.label ?? d.key, r, d.options ?? []);
                        break;
                    case "text":
                        drawTextProp(pl, d, r);
                        break;
                    case "button":
                        if (button(d.label ?? d.key ?? "Button") && d.onClick) {
                            try {
                                withOwner(pl, d.onClick);
                            }
                            catch (e) {
                                errOnce(pl.name + " " + (d.key ?? "button"), e);
                            }
                        }
                        break;
                    case "label":
                        text(d.label ?? "", C.TextDisabled);
                        break;
                }
            }
            catch (e) {
                errOnce(pl.name + " prop " + (d.key ?? d.type), e);
            }
        }
    }
    function drawTextProp(pl, d, r) {
        const hasList = !!(d.values && d.values.length);
        const shown = hasList ? (d.values[r.v] ?? "") : (r.strv ?? d.default ?? "");
        if (button((d.label ?? d.key) + ": " + (shown || "(unset)"))) {
            if (hasList) {
                r.v = (r.v + 1) % d.values.length;
            }
            else
                notify((d.label ?? d.key) + " is set from the REPL: plugins.set(\"" + pl.name + "\", \"" + d.key + "\", value)");
        }
        if (d.desc) {
            sameLine();
            text(d.desc, C.TextDisabled);
        }
    }
    function pluginPage(pl) {
        if (pl.props && pl.props.length)
            drawProps(pl);
        if (pl.draw) {
            try {
                pl.draw(ui);
            }
            catch (e) {
                pl.draw = null;
                pl.status = "tab switched off: " + e;
                notify(pl.name + ": tab error");
            }
        }
        else if (!(pl.props && pl.props.length))
            text(pl.status === "loaded" ? "(this plugin has no tab UI - it just runs)" : pl.status, C.TextDisabled);
        separator();
        text(pl.file + " - " + pl.status, C.TextDisabled);
        for (const l of pl.logs)
            text(l, C.TextDisabled);
    }
    function pluginsTab() {
        const list = filePlugins();
        text("Folder: " + (pluginDir || "resolving..."), C.TextDisabled);
        if (button("Load New Plugins")) {
            requestScan();
            notify("Scanning plugins folder");
        }
        sameLine();
        if (button("All On"))
            for (const pl of list)
                setPlugin(pl, true);
        sameLine();
        if (button("All Off"))
            for (const pl of list)
                setPlugin(pl, false);
        if (!list.length)
            text("No plugins yet - put .js files in the folder above, then Load New Plugins.", C.TextDisabled);
        for (const pl of list) {
            const on = !!pl.enabled;
            const tag = pl.status.startsWith("error") ? "   [ERROR]" : on ? "   [ON]" : "   [OFF]";
            if (!collapsingHeader(pl.name + tag + "###plugin:" + pl.file, false))
                continue;
            indent(12);
            const t = pl.toggle ?? (pl.toggle = ref(on));
            if (checkbox("Enabled", t, pl.file + " - " + pl.status))
                setPlugin(pl, t.v);
            if (on) {
                const nh = hookCount(pl);
                text("hooks recorded: " + nh + " (Off removes these)", C.TextDisabled);
                if (nh === 0 && /\.implementation\s*=|Interceptor\.(attach|replace)/.test(pl.code ?? ""))
                    text("this plugin hooks but none were recorded - Off can't undo them; restart frida instead", [1, 0.6, 0.4, 1]);
            }
            if (on) {
                if (pl.props && pl.props.length)
                    drawProps(pl);
                if (pl.draw) {
                    try {
                        pl.draw(ui);
                    }
                    catch (e) {
                        pl.draw = null;
                        pl.status = "settings switched off: " + e;
                        notify(pl.name + ": settings error");
                    }
                }
                else if (!(pl.props && pl.props.length) && pl.status.startsWith("loaded"))
                    text("(no settings - it just runs)", C.TextDisabled);
            }
            for (const l of pl.logs)
                text(l, C.TextDisabled);
            unindent(12);
        }
    }
    function hookCount(pl) {
        const addrs = new Set([...(pl.impls ?? []).map(r => String(r.addr)), ...(pl.replaced ?? []).map(String)]);
        return (pl.attaches?.length ?? 0) + addrs.size;
    }
    function findPlugin(name) {
        const n = name.toLowerCase().replace(/\.js$/, "");
        return filePlugins().find(p => p.name.toLowerCase() === n || p.file.toLowerCase().replace(/\.js$/, "") === n);
    }
    globalThis.plugins = {
        list: () => filePlugins().map(p => p.file + " - " + (p.enabled ? "on, " + hookCount(p) + " hooks" : "off") + " - " + p.status),
        props: (name) => { const p = findPlugin(name); if (!p || !p.props)
            return "no props"; return p.props.filter(d => d.key).map(d => d.key + " = " + JSON.stringify(p.propBag ? p.propBag[d.key] : undefined)); },
        set: (name, key, value) => { const p = findPlugin(name); if (!p || !p.propBag)
            return "no plugin/props"; try {
            p.propBag[key] = value;
            return key + " = " + JSON.stringify(p.propBag[key]);
        }
        catch (e) {
            return "" + e;
        } },
        get: (name, key) => { const p = findPlugin(name); return p && p.propBag ? p.propBag[key] : undefined; },
        on: (name) => { const p = findPlugin(name); if (p)
            setPlugin(p, true); return p ? "switching on " + p.file : "no plugin " + name; },
        off: (name) => { const p = findPlugin(name); if (p)
            setPlugin(p, false); return p ? "switching off " + p.file : "no plugin " + name; },
    };
    const filePlugins = () => pluginList.filter(p => !p.builtin && !p.status.startsWith("skipped"));

    const setSize = ref(DEFAULT_SIZE), setWidth = ref(style.width), setLaser = ref(SHOW_LASER), setHold = ref(MENU_HOLD_X ? 0 : 1);
    // the height of the panels: 0 fits them to their rows
    const setHeight = ref(0);
    // how fast Joystick Fly carries you at full stick
    const setFlySpeed = ref(14);
    const setRounding = ref(style.rounding), setTabH = ref(style.pageMode), setWrist = ref(WRIST_MENU ? 0 : 1);
    const setPageH = ref(style.pageH), setOnTop = ref(ALWAYS_ON_TOP), setStab = ref(STABILIZE), setSpin = ref(SPIRAL_SPIN);
    const setFont = ref(0), setOpacity = ref(1), setTheme = ref(Math.max(0, THEME_NAMES.indexOf(THEME)));
    const setLayout = ref(0), setPattern = ref(WINDOW_PATTERN), setHud = ref(HUD_ENABLED);
    // background: which look, and the colour that is written into its pixels
    const setPatStyle = ref(0), setPatColor = ref(0);
    const setPatR = ref(1), setPatG = ref(1), setPatB = ref(1);
    // how many of the little dots drift on each panel
    const setDotCount = ref(10);
    // Saved mod toggles are only switched back on while this is on. Every mod
    // that turns on hooks game methods, and doing that before you are in a room
    // is what made the menu crash on a lobby load.
    const setRestoreMods = ref(false);
    // ---- per-user config ------------------------------------------------------
    // One JSON file per player, in <files>/lilbobs-config/. The file is named
    // after the local player's name so two people on one headset keep separate
    // settings; "default" is used until the name is known. Loaded once when the
    // menu starts, saved whenever anything in it changes.
    const CONFIG_DIR_NAME = "lilbobs-config";
    const configRefs = {
        menuSize: setSize, menuWidth: setWidth, menuHeight: setHeight, menuWrist: setWrist, tabHeight: setTabH, pageHeight: setPageH,
        flySpeed: setFlySpeed,
        onTop: setOnTop, stabilize: setStab, opacity: setOpacity, rounding: setRounding, theme: setTheme,
        spin: setSpin, pattern: setPattern, hud: setHud, laser: setLaser, openWith: setHold,
        patternStyle: setPatStyle, patternColor: setPatColor,
        patternR: setPatR, patternG: setPatG, patternB: setPatB,
        menuDots: setDotCount,
        restoreMods: setRestoreMods,
    };
    let configUser = "default";
    let configTick = 0;
    function configDir() {
        const base = filesDir();
        return base ? base + "/" + CONFIG_DIR_NAME : "";
    }
    function configPath() {
        const dir = configDir();
        return dir ? dir + "/" + configUser + ".json" : "";
    }

    function configSnapshot() {
        const out = {};
        for (const k in configRefs)
            out[k] = configRefs[k].v;
        // the mods that are switched on, so they can come back next launch
        const mods = {};
        for (const tab of MOD_TABS)
            for (const m of tab.mods)
                if (m.togglable && m.enabled)
                    mods[m.name] = 1;
        out.mods = mods;
        return out;
    }
    function configLoad() {
        const path = configPath();
        if (!path)
            return false;
        let data = null;
        try {
            data = JSON.parse(File.readAllText(path));
        }
        catch (_) { }
        if (!data)
            return false;
        for (const k in configRefs)
            if (data[k] !== undefined)
                configRefs[k].v = data[k];
        // a file written by an older build can carry a size or an opacity that
        // leaves the menu impossible to see, so the values are held to the range
        // the sliders offer
        if (!(setSize.v >= 40 && setSize.v <= 300))
            setSize.v = DEFAULT_SIZE;
        if (!(setWidth.v >= 600 && setWidth.v <= 1400))
            setWidth.v = WINDOW_WIDTH;
        if (!(setHeight.v >= 0 && setHeight.v <= 900))
            setHeight.v = 0;
        if (!(setFlySpeed.v >= 2 && setFlySpeed.v <= 40))
            setFlySpeed.v = 14;
        if (!(setOpacity.v >= 0.2 && setOpacity.v <= 1))
            setOpacity.v = 1;
        if (!(setRounding.v >= 0 && setRounding.v <= 14))
            setRounding.v = ROUNDING;
        if (!(setTheme.v >= 0 && setTheme.v < THEME_NAMES.length))
            setTheme.v = Math.max(0, THEME_NAMES.indexOf(THEME));
        setMenuScale(UI_SCALE * setSize.v / 100);
        style.width = setWidth.v;
        style.wrist = setWrist.v === 0;
        style.pageMode = setTabH.v;
        style.pageH = setPageH.v;
        style.onTop = setOnTop.v;
        style.stabilize = setStab.v;
        style.opacity = setOpacity.v;
        style.rounding = setRounding.v;
        style.spin = setSpin.v;
        applyTheme(THEME_NAMES[setTheme.v] ?? THEME);
        // the windows sit on the wrist or in front of you, so the saved size and
        // position take effect without reopening the menu
        try {
            for (const w of wins.values())
                place(w);
        }
        catch (_) { }
        configQueueMods(data.mods);
        return true;
    }
    let configDirMade = false, configSigLast = "", configNextSave = 0;
    // The signature is built without JSON, and only when half a second has gone
    // by: the Settings tab used to stringify the whole file on every UI pass.
    function configSig() {
        let s = "";
        for (const k in configRefs)
            s += k + "=" + configRefs[k].v + ";";
        for (const tab of MOD_TABS)
            for (const m of tab.mods)
                if (m.togglable && m.enabled)
                    s += m.name + ";";
        return s;
    }
    function configSave(force = false) {
        const now = Date.now();
        if (!force && now < configNextSave)
            return;
        const sig = configSig();
        if (sig === configSigLast)
            return;
        const path = configPath();
        if (!path)
            return;
        configNextSave = now + 500;
        try {
            if (!configDirMade && c_mkdir) {
                c_mkdir(Memory.allocUtf8String(configDir()), 0o771);
                configDirMade = true;
            }
            const first = !configSigLast;
            File.writeAllText(path, JSON.stringify(configSnapshot(), null, 2));
            configSigLast = sig;
            if (first)
                log("config saved: " + path);
        }
        catch (e) {
            errOnce("config save", e);
        }
    }
    // ---- saved mod toggles ----------------------------------------------------
    // Applied one per frame, only while Restore Mods is on, so one bad mod shows
    // up as one line in the log instead of taking the menu down with it.
    let configModQueue = null;
    function configQueueMods(saved) {
        configModQueue = [];
        for (const tab of MOD_TABS)
            for (const m of tab.mods)
                if (m.togglable && !!saved?.[m.name] !== !!m.enabled)
                    configModQueue.push(m);
        if (configModQueue.length)
            log("config: " + configModQueue.length + " mod" + (configModQueue.length === 1 ? "" : "s") +
                (setRestoreMods.v ? " to restore" : " saved (Restore Mods is off)"));
    }
    function configSetMod(m, on) {
        m.on.v = on;
        m.enabled = on;
        try {
            if (on)
                m.enable && m.enable();
            else
                m.disable && m.disable();
        }
        catch (e) {
            console.log("[mods] " + m.name + (on ? " enable: " : " disable: ") + e);
        }
        log("config " + m.name + (on ? " on" : " off"));
    }
    function configModsFrame() {
        if (!configModQueue || !setRestoreMods.v || !configModQueue.length)
            return;
        configSetMod(configModQueue.shift(), true);
    }
    // ---- leaving a lobby -------------------------------------------------------
    // Leaving frees every rig this script had cached: the labels, boxes and dots
    // hang on players who are gone, and a mod that keeps its cached rig then
    // reads memory the game has handed back. That kills the app outright instead
    // of raising an error this script could catch. So the mods stop on the way
    // out, and start again one per frame in whichever room comes next.
    let lobbyRoom = null, lobbyMods = null;
    function lobbyPause() {
        // the scene is loading: nothing is read through the rebuild of the rigs
        try {
            globalThis.__modsMapQuiet && globalThis.__modsMapQuiet(2000);
        }
        catch (_) { }
        // the cached rigs, the gun target and the game handles all belonged to
        // the room that was just left, so the other block clears them and looks
        // them up again in the next room
        const reset = globalThis.__modsRoomReset;
        if (reset)
            reset();
        // the queue is kept, not thrown away: the Disconnect button pauses the
        // mods too, and a second pause used to empty the queue of everything
        // waiting to come back, which is what left the mods broken afterwards
        lobbyMods = lobbyMods ?? [];
        let stopped = 0;
        for (const tab of MOD_TABS)
            for (const m of tab.mods) {
                if (!m.togglable || !m.enabled || m.paused)
                    continue;
                // the toggle stays on for the user; only the work stops. The
                // disable is deliberately not called: it reverts hooks and
                // flushes the interceptor, which can take this script's frame
                // hook with it, and it would touch the rigs just freed.
                m.paused = true;
                lobbyMods.push(m);
                stopped++;
            }
        if (stopped)
            log("left the lobby: " + stopped + " mods stopped until the next room");
    }
    // the Disconnect button stops the mods before it drops the room
    globalThis.__modsLobbyPause = lobbyPause;
    // The room name is the signal the Computer tab already reads. PhotonNetwork
    // InRoom answers false on this build, and gating the mods on it is what left
    // every one of them doing nothing, so the name decides instead.
    function lobbyFrame() {
        lobbyTick++;
        // A paused mod that is not in the queue would never come back, so the
        // queue is filled from the mods that are paused and drains one per frame
        // whether or not there is a room: the menu's mods work in or out of a
        // lobby, and the Disconnect button cannot leave them switched off.
        //
        // The fill is not rationed. Rationing it left the queue empty on the
        // frames the drain looked at it, so a pause could outlast the menu: the
        // toggles stayed pressed in and nothing ran.
        if (!lobbyMods || !lobbyMods.length) {
            lobbyMods = [];
            for (const tab of MOD_TABS)
                for (const m of tab.mods)
                    if (m.togglable && m.enabled && m.paused)
                        lobbyMods.push(m);
        }
        if (lobbyMods.length) {
            const m = lobbyMods.shift();
            m.paused = false;
            try {
                m.enable && m.enable();
            }
            catch (e) {
                console.log("[mods] " + m.name + " restart: " + e);
            }
        }
        if (lobbyTick % 20 !== 0)
            return;
        let name = "";
        try {
            const rn = globalThis.__modsRoomName;
            name = rn ? rn() : "";
        }
        catch (_) { }
        if (lobbyRoom === null) {
            lobbyRoom = name;
            return;
        }
        if (name !== lobbyRoom) {
            const left = !!lobbyRoom;
            lobbyRoom = name;
            if (left)
                lobbyPause();
        }
    }
    // Called by the frame loop with the player's name; the first time it is
    // known, the matching file is loaded.
    function configSetUser(name) {
        const safe = String(name || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "default";
        if (safe === configUser)
            return;
        configUser = safe;
        if (configLoad())
            log("config loaded for " + safe);
        else
            log("no config yet for " + safe + " - saving defaults");
        configSigLast = "";
        configSave(true);
    }

    let sizePending = false, widthPending = false;
    function settings() {
        // The size and the width land when the slider is let go: applying them
        // while it is being dragged rebuilt the whole menu every frame, which is
        // what made dragging them jump about. The change is remembered while the
        // slider is held, because the frame it is released on is not a change.
        if (sliderInt("Menu Size %", setSize, 40, 300))
            sizePending = true;
        if (sizePending && activeId === "") {
            sizePending = false;
            setMenuScale(UI_SCALE * setSize.v / 100);
            for (const w of wins.values())
                place(w);
        }
        if (sliderInt("Menu Width", setWidth, 600, 1400))
            widthPending = true;
        if (widthPending && activeId === "") {
            widthPending = false;
            style.width = setWidth.v;
            for (const w of wins.values())
                place(w);
        }
        // 0 keeps the automatic height, which fits the rows of the page
        sliderInt("Menu Height", setHeight, 0, 900);
        sliderInt("Fly Speed", setFlySpeed, 2, 40);
        if (combo("Menu Position", setWrist, ["Wrist (hold X)", "Floating"])) {
            style.wrist = setWrist.v === 0;
            for (const w of wins.values())
                place(w);
        }
        if (combo("Tab Height", setTabH, ["Fixed (scrolls)", "Match Settings", "Fit Content"]))
            style.pageMode = setTabH.v;
        if (style.pageMode === 0 && sliderInt("Page Height", setPageH, 120, 900))
            style.pageH = setPageH.v;
        checkbox("Always On Top", setOnTop, "hands never hide the menu");
        checkbox("Stabilize", setStab, "no wrist / pointer shake");
        if (sliderFloat("Menu Opacity", setOpacity, 0.2, 1))
            style.opacity = setOpacity.v;
        if (sliderInt("Rounding", setRounding, 0, 14))
            style.rounding = setRounding.v;
        if (combo("Theme", setTheme, THEME_NAMES))
            applyTheme(THEME_NAMES[setTheme.v]);
        if (combo("Layout", setLayout, ["Rows"]))
            style.rows = true;
        checkbox("Background Pattern", setPattern, "pattern behind the menu");
        sliderInt("Menu Dots", setDotCount, 0, 100);
        if (setPattern.v) {
            if (combo("Background Style", setPatStyle, PAT_STYLES))
                patternUpdate(true);
            if (combo("Background Colour", setPatColor, PAT_PRESET_NAMES)) {
                const p = PAT_PRESETS[Math.max(0, Math.min(PAT_PRESETS.length - 1, setPatColor.v))];
                setPatR.v = p[1];
                setPatG.v = p[2];
                setPatB.v = p[3];
                patternUpdate(true);
            }
            const dr = sliderFloat("Colour R", setPatR, 0, 1);
            const dg = sliderFloat("Colour G", setPatG, 0, 1);
            const db = sliderFloat("Colour B", setPatB, 0, 1);
            if (dr || dg || db)
                patternUpdate();
            if (sliderInt("Pattern Spin", setSpin, -120, 120))
                style.spin = setSpin.v;
        }
        checkbox("HUD", setHud, "app, FPS, battery, timer");
        checkbox("Laser", setLaser, "pointer beam from your right hand");
        checkbox("Restore Mods", setRestoreMods, "switches saved mods back on at load, one per frame");
        combo("Open With", setHold, ["Hold left X", "Toggle left X"]);
        const names = loadedFonts.map(f => f.name);
        if (names.length && combo("Font", setFont, names)) {
            font = loadedFonts[setFont.v].font;
            fontVer++;
        }
        if (button("Send Test Notification"))
            notify("Test notification");
        sameLine();
        if (button("Recenter"))
            for (const w of wins.values())
                place(w);
        sameLine();
        if (button("Join Discord"))
            confirm("Open Discord?", ["This opens " + DISCORD_URL.replace("https://", "") + " in your browser.", "The game will go to the background."], "Open", () => { if (!openUrl(DISCORD_URL))
                notify("Couldn't open a browser here - " + DISCORD_URL.replace("https://", ""), 10); });
        configSave();
    }
    function info() {
        const bad = [1, 0.45, 0.5, 1];
        text("FPS: " + fps.toFixed(0) + "   |   script cost: " + (perfStats.tickMs + perfStats.lateMs).toFixed(1) + " ms/frame, UI passes " + perfStats.fullPerSec.toFixed(0) + "/s");
        text("App: " + appId);
        text("Frame hook: " + driverSrc + " | head: " + (rig.headSrc || "not found"), rig.head ? C.Text : bad);
        text("Hands: " + (rig.left ? rig.handSrc : "not found (retrying)"), rig.left ? C.Text : bad);
        text("Open: " + openSrc + " | pointer: " + pointerMode, C.Text);
        text("Background: " + (patternTex ? "pattern ok" : patternTried ? "pattern unavailable" : "-"), C.TextDisabled);
        text("Renderer: canvas " + rectMode + (roundOK ? ", rounded (" + meshCache.size + " meshes, " + meshMode + ")" : "") + (topMat ? ", on-top ok" : ""), C.TextDisabled);
        text("Stabilizer: " + (lateActive() ? "render-time anchoring" : "update-time anchoring") + (style.stabilize ? " + jitter filter" : ""), C.TextDisabled);
    }
    let patternTex = null, patternTried = false;
    let patternBuilt = "", patternAt = 0, patternVer = 0;
    function pickOverload(obj, klass, name, count, ok) {
        try {
            const m = obj.method(name, count);
            if (ok(m.parameters))
                return m;
        }
        catch { }
        for (const m of klass.methods) {
            if (m.name !== name || m.parameterCount !== count || !ok(m.parameters))
                continue;
            const b = bindTo(m, obj);
            if (b)
                return b;
        }
        throw new Error(name + "/" + count + " overload not found");
    }
    function uploadTexture(bytes, n) {
        const Tex2D = asmCore.tryClass("UnityEngine.Texture2D");
        if (!Tex2D)
            throw new Error("Texture2D stripped");
        const tex = Tex2D.alloc();
        pickOverload(tex, Tex2D, ".ctor", 4, ps => ps[2].type.name.endsWith("TextureFormat") && ps[3].type.name === "System.Boolean")
            .invoke(n, n, 4, false);
        const buf = Memory.alloc(bytes.length);
        buf.writeByteArray(bytes.buffer);
        pickOverload(tex, Tex2D, "LoadRawTextureData", 2, ps => ps[0].type.name === "System.IntPtr").invoke(buf, bytes.length);
        let applied = false;
        for (const k of [2, 1, 0]) {
            try {
                const m = tex.method("Apply", k);
                k === 2 ? m.invoke(false, true) : k === 1 ? m.invoke(false) : m.invoke();
                applied = true;
                break;
            }
            catch { }
        }
        if (!applied)
            throw new Error("Texture2D.Apply stripped");
        try {
            tex.method("set_wrapMode", 1).invoke(1);
        }
        catch { }
        return protectAsset(tex);
    }
    function patternKeyNow() {
        return setPatStyle.v + ":" + setPatR.v.toFixed(3) + "," + setPatG.v.toFixed(3) + "," + setPatB.v.toFixed(3);
    }
    // Rebuilt when the style or the colour changes, and at most four times a
    // second while a slider is dragged: one build writes 147k pixels.
    function patternUpdate(force = false) {
        if (!WINDOW_PATTERN)
            return false;
        patternTried = true;
        const key = patternKeyNow();
        if (!force && key === patternBuilt)
            return false;
        const now = Date.now();
        if (!force && now - patternAt < 250)
            return false;
        patternBuilt = key;
        patternAt = now;
        try {
            buildPattern(setPatStyle.v, [setPatR.v, setPatG.v, setPatB.v]);
            patternTex = uploadTexture(patternBytes, PAT_N);
            patternVer++;
            log("background " + PAT_STYLES[Math.max(0, Math.min(1, setPatStyle.v))] + " in " +
                Math.round(setPatR.v * 255) + "," + Math.round(setPatG.v * 255) + "," + Math.round(setPatB.v * 255));
        }
        catch (e) {
            log("background pattern off: " + e);
            return false;
        }
        return true;
    }
    function getPatternTex() {
        if (!WINDOW_PATTERN)
            return null;
        // a failed upload is retried every five seconds, not every frame
        if (!patternTex && Date.now() - patternAt > 5000)
            patternUpdate(true);
        return patternTex;
    }
    const MeshCls = asmCore.tryClass("UnityEngine.Mesh");
    const CanvasRendererCls = asmUIM.tryClass("UnityEngine.CanvasRenderer");
    const UIImage = asmUI.tryClass("UnityEngine.UI.Image");
    const VertexHelper = asmUI.tryClass("UnityEngine.UI.VertexHelper");
    const Color32Cls = asmCore.tryClass("UnityEngine.Color32");
    const Vector4Cls = asmCore.tryClass("UnityEngine.Vector4");
    const RectTransformCls = asmCore.tryClass("UnityEngine.RectTransform");
    const B_BG = 0, B_PATTERN = 1, B_ROW = 2, B_FRAME = 3, B_FILL = 4, B_TEXT = 5, B_POPUP = 6, B_POPUPROW = 7, B_POPUPTEXT = 8, B_MODAL = 9, B_MODALTEXT = 10, B_CURSOR = 11, NBUCKETS = 12;
    const RECT_BUCKET = [B_BG, B_ROW, B_FRAME, B_FILL, B_POPUP, B_POPUPROW, B_MODAL, B_CURSOR];
    const textBucket = (l) => l >= L_MODAL ? B_MODALTEXT : l >= L_POPUP ? B_POPUPTEXT : B_TEXT;
    let shapesTried = false, rectMode = "none", roundOK = false;
    let circleTex = null, ringTex = null, unitMesh = null, uiMat = null, topMat = null;
    let meshMode = "";
    const meshCache = new Map();
    function rawArray(klass, count, data) {
        const arr = Il2Cpp.array(klass, count);
        let base = null;
        try {
            base = arr.elements.handle;
        }
        catch { }
        if (!base)
            base = arr.handle.add(Process.pointerSize * 4);
        base.writeByteArray(data);
        return arr;
    }
    function buildMeshArrays(verts, uvs, tris) {
        const mesh = protectAsset(MeshCls.new());
        const n = verts.length / 3;
        mesh.method("set_vertices", 1).invoke(rawArray(Vector3, n, new Float32Array(verts).buffer));
        mesh.method("set_uv", 1).invoke(rawArray(Vector2, n, new Float32Array(uvs).buffer));
        let coloured = false;
        if (Color32Cls)
            try {
                mesh.method("set_colors32", 1).invoke(rawArray(Color32Cls, n, new Uint8Array(n * 4).fill(255).buffer));
                coloured = true;
            }
            catch { }
        if (!coloured)
            mesh.method("set_colors", 1).invoke(rawArray(ColorCls, n, new Float32Array(n * 4).fill(1).buffer));
        const ia = rawArray(Il2Cpp.corlib.class("System.Int32"), tris.length, new Int32Array(tris).buffer);
        const attempts = [
            () => mesh.method("set_triangles", 1).invoke(ia),
            () => mesh.method("SetTriangles", 2).invoke(ia, 0),
            () => mesh.method("SetIndices", 3).invoke(ia, 0, 0),
        ];
        for (let i = 0; i < attempts.length; i++) {
            try {
                attempts[i]();
                return mesh;
            }
            catch (e) {
                if (i === attempts.length - 1)
                    throw e;
            }
        }
        return mesh;
    }
    let vhAddVert = null;
    function buildMeshVH(verts, uvs, tris) {
        if (!VertexHelper || !Color32Cls)
            throw new Error("VertexHelper unavailable");
        const vh = VertexHelper.new();
        const add = pickOverload(vh, VertexHelper, "AddVert", 3, ps => ps[1].type.name.endsWith("Color32") && /Vector[24]$/.test(ps[2].type.name));
        if (!vhAddVert)
            vhAddVert = { v4: add.parameters ? String(add.parameters[2].type.name).endsWith("Vector4") : false };
        const white = (() => { const p = Memory.alloc(4); p.writeU32(0xffffffff); return new Il2Cpp.ValueType(p, Color32Cls.type); })();
        for (let i = 0; i < verts.length / 3; i++) {
            const uv = vhAddVert.v4 ? vt(Vector4Cls, [uvs[i * 2], uvs[i * 2 + 1], 0, 0]) : v2(uvs[i * 2], uvs[i * 2 + 1]);
            add.invoke(v3(verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2]), white, uv);
        }
        const tri = vh.method("AddTriangle", 3);
        for (let i = 0; i < tris.length; i += 3)
            tri.invoke(tris[i], tris[i + 1], tris[i + 2]);
        const mesh = protectAsset(MeshCls.new());
        vh.method("FillMesh", 1).invoke(mesh);
        try {
            vh.method("Dispose", 0).invoke();
        }
        catch { }
        return mesh;
    }
    function buildMesh(verts, uvs, tris) {
        if (meshMode !== "vh") {
            try {
                const m = buildMeshArrays(verts, uvs, tris);
                meshMode = "arrays";
                return m;
            }
            catch (e) {
                if (meshMode === "arrays")
                    throw e;
                log("mesh arrays unavailable (" + e + ") - using VertexHelper");
                meshMode = "vh";
            }
        }
        return buildMeshVH(verts, uvs, tris);
    }
    function cached(key, make) {
        const hit = meshCache.get(key);
        if (hit)
            return { mesh: hit, owned: false };
        const mesh = make();
        if (meshCache.size < 400) {
            meshCache.set(key, mesh);
            return { mesh, owned: false };
        }
        return { mesh, owned: true };
    }
    const meshKey = (w, h, r, corners) => w + "x" + h + "r" + r + "c" + corners;
    function roundedMesh(w, h, r, corners = ALL_CORNERS) {
        w = Math.max(1, Math.round(w));
        h = Math.max(1, Math.round(h));
        r = Math.round(r * 2) / 2;
        return cached(meshKey(w, h, r, corners), () => {
            const xs = [-w / 2, -w / 2 + r, w / 2 - r, w / 2], ys = [h / 2, h / 2 - r, -h / 2 + r, -h / 2];
            const us = [0, 0.5, 0.5, 1], vs = [1, 0.5, 0.5, 0];
            const cornerBit = { "0,0": 1, "2,0": 2, "2,2": 4, "0,2": 8 };
            const verts = [], uvs = [], tris = [];
            for (let j = 0; j < 3; j++)
                for (let i = 0; i < 3; i++) {
                    const bit = cornerBit[i + "," + j];
                    const square = bit !== undefined && !(corners & bit);
                    const base = verts.length / 3;
                    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
                        verts.push(xs[i + di], ys[j + dj], 0);
                        uvs.push(square ? 0.5 : us[i + di], square ? 0.5 : vs[j + dj]);
                    }
                    tris.push(base, base + 1, base + 3, base, base + 3, base + 2);
                }
            return buildMesh(verts, uvs, tris);
        });
    }
    function roundedPolyPoints(w, h, r) {
        r = Math.max(0, Math.min(r, w / 2, h / 2));
        const seg = 8, pts = [[0, 0]];
        const cs = [[-w / 2 + r, h / 2 - r, 180], [w / 2 - r, h / 2 - r, 90], [w / 2 - r, -h / 2 + r, 0], [-w / 2 + r, -h / 2 + r, -90]];
        for (const [cx, cy, a0] of cs)
            for (let k = 0; k <= seg; k++) {
                const a = (a0 - 90 * k / seg) * Math.PI / 180;
                pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
            }
        return pts;
    }
    function spiralUVs(pts, w, h, angleDeg) {
        const cx = w * SPIRAL_CENTER;
        const R = Math.max(Math.hypot(w / 2 + Math.abs(cx), h / 2), 1);
        const k = 0.5 / R, a = -angleDeg * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
        const uvs = [];
        for (const [x, y] of pts) {
            const dx = (x - cx) * k, dy = y * k;
            uvs.push(0.5 + dx * ca - dy * sa, 0.5 + dx * sa + dy * ca);
        }
        return uvs;
    }
    const same4 = (a, b) => !!a && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
    function setMeshUVs(e, uvs) {
        try {
            const m = M(e.pmesh, "set_uv", 1);
            if (!m || paused(m))
                return false;
            const n = uvs.length / 2;
            const arr = Il2Cpp.array(Vector2, n);
            let base = null;
            try {
                base = arr.elements.handle;
            }
            catch { }
            (base ?? arr.handle.add(Process.pointerSize * 4)).writeByteArray(new Float32Array(uvs).buffer);
            m.invoke(arr);
            return true;
        }
        catch (err) {
            errOnce("spiral uv", err);
            return false;
        }
    }
    function assetsAlive() {
        if (rectMode === "image")
            return true;
        if (rectMode !== "mesh")
            return false;
        if (!alive(unitMesh))
            return false;
        if (roundOK && (!alive(circleTex) || !alive(ringTex)))
            return false;
        if (topMat && !alive(topMat))
            return false;
        return true;
    }
    let lastAssetCheck = 0;
    function rebuildShapes() {
        log("menu assets were freed (scene load) - rebuilding");
        shapesTried = false;
        roundOK = false;
        meshMode = "";
        circleTex = ringTex = unitMesh = uiMat = topMat = null;
        meshCache.clear();
        for (const w of wins.values()) {
            if (w.root) {
                try {
                    destroy(w.root);
                }
                catch { }
            }
            w.root = w.rootT = w.canvas = w.canvasT = w.pattern = null;
            w.buckets = [];
            w.rpool = [];
            w.tpool = [];
            w.rootOn = false;
            w.poseDirty = true;
            w.pattern = null;
            w.cursorEl = undefined;
        }
        initShapes();
    }

    function initShapes() {
        if (shapesTried)
            return;
        shapesTried = true;
        try {
            uiMat = keep(Canvas.method("GetDefaultCanvasMaterial", 0).invoke());
        }
        catch (e) {
            errOnce("default UI material", e);
        }
        if (uiMat)
            try {
                const MatCls = need(asmCore, "UnityEngine.Material");
                const m = MatCls.alloc();
                pickOverload(m, MatCls, ".ctor", 1, ps => ps[0].type.name === "UnityEngine.Material").invoke(uiMat);
                let ok = false;
                for (const name of ["SetInt", "SetFloat"]) {
                    try {
                        pickOverload(m, MatCls, name, 2, ps => ps[0].type.name === "System.String").invoke(Il2Cpp.string("unity_GUIZTestMode"), name === "SetInt" ? 8 : 8.0);
                        ok = true;
                        break;
                    }
                    catch { }
                }
                if (ok)
                    topMat = protectAsset(m);
            }
            catch (e) {
                log("always-on-top unavailable: " + e);
            }
        try {
            if (SHAPES === "image")
                throw new Error("SHAPES = \"image\"");
            if (!MeshCls || !CanvasRendererCls)
                throw new Error("Mesh/CanvasRenderer stripped");
            unitMesh = buildMesh([-0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, -0.5, 0], [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], [0, 1, 3, 0, 3, 2]);
            rectMode = "mesh";
            try {
                circleTex = uploadTexture(circleBytes, CIRC_N);
                ringTex = uploadTexture(ringBytes, CIRC_N);
                roundOK = true;
            }
            catch (e) {
                log("rounded corners off (square shapes): " + e);
            }
        }
        catch (e) {
            rectMode = UIImage ? "image" : "none";
            log("canvas meshes unavailable (" + e + ") - " + (UIImage ? "using square UI.Image shapes" : "no shapes"));
        }
        log("canvas renderer: " + rectMode + (roundOK ? ", rounded corners on" : "") + (meshMode ? " (" + meshMode + ")" : "") +
            (topMat ? ", always-on-top ready" : ""));
    }
    const matFor = () => (style.onTop && topMat) ? topMat : uiMat;
    function ensureWinObjects(w) {
        if (w.root && !alive(w.root)) {
            w.root = w.rootT = w.canvas = w.canvasT = w.pattern = null;
            w.buckets = [];
            w.rpool = [];
            w.tpool = [];
            w.rootOn = false;
            w.poseDirty = true;
        }
        if (w.root)
            return true;
        if (budget < 4)
            return false;
        budget -= 4;
        initShapes();
        try {
            const root = newGO("imgui_" + w.title);
            persist(root);
            const rootT = keep(root.method("get_transform").invoke());
            probeStructArrays(rootT);
            const cgo = newGO("imgui_canvas");
            const canvas = keep(addComp(cgo, Canvas));
            const canvasT = keep(cgo.method("get_transform").invoke());
            call(canvasT, "SetParent", rootT, false);
            call(canvasT, "set_localPosition", v3(0, 0, 0));
            call(canvasT, "set_localRotation", qt([0, 0, 0, 1]));
            call(canvasT, "set_localScale", v3(1, 1, 1));
            if (canvas)
                call(canvas, "set_renderMode", 2);
            const scaler = addComp(cgo, CanvasScaler);
            if (scaler)
                call(scaler, "set_dynamicPixelsPerUnit", 3.0);
            const buckets = [];
            for (let b = 0; b < NBUCKETS; b++) {
                const g = newGO("imgui_layer" + b);
                if (b === B_PATTERN || b === B_CURSOR)
                    addComp(g, Canvas);
                const t = keep(g.method("get_transform").invoke());
                call(t, "SetParent", canvasT, false);
                buckets.push(t);
            }
            w.root = root;
            w.rootT = rootT;
            w.canvas = canvas;
            w.canvasT = canvasT;
            w.buckets = buckets;
            w.rpool = buckets.map(() => []);
            w.tpool = buckets.map(() => []);
            w.rootOn = true;
            w.poseDirty = true;
            return true;
        }
        catch (e) {
            errOnce("window objects", e);
            return false;
        }
    }
    function makeRect(parentT) {
        const go = newGO("imgui_rect");
        if (RectTransformCls)
            try {
                addComp(go, RectTransformCls);
            }
            catch { }
        let cr = null, img = null;
        if (rectMode === "mesh") {
            cr = keep(addComp(go, CanvasRendererCls));
            if (cr) {
                call(cr, "set_materialCount", 1);
                pickOverload(cr, CanvasRendererCls, "SetMaterial", 2, ps => ps[1].type.name === "System.Int32").invoke(matFor(), 0);
                call(cr, "SetMesh", unitMesh);
                if (circleTex)
                    call(cr, "SetTexture", circleTex);
            }
        }
        else if (rectMode === "image") {
            img = keep(addComp(go, UIImage));
            if (img) {
                try {
                    img.method("set_raycastTarget", 1).invoke(false);
                }
                catch { }
                if (topMat && style.onTop)
                    call(img, "set_material", topMat);
            }
        }
        const tr = keep(go.method("get_transform").invoke());
        call(tr, "SetParent", parentT, false);
        call(tr, "set_localRotation", qt([0, 0, 0, 1]));
        call(tr, "set_localScale", v3(1, 1, 1));
        return { go, tr, cr, img, k: { mk: "unit", tex: TEX_FILL, mat: matFor() } };
    }
    function makeText(w, parentT) {
        const go = newGO("imgui_text");
        const txt = keep(addComp(go, UIText));
        const tr = keep(go.method("get_transform").invoke());
        call(tr, "SetParent", parentT, false);
        call(tr, "set_localRotation", qt([0, 0, 0, 1]));
        call(tr, "set_localScale", v3(1, 1, 1));
        let cr = null;
        if (txt) {
            call(txt, "set_horizontalOverflow", 1);
            call(txt, "set_verticalOverflow", 1);
            try {
                txt.method("set_raycastTarget", 1).invoke(false);
            }
            catch { }
            if (CanvasRendererCls)
                cr = keep(getComp(go, CanvasRendererCls));
        }
        if (w.hud && OutlineCls)
            addComp(go, OutlineCls);
        return { go, tr, txt, cr, k: {} };
    }
    function setCull(e, on) {
        if (e.k.cull === on)
            return;
        if (e.cr)
            call(e.cr, "set_cull", on);
        else
            call(e.go, "SetActive", !on);
        e.k.cull = on;
    }
    function hideFrom(list, from) {
        for (let j = from; j < list.length; j++)
            if (list[j])
                setCull(list[j], true);
    }
    function syncRect(w, b, i, c) {
        const pool = w.rpool[b];
        let e = pool[i];
        if (!e) {
            if (budget <= 0 || rectMode === "none")
                return;
            budget--;
            try {
                e = pool[i] = makeRect(w.buckets[b]);
            }
            catch (err) {
                errOnce("rect", err);
                return;
            }
        }
        const k = e.k;
        setCull(e, false);
        const px = c.x + c.w / 2, py = -(c.y + c.h / 2);
        if (k.px !== px || k.py !== py) {
            call(e.tr, "set_localPosition", v3(px, py, 0));
            k.px = px;
            k.py = py;
        }
        const rot = c.rot ?? 0;
        if (k.rot !== rot) {
            const half = -rot * Math.PI / 360;
            call(e.tr, "set_localRotation", qt([0, 0, Math.sin(half), Math.cos(half)]));
            k.rot = rot;
        }
        if (e.img) {
            if (k.w !== c.w || k.h !== c.h) {
                call(e.tr, "set_sizeDelta", v2(c.w, c.h));
                k.w = c.w;
                k.h = c.h;
            }
            if (!same4(k.col, c.c)) {
                call(e.img, "set_color", col(c.c));
                k.col = c.c.slice();
            }
            return;
        }
        if (!e.cr)
            return;
        const m = matFor();
        if (k.mat !== m) {
            pickOverload(e.cr, CanvasRendererCls, "SetMaterial", 2, ps => ps[1].type.name === "System.Int32").invoke(m, 0);
            k.mat = m;
        }
        const tex = c.tex ?? TEX_FILL;
        if (roundOK && k.tex !== tex) {
            call(e.cr, "SetTexture", tex === TEX_RING ? ringTex : circleTex);
            k.tex = tex;
        }
        const rad = roundOK ? Math.min(c.rad ?? 0, c.w / 2, c.h / 2) : 0;
        let sx = c.w, sy = c.h;
        if (rad >= 1) {
            const corners = c.corners ?? ALL_CORNERS;
            // the mesh is built on a 4 px grid and stretched to the real size,
            // so dragging the size or the width slider reuses one mesh instead
            // of building a new one for every single pixel of the drag
            const mw = Math.max(4, Math.round(c.w / 4) * 4), mh = Math.max(4, Math.round(c.h / 4) * 4), mr = Math.round(rad * 2) / 2;
            if (k.mw !== mw || k.mh !== mh || k.mr !== mr || k.mc !== corners || k.mk === "unit") {
                try {
                    const got = roundedMesh(mw, mh, mr, corners);
                    call(e.cr, "SetMesh", got.mesh);
                    if (e.owned)
                        destroy(e.owned);
                    e.owned = got.owned ? got.mesh : null;
                    k.mw = mw;
                    k.mh = mh;
                    k.mr = mr;
                    k.mc = corners;
                    k.mk = "round";
                }
                catch (err) {
                    errOnce("rounded mesh", err);
                }
            }
            if (k.mk === "round") {
                sx = c.w / Math.max(1, k.mw);
                sy = c.h / Math.max(1, k.mh);
            }
        }
        else if (k.mk !== "unit") {
            call(e.cr, "SetMesh", unitMesh);
            if (e.owned) {
                destroy(e.owned);
                e.owned = null;
            }
            k.mk = "unit";
            k.mw = -1;
        }
        if (k.w !== sx || k.h !== sy) {
            call(e.tr, "set_localScale", v3(sx, sy, 1));
            k.w = sx;
            k.h = sy;
        }
        if (!same4(k.col, c.c)) {
            call(e.cr, "SetColor", col(c.c));
            k.col = c.c.slice();
        }
    }
    function syncText(w, b, i, c) {
        const pool = w.tpool[b];
        let e = pool[i];
        if (!e) {
            if (budget <= 0)
                return;
            budget -= 2;
            try {
                e = pool[i] = makeText(w, w.buckets[b]);
            }
            catch (err) {
                errOnce("text", err);
                return;
            }
        }
        const k = e.k, t = e.txt;
        setCull(e, false);
        const px = c.x + c.w / 2, py = -(c.y + c.h / 2);
        if (k.px !== px || k.py !== py) {
            call(e.tr, "set_localPosition", v3(px, py, 0));
            k.px = px;
            k.py = py;
        }
        if (k.w !== c.w || k.h !== c.h) {
            call(e.tr, "set_sizeDelta", v2(c.w, c.h));
            k.w = c.w;
            k.h = c.h;
        }
        if (!t)
            return;
        const m = style.onTop && topMat ? topMat : null;
        if (k.mat !== m && (m || k.mat)) {
            call(t, "set_material", m ?? uiMat);
            k.mat = m;
        }
        const fs = c.fs ?? style.fontSize;
        if (k.fv !== fontVer && font) {
            call(t, "set_font", font);
            k.fv = fontVer;
        }
        if (k.fs !== fs) {
            call(t, "set_fontSize", fs);
            k.fs = fs;
        }
        if (k.a !== c.a) {
            call(t, "set_alignment", c.a);
            k.a = c.a;
        }
        if (k.s !== c.s) {
            call(t, "set_text", Il2Cpp.string(c.s));
            k.s = c.s;
        }
        if (!same4(k.col, c.c)) {
            call(t, "set_color", col(c.c));
            k.col = c.c.slice();
        }
    }
    function syncPattern(w) {
        // the whole background is guarded: a mesh or a texture this build does
        // not carry must cost the pattern, not the window it sits behind
        try {
            syncPatternInner(w);
        }
        catch (e) {
            errOnce("pattern", e);
            if (w.pattern)
                try {
                    setCull(w.pattern, true);
                }
                catch (_) { }
        }
    }
    function syncPatternInner(w) {
        const want = setPattern.v && !w.hud && rectMode === "mesh" && !!getPatternTex();
        if (!want) {
            if (w.pattern)
                setCull(w.pattern, true);
            return;
        }
        if (!w.pattern) {
            if (budget <= 0)
                return;
            budget--;
            try {
                w.pattern = makeRect(w.buckets[B_PATTERN]);
                if (w.pattern.cr)
                    call(w.pattern.cr, "SetTexture", patternTex);
            }
            catch (e) {
                errOnce("pattern", e);
                return;
            }
        }
        const e = w.pattern, k = e.k;
        if (!e.cr)
            return;
        setCull(e, false);
        // a new background (other style or other colour) swaps the texture on
        // the quads that are already there
        if (k.texVer !== patternVer) {
            try {
                call(e.cr, "SetTexture", patternTex);
                k.texVer = patternVer;
            }
            catch (_) { }
        }
        const m = matFor();
        if (k.mat !== m) {
            pickOverload(e.cr, CanvasRendererCls, "SetMaterial", 2, ps => ps[1].type.name === "System.Int32").invoke(m, 0);
            k.mat = m;
        }
        const wr = winRadius(), geo = w.W + "x" + w.H + "r" + wr, now = Date.now();
        const angle = style.spin ? ((now - t0) / 1000 * style.spin) % 360 : 0;
        if (k.geo !== geo || !e.pmesh) {
            const pts = roundedPolyPoints(w.W, w.H, wr), tris = [];
            for (let i = 1; i < pts.length; i++)
                tris.push(0, i, i === pts.length - 1 ? 1 : i + 1);
            try {
                const mesh = buildMesh(pts.flatMap(p => [p[0], p[1], 0]), spiralUVs(pts, w.W, w.H, angle), tris);
                if (e.pmesh)
                    destroy(e.pmesh);
                e.pmesh = mesh;
                e.ppts = pts;
                e.ptris = tris;
                call(e.cr, "SetMesh", mesh);
                call(e.tr, "set_localPosition", v3(w.W / 2, -w.H / 2, 0));
                call(e.tr, "set_localScale", v3(1, 1, 1));
                k.geo = geo;
                k.angle = angle;
                k.at = now;
            }
            catch (err) {
                errOnce("pattern mesh", err);
            }
        }
        else if (style.spin && k.angle !== angle && (meshMode === "arrays" || now - k.at >= 33)) {
            const uvs = spiralUVs(e.ppts, w.W, w.H, angle);
            let ok = meshMode === "arrays" && setMeshUVs(e, uvs);
            if (!ok) {
                try {
                    const m = buildMesh(e.ppts.flatMap((p) => [p[0], p[1], 0]), uvs, e.ptris);
                    destroy(e.pmesh);
                    e.pmesh = m;
                    ok = true;
                }
                catch (err) {
                    errOnce("spiral rebuild", err);
                }
            }
            if (ok) {
                call(e.cr, "SetMesh", e.pmesh);
                k.angle = angle;
                k.at = now;
            }
        }
        const c = fade(C.Pattern, style.opacity);
        if (!same4(k.col, c)) {
            call(e.cr, "SetColor", col(c));
            k.col = c;
        }
    }
    function syncWindow(w) {
        if (rectMode !== "none") {
            const now = Date.now();
            if (now - lastAssetCheck > 1000) {
                lastAssetCheck = now;
                if (!assetsAlive()) {
                    rebuildShapes();
                    return;
                }
            }
        }
        const show = w.visible && w.placed;
        if (!show) {
            if (w.canvas && w.rootOn && alive(w.root)) {
                call(w.canvas, "set_enabled", false);
                w.rootOn = false;
            }
            return;
        }
        if (!ensureWinObjects(w))
            return;
        if (!w.rootOn) {
            call(w.canvas, "set_enabled", true);
            w.rootOn = true;
        }
        if (w.poseDirty || w.appliedScale !== style.scale)
            pushPose(w);
        const rb = w.rb ?? (w.rb = Array.from({ length: NBUCKETS }, () => []));
        const tb = w.tb ?? (w.tb = Array.from({ length: NBUCKETS }, () => []));
        for (let b = 0; b < NBUCKETS; b++) {
            rb[b].length = 0;
            tb[b].length = 0;
        }
        for (const c of w.rc)
            rb[RECT_BUCKET[c.l] ?? B_FRAME].push(c);
        for (const c of w.tc)
            tb[textBucket(c.l)].push(c);
        for (let b = 0; b < NBUCKETS; b++) {
            const rl = rb[b], tl = tb[b];
            for (let i = 0; i < rl.length; i++)
                syncRect(w, b, i, rl[i]);
            hideFrom(w.rpool[b], rl.length);
            for (let i = 0; i < tl.length; i++)
                syncText(w, b, i, tl[i]);
            hideFrom(w.tpool[b], tl.length);
        }
        syncPattern(w);
        syncCursor(w);
    }
    function syncCursor(w) {
        if (!w.root || !w.rootOn)
            return;
        const show = mouseWin === w && mouseX >= 0;
        let e = w.cursorEl;
        if (!show) {
            if (e)
                setCull(e, true);
            return;
        }
        if (!e) {
            try {
                e = w.cursorEl = makeRect(w.buckets[B_CURSOR]);
            }
            catch (err) {
                errOnce("cursor", err);
                return;
            }
            if (e.cr && roundOK) {
                try {
                    call(e.cr, "SetMesh", roundedMesh(10, 10, 5).mesh);
                }
                catch { }
            }
            else
                call(e.tr, "set_localScale", v3(10, 10, 1));
        }
        setCull(e, false);
        const k = e.k;
        const m = matFor();
        if (e.cr && k.mat !== m) {
            pickOverload(e.cr, CanvasRendererCls, "SetMaterial", 2, ps => ps[1].type.name === "System.Int32").invoke(m, 0);
            k.mat = m;
        }
        if (!same4(k.col, C.Cursor)) {
            call(e.cr ?? e.img, e.cr ? "SetColor" : "set_color", col(C.Cursor));
            k.col = C.Cursor;
        }
        const x = Math.round(mouseX * 2) / 2, y = Math.round(mouseY * 2) / 2;
        if (k.px !== x || k.py !== y) {
            call(e.tr, "set_localPosition", v3(x, -y, 0));
            k.px = x;
            k.py = y;
        }
    }
    function pushPose(w) {
        if (!w.rootT)
            return;
        const lp = w.lastP, lq = w.lastQ, P = w.P, q = w.q;
        const moved = !lp || !lq || Math.abs(P[0] - lp[0]) > 1e-4 || Math.abs(P[1] - lp[1]) > 1e-4 || Math.abs(P[2] - lp[2]) > 1e-4 ||
            Math.abs(q[0] - lq[0]) > 5e-5 || Math.abs(q[1] - lq[1]) > 5e-5 || Math.abs(q[2] - lq[2]) > 5e-5 || Math.abs(q[3] - lq[3]) > 5e-5;
        if (moved) {
            call(w.rootT, "set_position", v3(P[0], P[1], P[2]));
            call(w.rootT, "set_rotation", qt(q));
            w.lastP = P.slice();
            w.lastQ = q.slice();
        }
        if (w.appliedScale !== style.scale)
            call(w.rootT, "set_localScale", v3(style.scale, style.scale, style.scale));
        w.poseDirty = false;
        w.appliedScale = style.scale;
    }
    function makeQuad(name, primitive) {
        const go = keep(GameObject.method("CreatePrimitive", 1).invoke(primitive));
        try {
            go.method("set_name", 1).invoke(Il2Cpp.string(name));
        }
        catch { }
        if (Collider)
            destroy(getComp(go, Collider));
        const tr = keep(go.method("get_transform").invoke());
        let mat = null;
        const ren = getComp(go, Renderer);
        if (ren) {
            mat = keep(call(ren, "get_material"));
            if (mat && menuShader)
                call(mat, "set_shader", menuShader);
        }
        return { go, tr, mat, k: {} };
    }
    let laser = null, laserOn = false;
    // The beam starts out where the hand points instead of sitting on top of it,
    // and is twisted 90 degrees to the left around its own length.
    const POINTER_START = 0.0;
    const POINTER_TWIST_DEG = -90;
    function syncLaser() {
        const show = setLaser.v && io.open && io.hasRay;
        if (!show) {
            if (laser && laserOn && alive(laser.go)) {
                call(laser.go, "SetActive", false);
                laserOn = false;
            }
            return;
        }
        if (laser && !alive(laser.go))
            laser = null;
        if (!laser) {
            if (budget <= 0)
                return;
            budget--;
            try {
                laser = makeQuad("imgui_laser", 3);
                persist(laser.go);
                if (laser.mat)
                    call(laser.mat, "set_renderQueue", Q_LASER);
            }
            catch (e) {
                errOnce("laser", e);
                return;
            }
        }
        if (!laserOn) {
            call(laser.go, "SetActive", true);
            laserOn = true;
            laser.k.o = null;
        }
        if (laser.mat && !same4(laser.k.col, C.Laser)) {
            call(laser.mat, "set_color", col(C.Laser));
            laser.k.col = C.Laser;
        }
        // the mouse distance is measured from the ray's origin, and the beam
        // starts a little further along, so that much comes off the length.
        // Otherwise the beam pokes out through the back of the menu.
        const L = mouseWin ? Math.max(0.01, mouseT - POINTER_START) : 1.5;
        const d = io.rayD;
        const o = add(io.rayO, mul(d, POINTER_START));
        const lk = laser.k;
        if (lk.o && Math.abs(o[0] - lk.o[0]) < 1e-4 && Math.abs(o[1] - lk.o[1]) < 1e-4 && Math.abs(o[2] - lk.o[2]) < 1e-4 &&
            Math.abs(d[0] - lk.d[0]) < 1e-4 && Math.abs(d[1] - lk.d[1]) < 1e-4 && Math.abs(d[2] - lk.d[2]) < 1e-4 && Math.abs(L - lk.L) < 1e-3)
            return;
        lk.o = o.slice();
        lk.d = d.slice();
        lk.L = L;
        const mid = add(o, mul(d, L / 2));
        const b = basisFacing(d);
        const twist = POINTER_TWIST_DEG * Math.PI / 180;
        const r = rotAxis(b.r, d, twist), u = rotAxis(b.u, d, twist);
        call(laser.tr, "set_position", v3(mid[0], mid[1], mid[2]));
        call(laser.tr, "set_rotation", qt(quatFromBasis(r, u, b.f)));
        call(laser.tr, "set_localScale", v3(0.003, 0.003, L));
    }
    let budgetHit = false;
    function render(hudContent) {
        budget = CREATE_BUDGET;
        if (io.pressed && activeId === "")
            activeId = "##void";
        for (const w of wins.values()) {
            syncWindow(w);
            w.wasVisible = w.visible;
            w.visible = false;
        }
        renderHud(hudContent);
        syncLaser();
        budgetHit = budget <= 0;
        if (!io.down) {
            activeId = "";
            activeWin = null;
            dragWin = null;
        }
    }
    function renderLight(hudContent) {
        budget = CREATE_BUDGET;
        for (const w of wins.values()) {
            if (!w.wasVisible || !w.root || !w.rootOn)
                continue;
            if (w.poseDirty || w.appliedScale !== style.scale)
                pushPose(w);
            syncPattern(w);
            syncCursor(w);
        }
        renderHud(hudContent);
        syncLaser();
    }
    function renderHud(content) {
        if (content) {
            syncWindow(hudWin);
            hudWin.shown = hudWin.visible;
            hudWin.visible = false;
        }
        else if (hudWin.shown && hudWin.rootT && hudWin.poseDirty)
            pushPose(hudWin);
    }
    // ---- category strip ------------------------------------------------------
    // The panel in the reference picture has its categories in a strip across the
    // top - the selected one filled in, the rest outlined - and the page under
    // it, not a column down the left. The strip takes CAT_COLS categories per
    // row and wraps into another row when there are more, and the page then
    // spans the whole panel under the strip.
    const CAT_COLS = 8;
    const catRows = () => Math.ceil((MOD_TABS.length + 2) / CAT_COLS);
    const catRowH = () => style.rowH + 3;
    function catBarBegin() {
        const w = cur;
        if (!w)
            return;
        const top = style.titleH;
        // the strip is held to the panel too, so a short menu does not draw
        // categories out under its edge
        const fixed = Math.max(0, Math.min(900, setHeight.v | 0));
        const minH = style.titleH + style.pad * 2;
        w.clipTop = top + style.pad;
        w.clipBot = fixed > minH ? fixed - style.pad : Math.max(w.clipTop + 1, w.H - style.pad);
        // The strip and last frame's page fit themselves to the height: when
        // the two together are taller than the panel the row height, frames and
        // text shrink, so a shorter menu shows the same rows smaller instead
        // of hiding them off the bottom. The floor leaves the page scrollbar
        // something to do if even that is not enough.
        const panelH = Math.max(1, w.clipBot - w.clipTop);
        const stripH = catRows() * catRowH();
        const needH = stripH + (w.usedH ?? 0);
        // the fit is snapped to 5% steps: a fit that drifted by a pixel every
        // frame changed the row heights every frame, and every rounded panel
        // mesh in the menu was rebuilt with them - that is what made the menu
        // lag while the height was short
        const fit = needH > panelH ? Math.round(Math.max(0.6, panelH / needH) * 20) / 20 : 1;
        w.appliedFit = fit;
        w.fit = { rowH: style.rowH, frameH: style.frameH, fontSize: style.fontSize, rowGap: style.rowGap, spacingY: style.spacingY };
        if (fit < 0.999) {
            style.rowH = Math.max(14, Math.round(style.rowH * fit));
            style.frameH = Math.max(9, Math.round(style.frameH * fit));
            style.fontSize = Math.max(8, Math.round(style.fontSize * fit));
            style.rowGap = Math.max(1, Math.round(style.rowGap * fit));
            style.spacingY = Math.max(2, Math.round(style.spacingY * fit));
        }
        w.stripY = top + style.pad;
        w.stripH = catRows() * catRowH();
        // the page starts under the strip, at the panel's own left edge
        w.pageTop = w.stripY + w.stripH + style.spacingY;
        w.tabN = 0;
        w.indent = 0;
        w.cy = w.pageTop;
        w.rowY = w.cy;
        w.rowH = 0;
        w.sameLine = false;
    }
    function catBarItem(label, selected) {
        const w = cur;
        if (!w)
            return false;
        const [disp, id] = labelId(label);
        const i = w.tabN++;
        const cols = CAT_COLS, gap = 3, n = MOD_TABS.length + 2;
        const rowNo = Math.floor(i / cols), rowN = Math.max(1, Math.min(cols, n - rowNo * cols));
        // every row fills the panel: the last one has fewer cells, so its cells
        // are wider instead of leaving a gap at the end
        const full = w.W - style.pad * 2;
        const cw = (full - gap * (rowN - 1)) / rowN;
        const x = style.pad + (i % cols) * (cw + gap);
        const y = w.stripY + rowNo * catRowH();
        const bh = style.rowH;
        // a category row that falls below the panel is not drawn, so it cannot
        // run out under the menu
        if (y + bh > (w.clipBot ?? w.H))
            return false;
        const b = behavior(id + "/tab", x, y, cw, bh);
        frameRect(x, y, cw, bh, b.held ? C.ButtonActive : b.hov ? C.ButtonHovered : selected ? C.TabActive : C.Tab,
            selected ? C.TabActive : C.Border);
        T(x, y, cw, bh, disp, selected ? C.TextOnActive : C.Text, ALIGN_CENTER, L_FRAME);
        return b.clicked;
    }
    function catBarEnd() {
        const w = cur;
        if (!w)
            return;
        w.cy = w.pageTop;
        w.rowY = w.cy;
        w.rowH = 0;
        w.sameLine = false;
        w.indent = 0;
    }
    // The page is clipped to the panel and scrolls inside it, so a page taller
    // than the menu runs on behind the panel's edge instead of out under it -
    // that is what happened to the settings page when Menu Height was smaller
    // than its rows.
    function beginPage() {
        const w = cur;
        if (!w)
            return;
        const fixed = Math.max(0, Math.min(900, setHeight.v | 0));
        const minH = style.titleH + style.pad * 2;
        // the page sits under the category strip, across the whole panel
        w.indent = 0;
        w.cy = w.pageTop ?? style.titleH + style.pad;
        w.rowY = w.cy;
        w.rowH = 0;
        w.sameLine = false;
        if (fixed <= minH) {
            // the panel fits its rows, so there is nothing to clip or scroll
            w.clipOn = false;
            w.scrollTarget = w.scroll = 0;
            w.sbVisible = false;
            w.fit = null;
            w.usedH = 0;
            return;
        }
        w.clipOn = true;
        w.clipTop = w.pageTop ?? style.titleH + style.pad;
        w.clipBot = fixed - style.pad;
    }
    function endPage() {
        const w = cur;
        if (!w)
            return;
        // the sizes the rest of the menu is drawn with are put back first, so a
        // page that fits cannot leave the whole menu shrunk
        const f = w.fit;
        if (f) {
            style.rowH = f.rowH;
            style.frameH = f.frameH;
            style.fontSize = f.fontSize;
            style.rowGap = f.rowGap;
            style.spacingY = f.spacingY;
            w.fit = null;
        }
        if (!w.clipOn) {
            w.usedH = 0;
            return;
        }
        const pageH = Math.max(1, w.clipBot - w.clipTop);
        const used = Math.max(0, w.cy - w.clipTop);
        const maxScroll = Math.max(0, used - pageH);
        if (io.scroll && (mouseWin === w || (!mouseWin && w.order === 0)))
            w.scrollTarget += io.scroll;
        if (io.pressed && mouseWin === w && mouseY >= w.clipTop && mouseY < w.clipBot)
            scrollDrag = { win: w, y: mouseY, start: w.scrollTarget, on: false };
        if (scrollDrag && scrollDrag.win === w) {
            if (!io.down)
                scrollDrag = null;
            else if (mouseWin === w) {
                const dy = mouseY - scrollDrag.y;
                if (!scrollDrag.on && maxScroll > 0 && Math.abs(dy) > 14 && !isDragWidget(activeId)) {
                    scrollDrag.on = true;
                    activeId = "##scrolldrag";
                    activeWin = w;
                }
                if (scrollDrag.on)
                    w.scrollTarget = w.scroll = scrollDrag.start - dy;
            }
        }
        w.scrollTarget = Math.max(0, Math.min(maxScroll, w.scrollTarget));
        w.scroll += (w.scrollTarget - w.scroll) * 0.35;
        if (Math.abs(w.scrollTarget - w.scroll) < 0.5)
            w.scroll = w.scrollTarget;
        if (maxScroll > 0) {
            const trackH = pageH - 14, tx = w.W - style.pad - 8;
            const thumbH = Math.max(28, trackH * pageH / Math.max(pageH, used));
            const sid = w.title + "/##sb";
            const ty = w.clipTop + 7 + (trackH - thumbH) * (w.scroll / maxScroll);
            const sb = behavior(sid, tx - 6, ty, 20, thumbH);
            if (sb.hov && io.pressed && activeId === sid)
                sbGrab = mouseY - ty;
            if (sb.held) {
                const want = (mouseY - sbGrab - w.clipTop - 7) / Math.max(1, trackH - thumbH);
                w.scrollTarget = w.scroll = Math.max(0, Math.min(maxScroll, want * maxScroll));
            }
            R(tx, w.clipTop + 7, 6, trackH, C.FrameBg, L_FRAME, 0, 3);
            R(tx, ty, 6, thumbH, sb.held ? C.SliderFillActive : sb.hov ? C.SliderGrab : C.SliderFill, L_FILL, 0, 3);
            w.sbVisible = true;
        }
        else {
            w.scrollTarget = w.scroll = 0;
            w.sbVisible = false;
        }
        w.clipOn = false;
        w.cy = w.clipBot + style.pad;
        // how tall this page was before the shrink, so the next frame can fit it
        // again without the rows pumping up and down
        w.usedH = used / (w.appliedFit || 1);
    }
    // the page heading, larger than a row label
    function heading(s) {
        if (!cur)
            return;
        const fs = style.fontSize + 9, h = fs + 12;
        const [x, y] = item(Math.max(textW(s, fs), fullW()), h);
        T(x + 4, y, fullW(), h, s, C.Text, ALIGN_LEFT, L_FRAME, fs);
    }
    const ui = {
        begin, end, text, textColored: (c, s) => text(s, c), textDisabled: (s) => text(s, C.TextDisabled),
        button, checkbox, sliderFloat, sliderInt, combo, collapsingHeader, separator, spacing, sameLine, indent, unindent,
        progressBar, beginTabBar, tabItem, endTabBar, settings, info, notify, confirm, openUrl, style, ref,
        catBarBegin, catBarItem, catBarEnd, beginPage, endPage, heading,
        pageReset: () => { const w = wins.get(MENU_TITLE); if (w) {
            w.scroll = 0;
            w.scrollTarget = 0;
        } },
        pluginsTab, plugins: () => filePlugins(), pluginPage,
        theme: (name) => applyTheme(name), themes: () => THEME_NAMES.slice(),
        fonts: () => loadedFonts.map(f => f.name),
        recenter: () => { for (const w of wins.values())
            place(w); },
        windows: () => [...wins.values()].map(w => ({ title: w.title, visible: w.wasVisible, W: w.W, H: w.H, scroll: w.scroll, collapsed: w.collapsed })),
    };
    globalThis.ui = ui;
    let menuOpen = false, menuForced = false, xPrev = false, gPrev = false, greeted = false, wasOpen = false, lastTickMs = Date.now();
    let driverSrc = "none", openSrc = "-", pointerMode = "-";
    // this block's own frame counter: frameCount belongs to the mods block
    let lobbyTick = 0;
    globalThis.menu = () => { menuForced = !menuForced; menuOpen = menuForced; return menuForced; };
    let gestureOn = false, gestureT = 0;
    function wristGesture(dt) {
        const hp = headPose(), lp = leftT ? posOf(leftT) : null;
        if (!hp || !lp) {
            gestureOn = false;
            gestureT = 0;
            return false;
        }
        const d = sub(lp, hp.p), dist = len(d), c = dot(norm(d), norm(hp.f));
        if (!gestureOn) {
            gestureT = c > 0.9 && dist < 0.65 ? gestureT + dt : 0;
            if (gestureT > 0.35) {
                gestureOn = true;
                gestureT = 0;
            }
        }
        else {
            gestureT = c < 0.45 || dist > 0.9 ? gestureT + dt : 0;
            if (gestureT > 0.5) {
                gestureOn = false;
                gestureT = 0;
            }
        }
        return gestureOn;
    }
    function readOpen(dt) {
        // back the way it was: X (or OVRInput / HurricaneVR) opens it, the wrist
        // look opens it, and the Open With setting decides hold from toggle
        if (ovr.btn || hvrReady()) {
            openSrc = "X or left stick press (" + [ovr.btn ? "OVRInput" : "", hvr.inputs ? "HurricaneVR" : ""].filter(s => s).join(" + ") + ")";
            // the left stick pushed in opens it too: in toggle mode either
            // button flips the menu, in hold mode either one holds it open
            return ovrX() || hvrX() || ovrLeftStick();
        }
        if (legacyOK !== false && legacyGetKey) {
            const x = legacyKey(KEY_X);
            if (legacyOK) {
                openSrc = "X (Unity input)" + (OPEN_GESTURE ? " or wrist gesture" : "");
                return x || (OPEN_GESTURE && wristGesture(dt));
            }
        }
        if (OPEN_GESTURE && leftT) {
            openSrc = "look at your left wrist";
            return wristGesture(dt);
        }
        openSrc = "menu() in the REPL";
        return null;
    }
    function choosePointer() {
        if (POINTER_MODE !== "auto")
            return POINTER_MODE;
        // pointing with the right controller, whatever the build reports: the ray
        // is taken from the controller's own transform forward, so the menu can be
        // navigated with the hand even when the build answers no stick input
        if (rightT)
            return "ray";
        return "gaze";
    }
    let dwell = { x: -1, y: -1, t: 0, fired: false };
    function pokeRay() {
        const base = get3(rightT, "get_position");
        const fwd = get3(rightT, "get_forward");
        if (!base || !fwd)
            return null;
        let tip = add(base, mul(fwd, FINGER_REACH + POKE_REACH));
        let best = null, bestD = 1e9;
        for (const w of wins.values()) {
            if (!w.wasVisible || !w.placed)
                continue;
            const d = dot(sub(tip, w.P), w.f);
            if (Math.abs(d) < Math.abs(bestD)) {
                bestD = d;
                best = w;
            }
        }
        if (!best)
            return null;
        return { o: sub(tip, mul(best.f, 0.2)), d: best.f, down: bestD > -0.015 && bestD < 0.04 };
    }
    const mainQueue = [];
    globalThis.__imguiMain = (fn, ms = 0) => {
        if (typeof fn === "function")
            mainQueue.push({ at: Date.now() + (+ms || 0), fn });
    };
    function runMainQueue() {
        if (!mainQueue.length)
            return;
        const now = Date.now();
        for (let i = 0; i < mainQueue.length;) {
            if (mainQueue[i].at > now) {
                i++;
                continue;
            }
            const job = mainQueue.splice(i, 1)[0];
            try {
                job.fn();
            }
            catch (e) {
                errOnce("main-thread task", e);
            }
        }
    }

    // ---- the quiet after a leave -------------------------------------------
    // Leaving the room unloads the lobby scene: every rig, the player the mods
    // hold and the objects they built go with it. Nothing this script does is
    // run until the game has landed in the scene that comes next, because a
    // step that reads one of those freed objects is what took the app down
    // when the Disconnect button was pressed. The leave says how long it is
    // quiet for; the room name going empty says when it is over.
    let leaveQuietAt = 0;
    globalThis.__menuLeaveQuiet = () => {
        leaveQuietAt = Date.now();
    };
    // a leave that did not happen leaves nothing to be quiet about
    globalThis.__menuLeaveCancel = () => {
        leaveQuietAt = 0;
    };
    function menuQuiet() {
        if (!leaveQuietAt)
            return false;
        const now = Date.now(), age = now - leaveQuietAt;
        // a scene that never loads must not leave the menu switched off
        if (age > 5000) {
            leaveQuietAt = 0;
            return false;
        }
        // a leave that is still being tried is the same transition, and it
        // ends when it lands (or gives up), not on a timer of its own
        try {
            if (globalThis.__modsLeaveActive && globalThis.__modsLeaveActive())
                return true;
        }
        catch (_) { }
        let name = "";
        try {
            const rn = globalThis.__modsRoomName;
            name = rn ? rn() : "";
        }
        catch (_) { }
        // The room is gone once its name is empty, and half a second after
        // that the new scene has replaced what the leave freed. A name that is
        // still there after a second is a leave that did not take: nothing was
        // freed, so the menu comes back instead of waiting out the cap.
        if (name === "" ? age > 700 : age > 1200) {
            leaveQuietAt = 0;
            return false;
        }
        return true;
    }
    globalThis.__menuQuiet = menuQuiet;

    let openDiagAt = 0, openCooldownUntil = 0, gestureOpened = false;
    function tick() {
        // Each step is guarded on its own. A throw in any of them used to leave
        // tick() on the spot, which also skipped opening, pointing and drawing,
        // so one bad call anywhere meant the menu never opened.
        //
        // After a leave nothing runs until the game has landed: the lobby it
        // unloaded is what the mods and the rig lookups were holding.
        //
        // The leave is checked first, and even while everything else is quiet:
        // the frames right after a leave are exactly when the room has to be
        // read to see whether the step took, and which step to try next.
        try {
            if (globalThis.__modsLeaveTick)
                globalThis.__modsLeaveTick();
        }
        catch (e) {
            errOnce("leave", e);
        }
        if (menuQuiet())
            return;
        try {
            const gf = globalThis.__modsGlobalsFrame;
            if (gf)
                gf();
        }
        catch (e) {
            errOnce("tick globals", e);
        }
        globalThis.__step = "ui rig";
        try {
            updateRig();
        }
        catch (e) {
            errOnce("tick rig", e);
        }
        try {
            initResources();
        }
        catch (e) {
            errOnce("tick resources", e);
        }
        if (!greeted) {
            greeted = true;
            notify(MENU_TITLE + " loaded - press X on your left controller, or push the left stick in, to open");
        }
        // the config follows whoever is playing: loaded once the name is known,
        // and saved every ten seconds whenever anything in it changed (a write
        // every two seconds was a hitch of its own)
        if (configTick++ % 600 === 0) {
            globalThis.__step = "ui config";
            try {
                const PhotonNet = findClassAnywhere("Photon.Pun.PhotonNetwork");
                const np = PhotonNet ? PhotonNet.method("get_LocalPlayer").invoke() : null;
                const nick = np && !np.isNull() ? String(np.method("get_NickName").invoke()) : "";
                configSetUser(nick || "default");
            }
            catch (e) {
                errOnce("config", e);
            }
            try {
                configSave();
            }
            catch (e) {
                errOnce("config save", e);
            }
        }
        try {
            globalThis.__step = "ui lobby";
            configModsFrame();
            lobbyFrame();
        }
        catch (e) {
            errOnce("lobby", e);
        }

        try {
            globalThis.__step = "ui onUpdate";
            onUpdate();
        }
        catch (e) {
            errOnce("onUpdate", e);
        }
        try {
            globalThis.__step = "ui plugins";
            pluginsFrame();
        }
        catch (e) {
            errOnce("plugins", e);
        }
        // the open, pointer and draw half runs even when a mod or the config
        // above failed, so a broken feature cannot stop the menu from opening
        try {
        const now = Date.now(), dt = Math.min(0.1, Math.max(0.001, (now - lastTickMs) / 1000));
        lastTickMs = now;
        globalThis.__step = "menu open";
        // X on the left controller toggles the menu open and shut - that is the
        // button this menu opens with. The wrist look shows it while the gesture
        // lasts, and the Open With setting turns the X into hold-to-show.
        //
        // Every path is held off for a moment after the menu changes, so a
        // button that chatters or a hand that passes the head cannot flip it
        // open again, and pressing X can always shut it.
        const x = readOpen(dt);
        if (x !== null) {
            if (setHold.v === 0 || openSrc.startsWith("look"))
                menuOpen = x || menuForced;
            else if (x && !xPrev) {
                menuOpen = !menuOpen;
                menuForced = menuOpen;
            }
            xPrev = x;
        }
        // while the menu stays shut, one line every ten seconds says why: which
        // open path this build found, and whether the rig and hands it needs are
        // in place
        if (!menuOpen && Date.now() - openDiagAt > 10000) {
            openDiagAt = Date.now();
            log("menu shut: " + openSrc + " | open with " + (setHold.v === 0 ? "hold left X" : "toggle left X") +
                " | head " + (rig.head ? "ok" : "none") + " | hands " + (rig.left ? "ok" : "none") +
                " | wrist " + (style.wrist ? "on" : "off") + " | windows " + wins.size);
        }
        if (menuOpen && !wasOpen) {
            wristPosF.reset();
            wristDirF.reset();
            rayPosF.reset();
            rayDirF.reset();
        }
        wasOpen = menuOpen;
        pointerMode = choosePointer();
        let rayO = null, rayD = null, down = false;
        if (menuOpen) {
            try {
                if (pointerMode === "ray" && rightT) {
                    // the beam starts at the fingers, not at the top of the hand
                    const rp = get3(rightT, "get_position");
                    rayD = get3(rightT, "get_forward");
                    rayO = rp && rayD ? add(rp, mul(rayD, FINGER_REACH)) : rp;
                    if (rayD && RAY_PITCH_DEG !== 0) {
                        const up = get3(rightT, "get_up") ?? [0, 1, 0], a = RAY_PITCH_DEG * Math.PI / 180;
                        rayD = add(mul(rayD, Math.cos(a)), mul(up, -Math.sin(a)));
                    }
                    down = triggerDown();
                }
                else if (pointerMode === "poke" && rightT) {
                    const pr = pokeRay();
                    if (pr) {
                        rayO = pr.o;
                        rayD = pr.d;
                        down = pr.down;
                    }
                }
                else if (pointerMode === "gaze") {
                    const hp = headPose();
                    if (hp) {
                        rayO = hp.p;
                        rayD = hp.f;
                    }
                }
                if (rayO && rayD && style.stabilize && pointerMode !== "poke") {
                    rayO = rayPosF.filter(rayO, now);
                    rayD = norm(rayDirF.filter(rayD, now));
                }
            }
            catch {
                rayO = rayD = null;
            }
        }
        let scroll = 0;
        if (menuOpen && (ovr.stick || hvr.inputs)) {
            let y = ovrRightStickY();
            if (Math.abs(y) < 0.2)
                y = hvrStickY();
            if (Math.abs(y) > 0.2)
                scroll = -y * SCROLL_SPEED * dt;
        }
        if (menuOpen && !lateActive())
            for (const w of wins.values())
                if (isWrist(w) && !(activeWin === w && activeId.endsWith("##resize")))
                    anchorWrist(w);
        globalThis.__step = "pointer";
        newFrame({ rayO, rayD, down, open: menuOpen, scroll });
        if (pointerMode === "gaze" && menuOpen && mouseWin) {
            if (Math.hypot(mouseX - dwell.x, mouseY - dwell.y) > 8)
                dwell = { x: mouseX, y: mouseY, t: 0, fired: false };
            else
                dwell.t += dt;
            if (!dwell.fired && dwell.t > 0.8) {
                dwell.fired = true;
                io.pressed = true;
                io.down = true;
            }
            else if (dwell.fired && io.down) {
                io.down = false;
                io.released = true;
                io.pressed = false;
            }
        }
        let animating = false;
        for (const w of wins.values())
            if (Math.abs(w.scroll - w.scrollTarget) > 0.5)
                animating = true;
        idleFrames++;
        const moved = mouseWin !== lastFull.win || Math.abs(mouseX - lastFull.x) >= 1 || Math.abs(mouseY - lastFull.y) >= 1;
        if (io.pressed || io.released)
            followUp = 2;
        const full = menuOpen !== lastRenderedOpen || budgetHit || animating || followUp > 0 ||
            (menuOpen && (io.pressed || io.released || io.down || io.scroll !== 0 || idleFrames >= (moved && mouseWin ? UI_IDLE_RATE : UI_STILL_RATE)));
        if (followUp > 0 && !io.pressed && !io.released)
            followUp--;
        const hudContent = updateHud();
        if (full) {
            idleFrames = 0;
            fullPasses++;
            lastFull.win = mouseWin;
            lastFull.x = mouseX;
            lastFull.y = mouseY;
            lastRenderedOpen = menuOpen;
            if (menuOpen) {
                try {
                    globalThis.__step = "draw menu";
                    drawMenu(ui);
                }
                catch (e) {
                    errOnce("drawMenu", e);
                }
                if (cur) {
                    log("begin() without end() in drawMenu");
                    cur = null;
                }
            }
            globalThis.__step = "render";
            render(hudContent);
        }
        else {
            globalThis.__step = "render light";
            renderLight(hudContent);
        }
        if (pointerMode !== "ray" && laser && laserOn) {
            call(laser.go, "SetActive", false);
            laserOn = false;
        }
        }
        catch (e) {
            errOnce("ui", e);
        }
        // The queue runs last. The Disconnect button hands its leave over for
        // this frame, so the leave is the last thing this frame does and the
        // quiet covers the frames after it. In the first slot it was skipped
        // whenever the rig lookup threw, and the button did nothing at all.
        globalThis.__step = "main queue";
        try {
            runMainQueue();
        }
        catch (e) {
            errOnce("main queue", e);
        }
    }
    let idleFrames = 0, fullPasses = 0, lastRenderedOpen = false, followUp = 0;
    const lastFull = { win: null, x: -1, y: -1 };
    const perfStats = { tickMs: 0, lateMs: 0, frames: 0, fullPerSec: 0, at: Date.now(), acc: 0, lateAcc: 0, n: 0, fulls: 0 };
    let costLogAt = Date.now();
    function perfSample() {
        const now = Date.now();
        if (now - perfStats.at >= 1000 && perfStats.n > 0) {
            perfStats.tickMs = perfStats.acc / perfStats.n;
            perfStats.lateMs = perfStats.lateAcc / perfStats.n;
            perfStats.fullPerSec = (fullPasses - perfStats.fulls) * 1000 / (now - perfStats.at);
            perfStats.fulls = fullPasses;
            perfStats.acc = perfStats.lateAcc = 0;
            perfStats.n = 0;
            perfStats.at = now;
            // what the script costs, for the HUD and for the log
            globalThis.__scriptCostMs = perfStats.tickMs + perfStats.lateMs;
        }
        // One line every five seconds, so a lag report names the slow half
        // instead of "it lags": script cost, how much of it is the menu drawing,
        // and how many mods are running.
        if (now - costLogAt >= 5000) {
            costLogAt = now;
            let on = 0;
            for (const tab of MOD_TABS)
                for (const m of tab.mods)
                    if (m.togglable && m.enabled)
                        on++;
            log("cost: script " + (perfStats.tickMs + perfStats.lateMs).toFixed(2) + " ms/frame (tick " +
                perfStats.tickMs.toFixed(2) + ", render-time " + perfStats.lateMs.toFixed(2) + "), full UI " +
                perfStats.fullPerSec.toFixed(0) + "/s, fps " + fps.toFixed(0) + ", " + on + " mods on");
        }
    }
    globalThis.perf = () => {
        const s = "script " + (perfStats.tickMs + perfStats.lateMs).toFixed(2) + " ms/frame (tick " + perfStats.tickMs.toFixed(2) +
            " + render-time " + perfStats.lateMs.toFixed(2) + "), full UI passes " + perfStats.fullPerSec.toFixed(0) + "/s, fps " + fps.toFixed(0);
        log(s);
        return s;
    };
    const Time = asmCore.tryClass("UnityEngine.Time");
    const frameCountM = Time ? Time.tryMethod("get_frameCount", 0) : null;
    let lastFrame = -1, lastTickAt = 0, ticks = 0;
    let multiDriver = false;
    function tickOnce(src) {
        let f = -1;
        if (multiDriver && frameCountM) {
            try {
                f = frameCountM.invoke();
            }
            catch { }
        }
        if (f >= 0) {
            if (f === lastFrame)
                return;
            lastFrame = f;
        }
        else {
            const n = Date.now();
            if (n - lastTickAt < 4)
                return;
        }
        lastTickAt = Date.now();
        if (driverSrc !== src) {
            driverSrc = src;
            log("frame hook: " + src);
        }
        ticks++;
        const t0p = Date.now();
        try {
            tick();
        }
        catch (e) {
            errOnce("tick", e);
        }
        perfStats.acc += Date.now() - t0p;
        perfStats.n++;
        perfSample();
    }
    const origCache = new Map();
    function callOriginal(self, name) {
        const key = name + "@" + self.handle;
        let m = origCache.get(key);
        if (!m) {
            m = self.method(name, 0);
            origCache.set(key, m);
        }
        return m.invoke();
    }
    function hookStatic(klass, name, before, fn) {
        const m = klass ? klass.tryMethod(name, 0) : null;
        if (!m)
            return false;
        m.implementation = function () {
            if (before)
                fn();
            let r;
            try {
                r = callOriginal(this, name);
            }
            catch { }
            if (!before)
                fn();
            return r;
        };
        return true;
    }
    log("setup: ui built, installing the frame hook");
    const canvasHooked = false;
    // Interceptor.attach, not method.implementation: the old replacement called
    // the method it had just replaced to run the original, which went through
    // the trampoline the replace had just installed - infinite recursion on the
    // game's own frame. attach runs the original and ticks behind it.
    const ovrUpdate = OVRRigCls ? hookMethodOf(OVRRigCls) : null;
    if (ovrUpdate) {
        const hn = ovrUpdate.name;
        Interceptor.attach(ovrUpdate.virtualAddress, { onLeave() { tickOnce("OVRCameraRig." + hn); } });
    }
    let backupSrc = "";
    for (const name of EXTRA_FRAME_HOOKS) {
        const k = findClassAnywhere(name);
        const m = k ? hookMethodOf(k) : null;
        if (!m)
            continue;
        try {
            const label = k.name + "." + m.name;
            Interceptor.attach(m.virtualAddress, { onLeave() { tickOnce(label); } });
            backupSrc = label;
            break;
        }
        catch (e) {
            log("backup frame hook " + name + " failed: " + e);
        }
    }
    multiDriver = !!backupSrc;
    function installFallbackDriver() {
        multiDriver = true;
        if (PlayerCls) {
            const hm = hookMethodOf(PlayerCls);
            if (hm) {
                // attach for the same reason as the main driver: a replacement
                // body cannot call the method it replaced back
                const label = PlayerCls.name + "." + hm.name;
                Interceptor.attach(hm.virtualAddress, { onLeave() { tickOnce(label); } });
                return log("fallback frame hook: " + label);
            }
        }
        log("no frame hook fired - is this a Unity IL2CPP game with UI?");
    }
    if (!ovrUpdate && !backupSrc)
        installFallbackDriver();
    setTimeout(() => { if (ticks === 0)
        Il2Cpp.perform(() => installFallbackDriver()); }, 4000);
    let tickWarned = false;
    setInterval(() => {
        const idle = Date.now() - lastTickAt;
        if (ticks > 0 && idle > 5000 && !tickWarned) {
            tickWarned = true;
            log("no frame for " + Math.round(idle / 1000) + "s (game paused or loading?) - last hook: " + driverSrc);
        }
        else if (idle < 1000)
            tickWarned = false;
    }, 2000);
    function lateAnchor() {
        const t0p = Date.now();
        try {
            // nothing is anchored on the way out either: this runs from a
            // render callback, which keeps firing while the lobby is unloaded
            if (menuQuiet())
                return;
            if (!menuOpen || !style.wrist)
                return;
            globalThis.__step = "late anchor";
            lateAt = Date.now();
            for (const w of wins.values()) {
                if (!isWrist(w) || !w.rootT || !w.rootOn || !alive(w.rootT))
                    continue;
                if (activeWin === w && activeId.endsWith("##resize"))
                    continue;
                if (anchorWrist(w))
                    pushPose(w);
            }
        }
        catch (e) {
            errOnce("late anchor", e);
        }
        finally {
            perfStats.lateAcc += Date.now() - t0p;
        }
    }
    const lateSrc = (OVRRigCls && OVRRigCls.tryMethod("OnBeforeRenderCallback", 0)) ? (() => {
        const m = OVRRigCls.tryMethod("OnBeforeRenderCallback", 0);
        Interceptor.attach(m.virtualAddress, { onLeave() { lateAnchor(); } });
        return "OVRCameraRig.OnBeforeRenderCallback";
    })() : "none (anchored every frame instead)";
    log("frame hooks: " + [ovrUpdate ? "OVRCameraRig." + ovrUpdate.name : "", backupSrc ? backupSrc + " (backup)" : ""].filter(s => s).join(" + ") + " | late anchoring: " + lateSrc);
    log("input: " + (ovr.btn ? "OVRInput X" : legacyGetKey ? "Unity input (X = joystick button 2) / wrist gesture" : "wrist gesture / menu()") +
        (ovr.axis ? " + trigger" : "") + (ovr.stick ? " + stick scroll" : "") + " | pointer: " + POINTER_MODE + " (auto picks ray / poke / gaze)");
    log("ready - rig is detected on the first frames; press X on your left controller to open and close");
    }
    catch (e) {
        console.log("[imgui] INIT FAILED: " + e);
        try {
            console.log("[imgui] INIT FAILED at " + (e && e.stack));
        }
        catch (_) { }
    }
});
