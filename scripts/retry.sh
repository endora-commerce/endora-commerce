#!/usr/bin/env bash
# Run a command until it succeeds, a bounded number of times.
#
#     scripts/retry.sh <attempts> <pause in seconds> <command> [argument…]
#
# For a step that talks to a service which sometimes fails for no reason of ours,
# such as pushing an image (issue #2831). Not for tests: a test that needs a
# second try has a defect.
#
# Exits with the last attempt's status, so a command that keeps failing still
# fails the step.
set -uo pipefail

if [[ $# -lt 3 || ! "$1" =~ ^[1-9]$ || ! "$2" =~ ^[0-9]+$ ]]; then
  echo "usage: retry.sh <attempts, 1 to 9> <pause in seconds> <command> [argument...]" >&2
  exit 2
fi
attempts=$1
pause=$2
shift 2

for ((attempt = 1; ; attempt++)); do
  "$@" && exit 0
  status=$?
  if ((attempt >= attempts)); then
    echo "::error::failed on all $attempts attempts (exit $status): $1 ${2:-} ${3:-}" >&2
    exit "$status"
  fi
  echo "attempt $attempt of $attempts failed (exit $status); trying again in ${pause}s" >&2
  sleep "$pause"
done
