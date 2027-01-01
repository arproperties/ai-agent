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
enter() { # as just installed, and signed in, up to the location screen
  adb shell pm clear $APP >/dev/null; adb shell am start -W -n $APP/.MainActivity >/dev/null
  for _ in $(seq 20); do [ -n "$(box 2)" ] && break; sleep 2; done
  adb shell input tap $(box 1); sleep 1; adb shell input text 'sam@example.com'; sleep 1
  adb shell input keyevent KEYCODE_TAB; sleep 1; adb shell input text 'made-up-for-the-film-1'; sleep 1; shot sign-in; adb shell input keyevent KEYCODE_ENTER
  find_it "Agree and turn on location" Button
}
: > $OUT/film.txt
adb install -r "$1" && place 30.0770 -94.1290
# Once to learn where the buttons are: looking for them takes seconds, which would be dead time in the film.
enter; A=$XY; shot 1-ask; adb shell input tap $A
find_it "While using the app" Button; B=$XY; shot 2-question; adb shell input tap $B
find_it "Allow all the time" RadioButton; C=$XY; shot 3-page; adb shell input tap $C; sleep 1; adb shell input keyevent KEYCODE_BACK; sleep 6; shot 4-open
# And once for the film. Notices are allowed beforehand, so that its question does not stand over the others.
adb shell pm clear $APP >/dev/null; adb shell pm grant $APP android.permission.POST_NOTIFICATIONS
enter; adb shell settings put system show_touches 1
adb shell screenrecord --size 720x1600 --bit-rate 8000000 /sdcard/film.mp4 & REC=$!
sleep 6; adb shell input tap $A; sleep 3; adb shell input tap $B; sleep 3; adb shell input tap $C; sleep 2
adb shell input keyevent KEYCODE_BACK; sleep 4; adb shell input keyevent KEYCODE_HOME; sleep 2
adb shell cmd statusbar expand-notifications; sleep 4; adb shell cmd statusbar collapse; sleep 1
adb shell pkill -INT screenrecord; wait $REC; sleep 2; adb pull /sdcard/film.mp4 $OUT/phone.mp4 >/dev/null
# Closed for good: its window is swiped away. The places go on.
TASK=$(adb shell dumpsys activity recents | grep -oE "Task\{[^}]*$APP[^}]*" | grep -oE '#[0-9]+' | head -1 | tr -d '#'); adb shell am stack remove "$TASK"
( for i in $(seq 0 110); do place "$(awk -v i="$i" 'BEGIN{printf "%.5f", 30.0770+0.0032*i/110}')" "$(awk -v i="$i" 'BEGIN{printf "%.5f", -94.1290+0.0024*i/110}')"; sleep 1.5; done ) & MOVES=$!
node film/map.mjs $OUT/map 150 | tee -a $OUT/film.txt
kill $MOVES 2>/dev/null
FONT=$(fc-match -f '%{file}' 'DejaVu Sans:bold')
LEN=$(ffprobe -v error -show_entries format=duration -of csv=p=0 $OUT/phone.mp4); echo "phone part $LEN s" >> $OUT/film.txt
say() { echo "drawtext=fontfile=$FONT:text='$1':fontsize=27:fontcolor=white:x=(w-text_w)/2:y=34:enable='between(t,$2,$3)'"; }
FRAME="scale=720:1600:force_original_aspect_ratio=decrease,pad=720:1700:(ow-iw)/2:100:color=0x1d4ed8,fps=30,format=yuv420p"
ffmpeg -v error -y -i $OUT/phone.mp4 -vf "$FRAME,$(say 'Riley Staff says what it collects, and why' 0 7),$(say 'Then the phone asks' 7 15.5),$(say 'The app is closed, the notice stays' 15.5 60)" -an $OUT/a.mp4
ffmpeg -v error -y -framerate 17 -i $OUT/map/%04d.png -vf "$FRAME,$(say 'App closed, the manager sees who is there' 0 60)" -an $OUT/b.mp4
printf "file a.mp4\nfile b.mp4\n" > $OUT/list.txt && ffmpeg -v error -y -f concat -i $OUT/list.txt -c copy -movflags +faststart $OUT/location.mp4
ffprobe -v error -show_entries format=duration,size -of default=nw=1 $OUT/location.mp4 | tee -a $OUT/film.txt
ffmpeg -v error -y -i $OUT/location.mp4 -vf "fps=1,scale=180:-1,tile=8x5" -frames:v 1 $OUT/sheet.png
rm -rf $OUT/map $OUT/a.mp4 $OUT/b.mp4 $OUT/list.txt
