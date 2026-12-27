/*
 * Filename: speed-dial-layout.test.ts
 * FullPath: modules/projects/fl.ui/test/speed-dial-layout.test.ts
 * Change date and time: 20.45.00_28.07.2026
 * Reason for changes: Cover widget span occupancy and odd-orient span swap.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
    cellsForSpan,
    findNearestFreeRect,
    logicalCellToVisualOrigin,
    logicalToVisualCell,
    logicalToVisualSpan,
    normalizeOrient,
    pointToLogicalCell,
    pointToVisualCell,
    pointToVisualOrigin,
    relocateItemsToLayout,
    visualCellToLogicalOrigin,
    visualLayout,
    visualToLogicalCell
} from "../src/ui/speed-dial/layout.ts";

test("normalizes orient values to the four supported rotations", () => {
    assert.equal(normalizeOrient(0), 0);
    assert.equal(normalizeOrient(5), 1);
    assert.equal(normalizeOrient(-1), 3);
    assert.equal(normalizeOrient("landscape-primary"), 0);
});

test("swaps visible columns and rows for landscape orientations", () => {
    assert.deepEqual(visualLayout([4, 8], 0), [4, 8]);
    assert.deepEqual(visualLayout([4, 8], 1), [8, 4]);
    assert.deepEqual(visualLayout([4, 8], 2), [4, 8]);
    assert.deepEqual(visualLayout([4, 8], 3), [8, 4]);
});

test("maps every logical cell to the expected visual cell", () => {
    const layout: [number, number] = [4, 8];

    assert.deepEqual(logicalToVisualCell([1, 2], layout, 0), [1, 2]);
    assert.deepEqual(logicalToVisualCell([1, 2], layout, 1), [2, 2]);
    assert.deepEqual(logicalToVisualCell([1, 2], layout, 2), [2, 5]);
    assert.deepEqual(logicalToVisualCell([1, 2], layout, 3), [5, 1]);
});

test("visual cell mapping is reversible for all supported orientations", () => {
    const layout: [number, number] = [4, 8];

    for (const orient of [0, 1, 2, 3] as const) {
        for (let x = 0; x < layout[0]; x += 1) {
            for (let y = 0; y < layout[1]; y += 1) {
                const logical: [number, number] = [x, y];
                const visual = logicalToVisualCell(logical, layout, orient);
                assert.deepEqual(visualToLogicalCell(visual, layout, orient), logical);
            }
        }
    }
});

test("hit testing returns logical cells after orient projection", () => {
    const layout: [number, number] = [4, 8];
    const size: [number, number] = [800, 400];

    assert.deepEqual(pointToLogicalCell([700, 300], size, layout, 1), [0, 7]);
    assert.deepEqual(pointToLogicalCell([700, 300], size, layout, 3), [3, 0]);
});

test("relocate keeps in-bounds tiles and spreads overflow instead of stacking", () => {
    const items = [
        { cell: [0, 0] as [number, number] },
        { cell: [1, 0] as [number, number] },
        { cell: [3, 0] as [number, number] },
        { cell: [3, 1] as [number, number] }
    ];

    assert.equal(relocateItemsToLayout(items, [2, 2]), true);
    assert.deepEqual(items[0].cell, [0, 0]);
    assert.deepEqual(items[1].cell, [1, 0]);
    const overflow = [items[2].cell, items[3].cell];
    assert.ok(overflow.every(([x, y]) => x >= 0 && x < 2 && y >= 0 && y < 2));
    const keys = items.map(({ cell }) => `${cell[0]}:${cell[1]}`);
    assert.equal(new Set(keys).size, keys.length);
});

test("visual span swaps on odd orientations", () => {
    assert.deepEqual(logicalToVisualSpan([2, 1], 0), [2, 1]);
    assert.deepEqual(logicalToVisualSpan([2, 1], 1), [1, 2]);
    assert.deepEqual(logicalToVisualSpan([2, 1], 2), [2, 1]);
    assert.deepEqual(logicalToVisualSpan([2, 1], 3), [1, 2]);
});

test("findNearestFreeRect skips occupied span cells", () => {
    const occupied = new Set(["0:0", "1:0"]);
    assert.deepEqual(cellsForSpan([0, 0], [2, 1]), [[0, 0], [1, 0]]);
    assert.deepEqual(findNearestFreeRect([0, 0], [2, 1], occupied, [4, 2]), [0, 1]);
});

test("visual rect top-left maps back to logical origin on every orientation", () => {
    const layout: [number, number] = [4, 8];
    const span: [number, number] = [2, 1];

    for (const orient of [0, 1, 2, 3] as const) {
        for (let lx = 0; lx <= layout[0] - span[0]; lx += 1) {
            for (let ly = 0; ly <= layout[1] - span[1]; ly += 1) {
                const visualCells = cellsForSpan([lx, ly], span).map((cell) =>
                    logicalToVisualCell(cell, layout, orient)
                );
                const topLeft: [number, number] = [
                    Math.min(...visualCells.map((cell) => cell[0])),
                    Math.min(...visualCells.map((cell) => cell[1]))
                ];
                assert.deepEqual(
                    logicalCellToVisualOrigin([lx, ly], span, layout, orient),
                    topLeft,
                    `origin orient ${orient} logical ${lx},${ly}`
                );
                assert.deepEqual(
                    visualCellToLogicalOrigin(topLeft, span, layout, orient),
                    [lx, ly],
                    `orient ${orient} logical ${lx},${ly}`
                );
            }
        }
    }
});

test("pointToVisualCell stays the inverse of visualCellToLogicalOrigin for wide widgets", () => {
    const layout: [number, number] = [4, 8];
    const size: [number, number] = [800, 400];
    const span: [number, number] = [2, 1];
    const visualCell = pointToVisualCell([50, 50], size, layout, 1, "floor");
    assert.deepEqual(visualCell, [0, 0]);
    assert.deepEqual(visualCellToLogicalOrigin(visualCell, span, layout, 1), [2, 0]);
});

test("pointToVisualOrigin gives half-cell centered snapping for wide widgets", () => {
    const layout: [number, number] = [4, 8];
    const size: [number, number] = [400, 800];
    const span: [number, number] = [2, 1];

    // 2x1 widget at origin 0 has center at x=100; ±49px stays, ±51px moves one cell.
    assert.deepEqual(pointToVisualOrigin([100, 50], size, layout, 0, span), [0, 0]);
    assert.deepEqual(pointToVisualOrigin([149, 50], size, layout, 0, span), [0, 0]);
    assert.deepEqual(pointToVisualOrigin([151, 50], size, layout, 0, span), [1, 0]);
    assert.deepEqual(pointToVisualOrigin([49, 50], size, layout, 0, span), [0, 0]);
    assert.deepEqual(pointToVisualOrigin([201, 50], size, layout, 0, span), [1, 0]);
    assert.deepEqual(pointToVisualOrigin([249, 50], size, layout, 0, span), [1, 0]);
    assert.deepEqual(pointToVisualOrigin([251, 50], size, layout, 0, span), [2, 0]);
});

test("resize visual span swaps to logical span on rotated orientations", () => {
    assert.deepEqual(logicalToVisualSpan([1, 2], 0), [1, 2]);
    assert.deepEqual(logicalToVisualSpan([1, 2], 1), [2, 1]);
    assert.deepEqual(logicalToVisualSpan([1, 2], 2), [1, 2]);
    assert.deepEqual(logicalToVisualSpan([1, 2], 3), [2, 1]);
});

test("resizing keeps the visual top-left anchored on every orientation", () => {
    const layout: [number, number] = [4, 8];
    const logical = [1, 1] as [number, number];
    const span = [2, 1] as [number, number];

    for (const orient of [0, 1, 2, 3] as const) {
        const visualOrigin = logicalCellToVisualOrigin(logical, span, layout, orient);
        const visualSpan = logicalToVisualSpan(span, orient);
        for (const grow of [
            [1, 0],
            [0, 1],
            [1, 1]
        ] as const) {
            const nextVisualSpan: [number, number] = [
                visualSpan[0] + grow[0],
                visualSpan[1] + grow[1]
            ];
            const nextLogicalSpan = logicalToVisualSpan(nextVisualSpan, orient);
            const nextLogicalOrigin = visualCellToLogicalOrigin(visualOrigin, nextLogicalSpan, layout, orient);
            assert.deepEqual(
                logicalCellToVisualOrigin(nextLogicalOrigin, nextLogicalSpan, layout, orient),
                visualOrigin,
                `orient ${orient} grow ${grow.join(",")}`
            );
        }
    }
});
