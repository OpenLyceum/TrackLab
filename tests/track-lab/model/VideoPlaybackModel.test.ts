import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FRAME_RATE, VideoPlaybackModel } from "../../../src/track-lab/model/VideoPlaybackModel.js";

describe("VideoPlaybackModel frame derivation", () => {
  let model: VideoPlaybackModel;

  beforeEach(() => {
    model = new VideoPlaybackModel();
  });

  it("derives the current frame by rounding time x frame rate", () => {
    model.currentTimeProperty.value = 1;
    expect(model.currentFrameProperty.value).toBe(DEFAULT_FRAME_RATE);
  });

  it("keeps adjacent timestamps on distinct frames at 29.97 fps", () => {
    model.frameRateProperty.value = 29.97;
    const frameDuration = 1 / 29.97;

    // Ten consecutive frame boundaries must map to ten distinct indices; this is
    // what multiplying by fps (rather than dividing by 1/fps) protects.
    const derived = new Set<number>();
    for (let i = 0; i < 10; i++) {
      model.currentTimeProperty.value = i * frameDuration;
      derived.add(model.currentFrameProperty.value);
    }

    expect(derived.size).toBe(10);
  });

  it("agrees with timeToFrame()", () => {
    model.frameRateProperty.value = 25;
    model.currentTimeProperty.value = 3.44;

    expect(model.timeToFrame(3.44)).toBe(model.currentFrameProperty.value);
  });
});

describe("VideoPlaybackModel seeking", () => {
  let model: VideoPlaybackModel;

  beforeEach(() => {
    model = new VideoPlaybackModel();
    model.updateDuration(10);
  });

  it("advances by exactly one frame duration", () => {
    model.seekByFrames(1);
    expect(model.currentTimeProperty.value).toBeCloseTo(1 / DEFAULT_FRAME_RATE);
  });

  it("clamps at the start of the video", () => {
    model.seekByFrames(-1);
    expect(model.currentTimeProperty.value).toBe(0);
  });

  it("clamps at the end of the video", () => {
    // 10 s at 30 fps holds frames 0 to 299; there is no picture at t = 10 s.
    model.currentTimeProperty.value = 10;
    model.seekByFrames(1);
    expect(model.currentFrameProperty.value).toBe(299);
    expect(model.currentTimeProperty.value).toBeCloseTo(299 / 30);
  });

  it("does nothing when no video is loaded", () => {
    const empty = new VideoPlaybackModel();
    empty.seekByFrames(1);
    expect(empty.currentTimeProperty.value).toBe(0);
  });

  it("pauses playback when stepping", () => {
    model.isPlayingProperty.value = true;
    model.seekByFrames(1);
    expect(model.isPlayingProperty.value).toBe(false);
  });

  it("seekToStart pauses and rewinds", () => {
    model.currentTimeProperty.value = 5;
    model.isPlayingProperty.value = true;

    model.seekToStart();

    expect(model.currentTimeProperty.value).toBe(0);
    expect(model.isPlayingProperty.value).toBe(false);
  });
});

describe("VideoPlaybackModel frame times", () => {
  const FRAME_TIMES = [0, 0.031, 0.063, 0.112, 0.143];
  let model: VideoPlaybackModel;

  beforeEach(() => {
    model = new VideoPlaybackModel();
    model.updateDuration(0.18);
    model.frameTimesProperty.value = FRAME_TIMES;
  });

  it("steps through every real frame time once", () => {
    const visited = [model.currentTimeProperty.value];
    for (let i = 1; i < FRAME_TIMES.length; i++) {
      model.seekByFrames(1);
      visited.push(model.currentTimeProperty.value);
      expect(model.currentFrameProperty.value).toBe(i);
    }
    expect(visited).toEqual(FRAME_TIMES);
    model.seekByFrames(1);
    expect(model.currentFrameProperty.value).toBe(4);
  });

  it("leaves out a final frame that starts at the reported duration", () => {
    model.updateDuration(0.143);
    expect(model.lastFrame).toBe(3);
  });

  it("maps the video clock to the frame on screen, tolerating truncation", () => {
    expect(model.clockToFrame(0.111)).toBe(3); // truncated 0.112
    expect(model.clockToFrame(0.1)).toBe(2);
    expect(model.clockToFrame(9)).toBe(4);
    expect(model.timeToFrame(0.1)).toBe(3); // nearest, not latest
  });

  it.each([
    ["known frame times", FRAME_TIMES],
    ["a constant rate", null],
  ])("seeks strictly inside the frame with %s", (_name, frameTimes) => {
    model.frameTimesProperty.value = frameTimes;
    expect(model.lastFrame).toBe(4);
    expect(model.frameToSeekTime(0)).toBe(0);
    for (let frame = 1; frame <= model.lastFrame; frame++) {
      expect(model.frameToSeekTime(frame)).toBeGreaterThan(model.frameToTime(frame) + 0.005);
      expect(model.frameToSeekTime(frame)).toBeLessThan(
        frame < model.lastFrame ? model.frameToTime(frame + 1) - 0.005 : 0.18,
      );
    }
  });
});

describe("VideoPlaybackModel duration", () => {
  it("waits for finite duration metadata and keeps the last valid duration", () => {
    const model = new VideoPlaybackModel();
    model.updateDuration(Number.POSITIVE_INFINITY);
    expect(model.durationProperty.value).toBe(0);
    expect(model.videoLoadedProperty.value).toBe(false);

    model.updateDuration(2.5);
    expect(model.videoLoadedProperty.value).toBe(true);
    for (const invalidDuration of [Number.POSITIVE_INFINITY, Number.NaN, 0, -1]) {
      model.updateDuration(invalidDuration);
      expect(model.durationProperty.value).toBe(2.5);
    }

    model.reset();
    expect(model.durationProperty.value).toBe(0);
    expect(model.videoLoadedProperty.value).toBe(false);
  });
});
