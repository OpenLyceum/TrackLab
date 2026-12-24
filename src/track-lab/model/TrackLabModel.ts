/**
 * TrackLabModel.ts
 *
 * Thin coordinator that composes four focused sub-models:
 *
 *   model.playback      – VideoPlaybackModel:  timing, frame rate, display transform
 *   model.sources       – VideoSourceModel:    webcam recordings, uploads, active blob
 *   model.tracking      – TrackingModel:       particle tracks, kinematics, OpenCV facade
 *   model.overlayTools  – OverlayToolsModel:   axes, calibration, measurement tools
 *
 * TrackLabModel itself handles cross-cutting orchestration only:
 *   - activating a video source (coordinates sources + playback properties)
 *   - converting pixel → model coordinates (uses overlayTools MVT)
 *   - re-expressing track points when the model-view transform changes
 */

import type { Vector2 } from "scenerystack/dot";
import TrackLabNamespace from "../../TrackLabNamespace.js";
import { OverlayToolsModel } from "./OverlayToolsModel.js";
import { TrackingModel } from "./TrackingModel.js";
import { VideoPlaybackModel } from "./VideoPlaybackModel.js";
import { type UploadedVideo, VideoSourceModel, type WebcamRecording } from "./VideoSourceModel.js";

// ── Re-export constants so existing imports from TrackLabModel continue to work ─
export { DEFAULT_FRAME_RATE, FRAME_RATE_RANGE, NTSC_FRAME_RATE } from "./VideoPlaybackModel.js";
export type { UploadedVideo, WebcamRecording } from "./VideoSourceModel.js";

export class TrackLabModel {
  // ── Composed sub-models ───────────────────────────────────────────────
  public readonly overlayTools = new OverlayToolsModel();
  public readonly playback = new VideoPlaybackModel();
  public readonly sources = new VideoSourceModel();
  public readonly tracking = new TrackingModel();

  public constructor() {
    // Whenever the model-view transform changes, re-express all stored track
    // points in the new coordinate system so they remain visually anchored to
    // the same pixel on the video.
    this.overlayTools.modelViewTransformProperty.lazyLink((newMvt, oldMvt) => {
      this.tracking.retransformTrackPoints(oldMvt, newMvt);
    });

    // currentFrameProperty is derived as round(time × fps), so changing the
    // frame rate renumbers the *current* frame.  Already-digitized points store
    // a frame index too, so they must be renumbered from their timestamps in
    // the same step or they stop lining up with the frame the UI is on.
    this.playback.frameRateProperty.lazyLink((frameRate) => {
      this.tracking.retimeTrackPoints(frameRate);
    });
  }

  /**
   * Convert a point from pixel/scene space to model coordinates using the
   * current model-view transform.
   */
  public pixelToModelCoords(pixelPoint: Vector2): Vector2 {
    return this.overlayTools.modelViewTransformProperty.value.inversePosition2(pixelPoint);
  }

  /**
   * Record a digitized point on the given track at the current playback position.
   *
   * The view passes raw inputs (track id + pixel position); this method
   * coordinates all sub-model interactions so the view does not need to reach
   * into playback or overlayTools directly.
   *
   * Clicking a frame that already holds a point *replaces* it: re-clicking is
   * how a user corrects a misclick, and silently ignoring the second click
   * reads as the tool being broken.  Auto-tracking keeps the first-wins policy
   * so it never clobbers a hand-placed point.
   */
  public recordTrackPoint(trackId: string, pixelPoint: Vector2): void {
    // Clicking a moving picture: stop on the frame that was on screen.
    this.playback.isPlayingProperty.value = false;
    // Same derivation as deleteTrackPointAtCurrentFrame(), so the frame a click
    // writes is exactly the frame the erase button targets.
    const frame = this.playback.currentFrameProperty.value;
    // The frame's own time: the scrubber can leave the clock between two frames.
    const time = this.playback.frameToTime(frame);
    const modelPt = this.overlayTools.modelViewTransformProperty.value.inversePosition2(pixelPoint);
    this.tracking.addOrReplacePointOnTrack(trackId, frame, time, modelPt.x, modelPt.y);
  }

  /**
   * Delete the active track's point at the current playback frame, if any.
   * Returns true when a point was actually removed.
   */
  public deleteTrackPointAtCurrentFrame(): boolean {
    const trackId = this.tracking.activeTrackIdProperty.value;
    if (trackId === null) {
      return false;
    }
    const frame = this.playback.currentFrameProperty.value;
    if (!this.tracking.hasPointAtFrame(trackId, frame)) {
      return false;
    }
    this.tracking.removePointFromTrack(trackId, frame);
    return true;
  }

  // ── Video source activation ─────────────────────────────────────────────
  // Each method sets all affected sub-model properties atomically so that no
  // intermediate state is visible to subscribers. The playback model is unloaded
  // first: the previous video's duration must not enable the controls while the
  // new one loads, or after it fails to.

  /** Activate a webcam recording as the current video source. */
  public activateRecording(recording: WebcamRecording): void {
    this.tracking.reset();
    this.playback.unload();
    this.sources.isUserVideoProperty.value = true;
    this.playback.frameTimesProperty.value = null;
    this.playback.frameRateProperty.value = recording.fps;
    this.playback.totalFrameCountProperty.value = 0;
    this.sources.currentWebcamBlobProperty.value = recording.blob;
  }

  /** Activate an uploaded video as the current video source. */
  public activateUpload(upload: UploadedVideo): void {
    this.tracking.reset();
    this.playback.unload();
    this.sources.isUserVideoProperty.value = true;
    this.playback.frameTimesProperty.value = upload.frameTimes;
    this.playback.frameRateProperty.value = upload.fps;
    this.playback.totalFrameCountProperty.value = upload.frameTimes?.length ?? 0;
    this.sources.currentWebcamBlobProperty.value = upload.blob;
  }

  /**
   * Activate a bundled (sample) video as the current video source.
   * @param frameTimes - real frame times, for clips with a variable frame rate
   */
  public activateBundledVideo(frameCount: number, fps: number, frameTimes: readonly number[] | null = null): void {
    this.tracking.reset();
    this.playback.unload();
    this.sources.isUserVideoProperty.value = false;
    this.sources.currentWebcamBlobProperty.value = null;
    this.playback.totalFrameCountProperty.value = frameCount;
    this.playback.frameTimesProperty.value = frameTimes;
    this.playback.frameRateProperty.value = fps;
  }

  public reset(): void {
    this.playback.reset();
    this.sources.reset();
    this.tracking.reset();
    this.overlayTools.reset();
  }

  public step(_dt: number): void {
    // Video playback is driven by the HTML video element; no model stepping needed.
  }
}

TrackLabNamespace.register("TrackLabModel", TrackLabModel);
