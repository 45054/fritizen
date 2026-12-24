#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Pictures of every screen: the app with the mock engine, driven by dev/drive.html in headless
# Chromium. Made for the UX review of 0.7 (before and after pictures); useful for any later look
# at the screens.
#
#   tools/serve.sh 8137 &                      # serve the checkout that is to be pictured
#   dev/ux/shots.sh <outdir> [cls] [old|new]
#
# cls      classes for the app's <html> (to try a variant of the styles); usually empty
# old|new  where the menu entries are: `new` = the app's menu with the channel menu (default),
#          `old` = a menu without it, for pictures of an older checkout
# UX_PORT  port of the server (8137); UX_SCENE: path on that server of a still picture shown as
#          the TV picture, e.g. /build/ux/scene.jpg (none: a black picture). A frame of a
#          broadcast recording is fine for pictures that stay on this PC, not for the repository.
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1
out=$1; cls=${2:-}; lay=${3:-new}
[ -n "$out" ] || { echo "usage: dev/ux/shots.sh <outdir> [cls] [old|new]" >&2; exit 2; }
# FAV: the playing channel becomes a favourite, from the plain picture and back to it
if [ "$lay" = new ]; then FAV='right,right,up,ok,back'; M_PICK='down*2'; M_CHAN='down*6'; M_SET='down*7'; M_HELP='up*2'; M_EXIT='up'; else M_FAV='down*3'; M_PICK='down*4'; M_CHAN='down*5'; M_SET='up*3'; M_HELP='up*2'; M_EXIT='up'; FAV="back,$M_FAV,ok,back"; fi
mkdir -p "$out"
base="http://127.0.0.1:${UX_PORT:-8137}/dev/drive.html?fade=0&scene=${UX_SCENE:-}&cls=$cls&keys="
shot(){ SHOT_BUDGET=${3:-6000} tools/screenshot.sh "$base$2" "$out/$1.png" >/dev/null || echo "FAIL $1"; }
shot tv 'wait:6500' 10000 &
shot infobar 'wait:5200,right' 10000 &
shot ext 'wait:5200,right,right,wait:1500' 12000 &
shot zap 'up' 1500 &
wait
shot menu 'back' &
shot menu-mid 'wait:5200,back,down*6,wait:1500' 12000 &
shot list 'ok,down*3' &
shot list-fav "wait:5200,tune:2,wait:6000,$FAV,tune:4,wait:6000,$FAV,tune:11,wait:6000,$FAV,ok,right,down" 32000 &
wait
shot list-fav-empty 'ok,right' &
shot epg 'guide,down*3' &
shot epg-prog 'guide,right,down*2' &
shot pick "back,$M_PICK,ok,right,right,up*4" &
wait
shot chan "wait:5200,back,$M_CHAN,ok,wait:1500" 12000 &
shot settings "back,$M_SET,ok,down*3" &
shot addr "back,$M_SET,ok,ok,right*3" &
shot help "back,$M_HELP,ok" &
wait
shot exit "back,$M_EXIT,ok" &
shot reset "back,$M_SET,ok,up*2,ok" &
shot diag 'diag,wait:3200' 9000 &
shot err-busy 'sc:busy,wait:500' &
shot err-enc 'sc:enc,wait:2500' 9000 &
wait
shot err-nodata 'wait:5000,sc:nodata,wait:3500' 12000 &
shot err-format 'diag,ok,right*2,ok,wait:4000,sc:format,wait:3500' 14000 &
shot err-nodata-exit 'wait:5000,sc:nodata,wait:1500,right' 9000 &
shot err-box 'wait:5000,sc:gone,wait:2500' 10000 &
shot err-list 'sc:list,wait:500' &
wait
shot radio 'ok,right*2,ok,wait:2500' 9000 &
shot radio-infobar 'ok,right*2,ok,wait:6000,right' 12000 &
shot digits 'd1,d2&step=30' 1300 &
shot toast 'left&step=30' 1300 &
wait
if [ "$lay" = new ]; then
  T='wait:5200,right,right,ok'
  shot chan-radio 'ok,right*2,ok,wait:6000,right,right,wait:1500' 14000 &
  shot radio-long 'tune:202,wait:23500' 30000 &
  shot radio-song 'tune:202,wait:43500' 50000 &
  shot subs-pages 'tune:4,wait:6500,yellow,right' 14000 &
  shot chan-one 'tune:27,wait:6000,right,right,down' 12000 &
  shot ttx "$T,wait:3500" 14000 &
  shot ttx-search "$T,wait:3500,d8,d9,d9,wait:900" 14000 &
  shot ttx-index "$T,wait:3500,d2,d0,d0,wait:900,up,right" 14000 &
  shot ttx-entry "$T,wait:3500,up,right*2,ok,up,right" 14000 &
  shot ttx-sub "$T,wait:3500,right,ok,up,right" 14000 &
  wait
  shot ttx-colours "$T,wait:3500,d4,d0,d0,wait:900" 14000 &
  # a channel with TOP tables: the bar, a page with subpages, the overview and its second column
  X="tune:2,wait:6000,right,right,ok,wait:6000"
  shot ttx-top "$X,up" 24000 &
  shot ttx-top-sub "$X,d1,d7,d0,wait:900,up,right,right,ok" 26000 &
  wait
  shot ttx-toc "$X,up,right*2,ok,down" 24000 &
  shot ttx-toc-group "$X,up,right*2,ok,down,right,down" 24000 &
  shot ttx-diag "diag,$T,wait:3500,d2,d0,d0,wait:4000,back,wait:1500" 24000 &
  shot help-tv "back,$M_HELP,ok" &
  shot help-chan "back,$M_HELP,ok,right*7" &
  shot help-ttx "back,$M_HELP,ok,right*8" &
  wait
  shot favedit 'back,down*5,ok,down,ok,down*2,ok,down*3,ok,down' 9000 &
  shot epg-radio 'guide,left' &
  shot epg-fav 'back,down*5,ok,ok,down*2,ok,down*3,ok,back,guide,left*2,down' 9000 &
  shot help-epg "back,$M_HELP,ok,right*4" &
  shot help-epgprog "back,$M_HELP,ok,right*5" &
  wait
fi
ls "$out" | wc -l
