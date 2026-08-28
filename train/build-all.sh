#!/bin/sh
# Build the whole FFORMA training set: four frequencies, four shards each,
# shards in parallel and frequencies in sequence (4 cores).
set -e
OUT=/tmp/fforma
mkdir -p "$OUT"
build() {
  freq=$1; n=$2
  echo "=== $freq ($n series) ==="
  for s in 0 1 2 3; do
    node train/build-dataset.js "$freq" "$n" "$s" 4 "$OUT/${freq}-$s.json" &
  done
  wait
}
build Weekly    300
build Yearly    8000
build Quarterly 8000
build Monthly   8000
echo "=== all shards built ==="
ls -la "$OUT"
