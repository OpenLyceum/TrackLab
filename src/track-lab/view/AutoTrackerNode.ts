/**
 * AutoTrackerNode.ts
 *
 * Overlay UI for the auto-tracking tool. Allows users to define a search region
 * and template, then displays the tracked trail and tracking status.
 */

import type { TReadOnlyProperty } from "scenerystack/axon";
import { type Dimension2, roundSymmetric, type Transform3, Vector2 } from "scenerystack/dot";
import { Shape } from "scenerystack/kite";
import {
  DragListener,
  KeyboardDragListener,
  KeyboardListener,
  Line,
  Node,
  Path,
  Rectangle,
  Text,
  VBox,
} from "scenerystack/scenery";
import { PhetFont } from "scenerystack/scenery-phet";
import { Tandem } from "scenerystack/tandem";
import type { TrackerRegion } from "../../common/tracking/OpenCVTracker.js";
import { StringManager } from "../../i18n/StringManager.js";
import TrackLabColors from "../../TrackLabColors.js";
import { OVERLAY_DRAG_SPEED, OVERLAY_SHIFT_DRAG_SPEED, VIDEO_HEIGHT, VIDEO_WIDTH } from "../../TrackLabConstants.js";
import TrackLabNamespace from "../../TrackLabNamespace.js";
import type { TrackingModel } from "../model/TrackingModel.js";
import type { VideoPlaybackModel } from "../model/VideoPlaybackModel.js";

/** Narrowed dependencies passed to AutoTrackerNode at construction time. */
type AutoTrackerNodeOptions = {
  tracking: TrackingModel;
  playback: VideoPlaybackModel;
  modelViewTransformProperty: TReadOnlyProperty<Transform3>;
  /** Resolves once the video element shows the model's current frame. */
  waitForFrame: () => Promise<void>;
};

const MAX_TRAIL = 150;
const CROSSHAIR_SIZE = 16;
const HINT_FONT_SIZE = 15;
const SELECTION_LINE_WIDTH = 2;
const SELECTION_LINE_DASH: number[] = [6, 3];
const CROSSHAIR_LINE_WIDTH = 2;
const CROSSHAIR_CIRCLE_RADIUS = 6; // small filled circle at crosshair centre
const MIN_REGION_SIZE = 4; // minimum pixel width/height to begin tracking
const TRAIL_DOT_RADIUS = 3; // radius of each past-position dot in the trail
const LABELS_SPACING = 8; // vertical gap between hint text and error text

/**
 * Transparent SceneryStack overlay that sits directly on top of the video element.
 *
 * Workflow:
 *  1. When visible, shows a "drag to select" hint.
 *  2. User drags a bounding box around the object to track.
 *  3. AutoTrackerNode captures the template and starts tracking.
 *  4. If no track is active, a new track is automatically created and activated.
 *  5. The centre of the box is recorded at the current frame. The node then steps
 *     through every later frame: seek, wait for the picture, match, record. The
 *     clip is not played, because playback shows frames faster than they can be
 *     matched and some would be skipped.
 *  6. The best match is shown as a red crosshair and past positions as green dots.
 *  7. The run ends at the last frame, or when the user plays, seeks, removes the
 *     track, selects again or turns auto-tracking off.
 *
 * Local coordinates of this node correspond directly to video-pixel coordinates
 * (0,0 = top-left of video) because it is added to the same layer as the video
 * DOM node at position (0,0).
 */
export class AutoTrackerNode extends Node {
  private readonly tracking: TrackingModel;

  // ── Trail: O(1) ring buffer ────────────────────────────────────────────
  // Using a fixed-size circular buffer instead of a plain array so that the
  // oldest-point eviction at 30 Hz is O(1) rather than O(n) (Array.shift).
  private readonly trailBuf: Array<{ x: number; y: number }> = new Array(MAX_TRAIL);
  private trailHead = 0; // index of the slot where the NEXT write will land
  private trailSize = 0; // number of valid entries (0 … MAX_TRAIL)

  private readonly hintText: Text;
  private readonly errorText: Text;
  private readonly selectionRect: Rectangle;
  private readonly trailPath: Path;
  private readonly crosshairH: Line;
  private readonly crosshairV: Line;
  private readonly crosshairCircle: Path;
  private selecting = false;
  private selStart = Vector2.ZERO;
  /** Bumped by reset() and by each new selection, so that an earlier run can tell it is over. */
  private runId = 0;

  private readonly disposeAutoTrackerNode: () => void;

  /**
   * @param videoElement - The video element used for pixel capture.
   * @param autoTrackingShownProperty - Combined gate (video loaded AND toggle on); controls visibility.
   * @param options - Narrowed model dependencies: tracking sub-model, specific playback properties,
   *   and the model-view transform for converting pixel coordinates to model coordinates.
   */
  public constructor(
    videoElement: HTMLVideoElement,
    autoTrackingShownProperty: TReadOnlyProperty<boolean>,
    options: AutoTrackerNodeOptions,
  ) {
    super({ visible: false });

    const { tracking, playback, modelViewTransformProperty, waitForFrame } = options;
    const { videoDimensionsProperty } = playback;
    this.tracking = tracking;

    const autoTrackerStrings = StringManager.getInstance().getAutoTrackerStrings();

    // ── Transparent hit area (receives drag events) ───────────────────────
    const hitArea = new Rectangle(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, {
      fill: "transparent",
      cursor: "crosshair",
      tagName: "div",
      focusable: true,
      accessibleHelpText: StringManager.getInstance().getSimA11yStrings().selectRegionStringProperty,
      accessibleName: autoTrackerStrings.videoTrackingAreaStringProperty,
    });
    this.addChild(hitArea);

    // ── Hint text ────────────────────────────────────────────────────────
    this.hintText = new Text(autoTrackerStrings.dragToSelectStringProperty, {
      font: new PhetFont({ size: HINT_FONT_SIZE, weight: "bold" }),
      fill: TrackLabColors.trackerHintFillProperty,
    });

    // ── Error text (shown when OpenCV fails to load or tracking init fails) ─
    this.errorText = new Text("", {
      font: new PhetFont({ size: HINT_FONT_SIZE, weight: "bold" }),
      fill: TrackLabColors.trackerCrosshairStrokeProperty,
      visible: false,
    });

    // Stack hint and error vertically so both are centred in the video area.
    const centeredLabels = new VBox({
      children: [this.hintText, this.errorText],
      spacing: LABELS_SPACING,
      align: "center",
      center: new Vector2(VIDEO_WIDTH / 2, VIDEO_HEIGHT / 2),
    });
    this.addChild(centeredLabels);

    // ── Selection rectangle ───────────────────────────────────────────────
    this.selectionRect = new Rectangle(0, 0, 0, 0, {
      stroke: TrackLabColors.trackerSelectionStrokeProperty,
      lineWidth: SELECTION_LINE_WIDTH,
      lineDash: SELECTION_LINE_DASH,
      fill: TrackLabColors.trackerSelectionFillProperty,
      visible: false,
    });
    this.addChild(this.selectionRect);

    // ── Trail (filled dots at past positions) ─────────────────────────────
    this.trailPath = new Path(null, {
      fill: TrackLabColors.trackerTrailFillProperty,
      visible: false,
    });

    // ── Crosshair at current tracked position ────────────────────────────
    const crosshairStroke = TrackLabColors.trackerCrosshairStrokeProperty;
    this.crosshairH = new Line(-CROSSHAIR_SIZE, 0, CROSSHAIR_SIZE, 0, {
      stroke: crosshairStroke,
      lineWidth: CROSSHAIR_LINE_WIDTH,
      visible: false,
    });
    this.crosshairV = new Line(0, -CROSSHAIR_SIZE, 0, CROSSHAIR_SIZE, {
      stroke: crosshairStroke,
      lineWidth: CROSSHAIR_LINE_WIDTH,
      visible: false,
    });
    this.crosshairCircle = new Path(Shape.circle(0, 0, CROSSHAIR_CIRCLE_RADIUS), {
      stroke: crosshairStroke,
      lineWidth: CROSSHAIR_LINE_WIDTH,
      visible: false,
    });
    this.addChild(this.trailPath);
    this.addChild(this.crosshairCircle);
    this.addChild(this.crosshairH);
    this.addChild(this.crosshairV);

    // ── Drag listener: region selection ──────────────────────────────────
    const selection = {
      start: (point: Vector2) => {
        this.runId++;
        // The box must be drawn on the frame it is recorded at.
        playback.isPlayingProperty.value = false;
        this.trailHead = 0;
        this.trailSize = 0;
        // resetTracker() increments the model's version counter so any in-flight
        // initTracker call will be discarded when it resolves.
        this.tracking.resetTracker();
        this.setCrosshairVisible(false);
        this.trailPath.shape = null;
        this.trailPath.visible = false;
        this.hintText.visible = false;
        this.errorText.visible = false;

        this.selStart = point;
        this.selecting = true;
        this.selectionRect.setRect(this.selStart.x, this.selStart.y, 0, 0);
        this.selectionRect.visible = true;
      },
      drag: (p: Vector2) => {
        if (!this.selecting) {
          return;
        }
        this.selectionRect.setRect(
          Math.min(this.selStart.x, p.x),
          Math.min(this.selStart.y, p.y),
          Math.abs(p.x - this.selStart.x),
          Math.abs(p.y - this.selStart.y),
        );
      },
      end: (p: Vector2 | null) => {
        if (!this.selecting) {
          return;
        }
        this.selecting = false;
        this.selectionRect.visible = false;

        if (!p) {
          this.hintText.visible = true;
          return;
        }
        // Clamped to the video and to whole pixels, as the tracker crops its template,
        // so that the recorded centre and the later matches refer to the same point.
        const { width, height } = videoDimensionsProperty.value;
        const x0 = roundSymmetric(Math.max(0, Math.min(this.selStart.x, p.x)));
        const y0 = roundSymmetric(Math.max(0, Math.min(this.selStart.y, p.y)));
        const x1 = roundSymmetric(Math.min(width, Math.max(this.selStart.x, p.x)));
        const y1 = roundSymmetric(Math.min(height, Math.max(this.selStart.y, p.y)));
        const region = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };

        if (!(region.w > MIN_REGION_SIZE && region.h > MIN_REGION_SIZE)) {
          this.hintText.visible = true;
          return;
        }
        // Continue the active track, or create one if none is active
        if (!(tracking.activeTrackIdProperty.value || tracking.addTrackAndActivate())) {
          this.showError(autoTrackerStrings.trackLimitStringProperty.value);
          return;
        }
        // biome-ignore lint/nursery/noFloatingPromises: trackFromRegion handles every rejection.
        trackFromRegion(region);
      },
    };

    /** Record the selected region at the current frame, then follow it to the end of the video. */
    const trackFromRegion = async (region: TrackerRegion): Promise<void> => {
      const runId = this.runId;
      const trackId = tracking.activeTrackIdProperty.value;
      let frame = playback.currentFrameProperty.value;

      // Anything the user does to the video or the track ends the run.
      const isCurrent = () =>
        runId === this.runId &&
        !playback.isPlayingProperty.value &&
        playback.currentFrameProperty.value === frame &&
        tracking.tracksProperty.value.some((track) => track.id === trackId);
      // Points already on the track are kept: addPointToTrack ignores a recorded frame.
      const record = (point: { x: number; y: number }) => {
        const modelPoint = modelViewTransformProperty.value.inversePosition2(new Vector2(point.x, point.y));
        if (trackId !== null) {
          tracking.addPointToTrack(trackId, frame, playback.frameToTime(frame), modelPoint.x, modelPoint.y);
        }
        this.addToTrail(point);
      };

      try {
        await waitForFrame();
        // The first call loads the WASM module, which can take a while.
        if (!(isCurrent() && (await tracking.initTracker(videoElement, region)))) {
          return;
        }
        if (isCurrent()) {
          record({ x: region.x + region.w / 2, y: region.y + region.h / 2 });
        }
        while (isCurrent() && frame < playback.lastFrame) {
          frame++;
          playback.seekToFrame(frame);
          await waitForFrame();
          const match = isCurrent() ? await tracking.trackFrame(videoElement) : null;
          if (match && isCurrent()) {
            record(match);
          }
        }
      } catch {
        // Loading can fail under load, and reset() rejects a match in flight. Show
        // the overlay message only for a real failure, and never console.error
        // (fuzz treats that as a sim crash).
        if (runId === this.runId) {
          this.showError(autoTrackerStrings.trackingInitFailedStringProperty.value);
        }
      } finally {
        if (runId === this.runId) {
          tracking.resetTracker();
          this.setCrosshairVisible(false);
          this.hintText.visible = true;
        }
      }
    };

    const cursor = new Rectangle(-4, -4, 8, 8, {
      stroke: TrackLabColors.trackerCrosshairStrokeProperty,
      pickable: false,
      visible: false,
    });
    this.addChild(cursor);
    const moveCursor = new KeyboardDragListener({
      dragSpeed: OVERLAY_DRAG_SPEED,
      shiftDragSpeed: OVERLAY_SHIFT_DRAG_SPEED,
      drag: (_event, listener) => {
        cursor.visible = true;
        cursor.translation = hitArea.localBounds.closestPointTo(cursor.translation.plus(listener.modelDelta));
        selection.drag(cursor.translation);
      },
      tandem: Tandem.OPT_OUT,
    });
    const markCorner = new KeyboardListener({
      keys: ["enter"],
      fire: () => {
        if (this.selecting) {
          selection.end(cursor.translation);
          cursor.visible = false;
        } else {
          selection.start(cursor.translation);
          cursor.visible = true;
        }
      },
    });
    hitArea.addInputListener(moveCursor);
    hitArea.addInputListener(markCorner);
    hitArea.addInputListener({
      focus: () => {
        cursor.visible = true;
      },
      blur: () => {
        if (cursor.visible) {
          selection.end(null);
          cursor.visible = false;
        }
      },
    });

    // Pointer-only drag. Arrow keys and Enter select the same two corners above.
    const dragListener = new DragListener({
      start: (event) => {
        cursor.visible = false;
        selection.start(this.globalToLocalPoint(event.pointer.point));
      },
      drag: (event) => selection.drag(this.globalToLocalPoint(event.pointer.point)),
      end: (event) => selection.end(event && this.globalToLocalPoint(event.pointer.point)),
      tandem: Tandem.OPT_OUT,
    });
    hitArea.addInputListener(dragListener);

    // ── Resize hit-area when the loaded video's display dimensions change ──
    const videoDimensionsListener = (dims: Dimension2) => {
      hitArea.setRect(0, 0, dims.width, dims.height);
      cursor.translation = hitArea.center;
      centeredLabels.center = new Vector2(dims.width / 2, dims.height / 2);
    };
    videoDimensionsProperty.link(videoDimensionsListener);

    // ── Show/hide based on combined "video loaded && autoTracking" ────────
    const autoTrackingShownListener = (shown: boolean) => {
      if (!shown) {
        this.reset();
      }
      this.visible = shown;
      if (shown) {
        this.hintText.visible = true;
      }
    };
    autoTrackingShownProperty.link(autoTrackingShownListener);

    // ── Centralised cleanup (mirrors the disposeXxx pattern used elsewhere) ─
    this.disposeAutoTrackerNode = () => {
      this.runId++;
      autoTrackingShownProperty.unlink(autoTrackingShownListener);
      videoDimensionsProperty.unlink(videoDimensionsListener);
      this.tracking.resetTracker();
      // Both link to sim-lifetime string Properties (accessible name, hint).
      for (const listener of [moveCursor, markCorner, dragListener]) {
        hitArea.removeInputListener(listener);
        listener.dispose();
      }
      cursor.dispose();
      hitArea.dispose();
      this.hintText.dispose();
    };
  }

  private showError(message: string): void {
    this.errorText.string = message;
    this.errorText.visible = true;
    this.hintText.visible = true;
  }

  /** O(1) ring-buffer write: overwrite the oldest slot when full. */
  private addToTrail(pt: { x: number; y: number }): void {
    this.trailBuf[this.trailHead] = pt;
    this.trailHead = (this.trailHead + 1) % MAX_TRAIL;
    if (this.trailSize < MAX_TRAIL) {
      this.trailSize++;
    }
    this.updateTrackerVisuals(pt);
  }

  private setCrosshairVisible(visible: boolean): void {
    this.crosshairH.visible = visible;
    this.crosshairV.visible = visible;
    this.crosshairCircle.visible = visible;
  }

  private updateTrackerVisuals(pt: { x: number; y: number }): void {
    const shape = new Shape();
    // Iterate the ring buffer from oldest to newest.
    // tail = (head - size + MAX_TRAIL) % MAX_TRAIL is the index of the oldest entry.
    for (let i = 0; i < this.trailSize; i++) {
      const idx = (this.trailHead - this.trailSize + i + MAX_TRAIL) % MAX_TRAIL;
      const p = this.trailBuf[idx];
      if (p) {
        shape.circle(p.x, p.y, TRAIL_DOT_RADIUS);
      }
    }
    this.trailPath.shape = shape;
    this.trailPath.visible = true;

    const t = new Vector2(pt.x, pt.y);
    this.crosshairH.translation = t;
    this.crosshairV.translation = t;
    this.crosshairCircle.translation = t;
    this.setCrosshairVisible(true);
    this.hintText.visible = false;
  }

  /** Clear tracking state (template, trail, visuals, and any displayed error). */
  public reset(): void {
    this.runId++;
    // resetTracker() increments the model's version counter so any in-flight
    // initTracker rejection is treated as a cancellation rather than a real error.
    this.tracking.resetTracker();
    this.trailHead = 0;
    this.trailSize = 0;
    this.selecting = false;
    this.selectionRect.visible = false;
    this.trailPath.shape = null;
    this.trailPath.visible = false;
    this.setCrosshairVisible(false);
    this.errorText.visible = false;
  }

  public override dispose(): void {
    this.disposeAutoTrackerNode();
    super.dispose();
  }
}

TrackLabNamespace.register("AutoTrackerNode", AutoTrackerNode);
