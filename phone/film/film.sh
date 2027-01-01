#!/usr/bin/env bash
# The film Google asks for with an app that reads the location while it is closed: the app says so first, the phone asks, the
# worker says yes twice, the app is closed, and the manager still sees them at the property. Runs in
# .github/workflows/film.yml, with an emulated phone up and the whole app, with made-up people, on port 8080.
#   film.sh <app.apk>      -> out/location.mp4
cd "$(dirname "$0")/.."
OUT=out; APP=co.jnrpro.staff; mkdir -p $OUT/map
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }
screen() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml 2>/dev/null | tr '>' '\n' > $OUT/ui.txt; }
middle() { grep -oE 'bounds="[^"]+"' | grep -oE '[0-9]+' | tr '\n' ' ' | awk 'NF>=4 {print int(($1+$3)/2), int(($2+$4)/2)}'; }
# Where on the screen something is that has exactly this on it. $1: the words; $2: what kind of thing
find_it() { for _ in $(seq 10); do screen; XY=$(grep -iE "(text|content-desc)=\"($1)\"" $OUT/ui.txt | grep -E "class=\"[^\"]*${2:-}\"" | head -1 | middle); [ -n "$XY" ] && { echo "$1 at $XY" >> $OUT/film.txt; return 0; }; sleep 2; done; echo "MISSING $1" | tee -a $OUT/film.txt; shot missing; cp $OUT/ui.txt $OUT/missing.txt; exit 1; }
place() { adb emu geo fix "$2" "$1" >/dev/null; } # lat lng
box() { screen; grep 'class="android.widget.EditText"' $OUT/ui.txt | sed -n "$1p" | middle; }
enter() { # signed in, up to the location screen
  for _ in 1 2 3 4; do
    adb shell am start -W -n $APP/.MainActivity >/dev/null
    for _ in $(seq 10); do TWO=$(box 2); [ -n "$TWO" ] && break 2; sleep 2; done; adb shell am force-stop $APP
  done
  [ -n "$TWO" ] || { echo "NO SIGN-IN PAGE" | tee -a $OUT/film.txt; shot missing; cp $OUT/ui.txt $OUT/missing.txt; exit 1; }
  adb shell input tap $(box 1); sleep 1; adb shell input text 'sam@example.com'; sleep 1
  adb shell input keyevent KEYCODE_TAB; sleep 1; adb shell input text 'made-up-for-the-film-1'; sleep 1; shot sign-in; adb shell input keyevent KEYCODE_ENTER
  find_it "Agree and turn on location" Button; A=$XY; shot 1-ask
}
: > $OUT/film.txt
adb shell settings put global hide_error_dialogs 1
adb install -r "$1" && place 30.0770 -94.1290
# In pieces: each starts when the phone shows what it is about, so the phone's waiting is not in the film. Notices are
# allowed beforehand, so that their question does not stand over the others.
front() { for _ in $(seq 60); do adb shell dumpsys window | grep mCurrentFocus | grep -q "$1" && { sleep 1.5; return 0; }; sleep 0.5; done; echo "NEVER IN FRONT $1" | tee -a $OUT/film.txt; shot missing; exit 1; }
rec() { adb shell rm -f /sdcard/film.mp4; adb shell screenrecord --size 720x1600 --bit-rate 6000000 /sdcard/film.mp4 & REC=$!; sleep 1.5; }
cut() { adb shell pkill -INT screenrecord; wait $REC; sleep 1; adb pull /sdcard/film.mp4 $OUT/phone-$1.mp4 >/dev/null; }
adb shell pm grant $APP android.permission.POST_NOTIFICATIONS
enter; adb shell settings put system show_touches 1; sleep 3
rec; sleep 4; adb shell input tap $A; sleep 0.7; cut 1
find_it "While using the app" Button; B=$XY; rec; sleep 1.5; adb shell input tap $B; sleep 0.7; cut 2
find_it "Allow all the time" RadioButton; C=$XY; rec; sleep 1.5; adb shell input tap $C; sleep 1.5; cut 3; shot page-done
adb shell input keyevent KEYCODE_BACK; front $APP
# Android holds an app's own line back for its first ten seconds.
noted() { for _ in $(seq 60); do adb shell dumpsys notification --noredact | grep -q "$1" && return 0; sleep 1; done; echo "NO NOTICE $1" | tee -a $OUT/film.txt; shot missing; exit 1; }
noted 'Your location is on while you work'; sleep 12; shot film-open
# Closed for good: its window is gone from the phone's list. The notice stays, and the places go on.
rec; sleep 1; adb shell input keyevent KEYCODE_HOME; sleep 1
TASK=$(adb shell dumpsys activity recents | grep -oE "Task\{[^}]*$APP[^}]*" | grep -oE '#[0-9]+' | head -1 | tr -d '#'); adb shell am stack remove "$TASK"
adb shell cmd statusbar expand-notifications; sleep 4; cut 4; shot film-notice; adb shell cmd statusbar collapse
( for i in $(seq 0 110); do place "$(awk -v i="$i" 'BEGIN{printf "%.5f", 30.0770+0.0032*i/110}')" "$(awk -v i="$i" 'BEGIN{printf "%.5f", -94.1290+0.0024*i/110}')"; sleep 1.3; done ) & MOVES=$!
node film/map.mjs $OUT/map 176 2>&1 | tee -a $OUT/film.txt
kill $MOVES 2>/dev/null
FONT=$(fc-match -f '%{file}' 'DejaVu Sans:bold'); : > $OUT/list.txt
# One piece: $1 its number, $2 how long at most, $3 what stands over it, the rest: where it comes from
piece() { local n=$1 s=$2 say=$3; shift 3
  ffmpeg -v error -y "$@" -vf "fps=30,tpad=stop_mode=clone:stop_duration=2,scale=720:1600:force_original_aspect_ratio=decrease,pad=720:1700:(ow-iw)/2:100:color=0x1d4ed8,drawtext=fontfile=$FONT:text='$say':fontsize=27:fontcolor=white:x=(w-text_w)/2:y=34,format=yuv420p" -t "$s" -an $OUT/part-$n.mp4 && echo "file part-$n.mp4" >> $OUT/list.txt; }
piece 1 6.5 'Riley Staff says what it collects, and why' -i $OUT/phone-1.mp4
piece 2 3.5 'Then the phone asks' -i $OUT/phone-2.mp4
piece 3 4 'The worker allows it all the time' -i $OUT/phone-3.mp4
piece 4 7.5 'The app is closed, its notice stays' -i $OUT/phone-4.mp4
piece 5 8 'App closed\: the office sees where they work' -framerate 22 -i $OUT/map/%04d.png
ffmpeg -v error -y -f concat -i $OUT/list.txt -c copy -movflags +faststart $OUT/location.mp4
for f in $OUT/part-*.mp4 $OUT/location.mp4; do echo "$(basename $f) $(ffprobe -v error -show_entries format=duration -of csv=p=0 $f) s" | tee -a $OUT/film.txt; done
ffmpeg -v error -y -i $OUT/location.mp4 -vf "fps=1,scale=180:-1,tile=8x4" -frames:v 1 $OUT/sheet.png
rm -rf $OUT/map $OUT/part-*.mp4 $OUT/phone-*.mp4 $OUT/list.txt
