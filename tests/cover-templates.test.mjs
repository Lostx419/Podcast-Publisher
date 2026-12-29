import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COVER_MASTER,
  FOUR_GRID_TEMPLATE,
  FOUR_GRID_TEMPLATE_ID,
  SINGLE_TEMPLATE_ID,
  buildDesignMetadata,
  findSlotAtPoint,
  fitImageInSlot,
  pointInPolygon,
} from '../public/cover-templates.js';

test('four-grid template is rebuilt on a strict 1920x1080 canvas', () => {
  assert.equal(COVER_MASTER.width, 1920);
  assert.equal(COVER_MASTER.height, 1080);
  assert.equal(FOUR_GRID_TEMPLATE.slots.length, 4);
  assert.equal(FOUR_GRID_TEMPLATE.seamWidth, 10);
  for (const slot of FOUR_GRID_TEMPLATE.slots) {
    assert.ok(slot.points.every(([x, y]) => x >= 0 && x <= 1920 && y >= 0 && y <= 1080));
  }
});

test('four slanted slots meet without gaps and cover the full canvas', () => {
  const [a, b, c, d] = FOUR_GRID_TEMPLATE.slots.map((slot) => slot.points);
  assert.deepEqual(a[1], b[0]);
  assert.deepEqual(a[2], b[3]);
  assert.deepEqual(b[1], c[0]);
  assert.deepEqual(b[2], c[3]);
  assert.deepEqual(c[1], d[0]);
  assert.deepEqual(c[2], d[3]);
  assert.equal(a[0][0], 0);
  assert.equal(d[1][0], 1920);
  for (const [x, y, expected] of [[200, 540, 0], [650, 540, 1], [1150, 540, 2], [1700, 540, 3]]) {
    assert.equal(findSlotAtPoint(x, y), expected);
  }
  assert.equal(pointInPolygon(-1, 10, a), false);
});

test('image cover-fit fills each slot bounding box at zoom 1', () => {
  const slot = FOUR_GRID_TEMPLATE.slots[1];
  const rect = fitImageInSlot({ width: 1600, height: 900 }, slot, { zoom: 1, offsetX: 0, offsetY: 0 });
  assert.ok(rect.x <= slot.bounds.x);
  assert.ok(rect.y <= slot.bounds.y);
  assert.ok(rect.x + rect.width >= slot.bounds.x + slot.bounds.width);
  assert.ok(rect.y + rect.height >= slot.bounds.y + slot.bounds.height);
});

test('design metadata stores template, hashes, zoom and position', () => {
  const hash = 'a'.repeat(64);
  const single = buildDesignMetadata(SINGLE_TEMPLATE_ID, [{ name: 'cover.jpg', sourceHash: hash }]);
  assert.equal(single.templateId, SINGLE_TEMPLATE_ID);
  assert.equal(single.slots.length, 1);
  assert.equal(single.slots[0].zoom, 1);

  const four = buildDesignMetadata(FOUR_GRID_TEMPLATE_ID, Array.from({ length: 4 }, (_, index) => ({
    name: `${index + 1}.jpg`, sourceHash: hash, zoom: 1.25, offsetX: 0.1, offsetY: -0.05,
  })));
  assert.equal(four.slots.length, 4);
  assert.equal(four.canvas.width, 1920);
  assert.equal(four.slots[3].offsetY, -0.05);
  assert.throws(() => buildDesignMetadata(FOUR_GRID_TEMPLATE_ID, []));
});

