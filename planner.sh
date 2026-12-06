#!/usr/bin/env sh
# Start the planner on macOS or Linux: sets itself up the first time
# (a .venv here, with what requirements.txt lists), then opens it.
cd "$(dirname "$0")" || exit 1
if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv && .venv/bin/pip install -q -r requirements.txt || exit 1
fi
exec .venv/bin/python server.py "$@"
