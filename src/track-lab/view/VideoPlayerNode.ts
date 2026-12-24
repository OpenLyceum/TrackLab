/**
 * VideoPlayerNode.ts
 *
 * Main video display component. Hosts the video element and all interactive overlays
 * (coordinate system, calibration, auto-tracker, digitizing).
 */

import { DerivedProperty } from "scenerystack/axon";
import { Bounds2, Dimension2, roundSymmetric, Vector2 } from "scenerystack/dot";
import { Shape } from "scenerystack/kite";
import { Circle, DOM, KeyboardListener, Node, Rectangle, RichDragListener, Text } from "scenerystack/scenery";
import { PhetFont } from "scenerystack/scenery-phet";
import TrackLabColors from "../../TrackLabColors.js";
import { VIDEO_HEIGHT, VIDEO_WIDTH } from "../../TrackLabConstants.js";
import type { TrackLabModel } from "../model/TrackLabModel.js";

// ── Frame / header geometry ────────────────────────────────────────────────────
// The "frame" is the background panel that encloses the source controls and acts
// as the primary drag target for moving the video panel.
const FRAME_INNER_PADDING = 4; // padding inside the frame above and below the source controls
const FRAME_BOTTOM_GAP = 2; // gap between frame bottom and video content top
const SEEK_TOLERANCE = 1e-4; // s; smaller differences are rounding in currentTime
const RESIZE_HANDLE_RADIUS = 5; // px radius of the corner resize knob

import { StringManager } from "../../i18n/StringManager.js";
import TrackLabNamespace from "../../TrackLabNamespace.js";
import { AutoTrackerNode } from "./AutoTrackerNode.js";
import { DigitizingOverlayNode } from "./DigitizingOverlayNode.js";
import { PlaybackControlsNode } from "./PlaybackControlsNode.js";
import { VideoSourceControlNode } from "./VideoSourceControlNode.js";
import type { WebcamPanel } from "./WebcamPanel.js";

/**
 * Hosts the HTML video element together with all video overlays (auto-tracker,
 * digitizing crosshair), the playback controls bar, and the video source
 * selector. Also synchronises playback between the video element and the model.
 */
export class VideoPlayerNode extends Node {
  /** The underlying HTML video element used for display and pixel capture. */
  private readonly videoElement: HTMLVideoElement;
  /** Webcam recording panel; positioned by TrackLabScreenView for correct z-ordering. */
  public readonly webcamPanel: WebcamPanel;
  /** Playback controls bar; positioned by TrackLabScreenView at the bottom of the screen. */
  public readonly playbackControlsNode: PlaybackControlsNode;
  /**
   * Video content layer containing the video element and all overlays (auto-tracker,
   * digitizing, coordinate system, calibration, measurement tools). All children
   * share video-local coordinates (0,0 = top-left of video). External overlays
   * should be added via addVideoOverlay() rather than accessing this layer directly.
   */
  private readonly videoContentLayer: Node;
  /**
   * Wrapper around videoContentLayer; its scale is driven by panelSizeScaleProperty
   * so the entire video content (including all overlays) scales uniformly.
   * The source controls are siblings of this wrapper (not inside it) so they are
   * never scaled.
   */
  private readonly videoContentWrapper: Node;
  /**
   * Background frame rectangle that encloses the source controls.  Its cursor and
   * DragListener (added by TrackLabScreenView) make the entire header area a move handle.
   * Width tracks the visual width of the scaled video content.
   */
  public readonly panelHeaderBar: Rectangle;
  private readonly disposeVideoPlayer: () => void;
  /** Tracks the current blob URL so it can be revoked when a new one is loaded. */
  private currentBlobUrl: string | null = null;
  /** Video source control node for reset functionality. */
  private readonly videoSourceControlNode: VideoSourceControlNode;

  /**
   * @param model - Simulation model providing reactive playback and track state.
   * @param listParent - Scene-graph node used as the popup list parent for combo boxes.
   */
  public constructor(model: TrackLabModel, listParent: Node) {
    super();

    const a11yStrings = StringManager.getInstance().getSimA11yStrings();

    // ── HTML video element ─────────────────────────────────────────────────
    this.videoElement = document.createElement("video");
    this.videoElement.width = VIDEO_WIDTH;
    this.videoElement.height = VIDEO_HEIGHT;
    this.videoElement.preload = "metadata";
    this.videoElement.crossOrigin = "anonymous";
    this.videoElement.style.display = "block";
    // Linked rather than snapshotted so the label re-translates when the user
    // switches language (the sim enables supportsDynamicLocale).
    const videoAriaLabelListener = (label: string) => {
      this.videoElement.setAttribute("aria-label", label);
    };
    a11yStrings.videoPlayerStringProperty.link(videoAriaLabelListener);
    const videoBackgroundListener = (c: import("scenerystack").Color) => {
      this.videoElement.style.background = c.toCSS();
    };
    TrackLabColors.videoBackgroundColorProperty.link(videoBackgroundListener);

    const videoNode = new DOM(this.videoElement, { allowInput: false });

    // ── Video load-error overlay ───────────────────────────────────────────
    // Shown when the browser cannot decode the chosen video (unsupported
    // codec, network failure, etc.).  Cleared on the next loadstart so it
    // disappears as soon as the user selects a different source.
    const videoStrings = StringManager.getInstance().getVideoStrings();
    const videoErrorText = new Text(videoStrings.loadFailedStringProperty, {
      font: new PhetFont({ size: 15, weight: "bold" }),
      fill: TrackLabColors.trackerCrosshairStrokeProperty,
      center: new Vector2(VIDEO_WIDTH / 2, VIDEO_HEIGHT / 2),
      visible: false,
    });

    const onVideoError = () => {
      // Nothing is loaded any more, so the controls must not act on the previous video.
      model.playback.unload();
      videoErrorText.visible = true;
    };
    const onVideoLoadStart = () => {
      videoErrorText.visible = false;
    };

    // AbortController lets dispose() cancel all video-element listeners with a
    // single controller.abort() instead of a matching removeEventListener call.
    const listenerController = new AbortController();
    const { signal } = listenerController;

    this.videoElement.addEventListener("error", onVideoError, { signal });
    this.videoElement.addEventListener("loadstart", onVideoLoadStart, { signal });

    // ── Keep the model time and the video element in step ─────────────────
    // While playing, the video leads: each presented frame writes its own time to
    // the model. While paused, the model leads and the video never writes back,
    // because currentTime is truncated to microseconds and the error would build
    // up from step to step.
    let writingFromVideo = false;
    const writeTimeFromVideo = (frame: number) => {
      if (this.playbackControlsNode.scrubbing || !model.playback.videoLoadedProperty.value) {
        return;
      }
      writingFromVideo = true;
      model.playback.seekToFrame(frame);
      writingFromVideo = false;
    };

    // Every writer of currentTimeProperty relies on this listener to move the video,
    // so none of them assigns videoElement.currentTime itself. Seeking before a video
    // is loaded would set the start position of the next one.
    const syncVideoFromModel = () => {
      if (writingFromVideo || !model.playback.videoLoadedProperty.value) {
        return;
      }
      const seekTime = model.playback.frameToSeekTime(model.playback.currentFrameProperty.value);
      if (Math.abs(this.videoElement.currentTime - seekTime) > SEEK_TOLERANCE) {
        this.videoElement.currentTime = seekTime;
      }
    };
    const onModelTime = () => {
      if (!writingFromVideo) {
        videoErrorText.visible = false;
      }
      syncVideoFromModel();
    };
    model.playback.currentTimeProperty.lazyLink(onModelTime);
    // A new rate moves the frame boundaries under the same time.
    model.playback.frameRateProperty.lazyLink(syncVideoFromModel);

    // requestVideoFrameCallback reports every presented frame; timeupdate fires only
    // about four times a second and is the fallback for browsers without it.
    const hasFrameCallback = typeof this.videoElement.requestVideoFrameCallback === "function";
    const canFollowVideo = () => model.playback.isPlayingProperty.value && !this.videoElement.seeking;
    let frameCallbackId = 0;
    if (hasFrameCallback) {
      const onVideoFrame = (_now: DOMHighResTimeStamp, metadata: VideoFrameCallbackMetadata) => {
        if (canFollowVideo()) {
          writeTimeFromVideo(model.playback.clockToFrame(metadata.mediaTime));
        }
        frameCallbackId = this.videoElement.requestVideoFrameCallback(onVideoFrame);
      };
      frameCallbackId = this.videoElement.requestVideoFrameCallback(onVideoFrame);
    } else {
      const onTimeUpdate = () => {
        if (canFollowVideo()) {
          writeTimeFromVideo(model.playback.clockToFrame(this.videoElement.currentTime));
        }
      };
      this.videoElement.addEventListener("timeupdate", onTimeUpdate, { signal });
    }

    const updateDuration = () => {
      model.playback.updateDuration(this.videoElement.duration);
    };

    const onLoadedMetadata = () => {
      updateDuration();
      // WebM files from MediaRecorder report Infinity until seeked to the end.
      // Trigger that seek here; durationchange (already listened to) will fire
      // with the real duration, and the once-handler resets the position to 0.
      if (!Number.isFinite(this.videoElement.duration)) {
        this.videoElement.addEventListener(
          "seeked",
          () => {
            this.videoElement.currentTime = 0;
          },
          { once: true, signal },
        );
        this.videoElement.currentTime = Number.MAX_SAFE_INTEGER;
      }
    };
    this.videoElement.addEventListener("loadedmetadata", onLoadedMetadata, { signal });
    this.videoElement.addEventListener("durationchange", updateDuration, { signal });

    const onEnded = () => {
      writeTimeFromVideo(model.playback.lastFrame);
      model.playback.isPlayingProperty.value = false;
    };
    this.videoElement.addEventListener("ended", onEnded, { signal });

    // ── Auto-tracking overlay ──────────────────────────────────────────────
    const autoTrackingShownProperty = new DerivedProperty(
      [model.playback.videoLoadedProperty, model.overlayTools.autoTrackingProperty],
      (loaded, tracking) => loaded && tracking,
    );
    const autoTrackerNode = new AutoTrackerNode(this.videoElement, autoTrackingShownProperty, {
      tracking: model.tracking,
      playback: model.playback,
      modelViewTransformProperty: model.overlayTools.modelViewTransformProperty,
      waitForFrame: () => this.waitForSeek(),
    });

    // ── Manual digitizing overlay ─────────────────────────────────────────
    const digitizingOverlayNode = new DigitizingOverlayNode(
      this.videoElement,
      {
        tracking: model.tracking,
        playback: model.playback,
        magnifyVideoProperty: model.overlayTools.magnifyVideoProperty,
        modelViewTransformProperty: model.overlayTools.modelViewTransformProperty,
        unitProperty: model.overlayTools.calibUnitProperty,
        autoTrackingShownProperty,
        recordPoint: (trackId, pixelPoint) => model.recordTrackPoint(trackId, pixelPoint),
        erasePoint: () => model.deleteTrackPointAtCurrentFrame(),
      },
      () => model.playback.seekByFrames(1),
    );

    this.videoContentLayer = new Node({
      children: [videoNode, autoTrackerNode, digitizingOverlayNode, videoErrorText],
      // Explicit bounds prevent overlay children (coordinate system arrows,
      // calibration tool, etc.) from inflating the layer's bounds and
      // disrupting the parent layout.
      localBounds: new Bounds2(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT),
    });

    // ── Video content visibility (eye toggle button) ────────────────────────
    const videoContentVisibleListener = (visible: boolean) => {
      this.videoContentLayer.visible = visible;
    };
    model.overlayTools.videoContentVisibleProperty.link(videoContentVisibleListener);

    // ── Play / Pause ───────────────────────────────────────────────────────
    const isPlayingListener = (isPlaying: boolean) => {
      videoErrorText.visible = false;
      if (isPlaying) {
        if (model.playback.currentFrameProperty.value >= model.playback.lastFrame) {
          model.playback.currentTimeProperty.value = 0; // replay from the start
        }
        this.videoElement.play().catch((err: unknown) => {
          if (err instanceof DOMException) {
            if (err.name === "AbortError") {
              return;
            }
            if (err.name === "NotAllowedError") {
              model.playback.isPlayingProperty.value = false;
              return;
            }
          }
          // biome-ignore lint/suspicious/noConsole: error logging for video playback failure
          console.error("Video playback failed:", err);
          model.playback.isPlayingProperty.value = false;
        });
      } else {
        this.videoElement.pause();
        if (!(hasFrameCallback || this.videoElement.seeking || this.videoElement.ended)) {
          writeTimeFromVideo(model.playback.clockToFrame(this.videoElement.currentTime));
        }
        // The element may have moved on since the last reported frame; bring it back.
        syncVideoFromModel();
      }
    };
    model.playback.isPlayingProperty.lazyLink(isPlayingListener);

    // ── Playback rate (applies model rate to the video element) ──────────
    const playbackRateListener = (rate: number) => {
      this.videoElement.playbackRate = rate;
    };
    model.playback.playbackRateProperty.link(playbackRateListener);

    // ── Playback controls (positioned by TrackLabScreenView at screen bottom) ──
    this.playbackControlsNode = new PlaybackControlsNode(
      model.playback,
      model.tracking,
      () => model.playback.seekByFrames(-1),
      () => model.playback.seekByFrames(1),
      () => model.deleteTrackPointAtCurrentFrame(),
    );
    // Pin to the video width so internal text changes never shift the row.
    this.playbackControlsNode.preferredWidth = VIDEO_WIDTH;

    // ── Video source controls ─────────────────────────────────────────────
    this.videoSourceControlNode = new VideoSourceControlNode(
      model.sources,
      model.playback,
      model,
      listParent,
      (url) => {
        autoTrackerNode.reset();
        this.loadUrl(url);
      },
      (blob) => {
        autoTrackerNode.reset();
        if (this.currentBlobUrl) {
          URL.revokeObjectURL(this.currentBlobUrl);
        }
        this.currentBlobUrl = URL.createObjectURL(blob);
        this.videoElement.src = this.currentBlobUrl;
        this.videoElement.load();
      },
      () => {
        videoErrorText.visible = true;
      },
      model.overlayTools.videoContentVisibleProperty,
      model.playback.videoLoadedProperty,
    );

    // ── videoContentWrapper: scales uniformly via panelSizeScaleProperty ──
    this.videoContentWrapper = new Node({ children: [this.videoContentLayer] });
    this.videoContentWrapper.top = 0;

    // ── Layout: source controls sit inside the header frame ───────────────
    // Position source controls first (so their height is known) then build
    // the frame rectangle to enclose them.  The frame bottom is FRAME_BOTTOM_GAP
    // above the video content; source controls sit FRAME_INNER_PADDING above
    // that, so the frame provides padding on all sides around the controls.
    this.videoSourceControlNode.centerX = VIDEO_WIDTH / 2;
    this.videoSourceControlNode.bottom = -(FRAME_BOTTOM_GAP + FRAME_INNER_PADDING);

    // Frame: covers from (source controls top − padding) to (video content top − gap)
    const frameTop = this.videoSourceControlNode.top - FRAME_INNER_PADDING;
    const frameHeight = -FRAME_BOTTOM_GAP - frameTop; // both are negative y values
    this.panelHeaderBar = new Rectangle(0, frameTop, VIDEO_WIDTH, frameHeight, {
      cursor: "move",
      tagName: "div",
      accessibleName: a11yStrings.videoPanelHandleStringProperty,
    });
    const panelHeaderColorListener = (c: import("scenerystack").Color) => {
      this.panelHeaderBar.fill = c;
    };
    TrackLabColors.panelHeaderColorProperty.link(panelHeaderColorListener);

    // ── Resize handle (corner knob at bottom-right of video content) ───────
    const resizeHandle = new Circle(RESIZE_HANDLE_RADIUS, {
      cursor: "nwse-resize",
      tagName: "div",
      focusable: true,
      focusHighlight: Shape.circle(0, 0, RESIZE_HANDLE_RADIUS + 5),
      accessibleName: a11yStrings.videoPanelResizeHandleStringProperty,
    });
    const resizeHandleColorListener = (c: import("scenerystack").Color) => {
      resizeHandle.fill = c;
    };
    TrackLabColors.resizeHandleColorProperty.link(resizeHandleColorListener);

    // ── Z-order: frame background, then source controls on top, then resize knob ──
    this.addChild(this.videoContentWrapper);
    this.addChild(this.panelHeaderBar); // behind source controls
    this.addChild(this.videoSourceControlNode); // on top of frame background
    this.addChild(resizeHandle);

    this.webcamPanel = this.videoSourceControlNode.webcamPanel;

    // ── Link panelSizeScaleProperty → videoContentWrapper ─────────────────
    // Scales only the video content; source controls are siblings so they
    // stay the same size.  Their centerX tracks the center of the scaled video.
    const panelSizeScaleListener = (s: number) => {
      this.videoContentWrapper.setScaleMagnitude(s);
      const dims = model.playback.videoDimensionsProperty.value;
      const scaledW = dims.width * s;
      this.panelHeaderBar.rectWidth = scaledW;
      this.videoSourceControlNode.centerX = scaledW / 2;
      resizeHandle.center = this.videoContentWrapper.rightBottom;
    };
    model.playback.panelSizeScaleProperty.link(panelSizeScaleListener);

    // ── Resize handle drag (scales video content, locked aspect ratio) ─────
    let resizeStartScale = 1;
    let resizeStartHandleX = 0;
    let resizeStartPointerX = 0;
    // Disposed with the node: its keyboard half links to scenery's key-string Properties.
    const resizeDragListener = new RichDragListener({
      dragListenerOptions: {
        start: (event) => {
          resizeStartScale = model.playback.panelSizeScaleProperty.value;
          resizeStartHandleX = this.videoContentWrapper.right;
          resizeStartPointerX = event.pointer.point.x;
        },
        drag: (event) => {
          const deltaX = event.pointer.point.x - resizeStartPointerX;
          // Proportional scaling: new scale = startScale × (newRightEdge / startRightEdge)
          const newScale = (resizeStartScale * (resizeStartHandleX + deltaX)) / resizeStartHandleX;
          const range = model.playback.panelSizeScaleProperty.range;
          model.playback.panelSizeScaleProperty.value = Math.max(range.min, Math.min(range.max, newScale));
        },
      },
      keyboardDragListenerOptions: {
        keyboardDragDirection: "leftRight",
        dragSpeed: 80,
        shiftDragSpeed: 30,
        drag: (_event, listener) => {
          const current = model.playback.panelSizeScaleProperty.value;
          const handleX = Math.max(1, this.videoContentWrapper.right);
          const newScale = current * (1 + listener.modelDelta.x / handleX);
          const range = model.playback.panelSizeScaleProperty.range;
          model.playback.panelSizeScaleProperty.value = Math.max(range.min, Math.min(range.max, newScale));
        },
      },
    });
    resizeHandle.addInputListener(resizeDragListener);

    // ── Fit video element to its intrinsic aspect ratio ───────────────────
    const onDimensionsLoaded = () => {
      const intrinsicW = this.videoElement.videoWidth;
      const intrinsicH = this.videoElement.videoHeight;
      if (!(intrinsicW && intrinsicH)) {
        return;
      }
      const scale = Math.min(VIDEO_WIDTH / intrinsicW, VIDEO_HEIGHT / intrinsicH);
      const displayW = roundSymmetric(intrinsicW * scale);
      const displayH = roundSymmetric(intrinsicH * scale);
      this.videoElement.width = displayW;
      this.videoElement.height = displayH;
      model.playback.videoDimensionsProperty.value = new Dimension2(displayW, displayH);
      this.videoContentLayer.localBounds = new Bounds2(0, 0, displayW, displayH);
      this.playbackControlsNode.preferredWidth = displayW;
      model.tracking.resizeTracker(displayW, displayH);
      // Update header width, source control center, and resize handle to match new video size.
      const s = model.playback.panelSizeScaleProperty.value;
      const scaledW = displayW * s;
      this.panelHeaderBar.rectWidth = scaledW;
      this.videoSourceControlNode.centerX = scaledW / 2;
      resizeHandle.center = this.videoContentWrapper.rightBottom;
    };
    this.videoElement.addEventListener("loadedmetadata", onDimensionsLoaded, { signal });

    // ── Apply video transform (translate + uniform scale) ────────────────
    const videoTransformListener = (matrix: import("scenerystack/dot").Matrix3) => {
      this.videoContentLayer.matrix = matrix;
    };
    model.playback.videoTransformProperty.link(videoTransformListener);

    // ── Keyboard shortcuts ─────────────────────────────────────────────────
    const homeShortcutListener = KeyboardListener.createGlobal(this, {
      keys: ["home"],
      fire: () => {
        if (model.playback.videoLoadedProperty.value) {
          model.playback.seekToStart();
        }
      },
    });

    // Store cleanup function
    this.disposeVideoPlayer = () => {
      homeShortcutListener.dispose();
      listenerController.abort(); // removes all videoElement listeners at once
      model.overlayTools.videoContentVisibleProperty.unlink(videoContentVisibleListener);
      TrackLabColors.videoBackgroundColorProperty.unlink(videoBackgroundListener);
      TrackLabColors.panelHeaderColorProperty.unlink(panelHeaderColorListener);
      TrackLabColors.resizeHandleColorProperty.unlink(resizeHandleColorListener);
      model.playback.isPlayingProperty.unlink(isPlayingListener);
      model.playback.playbackRateProperty.unlink(playbackRateListener);
      model.playback.videoTransformProperty.unlink(videoTransformListener);
      model.playback.panelSizeScaleProperty.unlink(panelSizeScaleListener);
      model.playback.currentTimeProperty.unlink(onModelTime);
      model.playback.frameRateProperty.unlink(syncVideoFromModel);
      if (hasFrameCallback) {
        this.videoElement.cancelVideoFrameCallback(frameCallbackId);
      }
      a11yStrings.videoPlayerStringProperty.unlink(videoAriaLabelListener);
      // Release the media: stop playback and detach any source, so the
      // element drops its decoder and network resources.
      this.videoElement.pause();
      this.videoElement.srcObject = null;
      this.videoElement.removeAttribute("src");
      this.videoElement.load();
      if (this.currentBlobUrl) {
        URL.revokeObjectURL(this.currentBlobUrl);
        this.currentBlobUrl = null;
      }
      resizeHandle.removeInputListener(resizeDragListener);
      resizeDragListener.dispose();
      // Children that link to string or accessible-name Properties; Node.dispose()
      // does not dispose children. Overlays added through addVideoOverlay() belong
      // to their creator and are left alone.
      resizeHandle.dispose();
      this.panelHeaderBar.dispose();
      videoErrorText.dispose();
      videoNode.dispose();
      autoTrackerNode.dispose();
      digitizingOverlayNode.dispose();
      this.playbackControlsNode.dispose();
      this.videoSourceControlNode.dispose();
      autoTrackingShownProperty.dispose();
    };
  }

  /**
   * Add an overlay node to the video content layer.
   * The overlay shares video-local coordinates with the video element and moves
   * with the video when the user pans or zooms.
   */
  public addVideoOverlay(node: Node): void {
    this.videoContentLayer.addChild(node);
  }

  public override dispose(): void {
    this.disposeVideoPlayer();
    super.dispose();
  }

  /** Reset the video source selection to the initial state. */
  public reset(): void {
    if (this.currentBlobUrl) {
      URL.revokeObjectURL(this.currentBlobUrl);
      this.currentBlobUrl = null;
    }
    this.videoSourceControlNode.reset();
    this.videoElement.removeAttribute("src");
    this.videoElement.load();
  }

  /** Resolves once the video element shows the frame it was last asked to seek to. */
  private waitForSeek(): Promise<void> {
    if (!this.videoElement.seeking) {
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    // "emptied" and "error": the seek will never finish; the caller rechecks its state.
    const controller = new AbortController();
    for (const type of ["seeked", "emptied", "error"]) {
      this.videoElement.addEventListener(type, () => resolve(), { signal: controller.signal });
    }
    return promise.finally(() => controller.abort());
  }

  private loadUrl(url: string): void {
    this.videoElement.src = url;
    this.videoElement.load();
  }
}

TrackLabNamespace.register("VideoPlayerNode", VideoPlayerNode);
