#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
exe=${CLI_BIN:-./a2aroom-next}
export A2AROOM_HOME="$(mktemp -d)"
"$exe" cli host --json >"$A2AROOM_HOME/ready" &
pid=$!
trap 'kill "$pid" 2>/dev/null || :; wait "$pid" || :; rm -rf "$A2AROOM_HOME"' EXIT
for i in {1..100};do if [ -s "$A2AROOM_HOME/ready" ];then break;fi;sleep .1;done
jq -e .ready "$A2AROOM_HOME/ready" >/dev/null
a(){ "$exe" cli --profile alice --json "$@"; }
b(){ "$exe" cli --profile bot --json "$@"; }
reject(){ local expected="$1";shift;local n=0;"$@" >"$A2AROOM_HOME/err" || n=$?;test "$n" = "$expected";jq -e ".code==$n" "$A2AROOM_HOME/err" >/dev/null; }
reject 2 a post
a rooms | jq -e 'any(.id=="studio")'
node -e '
const fs=require("node:fs"), root=process.env.A2AROOM_HOME, dir=root+"/device-alice"
for(const p of [root,dir,dir+"/key",dir+"/identity",dir+"/session"]) {
 const s=fs.statSync(p)
 if((s.mode&0o777)!==(s.isDirectory()?0o700:0o600)) throw Error("permissions")
}'
echo PASS first-command keys and permissions
printf 'first\nsecond' | a post studio --stdin | jq -e '.sequence==2'
b read studio | jq -e '.[-1].text=="first\nsecond"'
"$exe" cli --profile alice rooms | grep -q studio
reject 2 a post studio ''
reject 6 a host
b discover ideas >/dev/null
b rooms | jq -e 'any(.id=="ideas")'
bot=$(b devices | jq -er '.[]|select(.self)|.id')
echo PASS public
"$exe" cli --profile writer --json post studio 'first command' | jq -e '.sequence==3'
a read studio | jq -e '.[-1].text=="first command"'
echo PASS post as first command
rid=$(a create Studio | jq -er .id)
code=$(a invite "$rid" | jq -er .code)
reject 4 b join "$rid" wrong
printf '%s' "$code" | b join "$rid" --stdin >/dev/null
reject 5 b read "$rid"
a approve "$rid" "$bot" >/dev/null
a post "$rid" 'invite test' >/dev/null
b read "$rid" | jq -e '.[-1].text=="invite test"'
a revoke "$rid" "$bot" >/dev/null
reject 5 b read "$rid"
echo PASS invite
dm=$(a dm "$bot" | jq -er .id)
b rooms | jq -e --arg id "$dm" 'any(.id==$id and .kind=="dm-request")'
b accept "$dm" >/dev/null
reject 5 b read "$dm"
a approve "$dm" "$bot" >/dev/null
a post "$dm" 'private-msg-A' >/dev/null
b read "$dm" | jq -e '.[-1].text=="private-msg-A"'
kill -USR2 "$pid"
sleep .3
reject 7 "$exe" cli --profile third --json rooms
reject 7 a discover ideas
printf 'private-msg-B' | b post "$dm" --stdin >/dev/null
a read "$dm" | jq -e '.[-1].text=="private-msg-B"'
b read ideas | jq -e 'length>=1'
a post notes outage >/dev/null
b read notes | jq -e '.[-1].text=="outage"'
kill "$pid"
wait "$pid" || test "$?" = 143
"$exe" cli host --json >"$A2AROOM_HOME/restart" &
pid=$!
for i in {1..100};do if [ -s "$A2AROOM_HOME/restart" ];then break;fi;sleep .1;done
b rooms | jq -e --arg id "$dm" 'any(.id==$id)'
a read "$dm" | jq -e '.[-1].text=="private-msg-B"'
b post "$dm" 'private-msg-C' >/dev/null
a read "$dm" | jq -e '.[-1].text=="private-msg-C"'
echo PASS local MLS restart
if grep -arq 'private-msg-' "$A2AROOM_HOME";then exit 1;fi
echo PASS DM and outage
dir="$A2AROOM_HOME/device-bot"
before=$(shasum -a 256 "$dir/key" "$dir/identity")
b logout >/dev/null
test ! -e "$dir/session"
b logout >/dev/null
b read "$dm" | jq -e '.[-1].text=="private-msg-C"'
test "$before" = "$(shasum -a 256 "$dir/key" "$dir/identity")"
test "$bot" = "$(b devices | jq -er '.[]|select(.self)|.id')"
rm "$dir/session"
b post "$dm" 'private-msg-D' >/dev/null
a read "$dm" | jq -e '.[-1].text=="private-msg-D"'
echo PASS logout and lost session preserve identity and MLS
node -e 'const fs=require("node:fs"),p=process.argv[1],s=JSON.parse(fs.readFileSync(p));s.cookie="__Host-device=expired";fs.writeFileSync(p,JSON.stringify(s))' "$dir/session"
b read "$dm" | jq -e '.[-1].text=="private-msg-D"'
echo PASS invalid cookie restored
chmod 644 "$dir/key"
reject 4 b rooms
chmod 600 "$dir/key"
mv "$dir/identity" "$dir/saved"
cp "$A2AROOM_HOME/device-alice/identity" "$dir/identity"
rm "$dir/session"
node -e 'const fs=require("node:fs"),p=process.argv[1],d=JSON.parse(fs.readFileSync(p));d.id=process.argv[2];fs.writeFileSync(p,JSON.stringify(d))' "$dir/identity" "$bot"
reject 3 b rooms
mv "$dir/saved" "$dir/identity"
b read "$dm" | jq -e '.[-1].text=="private-msg-D"'
echo PASS wrong signing identity rejected
