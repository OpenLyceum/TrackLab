/**
 * Handles pan interactions for the configurable graph:
 * - Mouse/touch drag on the chart area to pan both axes simultaneously
 * - Programmatic pan() (used by toolbar buttons and keyboard shortcuts)
 */

import type { ChartRectangle, ChartTransform } from "scenerystack/bamboo";
import { Range, type Vector2 } from "scenerystack/dot";
import { RichDragListener } from "scenerystack/scenery";
import { GRAPH_PAN_SHIFT_DRAG_SPEED, OVERLAY_DRAG_SPEED } from "../../../TrackLabConstants.js";
import TrackLabNamespace from "../../../TrackLabNamespace.js";
import type { GraphDataManager } from "./GraphDataManager.js";
import type { ChartConfig } from "./GraphTypes.js";

export class PanGestureHandler {
  private readonly dragListeners: RichDragListener[] = [];
  private readonly chartTransform: ChartTransform;
  private readonly chartRectangle: ChartRectangle;
  private readonly dataManager: GraphDataManager;

  public constructor(chartConfig: ChartConfig) {
    this.chartTransform = chartConfig.chartTransform;
    this.chartRectangle = chartConfig.chartRectangle;
    this.dataManager = chartConfig.dataManager;
  }

  /**
   * Attach the drag-to-pan listener to the chart rectangle.
   * Must be called once after construction.
   */
  public initialize(): void {
    this.setupDragPan();
    this.chartRectangle.cursor = "move";
  }

  // ── Public programmatic API ────────────────────────────────────────────────

  /**
   * Pan the chart by 10% of the current range in the given direction.
   */
  public pan(direction: "left" | "right" | "up" | "down"): void {
    const currentXRange = this.chartTransform.modelXRange;
    const currentYRange = this.chartTransform.modelYRange;

    const xDelta = currentXRange.getLength() * 0.1;
    const yDelta = currentYRange.getLength() * 0.1;

    let newXRange = currentXRange;
    let newYRange = currentYRange;

    switch (direction) {
      case "left":
        newXRange = new Range(currentXRange.min - xDelta, currentXRange.max - xDelta);
        break;
      case "right":
        newXRange = new Range(currentXRange.min + xDelta, currentXRange.max + xDelta);
        break;
      case "up":
        newYRange = new Range(currentYRange.min + yDelta, currentYRange.max + yDelta);
        break;
      case "down":
        newYRange = new Range(currentYRange.min - yDelta, currentYRange.max - yDelta);
        break;
    }

    this.dataManager.setRange(newXRange, newYRange);
  }

  // ── Private setup helpers ──────────────────────────────────────────────────

  private setupDragPan(): void {
    let dragStartModelPoint: Vector2 | null = null;
    let dragStartXRange: Range | null = null;
    let dragStartYRange: Range | null = null;

    // Keyboard pan (complements toolbar/programmatic pan()).
    this.chartRectangle.focusable = true;
    this.chartRectangle.tagName = "div";
    this.chartRectangle.addInputListener(
      this.trackDragListener(
        new RichDragListener({
          dragListenerOptions: {
            start: (event) => {
              const viewPoint = this.chartRectangle.globalToLocalPoint(event.pointer.point);
              dragStartModelPoint = this.chartTransform.viewToModelPosition(viewPoint);
              dragStartXRange = this.chartTransform.modelXRange.copy();
              dragStartYRange = this.chartTransform.modelYRange.copy();
            },
            drag: (event) => {
              if (!(dragStartModelPoint && dragStartXRange && dragStartYRange)) {
                return;
              }

              const viewPoint = this.chartRectangle.globalToLocalPoint(event.pointer.point);
              const currentModelPoint = this.chartTransform.viewToModelPosition(viewPoint);

              const deltaX = dragStartModelPoint.x - currentModelPoint.x;
              const deltaY = dragStartModelPoint.y - currentModelPoint.y;

              const newXRange = new Range(dragStartXRange.min + deltaX, dragStartXRange.max + deltaX);
              const newYRange = new Range(dragStartYRange.min + deltaY, dragStartYRange.max + deltaY);

              this.dataManager.setRange(newXRange, newYRange);
            },
            end: () => {
              dragStartModelPoint = null;
              dragStartXRange = null;
              dragStartYRange = null;
            },
          },
          keyboardDragListenerOptions: {
            dragSpeed: OVERLAY_DRAG_SPEED,
            shiftDragSpeed: GRAPH_PAN_SHIFT_DRAG_SPEED,
            drag: (_event, listener) => {
              const xRange = this.chartTransform.modelXRange;
              const yRange = this.chartTransform.modelYRange;
              const bounds = this.chartRectangle.localBounds;
              const viewW = Math.max(1, bounds.width);
              const viewH = Math.max(1, bounds.height);
              const deltaX = (-listener.modelDelta.x * xRange.getLength()) / viewW;
              const deltaY = (listener.modelDelta.y * yRange.getLength()) / viewH;
              this.dataManager.setRange(
                new Range(xRange.min + deltaX, xRange.max + deltaX),
                new Range(yRange.min + deltaY, yRange.max + deltaY),
              );
            },
          },
        }),
      ),
    );
  }
  /** Remember a drag listener so dispose() can release it; Node.dispose() does not. */
  private trackDragListener(listener: RichDragListener): RichDragListener {
    this.dragListeners.push(listener);
    return listener;
  }

  /**
   * Dispose the drag listeners this handler attached. RichDragListener links to
   * the global keyboard-drag key-string properties, so an undisposed listener
   * keeps its closures, and through them the graph, reachable.
   */
  public dispose(): void {
    for (const listener of this.dragListeners) {
      listener.dispose();
    }
    this.dragListeners.length = 0;
  }
}

TrackLabNamespace.register("PanGestureHandler", PanGestureHandler);
