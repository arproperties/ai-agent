#!/usr/bin/env bash
# The app on a phone that is not there: installed, allowed, looked at, locked, swiped away, rung, restarted, signed out.
# Each step is one line in out/trial.txt. Runs in .github/workflows/phone.yml, with the emulator up.
#   run.sh <trial.apk> <real.apk>
cd "$(dirname "$0")/.."
OUT=out; mkdir -p $OUT; T=$OUT/trial.txt; L=$OUT/server.txt; : > $T
APP=co.jnrpro.staff
ok() { echo "PASS  $*" | tee -a $T; }
no() { echo "FAIL  $*" | tee -a $T; }
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }
place() { adb emu geo fix "$2" "$1" >/dev/null; } # lat lng
count() { grep -c "$1" $L; }
# waits until the log has more lines like $1 than $2, for $3 seconds
more() { for _ in $(seq "$3"); do [ "$(count "$1")" -gt "$2" ] && return 0; sleep 1; done; return 1; }
noted() { for _ in $(seq "$2"); do adb shell dumpsys notification --noredact | grep -q "$1" && return 0; sleep 1; done; return 1; }

# What the page says: only to somebody who asked before, so the first time there is nothing. $1: what to look for.
reads() { for _ in 1 2 3 4 5; do adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml > $OUT/ui.xml; grep -qiE "$1" $OUT/ui.xml && return 0; sleep 4; done; return 1; }

# A phone whose browser part is older than the site can do with: it is told what to update, and that is all there is to try.
WEB=$(adb shell dumpsys webviewupdate | grep -m1 "Current WebView package" | grep -oE ', [0-9]+' | tr -d ', ')
echo "      WebView $WEB" >> $T
if [ "$WEB" -lt "$(grep -oE '"minWebViewVersion": [0-9]+' capacitor.config.json | grep -oE '[0-9]+')" ]; then
  echo "an old one" > $L
  adb install -r "$2" > $OUT/install.txt 2>&1 && ok "it installs" || no "it does not install"
  adb shell am start -W -n $APP/.MainActivity >/dev/null; sleep 12
  reads "Android System WebView" && ok "an old phone is told what to update" || no "an old phone is told nothing"
  shot 1-old
  ! grep -q '^FAIL' $T; exit
fi

node trial/server.mjs > $L 2>&1 & SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
sleep 2
adb logcat -c
adb install -r "$1" > $OUT/install.txt 2>&1 && ok "it installs, signed by sign.mjs" || no "it does not install: $(tail -1 $OUT/install.txt)"
for p in ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION POST_NOTIFICATIONS; do adb shell pm grant $APP android.permission.$p; done
place 30.0800 -94.1000
# Opened with no signal: it says so, and comes by itself when there is one.
adb shell cmd connectivity airplane-mode enable; sleep 4
adb shell am start -W -n $APP/.MainActivity >/dev/null; sleep 6
reads "No internet" && ok "opened without a signal: it says so" || no "opened without a signal, it does not say so"
shot 0-nosignal
adb shell cmd connectivity airplane-mode disable
more 'PAGE path' 0 90 && ok "the signal is back: it opens by itself" || no "the signal is back, and it stays shut"
more 'PAGE following' 0 60 && ok "the page finds the app around it, and starts the location" || no "the page did not start the location"
for _ in 1 2 3 4 5; do place 30.0801 -94.1000; sleep 2; done
more 'WHERE trial-key' 0 60 && ok "the phone itself says where it is, with its key" || no "nothing came from the phone"
more 'PAGE heard' 0 20 && ok "and the open page hears it too" || no "the page heard nothing"
noted "Your location is on while you work" 10 && ok "the phone shows that its location is on" || no "no line at the top of the phone"
shot 1-open

# Two more places each time, in 150 seconds: an emulated phone's own GPS says where it is every 30 to 60.
adb shell input keyevent KEYCODE_HOME; adb shell input keyevent KEYCODE_SLEEP; sleep 5
n=$(count 'WHERE trial-key')
( for i in $(seq 1 75); do place "30.09$(printf %02d $i)" -94.1000; sleep 2; done ) & MOVES=$!
more 'WHERE trial-key' $((n + 1)) 150 && ok "locked, screen off: it goes on ($(( $(count 'WHERE trial-key') - n )) places)" || no "locked: it stopped"
kill $MOVES 2>/dev/null; wait $MOVES 2>/dev/null
# In a pocket for a while Android saves power, and cuts off every app that nobody let stay awake. This one shows that it is on.
adb shell dumpsys battery unplug; adb shell dumpsys deviceidle force-idle light | head -1 >> $T; adb shell dumpsys deviceidle whitelist | grep -q "user.*$APP" && no "the phone was told to leave it awake" || true
n=$(count 'WHERE trial-key')
( for i in $(seq 1 75); do place "30.13$(printf %02d $i)" -94.1000; sleep 2; done ) & MOVES=$!
more 'WHERE trial-key' $((n + 1)) 150 && ok "the phone saves power: it goes on ($(( $(count 'WHERE trial-key') - n )) places)" || no "the phone saves power: it stopped"
kill $MOVES 2>/dev/null; wait $MOVES 2>/dev/null
adb shell dumpsys deviceidle unforce >/dev/null; adb shell dumpsys battery reset

away() { # its window, swiped away
  TASK=$(adb shell dumpsys activity recents | grep -oE "Task\{[^}]*$APP[^}]*" | grep -oE '#[0-9]+' | head -1 | tr -d '#')
  adb shell am stack remove "$TASK" 2>&1 | head -2; sleep 4
}
adb shell input keyevent KEYCODE_WAKEUP; adb shell wm dismiss-keyguard; sleep 2
away
adb shell dumpsys activity activities | grep -q "ActivityRecord.*$APP" && no "the window is still there" || ok "swiped away: its window is gone"
n=$(count 'WHERE trial-key')
( for i in $(seq 1 75); do place "30.10$(printf %02d $i)" -94.1000; sleep 2; done ) & MOVES=$!
more 'WHERE trial-key' $((n + 1)) 150 && ok "closed: it goes on ($(( $(count 'WHERE trial-key') - n )) places)" || no "closed: it stopped"
curl -s -d '{"title":"New job · 204","body":"Plumbing, Pine Hill","url":"/work","tag":"job-1","loud":true}' localhost:8080/note >/dev/null
noted "New job · 204" 45 && ok "closed: a new job shows and rings" || no "closed: the job did not show"
adb shell dumpsys notification --noredact | grep -A25 "New job · 204" | grep -oE "channel=[a-z]+|mSound=[^ ]+|importance=[0-9]" | sort -u | tr '\n' ' ' >> $T; echo >> $T
adb shell cmd statusbar expand-notifications; sleep 2; shot 2-rings
kill $MOVES 2>/dev/null; wait $MOVES 2>/dev/null
adb shell cmd statusbar collapse

# Android ends an app for reasons of its own. Root is only here to do what Android does.
adb root >/dev/null 2>&1; sleep 3; adb wait-for-device
ends() { adb shell kill -9 "$(adb shell pidof $APP)"; sleep 1; }
moves() { ( for i in $(seq 1 90); do place "30.$1$(printf %02d "$i")" -94.1000; sleep 2; done ) & MOVES=$!; }
still() { kill $MOVES 2>/dev/null; wait $MOVES 2>/dev/null; }
ends
noted "Location is off" 100 && ok "ended by Android, not allowed all the time: it asks to be opened" || no "ended by Android, not allowed all the time: it says nothing"
adb shell pm grant $APP android.permission.ACCESS_BACKGROUND_LOCATION
n=$(count 'PAGE following'); adb shell am start -W -n $APP/.MainActivity >/dev/null
more 'PAGE following' "$n" 40 && ok "opened, it goes on" || no "opened, it does not go on"
sleep 3; adb shell dumpsys notification --noredact | grep -q "Location is off" && no "it still says that the location is off" || ok "and no longer says that it is off"
adb shell dumpsys jobscheduler | grep -q "$APP/.Watch" && ok "it looks after itself every quarter of an hour" || no "it does not look after itself"
away; OLD=$(adb shell pidof $APP); n=$(count 'WHERE trial-key')
# Android's own page viewer asks Google for fonts, and Android ends whoever does when Google's part ends. The location has to go on.
adb shell kill -9 "$(adb shell pidof com.google.android.gms.persistent)"; moves 10
if more 'WHERE trial-key' $((n + 1)) 170; then [ "$(adb shell pidof $APP)" = "$OLD" ] && ok "Google's part of the phone ended: the app stays, the location goes on" || ok "Google's part of the phone ended: the app is back by itself, the location goes on"
else no "Google's part of the phone ended, and the location with it"; fi
still
n=$(count 'WHERE trial-key'); ends; moves 11
more 'WHERE trial-key' $((n + 1)) 170 && ok "ended by Android, allowed all the time: it comes back by itself ($(( $(count 'WHERE trial-key') - n )) places)" || no "ended by Android: it does not come back"
still
# Stopped for good, as by a phone that was off; then what Android says to every app once it is on. With that word a phone also
# gives the app ten seconds in which it may start its location; sent from here the word comes without them, so they are given by hand.
adb shell am force-stop $APP; sleep 3; n=$(count 'WHERE trial-key')
adb shell cmd deviceidle tempwhitelist -d 10000 $APP >/dev/null
adb shell am broadcast -a android.intent.action.BOOT_COMPLETED --include-stopped-packages -p $APP >/dev/null; moves 12
more 'WHERE trial-key' "$n" 120 && ok "the phone was off and on: it starts by itself" || no "the phone was off and on: it does not start"
still
n=$(count 'PAGE following')
adb shell am start -W -n $APP/.MainActivity --es path /work >/dev/null
more 'PAGE path /work' 0 40 && ok "a tapped notice opens its page" || no "the notice did not open its page"
more 'PAGE following' "$n" 40 && ok "opened again, it goes on" || no "opened again, it did not start"

# It asks for "all the time" once, saying why; the phone's own settings come next.
adb shell pm revoke $APP android.permission.ACCESS_BACKGROUND_LOCATION; sleep 2
adb shell am start -W -n $APP/.MainActivity --es path /ask >/dev/null
reads "Pick the first one" && ok "it says what to pick" || no "it does not say what to pick"
shot 4-ask
XY=$(tr '>' '\n' < $OUT/ui.xml | grep -i 'text="ok"' | grep -oE 'bounds="[^"]+"' | grep -oE '[0-9]+' | tr '\n' ' ' | awk '{print int(($1+$3)/2), int(($2+$4)/2)}')
adb shell input tap $XY; sleep 5; shot 5-allow
adb shell dumpsys activity activities | grep -E "ResumedActivity" | grep -qi "permission" && ok "and the phone's own settings open" || no "the phone's own settings do not open"
n=$(count 'PAGE following'); adb shell input keyevent KEYCODE_BACK
more 'PAGE following' "$n" 30 && ok "back from there, it goes on" || no "back from there, it does not go on"

curl -s -X POST localhost:8080/end >/dev/null
noted "Sign in" 45 && ok "the sign-in ended: it says so" || no "the sign-in ended, and it says nothing"
sleep 3; n=$(count 'ASKED'); sleep 25; [ "$(count 'ASKED')" -eq "$n" ] && ok "and asks no more" || no "it goes on asking"
adb logcat -d > $OUT/logcat.txt; grep -A12 "Process: $APP" $OUT/logcat.txt | head -12 >> $T
# Only this app counts: the tool that reads the screen for the trial falls over by itself at times.
grep -q "AndroidRuntime.*Process: $APP" $OUT/logcat.txt && no "it crashed" || ok "it never crashed"
adb uninstall $APP >/dev/null

# The real one, as staff get it: it opens jnrpro.co at its sign-in.
adb install -r "$2" >/dev/null 2>&1
adb shell am start -W -n $APP/.MainActivity >/dev/null; sleep 20; shot 3-real
reads 'sign in|password' && ok "the real app opens jnrpro.co at the sign-in" || no "the real app does not show the sign-in"
adb shell dumpsys package $APP | grep -E "versionCode|versionName" | tr -s ' ' >> $T
! grep -q '^FAIL' $T
