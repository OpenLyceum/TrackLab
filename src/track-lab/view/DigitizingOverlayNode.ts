/**
 * DigitizingOverlayNode.ts
 *
 * Overlay UI for manual particle tracking. Provides a crosshair cursor and
 * magnified view to help users precisely click on particle positions.
 */

import type { TReadOnlyProperty } from "scenerystack/axon";
import { Bounds2, type Dimension2, type Transform3, Vector2 } from "scenerystack/dot";
import { Shape } from "scenerystack/kite";
import { StringUtils } from "scenerystack/phetcommon";
import { CanvasNode, FireListener, KeyboardListener, Node, Path, Rectangle } from "scenerystack/scenery";
import { Tandem } from "scenerystack/tandem";
import { Utterance } from "scenerystack/utterance-queue";
import { StringManager } from "../../i18n/StringManager.js";
import TrackLabColors, { getTrackColor } from "../../TrackLabColors.js";
import { VIDEO_HEIGHT, VIDEO_WIDTH } from "../../TrackLabConstants.js";
import TrackLabNamespace from "../../TrackLabNamespace.js";
import type { TrackingModel } from "../model/TrackingModel.js";
import type { VideoPlaybackModel } from "../model/VideoPlaybackModel.js";

/** Narrowed dependencies passed to DigitizingOverlayNode at construction time. */
type DigitizingOverlayNodeOptions = {
  tracking: TrackingModel;
  playback: VideoPlaybackModel;
  magnifyVideoProperty: TReadOnlyProperty<boolean>;
  modelViewTransformProperty: TReadOnlyProperty<Transform3>;
  /** Record a digitized point on the given track at the given pixel position. */
  recordPoint: (trackId: string, pixelPoint: Vector2) => void;
  /** Delete the active track's point at the current frame, if there is one. */
  erasePoint: () => void;
};

const OUTER_R = 20;
const INNER_R = 3;
const CUR_LW = 1;
const CUR_SHADOW_LW = 2.5; // wider shadow stroke for contrast on all backgrounds

// For touch input the crosshair is drawn above the contact point so the finger
// does not occlude the target.  The recorded position is still the true touch
// coordinate; only the visual indicator is shifted.
const TOUCH_CURSOR_OFFSET_Y = 64; // px — upward shift of the crosshair for touch

const MAG_SIZE = 175;
const MAG_ZOOM = 4;
const MAG_BORDER_WIDTH = 2;
const MAG_CROSSHAIR_RADIUS = 8;
const MAG_CROSSHAIR_GAP = 2;
const MAG_CROSSHAIR_LINE_WIDTH = 1;

const MARK_DOT_RADIUS = 2; // radius of each digitized-point dot drawn on the video

// Ring drawn around the active track's point at the current frame — the point
// the erase button and the Delete key act on.  Showing the target before the
// user commits is what makes frame-based deletion legible.
const CURRENT_MARK_RING_RADIUS = 6;
const CURRENT_MARK_RING_LINE_WIDTH = 1.5;

// Magnifier canvas box-shadow: "offsetX offsetY blur color"
const MAG_SHADOW_OFFSET_X = 0; // px, horizontal shadow offset
const MAG_SHADOW_OFFSET_Y = 2; // px, vertical shadow offset
const MAG_SHADOW_BLUR = 8; // px, shadow blur radius

/** Room around the lens for the drop shadow, which paints outside the circle. */
const MAG_SHADOW_PAD = MAG_SHADOW_BLUR + Math.abs(MAG_SHADOW_OFFSET_X) + Math.abs(MAG_SHADOW_OFFSET_Y);

/**
 * Circular, zoomed view of the video around the cursor. Painted through scenery's
 * CanvasNode (not a bare DOM canvas) so it stays in the scene graph and layout like
 * every other node; colors are read from TrackLabColors at paint time.
 */
class MagnifierNode extends CanvasNode {
  private readonly videoElement: HTMLVideoElement;
  private sourceX = 0;
  private sourceY = 0;
  private sourceWidth = 0;
  private sourceHeight = 0;
  private crosshairX = MAG_SIZE / 2;
  private crosshairY = MAG_SIZE / 2;

  public constructor(videoElement: HTMLVideoElement) {
    super({
      canvasBounds: new Bounds2(-MAG_SHADOW_PAD, -MAG_SHADOW_PAD, MAG_SIZE + MAG_SHADOW_PAD, MAG_SIZE + MAG_SHADOW_PAD),
      visible: false,
      pickable: false,
    });
    this.videoElement = videoElement;
  }

  /** Show the video region (sx, sy, width, height), with the crosshair at a lens-local point. */
  public setView(sx: number, sy: number, width: number, height: number, crosshairX: number, crosshairY: number): void {
    this.sourceX = sx;
    this.sourceY = sy;
    this.sourceWidth = width;
    this.sourceHeight = height;
    this.crosshairX = crosshairX;
    this.crosshairY = crosshairY;
    this.invalidatePaint();
  }

  public override paintCanvas(context: CanvasRenderingContext2D): void {
    const radius = MAG_SIZE / 2;
    const borderColor = TrackLabColors.digitizingMagnifierBorderProperty.value.toCSS();

    // Drop shadow under the lens (formerly a CSS box-shadow on the DOM canvas).
    context.save();
    context.shadowColor = TrackLabColors.digitizingMagnifierShadowProperty.value.toCSS();
    context.shadowBlur = MAG_SHADOW_BLUR;
    context.shadowOffsetX = MAG_SHADOW_OFFSET_X;
    context.shadowOffsetY = MAG_SHADOW_OFFSET_Y;
    context.fillStyle = borderColor;
    context.beginPath();
    context.arc(radius, radius, radius, 0, Math.PI * 2);
    context.fill();
    context.restore();

    context.save();
    context.beginPath();
    context.arc(radius, radius, radius, 0, Math.PI * 2);
    context.clip();
    if (this.sourceWidth > 0 && this.sourceHeight > 0) {
      context.drawImage(
        this.videoElement,
        this.sourceX,
        this.sourceY,
        this.sourceWidth,
        this.sourceHeight,
        0,
        0,
        MAG_SIZE,
        MAG_SIZE,
      );
    }
    context.restore();

    context.strokeStyle = borderColor;
    context.lineWidth = MAG_BORDER_WIDTH;
    context.beginPath();
    context.arc(radius, radius, radius - MAG_BORDER_WIDTH / 2, 0, Math.PI * 2);
    context.stroke();

    const x = this.crosshairX;
    const y = this.crosshairY;
    context.strokeStyle = TrackLabColors.digitizingMagnifierCrosshairProperty.value.toCSS();
    context.lineWidth = MAG_CROSSHAIR_LINE_WIDTH;
    context.beginPath();
    context.moveTo(x - MAG_CROSSHAIR_RADIUS, y);
    context.lineTo(x - MAG_CROSSHAIR_GAP, y);
    context.moveTo(x + MAG_CROSSHAIR_GAP, y);
    context.lineTo(x + MAG_CROSSHAIR_RADIUS, y);
    context.moveTo(x, y - MAG_CROSSHAIR_RADIUS);
    context.lineTo(x, y - MAG_CROSSHAIR_GAP);
    context.moveTo(x, y + MAG_CROSSHAIR_GAP);
    context.lineTo(x, y + MAG_CROSSHAIR_RADIUS);
    context.stroke();
  }
}

/**
 * Manual digitizing overlay for placing track points on the video.
 * Renders a custom crosshair cursor and magnifier, and places dots on click.
 */
export class DigitizingOverlayNode extends Node {
  private readonly disposeDigitizingOverlay: () => void;

  public constructor(videoElement: HTMLVideoElement, options: DigitizingOverlayNodeOptions, onPointAdded: () => void) {
    super();

    const { tracking, playback, magnifyVideoProperty, modelViewTransformProperty } = options;

    // Custom cursor: circle + 4 crosshair segments that stop at an empty centre.
    // Built as a single composite shape shared by both layers so positions are
    // always in sync. The shadow layer (wider, dark stroke) renders first and
    // gives the same dual-layer contrast used by CalibrationToolNode and
    // CoordinateSystemNode — visible on both dark and light video backgrounds.
    const cursorShape = new Shape();
    cursorShape.circle(0, 0, OUTER_R);
    cursorShape.moveTo(-OUTER_R, 0).lineTo(-INNER_R, 0);
    cursorShape.moveTo(INNER_R, 0).lineTo(OUTER_R, 0);
    cursorShape.moveTo(0, -OUTER_R).lineTo(0, -INNER_R);
    cursorShape.moveTo(0, INNER_R).lineTo(0, OUTER_R);

    // Shadow layer (rendered first, underneath) for contrast on all backgrounds
    const cursorShadow = new Path(cursorShape, {
      stroke: TrackLabColors.coordShadowStrokeProperty,
      lineWidth: CUR_SHADOW_LW,
    });
    // Main cursor stroke (rendered on top of shadow)
    const cursorMain = new Path(cursorShape, {
      stroke: TrackLabColors.digitizingCursorStrokeProperty,
      lineWidth: CUR_LW,
    });

    const cursorNode = new Node({
      visible: false,
      pickable: false,
      children: [cursorShadow, cursorMain],
    });

    // ── Magnifier (zoomed view near the cursor) ─────────────────────────────
    const magnifierNode = new MagnifierNode(videoElement);

    // The lens reads its colors at paint time; repaint when a profile color changes.
    const repaintMagnifier = () => magnifierNode.invalidatePaint();
    TrackLabColors.digitizingMagnifierBorderProperty.lazyLink(repaintMagnifier);
    TrackLabColors.digitizingMagnifierCrosshairProperty.lazyLink(repaintMagnifier);
    TrackLabColors.digitizingMagnifierShadowProperty.lazyLink(repaintMagnifier);

    // Track the last known cursor position so the magnifier can be redrawn
    // when the video frame changes without mouse movement.
    let lastLocalPt: Vector2 | null = null;

    /**
     * Computes the rendered video bounds within the display element,
     * accounting for letterboxing/pillarboxing when aspect ratios differ.
     * Cached and only recomputed when the video's intrinsic dimensions change.
     */
    type VideoBoundsCache = {
      renderedW: number;
      renderedH: number;
      offsetX: number;
      offsetY: number;
      videoW: number;
      videoH: number;
    };
    let cachedVideoBounds: VideoBoundsCache | null = null;

    const computeRenderedVideoBounds = (): VideoBoundsCache => {
      const displayW = videoElement.width;
      const displayH = videoElement.height;
      const videoW = videoElement.videoWidth || displayW;
      const videoH = videoElement.videoHeight || displayH;

      const displayAspect = displayW / displayH;
      const videoAspect = videoW / videoH;

      let renderedW: number;
      let renderedH: number;
      let offsetX: number;
      let offsetY: number;

      if (videoAspect > displayAspect) {
        renderedW = displayW;
        renderedH = displayW / videoAspect;
        offsetX = 0;
        offsetY = (displayH - renderedH) / 2;
      } else {
        renderedH = displayH;
        renderedW = displayH * videoAspect;
        offsetX = (displayW - renderedW) / 2;
        offsetY = 0;
      }

      return { renderedW, renderedH, offsetX, offsetY, videoW, videoH };
    };

    // Invalidate the cache whenever the video's intrinsic dimensions become available.
    const onMetadata = () => {
      cachedVideoBounds = null;
    };
    videoElement.addEventListener("loadedmetadata", onMetadata);

    const getRenderedVideoBounds = (): VideoBoundsCache => {
      if (!cachedVideoBounds) {
        cachedVideoBounds = computeRenderedVideoBounds();
      }
      return cachedVideoBounds;
    };

    const updateMagnifier = (localX: number, localY: number, crosshairX: number, crosshairY: number) => {
      const { renderedW, renderedH, offsetX, offsetY, videoW, videoH } = getRenderedVideoBounds();

      const videoX = ((localX - offsetX) / renderedW) * videoW;
      const videoY = ((localY - offsetY) / renderedH) * videoH;

      const srcW = (MAG_SIZE / MAG_ZOOM) * (videoW / renderedW);
      const srcH = (MAG_SIZE / MAG_ZOOM) * (videoH / renderedH);
      const sx = videoX - srcW / 2;
      const sy = videoY - srcH / 2;

      magnifierNode.setView(sx, sy, srcW, srcH, crosshairX, crosshairY);
    };

    const a11yStrings = StringManager.getInstance().getSimA11yStrings();

    const digitizingOverlay = new Rectangle(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, {
      fill: "transparent",
      cursor: "none",
      visible: false,
      tagName: "div",
      focusable: true,
      accessibleName: a11yStrings.digitizingAreaStringProperty,
    });
    digitizingOverlay.addChild(cursorNode);
    digitizingOverlay.addChild(magnifierNode);

    // ── Resize overlay to match the loaded video's display dimensions ──────
    const videoDimensionsListener = (dims: Dimension2) => {
      digitizingOverlay.setRect(0, 0, dims.width, dims.height);
    };
    playback.videoDimensionsProperty.link(videoDimensionsListener);

    const updateMagnifierAtLastPt = () => {
      if (!(lastLocalPt && magnifierNode.visible)) {
        return;
      }
      const { width: overlayW, height: overlayH } = playback.videoDimensionsProperty.value;
      const magX = Math.max(0, Math.min(lastLocalPt.x - MAG_SIZE / 2, overlayW - MAG_SIZE));
      const magY = Math.max(0, Math.min(lastLocalPt.y - MAG_SIZE / 2, overlayH - MAG_SIZE));
      const crosshairX = lastLocalPt.x - magX;
      const crosshairY = lastLocalPt.y - magY;
      updateMagnifier(lastLocalPt.x, lastLocalPt.y, crosshairX, crosshairY);
    };

    digitizingOverlay.addInputListener({
      move: (event) => {
        // For touch: the crosshair sits above the finger so the target is visible.
        // Use the offset position as the "current point" everywhere so the
        // recorded coordinate matches the crosshair, not the raw contact point.
        const rawLocalPt = digitizingOverlay.globalToLocalPoint(event.pointer.point);
        const localPt = event.pointer.type === "touch" ? rawLocalPt.plusXY(0, -TOUCH_CURSOR_OFFSET_Y) : rawLocalPt;
        lastLocalPt = localPt;
        cursorNode.translation = localPt;
        cursorNode.visible = true;

        const { width: overlayW, height: overlayH } = playback.videoDimensionsProperty.value;
        const magX = Math.max(0, Math.min(localPt.x - MAG_SIZE / 2, overlayW - MAG_SIZE));
        const magY = Math.max(0, Math.min(localPt.y - MAG_SIZE / 2, overlayH - MAG_SIZE));
        magnifierNode.x = magX;
        magnifierNode.y = magY;

        if (magnifyVideoProperty.value) {
          const crosshairX = localPt.x - magX;
          const crosshairY = localPt.y - magY;
          updateMagnifier(localPt.x, localPt.y, crosshairX, crosshairY);
          magnifierNode.visible = true;
        } else {
          magnifierNode.visible = false;
        }
      },
      exit: () => {
        cursorNode.visible = false;
        magnifierNode.visible = false;
      },
    });

    // ── Mark dots layer ─────────────────────────────────────────────────────
    // One Path per track is reused across rebuilds.  This avoids allocating
    // and discarding SceneryStack nodes on every video frame (~30 Hz during
    // playback), which caused significant GC pressure with many track points.
    const marksLayer = new Node({ pickable: false });
    const trackPaths = new Map<string, Path>(); // track id → Path

    // A single reused Path holding at most one ring — never one node per point,
    // which is what the per-track batching above exists to avoid.
    const currentMarkRing = new Path(null, {
      stroke: TrackLabColors.digitizingCursorStrokeProperty,
      lineWidth: CURRENT_MARK_RING_LINE_WIDTH,
      fill: null,
      pickable: false,
    });

    const rebuildMarks = () => {
      const currentFrame = playback.currentFrameProperty.value;
      const mvt = modelViewTransformProperty.value;
      const tracks = tracking.tracksProperty.value;
      const activeTrackIds = new Set(tracks.map((t) => t.id));

      // Update or create one Path per track.
      for (const track of tracks) {
        let path = trackPaths.get(track.id);
        if (!path) {
          path = new Path(null, { fill: getTrackColor(track.colorIndex), pickable: false });
          trackPaths.set(track.id, path);
          marksLayer.addChild(path);
        }
        const shape = new Shape();
        for (const point of track.points) {
          if (point.frame <= currentFrame) {
            const localPt = mvt.transformPosition2(new Vector2(point.x, point.y));
            shape.circle(localPt.x, localPt.y, MARK_DOT_RADIUS);
          }
        }
        path.shape = shape;
      }

      // Remove paths for tracks that have been deleted.
      for (const [id, path] of trackPaths) {
        if (!activeTrackIds.has(id)) {
          marksLayer.removeChild(path);
          path.dispose();
          trackPaths.delete(id);
        }
      }

      // Ring the erase target: the active track's point at the current frame.
      const activeId = tracking.activeTrackIdProperty.value;
      const activeTrack = activeId === null ? undefined : tracks.find((t) => t.id === activeId);
      const currentPoint = activeTrack?.points.find((p) => p.frame === currentFrame);
      if (currentPoint) {
        const localPt = mvt.transformPosition2(new Vector2(currentPoint.x, currentPoint.y));
        currentMarkRing.shape = new Shape().circle(localPt.x, localPt.y, CURRENT_MARK_RING_RADIUS);
      } else {
        currentMarkRing.shape = null;
      }
    };

    const currentTimeListener = () => {
      rebuildMarks();
      updateMagnifierAtLastPt();
    };
    playback.currentTimeProperty.link(currentTimeListener);

    const tracksListener = () => rebuildMarks();
    tracking.tracksProperty.link(tracksListener);

    const mvtListener = () => rebuildMarks();
    modelViewTransformProperty.link(mvtListener);

    const frameRateListener = () => rebuildMarks();
    playback.frameRateProperty.link(frameRateListener);

    const activeTrackListener = (activeId: string | null) => {
      digitizingOverlay.visible = activeId !== null;
      if (!activeId) {
        cursorNode.visible = false;
      }
      // The erase-target ring follows the active track, so it must be redrawn
      // when the active track changes, not only when points change.
      rebuildMarks();
    };
    tracking.activeTrackIdProperty.link(activeTrackListener);

    const magnifyListener = (magnify: boolean) => {
      if (!magnify) {
        magnifierNode.visible = false;
      }
    };
    magnifyVideoProperty.link(magnifyListener);

    const pointRecordedUtterance = new Utterance();
    const responses = StringManager.getInstance().getSimA11yStrings().responses;

    digitizingOverlay.addInputListener(
      new FireListener({
        fire: (event) => {
          if (!event) {
            return;
          }
          const activeId = tracking.activeTrackIdProperty.value;
          if (!activeId) {
            return;
          }

          const track = tracking.tracksProperty.value.find((t) => t.id === activeId);
          if (!track) {
            return;
          }

          const rawLocalPt = digitizingOverlay.globalToLocalPoint(event.pointer.point);
          const localPt = event.pointer.type === "touch" ? rawLocalPt.plusXY(0, -TOUCH_CURSOR_OFFSET_Y) : rawLocalPt;
          const frame = playback.currentFrameProperty.value;

          options.recordPoint(activeId, localPt);
          pointRecordedUtterance.alert = StringUtils.fillIn(responses.pointRecordedPatternStringProperty.value, {
            symbol: track.symbol,
            frame: String(frame),
          });
          digitizingOverlay.addAccessibleContextResponse(pointRecordedUtterance);
          onPointAdded();
        },
        tandem: Tandem.OPT_OUT,
      }),
    );

    // Delete/Backspace erases the point under the ring. The overlay is
    // focusable so keyboard users reach this without a pointer; the erase
    // button in the playback controls does the same thing.
    digitizingOverlay.addInputListener(
      new KeyboardListener({
        keys: ["delete", "backspace"],
        fire: () => options.erasePoint(),
      }),
    );

    marksLayer.addChild(currentMarkRing);
    this.addChild(digitizingOverlay);
    this.addChild(marksLayer);

    // Store cleanup function
    this.disposeDigitizingOverlay = () => {
      videoElement.removeEventListener("loadedmetadata", onMetadata);
      TrackLabColors.digitizingMagnifierBorderProperty.unlink(repaintMagnifier);
      TrackLabColors.digitizingMagnifierCrosshairProperty.unlink(repaintMagnifier);
      TrackLabColors.digitizingMagnifierShadowProperty.unlink(repaintMagnifier);
      playback.videoDimensionsProperty.unlink(videoDimensionsListener);
      playback.currentTimeProperty.unlink(currentTimeListener);
      tracking.tracksProperty.unlink(tracksListener);
      modelViewTransformProperty.unlink(mvtListener);
      playback.frameRateProperty.unlink(frameRateListener);
      tracking.activeTrackIdProperty.unlink(activeTrackListener);
      magnifyVideoProperty.unlink(magnifyListener);
      for (const path of trackPaths.values()) {
        path.dispose();
      }
      trackPaths.clear();
      currentMarkRing.dispose();
      // Links to a sim-lifetime accessible-name Property.
      digitizingOverlay.dispose();
    };
  }

  public override dispose(): void {
    this.disposeDigitizingOverlay();
    super.dispose();
  }
}

TrackLabNamespace.register("DigitizingOverlayNode", DigitizingOverlayNode);
