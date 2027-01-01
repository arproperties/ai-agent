#!/usr/bin/env bash
# The tenants' app on a phone that is not there: installed, opened, looked at, left and opened again. Each step is one line
# in out/trial.txt. Runs in .github/workflows/tenant.yml, with the emulator up. The key is a thrown-away one, so Chrome
# shows the address on top here; signed with the office's key it does not (client/public/.well-known).
cd "$(dirname "$0")"
OUT=out; T=$OUT/trial.txt; : > $T; APP=co.jnrpro.tenant; BAD=0
ok() { echo "PASS  $*" | tee -a $T; }
no() { echo "FAIL  $*" | tee -a $T; BAD=1; }
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }
top() { adb shell dumpsys activity activities | grep -m3 -E "topResumedActivity|ResumedActivity"; }
# Chrome's own first questions (who signs in, notices) come before any page on a new phone: answered as "no".
adb shell 'echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line' || true
adb shell am set-debug-app --persistent com.android.chrome >/dev/null 2>&1 || true
adb install -r trial.apk >/dev/null && ok "installs" || no "installs"
adb shell pm list packages | grep -q com.android.chrome && echo "      Chrome $(adb shell dumpsys package com.android.chrome | grep -m1 versionName)" | tee -a $T
adb logcat -c
adb shell monkey -p $APP -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 4; shot 1-start
for _ in $(seq 20); do adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > $OUT/ui.xml; grep -qiE "jnrpro|Tenant portal|Email" $OUT/ui.xml && break; sleep 3; done
shot 2-open; top | tee -a $T
grep -qiE "jnrpro|Tenant portal" $OUT/ui.xml && ok "shows the portal" || no "shows the portal"
adb shell input keyevent HOME; sleep 2
adb shell monkey -p $APP -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 6; shot 3-again
adb logcat -d > $OUT/log-all.txt; grep -E "FATAL EXCEPTION|Process: $APP" -A12 $OUT/log-all.txt > $OUT/crash.txt; rm $OUT/log-all.txt
grep -q "$APP" $OUT/crash.txt && no "never stops by itself" || ok "never stops by itself"
exit $BAD
