# Implementation Notes - TrackLab

Developer-facing notes on the architecture. The measurement math is documented for educators in
[model.md](./model.md).

## Architecture Overview

TrackLab is a single-screen SceneryStack application for video kinematics. Unlike forward physics
sims, playback is driven by the HTML `<video>` element — `TrackLabModel.step()` is a no-op. The code
separates into:

```
src/track-lab/model/
  ├─ TrackLabModel.ts           thin coordinator: pixel→model, source activation, retransform hook
  ├─ VideoPlaybackModel.ts      current time, frame rate, playback rate, frame count
  ├─ VideoSourceModel.ts        uploads, webcam blobs, bundled vs user video flag
  ├─ TrackingModel.ts           tracks[], kinematics cache, OpenCVTracker facade
  ├─ OverlayToolsModel.ts       axes, calibration, tape, angle tool, modelViewTransformProperty
  ├─ ModelViewTransformFactory.ts   T(origin)·R(θ)·S(s,−s)
  ├─ Track.ts / TrackExporter.ts    data shapes and CSV export
  └─ KinematicsComputer.ts      pure finite-difference kinematics (no axon deps)

src/track-lab/view/
  ├─ TrackLabScreenView.ts      layout: panel, video, graph, table
  ├─ VideoPlayerNode.ts         hosts <video> + overlay stack
  ├─ CoordinateSystemNode / CalibrationToolNode / DigitizingOverlayNode / AutoTrackerNode
  ├─ KinematicsGraphNode / DataTableNode / ControlPanel / …
  └─ TrackLabScreenSummaryContent.ts, TrackLabKeyboardHelpContent.ts

src/track-lab/view/graph/
  ├─ ConfigurableGraph.ts       draggable/resizable plot shell
  ├─ GraphDataManager.ts / GraphRenderer.ts / PlottableProperty.ts
  └─ *GestureHandler.ts          pan, zoom, resize, axis drag

src/common/tracking/
  └─ OpenCVTracker.ts           main-thread facade → Web Worker template matcher

src/preferences/                TrackLabPreferencesModel, TrackLabPreferencesNode, trackLabQueryParameters
src/webcam.ts                   camera acquisition (used by model and view)
src/TrackLabColors.ts / TrackLabConstants.ts
```

Data flows Model → View through AXON `Property` objects. `KinematicsComputer` and
`ModelViewTransformFactory` are pure and unit-testable without SceneryStack.

## Key design decisions

- **Composed sub-models.** `TrackLabModel` delegates to four focused models and only handles
  cross-cutting orchestration (e.g. `recordTrackPoint`, `activateUpload`, MVT change → retransform).
- **MVT retransform invariant.** Track points are stored in **model coordinates**. When axes or
  calibration change, `overlayTools.modelViewTransformProperty` fires and
  `TrackingModel.retransformTrackPoints(prev, next)` maps each point through pixel space so marks
  stay visually anchored.
- **Kinematics cache.** `trackKinematicsProperty` is a `DerivedProperty` keyed by track id; cache
  validity uses **array identity** (`cached.points === track.points`). `removeTrack()` evicts cache
  entries to avoid unbounded growth.
- **OpenCV off the main thread.** Template matching runs in a Web Worker; `TrackingModel.initTracker`
  uses a monotonic `initVersion` to discard stale async results after `resetTracker()`.
- **Guarded video timing, scrubber ticks, and pinch-zoom.** `VideoPlaybackModel.updateDuration()`
  accepts only finite positive durations (retaining the previous duration while metadata is
  unavailable). `PlaybackControlsNode` skips scrubber tick allocation when `duration * frameRate`
  overflows to a non-finite frame count so tick loops cannot allocate indefinitely. Pinch-zoom in
  `AxisGestureHandler` and `ZoomGestureHandler` clamps finger separation to
  `GRAPH_MIN_PINCH_DISTANCE` (1 px) so touching fingers cannot divide by zero.
- **Webcam stream release on stale/failed opens.** `WebcamRecorder.startPreview()` in `src/webcam.ts`
  tags each request with a monotonic `previewRequestId` invalidated by `stopPreview()`, `cleanup()`,
  or newer requests, so late `getUserMedia()` resolutions or rejected `play()` calls stop their own
  `MediaStream` tracks. `WebcamPanel.open()` similarly stops if Cancel arrives during the permission
  prompt.
- **Wall-clock timers (documented exceptions).** Webcam init, FPS sampling, and source-switch debounce
  use `setTimeout`/`setInterval` — real hardware timing, not sim clock (see `AGENTS.md`).

## Model / view design

- `TrackLabModel.recordTrackPoint(trackId, pixelPoint)` reads playback time/frame from
  `VideoPlaybackModel`, converts pixels via the current MVT, and calls `TrackingModel.addPointToTrack`.
- Activating a new source (`activateRecording`, `activateUpload`, `activateBundledVideo`) resets
  tracking atomically.
- **CanvasNode digitizing magnifier.** `DigitizingOverlayNode` paints the circular lens, border,
  crosshair, and drop shadow through a Scenery `CanvasNode` (`MagnifierNode`) rather than a bare
  DOM `<canvas>`, reading `TrackLabColors` at paint time and repainting on profile changes.
- **Keyboard paths for ROI selection and moving the data table.** `AutoTrackerNode` attaches a
  `KeyboardDragListener` and `KeyboardListener` (`Enter` marks the two ROI corners; blur cancels an
  in-progress selection) to the focusable tracking area alongside the pointer drag. `DataTableNode`
  makes its title label focusable with a `KeyboardDragListener` to move the table, keeping arrow
  keys separate from the four corner resize handles.
- `TableRenderer.ts` builds the data table as real DOM; track colors use `TRACK_COLORS[i].toCSS()`
  (documented carve-out for CSS strings).
- Colors: `ProfileColorProperty` in `TrackLabColors.ts`; layout in `TrackLabConstants.ts`.

## Disposal conventions

- `OpenCVTracker.dispose()` is called from `TrackingModel.reset()` and `resetTracker()`.
- **Reused kinematics `LinePlot`s.** `KinematicsGraphNode.updateGraph()` updates existing Bamboo
  `LinePlot` instances in place via `ConfigurableGraph.setTrackData()` and drops deselected tracks
  with `retainOnlyTracks()` instead of clearing and recreating plots on every update.
  `ConfigurableGraph.dispose()` clears and disposes every track plot.
- **Subtree teardown for replaced chrome.** Replaced dynamic subtrees — the scrubber in
  `PlaybackControlsNode`, track checkboxes in `KinematicsGraphNode`, and `TrackRowNode` rows in
  `TrackListPanel` — are torn down with `disposeSubtree()` so child nodes release sim-lifetime
  Property links.
- **Complete panel teardown.** `VideoPlayerNode` (pauses `<video>`, clears `srcObject`/`src`, revokes
  its blob URL, aborts document `keydown`/`seeked` listeners, and disposes overlay/header/resize
  chrome), `VideoSourceControlNode` (unlinks model listeners, removes the hidden file input, and
  disposes controls and `WebcamPanel`), `AutoTrackerNode`, `DigitizingOverlayNode`, `DataTableNode`,
  `WebcamPanel`, and `TrackListPanel` all implement full `dispose()` paths covered by
  `tests/memory-leak.test.ts`.

## Testing

Requires Node ≥ 26 (`engines.node: ">=26"`).

- `npm test` (Vitest with `--expose-gc`):
  - Model & graph unit tests under `tests/track-lab/model/` (`KinematicsComputer.test.ts`,
    `ModelViewTransformFactory.test.ts`, `TrackExporter.test.ts`, `TrackRetiming.test.ts`,
    `TrackingModel.test.ts`, `VideoPlaybackModel.test.ts`) and `tests/track-lab/view/graph/GraphDataManager.test.ts`
  - View, webcam & tracker tests: `tests/track-lab/view/AutoTrackerNode.test.ts`,
    `tests/track-lab/view/WebcamPanel.test.ts`, `tests/tracking/OpenCVTracker.test.ts`,
    `tests/webcam.test.ts`
  - `tests/memory-leak.test.ts` — WeakRef/GC and listener-count regressions covering `TrackRowNode`
    rebuilds, `PlaybackControlsNode` scrubber replacement (including frame-count overflow),
    `KinematicsGraphNode` `LinePlot` reuse, `VideoPlayerNode`, `VideoSourceControlNode`,
    `AutoTrackerNode`, `DigitizingOverlayNode`, `DataTableNode`, `WebcamPanel`, and `TrackListPanel`
- `npm run test:soak` — headless (`tests/soak/headless.soak.ts` via `vitest.soak.config.ts`) and
  browser (`tests/soak/browser.spec.ts`) leak soaks
- `npm run test:fuzz` (`test:fuzz:quick` / `test:fuzz:long`) — Playwright fuzz smoke (`tests/fuzz/fuzz.spec.ts`)
- `npm run test:architecture` — `tests/architecture.node-test.ts` and `tests/biome-plugins.node-test.ts`

## Multi-screen simulations

Single-screen sim. To split capture and analysis, follow [SceneryStackTemplate `doc/multi-screen.md`](https://github.com/OpenLyceum/SceneryStackTemplate/blob/main/doc/multi-screen.md).
