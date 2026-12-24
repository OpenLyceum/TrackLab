/**
 * VideoSourceModel.ts
 *
 * Reactive state for video source management: webcam recordings, uploaded
 * videos, the currently active video blob, and whether the active video is
 * user-provided. Extracted from TrackLabModel to keep source management concerns
 * separate from playback and track management.
 */

import { BooleanProperty, Property } from "scenerystack/axon";
import TrackLabNamespace from "../../TrackLabNamespace.js";
import { extractVideoFileMetadata } from "../../webcam.js";
import { DEFAULT_FRAME_RATE, FRAME_RATE_RANGE } from "./VideoPlaybackModel.js";

// ── Webcam recording entry ────────────────────────────────────────────────
export type WebcamRecording = {
  id: string;
  blob: Blob;
  num: number;
  duration: number;
  fps: number;
  timestamp: number;
};

// ── Uploaded video entry ─────────────────────────────────────────────────
export type UploadedVideo = {
  id: string;
  blob: Blob;
  num: number;
  name: string;
  duration: number;
  fps: number;
  /** Time of each frame as read from the file, or null when the file does not list them. */
  frameTimes: readonly number[] | null;
  timestamp: number;
};

/**
 * Owns all reactive state for video source management: the list of webcam
 * recordings, the list of uploaded videos, the currently active blob, and
 * the flag that indicates whether the current video is user-provided.
 */
export class VideoSourceModel {
  // True when the active video is user-provided (webcam recording or upload);
  // false for bundled sample videos. Controls the download button and, for videos whose
  // frame times are unknown, the frame-rate picker.
  public readonly isUserVideoProperty = new BooleanProperty(false);

  // ── Webcam recordings storage ──────────────────────────────────────────
  public readonly webcamRecordingsProperty = new Property<readonly WebcamRecording[]>([]);
  public readonly currentWebcamBlobProperty = new Property<Blob | null>(null);
  private nextRecordingNumber = 1;

  // ── Uploaded videos storage ────────────────────────────────────────────
  public readonly uploadedVideosProperty = new Property<readonly UploadedVideo[]>([]);
  private nextUploadNumber = 1;

  // Bumped by reset() so that an upload still being read is dropped, not added afterwards.
  private resetCount = 0;

  public addWebcamRecording(blob: Blob, duration: number, fps: number): WebcamRecording {
    const num = this.nextRecordingNumber;
    this.nextRecordingNumber++;
    const recording: WebcamRecording = {
      id: `recording-${num}`,
      blob,
      num,
      duration,
      fps,
      timestamp: Date.now(),
    };
    this.webcamRecordingsProperty.value = [...this.webcamRecordingsProperty.value, recording];
    return recording;
  }

  public addUploadedVideo(
    blob: Blob,
    name: string,
    duration: number,
    fps = DEFAULT_FRAME_RATE,
    frameTimes: readonly number[] | null = null,
  ): UploadedVideo {
    const num = this.nextUploadNumber;
    this.nextUploadNumber++;
    const upload: UploadedVideo = {
      id: `upload-${num}`,
      blob,
      num,
      name,
      duration,
      fps,
      frameTimes,
      timestamp: Date.now(),
    };
    this.uploadedVideosProperty.value = [...this.uploadedVideosProperty.value, upload];
    return upload;
  }

  /**
   * Extract metadata from an uploaded file and add it to the uploads list.
   * Resolves to null if reset() was called in the meantime, and rejects if the
   * browser cannot play the file.
   * The view is responsible for creating a blob URL and loading it into the
   * video element after receiving the returned UploadedVideo.
   */
  public async addUploadedVideoFromFile(file: File): Promise<UploadedVideo | null> {
    const { resetCount } = this;
    const meta = await extractVideoFileMetadata(file, DEFAULT_FRAME_RATE);
    if (resetCount !== this.resetCount) {
      return null;
    }
    return this.addUploadedVideo(
      file,
      file.name,
      meta.duration,
      FRAME_RATE_RANGE.constrainValue(meta.fps),
      meta.frameTimes,
    );
  }

  public reset(): void {
    this.resetCount++;
    this.isUserVideoProperty.reset();
    this.webcamRecordingsProperty.value = [];
    this.currentWebcamBlobProperty.value = null;
    this.nextRecordingNumber = 1;
    this.uploadedVideosProperty.value = [];
    this.nextUploadNumber = 1;
  }
}

TrackLabNamespace.register("VideoSourceModel", VideoSourceModel);
