#!/bin/sh
cd "$(dirname "$0")" || exit 1

# Finder may start Terminal without Homebrew on PATH.
PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
export PATH
if ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 7))' 2>/dev/null; then
    echo "Install Python 3 from https://www.python.org/downloads/macos/ and try again."
    printf "Press Return to close."
    read -r answer
    exit 1
fi

exec python3 server.py --open
