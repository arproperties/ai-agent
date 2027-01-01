# A new worker's first minutes, through the phone's own questions: part of run.sh, which has the emulator and the server up.
# The page is the app's real location screen (client/trial). Nothing is allowed beforehand; every yes is a tap, as a person does it.
#   . gate.sh <trial.apk>
screen() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml 2>/dev/null | tr '>' '\n' > $OUT/ui.txt; }
# Taps what has exactly this on it. $1: the words, a pattern; $2: what kind of thing, when the same words are there twice.
tap() {
  for _ in $(seq 8); do
    screen
    XY=$(grep -iE "(text|content-desc)=\"($1)\"" $OUT/ui.txt | grep -E "class=\"[^\"]*${2:-}\"" | head -1 | grep -oE 'bounds="[^"]+"' | grep -oE '[0-9]+' | tr '\n' ' ' | awk 'NF==4 {print int(($1+$3)/2), int(($2+$4)/2)}')
    [ -n "$XY" ] && { adb shell input tap $XY; return 0; }
    sleep 2
  done
  no "nothing to tap that says: $1"; cp $OUT/ui.txt "$OUT/no-$(echo "$1" | tr -cd 'a-zA-Z' | head -c 20).txt"; shot "no-$(echo "$1" | tr -cd 'a-zA-Z' | head -c 20)"; return 1
}
front() { for _ in $(seq 8); do adb shell dumpsys activity activities | grep -E "ResumedActivity" | grep -qi "$1" && return 0; sleep 1; done; return 1; }
may() { adb shell dumpsys package $APP | grep "$1" | grep -q "granted=true"; }
opens() { adb shell am start -W -n $APP/.MainActivity >/dev/null; }
fresh() { # as just installed, and signed in
  adb shell am force-stop $APP; adb shell pm clear $APP >/dev/null; sleep 2
  n=$(count 'PAGE gate signed out'); opens; more 'PAGE gate signed out' "$n" 40 || no "the sign-in does not come"
  n=$(count 'PAGE gate signed in now'); tap "Sign me in" Button; more 'PAGE gate signed in now' "$n" 15 || no "it does not sign in"
}
BACK() { adb shell input keyevent KEYCODE_BACK; }

adb logcat -c; adb install -r "$1" >/dev/null 2>&1; place 30.1500 -94.1000
fresh
more 'PAGE gate Turn on your location' 0 20 && ok "signed in: it asks for the location" || no "signed in, and it does not ask"
shot 6-ask
# Android may end the app at any moment, and does when somebody changes a permission: three seconds after the sign-in.
sleep 3; n=$(count 'PAGE gate signed in$'); adb shell kill -9 "$(adb shell pidof $APP)"; sleep 2; opens
more 'PAGE gate signed in$' "$n" 30 && ok "ended right after the sign-in: still signed in" || no "ended right after the sign-in: signed out again"

n=$(count 'PAGE gate open'); tap "Agree and turn on location" Button; tap "While using the app" Button
front permission && ok "after the yes the phone opens its page by itself" || no "after the yes nothing more comes"
shot 7-always; tap "Allow all the time"; sleep 1; shot 8-picked; BACK
more 'PAGE gate open' "$n" 15 && ok "allowed all the time: back in the app, it is open" || no "allowed all the time, and the app stays shut"
may ACCESS_BACKGROUND_LOCATION && ok "the phone has it down as all the time" || no "the phone does not have it down as all the time"
n=$(count 'WHERE trial-key'); for i in $(seq 12); do place "30.15$(printf %02d $i)" -94.1000; sleep 1; done
more 'WHERE trial-key' "$n" 60 && ok "and the location goes" || no "but no location comes"
shot 9-open

# They only said yes to the first question, and went back from the second. Then ended, as Android does.
fresh; n=$(count 'PAGE gate One more'); tap "Agree and turn on location" Button; tap "While using the app" Button; front permission; sleep 1; BACK
more 'PAGE gate One more' "$n" 15 && ok "only while using: it says what is missing" || no "only while using: it says nothing"
n=$(count 'PAGE gate signed in$'); adb shell kill -9 "$(adb shell pidof $APP)"; sleep 2; opens
more 'PAGE gate signed in$' "$n" 30 && ok "ended there: still signed in" || no "ended there: signed out"
n=$(count 'PAGE gate open'); tap "Allow all the time" Button; front permission; tap "Allow all the time" RadioButton; sleep 1; BACK
more 'PAGE gate open' "$n" 15 && ok "the second yes later: it is open" || no "the second yes later, and the app stays shut"

# No, twice: the phone asks no more, so the button opens the settings, and what is allowed there counts at once.
fresh; n=$(count 'PAGE gate Location is off'); tap "Agree and turn on location" Button; tap "Don.{1,3}t allow" Button
more 'PAGE gate Location is off' "$n" 15 && ok "no: it says that the location is off" || no "no: it says nothing"
tap "Turn on location" Button; tap "Don.{1,3}t allow" Button; sleep 2
tap "Turn on location" Button; front settings && ok "no twice: the button opens the settings" || no "no twice: the button does nothing"
shot 10-settings; n=$(count 'PAGE gate open')
tap "Permissions"; tap "Location"; tap "Allow all the time" RadioButton; sleep 1; shot 11-in-settings; BACK; sleep 1; BACK; sleep 1; BACK; sleep 1
adb shell dumpsys activity activities | grep -E "ResumedActivity" | grep -q "$APP" || opens
more 'PAGE gate open' "$n" 20 && ok "allowed in the settings: back in the app, it is open" || no "allowed in the settings, and the app stays shut"
n=$(count 'PAGE gate signed out'); sleep 2; [ "$(tail -40 $L | grep -c 'PAGE gate signed out')" -eq 0 ] && ok "and nobody was signed out" || no "and they were signed out"

# The location of the whole phone is off: that is not a matter of permission, and it says so.
adb shell cmd location set-location-enabled false; adb shell am force-stop $APP; sleep 1; n=$(count 'PAGE gate Your phone'); opens
more 'PAGE gate Your phone' "$n" 30 && ok "the phone's location is switched off: it says so" || no "the phone's location is switched off, and it does not say so"
shot 12-switch; n=$(count 'PAGE gate open'); tap "Turn on location" Button; front settings && ok "its button opens that page" || no "its button opens nothing"
adb shell cmd location set-location-enabled true; sleep 1; BACK
more 'PAGE gate open' "$n" 20 && ok "switched on: it is open" || no "switched on, and the app stays shut"
adb logcat -d > $OUT/logcat-gate.txt; grep -A12 "Process: $APP" $OUT/logcat-gate.txt | head -12 >> $T
grep -q "AndroidRuntime.*Process: $APP" $OUT/logcat-gate.txt && no "it crashed in its first minutes" || ok "and it never crashed"
adb uninstall $APP >/dev/null
