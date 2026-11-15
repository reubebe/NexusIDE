#!/bin/bash
# Run from Terminal after the normal Finder first-launch test. No system Node,
# npm, Python, Homebrew, signing override or administrator privileges required.
set -euo pipefail
if [ "$#" -ne 4 ]; then
  echo 'Usage: bash verify-installed-desktop.command APP_PATH REPORT_JSON DMG_PATH OUTPUT_JSON' >&2
  exit 2
fi
app_path="$1"
if [[ "$app_path" != /* || "$2" != /* || "$3" != /* || "$4" != /* ]]; then
  echo 'Use absolute paths for all four arguments.' >&2
  exit 2
fi
if [ -e "$4" ]; then
  echo 'Output already exists; choose a new receipt filename.' >&2
  exit 2
fi
/usr/bin/codesign --verify --deep --strict "$app_path"
exec /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$HOME" LANG=en_US.UTF-8 \
  "$app_path/Contents/Resources/runtime/bin/node" \
  "$app_path/Contents/Resources/app/scripts/verify-clean-device.js" \
  --app "$app_path" --report "$2" --dmg "$3" --output "$4"
