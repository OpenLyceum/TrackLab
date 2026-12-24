/**
 * Browser tests against a real <video> element, which happy-dom does not have:
 * uploads, frame-accurate stepping, auto-tracking, touch and keyboard digitizing,
 * and Reset All.
 *
 *   npx playwright test tests/browser
 */

import { expect, type Page, test } from "@playwright/test";
import type { TrackLabModel } from "../../src/track-lab/model/TrackLabModel.js";

type SimulationWindow = {
  phet: { joist: { sim: { selectedScreenProperty: { value: { model: TrackLabModel } } } } };
  model: TrackLabModel;
  video: HTMLVideoElement;
};
declare const window: SimulationWindow & Window;

// Chromium's built-in fake camera, for the webcam test.
test.use({
  permissions: ["camera"],
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
});

async function openSim(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      problems.push(message.text());
    }
  });
  await page.goto("/?ea");
  await page.locator('video[aria-label="Video player"]').waitFor({ state: "attached" });
  await page.evaluate(() => {
    window.model = window.phet.joist.sim.selectedScreenProperty.value.model;
    window.video = document.querySelector('video[aria-label="Video player"]') as HTMLVideoElement;
  });
  return problems;
}

async function upload(page: Page, path: string): Promise<void> {
  await page.locator("input[type=file]").setInputFiles(path);
}

async function waitUntilLoaded(page: Page): Promise<void> {
  await page.waitForFunction(() => window.model.playback.videoLoadedProperty.value && !window.video.seeking);
}

/** Run `action` in the page, then return the time of the picture the browser presents and the model's time. */
function presentedAfterStep(page: Page): Promise<{ picture: number; model: number }> {
  return page.evaluate(async () => {
    const presented = new Promise<number>((resolve) => {
      window.video.requestVideoFrameCallback((_now, metadata) => resolve(metadata.mediaTime));
    });
    window.model.playback.seekByFrames(1);
    return { picture: await presented, model: window.model.playback.currentTimeProperty.value };
  });
}

/** Screen position of a point given in video pixels. */
function videoToScreen(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([px, py]) => {
      const box = window.video.getBoundingClientRect();
      const { width, height } = window.model.playback.videoDimensionsProperty.value;
      return { x: box.left + ((px ?? 0) / width) * box.width, y: box.top + ((py ?? 0) / height) * box.height };
    },
    [x, y],
  );
}

/** Points of every track, with positions in video pixels. */
function trackPoints(page: Page): Promise<{ frame: number; time: number; x: number; y: number }[][]> {
  return page.evaluate(() => {
    const matrix = window.model.overlayTools.modelViewTransformProperty.value.getMatrix();
    return window.model.tracking.tracksProperty.value.map((track) =>
      track.points.map(({ frame, time, x, y }) => ({
        frame,
        time,
        x: matrix.m00() * x + matrix.m01() * y + matrix.m02(),
        y: matrix.m10() * x + matrix.m11() * y + matrix.m12(),
      })),
    );
  });
}

for (const { file, lastFrame, fps, duration } of [
  { file: "pendulum.mp4", lastFrame: 61, fps: 29.97, duration: 2.07 },
  // 76 frames, but no stored duration: the browser cannot seek into the final one.
  { file: "verticalToss.webm", lastFrame: 74, fps: 30.05, duration: 2.5 },
]) {
  test(`uploading ${file} loads it with its real rate, and stepping shows every picture once`, async ({ page }) => {
    const problems = await openSim(page);
    await upload(page, `videos/${file}`);
    await waitUntilLoaded(page);
    const state = await page.evaluate(() => ({
      fps: window.model.playback.frameRateProperty.value,
      duration: window.model.playback.durationProperty.value,
      lastFrame: window.model.playback.lastFrame,
      uploadDuration: window.model.sources.uploadedVideosProperty.value[0]?.duration,
    }));
    expect(state.lastFrame).toBe(lastFrame);
    expect(state.fps).toBeCloseTo(fps, 1);
    expect(Math.abs(state.duration - duration)).toBeLessThan(0.05);
    expect(state.uploadDuration).toBeCloseTo(state.duration, 2);

    let previous = 0;
    for (let frame = 1; frame <= lastFrame; frame++) {
      const { picture, model } = await presentedAfterStep(page);
      expect(Math.abs(picture - model), `picture shown at frame ${frame}`).toBeLessThan(0.002);
      expect(picture).toBeGreaterThan(previous);
      previous = picture;
    }
    // The last picture is the last step.
    await page.evaluate(() => window.model.playback.seekByFrames(1));
    expect(await page.evaluate(() => window.model.playback.currentFrameProperty.value)).toBe(lastFrame);
    expect(problems).toEqual([]);
  });
}

test("a file the browser cannot play reports an error and leaves the open video usable", async ({ page }) => {
  await openSim(page);
  await upload(page, "videos/pendulum.mp4");
  await waitUntilLoaded(page);
  await page.locator("input[type=file]").setInputFiles({
    name: "corrupt.webm",
    mimeType: "video/webm",
    buffer: Buffer.from("not a video"),
  });
  await expect(page.getByText("Could not load video", { exact: false }).first()).toBeVisible();
  expect(await page.evaluate(() => window.model.sources.uploadedVideosProperty.value.length)).toBe(1);
  expect(await page.evaluate(() => window.model.playback.videoLoadedProperty.value)).toBe(true);
});

test("a click during playback records the frame on screen", async ({ page }) => {
  await openSim(page);
  await upload(page, "videos/ballOil.mp4");
  await waitUntilLoaded(page);
  await page.evaluate(() => {
    window.model.tracking.addTrackAndActivate();
    window.model.playback.isPlayingProperty.value = true;
  });
  await page.waitForFunction(() => window.model.playback.currentFrameProperty.value > 20);
  const target = await videoToScreen(page, 300, 200);
  await page.mouse.move(target.x, target.y);
  // The last picture presented before the click is the one the user saw.
  await page.evaluate(() => {
    const follow = (_now: number, metadata: VideoFrameCallbackMetadata) => {
      if (window.model.playback.isPlayingProperty.value) {
        document.body.dataset["presented"] = String(metadata.mediaTime);
        window.video.requestVideoFrameCallback(follow);
      }
    };
    window.video.requestVideoFrameCallback(follow);
  });
  await page.waitForFunction(() => document.body.dataset["presented"] !== undefined);
  await page.mouse.click(target.x, target.y);
  const [points] = await trackPoints(page);
  const presented = Number(await page.evaluate(() => document.body.dataset["presented"]));
  expect(points).toHaveLength(1);
  expect(Math.abs(points![0]!.time - presented)).toBeLessThan(0.002);
  expect(await page.evaluate(() => window.model.playback.isPlayingProperty.value)).toBe(false);
});

test("auto-tracking records every frame, and a second selection continues the active track", async ({ page }) => {
  const problems = await openSim(page);
  await upload(page, "videos/cartPendulum.mp4");
  await waitUntilLoaded(page);
  await page.evaluate(() => {
    window.model.overlayTools.axesVisibleProperty.value = false;
    window.model.overlayTools.calibrationVisibleProperty.value = false;
    window.model.overlayTools.autoTrackingProperty.value = true;
    window.model.playback.seekToFrame(20);
  });
  const select = async () => {
    const from = await videoToScreen(page, 250, 180);
    const to = await videoToScreen(page, 310, 240);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
  };
  const waitForLastFrame = () =>
    page.waitForFunction(
      () =>
        window.model.playback.currentFrameProperty.value === window.model.playback.lastFrame &&
        !window.model.tracking.isTrackerReady,
      undefined,
      { timeout: 60_000 },
    );
  await select();
  await waitForLastFrame();
  const [first] = await trackPoints(page);
  expect(first![0]).toMatchObject({ frame: 20 });
  expect(first![0]!.x).toBeCloseTo(280, 0);
  expect(first![0]!.y).toBeCloseTo(210, 0);
  expect(first!.map((point) => point.frame)).toEqual(Array.from({ length: 24 }, (_, i) => 20 + i));

  await page.evaluate(() => window.model.playback.seekToFrame(0));
  await select();
  await waitForLastFrame();
  const tracks = await trackPoints(page);
  expect(tracks).toHaveLength(1);
  expect(tracks[0]!.map((point) => point.frame)).toEqual(Array.from({ length: 44 }, (_, i) => i));
  expect(tracks[0]!.slice(20)).toEqual(first);
  expect(problems).toEqual([]);
});

test.describe("touch", () => {
  test.use({ hasTouch: true });

  test("a tap only shows the crosshair; a drag records at the crosshair, down to the bottom edge", async ({ page }) => {
    await openSim(page);
    await upload(page, "videos/ballOil.mp4");
    await waitUntilLoaded(page);
    await page.evaluate(() => window.model.tracking.addTrackAndActivate());
    const client = await page.context().newCDPSession(page);
    const touch = async (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) => {
      const point = await videoToScreen(page, x, y);
      await client.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [point] });
      // biome-ignore lint/suspicious/noPlaywrightWaitForTimeout: scenery batches pointer events per animation frame.
      await page.waitForTimeout(50);
    };
    const { width, height } = await page.evaluate(() => window.model.playback.videoDimensionsProperty.value);

    await touch("touchStart", 200, 216);
    await touch("touchEnd");
    expect((await trackPoints(page))[0]).toEqual([]);

    // The crosshair is 64 px above the finger, so aiming at y = 200 means touching y = 264.
    await touch("touchStart", 200, 300);
    await touch("touchMove", 220, 264);
    await touch("touchEnd");
    // Below the video, and above its top edge.
    await touch("touchStart", 200, height + 20);
    await touch("touchMove", 240, height + 54);
    await touch("touchEnd");
    await touch("touchStart", 200, 60);
    await touch("touchMove", 260, 20);
    await touch("touchEnd");

    const [points] = await trackPoints(page);
    expect(points!.map((point) => point.frame)).toEqual([0, 1, 2]);
    const expected = [
      { x: 220, y: 200 },
      { x: 240, y: height - 10 },
      { x: 260, y: 0 },
    ];
    points!.forEach((point, i) => {
      expect(Math.abs(point.x - expected[i]!.x)).toBeLessThan(1.5);
      expect(Math.abs(point.y - expected[i]!.y)).toBeLessThan(1.5);
      expect(point.x).toBeLessThanOrEqual(width);
    });
  });
});

test("the keyboard aims the crosshair, records points and moves through the table", async ({ page }) => {
  const problems = await openSim(page);
  await upload(page, "videos/ballOil.mp4");
  await waitUntilLoaded(page);
  await page.evaluate(() => window.model.tracking.addTrackAndActivate());
  await page.getByRole("application").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.down("ArrowRight");
  // biome-ignore lint/suspicious/noPlaywrightWaitForTimeout: the crosshair moves for as long as the key is held.
  await page.waitForTimeout(400);
  await page.keyboard.up("ArrowRight");
  await page.keyboard.press("Space");
  const [points] = await trackPoints(page);
  expect(points!.map((point) => point.frame)).toEqual([0, 1]);
  expect(points![1]!.x).toBeGreaterThan(points![0]!.x + 20);
  expect(points![1]!.y).toBeCloseTo(points![0]!.y, 3);
  expect(await page.evaluate(() => window.model.playback.isPlayingProperty.value)).toBe(false);

  const rows = page.locator("tbody tr");
  await rows.first().focus();
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => window.model.playback.currentFrameProperty.value)).toBe(0);
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  expect(await page.evaluate(() => window.model.playback.currentFrameProperty.value)).toBe(1);
  await expect(page.locator('tbody tr[tabindex="0"]')).toHaveCount(1);
  expect(problems).toEqual([]);
});

test("a rejected recording leaves the open video's track alone, and Reset All releases the camera", async ({
  page,
}) => {
  await openSim(page);
  await upload(page, "videos/ballOil.mp4");
  await waitUntilLoaded(page);
  await page.evaluate(() => {
    window.model.tracking.addTrackAndActivate();
    for (let frame = 0; frame < 30; frame++) {
      window.model.tracking.addPointToTrack("track-A", frame, frame / 30, frame, 0);
    }
    const getSettings = MediaStreamTrack.prototype.getSettings;
    MediaStreamTrack.prototype.getSettings = function () {
      return { ...getSettings.call(this), frameRate: 15 };
    };
  });
  await page.getByRole("button", { name: "Record Webcam" }).press("Enter");
  await expect(page.getByRole("button", { name: "Start Recording" })).toBeEnabled();
  await page.getByRole("button", { name: "Start Recording" }).press("Enter");
  // biome-ignore lint/suspicious/noPlaywrightWaitForTimeout: records a real second of the fake camera.
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Stop Recording" }).press("Enter");
  await page.getByRole("button", { name: "Re-record" }).press("Enter");
  await expect(page.getByRole("button", { name: "Start Recording" })).toBeEnabled();
  const kept = await page.evaluate(() => ({
    points: window.model.tracking.tracksProperty.value[0]?.points.length,
    fps: window.model.playback.frameRateProperty.value,
    cameraOn: [...document.querySelectorAll("video")].some((v) => v.srcObject instanceof MediaStream),
  }));
  expect(kept).toEqual({ points: 30, fps: 30, cameraOn: true });

  await page.getByRole("button", { name: "Reset All" }).press("Enter");
  await expect(page.getByRole("button", { name: "Start Recording" })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll("video")].some((v) => v.srcObject instanceof MediaStream && v.srcObject.active),
    ),
  ).toBe(false);
  expect(await page.evaluate(() => window.model.playback.videoLoadedProperty.value)).toBe(false);
});
