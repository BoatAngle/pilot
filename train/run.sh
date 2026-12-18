#!/bin/zsh
# Rounds of practice and training, one after another, until done or stuck: train/run.sh [rounds] [loop.py options]
# Keeps going when the terminal or app that started it closes. Progress: train/loop/run.log and REPORT.md.
# To stop it: touch train/loop/STOP (after the current round), or kill the process in train/loop/run.pid (now).
cd "${0:A:h}/.."
N="${1:-4}"; shift 2>/dev/null
rm -f train/loop/STOP train/loop/FINISHED; echo $$ > train/loop/run.pid
for ((i = 1; i <= N; i++)); do
  [[ -f train/loop/STOP ]] && { echo "stopped on request"; break; }
  ../mlx/env/bin/python train/loop.py "$@" || break
done
rm -f train/loop/run.pid; date > train/loop/FINISHED
