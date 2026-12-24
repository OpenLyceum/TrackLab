import { BooleanProperty } from "scenerystack/axon";
import { Vector2 } from "scenerystack/dot";
import type { DragListener, SceneryEvent } from "scenerystack/scenery";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TRACKS } from "../../../src/TrackLabConstants.js";
import { TrackLabModel } from "../../../src/track-lab/model/TrackLabModel.js";
import { AutoTrackerNode } from "../../../src/track-lab/view/AutoTrackerNode.js";

const LAST_FRAME = 9;

describe("AutoTrackerNode", () => {
  let model: TrackLabModel;
  let shown: BooleanProperty;
  let node: AutoTrackerNode;
  /** Runs before each match resolves, with the frame being matched. */
  let onMatch: (frame: number) => void;

  /** Drag the selection box from (10, 20) to (30, 60) through the node's own listener. */
  function selectRegion(): void {
    const hitArea = node.children[0]!;
    const listener = hitArea.inputListeners.find((l) => l.constructor.name === "DragListener") as DragListener;
    const options = listener as unknown as Record<"_start" | "_end", (event: SceneryEvent) => void>;
    const at = (x: number, y: number) =>
      ({ pointer: { point: node.localToGlobalPoint(new Vector2(x, y)) } }) as unknown as SceneryEvent;
    options._start(at(10, 20));
    options._end(at(30, 60));
  }

  const frames = (track: number): number[] => model.tracking.tracksProperty.value[track]!.points.map((p) => p.frame);
  const runEnds = () => vi.waitFor(() => expect(vi.mocked(model.tracking.resetTracker)).toHaveBeenCalledTimes(2));

  beforeEach(() => {
    model = new TrackLabModel();
    model.playback.updateDuration((LAST_FRAME + 1) / 30);
    shown = new BooleanProperty(true);
    onMatch = () => undefined;
    vi.spyOn(model.tracking, "initTracker").mockResolvedValue(true);
    vi.spyOn(model.tracking, "trackFrame").mockImplementation(() => {
      const frame = model.playback.currentFrameProperty.value;
      onMatch(frame);
      return Promise.resolve({ x: 100 + frame, y: 50 });
    });
    node = new AutoTrackerNode(document.createElement("video"), shown, {
      tracking: model.tracking,
      playback: model.playback,
      modelViewTransformProperty: model.overlayTools.modelViewTransformProperty,
      waitForFrame: () => Promise.resolve(),
    });
    vi.spyOn(model.tracking, "resetTracker");
  });

  afterEach(() => {
    node.dispose();
    shown.dispose();
  });

  it("records the selection centre, then one point per frame to the last picture", async () => {
    model.playback.seekToFrame(2);
    selectRegion();
    await runEnds();
    expect(frames(0)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    const toPixels = (index: number) => {
      const { x, y } = model.tracking.tracksProperty.value[0]!.points[index]!;
      return model.overlayTools.modelViewTransformProperty.value.transformPosition2(new Vector2(x, y));
    };
    expect(toPixels(0).x).toBeCloseTo(20);
    expect(toPixels(0).y).toBeCloseTo(40);
    expect(toPixels(1).x).toBeCloseTo(103);
  });

  it("continues the active track", async () => {
    model.tracking.addTrackAndActivate();
    selectRegion();
    await runEnds();
    expect(model.tracking.tracksProperty.value).toHaveLength(1);
    expect(frames(0)).toHaveLength(LAST_FRAME + 1);
  });

  it.each([
    ["plays", () => model.playback.isPlayingProperty.set(true)],
    ["seeks", () => model.playback.seekToFrame(0)],
    ["removes the track", () => model.tracking.removeTrack("track-A")],
  ])("stops without recording when the user %s during a match", async (_name, interrupt) => {
    model.tracking.addTrackAndActivate();
    model.tracking.addTrack();
    onMatch = (frame) => {
      if (frame === 4) {
        interrupt();
      }
    };
    selectRegion();
    await runEnds();
    const recorded = model.tracking.tracksProperty.value.flatMap((track) => track.points.map((p) => p.frame));
    expect(recorded.every((frame) => frame < 4)).toBe(true);
  });

  it("adds nothing and explains why when no track is active and the limit is reached", () => {
    for (let i = 0; i < MAX_TRACKS; i++) {
      model.tracking.addTrack();
    }
    selectRegion();
    expect(model.tracking.activeTrackIdProperty.value).toBeNull();
    expect(model.tracking.initTracker).not.toHaveBeenCalled();
    expect((node as unknown as { errorText: { visible: boolean } }).errorText.visible).toBe(true);
  });
});
