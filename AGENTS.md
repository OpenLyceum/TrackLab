# AGENTS.md — TrackLab

Sim-specific context for AI assistants. General SceneryStack guidance: [OpenLyceum/.github/AGENTS.md](https://github.com/OpenLyceum/.github/blob/main/AGENTS.md).

## Project

Browser-based **video motion-analysis** tool: load or record video, set coordinate system and calibration, auto-track or manually digitize motion, plot kinematics, export CSV. Not a forward physics integrator — it digitizes real motion and estimates derivatives.

Physics for educators: `doc/model.md`. Architecture: `doc/implementation-notes.md`.

## Key files

| Area | Location |
|---|---|
| Screen | `src/track-lab/TrackLabScreen.ts` |
| Model | `model/TrackLabModel.ts` (coordinator), `TrackingModel.ts`, `VideoPlaybackModel.ts`, `VideoSourceModel.ts`, `OverlayToolsModel.ts`, `KinematicsComputer.ts` |
| Frame times | `src/common/video/frameTimes.ts` (reads them from WebM / MP4 files), `model/sampleFrameTimes.ts` (bundled WebM clips) |
| Tracking | `src/common/tracking/OpenCVTracker.ts` (template matching in Web Worker) |
| View | `view/TrackLabScreenView.ts`, `VideoPlayerNode.ts`, `WebcamPanel.ts`, `KinematicsGraphNode.ts`, `DataTableNode.ts`, `TableRenderer.ts`, `TrackLabScreenSummaryContent.ts` |
| Shared helpers | `src/TrackLabConstants.ts`, `TrackLabColors.ts`, `TrackLabButton.ts`, `TrackLabIcons.ts`, `webcam.ts` |
| Colors / strings | `TrackLabColors.ts`, `src/i18n/StringManager.ts` |

## Model

`TrackLabModel` composes four sub-models; cross-cutting orchestration (source activation, pixel→model conversion, re-transform on axis moves) lives here.

| Sub-model | Role |
|---|---|
| `playback` (`VideoPlaybackModel`) | timing, frame rate, display transform |
| `sources` (`VideoSourceModel`) | webcam recordings, uploads, active blob |
| `tracking` (`TrackingModel`) | particle tracks, kinematics, OpenCV facade |
| `overlayTools` (`OverlayToolsModel`) | axes, calibration, measurement tools; exposes `modelViewTransformProperty` |

### Numerics & gotchas

- `ModelViewTransformFactory.buildModelViewTransform()` maps real-world units to video pixels from coordinate-system position/rotation and calibration endpoints. Moving axes or calibration **re-expresses** digitized track points so they stay pinned on the video.
- Velocity and acceleration are **finite-difference estimates** from position series — noise amplifies on differentiation.
- **Time sync is centralized in `VideoPlayerNode`.** Paused: the model leads, and the element is sought to the *middle* of the current frame (`frameToSeekTime`), never read back. Playing: the video leads, one write per presented frame (`requestVideoFrameCallback`, or `timeupdate` without it). Writers of `currentTimeProperty` should *not* seek the element themselves.
- **Frames have real times.** Convert with `frameToTime()` / `timeToFrame()` / `lastFrame`, never `frame / fps`: `frameTimesProperty` overrides the nominal rate for uploads that list their frames and for the bundled WebM clips.
- **Auto-tracking steps, it does not play.** `AutoTrackerNode` seeks frame by frame after a selection; any user playback, seek or track removal ends the run.
- **`TrackPoint.time` is authoritative, `frame` is derived.** Changing the frame rate renumbers `currentFrameProperty`, so `TrackingModel.retimeTrackPoints()` re-derives every stored point's index from its timestamp (wired in `TrackLabModel`). Lowering the rate can collide two points onto one index; first wins.
- Up to 4 concurrent tracks (labels A–Z available; symbols are not reused) with independent colors for graphs and table rows.

## Accessibility

Follows the shared [OpenLyceum accessibility convention](https://github.com/OpenLyceum/Baton/blob/main/ACCESSIBILITY.md).
`TrackLabScreenView` registers `TrackLabScreenSummaryContent` (live current-details) via the
`screenSummaryContent` super-option and sets PDOM traversal order via a wrapper `Node`'s
`pdomOrder` (ScreenView forbids `pdomOrder` on itself). A11y strings live under the top-level
`a11y` key in each locale JSON, nested per screen (`a11y.sim`), via `StringManager.getSimA11yStrings()`
(the whole tree is `getA11yStrings()`). Canvas overlays use `tagName: "div"` + `accessibleName`; data tables need
`<caption>` and `aria-label` on headers.

## Compliance carve-outs

- **Template drift (Baton `check-template-drift.sh`):** `vite.config.ts` is carved out; `build:single` is omitted (no single-file mode, see above); `videos/` at the repo root holds the sample clips served by `serveVideos`.
- `vite.config.ts`: carved-out fork of the template (still reads `sim.config.json` for title / theme / Permissions-Policy). Keep in step with SceneryStackTemplate for `parseSimConfig`, `cspMetaTag`, `onBundlerLog`, and the PWA block; TrackLab-only deltas are the **Vite plugins / PWA** and **Permissions-Policy / CSP** bullets under Design decisions.
- `tsconfig.json`: adds `ESNext.Disposable` to `lib` because `src/webcam.ts` implements `[Symbol.dispose]`.
- `biome.json`: excludes `public/opencv-worker.js`, the plain-JavaScript OpenCV worker served as-is.
- `@techstark/opencv-js`: OpenCV (WASM) for template-matching tracking; `vite.config.ts` serves and copies it as `opencv.js` for the worker.

## Design decisions

Deliberate departures from fleet conventions, kept here to explain them. No Baton check reads this section; exemptions a check needs stay under Compliance carve-outs.

- **Domain clock:** `VideoPlaybackModel` drives video timing/scrubbing instead of composing fleet-standard `TimeModel`.
- **Vite plugins / PWA:** TrackLab uses the shared `scripts/pwa-config.ts` with two extra plugins for ranged video and OpenCV. OpenCV downloads on first use and can initialize offline after one successful online load. The runtime cache holds only the OpenCV script and checks the network on subsequent online use. TrackLab omits the LMS single-file build because it uses separate video and WASM resources. A `preicons` script runs `generate-svg-icon` before `npm run icons`, regenerating its icon art.
- **Permissions-Policy / CSP:** `sim.config.json` allows camera and microphone (`self`) for video capture. CSP deltas vs the template: `'wasm-unsafe-eval'` for OpenCV, `blob:` on `img-src`, and `data:` on `connect-src` (`@techstark/opencv-js` loads WASM as a base64 data URI).

## Testing

| Path | Purpose |
|---|---|
| `vitest.config.ts` | `happy-dom` environment, `setupFiles`, `execArgv: ["--expose-gc"]` |
| `tests/setup.ts` | Canvas / AudioContext mocks + `init({ name: "…" })` before SceneryStack imports |
| `tests/**/*.test.ts` | Model/physics unit tests — mirror `src/` under `tests/` |
| `tests/memory-leak.test.ts` | WeakRef + `forceGC` dispose regression (fleet pattern); TrackRowNode rebuilds on track add/remove through a live `TrackListPanel`; `VideoPlayerNode` / `VideoSourceControlNode` teardown (listener counts, global Home hotkey, hidden file input, `<video>` and blob-URL release). `VideoPlayerNode` is never disposed while the sim runs, but its `dispose()` is complete and tested |
| `tsconfig.test.json` | Typecheck config for `tests/` (adds `node` types), run by `npm run check` |

Actual specs:

- `tests/webcam.test.ts` — upload metadata (object URL, infinite duration, unknown container, unplayable file); stale or failed camera opens release their own stream
- `tests/track-lab/view/WebcamPanel.test.ts` — Cancel during the permission prompt does not start the camera; the recording's own frame rate; closing during processing
- `tests/common/frameTimes.test.ts` — WebM / MP4 frame times against every bundled clip and the `sampleFrameTimes` table
- `tests/track-lab/model/TrackLabModel.test.ts` — point time stamps, source activation, uploads dropped by reset, track limit
- `tests/track-lab/view/AutoTrackerNode.test.ts` — one point per frame, continuing a track, interrupted runs
- `tests/browser/video-analysis.spec.ts` — Playwright, by hand (`npx playwright test tests/browser`): uploads, picture vs model frame, auto-tracking, touch and keyboard digitizing, webcam and Reset All
- `tests/track-lab/model/KinematicsComputer.test.ts`
- `tests/track-lab/model/TrackingModel.test.ts`
- `tests/track-lab/model/TrackRetiming.test.ts` — frame indices re-derived from timestamps on frame-rate change
- `tests/track-lab/model/ModelViewTransformFactory.test.ts` — includes the retransform round-trip (points stay pinned to the same video pixel)
- `tests/track-lab/model/TrackExporter.test.ts`
- `tests/track-lab/model/VideoPlaybackModel.test.ts`
- `tests/track-lab/view/graph/GraphDataManager.test.ts` — tick spacing stays on the 1-2-5 sequence
- `tests/memory-leak.test.ts` — WeakRef dispose regression, plus listener-count regressions for `PlaybackControlsNode` (an HSlider that is rebuilt but never inserted must still be disposed, or it retains listeners on `currentTimeProperty`)

Run `npm test`. CI runs the suite when a `test` script is present.

`npm run check` typechecks three programs — `src` (root `tsconfig.json`), `scripts`
(`tsconfig.scripts.json`), and `tests` (`tsconfig.test.json`). Vitest transpiles without
typechecking, so a passing `npm test` does not imply the specs typecheck; `npm run check` is what
catches that.

## Commands

`npm run generate-svg-icon` regenerates the bouncing-ball icon SVG. The other scripts are the fleet set in `.github/AGENTS.md`.

## Development notes

### Conventions & deliberate deviations

Extra `src/` root files beyond the standard set, each justified by cross-screen use:
`TrackLabIcons.ts`, `TrackLabButton.ts`, `webcam.ts`, and the `src/common/tracking/` folder (OpenCV Web Worker).

- **OpenCV WASM** requires COOP/COEP headers (configured in Vite dev + production). Sample videos live in top-level `videos/`, served at `/videos/` by the `serveVideos()` Vite plugin (Range-request support for seeking) and copied to `dist/videos/` on build — they are not under `public/`.
- **Wall-clock timers (allowed exception)** — webcam/video code uses raw `setTimeout`/`setInterval` rather than `stepTimer`: camera-init timeout in `webcam.ts`, FPS-sampling interval in `WebcamPanel.ts`, source-switch debounce in `VideoSourceControlNode.ts`. These track real hardware time, independent of the sim clock.
