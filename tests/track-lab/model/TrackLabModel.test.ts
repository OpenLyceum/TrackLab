import { Vector2 } from "scenerystack/dot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TRACKS } from "../../../src/TrackLabConstants.js";
import { TrackLabModel } from "../../../src/track-lab/model/TrackLabModel.js";
import { extractVideoFileMetadata } from "../../../src/webcam.js";

vi.mock("../../../src/webcam.js", { spy: true });

describe("TrackLabModel", () => {
  let model: TrackLabModel;

  beforeEach(() => {
    model = new TrackLabModel();
    model.playback.updateDuration(10);
  });

  it("stamps a point with its frame's own time and stops playback", () => {
    model.tracking.addTrackAndActivate();
    model.playback.isPlayingProperty.value = true;
    model.playback.currentTimeProperty.value = 1.012; // between frames 30 and 31
    model.recordTrackPoint("track-A", new Vector2(10, 10));
    expect(model.playback.isPlayingProperty.value).toBe(false);
    expect(model.tracking.tracksProperty.value[0]!.points[0]).toMatchObject({ frame: 30, time: 1 });
  });

  it("forgets the previous video as soon as another source is activated", () => {
    model.playback.seekToFrame(60);
    const upload = model.sources.addUploadedVideo(new Blob([]), "clip.mp4", 3, 30, [0, 0.03, 0.07]);
    model.activateUpload(upload);
    expect(model.playback.videoLoadedProperty.value).toBe(false);
    expect(model.playback.currentTimeProperty.value).toBe(0);
    model.playback.updateDuration(0.1);
    expect(model.playback.lastFrame).toBe(2);

    model.activateRecording(model.sources.addWebcamRecording(new Blob([]), 2, 15));
    expect(model.playback.frameTimesProperty.value).toBeNull();
    model.playback.updateDuration(2);
    expect(model.playback.lastFrame).toBe(29);
  });

  it("drops an upload that finishes after a reset", async () => {
    const metadata = Promise.withResolvers<Awaited<ReturnType<typeof extractVideoFileMetadata>>>();
    vi.mocked(extractVideoFileMetadata).mockReturnValue(metadata.promise);
    const pending = model.sources.addUploadedVideoFromFile(new File([], "clip.mp4"));
    model.reset();
    metadata.resolve({ duration: 1, fps: 30, frameTimes: null });
    expect(await pending).toBeNull();
    expect(model.sources.uploadedVideosProperty.value).toEqual([]);
  });

  it("addTrackAndActivate leaves the active track alone at the track limit", () => {
    for (let i = 0; i < MAX_TRACKS; i++) {
      expect(model.tracking.addTrackAndActivate()).toBe(true);
    }
    model.tracking.activeTrackIdProperty.value = null;
    expect(model.tracking.addTrackAndActivate()).toBe(false);
    expect(model.tracking.activeTrackIdProperty.value).toBeNull();
    expect(model.tracking.tracksProperty.value).toHaveLength(MAX_TRACKS);
  });
});
