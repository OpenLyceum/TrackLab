# TrackLab — Implementation Notes

The [model](model.md) explains how observations become graph values.

## Architecture

`TrackLabModel` in `src/track-lab/model/` coordinates four owners.
`VideoSourceModel` manages user media, `VideoPlaybackModel` holds time and
display transforms, `OverlayToolsModel` defines the calibration and axes,
and `TrackingModel` owns tracks, undo, derived kinematics and the tracker.
Source activation resets tracking before installing the new media settings.
The model's `step` is empty. Media events supply elapsed time.

## Key design decisions

- `buildModelViewTransform` maps model positions to video-local pixels.
  Degenerate calibration returns identity. Keep screen pan and zoom separate.
  On recalibration, map each point through the old forward transform and the
  new inverse, including the undo point.
- `recordTrackPoint` uses `addOrReplacePointOnTrack` for manual corrections.
  `AutoTrackerNode` uses `addPointToTrack` to preserve an existing point.
  Replace changed point arrays because the kinematics cache compares their
  identity. Removing a track evicts its cache entry. Symbols advance from
  A through Z without reuse until tracking resets.
- `retimeTrackPoints` derives frame numbers from stored times, including
  the undo point. `KinematicsComputer.ts` differentiates by timestamp.
  `TrackExporter.ts` merges by frame, takes the first time seen in each row
  and prints times and coordinates to four decimal places.
- For programmatic seeks, write `currentTimeProperty`. `VideoPlayerNode`
  guards against feedback during scrubbing and ignores discrepancies below
  half a frame. `PlaybackControlsNode` skips nonfinite tick counts and
  releases replaced sliders, including replacements that never entered
  the scene. Graph pinch handlers floor the distance divisor at one pixel.

## Media and asynchronous work

The sample menu in `VideoSourceControlNode.ts` lists filenames, encoded frame
rates (30 or 29.97 fps) and decoded frame counts explicitly. When replacing a
clip under `videos/`, check decoded frame counts and packet timestamps against
that list. The `serveVideos` plugin in `vite.config.ts` supports byte ranges
for seeking. Test a seek into the middle of the file on the deployment host as
well.

`src/common/tracking/OpenCVTracker.ts` sends captured image data to
`public/opencv-worker.js`. The worker blurs both grayscale images before
`TM_CCOEFF_NORMED` matching. A local score below 0.25 prompts a full-frame
retry on the same capture. A second low score yields no observation.
Capture the track ID, frame and video time before awaiting the match.
`initVersion` invalidates pending initialization when tracking resets.

In `src/webcam.ts`, `previewRequestId` prevents a late camera open from
taking over a newer preview. Failed or superseded opens must stop their
own streams. `WebcamPanel` also handles cancellation during permission
requests. Camera timeouts and recording timers use wall time.

## Accessibility

In `AutoTrackerNode` move the selection cursor by keyboard and press Enter
at each corner. Losing focus cancels a partial selection. The table title
has a separate keyboard drag listener for moving the table independently
of its resize handles. `DigitizingOverlayNode` paints its magnifier with a
`CanvasNode` so it stays in the overlay coordinate system.

## Testing

`KinematicsComputer.test.ts` checks irregular quadratic samples through both
endpoints. `ModelViewTransformFactory.test.ts`, `TrackingModel.test.ts` and
`TrackRetiming.test.ts` cover pixel anchoring, undo, replacement and frame
collisions. `TrackExporter.test.ts` checks sparse rows. `OpenCVTracker.test.ts`
and `AutoTrackerNode.test.ts` cover same-frame retries and changes of active
track during a match. `webcam.test.ts` and `WebcamPanel.test.ts` exercise
decoder cleanup, pending permission and stale streams.
