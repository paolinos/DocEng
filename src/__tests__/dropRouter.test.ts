import { createDropRouter } from "../lib/drops";
import type { FileDropZone, NativeDropPayload } from "../lib/drops";

/**
 * Drives `createDropRouter` with a scripted position→panel map (as the real
 * `zoneAt` would resolve from the DOM) and records every side effect.
 */
function makeHarness(options: { ignorePositions?: boolean } = {}) {
  const setZone = jest.fn();
  const addDroppedPaths = jest.fn();
  const openDroppedFiles = jest.fn();
  const onIgnoredDrop = jest.fn();

  const router = createDropRouter({
    zoneAt: (position) =>
      options.ignorePositions
        ? null
        : position.x <= 360
          ? "sidebar"
          : "editor",
    setDropZone: setZone,
    addDroppedPaths,
    openDroppedFiles,
    onIgnoredDrop,
  });

  const send = (...payloads: NativeDropPayload[]) => {
    for (const payload of payloads) router(payload);
  };

  return { router, send, setZone, addDroppedPaths, openDroppedFiles, onIgnoredDrop };
}

const at = (x: number, y: number) => ({ x, y });
const files = ["/tmp/notes.md"];

const enter = (x: number, y: number): NativeDropPayload => ({
  type: "enter",
  position: at(x, y),
  paths: files,
});
const over = (x: number, y: number): NativeDropPayload => ({
  type: "over",
  position: at(x, y),
});
const drop = (x: number, y: number, paths: string[] = files): NativeDropPayload => ({
  type: "drop",
  position: at(x, y),
  paths,
});
const leave: NativeDropPayload = { type: "leave" };

describe("createDropRouter: hover events", () => {
  it("publishes the hovered panel on enter and over", () => {
    const h = makeHarness();
    h.send(enter(100, 400), over(120, 410), over(700, 400));

    expect(h.setZone.mock.calls.map(([zone]) => zone)).toEqual([
      "sidebar",
      "sidebar",
      "editor",
    ]);
  });

  it("publishes null while hovering outside the panels", () => {
    const h = makeHarness({ ignorePositions: true });
    h.send(enter(100, 10));

    expect(h.setZone).toHaveBeenCalledWith(null);
  });
});

describe("createDropRouter: drops", () => {
  it("routes a sidebar drop into addDroppedPaths and clears the highlight", () => {
    const h = makeHarness();
    h.send(enter(100, 400), over(120, 410), drop(120, 410));

    expect(h.addDroppedPaths).toHaveBeenCalledWith(files);
    expect(h.openDroppedFiles).not.toHaveBeenCalled();
    expect(h.setZone).toHaveBeenLastCalledWith(null);
  });

  it("routes an editor drop into openDroppedFiles", () => {
    const h = makeHarness();
    h.send(enter(700, 400), drop(700, 400));

    expect(h.openDroppedFiles).toHaveBeenCalledWith(files);
    expect(h.addDroppedPaths).not.toHaveBeenCalled();
  });

  it("prefers the drop position over the remembered hover zone", () => {
    const h = makeHarness();
    h.send(enter(100, 400), over(100, 400), drop(700, 500));

    expect(h.openDroppedFiles).toHaveBeenCalledWith(files);
    expect(h.addDroppedPaths).not.toHaveBeenCalled();
  });

  it("falls back to the remembered hover zone when the drop position is lost", () => {
    // Models docked-DevTools payloads: negatives or out-of-viewport garbage
    // on drop, while the hover stream resolved fine.
    const zoneAt = jest
      .fn<(position: { x: number; y: number }) => FileDropZone>()
      .mockImplementation((position) => (position.y < 0 ? null : "editor"));

    const openDroppedFiles = jest.fn();
    const router = createDropRouter({
      zoneAt,
      setDropZone: () => {},
      addDroppedPaths: () => {},
      openDroppedFiles,
    });

    router(enter(700, 400));
    router(drop(700, -460));

    expect(openDroppedFiles).toHaveBeenCalledWith(files);
  });

  it("reports a genuinely unresolvable drop instead of failing silently", () => {
    const h = makeHarness({ ignorePositions: true });
    h.send(enter(100, 10), drop(100, 10));

    // enter resolved to null, so there is no remembered zone to fall back to.
    expect(h.addDroppedPaths).not.toHaveBeenCalled();
    expect(h.openDroppedFiles).not.toHaveBeenCalled();
    expect(h.onIgnoredDrop).toHaveBeenCalledWith({
      position: at(100, 10),
      files: 1,
    });
  });

  it("stays quiet for a drop without file paths", () => {
    const h = makeHarness({ ignorePositions: true });
    h.send(drop(100, 10, []));

    expect(h.onIgnoredDrop).not.toHaveBeenCalled();
    expect(h.addDroppedPaths).not.toHaveBeenCalled();
  });

  it("routes a drop even without any preceding hover", () => {
    const h = makeHarness();
    h.send(drop(120, 410));

    expect(h.addDroppedPaths).toHaveBeenCalledWith(files);
  });
});

describe("createDropRouter: memory hygiene", () => {
  it("clears the remembered zone on leave so cancelled drags cannot leak routing", () => {
    // Positions with a negative coordinate resolve to nothing, standing in
    // for the garbage payloads a drop can carry after an interrupted drag.
    const zoneAt = jest
      .fn<(position: { x: number; y: number }) => FileDropZone>()
      .mockImplementation((position) =>
        position.x < 0 || position.y < 0 ? null : "sidebar",
      );
    const addDroppedPaths = jest.fn();
    const onIgnoredDrop = jest.fn();
    const router = createDropRouter({
      zoneAt,
      setDropZone: () => {},
      addDroppedPaths,
      openDroppedFiles: () => {},
      onIgnoredDrop,
    });

    router(enter(100, 400));
    router(leave);
    router(drop(-10, -10));

    expect(addDroppedPaths).not.toHaveBeenCalled();
    expect(onIgnoredDrop).toHaveBeenCalledTimes(1);
  });

  it("resets the remembered zone after a drop (no cross-drag reuse)", () => {
    const zoneAt = jest
      .fn<(position: { x: number; y: number }) => FileDropZone>()
      .mockReturnValueOnce("editor") // enter
      .mockReturnValueOnce("editor") // drop 1 (position)
      .mockReturnValue(null); // everything after resolves to nothing

    const openDroppedFiles = jest.fn();
    const addDroppedPaths = jest.fn();
    const onIgnoredDrop = jest.fn();
    const router = createDropRouter({
      zoneAt,
      setDropZone: () => {},
      addDroppedPaths,
      openDroppedFiles,
      onIgnoredDrop,
    });

    router(enter(700, 400));
    router(drop(700, 400));
    expect(openDroppedFiles).toHaveBeenCalledTimes(1);

    // A second drag whose drop position is garbage must not reuse "editor".
    router(drop(700, 400));
    expect(openDroppedFiles).toHaveBeenCalledTimes(1);
    expect(addDroppedPaths).not.toHaveBeenCalled();
    expect(onIgnoredDrop).toHaveBeenCalledTimes(1);
  });
});
