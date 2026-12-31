#!/usr/bin/env bash
# Runs under reactivecircus/android-emulator-runner: the emulator is already
# booted when this starts. What it does, in order:
#   1. adb root - the google_apis image is userdebug, so root is one command
#   2. frida-server for the emulator's own ABI, pushed and started as root
#   3. the frida-il2cpp-bridge bundle the menu needs (Il2Cpp is its global)
#   4. the game, if APK_URL was given on the workflow dispatch
#   5. the menu attached with frida, for a fixed time
#   6. the menu's own on-device log pulled back for upload
set -u

echo "::group::device"
adb devices
adb shell getprop ro.build.version.release
adb shell getprop ro.product.cpu.abi
adb root
sleep 2
adb shell id
echo "::group::end"

echo "::group::frida-server"
FRIDA_TAG=$(curl -s https://api.github.com/repos/frida/frida/releases/latest | grep -m1 '"tag_name"' | cut -d '"' -f4)
echo "frida release: $FRIDA_TAG"
ASSET=$(curl -s "https://api.github.com/repos/frida/frida/releases/tags/$FRIDA_TAG" \
  | grep -o "\"browser_download_url\": *\"[^\"]*android-x86_64[^\"]*\"" \
  | grep -v devkit | head -1 | cut -d '"' -f4)
echo "asset: $ASSET"
curl -L -o /tmp/frida-server.xz "$ASSET"
unxz -f /tmp/frida-server.xz
adb push /tmp/frida-server /data/local/tmp/frida-server
adb shell chmod 755 /data/local/tmp/frida-server
adb shell "nohup /data/local/tmp/frida-server >/dev/null 2>&1 &"
sleep 3
adb shell "ps -A | grep frida" || true
echo "::group::end"

echo "::group::frida bridge"
npm init -y >/dev/null 2>&1
npm i --no-audit --no-fund frida-il2cpp-bridge frida-compile >/dev/null 2>&1 || true
if [ ! -d node_modules/frida-il2cpp-bridge ]; then
  npm i --no-audit --no-fund frida-il2cpp-bridge frida-compile >/dev/null 2>&1
fi
echo 'import "frida-il2cpp-bridge";' > bridge-entry.ts
npx frida-compile bridge-entry.ts -o bridge.js
ls -la bridge.js
pip install --quiet --break-system-packages frida-tools 2>/dev/null || pip install --quiet frida-tools
export PATH="$HOME/.local/bin:$PATH"
frida --version || true
echo "::group::end"

echo "::group::game install"
if [ -n "${APK_URL:-}" ]; then
  curl -L -o /tmp/gt.apk "$APK_URL"
  ls -la /tmp/gt.apk
  adb install -r /tmp/gt.apk || echo "install failed"
  adb shell pm list packages | grep -i AnotherAxiom || true
else
  echo "no APK_URL given - boot/root/frida only"
fi
echo "::group::end"

echo "::group::attach the menu"
if adb shell pm list packages | grep -q com.AnotherAxiom.GorillaTag; then
  # the menu is a Frida script that needs the il2cpp bridge as a global
  timeout 240 frida -U -f com.AnotherAxiom.GorillaTag \
    -l bridge.js -l lilbobsclient.js --runtime=v8 -o frida.out >/dev/null 2>&1 || true
  cat frida.out 2>/dev/null | head -200 || true
else
  echo "game not installed"
fi
echo "::group::end"

echo "::group::pull logs"
mkdir -p artifacts
adb logcat -d > artifacts/logcat.txt 2>&1 || true
adb shell cat /storage/emulated/0/Android/data/com.AnotherAxiom.GorillaTag/files/lilbobs-log.txt \
  > artifacts/lilbobs-log.txt 2>&1 || true
adb shell cat /storage/emulated/0/Android/data/com.AnotherAxiom.GorillaTag/files/lilbobs-crash.txt \
  > artifacts/lilbobs-crash.txt 2>&1 || true
cp frida.out artifacts/frida.out 2>/dev/null || true
ls -la artifacts
echo "::group::end"
