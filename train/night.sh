#!/bin/zsh
# One unattended stretch: test the best model with today's tools, find out how strongly to apply what training learned,
# then practise and train.   train/night.sh [rounds]
cd "${0:A:h}/.."
PY=../mlx/env/bin/python
echo $$ > train/loop/night.pid; rm -f train/loop/FINISHED train/loop/STOP
trap 'date > train/loop/FINISHED' EXIT
vm/vm.sh push > train/loop/push.log 2>&1 || exit 1
$PY train/loop.py --baseline || exit 1
$PY train/loop.py --try train/adapters/r5 --strength 1 --as r5 || exit 1
$PY train/loop.py --try train/adapters/r5 --strength 0.5 --as r5half || exit 1
[[ -f train/loop/STOP ]] && exit 0
train/run.sh "${1:-2}" --n 5
