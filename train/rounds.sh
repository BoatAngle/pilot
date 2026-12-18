#!/bin/zsh
# After a change to the tools: test the best model again with them (only then are later scores comparable), then practise and
# train.   train/rounds.sh [rounds]
cd "${0:A:h}/.."
echo $$ > train/loop/night.pid; rm -f train/loop/FINISHED train/loop/STOP
trap 'date > train/loop/FINISHED' EXIT
vm/vm.sh push > train/loop/push.log 2>&1 || exit 1
../mlx/env/bin/python train/loop.py --baseline || exit 1
[[ -f train/loop/STOP ]] && exit 0
train/run.sh "${1:-2}" --n 5
