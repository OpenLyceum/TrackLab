import { NumberProperty } from "scenerystack/axon";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NTSC_FRAME_RATE } from "../../../src/track-lab/model/VideoPlaybackModel.js";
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
      frameRateProperty: new NumberProperty(30),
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

  it("handles fractional NTSC frame rates (29.97 fps) on the shared frameRateProperty", () => {
    const frameRateProperty = new NumberProperty(30);
    const panel = new WebcamPanel({
      frameRateProperty,
      onVideoReady: vi.fn(),
      onCancel: vi.fn(),
    });
    expect(() => {
      frameRateProperty.value = NTSC_FRAME_RATE;
    }).not.toThrow();
    expect(frameRateProperty.value).toBe(NTSC_FRAME_RATE);
    panel.dispose();
  });
});
