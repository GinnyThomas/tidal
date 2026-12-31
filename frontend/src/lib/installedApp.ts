// lib/installedApp.ts
//
// True when Tidal was opened from its home screen / dock icon rather than in
// a browser tab. `standalone` matches "display" in public/manifest.webmanifest.
// matchMedia is optional-called because jsdom (tests) doesn't have it.

export function isInstalledApp(): boolean {
    return window.matchMedia?.('(display-mode: standalone)').matches ?? false
}
