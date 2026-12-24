/**
 * frameTimes.ts
 *
 * Reads the presentation time of every video frame from a WebM or MP4/MOV file.
 *
 * The HTML video element reports neither a frame rate nor frame times, and
 * counting frames during playback misses the ones the browser never presents.
 * The container's index holds the real times, so read them from there.
 */

import TrackLabNamespace from "../../TrackLabNamespace.js";

// ── WebM (EBML) element IDs ──────────────────────────────────────────────────
const EBML_MAGIC = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMESTAMP_SCALE = 0x2ad7b1;
const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;
const ID_CLUSTER = 0x1f43b675;
const ID_CLUSTER_TIMESTAMP = 0xe7;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_SIMPLE_BLOCK = 0xa3;

/** Elements whose children are read in place; every other element is skipped whole. */
const EBML_CONTAINERS: ReadonlySet<number> = new Set([
  ID_SEGMENT,
  ID_INFO,
  ID_TRACKS,
  ID_TRACK_ENTRY,
  ID_CLUSTER,
  ID_BLOCK_GROUP,
]);

const VIDEO_TRACK_TYPE = 1;
const INVISIBLE_FRAME_FLAG = 0x08;
const DEFAULT_TIMESTAMP_SCALE_NS = 1_000_000;
const NS_PER_SECOND = 1e9;

// ── Limits ───────────────────────────────────────────────────────────────────
// WebM has no compact index, so the whole file is read; larger files fall back
// to a nominal frame rate rather than exhausting memory.
const MAX_WEBM_BYTES = 512 * 1024 * 1024;
const MAX_MOOV_BYTES = 64 * 1024 * 1024;
const TIME_EPSILON = 1e-6; // s, tolerance for comparing timestamps

/** Sort ascending, drop duplicates, and reject lists too short to define a rate. */
function normalizeTimes(times: number[]): number[] | null {
  const sorted = times.toSorted((a, b) => a - b);
  const result = sorted.filter((t, i) => i === 0 || t - (sorted[i - 1] ?? 0) > TIME_EPSILON);
  return result.length >= 2 && result.every((t) => Number.isFinite(t) && t >= 0) ? result : null;
}

/** Average frame rate of a list of frame times. */
export function averageFrameRate(times: readonly number[]): number {
  return (times.length - 1) / ((times.at(-1) ?? 0) - (times[0] ?? 0));
}

// ── WebM ─────────────────────────────────────────────────────────────────────

/** Decode an EBML variable-length integer; `keepMarker` is used for element IDs. */
function readVint(view: DataView, offset: number, keepMarker: boolean): { value: number; length: number } {
  const first = view.getUint8(offset);
  const length = Math.clz32(first) - 23;
  if (length > 8) {
    throw new Error("Invalid EBML integer");
  }
  // Arithmetic, not bitwise: sizes can exceed 32 bits.
  let value = keepMarker ? first : first - 2 ** (8 - length);
  let allOnes = first % 2 ** (8 - length) === 2 ** (8 - length) - 1;
  for (let i = 1; i < length; i++) {
    const byte = view.getUint8(offset + i);
    value = value * 256 + byte;
    allOnes &&= byte === 0xff;
  }
  // All value bits set means "unknown size" (live recordings from MediaRecorder).
  return { value: !keepMarker && allOnes ? Number.POSITIVE_INFINITY : value, length };
}

function readUint(view: DataView, offset: number, length: number): number {
  let value = 0;
  for (let i = 0; i < length; i++) {
    value = value * 256 + view.getUint8(offset + i);
  }
  return value;
}

function parseWebm(view: DataView): number[] | null {
  let scale = DEFAULT_TIMESTAMP_SCALE_NS;
  let trackNumber = -1;
  let videoTrack = -1;
  let clusterTimestamp = 0;
  const ticks: number[] = [];

  let offset = 0;
  while (offset < view.byteLength) {
    const id = readVint(view, offset, true);
    const size = readVint(view, offset + id.length, false);
    const start = offset + id.length + size.length;
    if (EBML_CONTAINERS.has(id.value)) {
      offset = start;
      continue;
    }
    if (start + size.value > view.byteLength) {
      break; // truncated final element
    }
    switch (id.value) {
      case ID_TIMESTAMP_SCALE:
        scale = readUint(view, start, size.value);
        break;
      case ID_TRACK_NUMBER:
        trackNumber = readUint(view, start, size.value);
        break;
      case ID_TRACK_TYPE:
        // TrackNumber precedes TrackType in every common muxer.
        if (videoTrack < 0 && readUint(view, start, size.value) === VIDEO_TRACK_TYPE) {
          videoTrack = trackNumber;
        }
        break;
      case ID_CLUSTER_TIMESTAMP:
        clusterTimestamp = readUint(view, start, size.value);
        break;
      case ID_BLOCK:
      case ID_SIMPLE_BLOCK: {
        const track = readVint(view, start, false);
        const relative = view.getInt16(start + track.length);
        const flags = view.getUint8(start + track.length + 2);
        if (track.value === videoTrack && !(flags & INVISIBLE_FRAME_FLAG)) {
          ticks.push(clusterTimestamp + relative);
        }
        break;
      }
      default:
        break;
    }
    offset = start + size.value;
  }
  return normalizeTimes(ticks.map((tick) => (tick * scale) / NS_PER_SECOND));
}

// ── MP4 / MOV ────────────────────────────────────────────────────────────────

/** Type and payload of every direct child box of `view`. */
function childBoxes(view: DataView): { type: string; body: DataView }[] {
  const boxes: { type: string; body: DataView }[] = [];
  let offset = 0;
  while (offset + 8 <= view.byteLength) {
    const size = view.getUint32(offset) || view.byteLength - offset;
    if (size < 8 || offset + size > view.byteLength) {
      break;
    }
    boxes.push({
      type: boxType(view, offset + 4),
      body: new DataView(view.buffer, view.byteOffset + offset + 8, size - 8),
    });
    offset += size;
  }
  return boxes;
}

function boxType(view: DataView, offset: number): string {
  return String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(offset + i)));
}

function findBox(view: DataView | undefined, ...path: string[]): DataView | undefined {
  let current = view;
  for (const type of path) {
    current = current && childBoxes(current).find((box) => box.type === type)?.body;
  }
  return current;
}

/** Timescale of an mvhd or mdhd box (version 1 uses 64-bit dates). */
function readTimescale(view: DataView): number {
  return view.getUint32(view.getUint8(0) === 1 ? 20 : 12);
}

/**
 * The part of the track that is presented: composition times from `mediaStart`
 * for `duration` seconds, shifted by `delay`. Null when the file has several edits.
 */
function readEdit(
  elst: DataView | undefined,
  movieTimescale: number,
  mediaTimescale: number,
): { delay: number; mediaStart: number; duration: number } | null {
  let delay = 0;
  let edit: { mediaStart: number; duration: number } | null = null;
  const isLong = elst?.getUint8(0) === 1;
  for (let i = 0; elst && i < elst.getUint32(4); i++) {
    const offset = 8 + i * (isLong ? 20 : 12);
    const duration = (isLong ? Number(elst.getBigUint64(offset)) : elst.getUint32(offset)) / movieTimescale;
    const mediaTime = isLong ? Number(elst.getBigInt64(offset + 8)) : elst.getInt32(offset + 4);
    if (mediaTime < 0) {
      delay += duration;
    } else if (edit) {
      return null;
    } else {
      edit = { mediaStart: mediaTime / mediaTimescale, duration: duration || Number.POSITIVE_INFINITY };
    }
  }
  return { delay, ...(edit ?? { mediaStart: 0, duration: Number.POSITIVE_INFINITY }) };
}

/** Composition time of every sample, in media timescale units. */
function readCompositionTimes(stts: DataView, ctts: DataView | undefined): number[] {
  const times: number[] = [];
  let decodeTime = 0;
  for (let i = 0; i < stts.getUint32(4); i++) {
    const count = stts.getUint32(8 + i * 8);
    const delta = stts.getUint32(12 + i * 8);
    for (let j = 0; j < count; j++) {
      times.push(decodeTime);
      decodeTime += delta;
    }
  }
  let sample = 0;
  for (let i = 0; ctts && i < ctts.getUint32(4); i++) {
    const count = ctts.getUint32(8 + i * 8);
    const shift = ctts.getInt32(12 + i * 8);
    for (let j = 0; j < count && sample < times.length; j++, sample++) {
      times[sample] = (times[sample] ?? 0) + shift;
    }
  }
  return times;
}

function parseMoov(moov: DataView): number[] | null {
  const mvhd = findBox(moov, "mvhd");
  const trak = childBoxes(moov).find((box) => {
    const hdlr = box.type === "trak" ? findBox(box.body, "mdia", "hdlr") : undefined;
    return hdlr !== undefined && boxType(hdlr, 8) === "vide";
  })?.body;
  const mdhd = findBox(trak, "mdia", "mdhd");
  const stbl = findBox(trak, "mdia", "minf", "stbl");
  const stts = findBox(stbl, "stts");
  if (!(mvhd && mdhd && stts)) {
    return null;
  }
  const timescale = readTimescale(mdhd);
  const edit = readEdit(findBox(trak, "edts", "elst"), readTimescale(mvhd), timescale);
  if (!edit) {
    return null;
  }
  const times = readCompositionTimes(stts, findBox(stbl, "ctts"))
    .map((t) => t / timescale - edit.mediaStart)
    .filter((t) => t > -TIME_EPSILON && t < edit.duration - TIME_EPSILON)
    .map((t) => Math.max(0, t) + edit.delay);
  return normalizeTimes(times);
}

/** Locate the moov box from the top-level box headers, without reading the media data. */
async function readMoov(file: Blob): Promise<DataView | null> {
  let offset = 0;
  while (offset + 8 <= file.size) {
    const header = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    const size32 = header.getUint32(0);
    const size = size32 === 1 ? Number(header.getBigUint64(8)) : size32 || file.size - offset;
    const headerSize = size32 === 1 ? 16 : 8;
    if (size < headerSize) {
      return null;
    }
    if (boxType(header, 4) === "moov") {
      return size > MAX_MOOV_BYTES
        ? null
        : new DataView(await file.slice(offset + headerSize, offset + size).arrayBuffer());
    }
    offset += size;
  }
  return null;
}

// ── Entry point ──────────────────────────────────────────────────────────────

/**
 * Presentation time (seconds) of each frame of `file`, in ascending order, or
 * null when the container is not recognised or does not list its frames (for
 * example a fragmented MP4). Callers then fall back to a nominal frame rate.
 */
export async function readFrameTimes(file: Blob): Promise<readonly number[] | null> {
  try {
    const magic = new DataView(await file.slice(0, 4).arrayBuffer()).getUint32(0);
    if (magic === EBML_MAGIC) {
      return file.size > MAX_WEBM_BYTES ? null : parseWebm(new DataView(await file.arrayBuffer()));
    }
    const moov = await readMoov(file);
    return moov && parseMoov(moov);
  } catch {
    return null; // not a readable container
  }
}

TrackLabNamespace.register("readFrameTimes", readFrameTimes);
