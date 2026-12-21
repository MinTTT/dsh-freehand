#!/bin/bash
set -Eeuo pipefail
mkdir -p /logs/verifier
set +e
node /tests/grader.mjs /app
code=$?
set -e
if [ "$code" -eq 0 ]; then
  echo 1 > /logs/verifier/reward.txt
else
  echo 0 > /logs/verifier/reward.txt
fi
chmod 666 /logs/verifier/reward.txt
exit 0
