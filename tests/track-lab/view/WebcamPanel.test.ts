import type { NumberProperty } from "scenerystack/axon";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebcamPanel } from "../../../src/track-lab/view/WebcamPanel.js";

describe("WebcamPanel open", () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("does not start the camera when Cancel lands while permission is pending", async () => {
    const permission = Promise.withResolvers<MediaStream>();
    const permissionTrack = { stop: vi.fn() };
    const getUserMedia = vi.fn(() => permission.promise);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia, enumerateDevices: vi.fn(() => Promise.resolve([])) },
    });
    const onCancel = vi.fn();
    const panel = new WebcamPanel({
      onVideoReady: vi.fn(),
      onCancel,
    });

    const opened = panel.open();
    panel.cleanup();
    permission.resolve({ getTracks: () => [permissionTrack] } as unknown as MediaStream);
    await opened;

    // Only the permission probe ran, and its temporary stream was released.
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(permissionTrack.stop).toHaveBeenCalledOnce();
    panel.dispose();
  });

  it("reports its own frame rate and never keeps a closed recording", async () => {
    const onVideoReady = vi.fn();
    const panel = new WebcamPanel({ onVideoReady, onCancel: vi.fn() });
    const internals = panel as unknown as {
      recordedBlob: Blob | null;
      frameRateProperty: NumberProperty;
      useVideo: (cb: typeof onVideoReady) => Promise<void>;
    };
    const video = document.createElement("video");
    vi.spyOn(document, "createElement").mockReturnValue(video);
    vi.spyOn(video, "duration", "get").mockReturnValue(4);

    const blob = new Blob(["recording"]);
    internals.recordedBlob = blob;
    internals.frameRateProperty.value = 15;
    const accepted = internals.useVideo(onVideoReady);
    video.dispatchEvent(new Event("loadedmetadata"));
    await accepted;
    expect(onVideoReady).toHaveBeenCalledExactlyOnceWith(blob, 4, 15);

    internals.recordedBlob = blob;
    const closed = internals.useVideo(onVideoReady);
    panel.cleanup();
    video.dispatchEvent(new Event("loadedmetadata"));
    await closed;
    expect(onVideoReady).toHaveBeenCalledOnce();
    panel.dispose();
  });
});
