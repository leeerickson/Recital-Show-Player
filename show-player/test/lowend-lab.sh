#!/usr/bin/env bash
# Low-end laptop lab (Linux only, run as root): runs the stress test's "everything at once" phase while the app is
# held to fewer, slower processor cores and less memory, to find which feature gives out first on a small laptop.
#   cores     how many cores the app may use (taskset)
#   cpu%      the processor time it may use in all, 100 = one whole core (cgroup cpu quota, 10 ms period, so it acts like a slower
#             processor rather than one that stops and starts)
#   memory    a cap on the app's memory (cgroup)
# There is no graphics card here: Chromium draws the video and the screen in software on the processor, which
# is the worst graphics a laptop can have.
# Usage: sudo test/lowend-lab.sh "4:0:0" "2:120:0" "1:50:4096" ...   (cores:cpu%:memoryMB, 0 = no cap)
#        LAB_MIN=3 (minutes per run)  LAB_VIDEO=1920x1080 (the video number)  LAB_STQ=720 (stream quality)
#         LAB_NO="stream" (features to leave out, as STRESS_NO)  LAB_SHOWMIC=1 (the show mic listening too)  LAB_OUT=<folder>
set -u
cd "$(dirname "$0")/.."
OUT=${LAB_OUT:-/tmp/lowend-lab}; mkdir -p "$OUT"
MIN=${LAB_MIN:-3}
CG=/sys/fs/cgroup
for spec in "$@"; do
  IFS=: read -r cores pct memmb <<<"$spec"
  name="c${cores}-p${pct}-m${memmb}${LAB_NO:+-no-${LAB_NO//,/-}}${LAB_SHOWMIC:+-showmic}"
  mkdir -p "$CG/cpu/splab" "$CG/memory/splab"
  echo 10000 > "$CG/cpu/splab/cpu.cfs_period_us"
  if [ "$pct" -gt 0 ]; then echo $((pct * 100)) > "$CG/cpu/splab/cpu.cfs_quota_us"; else echo -1 > "$CG/cpu/splab/cpu.cfs_quota_us"; fi
  if [ "$memmb" -gt 0 ]; then echo $((memmb * 1048576)) > "$CG/memory/splab/memory.limit_in_bytes"; else echo -1 > "$CG/memory/splab/memory.limit_in_bytes"; fi
  cpus=$(seq -s, 0 $((cores - 1)))
  echo "== $name: cores $cpus, quota ${pct}%, memory ${memmb} MB =="
  ( echo $BASHPID > "$CG/cpu/splab/cgroup.procs"; echo $BASHPID > "$CG/memory/splab/cgroup.procs"
    exec taskset -c "$cpus" env STRESS_PHASES=all STRESS_MIN="$MIN" STRESS_NO="${LAB_NO:-}" STRESS_SHOWMIC="${LAB_SHOWMIC:-}" STRESS_VIDEO="${LAB_VIDEO:-1920x1080}" STRESS_STQ="${LAB_STQ:-720}" STRESS_OUT="$OUT/$name" SHOW_PLAYER_NO_SPLASH=1 \
      xvfb-run -a -s "-screen 0 1920x1080x24" node test/stress-test.js ) > "$OUT/$name.log" 2>&1
  echo "exit $?" >> "$OUT/$name.log"
  grep -E '^(PASS|FAIL)' "$OUT/$name.log" | sed 's/^/   /'
  echo "   memory cap hit: $(cat "$CG/memory/splab/memory.failcnt" 2>/dev/null) times, oom kills: $(awk '/oom_kill /{print $2}' "$CG/memory/splab/memory.oom_control" 2>/dev/null)"
done
