#!/bin/sh
# All paths are passed as individual arguments by the verified main process.
# The helper survives the old Electron process and never touches user config.
set -u
old_pid="$1"
source_app="$2"
target_app="$3"
user_data="$4"
token="$5"
version="$6"
parent_dir=$(/usr/bin/dirname "$target_app")
stage_app="$parent_dir/.LinkDeck.stage-$token.app"
backup_app="$parent_dir/.LinkDeck.backup-$token.app"
failed_app="$parent_dir/.LinkDeck.failed-$token.app"
ready_file="$user_data/updates/ready-$token"
result_file="$user_data/updates/install-result.json"
log_file="$user_data/updates/install-$token.log"
swapped=0
new_pid=''
log() { printf '%s %s\n' "$(/bin/date '+%Y-%m-%dT%H:%M:%S%z')" "$*" >> "$log_file"; }
result() {
  printf '{"version":"%s","status":"%s","message":"%s"}\n' "$version" "$1" "$2" > "$result_file.tmp" && /bin/mv "$result_file.tmp" "$result_file"
}
fail() {
  log "$1"
  if [ -n "$new_pid" ] && /bin/kill -0 "$new_pid" 2>/dev/null; then
    /bin/kill -TERM "$new_pid" 2>/dev/null
    attempt=0
    while /bin/kill -0 "$new_pid" 2>/dev/null && [ "$attempt" -lt 40 ]; do /bin/sleep 0.25; attempt=$((attempt + 1)); done
    if /bin/kill -0 "$new_pid" 2>/dev/null; then /bin/kill -KILL "$new_pid" 2>/dev/null; fi
    wait "$new_pid" 2>/dev/null
  fi
  if [ "$swapped" -eq 1 ]; then
    if [ -e "$target_app" ]; then
      /bin/mv "$target_app" "$failed_app" || { result error '无法移走失败的新版本，请查看更新安装日志。'; exit 1; }
    fi
    /bin/mv "$backup_app" "$target_app" || { result error '恢复旧版本失败，备份已保留，请查看更新安装日志。'; exit 1; }
    result error '新版本安装或启动失败，已恢复旧版本。'
    "$target_app/Contents/MacOS/LinkDeck" >/dev/null 2>&1 &
    /bin/rm -rf "$failed_app"
  else
    result error '更新助手未能完成安装，旧版本保持不变。'
    if ! /bin/kill -0 "$old_pid" 2>/dev/null && [ -d "$target_app" ]; then
      "$target_app/Contents/MacOS/LinkDeck" >/dev/null 2>&1 &
    fi
  fi
  /bin/rm -rf "$stage_app"
  /bin/rm -f "$ready_file"
  exit 1
}

/bin/mkdir -p "$user_data/updates" || exit 1
/bin/rm -f "$ready_file"
[ -d "$source_app" ] && [ -d "$target_app" ] && [ -w "$parent_dir" ] || fail '应用不存在或目录不可写'
[ ! -e "$stage_app" ] && [ ! -e "$backup_app" ] && [ ! -e "$failed_app" ] || fail '暂存路径已被占用'
/usr/bin/ditto "$source_app" "$stage_app" || fail '复制更新应用失败'
# The parent only quits after this acknowledgement. Until then the old app is untouched.
printf 'READY\n'
attempt=0
while /bin/kill -0 "$old_pid" 2>/dev/null; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 120 ] || fail '等待旧进程退出超时'
  /bin/sleep 0.25
done
/bin/mv "$target_app" "$backup_app" || fail '备份旧应用失败'
swapped=1
/bin/mv "$stage_app" "$target_app" || fail '替换应用失败'
"$target_app/Contents/MacOS/LinkDeck" "--linkdeck-update-token=$token" >/dev/null 2>&1 &
new_pid=$!
attempt=0
while [ "$attempt" -lt 360 ]; do
  if [ -f "$ready_file" ] && [ "$(/bin/cat "$ready_file")" = "$version" ]; then
    result installed '更新已安装。' || fail '写入安装结果失败'
    /bin/rm -rf "$backup_app" "$source_app"
    /bin/rm -f "$ready_file"
    log '更新应用已确认就绪'
    exit 0
  fi
  /bin/kill -0 "$new_pid" 2>/dev/null || fail '新版本提前退出'
  attempt=$((attempt + 1))
  /bin/sleep 0.25
done
fail '新版本就绪检查超时'
