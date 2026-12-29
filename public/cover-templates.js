export const COVER_MASTER = Object.freeze({ width: 1920, height: 1080, aspectRatio: '16:9' });
export const COVER_SQUARE = Object.freeze({ width: 1080, height: 1080, aspectRatio: '1:1' });
export const COVER_TEMPLATE_VERSION = 1;
export const FOUR_GRID_TEMPLATE_ID = 'four-grid';
export const SINGLE_TEMPLATE_ID = 'single';

// Rebuilt from the original 1181x703 PSD slant masks and normalized to 1920x1080.
const SLOT_POINTS = [
  [[0, 0], [538, 0], [326, 1080], [0, 1080]],
  [[538, 0], [1068, 0], [782, 1080], [326, 1080]],
  [[1068, 0], [1601, 0], [1233, 1080], [782, 1080]],
  [[1601, 0], [1920, 0], [1920, 1080], [1233, 1080]],
];

function boundsOf(points) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export const FOUR_GRID_TEMPLATE = Object.freeze({
  id: FOUR_GRID_TEMPLATE_ID,
  version: COVER_TEMPLATE_VERSION,
  name: '四图斜切模板',
  canvas: COVER_MASTER,
  seamWidth: 10,
  seamColor: '#100d14',
  background: '#100d14',
  slots: Object.freeze(SLOT_POINTS.map((points, index) => Object.freeze({
    id: `slot-${index + 1}`,
    label: `槽位 ${index + 1}`,
    points: Object.freeze(points.map((point) => Object.freeze(point))),
    bounds: Object.freeze(boundsOf(points)),
  }))),
});

export const COVER_TEMPLATES = Object.freeze({
  [SINGLE_TEMPLATE_ID]: Object.freeze({ id: SINGLE_TEMPLATE_ID, version: COVER_TEMPLATE_VERSION, name: '单图模板', slotCount: 1 }),
  [FOUR_GRID_TEMPLATE_ID]: Object.freeze({ id: FOUR_GRID_TEMPLATE_ID, version: COVER_TEMPLATE_VERSION, name: '四图模板', slotCount: 4 }),
});

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function pointInPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function findSlotAtPoint(x, y, template = FOUR_GRID_TEMPLATE) {
  return template.slots.findIndex((slot) => pointInPolygon(x, y, slot.points));
}

export function fitImageInSlot(image, slot, transform = {}) {
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  if (!iw || !ih) return null;
  const zoom = clamp(Number(transform.zoom) || 1, 0.2, 6);
  const offsetX = Number(transform.offsetX) || 0;
  const offsetY = Number(transform.offsetY) || 0;
  const bounds = slot.bounds;
  const scale = Math.max(bounds.width / iw, bounds.height / ih) * zoom;
  const width = iw * scale;
  const height = ih * scale;
  const centerX = bounds.x + bounds.width / 2 + offsetX * bounds.width;
  const centerY = bounds.y + bounds.height / 2 + offsetY * bounds.height;
  return { x: centerX - width / 2, y: centerY - height / 2, width, height };
}

export function drawSingleCover(ctx, image, width = COVER_MASTER.width, height = COVER_MASTER.height) {
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  const scale = Math.max(width / iw, height / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.fillStyle = FOUR_GRID_TEMPLATE.background;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, (width - dw) / 2, (height - dh) / 2, dw, dh);
}

export function tracePolygon(ctx, points) {
  ctx.beginPath();
  points.forEach(([x, y], index) => {
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
}

export function drawFourGrid(ctx, options = {}) {
  const {
    width = COVER_MASTER.width,
    height = COVER_MASTER.height,
    images = [],
    slots = [],
    selectedIndex = -1,
    showSelection = false,
  } = options;
  const sx = width / COVER_MASTER.width;
  const sy = height / COVER_MASTER.height;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = FOUR_GRID_TEMPLATE.background;
  ctx.fillRect(0, 0, width, height);
  ctx.scale(sx, sy);

  for (let index = 0; index < FOUR_GRID_TEMPLATE.slots.length; index += 1) {
    const slot = FOUR_GRID_TEMPLATE.slots[index];
    const image = images[index];
    if (!image) continue;
    const rect = fitImageInSlot(image, slot, slots[index] || {});
    if (!rect) continue;
    ctx.save();
    tracePolygon(ctx, slot.points);
    ctx.clip();
    ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height);
    ctx.restore();
  }

  ctx.strokeStyle = FOUR_GRID_TEMPLATE.seamColor;
  ctx.lineWidth = FOUR_GRID_TEMPLATE.seamWidth;
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'butt';
  for (const slot of FOUR_GRID_TEMPLATE.slots) {
    tracePolygon(ctx, slot.points);
    ctx.stroke();
  }

  if (showSelection && selectedIndex >= 0 && FOUR_GRID_TEMPLATE.slots[selectedIndex]) {
    const selected = FOUR_GRID_TEMPLATE.slots[selectedIndex];
    ctx.save();
    tracePolygon(ctx, selected.points);
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.95)';
    ctx.lineWidth = 4;
    ctx.setLineDash([18, 12]);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

export function buildDesignMetadata(templateId, slotStates) {
  const expected = COVER_TEMPLATES[templateId]?.slotCount;
  if (!expected || slotStates.length !== expected) throw new Error('封面模板槽位数量不正确。');
  return {
    version: COVER_TEMPLATE_VERSION,
    templateId,
    canvas: { ...COVER_MASTER },
    slots: slotStates.map((slot, index) => ({
      slotId: slot.slotId || `slot-${index + 1}`,
      name: String(slot.name || ''),
      sourceHash: String(slot.sourceHash || ''),
      zoom: Number(Number(slot.zoom || 1).toFixed(4)),
      offsetX: Number(Number(slot.offsetX || 0).toFixed(5)),
      offsetY: Number(Number(slot.offsetY || 0).toFixed(5)),
    })),
  };
}


