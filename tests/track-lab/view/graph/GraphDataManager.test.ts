import { ChartTransform, GridLineSet, TickLabelSet, TickMarkSet } from "scenerystack/bamboo";
import { Range } from "scenerystack/dot";
import { Orientation } from "scenerystack/phet-core";
import { describe, expect, it, vi } from "vitest";
import { GraphDataManager } from "../../../../src/track-lab/view/graph/GraphDataManager.js";

/** True for values of the form (1|2|5) x 10^k, the "nice number" sequence. */
function isNiceNumber(value: number): boolean {
  const decade = 10 ** Math.floor(Math.log10(value));
  const mantissa = value / decade;
  return [1, 2, 5, 10].some((nice) => Math.abs(mantissa - nice) < 1e-9);
}

describe("GraphDataManager.calculateTickSpacing", () => {
  it("falls back to 1 for degenerate ranges", () => {
    expect(GraphDataManager.calculateTickSpacing(0)).toBe(1);
    expect(GraphDataManager.calculateTickSpacing(-5)).toBe(1);
    expect(GraphDataManager.calculateTickSpacing(Number.NaN)).toBe(1);
    expect(GraphDataManager.calculateTickSpacing(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("returns round numbers at the default tick target", () => {
    for (const range of [1, 3, 7, 10, 47, 100, 250, 1000, 0.05]) {
      expect(isNiceNumber(GraphDataManager.calculateTickSpacing(range))).toBe(true);
    }
  });

  it("returns round numbers at the scrubber's 15-tick target", () => {
    // Regression: the old rangeLength / 20 floor could override the nice value
    // here and hand back arbitrary spacing like 15.35.
    for (const totalFrames of [21, 33, 44, 52, 62, 176, 191, 249, 307, 328, 1000]) {
      const spacing = GraphDataManager.calculateTickSpacing(totalFrames, 15);
      expect(isNiceNumber(spacing)).toBe(true);
    }
  });

  it("never produces more than 20 ticks", () => {
    for (const targetTicks of [5, 10, 15, 20]) {
      for (const range of [1, 17, 33, 99, 250, 1234]) {
        const spacing = GraphDataManager.calculateTickSpacing(range, targetTicks);
        expect(range / spacing).toBeLessThanOrEqual(20 + 1e-9);
      }
    }
  });

  it("stays near the requested tick count", () => {
    const spacing = GraphDataManager.calculateTickSpacing(100, 5);
    expect(100 / spacing).toBeGreaterThanOrEqual(2);
    expect(100 / spacing).toBeLessThanOrEqual(10);
  });
});

it("bounds tick counts during deep zoom, mixed-axis changes and reset", () => {
  const full = new Range(-10, 10);
  const zoom = new Range(0, 1e-6);
  const transform = new ChartTransform({ modelXRange: full, modelYRange: full });
  // Observe every intermediate redraw without actually allocating millions of labels on regression.
  const counts: number[] = [];
  vi.spyOn(transform, "forEachSpacing").mockImplementation((axis, spacing) => {
    const range = axis === Orientation.HORIZONTAL ? transform.modelXRange : transform.modelYRange;
    counts.push(range.getLength() / spacing);
  });
  const manager = new GraphDataManager(transform, null, 10, {
    verticalGridLineSet: new GridLineSet(transform, Orientation.VERTICAL, 5),
    horizontalGridLineSet: new GridLineSet(transform, Orientation.HORIZONTAL, 5),
    xTickMarkSet: new TickMarkSet(transform, Orientation.HORIZONTAL, 5),
    yTickMarkSet: new TickMarkSet(transform, Orientation.VERTICAL, 5),
    xTickLabelSet: new TickLabelSet(transform, Orientation.HORIZONTAL, 5),
    yTickLabelSet: new TickLabelSet(transform, Orientation.VERTICAL, 5),
  });
  manager.setRange(zoom, full);
  manager.setRange(full, zoom);
  manager.setRange(zoom, zoom);
  manager.clearData();
  expect(counts.length).toBeGreaterThan(0);
  expect(Math.max(...counts)).toBeLessThanOrEqual(20);
  expect(transform.modelXRange).toEqual(full);
  expect(transform.modelYRange).toEqual(full);
});
