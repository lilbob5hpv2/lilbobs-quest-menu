// lilbobs client - Combined v23
// Merged: ii's Quest Menu features + lilbobs improvements
// TypeScript source for Frida / Il2Cpp
//
// Version counts up by one with every build that ships. Current: 23.
// The file name carries it too: lilbobsclientv<version>.ts, so this build
// ships as lilbobsclientv23.ts and the next as lilbobsclientv24.ts.
//
// Fixes in this build:
//   - The script no longer dies at boot when the game has not loaded yet.
//     The old build gave up 10 seconds in if libil2cpp.so was not loaded
//     ("is the app running?"), which killed every hook before it ran: no
//     menu, no button, no Tag All, nothing. The script now boots and, if
//     the module is not up yet, waits and retries until the game is really
//     running, then hooks everything.
//   - Labels sit on their buttons again. The previous build positioned them
//     with set_localPosition in canvas units, but the canvas hangs under a
//     menu scaled [0.1, 0.3, 0.3825], so every label offset shrank by that
//     factor and the page of text collapsed into a cluster at the panel
//     centre, turned wrong side up. Placement is back on the world setters,
//     the exact mechanism and coordinates the button cubes themselves use,
//     so each label lands on its cube at x 0.11 - half a millimetre proud
//     of the button face, i.e. just above the button itself.
//   - Menu labels draw again. The old code built uGUI Text with a font from
//     Resources.GetBuiltinResource("Arial.ttf"), which is null on a retail
//     Gorilla Tag build: no glyph meshes, no exception, so the menu rendered
//     as bare cubes with no text. Labels now go through TextMeshPro using the
//     game's own font asset, with uGUI Text as a fallback.
//   - Tag All / Tag Gun now use the real VRRig list and the static
//     GorillaGameModes.GameMode.ReportTag(NetPlayer) path, with the
//     GameMode(Clone) RPC_ReportTag fallback.
//   - Tags flush the moved rig position before reporting, then restore
//     and flush again.
//   - Custom sound files are discovered through System.IO with a Java
//     fallback and played through UnityWebRequestMultimedia.
//   - Mic passthrough now actually starts playback.

declare const Il2Cpp: any;
declare const console: any;
declare const Java: any;

const version = "23";
let boardMaterial: any = null;
let buttonClickDelay = 0.0;
let menu: any = null;
let reference: any = null;
let referenceCollider: any = null;

let leftPrimary = false;
let leftSecondary = false;
let rightPrimary = false;
let rightSecondary = false;
let leftGrab = false;
let rightGrab = false;
let leftTrigger = false;
let rightTrigger = false;

let deltaTime = 0.0;
let time = 0.0;
let frameCount = 0;

let buttonSound = 8;
let LerpMenu = false;
let menuscale = 1;

let previousGhostKey = false;
let previousInvisKey = false;
let previousNoclipKey = false;
let previousTeleportKey = false;

let walkPos: any = null;
let walkNormal: any = null;
let previousDash = false;
let closePosition: any = null;

let tagGunDelay = 0.0;
let idGunDelay = 0.0;
let splashDelay = 0.0;
let lagGunDelay = 0.0;
let lastTime = 0.0;
let oldSlide: any = null;

let leftPlatform: any = null;
let rightPlatform: any = null;
let checkpoint: any = null;

const REWIND_BUFFER_SIZE = 1440;
let rewindBuffer: any[] = new Array(REWIND_BUFFER_SIZE);
let rewindIndex = 0;
let rewindCount = 0;

let buttonNotifications = true;
let enabledRecent = false;
let highPunchPower = false;
let flySpeed = 25.0;

let noclipEnabled = false;
let originalColliderStates = new Map<string, boolean>();

let bgColor: [number, number, number, number] = [1.0, 0.9, 0.0, 1.0];
let textColor: [number, number, number, number] = [0.1, 0.1, 0.1, 1.0];
let buttonColor: [number, number, number, number] = [0.8, 0.7, 0.0, 1.0];
let buttonPressedColor: [number, number, number, number] = [0.5, 0.4, 0.0, 1.0];

let menuName = "Lilbobs Client";
let themeIndex = 0;
let buttonIndex = 0;
let favoriteColor = 2;
let currentNotification = "";
let notifactionResetTime = 0;

let tagAllState = {
    active: false,
    targets: [] as any[],
    currentIndex: 0,
    frameDelay: 0,
    taggedCount: 0,
    failedCount: 0
};

let antiReportEnabled = false;
let espCollide = false;

// Soundboard folder. Change only this constant if you want a different path.
const SOUNDBOARD_DIR = "/sdcard/Android/data/com.AnotherAxiom.GorillaTag/files/il2cpp/soundboard";
const SOUNDBOARD_EXTENSIONS = ["mp3", "wav", "ogg", "aiff", "aif"];

interface SoundEntry {
    name: string;
    tapIndex: number;
    filePath?: string;
}

const builtinSounds: SoundEntry[] = [
    { name: "Hand Tap",    tapIndex: 8   },
    { name: "Wood Thud",   tapIndex: 66  },
    { name: "Metal Clank", tapIndex: 67  },
    { name: "Stone Hit",   tapIndex: 84  },
    { name: "Soft Pad",    tapIndex: 106 },
    { name: "High Pitch",  tapIndex: 189 },
    { name: "Bass Boom",   tapIndex: 42  },
    { name: "Crack",       tapIndex: 55  },
    { name: "Glass",       tapIndex: 73  },
    { name: "Squeak",      tapIndex: 99  }
];

let soundEntries: SoundEntry[] = [...builtinSounds];
let soundboardClips: any[] = new Array(builtinSounds.length).fill(null);
let soundboardSelectedIndex = 0;
let soundboardDelay = 0.0;
const soundboardCooldown = 0.5;

let micSource: any = null;
let micPassthroughActive = false;
let micClip: any = null;
let micDeviceName: any = null;
let micWaitFrames = 0;

let lineRenderHolder: any = null;
let linePool: any[] = [];

// Boot. The whole setup lives in main() so it can be retried: if the game
// has not loaded libil2cpp.so yet when the script is injected, giving up
// after ten seconds is what broke the menu. Instead we retry every three
// seconds until the module is up, then hook everything.
function main(): void {
    const AssemblyCSharp = Il2Cpp.domain.assembly("Assembly-CSharp").image;
    const UnityEngineCore = Il2Cpp.domain.assembly("UnityEngine.CoreModule").image;
    const UnityEnginePhysics = Il2Cpp.domain.assembly("UnityEngine.PhysicsModule").image;
    const UnityEngineUI = Il2Cpp.domain.assembly("UnityEngine.UI").image;
    const UnityEngineUIModule = Il2Cpp.domain.assembly("UnityEngine.UIModule").image;
    const UnityEngineTextRendering = Il2Cpp.domain.assembly("UnityEngine.TextRenderingModule").image;
    const PhotonUnityNetworking = Il2Cpp.domain.assembly("PhotonUnityNetworking").image;
    // TMP may not be loaded yet when the script is injected. A failed lookup
    // here must not abort the whole script, so it is resolved defensively.
    let UnityTextMeshPro: any = null;
    try { UnityTextMeshPro = Il2Cpp.domain.assembly("Unity.TextMeshPro").image; } catch (_) {}
    function tryClass(image: any, name: string): any {
        if (image == null) return null;
        try { return image.class(name); } catch (_) { return null; }
    }

    const ControllerInputPoller = AssemblyCSharp.class("ControllerInputPoller").field("instance").value;
    const GorillaTaggerClass = AssemblyCSharp.class("GorillaTagger");
    const GTPlayerClass = AssemblyCSharp.class("GorillaLocomotion.GTPlayer");
    const VRRig = AssemblyCSharp.class("VRRig");
    const MonkeAgent = AssemblyCSharp.class("MonkeAgent");
    const GorillaParentClass = AssemblyCSharp.class("GorillaParent");
    const NetworkSystemClass = AssemblyCSharp.class("NetworkSystem");
    const GorillaReportButton = AssemblyCSharp.class("GorillaReportButton");
    const FreeHoverboardManager = AssemblyCSharp.class("FreeHoverboardManager").method("get_instance").invoke();
    const GameMode = AssemblyCSharp.class("GorillaGameModes.GameMode");
    const FriendshipGroupDetection = AssemblyCSharp.class("GorillaTagScripts.FriendshipGroupDetection").method("get_Instance").invoke();
    const NetworkSystem = NetworkSystemClass.field("Instance").value;
    const PhotonNetwork = PhotonUnityNetworking.class("Photon.Pun.PhotonNetwork");
    const PhotonView = PhotonUnityNetworking.class("Photon.Pun.PhotonView");
    const GorillaComputer = AssemblyCSharp.class("GorillaNetworking.GorillaComputer").field("instance").value;
    const PlayerPrefs = UnityEngineCore.class("UnityEngine.PlayerPrefs");

    const GameObject = UnityEngineCore.class("UnityEngine.GameObject");
    const Object = UnityEngineCore.class("UnityEngine.Object");
    const SystemObject = Il2Cpp.corlib.class("System.Object");
    const Thread = Il2Cpp.corlib.class("System.Threading.Thread");
    const Directory = Il2Cpp.corlib.class("System.IO.Directory");
    const Path = Il2Cpp.corlib.class("System.IO.Path");
    const Vector3 = UnityEngineCore.class("UnityEngine.Vector3");
    const Vector2 = UnityEngineCore.class("UnityEngine.Vector2");
    const Color = UnityEngineCore.class("UnityEngine.Color");
    const Quaternion = UnityEngineCore.class("UnityEngine.Quaternion");
    const Time = UnityEngineCore.class("UnityEngine.Time");
    const Resources = UnityEngineCore.class("UnityEngine.Resources");
    const Material = UnityEngineCore.class("UnityEngine.Material");
    const Renderer = UnityEngineCore.class("UnityEngine.Renderer");
    const Shader = UnityEngineCore.class("UnityEngine.Shader");
    const Application = UnityEngineCore.class("UnityEngine.Application");
    const RectTransform = UnityEngineCore.class("UnityEngine.RectTransform");
    const MeshCollider = UnityEnginePhysics.class("UnityEngine.MeshCollider");
    const BoxCollider = UnityEnginePhysics.class("UnityEngine.BoxCollider");
    const SphereCollider = UnityEnginePhysics.class("UnityEngine.SphereCollider");
    const CapsuleCollider = UnityEnginePhysics.class("UnityEngine.CapsuleCollider");
    const Collider = UnityEnginePhysics.class("UnityEngine.Collider");
    const Rigidbody = UnityEnginePhysics.class("UnityEngine.Rigidbody");
    const Physics = UnityEnginePhysics.class("UnityEngine.Physics");
    const Canvas = UnityEngineUIModule.class("UnityEngine.Canvas");
    const CanvasScaler = UnityEngineUI.class("UnityEngine.UI.CanvasScaler");
    const GraphicRaycaster = UnityEngineUI.class("UnityEngine.UI.GraphicRaycaster");
    const Text = UnityEngineUI.class("UnityEngine.UI.Text");
    const Font = UnityEngineTextRendering.class("UnityEngine.Font");
    const TMP_Text = tryClass(UnityTextMeshPro, "TMPro.TMP_Text");
    const TextMeshPro = tryClass(UnityTextMeshPro, "TMPro.TextMeshPro");
    const TextMeshProUGUI = tryClass(UnityTextMeshPro, "TMPro.TextMeshProUGUI");
    const TMP_FontAsset = tryClass(UnityTextMeshPro, "TMPro.TMP_FontAsset");
    const TMP_Settings = tryClass(UnityTextMeshPro, "TMPro.TMP_Settings");
    const LineRenderer = UnityEngineCore.class("UnityEngine.LineRenderer");
    const AudioSourceClass = Il2Cpp.domain.assembly("UnityEngine.AudioModule").image.class("UnityEngine.AudioSource");

    const GorillaTagger = GorillaTaggerClass.field("_instance").value;
    const GorillaParent = GorillaParentClass.field("instance").value;
    const MonkeAgentInst = MonkeAgent.field("instance").value;
    const rigidbody = GorillaTagger.field("<rigidbody>k__BackingField").value;
    let LocalRig = GorillaTagger.field("offlineVRRig").value;
    if (LocalRig == null || LocalRig.handle.isNull()) {
        try { LocalRig = GorillaTagger.field("myVRRig").value; } catch (_) {}
    }
    const GTPlayer = GTPlayerClass.field("_instance").value;

    const UberShader = Shader.method("Find").invoke(Il2Cpp.string("GorillaTag/UberShader"));
    const TextShader = Shader.method("Find").invoke(Il2Cpp.string("GUI/Text Shader"));
    const GorillaSurfaceOverride = AssemblyCSharp.class("GorillaSurfaceOverride");

    const zeroVector = Vector3.field("zeroVector").value;
    const oneVector = Vector3.field("oneVector").value;
    const identityQuaternion = Quaternion.field("identityQuaternion").value;

    const leftHandTransform = GorillaTagger.field("leftHandTransform").value;
    const rightHandTransform = GorillaTagger.field("rightHandTransform").value;
    const headCollider = GorillaTagger.field("headCollider").value;
    const bodyCollider = GorillaTagger.field("bodyCollider").value;

    let punchLastLeft: any[] = [];
    let punchLastRight: any[] = [];

    let righthand = false;

    // ── Text infrastructure ─────────────────────────────────────────────────
    // Why the menu renders as bare cubes with no labels: a uGUI Text whose
    // font is null builds zero glyph meshes. It does not throw, so renderMenu
    // completes and every cube is created, but not one character is drawn.
    // Gorilla Tag strips its legacy built-in font resources, so
    // Resources.GetBuiltinResource("Arial.ttf") and every replacement for it
    // come back null on a retail build.
    //
    // The game draws all of its own UI with TextMeshPro, so a TMP font asset
    // with a baked atlas is always loaded by the time a menu can open. That is
    // the primary source here; legacy Font objects are only a fallback.
    const BUILTIN_FONT_NAMES = ["Arial.ttf", "LegacyRuntime.ttf", "LiberationSans-Regular.ttf", "LiberationSans.ttf"];
    const PREFERRED_OS_FONTS = ["Roboto-Regular", "Roboto", "NotoSans-Regular", "Noto Sans", "DroidSans", "Droid Sans", "sans-serif", "Arial"];

    // TextAlignmentOptions.Center: Horizontal.Center (2) | Vertical.Middle (512)
    const TMP_ALIGN_CENTER = 514;

    let legacyFont: any = null;
    let tmpFontAsset: any = null;

    function objectAlive(obj: any): boolean {
        try { return obj != null && obj.handle != null && !obj.handle.isNull(); }
        catch (_) { return false; }
    }

    function findTMPFontAsset(): any {
        // 1. TMP's own configured default. Every TMP label the game draws uses
        //    this when no font is assigned, so it must be loaded and baked.
        if (TMP_Settings != null) {
            try {
                const settings = TMP_Settings.method("get_defaultFontAsset").invoke();
                if (objectAlive(settings)) return settings;
            } catch (_) {}
        }

        // 2. Any TMP font asset already loaded, preferring one with a live atlas.
        if (TMP_FontAsset != null) {
            try {
                const assets = Resources.method("FindObjectsOfTypeAll", 1).inflate(TMP_FontAsset).invoke();
                let fallback: any = null;
                for (let i = 0; i < assets.length; i++) {
                    const asset = assets.get(i);
                    if (!objectAlive(asset)) continue;
                    try {
                        const atlas = asset.method("get_atlasTexture").invoke();
                        if (objectAlive(atlas)) return asset;
                    } catch (_) {}
                    if (fallback == null) fallback = asset;
                }
                if (objectAlive(fallback)) return fallback;
            } catch (_) {}
        }

        // 3. Borrow the font off a TextMeshPro the game is already drawing.
        if (TMP_Text != null) {
            try {
                const texts = Object.method("FindObjectsOfType").inflate(TMP_Text).invoke();
                for (let i = 0; i < texts.length; i++) {
                    const text = texts.get(i);
                    if (!objectAlive(text)) continue;
                    try {
                        const font = text.method("get_font").invoke();
                        if (objectAlive(font)) return font;
                    } catch (_) {}
                }
            } catch (_) {}
        }
        return null;
    }

    function findLegacyFont(): any {
        for (const name of BUILTIN_FONT_NAMES) {
            try {
                const font = Resources.method("GetBuiltinResource", 1).inflate(Font).invoke(Il2Cpp.string(name));
                if (objectAlive(font)) return font;
            } catch (_) {}
        }
        try {
            const fonts = Resources.method("FindObjectsOfTypeAll", 1).inflate(Font).invoke();
            for (let i = 0; i < fonts.length; i++) {
                const font = fonts.get(i);
                if (objectAlive(font)) return font;
            }
        } catch (_) {}

        // Android always has system fonts even when Unity's built-ins are gone.
        const installed: string[] = [];
        try {
            const names = Font.method("GetOSInstalledFontNames").invoke();
            for (let i = 0; i < names.length; i++) {
                const name = names.get(i);
                if (name != null) installed.push(name.toString());
            }
        } catch (_) {}

        const preferred: string[] = [];
        for (const wanted of PREFERRED_OS_FONTS) {
            const match = installed.find(real => real.toLowerCase().indexOf(wanted.toLowerCase()) !== -1);
            if (match) preferred.push(match);
        }
        for (const name of preferred.concat(installed).concat(PREFERRED_OS_FONTS)) {
            try {
                const font = Font.method("CreateDynamicFontFromOSFont", 2).invoke(Il2Cpp.string(name), 64);
                if (objectAlive(font)) return font;
            } catch (_) {}
        }
        return null;
    }

    // Resolution stays lazy: assets may not be loaded when the script is
    // injected, but they are by the time the menu opens.
    function ensureFonts(): void {
        if (!objectAlive(tmpFontAsset)) tmpFontAsset = findTMPFontAsset();
        if (!objectAlive(legacyFont)) legacyFont = findLegacyFont();
    }

    // One console line on the first label, naming the font that actually got
    // used. Cheap, and it turns "no text on screen" into a diagnosable report.
    let fontReported = false;
    function reportFontOnce(font: any, kind: string): void {
        if (fontReported) return;
        fontReported = true;
        try {
            const name = font.method("get_name").invoke();
            console.log(`[lilbobs] menu labels using ${kind} font: ${name != null ? name.toString() : "unnamed"}`);
        } catch (_) {
            console.log(`[lilbobs] menu labels using ${kind} font`);
        }
    }

    // ── Menu geometry ───────────────────────────────────────────────────────
    // Labels belong just above the button cubes they name: the cube centre is
    // at x 0.105 and its front face reaches ~0.1095, so the label plane at
    // 0.11 floats half a millimetre off the face the player touches.
    //
    // Offsetting the label further forward to dodge the cube is the wrong fix.
    // That offset points at the viewer, so perspective makes the text render
    // larger than its button and slide sideways off it. Visibility is handled
    // in forceLabelVisible() by making the text ignore the depth buffer
    // instead, which is what the original uGUI shader did implicitly.
    const LABEL_X = 0.11;

    // A button face is 0.9 long and 0.08 thick. The label rect is turned
    // Euler(180, 90, 90), which maps its own x onto the button's length and
    // its own y onto the button's thickness, so these are the same axes the
    // old [1, 0.1] was measured in: slightly over the face in both, which is
    // why long names ran past the ends of their button. Just inside instead.
    const LABEL_SIZE: [number, number] = [0.86, 0.072];

    // UnityEngine.Rendering.CompareFunction.Always. A label shares its plane
    // with the cube it names, so with a normal depth test the cube wins and the
    // text disappears inside it. The original menu never hit this because the
    // uGUI text shader does not write or test depth; TMP does. Setting _ZTest
    // reproduces the old behaviour without moving the label off the panel.
    const ZTEST_ALWAYS = 8;

    // A TMP label shares its font asset's material with every other label, so
    // the override has to go on the per-object instance. TMP's fontMaterial
    // getter creates that instance on first access; fontSharedMaterial is the
    // shared one and must not be touched, or the game's own UI would inherit
    // the change too.
    function forceLabelVisible(graphic: any): void {
        try {
            const material = graphic.method("get_fontMaterial").invoke();
            if (!objectAlive(material)) return;

            // Always pass the depth test, and never write depth, so a label
            // draws over the panel it is printed on instead of being buried in
            // it.
            try { material.method("SetInt").invoke(Il2Cpp.string("_ZTest"), ZTEST_ALWAYS); } catch (_) {}
            try { material.method("SetInt").invoke(Il2Cpp.string("_ZWrite"), 0); } catch (_) {}
        } catch (_) {
            // uGUI Text path: no font material; its shader already ignores depth.
        }
    }

    function vec3(x: number, y: number, z: number): any {
        try {
            return Vector3.method(".ctor", 3).invoke(x, y, z);
        } catch (_) {
            let value = zeroVector;
            if (x !== 0) value = Vector3.method("op_Addition", 2).invoke(value, Vector3.method("op_Multiply", 2).invoke(Vector3.field("rightVector").value, x));
            if (y !== 0) value = Vector3.method("op_Addition", 2).invoke(value, Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, y));
            if (z !== 0) value = Vector3.method("op_Addition", 2).invoke(value, Vector3.method("op_Multiply", 2).invoke(Vector3.field("forwardVector").value, z));
            return value;
        }
    }

    function vec2(x: number, y: number): any {
        try {
            return Vector2.method(".ctor", 2).invoke(x, y);
        } catch (_) {
            return Vector2.field("zeroVector").value;
        }
    }

    function color4(r: number, g: number, b: number, a: number): any {
        try {
            return Color.method(".ctor", 4).invoke(r, g, b, a);
        } catch (_) {
            return null;
        }
    }

    function getVRRigs() {
        // GorillaParent.vrrigs is the live list used by the rest of the menu.
        try {
            const list = GorillaParent.field("vrrigs").value;
            if (list != null && !list.handle.isNull()) return list;
        } catch (_) {}

        try {
            const vrrigsProp = GorillaParentClass.method("get_vrrigs");
            if (vrrigsProp) return vrrigsProp.invoke(GorillaParent);
        } catch (_) {}

        try {
            const vrrigsField = GorillaParentClass.field("VRRigs");
            if (vrrigsField) return vrrigsField.value;
        } catch (_) {}

        try {
            return Object.method("FindObjectsOfType").inflate(VRRig).invoke();
        } catch (_) {}

        return null;
    }

    function getVRRigCount(vrrigs: any) {
        if (vrrigs == null) return 0;
        try {
            if (typeof vrrigs.length === "number") return vrrigs.length;
        } catch (_) {}
        try {
            if (vrrigs.method) return vrrigs.method("get_Count").invoke();
        } catch (_) {}
        return 0;
    }

    function getVRRigAt(vrrigs: any, index: number) {
        if (vrrigs == null) return null;
        try {
            if (vrrigs.method) return vrrigs.method("get_Item").invoke(index);
        } catch (_) {}
        try {
            if (typeof vrrigs.get === "function") return vrrigs.get(index);
        } catch (_) {}
        try {
            return vrrigs[index];
        } catch (_) {}
        return null;
    }

    function getTagTargets() {
        const targets: any[] = [];
        const vrrigs = getVRRigs();
        if (!vrrigs) return targets;

        const total = getVRRigCount(vrrigs);
        for (let i = 0; i < total; i++) {
            try {
                const rig = getVRRigAt(vrrigs, i);
                if (!rig || rig.handle.isNull()) continue;
                if (playerIsLocal(rig)) continue;
                const creator = rig.method("get_Creator").invoke();
                if (!creator || creator.handle.isNull()) continue;
                targets.push({ rig: rig, creator: creator });
            } catch (_) {}
        }
        return targets;
    }

    function Destroy(object: any) {
        if (object != null && object != undefined && !object.handle.isNull()) {
            Object.method("Destroy", 1).invoke(object);
        }
    }

    function getComponent(obj: any, type: any) {
        if (obj == null || obj == undefined || obj.handle.isNull()) return null;
        return obj.method("GetComponent", 1).inflate(type).invoke();
    }

    function getComponentInParent(obj: any, type: any) {
        if (obj == null || obj == undefined || obj.handle.isNull()) return null;
        return obj.method("GetComponentInParent", 0).inflate(type).invoke();
    }

    function addComponent(obj: any, type: any) {
        if (obj == null || obj == undefined || obj.handle.isNull()) return null;
        return obj.method("AddComponent", 1).inflate(type).invoke();
    }

    function getTransform(obj: any) {
        if (obj == null || obj == undefined || obj.handle.isNull()) return null;
        return obj.method("get_transform").invoke();
    }

    function getObject(obj: string) {
        return GameObject.method("Find", 1).invoke(Il2Cpp.string(obj));
    }

    function playerIsLocal(player: any) {
        if (player == null || player == undefined || player.handle.isNull()) return false;
        return player.method("get_isLocal").invoke();
    }

    function setPlayerName(name: string) {
        GorillaComputer.field("currentName").value = Il2Cpp.string(name);
        GorillaComputer.field("savedName").value = Il2Cpp.string(name);
        PlayerPrefs.method("SetString").invoke(Il2Cpp.string("playerName"), Il2Cpp.string(name));
        PlayerPrefs.method("Save").invoke();
        PhotonNetwork.method("get_LocalPlayer").invoke().method("set_NickName").invoke(Il2Cpp.string(name));
    }

    function setPlayerColor(color: number[]) {
        PlayerPrefs.method("SetFloat").invoke(Il2Cpp.string("redValue"), color[0]);
        PlayerPrefs.method("SetFloat").invoke(Il2Cpp.string("greenValue"), color[1]);
        PlayerPrefs.method("SetFloat").invoke(Il2Cpp.string("blueValue"), color[2]);
        PlayerPrefs.method("Save").invoke();
        GorillaTagger.method("UpdateColor").invoke(color[0], color[1], color[2]);
        const objectArray = Il2Cpp.array(SystemObject, [
            Il2Cpp.reference(color[0], Il2Cpp.Type.Enum.FLOAT),
            Il2Cpp.reference(color[1], Il2Cpp.Type.Enum.FLOAT),
            Il2Cpp.reference(color[2], Il2Cpp.Type.Enum.FLOAT)
        ]);
        const method = GorillaTagger.method("get_myVRRig").invoke().method("SendRPC", 3).overload(
            "System.String",
            "Photon.Pun.RpcTarget",
            "System.Object[]");
        method.invoke(Il2Cpp.string("RPC_InitializeNoobMaterial"), 0, objectArray);
    }

    function world2Player(position: any) {
        position = Vector3.method("op_Subtraction", 2).invoke(position, getTransform(bodyCollider).method("get_position").invoke());
        position = Vector3.method("op_Addition", 2).invoke(position, getTransform(GorillaTagger).method("get_position").invoke());
        return position;
    }

    function teleportPlayer(position: any) {
        GTPlayer.method("TeleportTo", 3).invoke(world2Player(position), getTransform(GTPlayer).method("get_rotation").invoke(), false);
    }

    function sendAllOutgoing() {
        MonkeAgentInst.field("rpcErrorMax").value = Number.MAX_SAFE_INTEGER;
        MonkeAgentInst.field("rpcCallLimit").value = Number.MAX_SAFE_INTEGER;
        MonkeAgentInst.field("logErrorMax").value = Number.MAX_SAFE_INTEGER;
        PhotonNetwork.method("set_MaxResendsBeforeDisconnect").invoke(Number.MAX_SAFE_INTEGER);
        PhotonNetwork.method("set_QuickResends").invoke(Number.MAX_SAFE_INTEGER);
        PhotonNetwork.method("SendAllOutgoingCommands").invoke();
    }

    function serialize() {
        PhotonNetwork.method("RunViewUpdate").invoke();
    }

    function sendGameModeRPC(rpcName: string, args: any[]): boolean {
        try {
            const gameModeObject = GameObject.method("Find", 1).invoke(
                Il2Cpp.string("Player Objects/RigCache/Network Parent/GameMode(Clone)")
            );
            if (!gameModeObject || gameModeObject.handle.isNull()) return false;

            const photonView = getComponent(gameModeObject, PhotonView);
            if (!photonView || photonView.handle.isNull()) return false;

            const rpcMethod = photonView.method("RPC", 4).overload(
                "System.String",
                "Photon.Pun.RpcTarget",
                "System.Object[]"
            );
            rpcMethod.invoke(Il2Cpp.string(rpcName), 2, Il2Cpp.array(SystemObject, args));
            return true;
        } catch (_) {
            return false;
        }
    }

    function reportTagOnRig(targetRig: any): boolean {
        if (!targetRig || targetRig.handle.isNull()) return false;

        let creator: any = null;
        let actorNumber: any = null;
        try {
            creator = targetRig.method("get_Creator").invoke();
            if (!creator || creator.handle.isNull()) return false;
            actorNumber = creator.method("get_ActorNumber").invoke();
        } catch (_) {
            return false;
        }

        const wasEnabled = (() => {
            try { return LocalRig.method("get_enabled").invoke(); }
            catch (_) { return true; }
        })();

        try {
            LocalRig.method("set_enabled").invoke(false);

            const targetPosition = getTransform(targetRig).method("get_position").invoke();
            const offset = vec3(0, -0.25, 0);
            const localPosition = Vector3.method("op_Addition", 2).invoke(targetPosition, offset);

            getTransform(LocalRig).method("set_position").invoke(localPosition);
            try {
                getTransform(LocalRig).method("set_rotation").invoke(
                    getTransform(targetRig).method("get_rotation").invoke()
                );
            } catch (_) {}

            // The master resolves both rigs and checks the 6 m range. The
            // moved rig must be serialized and sent before the tag RPC.
            serialize();
            sendAllOutgoing();

            let reported = false;
            try {
                const netPlayer = NetworkSystem.method("GetPlayer", 1).invoke(actorNumber);
                if (netPlayer && !netPlayer.handle.isNull()) {
                    GameMode.method("ReportTag", 1).invoke(netPlayer);
                    reported = true;
                }
            } catch (_) {}

            if (!reported) {
                reported = sendGameModeRPC("RPC_ReportTag", [actorNumber]);
            }

            sendAllOutgoing();
            serialize();
            return reported;
        } catch (_) {
            return false;
        } finally {
            try { LocalRig.method("set_enabled").invoke(wasEnabled); } catch (_) {}
            try {
                serialize();
                sendAllOutgoing();
            } catch (_) {}
        }
    }

    function enableNoclip() {
        try {
            originalColliderStates.clear();
            const colliders = Object.method("FindObjectsOfType").inflate(Collider).invoke();
            for (let i = 0; i < colliders.length; i++) {
                const collider = colliders.get(i);
                if (collider && !collider.handle.isNull()) {
                    const key = collider.handle.toString();
                    originalColliderStates.set(key, collider.method("get_enabled").invoke());
                    collider.method("set_enabled").invoke(false);
                }
            }
            if (rigidbody && !rigidbody.handle.isNull()) {
                rigidbody.method("set_detectCollisions").invoke(false);
            }
            noclipEnabled = true;
        } catch (error) {
            console.error("Error enabling noclip:", error);
        }
    }

    function disableNoclip() {
        try {
            const colliders = Object.method("FindObjectsOfType").inflate(Collider).invoke();
            for (let i = 0; i < colliders.length; i++) {
                const collider = colliders.get(i);
                if (collider && !collider.handle.isNull()) {
                    const key = collider.handle.toString();
                    if (originalColliderStates.has(key)) {
                        collider.method("set_enabled").invoke(originalColliderStates.get(key));
                    }
                }
            }
            if (rigidbody && !rigidbody.handle.isNull()) {
                rigidbody.method("set_detectCollisions").invoke(true);
            }
            originalColliderStates.clear();
            noclipEnabled = false;
        } catch (error) {
            console.error("Error disabling noclip:", error);
        }
    }

    function createObject(
        pos = zeroVector,
        rot = identityQuaternion,
        scale: any = oneVector,
        primitiveType = 3,
        colorArr: [number, number, number, number] = [1, 1, 1, 1],
        parent: any = null
    ) {
        const obj = GameObject.method("CreatePrimitive").invoke(primitiveType);
        const renderer = getComponent(obj, Renderer);
        if (colorArr[3] == 0) {
            renderer.method("set_enabled").invoke(false);
        } else {
            const material = renderer.method("get_material").invoke();
            material.method("set_shader").invoke(UberShader);
            material.method("set_color").invoke(colorArr);
        }
        const transform = getTransform(obj);
        if (parent != null && !parent.handle.isNull()) {
            transform.method("SetParent", 2).invoke(parent, false);
        }
        const scaleVec = Array.isArray(scale) ? vec3(scale[0], scale[1], scale[2]) : scale;
        transform.method("set_position").invoke(pos);
        transform.method("set_rotation").invoke(rot);
        transform.method("set_localScale").invoke(scaleVec);
        return obj;
    }

    // `pos` still carries the caller's y/z from the original layout; the x
    // component is replaced with LABEL_X so every label keeps its original
    // placement relative to the cube it labels.
    function renderMenuText(
        canvasObject: any,
        text = "",
        color: any = color4(1, 1, 1, 1),
        pos: any = zeroVector,
        size: any = LABEL_SIZE
    ) {
        ensureFonts();

        const labelY = Array.isArray(pos) ? pos[1] : 0;
        const labelZ = Array.isArray(pos) ? pos[2] : 0;
        const sizeVec = Array.isArray(size) ? vec2(size[0], size[1]) : size;

        // Each attempt builds its own carrier because a rejected attempt is
        // destroyed, and Unity defers that destruction to the end of frame.
        const buildCarrier = () => {
            const carrier = createObject(zeroVector, identityQuaternion, oneVector, 3, [0, 0, 0, 0] as [number, number, number, number], getTransform(canvasObject));
            Destroy(getComponent(carrier, BoxCollider));
            return carrier;
        };

        // Placement uses the world setters, exactly like the button cubes:
        // createObject places its objects with set_position/set_rotation in
        // world space while the menu still sits at the origin, and only the
        // menu's large non-uniform localScale [0.1, 0.3, 0.3825] turns those
        // coordinates into panel layout afterwards. A set_localPosition in
        // canvas units is a pre-scale coordinate, so the offsets meant to
        // spread labels across the panel land a fraction of the distance and
        // every label bunched into the middle of the menu. World coordinates
        // are the same numbers the buttons were given, so each label lands
        // square on the cube it names.
        const place = (graphic: any) => {
            const rectTransform = getComponent(graphic, RectTransform);

            // Anchors and pivot are pinned to the centre before anything is
            // sized or positioned. The glyphs are drawn centred inside the
            // rect, and the rect grows from its pivot: with a corner pivot a
            // [0.86, 0.072] rect extends half a width right and half a height
            // up from the transform origin, which is the up-and-right float
            // off the buttons an earlier build showed. With the pivot centred
            // the transform position IS the middle of the label.
            const centre = vec2(0.5, 0.5);
            rectTransform.method("set_anchorMin").invoke(centre);
            rectTransform.method("set_anchorMax").invoke(centre);
            rectTransform.method("set_pivot").invoke(centre);

            rectTransform.method("set_sizeDelta").invoke(sizeVec);
            rectTransform.method("set_localScale").invoke(oneVector);

            // World position: same call, same coordinate system as the button
            // cubes, with LABEL_X lifting the label just off the button face.
            rectTransform.method("set_position").invoke(vec3(LABEL_X, labelY, labelZ));

            // World rotation, the orientation this menu's labels have always
            // used; the menu is still unrotated at build time, and recenter
            // carries children with it afterwards.
            rectTransform.method("set_rotation").invoke(
                Quaternion.method("Euler").invoke(180.0, 90.0, 90.0)
            );
        };

        // Preferred path: TextMeshPro. Even with no explicit font it falls back
        // to TMP_Settings' configured default, which the game must have for its
        // own UI to draw at all.
        //
        // The UGUI variant is tried first: it draws through a CanvasRenderer and
        // so is unaffected by the carrier's MeshRenderer, which createObject
        // disables for alpha-0 objects. The 3D variant draws through that very
        // MeshRenderer, so it is only usable once the renderer is re-enabled.
        for (const tmpType of [TextMeshProUGUI, TextMeshPro]) {
            if (tmpType == null || tmpType == undefined) continue;
            const carrier = buildCarrier();
            try {
                const label = addComponent(carrier, tmpType);
                if (!objectAlive(label)) {
                    Destroy(carrier);
                    continue;
                }

                // TMP_Text (3D) renders with the GameObject's own MeshRenderer.
                const carrierRenderer = getComponent(carrier, Renderer);
                if (objectAlive(carrierRenderer)) {
                    try { carrierRenderer.method("set_enabled").invoke(true); } catch (_) {}
                }

                if (objectAlive(tmpFontAsset)) label.method("set_font").invoke(tmpFontAsset);
                label.method("set_text").invoke(Il2Cpp.string(text));
                label.method("set_color").invoke(color);
                label.method("set_alignment").invoke(TMP_ALIGN_CENTER);
                try { label.method("set_enableWordWrapping").invoke(false); } catch (_) {
                    try { label.method("set_textWrapping").invoke(0); } catch (_) {}
                }
                try { label.method("set_raycastTarget").invoke(false); } catch (_) {}
                // Auto-sizing makes the exact font size irrelevant: the glyphs
                // always fit the 1 x 0.1 rect they are given.
                label.method("set_enableAutoSizing").invoke(true);
                label.method("set_fontSizeMin").invoke(0.05);
                label.method("set_fontSizeMax").invoke(40);

                place(label);
                try { label.method("ForceMeshUpdate").invoke(); } catch (_) {}

                const appliedFont = label.method("get_font").invoke();
                if (!objectAlive(appliedFont)) {
                    Destroy(carrier);
                    continue;
                }
                // The label shares its plane with the button cube it names, so
                // the depth test is disabled on its material rather than moving
                // the label forward off the panel.
                forceLabelVisible(label);
                reportFontOnce(appliedFont, "TMP");
                return;
            } catch (error) {
                Destroy(carrier);
                console.error("TMP label failed:", error);
            }
        }

        // Fallback: legacy uGUI Text, only usable when a real Font resolved.
        if (objectAlive(legacyFont)) {
            const carrier = buildCarrier();
            try {
                const label = addComponent(carrier, Text);
                label.method("set_font").invoke(legacyFont);
                label.method("set_text").invoke(Il2Cpp.string(text));
                label.method("set_color").invoke(color);
                label.method("set_fontSize").invoke(1);
                label.method("set_fontStyle").invoke(2);
                label.method("set_alignment").invoke(4);
                label.method("set_resizeTextForBestFit").invoke(true);
                label.method("set_resizeTextMinSize").invoke(0);
                label.method("set_resizeTextMaxSize").invoke(500);
                try { label.method("set_raycastTarget").invoke(false); } catch (_) {}

                place(label);
                reportFontOnce(legacyFont, "legacy");
                return;
            } catch (error) {
                Destroy(carrier);
                console.error("uGUI label failed:", error);
            }
        }

        console.error("No usable font on this build; label skipped:", text);
    }

    function sendNotification(NotificationText: string, requiresReload = true, clearTime = 5) {
        const isOld = (currentNotification == NotificationText);
        notifactionResetTime = time + clearTime;
        currentNotification = NotificationText;
        if (requiresReload && !isOld) reloadMenu();
    }

    function reloadMenu() {
        if (menu != null) {
            Object.method("Destroy", 1).invoke(menu);
            menu = null;
        }
    }

    function updateButtonColor(button: any, buttonData: any) {
        try {
            const renderer = getComponent(button, Renderer);
            if (!renderer) return;
            const material = renderer.method("get_material").invoke();
            material.method("set_color").invoke(buttonData.enabled ? buttonPressedColor : buttonColor);
        } catch (error) {
            console.error("Error in updateButtonColor:", error);
        }
    }

    function playButtonSound() {
        try {
            LocalRig.method("PlayHandTapLocal").invoke(buttonSound, false, 0.3);
            if (righthand) {
                GorillaTagger.method("StartVibration").invoke(true, 0.5, 0.075);
            } else {
                GorillaTagger.method("StartVibration").invoke(false, 0.5, 0.075);
            }
        } catch (error) {
            console.error("Error in playButtonSound:", error);
        }
    }

    function toggleColliders(enabled: boolean) {
        try {
            const meshColliders = Object.method("FindObjectsOfType").inflate(MeshCollider).invoke();
            for (let i = 0; i < meshColliders.length; i++) {
                const collider = meshColliders.get(i);
                if (collider && !collider.handle.isNull()) {
                    collider.method("set_enabled").invoke(enabled);
                }
            }
        } catch (error) {
            console.error("Error in toggleColliders:", error);
        }
    }

    function rbZeroVelocity() {
        rigidbody.method("set_linearVelocity").invoke(zeroVector);
    }

    interface ButtonInfoConfig {
        buttonText: string;
        method?: () => void;
        enableMethod?: () => void;
        disableMethod?: () => void;
        isTogglable?: boolean;
        toolTip?: string;
        enabled?: boolean;
    }

    class ButtonInfo {
        buttonText: string;
        method?: () => void;
        enableMethod?: () => void;
        disableMethod?: () => void;
        isTogglable: boolean;
        toolTip?: string;
        enabled: boolean;

        constructor(config: ButtonInfoConfig) {
            this.buttonText = config.buttonText;
            this.method = config.method;
            this.enableMethod = config.enableMethod;
            this.disableMethod = config.disableMethod;
            this.isTogglable = config.isTogglable ?? true;
            this.toolTip = config.toolTip ?? undefined;
            this.enabled = config.enabled ?? false;
        }
    }

    let currentCategory = 0;
    let currentPage = 0;

    const buttons: ButtonInfo[][] = [
        [ // Main [0]
            new ButtonInfo({ buttonText: "Settings", method: () => { currentCategory = 2; currentPage = 0; }, isTogglable: false, toolTip: "Opens the settings category." }),
            new ButtonInfo({ buttonText: "Favorite Mods", method: () => { currentCategory = 11; currentPage = 0; }, isTogglable: false, toolTip: "Opens your favorite mods." }),
            new ButtonInfo({ buttonText: "Enabled Mods", method: () => { currentCategory = 12; currentPage = 0; loadEnabled(); }, isTogglable: false, toolTip: "Opens your enabled mods." }),
            new ButtonInfo({ buttonText: "Movement Mods", method: () => { currentCategory = 3; currentPage = 0; }, isTogglable: false, toolTip: "Opens the movement category." }),
            new ButtonInfo({ buttonText: "Fun Mods", method: () => { currentCategory = 4; currentPage = 0; }, isTogglable: false, toolTip: "Opens the fun category." }),
            new ButtonInfo({ buttonText: "Advantage Mods", method: () => { currentCategory = 5; currentPage = 0; }, isTogglable: false, toolTip: "Opens the advantage category." }),
            new ButtonInfo({ buttonText: "Rig Mods", method: () => { currentCategory = 6; currentPage = 0; }, isTogglable: false, toolTip: "Opens the rig category." }),
            new ButtonInfo({ buttonText: "Visual Mods", method: () => { currentCategory = 8; currentPage = 0; }, isTogglable: false, toolTip: "Opens the visual category." }),
            new ButtonInfo({ buttonText: "Overpowered Mods", method: () => { currentCategory = 9; currentPage = 0; }, isTogglable: false, toolTip: "Opens the op category." }),
            new ButtonInfo({ buttonText: "Safety Mods", method: () => { currentCategory = 10; currentPage = 0; }, isTogglable: false, toolTip: "Opens the safety category." }),
            new ButtonInfo({ buttonText: "Game Modes", method: () => { currentCategory = 13; currentPage = 0; }, isTogglable: false, toolTip: "Opens the game mode switcher." }),
            new ButtonInfo({ buttonText: "MonkeBlocks", method: () => { currentCategory = 14; currentPage = 0; }, isTogglable: false, toolTip: "Opens the MonkeBlocks tools." }),
            new ButtonInfo({ buttonText: "GhostReactor", method: () => { currentCategory = 15; currentPage = 0; }, isTogglable: false, toolTip: "Opens the GhostReactor tools." }),
            new ButtonInfo({ buttonText: "Spawners", method: () => { currentCategory = 16; currentPage = 0; }, isTogglable: false, toolTip: "Opens the object spawner tools." }),
            new ButtonInfo({ buttonText: "Soundboard", method: () => { currentCategory = 17; currentPage = 0; }, isTogglable: false, toolTip: "Opens the soundboard." })
        ],

        [ // Hidden [1]
            new ButtonInfo({ buttonText: "Disconnect", method: () => NetworkSystem.method("ReturnToSinglePlayer").invoke(), isTogglable: false, toolTip: "Disconnects you from the room." }),
            new ButtonInfo({ buttonText: "PreviousPage", method: () => { const lastPage = Math.ceil(buttons[currentCategory].length / 8) - 1; currentPage--; if (currentPage < 0) currentPage = lastPage; }, isTogglable: false }),
            new ButtonInfo({ buttonText: "NextPage", method: () => { const lastPage = Math.ceil(buttons[currentCategory].length / 8) - 1; currentPage++; currentPage %= lastPage + 1; }, isTogglable: false }),
            new ButtonInfo({ buttonText: "GlobalReturn", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." })
        ],

        [ // Settings [2]
            new ButtonInfo({ buttonText: "Exit Settings", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({
                buttonText: "Change Menu Theme",
                method: () => {
                    themeIndex++; themeIndex %= 11;
                    switch (themeIndex) {
                        case 0:  bgColor = [1.0, 0.9, 0.0, 1.0]; textColor = [0.1, 0.1, 0.1, 1.0]; buttonColor = [0.8, 0.7, 0.0, 1.0]; buttonPressedColor = [0.5, 0.4, 0.0, 1.0]; break;
                        case 1:  bgColor = [1.0, 0.0, 0.0, 1.0]; textColor = [1.0, 1.0, 1.0, 1.0]; buttonColor = [0.0, 0.0, 0.0, 1.0]; buttonPressedColor = [1.0, 0.0, 0.0, 1.0]; break;
                        case 2:  bgColor = [0.0, 1.0, 0.0, 1.0]; textColor = [1.0, 1.0, 1.0, 1.0]; buttonColor = [0.0, 0.0, 0.0, 1.0]; buttonPressedColor = [0.0, 1.0, 0.0, 1.0]; break;
                        case 3:  bgColor = [0.0, 0.0, 1.0, 1.0]; textColor = [1.0, 1.0, 1.0, 1.0]; buttonColor = [0.0, 0.0, 0.0, 1.0]; buttonPressedColor = [0.0, 0.0, 1.0, 1.0]; break;
                        case 4:  bgColor = [0.5, 0.0, 0.5, 1.0]; textColor = [1.0, 0.9, 1.0, 1.0]; buttonColor = [0.25, 0.0, 0.25, 1.0]; buttonPressedColor = [0.7, 0.0, 0.7, 1.0]; break;
                        case 5:  bgColor = [0.0, 0.7, 0.7, 1.0]; textColor = [1.0, 0.2, 0.8, 1.0]; buttonColor = [0.0, 0.3, 0.3, 1.0]; buttonPressedColor = [1.0, 0.0, 0.7, 1.0]; break;
                        case 6:  bgColor = [0.9, 0.7, 0.1, 1.0]; textColor = [0.0, 0.0, 0.0, 1.0]; buttonColor = [0.2, 0.2, 0.2, 1.0]; buttonPressedColor = [1.0, 0.84, 0.0, 1.0]; break;
                        case 7:  bgColor = [0.7, 0.9, 1.0, 1.0]; textColor = [0.1, 0.2, 0.4, 1.0]; buttonColor = [0.5, 0.7, 0.9, 1.0]; buttonPressedColor = [0.2, 0.4, 0.8, 1.0]; break;
                        case 8:  bgColor = [0.6, 0.0, 0.0, 1.0]; textColor = [1.0, 0.7, 0.2, 1.0]; buttonColor = [0.2, 0.0, 0.0, 1.0]; buttonPressedColor = [1.0, 0.3, 0.0, 1.0]; break;
                        case 9:  bgColor = [0.05, 0.05, 0.1, 1.0]; textColor = [0.6, 0.8, 1.0, 1.0]; buttonColor = [0.1, 0.1, 0.2, 1.0]; buttonPressedColor = [0.4, 0.6, 1.0, 1.0]; break;
                        case 10: bgColor = [0.125, 0.125, 0.125, 1.0]; textColor = [1.0, 1.0, 0.9, 1.0]; buttonColor = [0.111, 0.111, 0.222, 1.0]; buttonPressedColor = [0.111, 0.111, 0.67, 1.0]; break;
                    }
                    if (boardMaterial != null) boardMaterial.method("set_color").invoke(bgColor);
                },
                isTogglable: false,
                toolTip: "Changes the theme of the menu."
            }),
            new ButtonInfo({ buttonText: "Change Button Sound", method: () => { buttonIndex++; buttonIndex %= 6; switch (buttonIndex) { case 0: buttonSound = 8; break; case 1: buttonSound = 66; break; case 2: buttonSound = 67; break; case 3: buttonSound = 84; break; case 4: buttonSound = 106; break; case 5: buttonSound = 189; break; } }, isTogglable: false, toolTip: "Changes the button sound." }),
            new ButtonInfo({ buttonText: "Change Favorite Color", method: () => { favoriteColor++; favoriteColor %= 4; }, isTogglable: false, toolTip: "Changes the text color of favorite mods." }),
            new ButtonInfo({ buttonText: "Change Menu Scale", method: () => { menuscale += 0.1; if (menuscale > 1.5) menuscale = 0.3; }, isTogglable: false, toolTip: "Changes the menu scale." }),
            new ButtonInfo({ buttonText: "Freeze Player in Menu", enabled: true, method: () => { if (menu != null) { if (closePosition == null) { closePosition = getTransform(rigidbody).method("get_position").invoke(); } else { getTransform(rigidbody).method("set_position").invoke(closePosition); rbZeroVelocity(); } } else { closePosition = null; } }, toolTip: "Freezes your character while in the menu." }),
            new ButtonInfo({ buttonText: "Button Notifications", enabled: true, method: () => buttonNotifications = true, disableMethod: () => buttonNotifications = false, toolTip: "Shows notifications when clicking menu buttons." }),
            new ButtonInfo({ buttonText: "Enabled Recent", method: () => enabledRecent = true, disableMethod: () => enabledRecent = false, toolTip: "Shows recently disabled mods in enabled mods." }),
            new ButtonInfo({ buttonText: "Right Hand", method: () => righthand = true, disableMethod: () => righthand = false, toolTip: "Lets you switch menu hand." }),
            new ButtonInfo({ buttonText: "Lerp Menu", method: () => LerpMenu = true, disableMethod: () => LerpMenu = false, toolTip: "Makes the menu Lerped." }),
            new ButtonInfo({ buttonText: "High Punch Power", enableMethod: () => highPunchPower = true, disableMethod: () => highPunchPower = false, toolTip: "Makes punch mod more powerful." }),
            new ButtonInfo({ buttonText: "Fly Speed+", isTogglable: false, method: () => { flySpeed = Math.min(flySpeed + 5.0, 200.0); sendNotification("Fly Speed: " + flySpeed.toFixed(0), false, 2); }, toolTip: "Increases fly speed by 5 (max 200)." }),
            new ButtonInfo({ buttonText: "Fly Speed-", isTogglable: false, method: () => { flySpeed = Math.max(flySpeed - 5.0, 5.0); sendNotification("Fly Speed: " + flySpeed.toFixed(0), false, 2); }, toolTip: "Decreases fly speed by 5 (min 5)." }),
            new ButtonInfo({
                buttonText: "ESP Collisions",
                enableMethod: () => { for (let line of linePool) { Destroy(line.method("get_gameObject").invoke()); } linePool = []; espCollide = true; },
                disableMethod: () => { for (let line of linePool) { Destroy(line.method("get_gameObject").invoke()); } linePool = []; espCollide = false; },
                toolTip: "Makes ESP have collisions."
            })
        ],

        [ // Movement Mods [3]
            new ButtonInfo({ buttonText: "Exit Movement Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Noclip Toggle", enableMethod: () => { enableNoclip(); sendNotification("Noclip Enabled", false, 2); }, disableMethod: () => { disableNoclip(); sendNotification("Noclip Disabled", false, 2); }, toolTip: "Toggle noclip on/off." }),
            new ButtonInfo({ buttonText: "Noclip Hold", method: () => { if (rightTrigger && !previousNoclipKey) toggleColliders(false); if (!rightTrigger && previousNoclipKey) toggleColliders(true); previousNoclipKey = rightTrigger; }, toolTip: "Hold trigger to noclip." }),
            new ButtonInfo({ buttonText: "Platforms", method: () => { if (leftGrab) { if (leftPlatform == null) { leftPlatform = createObject(leftHandTransform.method("get_position").invoke(), leftHandTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor); } } else { if (leftPlatform != null) { Destroy(leftPlatform); leftPlatform = null; } } if (rightGrab) { if (rightPlatform == null) { rightPlatform = createObject(rightHandTransform.method("get_position").invoke(), rightHandTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor); } } else { if (rightPlatform != null) { Destroy(rightPlatform); rightPlatform = null; } } }, toolTip: "Spawns platforms when pressing grip." }),
            new ButtonInfo({ buttonText: "Trigger Platforms", method: () => { if (leftTrigger) { if (leftPlatform == null) { leftPlatform = createObject(leftHandTransform.method("get_position").invoke(), leftHandTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor); } } else { if (leftPlatform != null) { Destroy(leftPlatform); leftPlatform = null; } } if (rightTrigger) { if (rightPlatform == null) { rightPlatform = createObject(rightHandTransform.method("get_position").invoke(), rightHandTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor); } } else { if (rightPlatform != null) { Destroy(rightPlatform); rightPlatform = null; } } }, toolTip: "Spawns platforms when pressing trigger." }),
            new ButtonInfo({ buttonText: "Frozone", method: () => { if (leftGrab) { if (leftPlatform == null) { leftPlatform = createObject(leftHandTransform.method("get_position").invoke(), leftHandTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor); addComponent(leftPlatform, GorillaSurfaceOverride).field("overrideIndex").value = 61; } } else { if (leftPlatform != null) { Destroy(leftPlatform); leftPlatform = null; } } if (rightGrab) { if (rightPlatform == null) { rightPlatform = createObject(rightHandTransform.method("get_position").invoke(), rightHandTransform.method("get_rotation").invoke(), [0.025, 0.15, 0.2], 3, bgColor); addComponent(rightPlatform, GorillaSurfaceOverride).field("overrideIndex").value = 61; } } else { if (rightPlatform != null) { Destroy(rightPlatform); rightPlatform = null; } } }, toolTip: "Spawns slippy platforms when pressing grip." }),
            new ButtonInfo({ buttonText: "Fly", method: () => { if (rightPrimary) { rbZeroVelocity(); const transform = getTransform(GorillaTagger); let forward = getTransform(headCollider).method("get_forward").invoke(); let position = transform.method("get_position").invoke(); forward = Vector3.method("op_Multiply", 2).invoke(forward, flySpeed * deltaTime); position = Vector3.method("op_Addition", 2).invoke(position, forward); transform.method("set_position").invoke(position); } }, toolTip: "Lets you fly around while holding A." }),
            new ButtonInfo({ buttonText: "Trigger Fly", method: () => { if (rightTrigger) { rbZeroVelocity(); const transform = getTransform(GorillaTagger); let forward = getTransform(headCollider).method("get_forward").invoke(); let position = transform.method("get_position").invoke(); forward = Vector3.method("op_Multiply", 2).invoke(forward, flySpeed * deltaTime); position = Vector3.method("op_Addition", 2).invoke(position, forward); transform.method("set_position").invoke(position); } }, toolTip: "Lets you fly around while holding trigger." }),
            new ButtonInfo({ buttonText: "Hand Fly", method: () => { if (rightPrimary) { rbZeroVelocity(); const transform = getTransform(GorillaTagger); const vrot = Quaternion.method("op_Multiply", 2).invoke(rightHandTransform.method("get_rotation").invoke(), GTPlayer.field("rightHand").field("handRotOffset").value); const vfor = Vector3.field("forwardVector").value; let forward = Quaternion.method("op_Multiply", 2).invoke(vrot, vfor); let position = transform.method("get_position").invoke(); forward = Vector3.method("op_Multiply", 2).invoke(forward, flySpeed * deltaTime); position = Vector3.method("op_Addition", 2).invoke(position, forward); transform.method("set_position").invoke(position); } }, toolTip: "Lets you fly around with your hand while holding A." }),
            new ButtonInfo({ buttonText: "Speed Boost", enableMethod: () => { GTPlayer.field("maxJumpSpeed").value = 18.0; GTPlayer.method("set_jumpMultiplier").invoke(2.8); }, disableMethod: () => { GTPlayer.field("maxJumpSpeed").value = 6.5; GTPlayer.method("set_jumpMultiplier").invoke(1.0); }, toolTip: "Massively increases movement speed and jump power." }),
            new ButtonInfo({ buttonText: "Bhop", method: () => { const vel = rigidbody.method("get_linearVelocity").invoke(); const y = vel.field("y").value; if (y < -0.1 && y > -2.0) { const boostDir = getTransform(headCollider).method("get_forward").invoke(); const boost = Vector3.method("op_Multiply", 2).invoke(boostDir, 4.5); rigidbody.method("set_linearVelocity").invoke(Vector3.method("op_Addition", 2).invoke(vel, boost)); } }, toolTip: "Adds a forward boost when you're about to land." }),
            new ButtonInfo({ buttonText: "Spider Monkey", method: () => { if (leftTrigger && rightTrigger) { const leftHit = GTPlayer.field("lastHitInfoHand").value; if (leftHit != null) { const normal = leftHit.method("get_normal").invoke(); const force = Vector3.method("op_Multiply", 2).invoke(normal, -12.0 * deltaTime); rigidbody.method("AddForce", 2).invoke(force, 2); const antiGrav = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, 9.81); rigidbody.method("AddForce", 2).invoke(antiGrav, 5); } } }, toolTip: "Grip any surface with both triggers and get pulled into it." }),
            new ButtonInfo({ buttonText: "Slow Time", method: () => { const speed = -0.15; let disp = Vector3.method("op_Addition", 2).invoke(rigidbody.method("get_linearVelocity").invoke(), Physics.method("get_gravity").invoke()); disp = Vector3.method("op_Multiply", 2).invoke(disp, Time.method("get_fixedDeltaTime").invoke() * speed); rigidbody.method("MovePosition").invoke(Vector3.method("op_Addition", 2).invoke(rigidbody.method("get_position").invoke(), disp)); }, toolTip: "Slows down physics." }),
            new ButtonInfo({ buttonText: "Quick Time", method: () => { const speed = 0.15; let disp = Vector3.method("op_Addition", 2).invoke(rigidbody.method("get_linearVelocity").invoke(), Physics.method("get_gravity").invoke()); disp = Vector3.method("op_Multiply", 2).invoke(disp, Time.method("get_fixedDeltaTime").invoke() * speed); rigidbody.method("MovePosition").invoke(Vector3.method("op_Addition", 2).invoke(rigidbody.method("get_position").invoke(), disp)); }, toolTip: "Speeds up physics." }),
            new ButtonInfo({ buttonText: "Up And Down", method: () => { if (rightTrigger && rightGrab) rbZeroVelocity(); if (rightTrigger && !rightGrab) rigidbody.method("AddForce").invoke(Vector3.field("upVector").value, 175 * deltaTime); if (!rightTrigger && rightGrab) rigidbody.method("AddForce").invoke(Vector3.field("downVector").value, 175 * deltaTime); }, toolTip: "Go up with trigger, down with grip." }),
            new ButtonInfo({ buttonText: "Size Changer", disableMethod: () => { GTPlayer.field("nativeScale").value = 1; getTransform(LocalRig).method("set_localScale").invoke(oneVector); }, method: () => { if (rightTrigger) { GTPlayer.field("nativeScale").value += 0.01; getTransform(LocalRig).method("set_localScale").invoke(Vector3.method("op_Multiply", 2).invoke(oneVector, GTPlayer.field("nativeScale").value)); } if (leftTrigger) { GTPlayer.field("nativeScale").value -= 0.01; getTransform(LocalRig).method("set_localScale").invoke(Vector3.method("op_Multiply", 2).invoke(oneVector, GTPlayer.field("nativeScale").value)); } }, toolTip: "Changes your size with triggers." }),
            new ButtonInfo({ buttonText: "Checkpoint", disableMethod: () => { if (checkpoint != null) { Destroy(checkpoint); checkpoint = null; } }, method: () => { if (rightGrab && !rightPrimary) { if (checkpoint == null) { checkpoint = createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.2, 0.2, 0.2], 3, bgColor); Destroy(getComponent(checkpoint, BoxCollider)); } else { getTransform(checkpoint).method("set_position").invoke(rightHandTransform.method("get_position").invoke()); } } if (rightPrimary) { if (checkpoint != null) { teleportPlayer(getTransform(checkpoint).method("get_position").invoke()); rbZeroVelocity(); } } }, toolTip: "Place a checkpoint with grip and teleport with A." }),
            new ButtonInfo({ buttonText: "Rewind", disableMethod: () => { rewindCount = 0; rewindIndex = 0; }, method: () => { if (rightTrigger && rewindCount > 0) { rewindIndex = (rewindIndex - 1 + REWIND_BUFFER_SIZE) % REWIND_BUFFER_SIZE; rewindCount--; const pos = rewindBuffer[rewindIndex]; if (pos) { teleportPlayer(pos[0]); leftHandTransform.method("set_position").invoke(pos[1]); rightHandTransform.method("set_position").invoke(pos[2]); leftHandTransform.method("set_rotation").invoke(pos[3]); rightHandTransform.method("set_rotation").invoke(pos[4]); rigidbody.method("set_linearVelocity").invoke(pos[5]); } } else { rewindBuffer[rewindIndex] = [ getTransform(bodyCollider).method("get_position").invoke(), leftHandTransform.method("get_position").invoke(), rightHandTransform.method("get_position").invoke(), leftHandTransform.method("get_rotation").invoke(), rightHandTransform.method("get_rotation").invoke(), rigidbody.method("get_linearVelocity").invoke() ]; rewindIndex = (rewindIndex + 1) % REWIND_BUFFER_SIZE; if (rewindCount < REWIND_BUFFER_SIZE) rewindCount++; } }, toolTip: "Brings you back in time while holding trigger." }),
            new ButtonInfo({ buttonText: "No Tag Freeze", method: () => GTPlayer.field("disableMovement").value = false, toolTip: "Disables tag freeze on your character." }),
            new ButtonInfo({ buttonText: "Low Gravity", method: () => { const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, 6.66); rigidbody.method("AddForce", 2).invoke(force, 5); }, toolTip: "Makes gravity lower on your character." }),
            new ButtonInfo({ buttonText: "Zero Gravity", method: () => { const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, 9.81); rigidbody.method("AddForce", 2).invoke(force, 5); }, toolTip: "Makes gravity zero on your character." }),
            new ButtonInfo({ buttonText: "High Gravity", method: () => { const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("downVector").value, 7.77); rigidbody.method("AddForce", 2).invoke(force, 5); }, toolTip: "Makes gravity higher on your character." }),
            new ButtonInfo({ buttonText: "Weak Wall Walk", method: () => { if (GTPlayer.method("IsHandTouching").invoke(true) || GTPlayer.method("IsHandTouching").invoke(false)) { const ray = GTPlayer.field("lastHitInfoHand").value; walkPos = ray.method("get_point").invoke(); walkNormal = ray.method("get_normal").invoke(); } if (walkPos != zeroVector && rightGrab) { const force = Vector3.method("op_Multiply", 2).invoke(walkNormal, -5); rigidbody.method("AddForce").invoke(force, 5); const zeroForce = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, 9.81); rigidbody.method("AddForce", 2).invoke(zeroForce, 5); } }, toolTip: "Pulls you toward walls while holding grip, weakly." }),
            new ButtonInfo({ buttonText: "Wall Walk", method: () => { if (GTPlayer.method("IsHandTouching").invoke(true) || GTPlayer.method("IsHandTouching").invoke(false)) { const ray = GTPlayer.field("lastHitInfoHand").value; walkPos = ray.method("get_point").invoke(); walkNormal = ray.method("get_normal").invoke(); } if (walkPos != zeroVector && rightGrab) { const force = Vector3.method("op_Multiply", 2).invoke(walkNormal, -9.81); rigidbody.method("AddForce").invoke(force, 5); const zeroForce = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, 9.81); rigidbody.method("AddForce", 2).invoke(zeroForce, 5); } }, toolTip: "Pulls you toward walls while holding grip." }),
            new ButtonInfo({ buttonText: "Teleport Gun", method: () => { if (rightGrab) { const gunData = renderGun(); const ray = gunData.ray; if (rightTrigger && !previousTeleportKey) { if (ray && !ray.handle.isNull()) { teleportPlayer(ray.method("get_point").invoke()); rbZeroVelocity(); sendNotification("Teleported!", false, 1); } } previousTeleportKey = rightTrigger; } }, toolTip: "Teleports you to wherever your hand points." }),
            new ButtonInfo({ buttonText: "Airstrike Gun", method: () => { if (rightGrab) { const gunData = renderGun(); const ray = gunData.ray; if (rightTrigger && !previousTeleportKey) { if (ray && !ray.handle.isNull()) { const hitPoint = ray.method("get_point").invoke(); teleportPlayer(Vector3.method("op_Addition", 2).invoke(vec3(0, 30, 0), hitPoint)); rbZeroVelocity(); } } previousTeleportKey = rightTrigger; } }, toolTip: "Teleports you up high at target location." }),
            new ButtonInfo({ buttonText: "Airstrike Random", method: () => { const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); if (total === 0) return; const playerRig = getVRRigAt(vrrigs, Math.floor(Math.random() * total)); if (playerRig) { teleportPlayer(Vector3.method("op_Addition", 2).invoke(vec3(0, 30, 0), getTransform(playerRig).method("get_position").invoke())); rbZeroVelocity(); } }, isTogglable: false, toolTip: "Teleports you above a random player." }),
            new ButtonInfo({ buttonText: "Teleport To Random", method: () => { const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); if (total === 0) return; const playerRig = getVRRigAt(vrrigs, Math.floor(Math.random() * total)); if (playerRig) { teleportPlayer(getTransform(playerRig).method("get_position").invoke()); rbZeroVelocity(); } }, isTogglable: false, toolTip: "Teleports you to a random player." }),
            new ButtonInfo({ buttonText: "Dash", method: () => { if (rightPrimary && !previousDash) { const forward = getTransform(headCollider).method("get_forward").invoke(); const force = Vector3.method("op_Multiply", 2).invoke(forward, 10.0); rigidbody.method("AddForce", 2).invoke(force, 2); } previousDash = rightPrimary; }, toolTip: "Flings your character forward when pressing A." }),
            new ButtonInfo({ buttonText: "Iron Man", method: () => { if (leftPrimary) { const right = leftHandTransform.method("get_right").invoke(); const force = Vector3.method("op_Multiply", 2).invoke(right, -15.0 * deltaTime); rigidbody.method("AddForce", 2).invoke(force, 2); } if (rightPrimary) { const right = rightHandTransform.method("get_right").invoke(); const force = Vector3.method("op_Multiply", 2).invoke(right, 15.0 * deltaTime); rigidbody.method("AddForce", 2).invoke(force, 2); } }, toolTip: "Turns you into iron man. Use A and X to fly." }),
            new ButtonInfo({ buttonText: "Legit Long Arms", method: () => { getTransform(GorillaTagger).method("set_localScale").invoke(vec3(1.08, 1.08, 1.08)); }, disableMethod: () => { getTransform(GorillaTagger).method("set_localScale").invoke(oneVector); }, toolTip: "Gives you slightly longer arms." }),
            new ButtonInfo({ buttonText: "Long Arms", method: () => { getTransform(GorillaTagger).method("set_localScale").invoke(vec3(1.25, 1.25, 1.25)); }, disableMethod: () => { getTransform(GorillaTagger).method("set_localScale").invoke(oneVector); }, toolTip: "Gives you longer arms." }),
            new ButtonInfo({ buttonText: "Speed Boost Lite", method: () => { GTPlayer.field("maxJumpSpeed").value = 9.0; GTPlayer.method("set_jumpMultiplier").invoke(1.5); }, toolTip: "Gives you a smaller speed boost." }),
            new ButtonInfo({ buttonText: "Slide Control", enableMethod: () => { oldSlide = GTPlayer.field("slideControl").value; GTPlayer.field("slideControl").value = 1; }, disableMethod: () => GTPlayer.field("slideControl").value = oldSlide, toolTip: "Lets you control yourself on ice perfectly." })
        ],

        [ // Fun Mods [4]
            new ButtonInfo({ buttonText: "Exit Fun Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Spawn Hoverboard", method: () => { GTPlayer.method("SetHoverAllowed").invoke(true, true); FreeHoverboardManager.method("SendDropBoardRPC").invoke(rightHandTransform.method("get_position").invoke(), identityQuaternion, zeroVector, zeroVector, bgColor); }, isTogglable: false, toolTip: "Spawns you in a hoverboard." }),
            new ButtonInfo({ buttonText: "Become Goldentrophy", method: () => { setPlayerName("goldentrophy"); setPlayerColor([1.0, 0.5, 0.0]); }, isTogglable: false, toolTip: "Turns you into goldentrophy." }),
            new ButtonInfo({ buttonText: "Water Splash Hands", method: () => { if (leftGrab && time > splashDelay) { splashDelay = time + 0.1; const objectArray = Il2Cpp.array(SystemObject, [leftHandTransform.method("get_position").invoke(), leftHandTransform.method("get_rotation").invoke(), 1.0, 0.5, true, false]); const method = GorillaTagger.method("get_myVRRig").invoke().method("SendRPC", 3).overload("System.String", "Photon.Pun.RpcTarget", "System.Object[]"); method.invoke(Il2Cpp.string("RPC_PlaySplashEffect"), 0, objectArray); } if (rightGrab && time > splashDelay) { splashDelay = time + 0.1; const objectArray = Il2Cpp.array(SystemObject, [rightHandTransform.method("get_position").invoke(), rightHandTransform.method("get_rotation").invoke(), 1.0, 0.5, true, false]); const method = GorillaTagger.method("get_myVRRig").invoke().method("SendRPC", 3).overload("System.String", "Photon.Pun.RpcTarget", "System.Object[]"); method.invoke(Il2Cpp.string("RPC_PlaySplashEffect"), 0, objectArray); } }, toolTip: "Splashes water on your hands when pressing your grips." }),
            new ButtonInfo({ buttonText: "Get ID Gun", method: () => { if (rightGrab) { const gunData = renderGun(); const ray = gunData.ray; if (ray && !ray.handle.isNull() && rightTrigger) { const gunTarget = getComponentInParent(ray.method("get_collider").invoke(), VRRig); if (gunTarget && !gunTarget.handle.isNull() && time > idGunDelay) { if (!playerIsLocal(gunTarget)) { idGunDelay = time + 0.5; const id = gunTarget.method("get_Creator").invoke().method("get_UserId").invoke(); sendNotification("ID: " + String(id)); } } } } }, isTogglable: true, toolTip: "Logs the ID of whoever your hand points at." }),
            new ButtonInfo({ buttonText: "Get Platform Gun", method: () => { if (rightGrab) { const gunData = renderGun(); const ray = gunData.ray; if (ray && !ray.handle.isNull() && rightTrigger) { const gunTarget = getComponentInParent(ray.method("get_collider").invoke(), VRRig); if (gunTarget && !gunTarget.handle.isNull() && time > idGunDelay) { if (!playerIsLocal(gunTarget)) { idGunDelay = time + 0.5; const concat = String(gunTarget.field("concatStringOfCosmeticsAllowed").value); const isSteam = (concat.includes("S. FIRST LOGIN") || concat.includes("FIRST LOGIN")) && !concat.includes("LMAKT."); sendNotification(isSteam ? "PLATFORM: Steam" : "PLATFORM: Meta"); } } } } }, isTogglable: true, toolTip: "Logs the platform of whoever your hand points at." }),
            new ButtonInfo({ buttonText: "Punch Mod", method: () => { const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); while (punchLastLeft.length < total) { punchLastLeft.push(zeroVector); punchLastRight.push(zeroVector); } for (let i = 0; i < total; i++) { const vrrig = getVRRigAt(vrrigs, i); if (!vrrig) continue; let they = vrrig.field("rightHandTransform").value.method("get_position").invoke(); const notthem = getTransform(headCollider).method("get_position").invoke(); let distance = Vector3.method("Distance").invoke(they, notthem); if (distance < 0.25 && i < punchLastRight.length) { const vel = Vector3.method("op_Addition", 2).invoke(Vector3.method("op_Multiply", 2).invoke(Vector3.method("Normalize").invoke(Vector3.method("op_Subtraction", 2).invoke(they, punchLastRight[i])), highPunchPower ? 10 : 5), rigidbody.method("get_linearVelocity").invoke()); rigidbody.method("set_linearVelocity").invoke(vel); } punchLastRight[i] = they; they = vrrig.field("leftHandTransform").value.method("get_position").invoke(); distance = Vector3.method("Distance").invoke(they, notthem); if (distance < 0.25 && i < punchLastLeft.length) { const vel = Vector3.method("op_Addition", 2).invoke(Vector3.method("op_Multiply", 2).invoke(Vector3.method("Normalize").invoke(Vector3.method("op_Subtraction", 2).invoke(they, punchLastLeft[i])), highPunchPower ? 10 : 5), rigidbody.method("get_linearVelocity").invoke()); rigidbody.method("set_linearVelocity").invoke(vel); } punchLastLeft[i] = they; } }, toolTip: "Lets people punch you across the map." }),
            new ButtonInfo({ buttonText: "Max Quest Score", method: () => { LocalRig.method("SetQuestScore")?.invoke(999999); }, isTogglable: false, toolTip: "Sets your quest score to max." }),
            new ButtonInfo({ buttonText: "Max Ranked Level", method: () => { LocalRig.method("SetRankedInfo", 4)?.invoke(4000.0, 7, 7, true); }, isTogglable: false, toolTip: "Sets your ranked level to max." })
        ],

        [ // Advantage Mods [5]
            new ButtonInfo({ buttonText: "Exit Advantage Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Hand Noclip", method: () => { GTPlayer.field("leftHandHolding").value = true; GTPlayer.field("rightHandHolding").value = true; }, disableMethod: () => { GTPlayer.field("leftHandHolding").value = false; GTPlayer.field("rightHandHolding").value = false; }, toolTip: "Disables hand collisions." }),
            new ButtonInfo({
                buttonText: "Tag Gun",
                method: () => {
                    if (rightGrab) {
                        const gunData = renderGun();
                        const ray = gunData.ray;
                        if (ray && !ray.handle.isNull() && rightTrigger && time > tagGunDelay) {
                            const gunTarget = getComponentInParent(ray.method("get_collider").invoke(), VRRig);
                            if (gunTarget && !gunTarget.handle.isNull() && !playerIsLocal(gunTarget)) {
                                tagGunDelay = time + 0.8;
                                if (reportTagOnRig(gunTarget)) {
                                    sendNotification("Tagged!", false, 2);
                                } else {
                                    sendNotification("Tag failed - target may be out of range.", false, 2);
                                }
                            }
                        }
                    }
                },
                isTogglable: true,
                toolTip: "Tags whoever your hand points at."
            }),
            new ButtonInfo({ buttonText: "Infinite Grab", enableMethod: () => { GTPlayer.field("minJumpTime").value = 0.0; }, disableMethod: () => { GTPlayer.field("minJumpTime").value = 0.2; }, toolTip: "Removes grab cooldown." }),
            new ButtonInfo({ buttonText: "Spin Player", method: () => { if (rightGrab) { const gunData = renderGun(); const ray = gunData.ray; if (ray && !ray.handle.isNull() && rightTrigger) { const gunTarget = getComponentInParent(ray.method("get_collider").invoke(), VRRig); if (gunTarget && !gunTarget.handle.isNull() && !playerIsLocal(gunTarget)) { try { const tro = gunTarget.field("head").value.field("trackingRotationOffset").value; tro.field("y").value = (tro.field("y").value + 25.0) % 360.0; } catch (_) {} } } } }, isTogglable: true, toolTip: "Spins the target player's head while holding grip and trigger." }),
            new ButtonInfo({
                buttonText: "Tag All",
                isTogglable: false,
                method: () => {
                    if (tagAllState.active) {
                        tagAllState.active = false;
                        tagAllState.targets = [];
                        sendNotification("Tag All cancelled!", false, 2);
                        return;
                    }

                    try {
                        const targets = getTagTargets();
                        if (targets.length === 0) {
                            sendNotification("No targets found!", false, 3);
                            return;
                        }

                        tagAllState.targets = targets;
                        tagAllState.currentIndex = 0;
                        tagAllState.frameDelay = 0;
                        tagAllState.taggedCount = 0;
                        tagAllState.failedCount = 0;
                        tagAllState.active = true;
                        sendNotification("Tagging " + targets.length + " players... (press again to cancel)", false, 4);
                    } catch (error) {
                        console.error("Tag All init error:", error);
                        sendNotification("Tag All failed!", false, 3);
                    }
                },
                toolTip: "Tags every player in the lobby. Press again while active to cancel."
            }),
            new ButtonInfo({ buttonText: "72 FPS", isTogglable: false, method: () => { Application.method("set_targetFrameRate").invoke(72); sendNotification("FPS cap: 72", false, 2); }, toolTip: "Caps your FPS at 72." }),
            new ButtonInfo({ buttonText: "60 FPS", isTogglable: false, method: () => { Application.method("set_targetFrameRate").invoke(60); sendNotification("FPS cap: 60", false, 2); }, toolTip: "Caps your FPS at 60." }),
            new ButtonInfo({ buttonText: "45 FPS", isTogglable: false, method: () => { Application.method("set_targetFrameRate").invoke(45); sendNotification("FPS cap: 45", false, 2); }, toolTip: "Caps your FPS at 45." })
        ],

        [ // Rig Mods [6]
            new ButtonInfo({ buttonText: "Exit Rig Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Disable Wind", enableMethod: () => { getObject("Environment Objects/LocalObjects_Prefab/Forest/Environment/Forest_ForceVolumes/").method("SetActive").invoke(false); }, disableMethod: () => { getObject("Environment Objects/LocalObjects_Prefab/Forest/Environment/Forest_ForceVolumes/").method("SetActive").invoke(true); }, toolTip: "Disables wind in forest." }),
            new ButtonInfo({ buttonText: "Ghost", method: () => { if (rightPrimary && !previousGhostKey) { LocalRig.method("set_enabled").invoke(!LocalRig.method("get_enabled").invoke()); } previousGhostKey = rightPrimary; }, toolTip: "Toggles your rig on/off when pressing A." }),
            new ButtonInfo({ buttonText: "Invisible", method: () => { if (rightSecondary && !previousInvisKey) { LocalRig.method("set_enabled").invoke(!LocalRig.method("get_enabled").invoke()); } if (!LocalRig.method("get_enabled").invoke()) { getTransform(LocalRig).method("set_position").invoke(vec3(0, -99999, 0)); } previousInvisKey = rightSecondary; }, toolTip: "Turns you invisible when pressing B." }),
            new ButtonInfo({ buttonText: "Rig Gun", disableMethod: () => { LocalRig.method("set_enabled").invoke(true); }, method: () => { if (rightGrab) { const gunData = renderGun(); const ray = gunData.ray; if (rightTrigger && ray && !ray.handle.isNull()) { LocalRig.method("set_enabled").invoke(false); const hitPoint = ray.method("get_point").invoke(); const position = Vector3.method("op_Addition", 2).invoke(hitPoint, vec3(0, 1, 0)); getTransform(LocalRig).method("set_position").invoke(position); } else if (!rightTrigger) { LocalRig.method("set_enabled").invoke(true); } } else { LocalRig.method("set_enabled").invoke(true); } }, toolTip: "Moves your rig to wherever your hand points." }),
            new ButtonInfo({ buttonText: "Grab Rig", disableMethod: () => { LocalRig.method("set_enabled").invoke(true); }, method: () => { if (rightGrab) { LocalRig.method("set_enabled").invoke(false); getTransform(LocalRig).method("set_position").invoke(rightHandTransform.method("get_position").invoke()); getTransform(LocalRig).method("set_rotation").invoke(rightHandTransform.method("get_rotation").invoke()); } else { LocalRig.method("set_enabled").invoke(true); } if (leftGrab) { LocalRig.method("set_enabled").invoke(false); getTransform(LocalRig).method("set_position").invoke(leftHandTransform.method("get_position").invoke()); getTransform(LocalRig).method("set_rotation").invoke(leftHandTransform.method("get_rotation").invoke()); } else { LocalRig.method("set_enabled").invoke(true); } }, isTogglable: true, toolTip: "Lets you grab your rig." }),
            new ButtonInfo({ buttonText: "Spaz Rig", method: () => { const tro = LocalRig.field("head").value.field("trackingRotationOffset").value; tro.field("x").value = Math.random() * 360.0; tro.field("y").value = Math.random() * 360.0; tro.field("z").value = Math.random() * 360.0; }, disableMethod: () => { const tro = LocalRig.field("head").value.field("trackingRotationOffset").value; tro.field("x").value = 0.0; tro.field("y").value = 0.0; tro.field("z").value = 0.0; }, toolTip: "Spazzes your rig out." }),
            new ButtonInfo({ buttonText: "Spin Head X", method: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("x").value += 15.0; }, disableMethod: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("x").value = 0.0; }, toolTip: "Rotate head around the X axis." }),
            new ButtonInfo({ buttonText: "Spin Head Y", method: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value += 15.0; }, disableMethod: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 0.0; }, toolTip: "Rotate head around the Y axis." }),
            new ButtonInfo({ buttonText: "Spin Head Z", method: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value += 15.0; }, disableMethod: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 0.0; }, toolTip: "Rotate head around the Z axis." }),
            new ButtonInfo({ buttonText: "Upside Down Head", method: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 180.0; }, disableMethod: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 0.0; }, toolTip: "Flip your head upside down." }),
            new ButtonInfo({ buttonText: "Broken Neck", method: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 90.0; }, disableMethod: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("z").value = 0.0; }, toolTip: "Tilt your head sideways." }),
            new ButtonInfo({ buttonText: "Backwards Head", method: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 180.0; }, disableMethod: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 0.0; }, toolTip: "Turn your head backwards." }),
            new ButtonInfo({ buttonText: "Sideways Head", method: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 90.0; }, disableMethod: () => { LocalRig.field("head").value.field("trackingRotationOffset").value.field("y").value = 0.0; }, toolTip: "Rotate your head sideways." })
        ],

        [ // Misc Mods [7]
            new ButtonInfo({ buttonText: "Exit Misc Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Connect to US", method: () => { PhotonNetwork.method("ConnectToRegion").invoke(Il2Cpp.string("us")); }, isTogglable: false, toolTip: "Connects you to the US region." }),
            new ButtonInfo({ buttonText: "Connect to US West", method: () => { PhotonNetwork.method("ConnectToRegion").invoke(Il2Cpp.string("usw")); }, isTogglable: false, toolTip: "Connects you to the USW region." }),
            new ButtonInfo({ buttonText: "Connect to EU", method: () => { PhotonNetwork.method("ConnectToRegion").invoke(Il2Cpp.string("eu")); }, isTogglable: false, toolTip: "Connects you to the EU region." })
        ],

        [ // Visual Mods [8]
            new ButtonInfo({ buttonText: "Exit Visual Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Cosmetic Tracers", disableMethod: () => { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } }, method: () => { if (frameCount % 5 != 0) { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); const rigs: any[] = []; const cosmeticRigs: number[] = []; for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); rigs.push(playerRig); if (!playerRig || playerIsLocal(playerRig)) continue; const concat = String(playerRig.field("concatStringOfCosmeticsAllowed").value); if (concat.includes("LBAAD.") || concat.includes("LBAAK.") || concat.includes("LMAPY.") || concat.includes("LBAGS.") || concat.includes("LBADE.") || concat.includes("LBANI.")) { cosmeticRigs.push(i); } } for (let i = 0; i < total; i++) { if (!cosmeticRigs.includes(i)) continue; const playerRig = rigs[i]; if (!playerRig || playerIsLocal(playerRig)) continue; const color = playerRig.field("playerColor").value; if (lineRenderHolder == null) lineRenderHolder = GameObject.new("LineRender_Holder"); let finalRender = null; for (let line of linePool) { if (finalRender != null) continue; if (line.method("get_gameObject").invoke().method("get_activeInHierarchy").invoke() == false) { line.method("get_gameObject").invoke().method("SetActive").invoke(true); finalRender = line; break; } } if (finalRender == null) { const lineHolder = GameObject.new("LineObject"); getTransform(lineHolder).method("set_parent").invoke(getTransform(lineRenderHolder)); const newLine = addComponent(lineHolder, LineRenderer); const shader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); newLine.method("get_material").invoke().method("set_shader").invoke(shader); newLine.method("set_startWidth").invoke(0.025); newLine.method("set_endWidth").invoke(0.025); newLine.method("get_gameObject").invoke().method("SetActive").invoke(true); newLine.method("set_useWorldSpace").invoke(true); newLine.method("get_gameObject").invoke().method("set_layer").invoke(lineRenderHolder.method("get_layer").invoke()); linePool.push(newLine); finalRender = newLine; } finalRender.method("set_startColor").invoke(color); finalRender.method("set_endColor").invoke(color); finalRender.method("SetPosition").invoke(1, getTransform(playerRig).method("get_position").invoke()); finalRender.method("SetPosition").invoke(0, (righthand ? rightHandTransform : leftHandTransform).method("get_position").invoke()); } } }, isTogglable: true, toolTip: "Puts tracers on your menu hand for players with rare cosmetics." }),
            new ButtonInfo({ buttonText: "Casual Tracers", disableMethod: () => { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } }, method: () => { if (frameCount % 3 == 0) { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } const rhp = (righthand ? rightHandTransform : leftHandTransform).method("get_position").invoke(); const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); if (!playerRig || playerIsLocal(playerRig)) continue; const color = playerRig.field("playerColor").value; if (lineRenderHolder == null) lineRenderHolder = GameObject.new("LineRender_Holder"); let finalRender = null; for (let line of linePool) { if (finalRender != null) continue; const lineObj = line.method("get_gameObject").invoke(); if (lineObj.method("get_activeInHierarchy").invoke() == false) { lineObj.method("SetActive").invoke(true); finalRender = line; break; } } if (finalRender == null) { const lineHolder = GameObject.new("LineObject"); getTransform(lineHolder).method("set_parent").invoke(getTransform(lineRenderHolder)); const newLine = addComponent(lineHolder, LineRenderer); const shader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); newLine.method("get_material").invoke().method("set_shader").invoke(shader); newLine.method("set_startWidth").invoke(0.025); newLine.method("set_endWidth").invoke(0.025); newLine.method("get_gameObject").invoke().method("SetActive").invoke(true); newLine.method("set_useWorldSpace").invoke(true); newLine.method("get_gameObject").invoke().method("set_layer").invoke(lineRenderHolder.method("get_layer").invoke()); linePool.push(newLine); finalRender = newLine; } finalRender.method("set_startColor").invoke(color); finalRender.method("set_endColor").invoke(color); finalRender.method("SetPosition").invoke(0, rhp); if (frameCount % 6 == 0) finalRender.method("SetPosition").invoke(1, getTransform(playerRig).method("get_position").invoke()); } } }, isTogglable: true, toolTip: "Puts tracers on your menu hand. Shows everyone." }),
            new ButtonInfo({ buttonText: "Nearest Tracer", disableMethod: () => { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } }, method: () => { if (frameCount % 5 != 0) { let lowestDistance = Number.MAX_SAFE_INTEGER; let closest = 0; for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); const rigs: any[] = []; for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); rigs.push(playerRig); if (!playerRig || playerIsLocal(playerRig)) continue; const dist = Vector3.method("Distance").invoke(getTransform(headCollider).method("get_position").invoke(), getTransform(playerRig).method("get_position").invoke()); if (lowestDistance > dist) { lowestDistance = dist; closest = i; } } for (let i = 0; i < total; i++) { if (i != closest) continue; const playerRig = rigs[i]; if (!playerRig || playerIsLocal(playerRig)) continue; const color = playerRig.field("playerColor").value; if (lineRenderHolder == null) lineRenderHolder = GameObject.new("LineRender_Holder"); let finalRender = null; for (let line of linePool) { if (finalRender != null) continue; if (line.method("get_gameObject").invoke().method("get_activeInHierarchy").invoke() == false) { line.method("get_gameObject").invoke().method("SetActive").invoke(true); finalRender = line; break; } } if (finalRender == null) { const lineHolder = GameObject.new("LineObject"); getTransform(lineHolder).method("set_parent").invoke(getTransform(lineRenderHolder)); const newLine = addComponent(lineHolder, LineRenderer); const shader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); newLine.method("get_material").invoke().method("set_shader").invoke(shader); newLine.method("set_startWidth").invoke(0.025); newLine.method("set_endWidth").invoke(0.025); newLine.method("get_gameObject").invoke().method("SetActive").invoke(true); newLine.method("set_useWorldSpace").invoke(true); newLine.method("get_gameObject").invoke().method("set_layer").invoke(lineRenderHolder.method("get_layer").invoke()); linePool.push(newLine); finalRender = newLine; } finalRender.method("set_startColor").invoke(color); finalRender.method("set_endColor").invoke(color); finalRender.method("SetPosition").invoke(1, getTransform(playerRig).method("get_position").invoke()); finalRender.method("SetPosition").invoke(0, (righthand ? rightHandTransform : leftHandTransform).method("get_position").invoke()); } } }, isTogglable: true, toolTip: "Puts a tracer on the nearest player only." }),
            new ButtonInfo({ buttonText: "Casual Cube ESP", disableMethod: () => { for (let line of linePool) { Destroy(line.method("get_gameObject").invoke()); } linePool = []; }, method: () => { if (frameCount % 3 == 0) { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); if (!playerRig || playerIsLocal(playerRig)) continue; const color = playerRig.field("playerColor").value; if (lineRenderHolder == null) lineRenderHolder = GameObject.new("LineRender_Holder"); let finalRender = null; for (let line of linePool) { if (finalRender != null) continue; if (line.method("get_activeInHierarchy").invoke() == false) { line.method("SetActive").invoke(true); finalRender = line; break; } } if (finalRender == null) { const lineHolder = GameObject.method("CreatePrimitive").invoke(3); getTransform(lineHolder).method("set_parent").invoke(getTransform(lineRenderHolder)); getTransform(lineHolder).method("set_localScale").invoke(vec3(0.2, 0.2, 0.2)); const shader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); getComponent(lineHolder, Renderer).method("get_material").invoke().method("set_shader").invoke(shader); if (!espCollide) Destroy(getComponent(lineHolder, BoxCollider)); linePool.push(lineHolder); finalRender = lineHolder; } getComponent(finalRender, Renderer).method("get_material").invoke().method("set_color").invoke(color); getTransform(finalRender).method("set_position").invoke(getTransform(playerRig).method("get_position").invoke()); } } }, isTogglable: true, toolTip: "Puts cubes on everyone." }),
            new ButtonInfo({ buttonText: "Casual Cuboid ESP", disableMethod: () => { for (let line of linePool) { Destroy(line.method("get_gameObject").invoke()); } linePool = []; }, method: () => { if (frameCount % 3 == 0) { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); if (!playerRig || playerIsLocal(playerRig)) continue; const color = playerRig.field("playerColor").value; if (lineRenderHolder == null) lineRenderHolder = GameObject.new("LineRender_Holder"); let finalRender = null; for (let line of linePool) { if (finalRender != null) continue; if (line.method("get_activeInHierarchy").invoke() == false) { line.method("SetActive").invoke(true); finalRender = line; break; } } if (finalRender == null) { const lineHolder = GameObject.method("CreatePrimitive").invoke(3); getTransform(lineHolder).method("set_parent").invoke(getTransform(lineRenderHolder)); getTransform(lineHolder).method("set_localScale").invoke(vec3(0.2, 0.4, 0.2)); const shader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); getComponent(lineHolder, Renderer).method("get_material").invoke().method("set_shader").invoke(shader); if (!espCollide) Destroy(getComponent(lineHolder, BoxCollider)); linePool.push(lineHolder); finalRender = lineHolder; } getComponent(finalRender, Renderer).method("get_material").invoke().method("set_color").invoke(color); getTransform(finalRender).method("set_position").invoke(getTransform(playerRig).method("get_position").invoke()); } } }, isTogglable: true, toolTip: "Puts cuboids on everyone." }),
            new ButtonInfo({ buttonText: "Casual Sphere ESP", disableMethod: () => { for (let line of linePool) { Destroy(line.method("get_gameObject").invoke()); } linePool = []; }, method: () => { if (frameCount % 3 == 0) { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); if (!playerRig || playerIsLocal(playerRig)) continue; const color = playerRig.field("playerColor").value; if (lineRenderHolder == null) lineRenderHolder = GameObject.new("LineRender_Holder"); let finalRender = null; for (let line of linePool) { if (finalRender != null) continue; if (line.method("get_activeInHierarchy").invoke() == false) { line.method("SetActive").invoke(true); finalRender = line; break; } } if (finalRender == null) { const lineHolder = GameObject.method("CreatePrimitive").invoke(0); getTransform(lineHolder).method("set_parent").invoke(getTransform(lineRenderHolder)); getTransform(lineHolder).method("set_localScale").invoke(vec3(0.2, 0.2, 0.2)); const shader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); getComponent(lineHolder, Renderer).method("get_material").invoke().method("set_shader").invoke(shader); if (!espCollide) Destroy(getComponent(lineHolder, SphereCollider)); linePool.push(lineHolder); finalRender = lineHolder; } getComponent(finalRender, Renderer).method("get_material").invoke().method("set_color").invoke(color); getTransform(finalRender).method("set_position").invoke(getTransform(playerRig).method("get_position").invoke()); } } }, isTogglable: true, toolTip: "Puts spheres on everyone." }),
            new ButtonInfo({ buttonText: "ESP + Tracer", disableMethod: () => { for (let line of linePool) { Destroy(line.method("get_gameObject").invoke()); } linePool = []; }, method: () => { if (frameCount % 3 == 0) { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } const origin = (righthand ? rightHandTransform : leftHandTransform).method("get_position").invoke(); const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); let closestDist = Number.MAX_SAFE_INTEGER; let closestRig: any = null; for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); if (!playerRig || playerIsLocal(playerRig)) continue; const dist = Vector3.method("Distance").invoke(getTransform(headCollider).method("get_position").invoke(), getTransform(playerRig).method("get_position").invoke()); if (dist < closestDist) { closestDist = dist; closestRig = playerRig; } } for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); if (!playerRig || playerIsLocal(playerRig)) continue; const color = playerRig.field("playerColor").value; if (lineRenderHolder == null) lineRenderHolder = GameObject.new("LineRender_Holder"); let espObj: any = null; for (let line of linePool) { if (espObj != null) continue; if (!line.method("get_gameObject").invoke().method("get_activeInHierarchy").invoke()) { line.method("get_gameObject").invoke().method("SetActive").invoke(true); espObj = line; } } if (espObj == null) { const sphere = GameObject.method("CreatePrimitive").invoke(0); getTransform(sphere).method("set_parent").invoke(getTransform(lineRenderHolder)); getTransform(sphere).method("set_localScale").invoke(vec3(0.2, 0.2, 0.2)); const espShader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); getComponent(sphere, Renderer).method("get_material").invoke().method("set_shader").invoke(espShader); if (!espCollide) Destroy(getComponent(sphere, SphereCollider)); linePool.push(sphere); espObj = sphere; } getComponent(espObj, Renderer).method("get_material").invoke().method("set_color").invoke(color); getTransform(espObj).method("set_position").invoke(getTransform(playerRig).method("get_position").invoke()); const isNearest = (closestRig != null) && playerRig.handle.equals(closestRig.handle); if (isNearest) { let lineObj: any = null; for (let line of linePool) { if (lineObj != null) continue; if (!line.method("get_gameObject").invoke().method("get_activeInHierarchy").invoke()) { const lr = getComponent(line.method("get_gameObject").invoke(), LineRenderer); if (lr != null && !lr.handle.isNull()) { line.method("get_gameObject").invoke().method("SetActive").invoke(true); lineObj = lr; } } } if (lineObj == null) { const lh = GameObject.new("LineObject_ESP"); getTransform(lh).method("set_parent").invoke(getTransform(lineRenderHolder)); const newLine = addComponent(lh, LineRenderer); const lrShader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); newLine.method("get_material").invoke().method("set_shader").invoke(lrShader); newLine.method("set_startWidth").invoke(0.03); newLine.method("set_endWidth").invoke(0.01); newLine.method("get_gameObject").invoke().method("SetActive").invoke(true); newLine.method("set_useWorldSpace").invoke(true); newLine.method("get_gameObject").invoke().method("set_layer").invoke(lineRenderHolder.method("get_layer").invoke()); linePool.push(newLine); lineObj = newLine; } lineObj.method("set_startColor").invoke(color); lineObj.method("set_endColor").invoke(color); lineObj.method("SetPosition").invoke(0, origin); lineObj.method("SetPosition").invoke(1, getTransform(playerRig).method("get_position").invoke()); } } } }, isTogglable: true, toolTip: "Sphere ESP on all players plus a tracer to the nearest one." }),
            new ButtonInfo({ buttonText: "Lava Hands", method: () => { if (frameCount % 3 == 0) { const lavaColor: [number, number, number, number] = [1.0, 0.25 + Math.random() * 0.2, 0.0, 1.0]; createObject(leftHandTransform.method("get_position").invoke(), identityQuaternion, [0.06, 0.06, 0.06], 3, lavaColor); createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.06, 0.06, 0.06], 3, lavaColor); } }, toolTip: "Leaves a glowing lava cube trail behind both hands." }),
            new ButtonInfo({ buttonText: "Casual Capsule ESP", disableMethod: () => { for (let line of linePool) { Destroy(line.method("get_gameObject").invoke()); } linePool = []; }, method: () => { if (frameCount % 3 == 0) { for (let line of linePool) { line.method("get_gameObject").invoke().method("SetActive").invoke(false); } const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); if (!playerRig || playerIsLocal(playerRig)) continue; const color = playerRig.field("playerColor").value; if (lineRenderHolder == null) lineRenderHolder = GameObject.new("LineRender_Holder"); let finalRender = null; for (let line of linePool) { if (finalRender != null) continue; if (line.method("get_activeInHierarchy").invoke() == false) { line.method("SetActive").invoke(true); finalRender = line; break; } } if (finalRender == null) { const lineHolder = GameObject.method("CreatePrimitive").invoke(1); getTransform(lineHolder).method("set_parent").invoke(getTransform(lineRenderHolder)); getTransform(lineHolder).method("set_localScale").invoke(vec3(0.27, 0.4, 0.27)); const shader = Shader.method("Find").overload("System.String").invoke(Il2Cpp.string("GUI/Text Shader")); getComponent(lineHolder, Renderer).method("get_material").invoke().method("set_shader").invoke(shader); if (!espCollide) Destroy(getComponent(lineHolder, CapsuleCollider)); linePool.push(lineHolder); finalRender = lineHolder; } getComponent(finalRender, Renderer).method("get_material").invoke().method("set_color").invoke(color); getTransform(finalRender).method("set_position").invoke(getTransform(playerRig).method("get_position").invoke()); } } }, isTogglable: true, toolTip: "Puts capsules on everyone." })
        ],

        [ // Overpowered Mods [9]
            new ButtonInfo({ buttonText: "Exit Overpowered Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Lag Gun", method: () => { if (rightGrab) { const gunData = renderGun(); const ray = gunData.ray; if (ray && !ray.handle.isNull() && rightTrigger && time > lagGunDelay) { const gunTarget = getComponentInParent(ray.method("get_collider").invoke(), VRRig); if (gunTarget && !gunTarget.handle.isNull() && !playerIsLocal(gunTarget)) { lagGunDelay = time + 1.5; try { const targetPlayer = gunTarget.method("get_Creator").invoke(); const myVRRig = GorillaTagger.method("get_myVRRig").invoke(); const photonView = myVRRig.field("photonView").value; for (let i = 0; i < 150; i++) { try { photonView.method("RPC", 4).invoke(Il2Cpp.string("RPC_PlayHandTap"), targetPlayer, 1, Il2Cpp.array(SystemObject, [1, false, 0.1])); } catch (_) {} } for (let i = 0; i < 50; i++) { try { serialize(); } catch (_) {} } sendNotification("Lagged player!", false, 2); sendAllOutgoing(); } catch (error) { console.error("Lag gun error:", error); } } } } }, isTogglable: true, toolTip: "Lags whoever your hand points at." })
        ],

        [ // Safety Mods [10]
            new ButtonInfo({ buttonText: "Exit Safety Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Anti Moderator", isTogglable: true, method: () => { if (frameCount % 5 != 0) { const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); let shouldLeave = false; for (let i = 0; i < total; i++) { const playerRig = getVRRigAt(vrrigs, i); if (!playerRig || playerIsLocal(playerRig)) continue; const concat = String(playerRig.field("concatStringOfCosmeticsAllowed").value); if (concat.includes("LBAAD.") || concat.includes("LBAAK.") || concat.includes("LMAPY.")) { shouldLeave = true; break; } } if (shouldLeave) { let room = ""; try { room = String(PhotonNetwork.method("get_CurrentRoom").invoke().method("get_Name").invoke()); } catch (_) {} finally { NetworkSystem.method("ReturnToSinglePlayer").invoke(); } for (let i = 0; i < 10; i++) console.log("Moderator in code " + room); sendNotification("Moderator in code " + room, true, 20); } } }, toolTip: "When someone with the stick joins, you get disconnected." }),
            new ButtonInfo({ buttonText: "Anti Report", isTogglable: true, enableMethod: () => { antiReportEnabled = true; sendNotification("Anti Report Enabled", false, 2); }, disableMethod: () => { antiReportEnabled = false; sendNotification("Anti Report Disabled", false, 2); }, toolTip: "Prevents other players from reporting you." })
        ],

        [ // Favorite Mods [11]
            new ButtonInfo({ buttonText: "Exit Favorite Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." })
        ],

        [ // Enabled Mods [12]
            new ButtonInfo({ buttonText: "Exit Enabled Mods", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." })
        ],

        [ // Game Modes [13]
            new ButtonInfo({ buttonText: "Exit Game Modes", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Mode: Casual", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("casual")); sendNotification("Switched to Casual", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Casual." }),
            new ButtonInfo({ buttonText: "Mode: Infection", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("infection")); sendNotification("Switched to Infection", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Infection." }),
            new ButtonInfo({ buttonText: "Mode: Hunt", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("huntdown")); sendNotification("Switched to Hunt", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Hunt." }),
            new ButtonInfo({ buttonText: "Mode: Freeze Tag", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("freezetag")); sendNotification("Switched to Freeze Tag", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Freeze Tag." }),
            new ButtonInfo({ buttonText: "Mode: Paintbrawl", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("paintbrawl")); sendNotification("Switched to Paintbrawl", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Paintbrawl." }),
            new ButtonInfo({ buttonText: "Mode: Ambush", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("ambush")); sendNotification("Switched to Ambush", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Ambush." }),
            new ButtonInfo({ buttonText: "Mode: Prop Hunt", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("prophunt")); sendNotification("Switched to Prop Hunt", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Prop Hunt." }),
            new ButtonInfo({ buttonText: "Mode: Ghost", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("ghost")); sendNotification("Switched to Ghost", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Ghost." }),
            new ButtonInfo({ buttonText: "Mode: Super Infect", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("MINIGAMES"); GameMode.method("ChangeGameMode").invoke(Il2Cpp.string("superinfect")); sendNotification("Switched to Super Infection", false, 3); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Switches game mode to Super Infection." }),
            new ButtonInfo({ buttonText: "Queue: Default", isTogglable: false, method: () => { GorillaComputer.field("currentQueue").value = Il2Cpp.string("DEFAULT"); PlayerPrefs.method("SetString").invoke(Il2Cpp.string("currentQueue"), Il2Cpp.string("DEFAULT")); PlayerPrefs.method("Save").invoke(); sendNotification("Queue set to DEFAULT", false, 3); }, toolTip: "Sets matchmaking queue to DEFAULT." }),
            new ButtonInfo({ buttonText: "Queue: Minigames", isTogglable: false, method: () => { GorillaComputer.field("currentQueue").value = Il2Cpp.string("MINIGAMES"); PlayerPrefs.method("SetString").invoke(Il2Cpp.string("currentQueue"), Il2Cpp.string("MINIGAMES")); PlayerPrefs.method("Save").invoke(); sendNotification("Queue set to MINIGAMES", false, 3); }, toolTip: "Sets matchmaking queue to MINIGAMES." }),
            new ButtonInfo({ buttonText: "Queue: Competitive", isTogglable: false, method: () => { GorillaComputer.field("currentQueue").value = Il2Cpp.string("COMPETITIVE"); PlayerPrefs.method("SetString").invoke(Il2Cpp.string("currentQueue"), Il2Cpp.string("COMPETITIVE")); PlayerPrefs.method("Save").invoke(); sendNotification("Queue set to COMPETITIVE", false, 3); }, toolTip: "Sets matchmaking queue to COMPETITIVE." }),
            new ButtonInfo({ buttonText: "Reconnect Room", isTogglable: false, method: () => { try { const room = NetworkSystem.method("get_RoomName").invoke(); NetworkSystem.method("ReturnToSinglePlayer").invoke(); sendNotification("Disconnected - rejoin manually: " + String(room), false, 8); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Disconnects from current room and shows the room code." })
        ],

        [ // MonkeBlocks [14]
            new ButtonInfo({ buttonText: "Exit MonkeBlocks", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Join MonkeBlocks", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("MINIGAMES"); GorillaComputer.field("groupMapJoin").value = Il2Cpp.string("MonkeBlocks"); sendNotification("Joining MonkeBlocks...", false, 4); const trigger = GorillaComputer.field("primaryTriggersByZone").value.method("get_Item").invoke(Il2Cpp.string("MonkeBlocks")); trigger.method("OnBoxTriggered").invoke(); } catch (e: any) { GorillaComputer.field("currentQueue").value = Il2Cpp.string("MINIGAMES"); sendNotification("Set queue MINIGAMES - walk into MonkeBlocks portal: " + e, false, 6); } }, toolTip: "Attempts to join the MonkeBlocks zone directly." }),
            new ButtonInfo({ buttonText: "MB: Freeze Players", isTogglable: true, method: () => { const vrrigs = getVRRigs(); if (!vrrigs) return; const total = getVRRigCount(vrrigs); for (let i = 0; i < total; i++) { try { const playerRig = getVRRigAt(vrrigs, i); if (playerRig && !playerIsLocal(playerRig)) { GTPlayer.field("disableMovement").value = true; } } catch (_) {} } }, disableMethod: () => { GTPlayer.field("disableMovement").value = false; }, toolTip: "Freezes your local movement." }),
            new ButtonInfo({ buttonText: "MB: No Fall Damage", isTogglable: true, method: () => { const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, 9.81); rigidbody.method("AddForce", 2).invoke(force, 5); }, toolTip: "Counters gravity." }),
            new ButtonInfo({ buttonText: "MB: Super Jump", isTogglable: true, method: () => { if (rightPrimary) { const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, 18.0); rigidbody.method("AddForce", 2).invoke(force, 2); } }, toolTip: "Launches you upward when pressing A." }),
            new ButtonInfo({ buttonText: "MB: Platform Spam", isTogglable: true, method: () => { if (leftTrigger) { const plat = createObject(leftHandTransform.method("get_position").invoke(), leftHandTransform.method("get_rotation").invoke(), [0.3, 0.05, 0.3], 3, bgColor); addComponent(plat, GorillaSurfaceOverride).field("overrideIndex").value = 0; } if (rightTrigger) { const plat = createObject(rightHandTransform.method("get_position").invoke(), rightHandTransform.method("get_rotation").invoke(), [0.3, 0.05, 0.3], 3, bgColor); addComponent(plat, GorillaSurfaceOverride).field("overrideIndex").value = 0; } }, toolTip: "Spawns small platforms on trigger." }),
            new ButtonInfo({ buttonText: "MB: Ice Platforms", isTogglable: true, method: () => { if (leftTrigger) { const plat = createObject(leftHandTransform.method("get_position").invoke(), leftHandTransform.method("get_rotation").invoke(), [0.3, 0.05, 0.3], 3, [0.5, 0.8, 1.0, 1.0]); addComponent(plat, GorillaSurfaceOverride).field("overrideIndex").value = 61; } if (rightTrigger) { const plat = createObject(rightHandTransform.method("get_position").invoke(), rightHandTransform.method("get_rotation").invoke(), [0.3, 0.05, 0.3], 3, [0.5, 0.8, 1.0, 1.0]); addComponent(plat, GorillaSurfaceOverride).field("overrideIndex").value = 61; } }, toolTip: "Spawns ice platforms on trigger." }),
            new ButtonInfo({ buttonText: "MB: Teleport To Top", isTogglable: false, method: () => { const curPos = getTransform(bodyCollider).method("get_position").invoke(); teleportPlayer(vec3(curPos.field("x").value, curPos.field("y").value + 25.0, curPos.field("z").value)); rbZeroVelocity(); sendNotification("Teleported up 25 units", false, 2); }, toolTip: "Teleports you 25 units up." }),
            new ButtonInfo({ buttonText: "MB: Max Score", isTogglable: false, method: () => { try { LocalRig.method("SetQuestScore")?.invoke(999999); sendNotification("Score maxed", false, 2); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Sets quest score to max." })
        ],

        [ // GhostReactor [15]
            new ButtonInfo({ buttonText: "Exit GhostReactor", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Join GhostReactor", isTogglable: false, method: () => { try { GorillaComputer.field("currentQueue").value = Il2Cpp.string("MINIGAMES"); GorillaComputer.field("groupMapJoin").value = Il2Cpp.string("GhostReactor"); sendNotification("Joining GhostReactor...", false, 4); const trigger = GorillaComputer.field("primaryTriggersByZone").value.method("get_Item").invoke(Il2Cpp.string("GhostReactor")); trigger.method("OnBoxTriggered").invoke(); } catch (e: any) { GorillaComputer.field("currentQueue").value = Il2Cpp.string("MINIGAMES"); sendNotification("Set queue MINIGAMES - walk into GhostReactor portal: " + e, false, 6); } }, toolTip: "Attempts to join the GhostReactor zone directly." }),
            new ButtonInfo({ buttonText: "GR: Zero Gravity", isTogglable: true, method: () => { const force = Vector3.method("op_Multiply", 2).invoke(Vector3.field("upVector").value, 9.81); rigidbody.method("AddForce", 2).invoke(force, 5); }, toolTip: "Negates gravity - float freely." }),
            new ButtonInfo({ buttonText: "GR: Speed Boost", isTogglable: true, method: () => { GTPlayer.field("maxJumpSpeed").value = 14.0; GTPlayer.method("set_jumpMultiplier").invoke(2.5); }, disableMethod: () => { GTPlayer.field("maxJumpSpeed").value = 6.5; GTPlayer.method("set_jumpMultiplier").invoke(1.0); }, toolTip: "Major speed boost." }),
            new ButtonInfo({ buttonText: "GR: Fly", isTogglable: true, method: () => { if (rightPrimary) { rbZeroVelocity(); const transform = getTransform(GorillaTagger); let forward = getTransform(headCollider).method("get_forward").invoke(); let position = transform.method("get_position").invoke(); forward = Vector3.method("op_Multiply", 2).invoke(forward, 30.0 * deltaTime); position = Vector3.method("op_Addition", 2).invoke(position, forward); transform.method("set_position").invoke(position); } }, toolTip: "Fly through GhostReactor levels with A." }),
            new ButtonInfo({ buttonText: "GR: Noclip", isTogglable: true, method: () => { if (rightTrigger && !previousNoclipKey) toggleColliders(false); if (!rightTrigger && previousNoclipKey) toggleColliders(true); previousNoclipKey = rightTrigger; }, toolTip: "Clip through GhostReactor walls while holding right trigger." }),
            new ButtonInfo({ buttonText: "GR: Invisible", isTogglable: true, method: () => { if (!LocalRig.method("get_enabled").invoke()) { getTransform(LocalRig).method("set_position").invoke(vec3(0, -99999, 0)); } }, enableMethod: () => { LocalRig.method("set_enabled").invoke(false); }, disableMethod: () => { LocalRig.method("set_enabled").invoke(true); }, toolTip: "Makes you invisible." }),
            new ButtonInfo({ buttonText: "GR: Teleport Gun", isTogglable: true, method: () => { if (rightGrab) { const gunData = renderGun(); const gunPointer = gunData.gunPointer; if (gunPointer && !gunPointer.handle.isNull() && rightTrigger && !previousTeleportKey) { teleportPlayer(getTransform(gunPointer).method("get_position").invoke()); rbZeroVelocity(); } previousTeleportKey = rightTrigger; } }, toolTip: "Teleport gun - skip sections instantly." }),
            new ButtonInfo({ buttonText: "GR: Max Score", isTogglable: false, method: () => { try { LocalRig.method("SetQuestScore")?.invoke(999999); sendNotification("GR score maxed", false, 2); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Sets quest score to max." }),
            new ButtonInfo({ buttonText: "GR: Hand Noclip", isTogglable: true, method: () => { GTPlayer.field("leftHandHolding").value = true; GTPlayer.field("rightHandHolding").value = true; }, disableMethod: () => { GTPlayer.field("leftHandHolding").value = false; GTPlayer.field("rightHandHolding").value = false; }, toolTip: "Disables hand collisions." })
        ],

        [ // Spawners [16]
            new ButtonInfo({ buttonText: "Exit Spawners", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns you back to the main category." }),
            new ButtonInfo({ buttonText: "Spawn Hoverboard", isTogglable: false, method: () => { try { GTPlayer.method("SetHoverAllowed").invoke(true, true); FreeHoverboardManager.method("SendDropBoardRPC").invoke(rightHandTransform.method("get_position").invoke(), identityQuaternion, zeroVector, zeroVector, bgColor); sendNotification("Hoverboard spawned", false, 2); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Spawns a hoverboard at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Cube", isTogglable: false, method: () => { createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.3, 0.3, 0.3], 3, bgColor); sendNotification("Cube spawned", false, 2); }, toolTip: "Spawns a cube at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Sphere", isTogglable: false, method: () => { createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.3, 0.3, 0.3], 0, bgColor); sendNotification("Sphere spawned", false, 2); }, toolTip: "Spawns a sphere at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Capsule", isTogglable: false, method: () => { createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.2, 0.4, 0.2], 1, bgColor); sendNotification("Capsule spawned", false, 2); }, toolTip: "Spawns a capsule at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Cylinder", isTogglable: false, method: () => { createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.2, 0.4, 0.2], 2, bgColor); sendNotification("Cylinder spawned", false, 2); }, toolTip: "Spawns a cylinder at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Wall", isTogglable: false, method: () => { createObject(rightHandTransform.method("get_position").invoke(), rightHandTransform.method("get_rotation").invoke(), [0.05, 1.5, 1.5], 3, bgColor); sendNotification("Wall spawned", false, 2); }, toolTip: "Spawns a large wall at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Ramp", isTogglable: false, method: () => { const rot = Quaternion.method("op_Multiply", 2).invoke(rightHandTransform.method("get_rotation").invoke(), Quaternion.method("Euler").invoke(30, 0, 0)); createObject(rightHandTransform.method("get_position").invoke(), rot, [0.5, 0.05, 1.2], 3, bgColor); sendNotification("Ramp spawned", false, 2); }, toolTip: "Spawns an angled ramp at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Ice Cube", isTogglable: false, method: () => { const obj = createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.3, 0.3, 0.3], 3, [0.5, 0.8, 1.0, 1.0]); addComponent(obj, GorillaSurfaceOverride).field("overrideIndex").value = 61; sendNotification("Ice cube spawned", false, 2); }, toolTip: "Spawns a slippery ice cube at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Bounce Pad", isTogglable: false, method: () => { const obj = createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.6, 0.05, 0.6], 3, [0.0, 1.0, 0.3, 1.0]); addComponent(obj, GorillaSurfaceOverride).field("overrideIndex").value = 78; sendNotification("Bounce pad spawned", false, 2); }, toolTip: "Spawns a bounce pad at your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Bridge", isTogglable: false, method: () => { const startPos = leftHandTransform.method("get_position").invoke(); const endPos = rightHandTransform.method("get_position").invoke(); const mid = Vector3.method("Lerp").invoke(startPos, endPos, 0.5); const dist = Vector3.method("Distance").invoke(startPos, endPos); const dir = Vector3.method("Normalize").invoke(Vector3.method("op_Subtraction", 2).invoke(endPos, startPos)); const bridgeRot = Quaternion.method("LookRotation").invoke(dir); createObject(mid, bridgeRot, [0.3, 0.05, dist], 3, bgColor); sendNotification("Bridge spawned between hands", false, 2); }, toolTip: "Spawns a bridge between your left and right hands." }),
            new ButtonInfo({ buttonText: "Continuous Cube", isTogglable: true, method: () => { if (leftTrigger || rightTrigger) { const hand = rightTrigger ? rightHandTransform : leftHandTransform; createObject(hand.method("get_position").invoke(), hand.method("get_rotation").invoke(), [0.15, 0.15, 0.15], 3, bgColor); } }, toolTip: "Continuously spawns cubes while holding trigger." }),
            new ButtonInfo({ buttonText: "Sphere Trail", isTogglable: true, method: () => { if (frameCount % 4 == 0) { createObject(rightHandTransform.method("get_position").invoke(), identityQuaternion, [0.08, 0.08, 0.08], 0, bgColor); createObject(leftHandTransform.method("get_position").invoke(), identityQuaternion, [0.08, 0.08, 0.08], 0, bgColor); } }, toolTip: "Leaves a sphere trail behind both hands." }),
            new ButtonInfo({ buttonText: "Cube Ring", isTogglable: false, method: () => { const center = rightHandTransform.method("get_position").invoke(); const radius = 0.8; const count = 12; for (let i = 0; i < count; i++) { const angle = (i / count) * Math.PI * 2; const x = Math.cos(angle) * radius; const z = Math.sin(angle) * radius; createObject(Vector3.method("op_Addition", 2).invoke(center, vec3(x, 0, z)), identityQuaternion, [0.15, 0.15, 0.15], 3, bgColor); } sendNotification("Cube ring spawned", false, 2); }, toolTip: "Spawns a ring of 12 cubes around your right hand." }),
            new ButtonInfo({ buttonText: "Spawn Hoverboard x5", isTogglable: false, method: () => { try { GTPlayer.method("SetHoverAllowed").invoke(true, true); for (let i = 0; i < 5; i++) { const offset = vec3((i - 2) * 0.6, 0, 0); const pos = Vector3.method("op_Addition", 2).invoke(rightHandTransform.method("get_position").invoke(), offset); FreeHoverboardManager.method("SendDropBoardRPC").invoke(pos, identityQuaternion, zeroVector, zeroVector, bgColor); } sendNotification("5 hoverboards spawned", false, 2); } catch (e: any) { sendNotification("Failed: " + e, false, 3); } }, toolTip: "Spawns 5 hoverboards in a row at your right hand." })
        ],

        [ // Soundboard [17]
            new ButtonInfo({ buttonText: "Exit Soundboard", method: () => { currentCategory = 0; currentPage = 0; }, isTogglable: false, toolTip: "Returns to main." }),

            new ButtonInfo({
                buttonText: "Refresh Sounds",
                isTogglable: false,
                method: () => {
                    soundEntries = [...builtinSounds];
                    soundboardClips = new Array(builtinSounds.length).fill(null);
                    soundboardSelectedIndex = 0;

                    const files = listSoundFiles();
                    if (files.length === 0) {
                        sendNotification("No audio files in " + SOUNDBOARD_DIR, false, 4);
                        return;
                    }

                    let queued = 0;
                    for (const filePath of files) {
                        const ext = getFileExtension(filePath);
                        if (!SOUNDBOARD_EXTENSIONS.includes(ext)) continue;

                        const displayName = getFileNameWithoutExtension(filePath);
                        soundEntries.push({ name: displayName, tapIndex: 8, filePath });
                        soundboardClips.push(null);
                        queued++;
                    }

                    if (queued === 0) {
                        sendNotification("No supported audio files. Use mp3, wav, ogg, aiff, or aif.", false, 5);
                    } else {
                        sendNotification("Loaded " + queued + " file(s) from soundboard folder.", false, 4);
                    }
                },
                toolTip: "Rescans the soundboard folder for new audio files."
            }),

            new ButtonInfo({
                buttonText: "Prev Sound",
                isTogglable: false,
                method: () => {
                    soundboardSelectedIndex = (soundboardSelectedIndex - 1 + soundEntries.length) % soundEntries.length;
                    const entry = soundEntries[soundboardSelectedIndex];
                    sendNotification("[" + (soundboardSelectedIndex + 1) + "/" + soundEntries.length + "] " + entry.name, false, 3);
                },
                toolTip: "Select previous sound."
            }),
            new ButtonInfo({
                buttonText: "Next Sound",
                isTogglable: false,
                method: () => {
                    soundboardSelectedIndex = (soundboardSelectedIndex + 1) % soundEntries.length;
                    const entry = soundEntries[soundboardSelectedIndex];
                    sendNotification("[" + (soundboardSelectedIndex + 1) + "/" + soundEntries.length + "] " + entry.name, false, 3);
                },
                toolTip: "Select next sound."
            }),
            new ButtonInfo({
                buttonText: "Sound Info",
                isTogglable: false,
                method: () => {
                    const entry = soundEntries[soundboardSelectedIndex];
                    sendNotification(
                        "[" + (soundboardSelectedIndex + 1) + "/" + soundEntries.length + "] "
                        + entry.name + (entry.filePath ? " | FILE" : " | BUILTIN tap=" + entry.tapIndex),
                        false,
                        5
                    );
                },
                toolTip: "Shows info about the currently selected sound."
            }),

            new ButtonInfo({
                buttonText: "Play (Server RPC)",
                isTogglable: false,
                method: () => {
                    if (time < soundboardDelay) return;
                    soundboardDelay = time + soundboardCooldown;
                    const entry = soundEntries[soundboardSelectedIndex];

                    if (entry.filePath) {
                        playFileClip(soundboardSelectedIndex, true);
                    } else {
                        try {
                            const pv = GorillaTagger.method("get_myVRRig").invoke().field("photonView").value;
                            pv.method("RPC", 4).invoke(
                                Il2Cpp.string("RPC_PlayHandTap"), 0,
                                Il2Cpp.array(SystemObject, [entry.tapIndex, false, 1.0])
                            );
                            sendAllOutgoing();
                            sendNotification("Server: " + entry.name, false, 2);
                        } catch (e: any) {
                            sendNotification("RPC err: " + e, false, 3);
                        }
                    }
                },
                toolTip: "Plays selected sound. File sounds load and play locally; builtin sounds RPC to all."
            }),
            new ButtonInfo({
                buttonText: "Play (Local Only)",
                isTogglable: false,
                method: () => {
                    if (time < soundboardDelay) return;
                    soundboardDelay = time + soundboardCooldown;
                    const entry = soundEntries[soundboardSelectedIndex];
                    if (entry.filePath) {
                        playFileClip(soundboardSelectedIndex, false);
                    } else {
                        try {
                            LocalRig.method("PlayHandTapLocal").invoke(entry.tapIndex, false, 1.0);
                            sendNotification("Local: " + entry.name, false, 2);
                        } catch (e: any) {
                            sendNotification("Local err: " + e, false, 3);
                        }
                    }
                },
                toolTip: "Plays selected sound locally only."
            }),
            new ButtonInfo({
                buttonText: "Play (All Rigs)",
                isTogglable: false,
                method: () => {
                    if (time < soundboardDelay) return;
                    soundboardDelay = time + soundboardCooldown;
                    const entry = soundEntries[soundboardSelectedIndex];
                    try {
                        const vrrigs = getVRRigs();
                        if (vrrigs) {
                            const total = getVRRigCount(vrrigs);
                            for (let i = 0; i < total; i++) {
                                const rig = getVRRigAt(vrrigs, i);
                                if (!rig || rig.handle.isNull()) continue;
                                try { rig.method("PlayHandTapLocal").invoke(entry.tapIndex, false, 1.0); } catch (_) {}
                            }
                        }
                        if (entry.filePath) playFileClip(soundboardSelectedIndex, false);
                        sendNotification("All rigs: " + entry.name, false, 2);
                    } catch (e: any) {
                        sendNotification("All-rig err: " + e, false, 3);
                    }
                },
                toolTip: "Fires PlayHandTapLocal on every VRRig and plays file locally."
            }),
            new ButtonInfo({
                buttonText: "Spam Sound",
                isTogglable: true,
                method: () => {
                    if (time < soundboardDelay) return;
                    soundboardDelay = time + soundboardCooldown;
                    const entry = soundEntries[soundboardSelectedIndex];
                    try {
                        const pv = GorillaTagger.method("get_myVRRig").invoke().field("photonView").value;
                        pv.method("RPC", 4).invoke(
                            Il2Cpp.string("RPC_PlayHandTap"), 0,
                            Il2Cpp.array(SystemObject, [entry.tapIndex, false, 1.0])
                        );
                        sendAllOutgoing();
                        if (entry.filePath) playFileClip(soundboardSelectedIndex, false);
                    } catch (_) {}
                },
                toolTip: "Continuously broadcasts selected sound to all players."
            }),
            new ButtonInfo({
                buttonText: "Target Sound (Gun)",
                isTogglable: true,
                method: () => {
                    if (!rightGrab || !rightTrigger) return;
                    if (time < soundboardDelay) return;
                    soundboardDelay = time + soundboardCooldown;
                    const entry = soundEntries[soundboardSelectedIndex];
                    const gunData = renderGun();
                    const ray = gunData.ray;
                    if (!ray || ray.handle.isNull()) return;
                    try {
                        const gunTarget = getComponentInParent(ray.method("get_collider").invoke(), VRRig);
                        if (!gunTarget || gunTarget.handle.isNull() || playerIsLocal(gunTarget)) return;
                        const targetPlayer = gunTarget.method("get_Creator").invoke();
                        const pv = GorillaTagger.method("get_myVRRig").invoke().field("photonView").value;
                        pv.method("RPC", 4).invoke(
                            Il2Cpp.string("RPC_PlayHandTap"), targetPlayer,
                            Il2Cpp.array(SystemObject, [entry.tapIndex, false, 1.0])
                        );
                        sendAllOutgoing();
                        if (entry.filePath) playFileClip(soundboardSelectedIndex, false);
                        sendNotification("Sound -> target: " + entry.name, false, 2);
                    } catch (e: any) {
                        sendNotification("Target sound err: " + e, false, 3);
                    }
                },
                toolTip: "Point grip and trigger at a player to fire sound directly at them."
            }),
            new ButtonInfo({
                buttonText: "Cycle All Sounds",
                isTogglable: true,
                method: () => {
                    if (frameCount % 60 !== 0) return;
                    soundboardSelectedIndex = (soundboardSelectedIndex + 1) % soundEntries.length;
                    const entry = soundEntries[soundboardSelectedIndex];
                    try {
                        const pv = GorillaTagger.method("get_myVRRig").invoke().field("photonView").value;
                        pv.method("RPC", 4).invoke(
                            Il2Cpp.string("RPC_PlayHandTap"), 0,
                            Il2Cpp.array(SystemObject, [entry.tapIndex, false, 1.0])
                        );
                        sendAllOutgoing();
                        if (entry.filePath) playFileClip(soundboardSelectedIndex, false);
                    } catch (_) {}
                },
                toolTip: "Auto-cycles through all sounds, broadcasting each every ~1s."
            }),

            new ButtonInfo({
                buttonText: "Mic Passthrough",
                isTogglable: true,
                enableMethod: () => {
                    try {
                        const UnityEngineMicModule = Il2Cpp.domain.assembly("UnityEngine.AudioModule").image;
                        const Microphone = UnityEngineMicModule.class("UnityEngine.Microphone");
                        const AudioSource = UnityEngineMicModule.class("UnityEngine.AudioSource");
                        const devices = Microphone.method("get_devices").invoke();
                        if (!devices || devices.length === 0) {
                            sendNotification("No mic devices found!", false, 3);
                            return;
                        }
                        micDeviceName = devices[0];
                        micClip = Microphone.method("Start").invoke(micDeviceName, true, 10, 44100);

                        const micObj = GameObject.new("SB_MicPassthrough");
                        let micParent = null;
                        try {
                            const headTransform = GorillaTagger.field("headTransform").value;
                            if (headTransform && !headTransform.handle.isNull()) micParent = headTransform;
                        } catch (_) {}
                        if (!micParent) micParent = leftHandTransform;
                        getTransform(micObj).method("SetParent").invoke(micParent, false);

                        micSource = addComponent(micObj, AudioSource);
                        micSource.method("set_clip").invoke(micClip);
                        micSource.method("set_loop").invoke(true);
                        micSource.method("set_spatialBlend").invoke(0.0);
                        micSource.method("set_volume").invoke(1.0);
                        micWaitFrames = 5;
                        sendNotification("Mic passthrough starting...", false, 3);
                    } catch (e: any) {
                        sendNotification("Mic err: " + e, false, 5);
                    }
                },
                disableMethod: () => {
                    try {
                        if (micSource && !micSource.handle.isNull()) {
                            micSource.method("Stop").invoke();
                            const UnityEngineMicModule = Il2Cpp.domain.assembly("UnityEngine.AudioModule").image;
                            const Microphone = UnityEngineMicModule.class("UnityEngine.Microphone");
                            if (micDeviceName != null) Microphone.method("End").invoke(micDeviceName);
                            Destroy(micSource.method("get_gameObject").invoke());
                            micSource = null;
                            micClip = null;
                        }
                        micPassthroughActive = false;
                        micWaitFrames = 0;
                        sendNotification("Mic passthrough OFF.", false, 2);
                    } catch (e: any) {
                        sendNotification("Mic stop err: " + e, false, 3);
                    }
                },
                toolTip: "Routes your Quest mic through a 2D AudioSource so everyone in the room hears you."
            }),
            new ButtonInfo({
                buttonText: "Mic Volume+",
                isTogglable: false,
                method: () => {
                    if (!micSource || micSource.handle.isNull()) {
                        sendNotification("Start Mic Passthrough first.", false, 2);
                        return;
                    }
                    const vol = Math.min((micSource.method("get_volume").invoke() as number) + 0.1, 2.0);
                    micSource.method("set_volume").invoke(vol);
                    sendNotification("Mic vol: " + vol.toFixed(1), false, 2);
                },
                toolTip: "Raises mic passthrough volume (max 2.0)."
            }),
            new ButtonInfo({
                buttonText: "Mic Volume-",
                isTogglable: false,
                method: () => {
                    if (!micSource || micSource.handle.isNull()) {
                        sendNotification("Start Mic Passthrough first.", false, 2);
                        return;
                    }
                    const vol = Math.max((micSource.method("get_volume").invoke() as number) - 0.1, 0.0);
                    micSource.method("set_volume").invoke(vol);
                    sendNotification("Mic vol: " + vol.toFixed(1), false, 2);
                },
                toolTip: "Lowers mic passthrough volume (min 0.0)."
            })
        ]
    ];

    let buttonMap: Map<string, ButtonInfo> = new Map();
    buttons.flat().forEach(button => {
        buttonMap.set(button.buttonText, button);
    });

    function getIndex(buttonText: string): ButtonInfo | undefined {
        return buttonMap.get(buttonText);
    }

    function getCategoryIndex(button: ButtonInfo): number | null {
        let ret: number | null = null;
        buttons.forEach((category, categoryIndex) => {
            category.forEach(categoryButton => {
                if (button == categoryButton) ret = categoryIndex;
            });
        });
        return ret;
    }

    function toggleFavorite(info: ButtonInfo) {
        if (info.buttonText == "Exit Favorite Mods") return;
        let exists = false;
        for (let index = 0; index < buttons[11].length; index++) {
            if (buttons[11][index].buttonText == info.buttonText) { exists = true; break; }
        }
        if (exists) {
            for (let index = 0; index < buttons[11].length; index++) {
                if (buttons[11][index].buttonText == info.buttonText) { buttons[11].splice(index, 1); break; }
            }
        } else {
            buttons[11].push(info);
        }
    }

    function loadEnabled() {
        buttons[12].splice(1);
        buttons.forEach((buttonList, index) => {
            if (index != 12 && index != 11) {
                buttonList.forEach(button => {
                    if (button.enabled) buttons[12].push(button);
                });
            }
        });
    }

    // ── Soundboard file loading ──────────────────────────────────────────────
    function getFileExtension(path: string): string {
        const lastDot = path.lastIndexOf(".");
        if (lastDot < 0) return "";
        return path.substring(lastDot + 1).toLowerCase();
    }

    function getFileNameWithoutExtension(path: string): string {
        const slash = path.lastIndexOf("/");
        const base = slash >= 0 ? path.substring(slash + 1) : path;
        const dot = base.lastIndexOf(".");
        return dot >= 0 ? base.substring(0, dot) : base;
    }

    function listSoundFiles(): string[] {
        const files: string[] = [];

        // Prefer System.IO so this works without the Java bridge.
        try {
            if (!Directory.method("Exists", 1).invoke(Il2Cpp.string(SOUNDBOARD_DIR))) {
                Directory.method("CreateDirectory", 1).invoke(Il2Cpp.string(SOUNDBOARD_DIR));
            }
            const array = Directory.method("GetFiles", 1).invoke(Il2Cpp.string(SOUNDBOARD_DIR));
            if (array) {
                const length = array.length;
                for (let i = 0; i < length; i++) {
                    const entry = typeof array.get === "function" ? array.get(i) : array[i];
                    if (entry != null) files.push(String(entry));
                }
            }
        } catch (_) {}

        // Java fallback for builds where System.IO is stripped.
        if (files.length === 0) {
            try {
                const JavaFile = Java.use("java.io.File");
                const dir = JavaFile.$new(SOUNDBOARD_DIR);
                if (!dir.exists()) dir.mkdirs();
                const javaFiles = dir.listFiles();
                if (javaFiles) {
                    const length = javaFiles.length;
                    for (let i = 0; i < length; i++) {
                        const file = javaFiles[i];
                        if (file && file.isFile()) files.push(file.getAbsolutePath().toString());
                    }
                }
            } catch (_) {}
        }

        return files;
    }

    function getOrCreateSoundboardSource(): any {
        if (soundboardAudioSource != null && !soundboardAudioSource.handle.isNull()) {
            return soundboardAudioSource;
        }
        try {
            const srcObj = GameObject.new("SB_FileSource");
            soundboardAudioSource = addComponent(srcObj, AudioSourceClass);
            soundboardAudioSource.method("set_spatialBlend").invoke(0.0);
            soundboardAudioSource.method("set_volume").invoke(1.0);
            soundboardAudioSource.method("set_loop").invoke(false);
            return soundboardAudioSource;
        } catch (_) {
            return null;
        }
    }

    function playFileClip(index: number, broadcast: boolean) {
        const entry = soundEntries[index];
        if (!entry || !entry.filePath) return;

        if (soundboardClips[index] != null && !soundboardClips[index].handle.isNull()) {
            const src = getOrCreateSoundboardSource();
            if (src) {
                src.method("set_clip").invoke(soundboardClips[index]);
                src.method("Play").invoke();
            }
            if (broadcast) broadcastTap(entry.tapIndex);
            sendNotification("Playing: " + entry.name, false, 2);
            return;
        }

        const fileUri = "file://" + entry.filePath;
        const ext = getFileExtension(entry.filePath);
        const audioTypeMap: Record<string, number> = { mp3: 13, wav: 20, ogg: 14, aiff: 2, aif: 2 };
        const audioType = audioTypeMap[ext] ?? 0;

        try {
            const UnityEngineNetworkingModule = Il2Cpp.domain.assembly("UnityEngine.UnityWebRequestAudioModule").image;
            const UWRM = UnityEngineNetworkingModule.class("UnityEngine.Networking.UnityWebRequestMultimedia");
            const req = UWRM.method("GetAudioClip", 2).invoke(Il2Cpp.string(fileUri), audioType);
            req.method("SendWebRequest").invoke();
            pendingClipRequests.push({ req, index, broadcast });
            sendNotification("Loading: " + entry.name, false, 2);
        } catch (e: any) {
            sendNotification("File load err, tap fallback: " + e, false, 3);
            try { LocalRig.method("PlayHandTapLocal").invoke(entry.tapIndex, false, 1.0); } catch (_) {}
        }
    }

    function broadcastTap(tapIndex: number) {
        try {
            const pv = GorillaTagger.method("get_myVRRig").invoke().field("photonView").value;
            pv.method("RPC", 4).invoke(
                Il2Cpp.string("RPC_PlayHandTap"), 0,
                Il2Cpp.array(SystemObject, [tapIndex, false, 1.0])
            );
            sendAllOutgoing();
        } catch (_) {}
    }

    function drainPendingClips() {
        if (pendingClipRequests.length === 0) return;
        const remaining: PendingClip[] = [];
        for (const pending of pendingClipRequests) {
            try {
                const isDone: boolean = pending.req.method("get_isDone").invoke();
                if (!isDone) { remaining.push(pending); continue; }

                const error: string = pending.req.method("get_error").invoke()?.toString() ?? "";
                if (error && error.length > 0) {
                    sendNotification("Clip load error: " + error, false, 4);
                    continue;
                }

                const handler = pending.req.method("get_downloadHandler").invoke();
                const clip = handler.method("get_audioClip").invoke();
                soundboardClips[pending.index] = clip;

                const src = getOrCreateSoundboardSource();
                if (src) {
                    src.method("set_clip").invoke(clip);
                    src.method("Play").invoke();
                }

                if (pending.broadcast) {
                    const entry = soundEntries[pending.index];
                    broadcastTap(entry.tapIndex);
                }
                sendNotification("Playing: " + soundEntries[pending.index].name, false, 2);
            } catch (_) {}
        }
        pendingClipRequests = remaining;
    }

    let soundboardAudioSource: any = null;
    interface PendingClip { req: any; index: number; broadcast: boolean; }
    let pendingClipRequests: PendingClip[] = [];

    // ── Menu render ─────────────────────────────────────────────────────────
    function renderMenu() {
        try {
            menu = createObject(zeroVector, identityQuaternion, [0.1, 0.3, 0.3825], 3, [0, 0, 0, 0]);
            Destroy(getComponent(menu, BoxCollider));
            const menuBackground = createObject([0.1, 0, 0], identityQuaternion, [0.1, 1, 1], 3, bgColor, getTransform(menu));
            Destroy(getComponent(menuBackground, BoxCollider));
            const canvasObject = createObject(zeroVector, identityQuaternion, oneVector, 3, [0, 0, 0, 0], getTransform(menu));
            const canvas = addComponent(canvasObject, Canvas);
            Destroy(getComponent(canvasObject, BoxCollider));
            const canvasScaler = addComponent(canvasObject, CanvasScaler);
            addComponent(canvasObject, GraphicRaycaster);
            canvas.method("set_renderMode").invoke(2);
            canvasScaler.method("set_dynamicPixelsPerUnit").invoke(1000.0);
            renderMenuText(canvasObject, menuName + `<color=grey>[</color><color=white>${currentPage + 1}</color><color=grey>]</color>`, textColor, [0.11, 0, 0.175]);
            if (time > notifactionResetTime) currentNotification = "";
            renderMenuText(canvasObject, currentNotification, textColor, [0.11, 0, 0.275]);
            const disconnectButton = createObject([0.1, 0.0, 0.225], identityQuaternion, [0.09, 0.9, 0.08], 3, buttonColor, getTransform(menu));
            disconnectButton.method("set_name").invoke(Il2Cpp.string("@Disconnect"));
            addComponent(disconnectButton, GorillaReportButton);
            getComponent(disconnectButton, BoxCollider).method("set_isTrigger").invoke(true);
            renderMenuText(canvasObject, "Disconnect", textColor, [0.11, 0, 0.225]);
            const returnButton = createObject([0.1, -0.175, -0.225], identityQuaternion, [0.09, 0.09, 0.09], 3, buttonColor, getTransform(menu));
            returnButton.method("set_name").invoke(Il2Cpp.string("@GlobalReturn"));
            addComponent(returnButton, GorillaReportButton);
            getComponent(returnButton, BoxCollider).method("set_isTrigger").invoke(true);
            renderMenuText(canvasObject, "<", textColor, [0.11, -0.175, -0.225]);
            const prevPageBtn = createObject([0.1, 0.2, 0], identityQuaternion, [0.09, 0.2, 0.9], 3, buttonColor, getTransform(menu));
            prevPageBtn.method("set_name").invoke(Il2Cpp.string("@PreviousPage"));
            addComponent(prevPageBtn, GorillaReportButton);
            getComponent(prevPageBtn, BoxCollider).method("set_isTrigger").invoke(true);
            renderMenuText(canvasObject, "<", textColor, [0.11, 0.2, 0]);
            const nextPageBtn = createObject([0.1, -0.2, 0], identityQuaternion, [0.09, 0.2, 0.9], 3, buttonColor, getTransform(menu));
            nextPageBtn.method("set_name").invoke(Il2Cpp.string("@NextPage"));
            addComponent(nextPageBtn, GorillaReportButton);
            getComponent(nextPageBtn, BoxCollider).method("set_isTrigger").invoke(true);
            renderMenuText(canvasObject, ">", textColor, [0.11, -0.2, 0]);
            let i = 0;
            const targetMods = buttons[currentCategory].slice(currentPage * 8).slice(0, 8);
            const favorited: string[] = [];
            buttons[11].forEach((buttonData) => { if (buttonData.buttonText != "Exit Favorite Mods") favorited.push(buttonData.buttonText); });
            const favTextColor: [number, number, number, number] = [Math.min(textColor[0] + 0.1, 1), Math.min(textColor[1] + 0.1, 1), Math.max(textColor[2] - 0.1, 0), textColor[3]];
            targetMods.forEach((buttonData) => {
                const button = createObject([0.105, 0, 0.13 - (i * 0.04)], identityQuaternion, [0.09, 0.9, 0.08], 3, buttonColor, getTransform(menu));
                button.method("set_name").invoke(Il2Cpp.string("@" + buttonData.buttonText));
                addComponent(button, GorillaReportButton);
                getComponent(button, BoxCollider).method("set_isTrigger").invoke(true);
                renderMenuText(canvasObject, buttonData.buttonText, favorited.includes(buttonData.buttonText) ? favTextColor : textColor, [0.11, 0, 0.13 - (i * 0.04)]);
                updateButtonColor(button, buttonData);
                i++;
            });
            getTransform(menu).method("set_localScale").invoke(Vector3.method("op_Multiply", 2).invoke(Vector3.method("op_Multiply", 2).invoke(getTransform(menu).method("get_localScale").invoke(), GTPlayer.field("nativeScale").value), menuscale));
            recenterMenu();
        } catch (error) {
            console.error("Error in renderMenu:", error);
            menu = null;
        }
    }

    function renderReference() {
        try {
            if (righthand) {
                reference = createObject(zeroVector, identityQuaternion, [0.01, 0.01, 0.01], 0, bgColor, leftHandTransform);
                referenceCollider = getComponent(reference, Collider);
                getTransform(reference).method("set_localPosition").invoke([0.01, -0.117, 0.05]);
                reference.method("set_layer").invoke(2);
                addComponent(reference, Rigidbody).method("set_isKinematic").invoke(true);
            } else {
                reference = createObject(zeroVector, identityQuaternion, [0.01, 0.01, 0.01], 0, bgColor, rightHandTransform);
                referenceCollider = getComponent(reference, Collider);
                getTransform(reference).method("set_localPosition").invoke([0.01, -0.117, 0.05]);
                reference.method("set_layer").invoke(2);
                addComponent(reference, Rigidbody).method("set_isKinematic").invoke(true);
            }
        } catch (error) {
            console.error("Error in renderReference:", error);
            reference = null;
            referenceCollider = null;
        }
    }

    function recenterMenu() {
        try {
            const menuTransform = getTransform(menu);
            if (menuTransform == null) return;
            let targetPos: any, targetRot: any;
            if (righthand) {
                targetPos = rightHandTransform.method("get_position").invoke();
                targetRot = Quaternion.method("op_Multiply", 2).invoke(rightHandTransform.method("get_rotation").invoke(), Quaternion.method("Euler").invoke(0, 0, 180));
            } else {
                targetPos = leftHandTransform.method("get_position").invoke();
                targetRot = Quaternion.method("op_Multiply", 2).invoke(leftHandTransform.method("get_rotation").invoke(), Quaternion.method("Euler").invoke(0, 0, 0));
            }
            if (LerpMenu) {
                const menuPos = menuTransform.method("get_position").invoke();
                const distance = Vector3.method("Distance").invoke(menuPos, zeroVector);
                if (distance < 1) {
                    menuTransform.method("set_position").invoke(targetPos);
                    menuTransform.method("set_rotation").invoke(targetRot);
                } else {
                    const newPos = Vector3.method("Lerp").invoke(menuPos, targetPos, deltaTime * 15);
                    menuTransform.method("set_position").invoke(newPos);
                    const newRot = Quaternion.method("Slerp").invoke(menuTransform.method("get_rotation").invoke(), targetRot, deltaTime * 15);
                    menuTransform.method("set_rotation").invoke(newRot);
                }
            } else {
                menuTransform.method("set_position").invoke(targetPos);
                menuTransform.method("set_rotation").invoke(targetRot);
            }
        } catch (error) {
            console.error("Error in recenterMenu:", error);
        }
    }

    let gunLocked = false;
    let lockTarget: any = null;
    let GunPointer: any = null;
    let GunLine: any = null;

    function renderGun(overrideLayerMask: any = null) {
        try {
            const StartPosition = rightHandTransform.method("get_position").invoke();
            const Direction = rightHandTransform.method("get_forward").invoke();
            const DirectionDivided = Vector3.method("op_Division", 2).invoke(Direction, 4);
            const rayStartPosition = Vector3.method("op_Addition", 2).invoke(StartPosition, DirectionDivided);
            const layerMask = overrideLayerMask || -3180559;
            const hits = Physics.method("RaycastAll", 4).invoke(rayStartPosition, Direction, 512.0, layerMask);
            let finalDistance = Infinity;
            let finalRay: any = null;
            const hitCount = hits ? hits.length : 0;
            for (let h = 0; h < hitCount; h++) {
                const hit = typeof hits.get === "function" ? hits.get(h) : hits[h];
                if (!hit) continue;
                const distance = Vector3.method("Distance").invoke(hit.method("get_point").invoke(), StartPosition);
                if (distance < finalDistance) {
                    finalRay = hit;
                    finalDistance = distance;
                }
            }

            let EndPosition: any = null;
            if (gunLocked) {
                EndPosition = getTransform(lockTarget).method("get_position").invoke();
            } else if (finalRay != null && !finalRay.handle.isNull()) {
                EndPosition = finalRay.method("get_point").invoke();
            }

            if (EndPosition == null || Vector3.method("op_Equality").invoke(EndPosition, zeroVector)) {
                const farDirection = Vector3.method("op_Multiply", 2).invoke(Direction, 512);
                EndPosition = Vector3.method("op_Addition", 2).invoke(StartPosition, farDirection);
            }

            if (GunLine == null) {
                const lineObj = createObject(zeroVector, identityQuaternion, oneVector, 0, [0, 0, 0, 0]);
                GunLine = addComponent(lineObj, LineRenderer);
            } else {
                GunLine.method("get_gameObject").invoke().method("SetActive").invoke(true);
            }

            if (GunPointer == null) {
                GunPointer = createObject(EndPosition, identityQuaternion, [0.1, 0.1, 0.1], 0, [1, 1, 1, 1]);
            }
            GunPointer.method("SetActive").invoke(true);
            const pointerTransform = getTransform(GunPointer);
            pointerTransform.method("set_position").invoke(EndPosition);
            const PointerRenderer = getComponent(GunPointer, Renderer);
            const material = PointerRenderer.method("get_material").invoke();
            material.method("set_shader").invoke(TextShader);
            material.method("set_color").invoke((gunLocked || rightTrigger) ? buttonPressedColor : buttonColor);
            const collider = getComponent(GunPointer, Collider);
            if (collider != null) Destroy(collider);

            const lineMaterial = GunLine.method("get_material").invoke();
            lineMaterial.method("set_shader").invoke(TextShader);
            GunLine.method("set_startColor").invoke(bgColor);
            GunLine.method("set_endColor").invoke(bgColor);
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
                    const Position = Vector3.method("Lerp").invoke(StartPosition, EndPosition, t);
                    const randomValue = Math.random();
                    let offset = zeroVector;
                    if (randomValue > 0.75) {
                        offset = vec3((Math.random() * 0.2) - 0.1, (Math.random() * 0.2) - 0.1, (Math.random() * 0.2) - 0.1);
                    }
                    const finalPosition = Vector3.method("op_Addition", 2).invoke(Position, offset);
                    GunLine.method("SetPosition").invoke(i, finalPosition);
                }
                GunLine.method("SetPosition").invoke(Step - 1, EndPosition);
            }
            return { ray: finalRay, gunPointer: GunPointer };
        } catch (error) {
            console.error("Error in renderGun:", error);
            return { ray: null, gunPointer: null };
        }
    }

    const ButtonActivation = GorillaReportButton.method("OnTriggerEnter");
    ButtonActivation.implementation = function (collider: any) {
        try {
            const nameObj = this.method("get_name").invoke();
            if (!nameObj || nameObj.handle.isNull()) return this.method("OnTriggerEnter").invoke(collider);
            const rawName = nameObj.toString();
            const atIndex = rawName.indexOf("@");
            if (atIndex === -1) return this.method("OnTriggerEnter").invoke(collider);
            let goName = rawName.substring(atIndex + 1);
            if (goName.endsWith("\"")) goName = goName.slice(0, -1);
            const _time = Time.method("get_time").invoke();
            if (_time > buttonClickDelay) {
                buttonClickDelay = _time + 0.2;
                const button = getIndex(goName);
                playButtonSound();
                if (button) {
                    if (leftGrab) {
                        toggleFavorite(button);
                        reloadMenu();
                    } else {
                        if (button.isTogglable) {
                            button.enabled = !button.enabled;
                            reloadMenu();
                            if (button.enabled) {
                                if (button.toolTip && buttonNotifications) sendNotification("<color=grey>[</color><color=green>ENABLE</color><color=grey>]</color> " + button.toolTip, false);
                                button.enableMethod?.();
                            } else {
                                if (button.toolTip && buttonNotifications) sendNotification("<color=grey>[</color><color=red>DISABLE</color><color=grey>]</color> " + button.toolTip, false);
                                button.disableMethod?.();
                            }
                        } else {
                            reloadMenu();
                            if (button.toolTip && buttonNotifications) sendNotification("<color=grey>[</color><color=green>ENABLE</color><color=grey>]</color> " + button.toolTip, false);
                            button.method?.();
                        }
                        if (getCategoryIndex(button) == 12 && !enabledRecent) loadEnabled();
                    }
                }
            }
            return;
        } catch (error) {
            console.error("Error in ButtonActivation:", error);
            return this.method("OnTriggerEnter").invoke(collider);
        }
    };

    const VRRigOnDisable = VRRig.method("OnDisable");
    VRRigOnDisable.implementation = function () {
        if (this.handle.equals(LocalRig.handle)) return;
        return this.method("OnDisable").invoke();
    };

    try {
        const SendReport = MonkeAgent.method("SendReport", 3);
        SendReport.implementation = function (reason: any, userId: any, nickName: any) {
            if (antiReportEnabled) return;
            return SendReport.invoke(reason, userId, nickName);
        };
    } catch (_) {
        // Older builds don't expose the three-argument overload.
    }

    // Custom boards
    {
        let boardIndex = 0;
        const forest = getTransform(getObject("Environment Objects/LocalObjects_Prefab/TreeRoom"));
        const childCount = forest.method("get_childCount").invoke();
        for (let i = 0; i < childCount; i++) {
            const child = forest.method("GetChild").invoke(i);
            const gameObject = child.method("get_gameObject").invoke();
            if (gameObject.method("get_name").invoke().toString().includes("UnityTempFile")) {
                boardIndex++;
                if (boardIndex == 6) {
                    boardMaterial = Material.new();
                    Material.method("CreateWithShader").invoke(boardMaterial, UberShader);
                    getComponent(gameObject, Renderer).method("set_material").invoke(boardMaterial);
                    boardMaterial.method("set_color").invoke(bgColor);
                    break;
                }
            }
        }

        let modCount = 0;
        buttons.forEach((category, categoryIndex) => {
            if (categoryIndex == 12) {
                modCount += 1;
            } else {
                modCount += category.length;
            }
        });

        const motdTitle = getComponent(getObject("Environment Objects/LocalObjects_Prefab/TreeRoom/motdHeadingText"), TextMeshPro);
        motdTitle.method("set_text").invoke(Il2Cpp.string("Thanks for using Lilbobs Client"));
        const motdText = getComponent(getObject("Environment Objects/LocalObjects_Prefab/TreeRoom/motdBodyText"), TextMeshPro);
        motdText.method("set_fontSize").invoke(100);
        motdText.method("set_text").invoke(Il2Cpp.string(`Lilbobs Client v${version} - Combined Edition\nYellow theme active | ${modCount} mods loaded`));
    }

    const LateUpdate = GTPlayer.method("LateUpdate");
    LateUpdate.implementation = function () {
        leftPrimary = ControllerInputPoller.field("leftControllerPrimaryButton").value;
        leftSecondary = ControllerInputPoller.field("leftControllerSecondaryButton").value;
        rightPrimary = ControllerInputPoller.field("rightControllerPrimaryButton").value;
        rightSecondary = ControllerInputPoller.field("rightControllerSecondaryButton").value;
        leftGrab = ControllerInputPoller.field("leftGrab").value;
        rightGrab = ControllerInputPoller.field("rightGrab").value;
        leftTrigger = ControllerInputPoller.field("leftControllerIndexFloat").value > 0.5;
        rightTrigger = ControllerInputPoller.field("rightControllerIndexFloat").value > 0.5;

        deltaTime = Time.method("get_deltaTime").invoke();
        time = Time.method("get_time").invoke();
        frameCount++;
        drainPendingClips();

        if ((righthand && rightSecondary) || (!righthand && leftSecondary)) {
            if (currentNotification != "" && time > notifactionResetTime) reloadMenu();
            if (menu == null) {
                renderMenu();
            } else {
                recenterMenu();
            }
        } else {
            if (menu != null) {
                Destroy(menu);
                menu = null;
            }
        }

        if (menu == null) {
            if (reference != null) {
                Destroy(reference);
                reference = null;
            }
        } else {
            if (reference == null) {
                renderReference();
            }
        }

        try {
            if (GunPointer != null) {
                if (!(GunPointer.method("get_activeSelf").invoke())) {
                    Destroy(GunPointer);
                    GunPointer = null;
                } else {
                    GunPointer.method("SetActive").invoke(false);
                }
            }
            if (GunLine != null) {
                const lineObj = GunLine.method("get_gameObject").invoke();
                if (lineObj != null) {
                    if (!(lineObj.method("get_activeSelf").invoke())) {
                        Destroy(lineObj);
                        GunLine = null;
                    } else {
                        lineObj.method("SetActive").invoke(false);
                    }
                }
            }
        } catch (_) {}

        if (micWaitFrames > 0) {
            micWaitFrames--;
            if (micWaitFrames === 0 && micSource != null && !micSource.handle.isNull()) {
                try {
                    micSource.method("Play").invoke();
                    micPassthroughActive = true;
                    sendNotification("Mic passthrough ON - everyone hears you!", false, 3);
                } catch (_) {}
            }
        }

        // Tag All processes one target every 15 frames. The rig is moved,
        // flushed, reported, restored, then flushed again inside reportTagOnRig.
        if (tagAllState.active) {
            if (tagAllState.targets.length === 0) {
                tagAllState.active = false;
            } else {
                tagAllState.frameDelay++;
                if (tagAllState.frameDelay >= 15) {
                    tagAllState.frameDelay = 0;
                    if (tagAllState.currentIndex < tagAllState.targets.length) {
                        const target = tagAllState.targets[tagAllState.currentIndex];
                        if (reportTagOnRig(target.rig)) {
                            tagAllState.taggedCount++;
                        } else {
                            tagAllState.failedCount++;
                        }
                        tagAllState.currentIndex++;
                    } else {
                        const tagged = tagAllState.taggedCount;
                        const failed = tagAllState.failedCount;
                        tagAllState.active = false;
                        tagAllState.targets = [];
                        sendNotification("Tag All done: " + tagged + " tagged, " + failed + " failed.", false, 4);
                    }
                }
            }
        }

        buttons.flat().filter(button => button.enabled).forEach(button => {
            if (button.method) {
                try {
                    button.method();
                } catch (error: any) {
                    console.error(`Error executing method for button '${button.buttonText || 'unnamed'}':`, error);
                }
            }
        });

        return LateUpdate.invoke();
    };

    console.log(`
     _     _ _     _
    | |   (_) |   | |
    | |    _| |__ | |__  _   _
    | |   | | '_ \\| '_ \\| | | |
    | |___| | |_) | |_) | |_| |
    |_____|_|_.__/|_.__/ \\__, |
                          __/ |
                         |___/
    Lilbobs Client v${version} - Combined Edition
    Yellow theme active | ${buttons.flat().length} total mods
`);
}

let bootAttempts = 0;
function boot(): void {
    bootAttempts++;
    try {
        Il2Cpp.perform(main).catch((error: any) => {
            console.error(`[lilbobs] game not ready yet (attempt ${bootAttempts}), retrying in 3s: ${error}`);
            setTimeout(boot, 3000);
        });
    } catch (error: any) {
        console.error(`[lilbobs] game not ready yet (attempt ${bootAttempts}), retrying in 3s: ${error}`);
        setTimeout(boot, 3000);
    }
}

console.log("[lilbobs] script loaded - waiting for the game to start...");
boot();
