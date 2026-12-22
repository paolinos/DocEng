import {
  createDropRouter,
  dropPointCandidates,
  resolveDropZone,
} from "../lib/drops";
import type { DropBounds, DropPoint, NativeDropPayload } from "../lib/drops";

/**
 * Golden payload fixtures per platform/webview-runtime combination. Each
 * scenario encodes how a real Tauri/wry build reports the position in
 * `tauri://drag-*` events relative to the page's CSS pixels:
 *
 *  - macOS (wry <= 0.58.2): logical points, y shifted by the title-bar
 *    inset (tauri#10744, wry#1995).
 *  - macOS fixed (post wry#1995): logical points, no offset.
 *  - hypothetical physical payloads: points x DPR (what the Tauri docs
 *    promise; older/newer runtimes may match this).
 *  - Windows WebView2 at display scaling: physical px from ScreenToClient.
 *  - Web Inspector docked on macOS: garbage y (negative) on drop while the
 *    hover stream resolved fine.
 *
 * When a Tauri upgrade changes the reported coordinate space beyond what
 * `resolveDropZone` tolerates, the failing scenario points straight at the
 * platform instead of users discovering silent drops.
 */

// Window layout in CSS pixels: 1200x800, menu bar 0-40, sidebar 0-360,
// resize handle 360-368, editor 368-1200, status bar 780-800.
const BOUNDS: DropBounds = {
  sidebarLeft: 0,
  sidebarRight: 360,
  editorLeft: 368,
  editorRight: 1200,
  bodyTop: 40,
  bodyBottom: 780,
};

const WINDOW = { width: 1200, height: 800 };

/** Mimics `document.elementFromPoint` for the CSS layout above. */
function probeCssPoint(point: DropPoint): { closest(selector: string): unknown } | null {
  const { x, y } = point;
  if (x < 0 || y < 0 || x > WINDOW.width || y > WINDOW.height) return null;

  const matched: string[] = [];
  if (y >= BOUNDS.bodyTop && y <= BOUNDS.bodyBottom) {
    if (x <= BOUNDS.sidebarRight) matched.push(".sidebar");
    else if (x >= BOUNDS.editorLeft) matched.push(".editor");
  }
  // Outside both panels (menu bar, status bar, resize handle) an element
  // still exists, but it belongs to no panel.
  return { closest: (selector: string) => (matched.includes(selector) ? {} : null) };
}

interface FixtureCase {
  label: string;
  /** Where the user actually points, in CSS pixels. */
  cursor: DropPoint;
  expected: "sidebar" | "editor" | "ignored";
}

/**
 * Runs a full enter -> over -> drop drag per case, feeding the router the
 * payload positions a platform produces for that cursor location.
 */
function runDragFixture(options: {
  devicePixelRatio: number;
  /** Maps the CSS cursor position to the position in the event payload. */
  payloadAt: (cursor: DropPoint, phase: "hover" | "drop") => DropPoint;
  cases: FixtureCase[];
}) {
  const zoneAt = (position: DropPoint) =>
    resolveDropZone(
      dropPointCandidates(position, options.devicePixelRatio),
      probeCssPoint,
      BOUNDS,
    );

  return options.cases.map((testCase) => {
    const added: string[][] = [];
    const opened: string[][] = [];
    const router = createDropRouter({
      zoneAt,
      setDropZone: () => {},
      addDroppedPaths: (paths) => added.push(paths),
      openDroppedFiles: (paths) => opened.push(paths),
    });

    const paths = ["dropped.md"];
    const events: NativeDropPayload[] = [
      { type: "enter", position: options.payloadAt(testCase.cursor, "hover"), paths },
      { type: "over", position: options.payloadAt(testCase.cursor, "hover") },
      { type: "drop", position: options.payloadAt(testCase.cursor, "drop"), paths },
    ];
    for (const event of events) router(event);

    const routed =
      added.length > 0 ? "sidebar" : opened.length > 0 ? "editor" : "ignored";
    return { label: testCase.label, routed, expected: testCase.expected };
  });
}

const inPanel = (x: number, y: number) => ({ x, y });

describe("drop payload fixtures: macOS Retina, wry <= 0.58.2 (logical points, +32 title-bar inset)", () => {
  const results = runDragFixture({
    devicePixelRatio: 2,
    payloadAt: (cursor) => inPanel(cursor.x, cursor.y + 32),
    cases: [
      { label: "mid sidebar", cursor: inPanel(150, 450), expected: "sidebar" },
      { label: "sidebar below menu bar", cursor: inPanel(150, 60), expected: "sidebar" },
      { label: "sidebar near status bar", cursor: inPanel(150, 760), expected: "sidebar" },
      { label: "editor body", cursor: inPanel(750, 500), expected: "editor" },
      { label: "tab strip", cursor: inPanel(700, 55), expected: "editor" },
      { label: "editor far right edge", cursor: inPanel(1195, 400), expected: "editor" },
    ],
  });

  it.each(results.map((r) => [r.label, r.routed, r.expected]))(
    "%s routes to the expected panel",
    (_label, routed, expected) => {
      expect(routed).toBe(expected);
    },
  );
});

describe("drop payload fixtures: macOS with fixed wry (positions equal client px)", () => {
  const results = runDragFixture({
    devicePixelRatio: 2,
    payloadAt: (cursor) => inPanel(cursor.x, cursor.y),
    cases: [
      { label: "sidebar", cursor: inPanel(150, 450), expected: "sidebar" },
      { label: "editor", cursor: inPanel(750, 500), expected: "editor" },
      { label: "top of editor", cursor: inPanel(400, 42), expected: "editor" },
    ],
  });

  it.each(results.map((r) => [r.label, r.routed, r.expected]))(
    "%s routes to the expected panel",
    (_label, routed, expected) => {
      expect(routed).toBe(expected);
    },
  );
});

describe("drop payload fixtures: physical payloads (documented Tauri semantics)", () => {
  const results = runDragFixture({
    devicePixelRatio: 2,
    payloadAt: (cursor) => inPanel(cursor.x * 2, cursor.y * 2),
    cases: [
      { label: "deep sidebar (raw hit is same panel)", cursor: inPanel(200, 700), expected: "sidebar" },
      { label: "far editor (raw overshoots viewport)", cursor: inPanel(1100, 700), expected: "editor" },
      { label: "mid editor", cursor: inPanel(750, 500), expected: "editor" },
    ],
  });

  it.each(results.map((r) => [r.label, r.routed, r.expected]))(
    "%s routes to the expected panel",
    (_label, routed, expected) => {
      expect(routed).toBe(expected);
    },
  );
});

describe("drop payload fixtures: Windows WebView2 at 125% display scaling", () => {
  const results = runDragFixture({
    devicePixelRatio: 1.25,
    payloadAt: (cursor) => inPanel(Math.round(cursor.x * 1.25), Math.round(cursor.y * 1.25)),
    cases: [
      { label: "sidebar", cursor: inPanel(250, 400), expected: "sidebar" },
      { label: "editor", cursor: inPanel(900, 600), expected: "editor" },
      { label: "editor far corner", cursor: inPanel(1150, 750), expected: "editor" },
    ],
  });

  it.each(results.map((r) => [r.label, r.routed, r.expected]))(
    "%s routes to the expected panel",
    (_label, routed, expected) => {
      expect(routed).toBe(expected);
    },
  );
});

describe("drop payload fixtures: unscaled Windows/Linux (payloads equal CSS pixels)", () => {
  const results = runDragFixture({
    devicePixelRatio: 1,
    payloadAt: (cursor) => inPanel(cursor.x, cursor.y),
    cases: [
      { label: "sidebar", cursor: inPanel(100, 300), expected: "sidebar" },
      { label: "editor", cursor: inPanel(800, 400), expected: "editor" },
      { label: "resize handle stays ignored", cursor: inPanel(364, 400), expected: "ignored" },
      { label: "menu bar stays ignored", cursor: inPanel(600, 20), expected: "ignored" },
      { label: "status bar stays ignored", cursor: inPanel(600, 790), expected: "ignored" },
    ],
  });

  it.each(results.map((r) => [r.label, r.routed, r.expected]))(
    "%s routes to the expected panel",
    (_label, routed, expected) => {
      expect(routed).toBe(expected);
    },
  );
});

describe("drop payload fixtures: macOS Web Inspector docked (drop y goes negative mid-drag)", () => {
  const results = runDragFixture({
    devicePixelRatio: 2,
    // Hover events still resolve; the drop payload carries docked-inspector
    // garbage, so routing must fall back to the remembered zone.
    payloadAt: (cursor, phase) =>
      phase === "drop" ? inPanel(cursor.x, cursor.y - 512) : inPanel(cursor.x, cursor.y),
    cases: [
      { label: "sidebar drop survives garbage position", cursor: inPanel(150, 450), expected: "sidebar" },
      { label: "editor drop survives garbage position", cursor: inPanel(750, 500), expected: "editor" },
    ],
  });

  it.each(results.map((r) => [r.label, r.routed, r.expected]))(
    "%s routes to the expected panel",
    (_label, routed, expected) => {
      expect(routed).toBe(expected);
    },
  );
});
