/**
 * TrackLabScreenView.ts
 *
 * Root layout for the simulation screen, composing all UI components and computing
 * the model-view transform between real-world and video-pixel coordinates.
 */

import { DerivedProperty } from "scenerystack/axon";
import { type Bounds2, Vector2 } from "scenerystack/dot";
import { type EmptySelfOptions, optionize } from "scenerystack/phet-core";
import { Node, RichDragListener } from "scenerystack/scenery";
import { InfoButton, ResetAllButton } from "scenerystack/scenery-phet";
import { ScreenView, type ScreenViewOptions } from "scenerystack/sim";
import { Tandem } from "scenerystack/tandem";
import { FLAT_RESET_ALL_BUTTON_OPTIONS } from "../../common/TrackLabButtonOptions.js";
import { StringManager } from "../../i18n/StringManager.js";
import type { TrackLabPreferencesModel } from "../../preferences/TrackLabPreferencesModel.js";
import {
  CONTROL_PANEL_LEFT_MARGIN,
  DATA_TABLE_TOP_SPACING,
  KINEMATICS_GRAPH_BOTTOM_MARGIN,
  RESET_BUTTON_MARGIN,
  SCREEN_TOP_MARGIN,
  VIDEO_PLAYER_LEFT_SPACING,
} from "../../TrackLabConstants.js";
import TrackLabNamespace from "../../TrackLabNamespace.js";
import type { TrackLabModel } from "../model/TrackLabModel.js";
import { AngleToolNode } from "./AngleToolNode.js";
import { CalibrationToolNode } from "./CalibrationToolNode.js";
import { ControlPanel } from "./ControlPanel.js";
import { CoordinateSystemNode } from "./CoordinateSystemNode.js";
import { DataTableNode } from "./DataTableNode.js";
import { InfoDialogNode } from "./InfoDialogNode.js";
import { KinematicsGraphNode } from "./KinematicsGraphNode.js";
import { MeasurementToolsPanel } from "./MeasurementToolsPanel.js";
import { MeasuringTapeNode } from "./MeasuringTapeNode.js";
import { TrackLabScreenSummaryContent } from "./TrackLabScreenSummaryContent.js";
import { TrackListPanel } from "./TrackListPanel.js";
import { VideoPlayerNode } from "./VideoPlayerNode.js";

/**
 * Root layout for the simulation screen.
 *
 * Positions all major UI regions: control panel, track list, video player with
 * overlays, coordinate system, calibration tool, data table, kinematics graph,
 * and reset button. The webcam modal is placed above all other content for
 * correct z-ordering.
 */
export type TrackLabScreenViewOptions = ScreenViewOptions;

export class TrackLabScreenView extends ScreenView {
  private readonly videoPlayerNode: VideoPlayerNode;

  /**
   * @param model - The simulation model owning all reactive state.
   * @param trackLabPreferences - User preference flags (e.g. auto-tracking toggle).
   * @param options - Optional ScreenView configuration passed to the superclass.
   */
  public constructor(
    model: TrackLabModel,
    trackLabPreferences: TrackLabPreferencesModel,
    providedOptions?: TrackLabScreenViewOptions,
  ) {
    // Register the accessible screen summary (Interactive Description); current
    // details are derived live from the model.
    const options = optionize<TrackLabScreenViewOptions, EmptySelfOptions, ScreenViewOptions>()(
      {
        screenSummaryContent: new TrackLabScreenSummaryContent(model),
      },
      providedOptions,
    );
    super(options);

    // Combined visibility: video loaded AND user-toggled model flag.
    const axesShownProperty = new DerivedProperty(
      [model.playback.videoLoadedProperty, model.overlayTools.axesVisibleProperty],
      (loaded, visible) => loaded && visible,
    );
    const calibrationShownProperty = new DerivedProperty(
      [model.playback.videoLoadedProperty, model.overlayTools.calibrationVisibleProperty],
      (loaded, visible) => loaded && visible,
    );
    const measuringTapeShownProperty = new DerivedProperty(
      [model.playback.videoLoadedProperty, model.overlayTools.measuringTapeVisibleProperty],
      (loaded, visible) => loaded && visible,
    );
    const angleToolShownProperty = new DerivedProperty(
      [model.playback.videoLoadedProperty, model.overlayTools.angleToolVisibleProperty],
      (loaded, visible) => loaded && visible,
    );

    // ── Control panel / tool checkboxes (upper left) ───────────────────────
    const controlPanel = new ControlPanel(model.overlayTools, trackLabPreferences);
    this.addChild(controlPanel);

    // ── Track list panel (beneath control panel) ─────────────────────────
    const trackListPanel = new TrackListPanel(model.tracking, model.playback.videoLoadedProperty);
    this.addChild(trackListPanel);
    // Reactively reposition whenever controlPanel resizes (e.g. auto-tracking row toggles).
    controlPanel.boundsProperty.link(() => {
      trackListPanel.left = controlPanel.left;
      trackListPanel.top = controlPanel.bottom + DATA_TABLE_TOP_SPACING;
    });

    // ── Video player (shifted right of control panel) ────────────────────
    // Uses model.modelViewTransformProperty (a DerivedProperty computed inside
    // TrackLabModel from the tool state properties above).
    this.videoPlayerNode = new VideoPlayerNode(model, this);
    this.addChild(this.videoPlayerNode);

    // ── Initial video panel position ──────────────────────────────────────
    // Compute the initial position based on layout and write it into the model
    // so it persists (and can be restored on Reset All).
    // NOTE: controlPanel.left is set inside visibleBoundsProperty.link(), which
    // fires after this code runs, so we compute the x position from layoutBounds
    // directly rather than from controlPanel.right to avoid a stale value.
    const initialPanelPos = new Vector2(
      this.layoutBounds.left + CONTROL_PANEL_LEFT_MARGIN + controlPanel.width + VIDEO_PLAYER_LEFT_SPACING,
      this.layoutBounds.top + SCREEN_TOP_MARGIN,
    );
    model.playback.panelPositionProperty.value = initialPanelPos;

    // ── Link panelPositionProperty → videoPlayerNode horizontal position ─
    // Only the x (left) is driven here; the top is anchored to visibleBounds
    // inside visibleBoundsProperty.link() so it always tracks the visible edge.
    model.playback.panelPositionProperty.link((pos) => {
      this.videoPlayerNode.left = pos.x;
    });

    // ── Panel move drag (on the header bar) ───────────────────────────────
    // The RichDragListener lives in TrackLabScreenView so it naturally operates in
    // TrackLabScreenView's coordinate space. Keyboard nudges panelPositionProperty.
    let panelDragStartPos: Vector2 | null = null;
    let panelDragStartPointerPoint: Vector2 | null = null;
    this.videoPlayerNode.panelHeaderBar.focusable = true;
    this.videoPlayerNode.panelHeaderBar.tagName = "div";
    this.videoPlayerNode.panelHeaderBar.addInputListener(
      new RichDragListener({
        dragListenerOptions: {
          start: (event) => {
            panelDragStartPos = model.playback.panelPositionProperty.value.copy();
            panelDragStartPointerPoint = event.pointer.point.copy();
          },
          drag: (event) => {
            if (!(panelDragStartPos && panelDragStartPointerPoint)) {
              return;
            }
            const delta = event.pointer.point.minus(panelDragStartPointerPoint);
            model.playback.panelPositionProperty.value = panelDragStartPos.plus(delta);
          },
          end: () => {
            panelDragStartPos = null;
            panelDragStartPointerPoint = null;
          },
        },
        keyboardDragListenerOptions: {
          dragSpeed: 120,
          shiftDragSpeed: 40,
          drag: (_event, listener) => {
            model.playback.panelPositionProperty.value = model.playback.panelPositionProperty.value.plus(
              listener.modelDelta,
            );
          },
        },
      }),
    );

    // ── Overlay tools (children of the video content layer, video-local coords) ──
    // All overlay tools are added via addVideoOverlay() so they share the same
    // video-local coordinate space and transform with the video.
    const coordinateSystemNode = new CoordinateSystemNode(
      axesShownProperty,
      model.overlayTools,
      model.tracking.activeTrackIdProperty,
    );
    this.videoPlayerNode.addVideoOverlay(coordinateSystemNode);

    const calibrationToolNode = new CalibrationToolNode(
      calibrationShownProperty,
      this,
      model.overlayTools,
      model.tracking.activeTrackIdProperty,
    );
    this.videoPlayerNode.addVideoOverlay(calibrationToolNode);

    const measuringTapeNode = new MeasuringTapeNode(measuringTapeShownProperty, model.overlayTools);
    this.videoPlayerNode.addVideoOverlay(measuringTapeNode);

    const angleToolNode = new AngleToolNode(angleToolShownProperty, model.overlayTools);
    this.videoPlayerNode.addVideoOverlay(angleToolNode);

    // ── Data table (top right, shifts left when window is wider than layoutBounds) ─
    const dataTableNode = new DataTableNode(
      model.tracking,
      model.playback,
      model.playback.videoLoadedProperty,
      model.overlayTools.calibUnitProperty,
    );
    this.addChild(dataTableNode);

    dataTableNode.top = this.layoutBounds.top + SCREEN_TOP_MARGIN;

    // ── Reset all (bottom right) ─────────────────────────────────────────
    const resetAllButton = new ResetAllButton({
      ...FLAT_RESET_ALL_BUTTON_OPTIONS,
      listener: () => {
        this.videoPlayerNode.reset(); // clear selection before model clears recordings list
        model.reset(); // resets all model state including tool positions
        // Restore the panel to its initial layout position (model.reset() does not
        // reset panelPositionProperty, so we do it explicitly here).
        model.playback.panelPositionProperty.value = initialPanelPos;
        dataTableNode.reset();
        kinematicsGraph.reset();
        infoDialogNode.reset();
        dataTableNode.top = this.layoutBounds.top + SCREEN_TOP_MARGIN;
        layoutAnalysisPanels(this.visibleBoundsProperty.value);
      },
    });
    this.addChild(resetAllButton);

    // ── Playback controls bar (bottom of screen, same height as reset button) ─
    // The controls stay at a fixed horizontal position even when the video panel
    // is dragged — capture the initial center once and preserve it.
    const playbackControlsNode = this.videoPlayerNode.playbackControlsNode;
    this.addChild(playbackControlsNode);
    const initialPlaybackCenterX = this.videoPlayerNode.centerX;
    playbackControlsNode.centerX = initialPlaybackCenterX;
    playbackControlsNode.boundsProperty.lazyLink(() => {
      playbackControlsNode.centerX = initialPlaybackCenterX;
      playbackControlsNode.centerY = resetAllButton.centerY;
    });

    // ── Kinematics graph (bottom right, above reset all) ─────────────────
    const kinematicsGraph = new KinematicsGraphNode(
      model.tracking,
      model.overlayTools,
      model.playback.videoLoadedProperty,
      this,
      trackLabPreferences,
    );
    this.addChild(kinematicsGraph);

    // ── Info dialog (explains digitizing workflow) ────────────────────────────
    const infoDialogNode = new InfoDialogNode();
    this.addChild(infoDialogNode);

    // ── Info button (lower-left corner, same vertical level as reset button) ─
    const infoButton = new InfoButton({
      listener: () => {
        infoDialogNode.visible = !infoDialogNode.visible;
      },
      scale: 0.5,
      accessibleName: StringManager.getInstance().getSimA11yStrings().infoButtonStringProperty,
      tandem: Tandem.OPT_OUT,
    });
    this.addChild(infoButton);

    // ── Measurement tools panel (above the info button, preference-gated) ─
    const measurementToolsPanel = new MeasurementToolsPanel(model.overlayTools);
    measurementToolsPanel.visibleProperty = trackLabPreferences.enableMeasurementToolsProperty;
    this.addChild(measurementToolsPanel);

    // ── Webcam panel (topmost when visible, above coord/calibration overlays) ─
    const webcamPanel = this.videoPlayerNode.webcamPanel;
    this.addChild(webcamPanel);
    this.videoPlayerNode.boundsProperty.lazyLink(() => {
      webcamPanel.centerX = this.videoPlayerNode.centerX;
      webcamPanel.centerY = this.videoPlayerNode.centerY;
    });

    // The table and the graph can be dragged, so Reset All needs this layout too.
    const layoutAnalysisPanels = (visibleBounds: Bounds2): void => {
      // Data table: anchor to the right with fixed margin from visible edge
      dataTableNode.right = visibleBounds.maxX - RESET_BUTTON_MARGIN - 20;

      // Kinematics graph: right edge tracks the visible right boundary.
      kinematicsGraph.right = visibleBounds.maxX;
      kinematicsGraph.bottom = resetAllButton.top - KINEMATICS_GRAPH_BOTTOM_MARGIN;
    };

    // ── Reactive visible-bounds layout ───────────────────────────────────────
    // visibleBoundsProperty extends beyond layoutBounds when the browser window
    // is wider/taller than the default layout. All right-edge anchors are linked
    // here so they track the actual visible edge rather than the fixed layoutBounds.
    this.visibleBoundsProperty.link((visibleBounds) => {
      // Control panel: anchor to the actual visible top-left corner.
      controlPanel.left = visibleBounds.minX + CONTROL_PANEL_LEFT_MARGIN;
      controlPanel.top = visibleBounds.minY + SCREEN_TOP_MARGIN;

      // Video player: top tracks the visible top edge; left is driven by panelPositionProperty.
      this.videoPlayerNode.top = visibleBounds.minY + SCREEN_TOP_MARGIN;

      // Reset button: anchor to the actual visible bottom-right corner.
      resetAllButton.right = visibleBounds.maxX - RESET_BUTTON_MARGIN;
      resetAllButton.bottom = visibleBounds.maxY - RESET_BUTTON_MARGIN;

      // Info button: lower-left corner, mirroring the reset button margin.
      infoButton.left = visibleBounds.minX + RESET_BUTTON_MARGIN;
      infoButton.centerY = resetAllButton.centerY;

      // Measurement tools panel: above the info button, left-aligned with it.
      measurementToolsPanel.left = infoButton.left;
      measurementToolsPanel.bottom = infoButton.top - RESET_BUTTON_MARGIN;

      // Info dialog: centered horizontally, positioned just above the info button.
      infoDialogNode.centerX = this.layoutBounds.centerX;
      infoDialogNode.bottom = infoButton.top - RESET_BUTTON_MARGIN;

      // These depend on resetAllButton's final position (set above),
      // so they are wired here inside the same link.
      layoutAnalysisPanels(visibleBounds);
      playbackControlsNode.centerY = resetAllButton.centerY;
    });

    // ── PDOM order for keyboard tab navigation ────────────────────────────
    // The visual z-order (addChild sequence) doesn't match the logical tab
    // flow. ScreenView forbids setting pdomOrder on itself, so we add a
    // lightweight wrapper Node whose pdomOrder "borrows" every interactive
    // node and presents them in a sensible sequence:
    //   left sidebar → main video area → overlays (workflow order)
    //   → analysis panels → utility buttons → modals
    this.addChild(
      new Node({
        pdomOrder: [
          controlPanel,
          trackListPanel,
          this.videoPlayerNode,
          playbackControlsNode,
          coordinateSystemNode,
          calibrationToolNode,
          measuringTapeNode,
          angleToolNode,
          dataTableNode,
          kinematicsGraph,
          measurementToolsPanel,
          infoButton,
          resetAllButton,
          infoDialogNode,
          webcamPanel,
        ],
      }),
    );
  }
}

TrackLabNamespace.register("TrackLabScreenView", TrackLabScreenView);
