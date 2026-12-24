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
- For programmatic seeks, call `seekToFrame` or write `currentTimeProperty`.
  While paused the model leads: `VideoPlayerNode` seeks the element to the
  middle of the current frame (`frameToSeekTime`) and never reads the time back,
  because browsers truncate `currentTime` and the error would build up. While
  playing the video leads, one write per presented frame through
  `requestVideoFrameCallback`. `PlaybackControlsNode` skips nonfinite tick counts and
  releases replaced sliders, including replacements that never entered
  the scene. Graph pinch handlers floor the distance divisor at one pixel.

## Media and asynchronous work

The sample menu in `VideoSourceControlNode.ts` lists filenames, encoded frame
rates (30 or 29.97 fps) and decoded frame counts explicitly, and
`sampleFrameTimes.ts` holds the frame times of the variable-rate WebM clips. When replacing a
clip under `videos/`, check decoded frame counts and packet timestamps against
that list. The `serveVideos` plugin in `vite.config.ts` supports byte ranges
for seeking. Test a seek into the middle of the file on the deployment host as
well.

`src/common/video/frameTimes.ts` reads frame times from the WebM or MP4
container. A duration comes from the browser (`probeVideoDuration`), through an
object URL, since Chromium rejects a `Blob` in `srcObject`. A WebM without a
stored duration ends at the start of its last frame, which some clips cannot
seek into, so `lastFrame` leaves that frame out.

`src/common/tracking/OpenCVTracker.ts` sends captured image data to
`public/opencv-worker.js`. The worker blurs both grayscale images before
`TM_CCOEFF_NORMED` matching. A local score below 0.25 prompts a full-frame
retry on the same capture. A second low score yields no observation.
`AutoTrackerNode` drives the clip frame by frame: seek, wait for `seeked`,
match, record. After each wait it checks that the user has not played, sought,
removed the track or selected again.
`initVersion` invalidates pending initialization when tracking resets.

In `src/webcam.ts`, `previewRequestId` prevents a late camera open from
taking over a newer preview. Failed or superseded opens must stop their
own streams. `WebcamPanel` keeps its own frame rate until the recording is
accepted, since writing the playback rate renumbers existing tracks. It also handles cancellation during permission
requests. Camera timeouts and recording timers use wall time.

## Accessibility

In `AutoTrackerNode` move the selection cursor by keyboard and press Enter
at each corner. Losing focus cancels a partial selection. In
`DigitizingOverlayNode` the arrow keys move the crosshair and Enter or Space
records. On touch the crosshair sits 64 px above the finger, so a point is
recorded only after a drag. Table rows are one tab stop; Up and Down move between
them and Enter goes to the frame. The table title
has a separate keyboard drag listener for moving the table independently
of its resize handles. `DigitizingOverlayNode` paints its magnifier with a
`CanvasNode` so it stays in the overlay coordinate system.

## Testing

`KinematicsComputer.test.ts` checks irregular quadratic samples through both
endpoints. `ModelViewTransformFactory.test.ts`, `TrackingModel.test.ts` and
`TrackRetiming.test.ts` cover pixel anchoring, undo, replacement and frame
collisions. `TrackExporter.test.ts` checks sparse rows. `OpenCVTracker.test.ts`
and `AutoTrackerNode.test.ts` cover same-frame retries, one point per frame and
interrupted runs. `webcam.test.ts` and `WebcamPanel.test.ts` exercise
upload metadata, pending permission and stale streams. `frameTimes.test.ts` checks
the container reader against every sample. `tests/browser/` compares the picture
on screen with the model's frame in Chromium.
