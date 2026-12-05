# /updates

This directory is the **auto-update feed** served at `https://nodeterm.dev/updates/`.
The app's `electron-updater` reads `latest-mac.yml` from here.

On each release, drop the build artifacts from `dist/` here (overwriting `latest-mac.yml`):

```
latest-mac.yml
nodeterm-<version>-arm64.dmg        (+ .blockmap)
nodeterm-<version>.dmg              (+ .blockmap)   # Intel
nodeterm-<version>-arm64-mac.zip    (+ .blockmap)   # used by auto-update
nodeterm-<version>-mac.zip          (+ .blockmap)
```

Linux has one feed file for each CPU architecture. `electron-updater` reads `latest-linux.yml`
on x64 and `latest-linux-arm64.yml` on arm64. Serve both, with the AppImage each one names:

```
latest-linux.yml
nodeterm-<version>.AppImage          # x64
latest-linux-arm64.yml
nodeterm-<version>-arm64.AppImage    # arm64
```

These files are intentionally **not** committed to git (they are large binaries); deploy
them straight to the host.
