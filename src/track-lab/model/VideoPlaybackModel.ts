/**
 * VideoPlaybackModel.ts
 *
 * Reactive state for video playback: current time, duration, frame rate,
 * playback speed, display dimensions, and the video-layer transform
 * (translate + uniform scale). Extracted from TrackLabModel to keep playback
 * concerns separate from track management and video source management.
 */

import { BooleanProperty, DerivedProperty, NumberProperty, Property, type TReadOnlyProperty } from "scenerystack/axon";
import { Dimension2, Matrix3, Range, roundSymmetric, Vector2 } from "scenerystack/dot";
import { VIDEO_HEIGHT, VIDEO_WIDTH } from "../../TrackLabConstants.js";
import TrackLabNamespace from "../../TrackLabNamespace.js";

// ── Frame rate options ─────────────────────────────────────────────────────
export const DEFAULT_FRAME_RATE = 30;
export const NTSC_FRAME_RATE = 29.97;
export const FRAME_RATE_RANGE = new Range(1, 240);

// Slack for a video clock that reads just below a frame's start (s). Browsers
// truncate currentTime to microseconds and some containers store milliseconds.
const CLOCK_TOLERANCE = 1e-3;

// ── Playback speed multiplier ──────────────────────────────────────────────
// Stores the actual rate multiplier (1 = normal, 0.5 = slow, 2 = fast).
// The view maps a TimeSpeed enum to one of these values; the model never
// imports scenery-phet, so it only sees the numeric rate.
const DEFAULT_PLAYBACK_RATE = 1;
const PLAYBACK_RATE_RANGE = new Range(0.1, 4);

/**
 * Owns all reactive state related to video playback: timing, frame rate,
 * playback speed, display dimensions, and the video-layer transform.
 */
export class VideoPlaybackModel {
  public readonly isPlayingProperty = new BooleanProperty(false);
  public readonly currentTimeProperty = new NumberProperty(0, {
    range: new Range(0, Number.MAX_VALUE),
  });
  private readonly ownedDurationProperty = new NumberProperty(0, {
    range: new Range(0, Number.MAX_VALUE),
    units: "s",
  });
  public readonly durationProperty: TReadOnlyProperty<number> = this.ownedDurationProperty;

  // ── Frame rate (user-settable, default 30 fps) ─────────────────────────
  public readonly frameRateProperty = new NumberProperty(DEFAULT_FRAME_RATE, {
    range: FRAME_RATE_RANGE,
  });

  // ── Playback speed multiplier (1 = normal, 0.5 = slow, 2 = fast) ────────
  public readonly playbackRateProperty = new NumberProperty(DEFAULT_PLAYBACK_RATE, {
    range: PLAYBACK_RATE_RANGE,
  });

  // ── Real frame times when known (null = evenly spaced at frameRate) ───────
  // Seconds, ascending. Read from the file, because some clips have a variable
  // frame rate and index / frameRate then misses or repeats pictures.
  public readonly frameTimesProperty = new Property<readonly number[] | null>(null);

  // ── Exact frame count when known (0 = unknown; derive from duration × fps) ──
  public readonly totalFrameCountProperty = new NumberProperty(0, {
    range: new Range(0, Number.MAX_VALUE),
  });

  // ── Video loaded (true once a finite-duration video is loaded) ───────────
  public readonly videoLoadedProperty: TReadOnlyProperty<boolean> = new DerivedProperty(
    [this.durationProperty],
    (d) => d > 0,
  );

  // Derived frame duration for convenience
  public readonly frameDurationProperty: TReadOnlyProperty<number> = new DerivedProperty(
    [this.frameRateProperty],
    (fps) => 1 / fps,
  );

  // Derived current frame index; see timeToFrame().
  public readonly currentFrameProperty: TReadOnlyProperty<number> = new DerivedProperty(
    [
      this.currentTimeProperty,
      this.frameRateProperty,
      this.durationProperty,
      this.frameTimesProperty,
      this.totalFrameCountProperty,
    ],
    (time) => this.timeToFrame(time),
  );

  // ── Actual display dimensions of the loaded video ─────────────────────
  // Updated in VideoPlayerNode once loadedmetadata fires.  Starts at the
  // max dimensions; overlays and the OpenCV canvas react to changes.
  public readonly videoDimensionsProperty = new Property<Dimension2>(new Dimension2(VIDEO_WIDTH, VIDEO_HEIGHT));

  // ── Video display transform (translate + uniform scale) ───────────────
  // Applied to the video content layer so the video and all overlays
  // (tools, digitized points) can be dragged and magnified together while
  // keeping the same aspect ratio.
  public readonly videoScaleProperty = new NumberProperty(1, {
    range: new Range(0.5, 4),
  });
  public readonly videoOffsetProperty = new Property<Vector2>(Vector2.ZERO);
  public readonly videoTransformProperty: TReadOnlyProperty<Matrix3> = new DerivedProperty(
    [this.videoScaleProperty, this.videoOffsetProperty],
    (scale, offset) => Matrix3.translationFromVector(offset).timesMatrix(Matrix3.scaling(scale)),
  );

  // ── Video panel position in TrackLabScreenView coordinates (top-left of VideoPlayerNode) ──
  // Default is Vector2.ZERO; TrackLabScreenView sets the initial position on first layout.
  public readonly panelPositionProperty = new Property<Vector2>(Vector2.ZERO);

  // ── Uniform scale applied to the video content wrapper (not source controls) ──
  // Range 0.25–1.5; 1.0 = default (native video display size).
  public readonly panelSizeScaleProperty = new NumberProperty(1, {
    range: new Range(0.5, 1.5),
  });

  /** Accepts resolved metadata and retains the last duration while metadata is unavailable. */
  public updateDuration(seconds: number): void {
    if (Number.isFinite(seconds) && seconds > 0) {
      this.ownedDurationProperty.value = seconds;
    }
  }

  /**
   * Forget the loaded video. Called when a new source is activated or a load
   * fails, so the controls stay disabled until the new metadata arrives.
   */
  public unload(): void {
    this.isPlayingProperty.value = false;
    this.ownedDurationProperty.value = 0;
    this.currentTimeProperty.value = 0;
  }

  /**
   * Index of the last picture that can be sought to (Infinity while no video is loaded).
   * A WebM without a stored duration ends, as far as the browser is concerned, at the
   * start of its final frame. Seeking there shows the frame before it in some clips, so
   * that final frame is left out.
   */
  public get lastFrame(): number {
    if (!this.videoLoadedProperty.value) {
      return Number.POSITIVE_INFINITY;
    }
    const times = this.frameTimesProperty.value;
    if (times) {
      const lastSeekable = this.durationProperty.value - CLOCK_TOLERANCE;
      return Math.max(0, this.firstFrameAfter(times, lastSeekable) - 1);
    }
    const count =
      this.totalFrameCountProperty.value || roundSymmetric(this.durationProperty.value * this.frameRateProperty.value);
    return Math.max(0, count - 1);
  }

  /**
   * Index of the frame whose time is nearest to `time`.
   * Multiply by frame rate directly rather than dividing by frameDuration
   * (1/fps) to avoid cascading floating-point error at non-integer fps values
   * like 29.97.
   */
  public timeToFrame(time: number): number {
    const times = this.frameTimesProperty.value;
    if (!times) {
      return Math.min(roundSymmetric(time * this.frameRateProperty.value), this.lastFrame);
    }
    const next = this.firstFrameAfter(times, time);
    const isPreviousNearer = next === times.length || time - (times[next - 1] ?? -Infinity) < (times[next] ?? 0) - time;
    return Math.max(0, Math.min(isPreviousNearer ? next - 1 : next, this.lastFrame));
  }

  /** Index of the frame on screen when the video element's clock reads `clock`. */
  public clockToFrame(clock: number): number {
    const time = clock + CLOCK_TOLERANCE;
    const times = this.frameTimesProperty.value;
    const frame = times ? this.firstFrameAfter(times, time) - 1 : Math.floor(time * this.frameRateProperty.value);
    return Math.max(0, Math.min(frame, this.lastFrame));
  }

  /** Time at which `frame` is presented. This is the time stored with a digitized point. */
  public frameToTime(frame: number): number {
    return this.frameTimesProperty.value?.[frame] ?? frame / this.frameRateProperty.value;
  }

  /**
   * Where to seek the video element so that it shows `frame`. A frame's own start
   * time is the boundary with the previous frame, and rounding there can show
   * either one, so aim for the middle of the interval. Never store this value.
   */
  public frameToSeekTime(frame: number): number {
    if (frame <= 0) {
      return 0;
    }
    const start = this.frameToTime(frame);
    const nominalEnd = start + this.frameDurationProperty.value;
    const duration = this.durationProperty.value;
    const end =
      frame < this.lastFrame ? this.frameToTime(frame + 1) : duration > start ? Math.min(nominalEnd, duration) : start;
    return (start + end) / 2;
  }

  /** Binary search: index of the first entry of `times` that is greater than `time`. */
  private firstFrameAfter(times: readonly number[], time: number): number {
    let low = 0;
    let high = times.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if ((times[middle] ?? 0) <= time) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  }

  /** Pause playback and seek to the very beginning of the video. */
  public seekToStart(): void {
    this.isPlayingProperty.value = false;
    this.currentTimeProperty.value = 0;
  }

  /**
   * Pause playback and advance or retreat by exactly one frame in the given
   * direction (+1 = forward, -1 = backward), stopping at the first and last pictures.
   */
  public seekByFrames(direction: number): void {
    this.isPlayingProperty.value = false;
    if (this.videoLoadedProperty.value) {
      this.seekToFrame(this.currentFrameProperty.value + direction);
    }
  }

  /** Move the current time to `frame`, clamped to the video. The view keeps the video element in step. */
  public seekToFrame(frame: number): void {
    this.currentTimeProperty.value = this.frameToTime(Math.max(0, Math.min(frame, this.lastFrame)));
  }

  public reset(): void {
    this.isPlayingProperty.reset();
    this.currentTimeProperty.reset();
    this.ownedDurationProperty.reset();
    this.frameRateProperty.reset();
    this.playbackRateProperty.reset();
    this.totalFrameCountProperty.reset();
    this.frameTimesProperty.reset();
    this.videoDimensionsProperty.reset();
    this.videoScaleProperty.reset();
    this.videoOffsetProperty.reset();
    // panelPositionProperty is intentionally NOT reset here — TrackLabScreenView
    // restores the initial layout position via the ResetAllButton listener.
    this.panelSizeScaleProperty.reset();
  }
}

TrackLabNamespace.register("VideoPlaybackModel", VideoPlaybackModel);
