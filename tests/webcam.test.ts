import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractVideoFileMetadata, WebcamRecorder } from "../src/webcam.js";

describe("extractVideoFileMetadata", () => {
  // happy-dom never loads media, so drive the probe element by hand.
  let video: HTMLVideoElement;
  let duration: number;

  beforeEach(() => {
    video = document.createElement("video");
    vi.spyOn(document, "createElement").mockReturnValue(video);
    vi.spyOn(video, "duration", "get").mockImplementation(() => duration);
  });

  const sample = (filename: string) => new File([readFileSync(`videos/${filename}`)], filename);

  it("loads through an object URL and releases it", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    duration = 8.3;
    const pending = extractVideoFileMetadata(sample("ballOil.mp4"), 25);
    expect(video.src).toMatch(/^blob:/);
    expect(video.srcObject).toBeNull();
    video.dispatchEvent(new Event("loadedmetadata"));
    const meta = await pending;
    expect(meta.duration).toBe(8.3);
    expect(meta.fps).toBeCloseTo(30);
    expect(meta.frameTimes).toHaveLength(249);
    expect(revoke).toHaveBeenCalledOnce();
  });

  it("seeks past the end when a WebM reports an infinite duration", async () => {
    duration = Number.POSITIVE_INFINITY;
    const pending = extractVideoFileMetadata(sample("verticalToss.webm"), 25);
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(video.currentTime).toBe(Number.MAX_SAFE_INTEGER);
    duration = 2.529;
    video.dispatchEvent(new Event("seeked"));
    const meta = await pending;
    expect(meta.duration).toBe(2.529);
    expect(meta.frameTimes).toHaveLength(76);
  });

  it("uses the default rate when the file does not list its frames", async () => {
    duration = 2;
    const pending = extractVideoFileMetadata(new File(["unknown container"], "clip.ogv"), 25);
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(await pending).toEqual({ duration: 2, fps: 25, frameTimes: null });
  });

  it("rejects when the browser cannot play the file", async () => {
    const pending = extractVideoFileMetadata(new File(["corrupt"], "clip.webm"), 25);
    video.dispatchEvent(new Event("error"));
    await expect(pending).rejects.toThrow("Failed to load video");
  });
});

function createStream() {
  const track = { stop: vi.fn() };
  const stream = {
    track,
    getTracks: () => [track],
    getVideoTracks: () => [track],
    active: true,
  };
  return stream;
}

type FakeStream = ReturnType<typeof createStream>;

describe("WebcamRecorder preview requests", () => {
  let pendingOpens: PromiseWithResolvers<FakeStream>[];
  let previewEl: HTMLVideoElement;
  let play: ReturnType<typeof vi.fn>;
  let recorder: WebcamRecorder;

  // Settle the next pending getUserMedia() and let startPreview() run to its next await.
  const openCamera = async (index: number): Promise<FakeStream> => {
    const stream = createStream();
    pendingOpens[index]!.resolve(stream);
    await Promise.resolve();
    await Promise.resolve();
    return stream;
  };

  beforeEach(() => {
    pendingOpens = [];
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(() => {
          const pending = Promise.withResolvers<FakeStream>();
          pendingOpens.push(pending);
          return pending.promise;
        }),
      },
    });
    play = vi.fn(() => Promise.resolve());
    previewEl = { srcObject: null, play } as unknown as HTMLVideoElement;
    recorder = new WebcamRecorder();
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("stops a stream that arrives after cleanup", async () => {
    const started = recorder.startPreview(previewEl);
    recorder.cleanup();
    const stream = await openCamera(0);
    await started;
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(previewEl.srcObject).toBeNull();
    expect(recorder.getStream()).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it("keeps the newer stream when an older open resolves last", async () => {
    const first = recorder.startPreview(previewEl, "camera-a");
    const second = recorder.startPreview(previewEl, "camera-b");
    const newer = await openCamera(1);
    await second;
    const older = await openCamera(0);
    await first;
    expect(older.track.stop).toHaveBeenCalledOnce();
    expect(newer.track.stop).not.toHaveBeenCalled();
    expect(recorder.getStream()).toBe(newer);
    expect(previewEl.srcObject).toBe(newer);
    expect(recorder.getCurrentDeviceId()).toBe("camera-b");
  });

  it("releases the stream and rethrows when playback fails", async () => {
    const error = new Error("NotAllowedError");
    play.mockRejectedValueOnce(error);
    const started = recorder.startPreview(previewEl);
    const stream = await openCamera(0);
    await expect(started).rejects.toBe(error);
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(previewEl.srcObject).toBeNull();
    expect(recorder.getStream()).toBeNull();
  });

  it("stays quiet when playback of a superseded request is aborted", async () => {
    const pendingPlay = Promise.withResolvers<void>();
    play.mockReturnValueOnce(pendingPlay.promise);
    const started = recorder.startPreview(previewEl);
    const stream = await openCamera(0);
    recorder.cleanup();
    pendingPlay.reject(new Error("AbortError"));
    await expect(started).resolves.toBeUndefined();
    expect(stream.track.stop).toHaveBeenCalled();
    expect(recorder.getStream()).toBeNull();
  });
});
