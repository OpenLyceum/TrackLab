/**
 * TrackLabKeyboardHelpContent.ts
 *
 * Keyboard help content for TrackLab, displayed inside the keyboard shortcuts dialog.
 * Uses SceneryStack's pre-built help sections so that every row is backed by the
 * actual HotkeyData / interaction model of the underlying component — not hand-written
 * key names that could drift from the real bindings.
 *
 * Left column
 *  • TimeControlsKeyboardHelpSection  — Space to play/pause (PlayControlButton hotkey)
 *  • SliderControlsKeyboardHelpSection — Left/Right arrows on the scrubber (HSlider)
 *
 * Right column
 *  • ComboBoxKeyboardHelpSection           — Arrow keys, Enter, Escape on combo boxes
 *                                            (video source, graph axes, calibration unit)
 *  • MoveDraggableItemsKeyboardHelpSection — Arrow keys on draggable overlays
 *                                            (coordinate system, calibration, tape, angle)
 *  • BasicActionsKeyboardHelpSection       — Tab, press buttons, toggle checkboxes,
 *                                            Reset All, Escape
 *  • Digitizing                            — Arrows, Enter/Space and Delete/Backspace on
 *                                            the digitizing overlay (hand-written: the
 *                                            bindings are not HotkeyData-backed)
 */

import {
  ArrowKeyIconDisplay,
  BasicActionsKeyboardHelpSection,
  ComboBoxKeyboardHelpSection,
  KeyboardHelpIconFactory,
  KeyboardHelpSection,
  KeyboardHelpSectionRow,
  MoveDraggableItemsKeyboardHelpSection,
  SliderControlsKeyboardHelpSection,
  TextKeyNode,
  TimeControlsKeyboardHelpSection,
  TwoColumnKeyboardHelpContent,
} from "scenerystack/scenery-phet";
import { StringManager } from "../../i18n/StringManager.js";
import TrackLabNamespace from "../../TrackLabNamespace.js";

export class TrackLabKeyboardHelpContent extends TwoColumnKeyboardHelpContent {
  public constructor() {
    const shortcutStrings = StringManager.getInstance().getKeyboardShortcutsStrings();

    super(
      [
        new TimeControlsKeyboardHelpSection(),
        // Scrubber is a horizontal HSlider — only left/right arrows apply.
        new SliderControlsKeyboardHelpSection({
          arrowKeyIconDisplay: ArrowKeyIconDisplay.LEFT_RIGHT,
        }),
        // The crosshair on the digitizing overlay. Erase removes the active track's
        // point at the current frame, like the eraser button in the playback controls.
        new KeyboardHelpSection(shortcutStrings.digitizingStringProperty, [
          KeyboardHelpSectionRow.labelWithIcon(
            shortcutStrings.moveCrosshairStringProperty,
            KeyboardHelpIconFactory.arrowOrWasdKeysRowIcon(),
          ),
          KeyboardHelpSectionRow.labelWithIcon(
            shortcutStrings.moveCrosshairFineStringProperty,
            KeyboardHelpIconFactory.shiftPlusIcon(KeyboardHelpIconFactory.arrowOrWasdKeysRowIcon()),
          ),
          KeyboardHelpSectionRow.labelWithIcon(
            shortcutStrings.recordPointStringProperty,
            KeyboardHelpIconFactory.spaceOrEnter(),
          ),
          KeyboardHelpSectionRow.labelWithIconList(shortcutStrings.erasePointStringProperty, [
            TextKeyNode.delete(),
            TextKeyNode.backspace(),
          ]),
        ]),
      ],
      [
        // Video source, graph X/Y axis, and calibration unit selectors.
        new ComboBoxKeyboardHelpSection(),
        // Coordinate system, calibration tool, measuring tape, angle tool are all
        // draggable via RichDragListener (arrow keys + Shift for smaller steps).
        new MoveDraggableItemsKeyboardHelpSection(),
        // Covers Tab/Shift-Tab navigation, Space/Enter to press buttons,
        // Space to toggle checkboxes, Reset All hotkey, and Escape.
        new BasicActionsKeyboardHelpSection({ withCheckboxContent: true }),
      ],
    );
  }
}

TrackLabNamespace.register("TrackLabKeyboardHelpContent", TrackLabKeyboardHelpContent);
