# TrackLab — Model

See the [implementation notes](implementation-notes.md) for video timing, tracking and export.

## Overview

TrackLab measures motion from a sample video, local file or webcam recording.
Set the axes and a known length, then mark a point manually or select a
region for automatic tracking. Compare up to four tracks on the graph.
The graph can show position, velocity, speed, acceleration components and
acceleration magnitude. The CSV contains **frame, time and x and y positions**
for each track. Missing positions leave empty cells.

## Calibration and units

The calibration segment initially represents 1 m over 200 video-view pixels.
The distance setting spans 0.001–100,000 in mm, cm, m, km, in or ft.
Changing the unit label alone leaves the numeric scale unchanged. To change
1 m to centimetres, enter 100 and select cm.

For a segment of length p pixels representing distance d, let s = p/d.
The image location of a point (x, y) is

**pixel** = **origin** + R(θ) (sx, −sy),

where R rotates in image coordinates. With unrotated axes, positive y is
upward. Digitizing applies the inverse mapping. Moving the origin, rotating
the axes or changing the scale recalculates coordinates while leaving marks
on the same image features.

## Which observation belongs to a frame?

Time t is stored in seconds and is always the presentation time of a frame.
WebM and MP4 files list these times, so TrackLab reads them from uploads and
carries them for the WebM samples. The frame index is then the position in that
list. When a file does not list its frames, the index is the nearest integer to
t times the frame rate, which starts at 30 frames/s and can be set from 1 to 240.
A changed rate renumbers points without changing their timestamps.
If two points then share an index on one track, only the first survives.

Marking a frame again manually replaces the observation. Automatic tracking
preserves an existing observation. It records the center of the selected region,
then steps through every later frame. The tracker compares a selected patch
with nearby image regions and uses the center of the best accepted match.
A rejected match can leave a gap. The most recently deleted point can be
restored.

## Estimating velocity and acceleration

For each component, fit a quadratic through three successive observations
and differentiate it at the sample time. Interior points use one neighbor
on each side. The endpoints use the first or last three observations.
For equal time spacing h the interior result reduces to

vₓ(i) = [x(i + 1) − x(i − 1)]/(2h).

Repeat the procedure on velocity to obtain acceleration. Units are the
calibration unit per second and per second squared. Unevenly spaced marks
use the actual time intervals, so skipping a frame need not leave a blank
derivative. Non-increasing times invalidate the affected window.

With just one point, derivatives are unavailable. Two distinct times give
the same secant velocity at both points and therefore zero estimated
acceleration. Those two observations alone cannot establish uniform motion.

## Simplifications and assumptions

A single scale assumes planar motion without appreciable perspective
or lens distortion. Camera motion, blur and changes in the object's
appearance can displace the tracked center. Differentiation magnifies
position noise, especially in acceleration. The four WebM samples have a
variable rate: their frames are 31 to 49 ms apart, and points carry those
times. Webcam recordings are treated as evenly spaced at the rate chosen in
the recording panel, although the camera may not be perfectly regular.

## References

- The [sample clips](../videos/) are distributed with TrackLab. Their configured
  timing comes from the [video menu](../src/track-lab/view/VideoSourceControlNode.ts).
  Calibration comes from the user's measurement in the chosen clip.
- OpenCV [template matching](https://docs.opencv.org/4.x/de/da9/tutorial_template_matching.html)
  supplies the normalized correlation calculation.
