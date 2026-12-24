/**
 * WebcamRecorder class for camera access, preview, and recording.
 * Handles MediaStream, MediaRecorder, and device enumeration.
 */

import { roundSymmetric, toFixedNumber } from "scenerystack/dot";
import { averageFrameRate, readFrameTimes } from "./common/video/frameTimes.js";
import TrackLabNamespace from "./TrackLabNamespace.js";

/** Frame rate constraints for getUserMedia. */
export interface FrameRateConstraints {
  ideal?: number;
  min?: number;
  max?: number;
}

/** Hardware capabilities for frame rate (min/max supported). */
export interface FrameRateCapabilities {
  min: number;
  max: number;
}

/**
 * Get the configured frame rate from a MediaStream's video track.
 * Returns null if no video track or frameRate is not available.
 */
function getFrameRateFromStream(stream: MediaStream): number | null {
  const track = stream.getVideoTracks()[0];
  if (!track) {
    return null;
  }
  const settings = track.getSettings();
  const rate = settings.frameRate;
  return typeof rate === "number" && Number.isFinite(rate) ? rate : null;
}

/**
 * Get a supported MIME type for MediaRecorder.
 * Prioritizes WebM formats for best browser support, falls back to MP4.
 */
function getSupportedMimeType(): string {
  const types = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
  return types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

/**
 * Duration of a video file in seconds, as measured by the browser. Rejects when
 * the browser cannot play the file. WebM recordings from MediaRecorder report
 * Infinity until sought past the end, so do that here.
 */
export function probeVideoDuration(blob: Blob): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const video = document.createElement("video");
  video.preload = "metadata";
  // An object URL, not srcObject: Chromium accepts only a MediaStream or MediaSourceHandle there.
  const blobUrl = URL.createObjectURL(blob);

  const settleIfKnown = () => {
    if (Number.isFinite(video.duration) && video.duration > 0) {
      resolve(video.duration);
      return true;
    }
    return false;
  };
  video.onloadedmetadata = () => {
    if (!settleIfKnown()) {
      video.currentTime = Number.MAX_SAFE_INTEGER;
    }
  };
  video.onseeked = () => {
    if (!settleIfKnown()) {
      reject(new Error("Could not determine video duration"));
    }
  };
  video.onerror = () => reject(new Error("Failed to load video"));
  // biome-ignore lint/plugin/no-native-timer: async host/hardware delay (not sim step)
  const timeoutId = setTimeout(() => reject(new Error("Timeout while reading video duration")), 10000);
  video.src = blobUrl;

  return promise.finally(() => {
    clearTimeout(timeoutId);
    video.onloadedmetadata = null;
    video.onseeked = null;
    video.onerror = null;
    video.removeAttribute("src");
    URL.revokeObjectURL(blobUrl);
  });
}

/** Stop every track of a stream, releasing the camera. */
function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export class WebcamRecorder {
  private stream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private previewElement: HTMLVideoElement | null = null;
  private currentDeviceId: string | null = null;

  // Id of the latest startPreview() request. stopPreview() and a newer
  // startPreview() bump it, so a camera open that resolves late can tell it is stale.
  private previewRequestId = 0;

  /**
   * Request camera permission and get available devices.
   * Returns true if permission was granted.
   */
  public async requestPermission(): Promise<boolean> {
    try {
      // Request a temporary stream to trigger permission prompt
      const tempStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
      // Stop the temporary stream
      stopTracks(tempStream);
      return true;
    } catch (_err) {
      return false;
    }
  }

  /**
   * Get a list of available video input devices (cameras).
   */
  public async getAvailableCameras(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === "videoinput");
  }

  /**
   * Start the camera preview on the specified video element.
   * Resolves without starting anything if stopPreview(), cleanup() or a newer
   * startPreview() supersedes this request while it is pending.
   * @param previewEl - The video element to display the preview
   * @param deviceId - Optional device ID to use a specific camera
   * @param frameRate - Optional frame rate constraints (e.g. { ideal: 60, max: 60 })
   */
  public async startPreview(
    previewEl: HTMLVideoElement,
    deviceId?: string,
    frameRate?: FrameRateConstraints,
  ): Promise<void> {
    // Stop any existing stream first (this also invalidates pending requests)
    this.stopPreview();
    const requestId = this.previewRequestId;

    const videoConstraints: MediaTrackConstraints = deviceId ? { deviceId: { exact: deviceId } } : {};
    if (frameRate) {
      videoConstraints.frameRate = frameRate;
    }

    const constraints: MediaStreamConstraints = {
      video: Object.keys(videoConstraints).length > 0 ? videoConstraints : true,
      audio: false,
    };

    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (requestId !== this.previewRequestId) {
      stopTracks(stream);
      return;
    }
    this.stream = stream;
    this.previewElement = previewEl;
    previewEl.srcObject = stream;
    this.currentDeviceId = deviceId || null;

    try {
      await previewEl.play();
    } catch (error) {
      // Release this request's own stream. If the request is still current,
      // also detach it and report the failure; a superseded one stays quiet.
      stopTracks(stream);
      if (requestId !== this.previewRequestId) {
        return;
      }
      this.stream = null;
      previewEl.srcObject = null;
      throw error;
    }
  }

  /**
   * Stop the camera preview and release the stream.
   * Also cancels any startPreview() still waiting on the camera.
   */
  public stopPreview(): void {
    this.previewRequestId++;
    if (this.stream) {
      stopTracks(this.stream);
      this.stream = null;
    }
    if (this.previewElement) {
      this.previewElement.srcObject = null;
    }
  }

  /**
   * Start recording from the current stream.
   * Must call startPreview first.
   */
  public startRecording(): void {
    if (!this.stream) {
      throw new Error("No active stream. Call startPreview first.");
    }

    this.recordedChunks = [];
    const mimeType = getSupportedMimeType();

    const options: MediaRecorderOptions = {};
    if (mimeType) {
      options.mimeType = mimeType;
    }

    this.mediaRecorder = new MediaRecorder(this.stream, options);

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        this.recordedChunks.push(event.data);
      }
    };

    this.mediaRecorder.start(100); // Collect data every 100ms
  }

  /**
   * Stop recording and return the recorded video as a Blob.
   */
  public stopRecording(): Promise<Blob> {
    const { promise, resolve, reject } = Promise.withResolvers<Blob>();
    if (!this.mediaRecorder) {
      reject(new Error("No active recording."));
      return promise;
    }
    this.mediaRecorder.onstop = () => {
      const mimeType = this.mediaRecorder?.mimeType || "video/webm";
      const blob = new Blob(this.recordedChunks, { type: mimeType });
      this.recordedChunks = [];
      resolve(blob);
    };
    this.mediaRecorder.onerror = (event) => {
      reject(event);
    };
    this.mediaRecorder.stop();
    return promise;
  }

  /**
   * Check if currently recording.
   */
  public isRecording(): boolean {
    return this.mediaRecorder?.state === "recording";
  }

  /**
   * Check if preview is active.
   */
  public isPreviewActive(): boolean {
    return this.stream?.active ?? false;
  }

  /**
   * Get the actual/configured frame rate from the active video track.
   * Uses track.getSettings() which returns the negotiated hardware settings.
   * Returns null if no stream or no video track.
   */
  public getFrameRate(): number | null {
    const track = this.stream?.getVideoTracks()[0];
    if (!track) {
      return null;
    }
    const settings = track.getSettings();
    const rate = settings.frameRate;
    return typeof rate === "number" && Number.isFinite(rate) ? rate : null;
  }

  /**
   * Get the frame rate capabilities supported by the hardware.
   * Returns { min, max } or null if no stream or no video track.
   */
  public getFrameRateCapabilities(): FrameRateCapabilities | null {
    const track = this.stream?.getVideoTracks()[0];
    if (!track) {
      return null;
    }
    const caps = track.getCapabilities();
    const fr = caps.frameRate;
    if (!fr || typeof fr.min !== "number" || typeof fr.max !== "number") {
      return null;
    }
    return { min: fr.min, max: fr.max };
  }

  /**
   * Get the current device ID being used.
   */
  public getCurrentDeviceId(): string | null {
    return this.currentDeviceId;
  }

  /**
   * Get the current MediaStream (active or recently stopped).
   * Returns null if no stream was ever created.
   */
  public getStream(): MediaStream | null {
    return this.stream;
  }

  /**
   * Clean up all resources.
   */
  public cleanup(): void {
    if (this.mediaRecorder?.state === "recording") {
      this.mediaRecorder.stop();
    }
    this.stopPreview();
    this.mediaRecorder = null;
    this.recordedChunks = [];
  }

  public [Symbol.dispose](): void {
    this.cleanup();
  }
}

/**
 * Measure the empirical frame rate by counting frames rendered to a video element.
 * Uses requestAnimationFrame to count frames over the given duration.
 * Note: This measures what's actually rendered, which can be limited by display refresh rate (e.g. 60 Hz).
 *
 * @param video - The video element playing the stream
 * @param durationMs - Duration to measure in ms (default 1000)
 * @returns Promise resolving to the measured FPS
 */
function measureEmpiricalFrameRate(video: HTMLVideoElement, durationMs: number = 1000): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  if (video.readyState < 2) {
    reject(new Error("Video must be playing and have enough data"));
    return promise;
  }
  let frameCount = 0;
  const startTime = performance.now();
  function countFrames(): void {
    frameCount++;
    const elapsed = performance.now() - startTime;
    if (elapsed >= durationMs) {
      resolve((frameCount / elapsed) * 1000);
      return;
    }
    requestAnimationFrame(countFrames);
  }
  requestAnimationFrame(countFrames);
  return promise;
}

export type FPSEstimate = {
  fps: number;
  confidence: "high" | "medium" | "low";
  method: string;
};

/**
 * Estimate the frame rate of a recorded video with confidence level.
 * Tries multiple methods and returns the best estimate with confidence.
 *
 * @param video - Video element with the recorded blob loaded
 * @param stream - Optional MediaStream used during recording
 * @returns Promise with FPS estimate, confidence, and method used
 */
export async function estimateVideoFrameRate(
  video: HTMLVideoElement,
  stream?: MediaStream | null,
): Promise<FPSEstimate> {
  // Method 1: Try to get FPS from the stream settings (most reliable for webcam)
  if (stream) {
    const streamFps = getFrameRateFromStream(stream);
    if (streamFps && streamFps > 0) {
      return {
        fps: roundSymmetric(streamFps),
        confidence: "high",
        method: "stream settings",
      };
    }
  }

  // Method 2: Measure empirical frame rate from playback
  try {
    await new Promise<void>((resolve) => {
      if (video.readyState >= 2) {
        resolve();
      } else {
        video.addEventListener("loadeddata", () => resolve(), { once: true });
      }
    });

    // Ensure video is playing
    if (video.paused) {
      await video.play();
    }

    // Measure for 1 second
    const empiricalFps = await measureEmpiricalFrameRate(video, 1000);

    // Determine confidence based on how close to common frame rates
    const commonRates = [15, 24, 25, 29.97, 30, 50, 60];
    const roundedFps = roundSymmetric(empiricalFps);
    const closestCommon = commonRates.reduce((prev, curr) =>
      Math.abs(curr - empiricalFps) < Math.abs(prev - empiricalFps) ? curr : prev,
    );

    const deviation = Math.abs(empiricalFps - closestCommon);
    let confidence: "high" | "medium" | "low";

    if (deviation < 1) {
      confidence = "high";
    } else if (deviation < 3) {
      confidence = "medium";
    } else {
      confidence = "low";
    }

    return {
      fps: roundedFps,
      confidence,
      method: "empirical measurement",
    };
  } catch (_error) {
    /* measurement failed — fall through to default */
  }

  // Method 3: Fallback to default assumption
  return {
    fps: 30,
    confidence: "low",
    method: "default assumption",
  };
}

TrackLabNamespace.register("WebcamRecorder", WebcamRecorder);

// ── Video file metadata extraction ────────────────────────────────────────────

const FPS_DECIMAL_PLACES = 3; // enough for NTSC rates such as 29.97

type VideoFileMetadata = {
  duration: number;
  /** Average frame rate from the file, or the caller's default when unknown. */
  fps: number;
  /** Time of each frame, or null when the file does not list them. */
  frameTimes: readonly number[] | null;
};

/**
 * Extract the duration, frame rate and frame times of an uploaded video.
 * Rejects when the browser cannot play the file.
 *
 * @param file       - The file to probe.
 * @param defaultFps - Frame rate to use when it cannot be derived from the file.
 */
export async function extractVideoFileMetadata(file: Blob, defaultFps: number): Promise<VideoFileMetadata> {
  const duration = await probeVideoDuration(file);
  const frameTimes = await readFrameTimes(file);
  const fps = frameTimes ? toFixedNumber(averageFrameRate(frameTimes), FPS_DECIMAL_PLACES) : defaultFps;
  return { duration, fps, frameTimes };
}
