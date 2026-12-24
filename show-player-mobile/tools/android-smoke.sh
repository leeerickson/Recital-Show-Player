#!/bin/bash
# Android smoke test (CI, inside the emulator runner): installs the APK, opens the app, and checks that the show
# page started with the native plugins and no page errors. Leaves android-smoke.png and android-logcat.txt.
set -u
APK=$(ls dist/*.apk | head -1)
adb install -r "$APK" || exit 1
adb logcat -c
adb shell am start -n com.streamingidiot.showplayer/.MainActivity || exit 1
for i in $(seq 1 45); do
  sleep 2
  if adb logcat -d | grep -q '\[phone\] ready'; then break; fi
done
sleep 4
adb exec-out screencap -p > android-smoke.png
adb logcat -d > android-logcat.txt
grep -E 'Capacitor/Console|chromium' android-logcat.txt | tail -60
fail=0
grep -q '\[phone\] ready android .* native=true App=true KeepAwake=true Filesystem=true Browser=true SIDanceFolder=true' android-logcat.txt || { echo 'FAIL the show page did not start with its native plugins'; fail=1; }
if grep -E 'Capacitor/Console' android-logcat.txt | grep -Eiq 'Uncaught|Refused to|Content Security Policy|\[show\].*(error|rejection)'; then echo 'FAIL errors on the page:'; grep -E 'Capacitor/Console' android-logcat.txt | grep -Ei 'Uncaught|Refused to|Content Security Policy|\[show\].*(error|rejection)' | head; fail=1; fi
# the back button must not close the app
adb shell input keyevent 4; sleep 2
adb shell pidof com.streamingidiot.showplayer >/dev/null || { echo 'FAIL the back button closed the app'; fail=1; }
[ $fail = 0 ] && echo 'PASS the app starts on Android with its plugins and no page errors; back keeps it running'
exit $fail
