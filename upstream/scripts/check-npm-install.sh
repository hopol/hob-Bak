#!/bin/bash
# 从 npm 装一个已发布的版本到空目录，用临时数据目录起一次：版本号、登录、首屏数据、体检。
# 用法：check-npm-install.sh <版本号> [端口]
set -euo pipefail
version=${1:?要写版本号} port=${2:-31513}
dir=$(mktemp -d); server=
trap 'rc=$?; [ -z "$server" ] || { kill "$server" 2>/dev/null; wait "$server"; } || true; [ $rc = 0 ] || tail -n 40 "$dir/log" 2>/dev/null || true; rm -rf "${dir:?}"; exit $rc' EXIT
export HOB_HOME=$dir/home; mkdir -p "$dir/app" "$HOB_HOME/system"; cd "$dir/app"
# npm 收下以后要处理一阵才装得到
for i in $(seq 80); do found=$(npm view "hob-bot@$version" version --prefer-online 2>/dev/null || true); [ -z "$found" ] || break; sleep 15; done
[ "$found" = "$version" ] || { echo "等了二十分钟，npm 上还没有 $version"; exit 1; }
npm init -y >/dev/null
# 连接偶尔会一直挂着，过了时间就重来
for i in 1 2 3; do timeout 300 npm i "hob-bot@$version" --no-audit --no-fund && break; [ $i -lt 3 ] || exit 1; done
password=$(openssl rand -hex 12)
printf '{"host":"127.0.0.1","port":%s,"password":"%s"}' "$port" "$password" > "$HOB_HOME/system/config.json"
[ "$(npx hob --version)" = "hob $version" ] || { echo "装到的版本不对：$(npx hob --version)"; exit 1; }
node_modules/.bin/hob > "$dir/log" 2>&1 & server=$!
url=http://127.0.0.1:$port
for i in $(seq 60); do curl -sf -o /dev/null "$url/" && break; sleep 0.5; done
curl -sSf -o /dev/null -c "$dir/cookie" -H 'content-type: application/json' -d "{\"password\":\"$password\"}" "$url/api/login"
curl -sSf -o /dev/null -b "$dir/cookie" "$url/api/bootstrap"
npx hob doctor
echo "hob-bot@$version 装得上、起得来"
