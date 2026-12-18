#!/usr/bin/env bash
# Prints the release notes for a tag: that version's section of CHANGELOG.md, then the install steps.
# Usage: .github/scripts/release-notes.sh v1.4.2 > release-notes.md
# Exits with 3 (and prints nothing) if CHANGELOG.md has no section for the tag.
set -euo pipefail
tag="v${1#v}"   # works for 1.4.4 and v1.4.4
section=$(awk -v tag="## ${tag}" '
  $0 == tag { on = 1; next }
  on && /^## / { exit }
  on { print }
' CHANGELOG.md)
if [ -z "$(echo "$section" | tr -d '[:space:]')" ]; then exit 3; fi
echo "$section"
cat <<'NOTES' | sed "s/VERSION/${tag#v}/g"

---
## Install or update
1. Download the version for your Mac: **EZ-Media-Server-VERSION-mac-arm64.dmg** for Apple Silicon (M1, M2, M3, M4…)
   or **EZ-Media-Server-VERSION-mac-x64.dmg** for Intel Macs (macOS 12 Monterey or newer). Not sure? Apple menu →
   **About This Mac**: "Chip: Apple…" means Apple Silicon, "Processor: Intel…" means Intel. Open the .dmg and drag **EZ Media Server** into Applications (choose **Replace** when updating).
2. First launch: macOS blocks apps without a paid Apple developer signature. Open the app once, then go to
   **System Settings → Privacy & Security** and click **Open Anyway**.
3. Allow **Local Network** access (needed to send sACN and Art-Net) and **Camera** access (for capture cards).

Your show, fixtures and media live in `~/Documents/EZ Media Server` and are kept when you update.
NOTES
