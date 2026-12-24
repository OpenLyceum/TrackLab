import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { averageFrameRate, readFrameTimes } from "../../src/common/video/frameTimes.js";
import { getSampleFrameTimes } from "../../src/track-lab/model/sampleFrameTimes.js";

const readSample = (filename: string): Promise<readonly number[] | null> =>
  readFrameTimes(new Blob([readFileSync(`videos/${filename}`)]));

describe("readFrameTimes", () => {
  it.each([
    ["ballOil.mp4", 249, 30],
    ["bouncingCart.mp4", 328, 30],
    ["cartPendulum.mp4", 44, 30],
    ["cupsClips.mp4", 52, 29.97],
    ["parachuteMonkey.mp4", 21, 30],
    ["pendulum.mp4", 62, 29.97],
    ["pendulumDrag.mp4", 176, 30],
    ["pucksCollide.mp4", 33, 29.97],
  ])("reads every frame of %s at its constant rate", async (filename, frameCount, fps) => {
    const times = await readSample(filename);
    expect(times).toHaveLength(frameCount);
    expect(averageFrameRate(times!)).toBeCloseTo(fps, 2);
    times!.forEach((time, frame) => {
      expect(Math.abs(time - frame / fps)).toBeLessThan(1e-3);
    });
  });

  it.each([
    ["collisionOne.webm", 190],
    ["collisionTwo.webm", 246],
    ["oscillatingCar.webm", 242],
    ["verticalToss.webm", 76],
  ])("matches the bundled frame-time table for %s", async (filename, frameCount) => {
    const times = await readSample(filename);
    const table = getSampleFrameTimes(filename);
    expect(times).toHaveLength(frameCount);
    expect(table).toHaveLength(frameCount);
    times!.forEach((time, frame) => {
      expect(time).toBeCloseTo(table![frame]!, 6);
    });
  });

  it("returns null for data that is not a video", async () => {
    expect(await readFrameTimes(new Blob(["not a video at all, just text"]))).toBeNull();
    expect(await readFrameTimes(new Blob([]))).toBeNull();
  });

  it("returns null for a truncated MP4", async () => {
    expect(await readFrameTimes(new Blob([readFileSync("videos/ballOil.mp4").subarray(0, 40)]))).toBeNull();
  });
});
