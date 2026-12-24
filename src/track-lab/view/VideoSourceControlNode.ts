/**
 * VideoSourceControlNode.ts
 *
 * Controls for selecting video source (upload, webcam, or sample videos) and
 * accessing the webcam recording dialog.
 */

import { DerivedProperty, Property, type TReadOnlyProperty } from "scenerystack/axon";
import { Dimension2, roundSymmetric } from "scenerystack/dot";
import { HBox, type Node, Path, Text } from "scenerystack/scenery";
import { CameraButton, PhetFont } from "scenerystack/scenery-phet";
import {
  BooleanRectangularToggleButton,
  ButtonNode,
  ComboBox,
  type ComboBoxItem,
  eyeSlashSolidShape,
  eyeSolidShape,
  NumberPicker,
} from "scenerystack/sun";
import { Tandem } from "scenerystack/tandem";
import { StringManager } from "../../i18n/StringManager.js";
import { createTrackLabButton, makeDownloadIcon, makeUploadIcon } from "../../TrackLabButton.js";
import TrackLabColors from "../../TrackLabColors.js";
import {
  BUTTON_MIN_CONTENT_SIZE,
  BUTTON_X_MARGIN,
  BUTTON_Y_MARGIN,
  MOUSE_AREA_DILATION,
  TOUCH_AREA_DILATION,
} from "../../TrackLabConstants.js";
import TrackLabNamespace from "../../TrackLabNamespace.js";
import { getSampleFrameTimes } from "../model/sampleFrameTimes.js";
import {
  DEFAULT_FRAME_RATE,
  FRAME_RATE_RANGE,
  NTSC_FRAME_RATE,
  type UploadedVideo,
  type WebcamRecording,
} from "../model/TrackLabModel.js";
import type { VideoPlaybackModel } from "../model/VideoPlaybackModel.js";
import type { VideoSourceModel } from "../model/VideoSourceModel.js";
import { WebcamPanel } from "./WebcamPanel.js";

/**
 * The three atomic activation methods from TrackLabModel that VideoSourceControlNode
 * needs to call when the user switches video source.  Using a structural interface
 * rather than the full TrackLabModel keeps this node decoupled from the overall model.
 */
export type VideoSourceActivation = {
  activateRecording: (recording: WebcamRecording) => void;
  activateUpload: (upload: UploadedVideo) => void;
  activateBundledVideo: (frameCount: number, fps: number, frameTimes: readonly number[] | null) => void;
};

const LABEL_FONT = new PhetFont(14);
const HEADER_FONT = new PhetFont({ size: 12, style: "italic" });
const CONTROLS_SPACING = 12;
const FPS_LABEL_SPACING = 6;
const FPS_PICKER_SCALE = 0.8;
const HEADER_VALUE_PREFIX = "__header:";
const LABEL_MAX_NAME_LENGTH = 25; // max chars before truncating upload filenames

// ── Label formatting helpers ─────────────────────────────────────────────────

function formatDuration(seconds: number): string {
  const totalSec = roundSymmetric(seconds);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatRecordingLabel(rec: WebcamRecording): string {
  return `Recording ${rec.num}  (${formatDuration(rec.duration)})`;
}

function formatUploadLabel(upl: UploadedVideo): string {
  const baseName = upl.name.replace(/\.[^.]+$/, "");
  const displayName =
    baseName.length > LABEL_MAX_NAME_LENGTH ? `${baseName.substring(0, LABEL_MAX_NAME_LENGTH - 3)}...` : baseName;
  return `${displayName}  (${formatDuration(upl.duration)})`;
}

// Bundled video files with known frame rates (labels resolved from StringManager)
type VideoFile = {
  labelProperty: TReadOnlyProperty<string>;
  filename: string;
  fps: number;
  frameCount: number;
  tandemName: string;
};

export type VideoSelectedCallback = (url: string) => void;
export type WebcamReadyCallback = (blob: Blob) => void;

/**
 * Video source selection controls: combo box for bundled videos (with optional
 * "My Recordings" and "Uploaded Videos" sections), a download button (visible
 * for user-provided videos), an upload button, and a webcam-record button.
 */
export class VideoSourceControlNode extends HBox {
  public readonly webcamPanel: WebcamPanel;
  private readonly selectedVideoProperty: Property<string | null>;
  private lastLoadedValue: string | null = null;
  private headerRevertTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly disposeVideoSourceControl: () => void;

  public constructor(
    sources: VideoSourceModel,
    playback: VideoPlaybackModel,
    activation: VideoSourceActivation,
    listParent: Node,
    onVideoSelected: VideoSelectedCallback,
    onWebcamReady: WebcamReadyCallback,
    onLoadFailed: () => void,
    videoContentVisibleProperty: Property<boolean>,
    videoLoadedProperty: TReadOnlyProperty<boolean>,
  ) {
    super({ spacing: CONTROLS_SPACING });

    const uiStrings = StringManager.getInstance().getUiStrings();
    const videoFileStrings = StringManager.getInstance().getVideoFilesStrings();
    const videoSourceStrings = StringManager.getInstance().getVideoSourceStrings();

    const VIDEO_FILES: VideoFile[] = [
      {
        labelProperty: videoFileStrings.ballOilStringProperty,
        filename: "ballOil.mp4",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 249,
        tandemName: "ballOilItem",
      },
      {
        labelProperty: videoFileStrings.bouncingCartStringProperty,
        filename: "bouncingCart.mp4",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 328,
        tandemName: "bouncingCartItem",
      },
      {
        labelProperty: videoFileStrings.cartPendulumStringProperty,
        filename: "cartPendulum.mp4",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 44,
        tandemName: "cartPendulumItem",
      },
      {
        labelProperty: videoFileStrings.cupsClipsStringProperty,
        filename: "cupsClips.mp4",
        fps: NTSC_FRAME_RATE,
        frameCount: 52,
        tandemName: "cupsClipsItem",
      },
      {
        labelProperty: videoFileStrings.parachuteMonkeyStringProperty,
        filename: "parachuteMonkey.mp4",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 21,
        tandemName: "parachuteMonkeyItem",
      },
      {
        labelProperty: videoFileStrings.pendulumStringProperty,
        filename: "pendulum.mp4",
        fps: NTSC_FRAME_RATE,
        frameCount: 62,
        tandemName: "pendulumItem",
      },
      {
        labelProperty: videoFileStrings.pendulumDragStringProperty,
        filename: "pendulumDrag.mp4",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 176,
        tandemName: "pendulumDragItem",
      },
      {
        labelProperty: videoFileStrings.pucksCollideStringProperty,
        filename: "pucksCollide.mp4",
        fps: NTSC_FRAME_RATE,
        frameCount: 33,
        tandemName: "pucksCollideItem",
      },
      {
        labelProperty: videoFileStrings.collisionOneStringProperty,
        filename: "collisionOne.webm",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 190,
        tandemName: "collisionOneItem",
      },
      {
        labelProperty: videoFileStrings.collisionTwoStringProperty,
        filename: "collisionTwo.webm",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 246,
        tandemName: "collisionTwoItem",
      },
      {
        labelProperty: videoFileStrings.oscillatingCarStringProperty,
        filename: "oscillatingCar.webm",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 242,
        tandemName: "oscillatingCarItem",
      },
      {
        labelProperty: videoFileStrings.verticalTossStringProperty,
        filename: "verticalToss.webm",
        fps: DEFAULT_FRAME_RATE,
        frameCount: 76,
        tandemName: "verticalTossItem",
      },
    ];

    // ── Shared selection state (survives combo box rebuilds) ───────────────
    this.selectedVideoProperty = new Property<string | null>(null);
    const selectedVideoProperty = this.selectedVideoProperty; // local alias for callbacks

    // ── Selection handler for bundled videos, recordings, and uploads ──────
    // This is the single canonical place where a video source is activated.
    // Each branch calls a model method that sets all affected properties
    // atomically, preventing subscribers from seeing intermediate states.
    // A pending revert is cancelled on reset and dispose, so it cannot write a
    // stale value or write to a disposed Property.
    selectedVideoProperty.lazyLink((value) => {
      // Section headers and the placeholder are not videos: go back to the open one
      // (deferred to avoid Property reentry)
      if (value === null ? this.lastLoadedValue !== null : value.startsWith(HEADER_VALUE_PREFIX)) {
        const revertTo = this.lastLoadedValue;
        // biome-ignore lint/plugin/no-native-timer: async host/hardware delay (not sim step)
        this.headerRevertTimeout = setTimeout(() => {
          this.headerRevertTimeout = null;
          selectedVideoProperty.value = revertTo;
        }, 0);
        return;
      }

      // Skip if same video is reselected (e.g. after a header revert)
      if (value === this.lastLoadedValue) {
        return;
      }

      if (!value) {
        return;
      }

      // Check webcam recordings
      const recording = sources.webcamRecordingsProperty.value.find((r) => r.id === value);
      if (recording) {
        this.lastLoadedValue = value;
        activation.activateRecording(recording);
        onWebcamReady(recording.blob);
        return;
      }

      // Check uploaded videos
      const upload = sources.uploadedVideosProperty.value.find((u) => u.id === value);
      if (upload) {
        this.lastLoadedValue = value;
        activation.activateUpload(upload);
        onWebcamReady(upload.blob);
        return;
      }

      // Bundled video
      const videoInfo = VIDEO_FILES.find((v) => v.filename === value);
      if (videoInfo) {
        this.lastLoadedValue = value;
        activation.activateBundledVideo(videoInfo.frameCount, videoInfo.fps, getSampleFrameTimes(videoInfo.filename));
        onVideoSelected(`./videos/${value}`);
      }
    });

    // ── Combo box (rebuilt when recordings or uploads change) ──────────────
    let videoComboBox: ComboBox<string | null> | null = null;

    const buildComboBox = (
      recordings: readonly WebcamRecording[],
      uploads: readonly UploadedVideo[],
    ): ComboBox<string | null> => {
      const hasUserVideos = recordings.length > 0 || uploads.length > 0;
      const items: ComboBoxItem<string | null>[] = [];

      // Placeholder item
      items.push({
        value: null,
        createNode: () =>
          new Text(uiStrings.selectVideoStringProperty, {
            font: LABEL_FONT,
            fill: TrackLabColors.textOnDarkProperty,
          }),
        tandemName: "selectVideoItem",
      });

      // Sample videos header (only when user videos exist to separate sections)
      if (hasUserVideos) {
        items.push({
          value: `${HEADER_VALUE_PREFIX}samples`,
          createNode: () =>
            new Text(uiStrings.sampleVideosStringProperty, {
              font: HEADER_FONT,
              fill: TrackLabColors.textMutedProperty,
            }),
          tandemName: "sampleVideosHeaderItem",
        });
      }

      // Bundled videos
      for (const v of VIDEO_FILES) {
        items.push({
          value: v.filename,
          createNode: () =>
            new Text(v.labelProperty, {
              font: LABEL_FONT,
              fill: TrackLabColors.textOnDarkProperty,
            }),
          tandemName: v.tandemName,
        });
      }

      // My Recordings section
      if (recordings.length > 0) {
        items.push({
          value: `${HEADER_VALUE_PREFIX}recordings`,
          createNode: () =>
            new Text(uiStrings.myRecordingsStringProperty, {
              font: HEADER_FONT,
              fill: TrackLabColors.textMutedProperty,
            }),
          tandemName: "myRecordingsHeaderItem",
        });

        for (const rec of recordings) {
          items.push({
            value: rec.id,
            createNode: () =>
              new Text(formatRecordingLabel(rec), {
                font: LABEL_FONT,
                fill: TrackLabColors.textOnDarkProperty,
              }),
            tandemName: `${rec.id.replace("-", "")}Item`,
          });
        }
      }

      // Uploaded Videos section
      if (uploads.length > 0) {
        items.push({
          value: `${HEADER_VALUE_PREFIX}uploads`,
          createNode: () =>
            new Text(uiStrings.uploadedVideosStringProperty, {
              font: HEADER_FONT,
              fill: TrackLabColors.textMutedProperty,
            }),
          tandemName: "uploadedVideosHeaderItem",
        });

        for (const upl of uploads) {
          items.push({
            value: upl.id,
            createNode: () =>
              new Text(formatUploadLabel(upl), {
                font: LABEL_FONT,
                fill: TrackLabColors.textOnDarkProperty,
              }),
            tandemName: `${upl.id.replace("-", "")}Item`,
          });
        }
      }

      return new ComboBox(selectedVideoProperty, items, listParent, {
        buttonFill: TrackLabColors.comboBoxButtonFillProperty,
        listFill: TrackLabColors.comboBoxListFillProperty,
        highlightFill: TrackLabColors.comboBoxHighlightFillProperty,
        accessibleName: StringManager.getInstance().getSimA11yStrings().videoSourceStringProperty,
      });
    };

    const rebuildComboBox = (): void => {
      const recordings = sources.webcamRecordingsProperty.value;
      const uploads = sources.uploadedVideosProperty.value;
      const oldBox = videoComboBox;
      videoComboBox = buildComboBox(recordings, uploads);

      if (oldBox) {
        const idx = this.children.indexOf(oldBox);
        if (idx >= 0) {
          this.removeChild(oldBox);
          this.insertChild(idx, videoComboBox);
        }
        oldBox.dispose();
      }
    };

    // Build the initial ComboBox (no recordings or uploads yet)
    videoComboBox = buildComboBox([], []);

    // Rebuild when either list changes
    const userVideosListener = (): void => rebuildComboBox();
    sources.webcamRecordingsProperty.lazyLink(userVideosListener);
    sources.uploadedVideosProperty.lazyLink(userVideosListener);

    // ── Download button (visible for user-provided videos) ────────────────
    const downloadButton = createTrackLabButton(makeDownloadIcon(), {
      accessibleName: videoSourceStrings.downloadVideoStringProperty,
      listener: () => {
        const blob = sources.currentWebcamBlobProperty.value;
        if (!blob) {
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        const ext = blob.type.includes("webm") ? "webm" : "mp4";
        a.download = `video.${ext}`;
        a.click();
        URL.revokeObjectURL(url);
      },
    });
    downloadButton.visible = false;
    const isUserVideoListener = (isUserVideo: boolean): void => {
      downloadButton.visible = isUserVideo;
    };
    sources.isUserVideoProperty.link(isUserVideoListener);

    // ── Frame rate picker ─────────────────────────────────────────────────
    // Only for user videos that do not list their frame times: for the others the
    // rate is known, and changing it could only do harm.
    const fpsLabel = new Text(uiStrings.fpsStringProperty, {
      font: LABEL_FONT,
      fill: TrackLabColors.textOnDarkProperty,
    });
    const fpsPicker = new NumberPicker(playback.frameRateProperty, new Property(FRAME_RATE_RANGE), {
      font: LABEL_FONT,
      scale: FPS_PICKER_SCALE,
      accessibleName: StringManager.getInstance().getVideoStrings().frameRateStringProperty,
      tandem: Tandem.OPT_OUT,
    });
    const fpsVisibleProperty = new DerivedProperty(
      [sources.isUserVideoProperty, playback.frameTimesProperty, videoLoadedProperty],
      (isUserVideo, frameTimes, loaded) => isUserVideo && loaded && frameTimes === null,
    );
    const fpsControl = new HBox({
      children: [fpsLabel, fpsPicker],
      spacing: FPS_LABEL_SPACING,
      visibleProperty: fpsVisibleProperty,
    });

    // ── Upload button (opens file picker for local video files) ───────────
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "video/*";
    fileInput.style.display = "none";
    document.body.appendChild(fileInput);

    // The change listener is aborted on dispose and the hidden input removed from
    // the document; otherwise both last as long as the page.
    const fileInputController = new AbortController();
    fileInput.addEventListener(
      "change",
      async () => {
        const file = fileInput.files?.[0];
        if (!file) {
          return;
        }
        // Reset so selecting the same file again still triggers "change"
        fileInput.value = "";

        let upload: UploadedVideo | null;
        try {
          upload = await sources.addUploadedVideoFromFile(file);
        } catch {
          if (!this.isDisposed) {
            onLoadFailed();
          }
          return;
        }
        // Null when Reset All was pressed while the file was being read.
        if (!upload || this.isDisposed) {
          return;
        }
        // Setting selectedVideoProperty triggers the lazyLink which calls
        // activation.activateUpload(upload) and onWebcamReady atomically.
        selectedVideoProperty.value = upload.id;
      },
      { signal: fileInputController.signal },
    );

    const uploadButton = createTrackLabButton(makeUploadIcon(), {
      accessibleName: videoSourceStrings.openVideoFileStringProperty,
      listener: () => {
        playback.isPlayingProperty.value = false;
        fileInput.click();
      },
    });

    // ── Webcam panel and button ───────────────────────────────────────────
    this.webcamPanel = new WebcamPanel({
      onVideoReady: (blob, duration, fps) => {
        this.webcamPanel.visible = false;
        // Store the recording in the model (this triggers a ComboBox rebuild).
        const recording = sources.addWebcamRecording(blob, duration, fps);
        // Setting selectedVideoProperty triggers the lazyLink which calls
        // activation.activateRecording(recording) and onWebcamReady atomically.
        selectedVideoProperty.value = recording.id;
      },
      onCancel: () => {
        this.webcamPanel.visible = false;
      },
    });
    this.webcamPanel.visible = false;

    const webcamButton = new CameraButton({
      baseColor: TrackLabColors.buttonBaseDarkProperty,
      buttonAppearanceStrategy: ButtonNode.FlatAppearanceStrategy,
      xMargin: BUTTON_X_MARGIN,
      yMargin: BUTTON_Y_MARGIN,
      touchAreaXDilation: TOUCH_AREA_DILATION,
      touchAreaYDilation: TOUCH_AREA_DILATION,
      mouseAreaXDilation: MOUSE_AREA_DILATION,
      mouseAreaYDilation: MOUSE_AREA_DILATION,
      iconFill: TrackLabColors.textOnDarkProperty,
      tandem: Tandem.OPT_OUT,
      accessibleName: videoSourceStrings.recordWebcamStringProperty,
      listener: async () => {
        playback.isPlayingProperty.value = false;
        this.webcamPanel.visible = true;
        await this.webcamPanel.open();
      },
    });

    // ── Eye toggle: show/hide video + all overlays ──────────────────────────
    const a11yStrings = StringManager.getInstance().getSimA11yStrings();
    const iconFill = TrackLabColors.textOnDarkProperty;
    const eyeOnIcon = new Path(eyeSolidShape, { fill: iconFill });
    const eyeOffIcon = new Path(eyeSlashSolidShape, { fill: iconFill });
    const eyeButton = new BooleanRectangularToggleButton(videoContentVisibleProperty, eyeOnIcon, eyeOffIcon, {
      baseColor: TrackLabColors.buttonBaseDarkProperty,
      buttonAppearanceStrategy: ButtonNode.FlatAppearanceStrategy,
      size: new Dimension2(
        BUTTON_MIN_CONTENT_SIZE + 2 * BUTTON_X_MARGIN,
        BUTTON_MIN_CONTENT_SIZE + 2 * BUTTON_Y_MARGIN,
      ),
      touchAreaXDilation: TOUCH_AREA_DILATION,
      touchAreaYDilation: TOUCH_AREA_DILATION,
      mouseAreaXDilation: MOUSE_AREA_DILATION,
      mouseAreaYDilation: MOUSE_AREA_DILATION,
      accessibleName: a11yStrings.toggleVideoVisibilityStringProperty,
      tandem: Tandem.OPT_OUT,
      visible: false,
    });
    const videoLoadedListener = (loaded: boolean): void => {
      eyeButton.visible = loaded;
    };
    videoLoadedProperty.link(videoLoadedListener);

    this.children = [videoComboBox, eyeButton, fpsControl, downloadButton, uploadButton, webcamButton];

    this.disposeVideoSourceControl = () => {
      this.cancelHeaderRevert();
      sources.webcamRecordingsProperty.unlink(userVideosListener);
      sources.uploadedVideosProperty.unlink(userVideosListener);
      sources.isUserVideoProperty.unlink(isUserVideoListener);
      videoLoadedProperty.unlink(videoLoadedListener);
      fileInputController.abort();
      fileInput.remove();
      // The buttons link to their accessible-name Properties and the ComboBox
      // items' Text to string Properties; the toggle button also links to
      // videoContentVisibleProperty. Node.dispose() does not dispose children.
      videoComboBox?.dispose();
      eyeButton.dispose();
      eyeOnIcon.dispose();
      eyeOffIcon.dispose();
      downloadButton.dispose();
      fpsControl.dispose();
      fpsPicker.dispose();
      fpsLabel.dispose();
      fpsVisibleProperty.dispose();
      uploadButton.dispose();
      webcamButton.dispose();
      // Created here, though TrackLabScreenView places it in the scene graph.
      this.webcamPanel.dispose();
      // Disposed after the ComboBox, which links to it.
      selectedVideoProperty.dispose();
    };
  }

  private cancelHeaderRevert(): void {
    if (this.headerRevertTimeout !== null) {
      clearTimeout(this.headerRevertTimeout);
      this.headerRevertTimeout = null;
    }
  }

  public override dispose(): void {
    this.disposeVideoSourceControl();
    super.dispose();
  }

  /**
   * Reset the video source selection to the initial "none" state and close the
   * webcam panel, releasing the camera.
   */
  public reset(): void {
    this.cancelHeaderRevert();
    this.webcamPanel.cleanup();
    this.webcamPanel.visible = false;
    this.lastLoadedValue = null;
    this.selectedVideoProperty.value = null;
  }
}

TrackLabNamespace.register("VideoSourceControlNode", VideoSourceControlNode);
