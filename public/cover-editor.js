import {
  COVER_MASTER,
  FOUR_GRID_TEMPLATE,
  FOUR_GRID_TEMPLATE_ID,
  buildDesignMetadata,
  clamp,
  drawFourGrid,
  findSlotAtPoint,
  fitImageInSlot,
} from './cover-templates.js';

const PREVIEW_WIDTH = 960;
const PREVIEW_HEIGHT = 540;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法读取图片。'));
    image.src = url;
  });
}

async function sha256Blob(blob) {
  if (!globalThis.crypto?.subtle) return '';
  const digest = await globalThis.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function openFourGridEditor({ files, showModal, closeModal, setCleanup, onConfirm }) {
  if (!Array.isArray(files) || files.length !== 4) throw new Error('四图模板需要恰好 4 张图片。');

  const urls = [];
  let slots;
  try {
    slots = await Promise.all(files.map(async (file, index) => {
      const url = URL.createObjectURL(file);
      urls.push(url);
      const [image, sourceHash] = await Promise.all([loadImage(url), sha256Blob(file)]);
      return {
        slotId: FOUR_GRID_TEMPLATE.slots[index].id,
        image,
        url,
        name: file.name,
        sourceHash,
        zoom: 1,
        offsetX: 0,
        offsetY: 0,
      };
    }));
  } catch (error) {
    for (const url of urls) URL.revokeObjectURL(url);
    throw error;
  }

  let selectedIndex = 0;
  let drag = null;
  let raf = 0;
  const cleanup = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    for (const url of urls) URL.revokeObjectURL(url);
  };

  const slotCards = () => slots.map((slot, index) => `
    <div class="cover-slot-card ${index === selectedIndex ? 'active' : ''}" data-slot-card="${index}">
      <img src="${slot.url}" alt="">
      <div class="cover-slot-main">
        <div class="cover-slot-title"><strong>槽位 ${index + 1}</strong><span title="${escapeHtml(slot.name)}">${escapeHtml(slot.name)}</span></div>
        <label class="cover-slot-control"><span>缩放</span><input type="range" data-zoom="${index}" min="1" max="3" step="0.01" value="${slot.zoom.toFixed(2)}"><em data-zoom-label="${index}">${slot.zoom.toFixed(2)}×</em></label>
        <label class="cover-slot-control"><span>交换</span><select data-swap="${index}"><option value="">交换到…</option>${slots.map((_, other) => other === index ? '' : `<option value="${other}">槽位 ${other + 1}</option>`).join('')}</select></label>
      </div>
    </div>`).join('');

  showModal(`
    <div class="modal-header"><h2>四图封面工作台</h2><button class="modal-close" type="button">×</button></div>
    <div class="cover-editor-layout">
      <div class="cover-editor-main">
        <div class="cover-editor-canvas-wrap"><canvas id="cover-editor-canvas" width="${PREVIEW_WIDTH}" height="${PREVIEW_HEIGHT}"></canvas></div>
        <div class="hint">点击一个斜切面板即可选中图片：在画布中拖动位置，滚轮或右侧滑块缩放。文件名和缩放位置会随最终封面一起保存。</div>
      </div>
      <div class="cover-editor-side">
        <div class="cover-editor-side-title"><strong>4 个槽位</strong><span class="muted small-text">最终输出 1920×1080</span></div>
        <div id="cover-slot-list" class="cover-slot-list">${slotCards()}</div>
      </div>
    </div>
    <div id="cover-editor-status" class="hint" aria-live="polite"></div>
    <div class="modal-actions"><button class="button" id="cover-editor-cancel" type="button">取消</button><button class="button primary" id="cover-editor-confirm" type="button">生成 1920×1080 主封面</button></div>`, { wide: true });
  setCleanup?.(cleanup);

  const canvas = document.querySelector('#cover-editor-canvas');
  const slotList = document.querySelector('#cover-slot-list');
  const ctx = canvas.getContext('2d');

  const constrainSlot = (index) => {
    const slot = slots[index];
    const geometry = FOUR_GRID_TEMPLATE.slots[index];
    const rect = fitImageInSlot(slot.image, geometry, { zoom: slot.zoom, offsetX: 0, offsetY: 0 });
    if (!rect) return;
    const maxX = Math.max(0, (rect.width - geometry.bounds.width) / 2 / geometry.bounds.width);
    const maxY = Math.max(0, (rect.height - geometry.bounds.height) / 2 / geometry.bounds.height);
    slot.offsetX = clamp(slot.offsetX, -maxX, maxX);
    slot.offsetY = clamp(slot.offsetY, -maxY, maxY);
  };

  const draw = () => {
    drawFourGrid(ctx, {
      width: canvas.width,
      height: canvas.height,
      images: slots.map((slot) => slot.image),
      slots,
      selectedIndex,
      showSelection: true,
    });
  };

  const requestDraw = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; draw(); });
  };

  const refreshCards = () => {
    slotList.innerHTML = slotCards();
  };

  const selectSlot = (index, refresh = false) => {
    if (index < 0 || index >= slots.length) return;
    selectedIndex = index;
    if (refresh) refreshCards();
    else {
      for (const card of slotList.querySelectorAll('[data-slot-card]')) {
        card.classList.toggle('active', Number(card.dataset.slotCard) === selectedIndex);
      }
    }
    requestDraw();
  };

  const logicalPoint = (event) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * COVER_MASTER.width,
      y: ((event.clientY - rect.top) / rect.height) * COVER_MASTER.height,
    };
  };

  canvas.addEventListener('pointerdown', (event) => {
    const point = logicalPoint(event);
    const index = findSlotAtPoint(point.x, point.y);
    if (index < 0) return;
    selectSlot(index);
    drag = { index, last: point };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  canvas.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const point = logicalPoint(event);
    const slot = slots[drag.index];
    const bounds = FOUR_GRID_TEMPLATE.slots[drag.index].bounds;
    slot.offsetX += (point.x - drag.last.x) / bounds.width;
    slot.offsetY += (point.y - drag.last.y) / bounds.height;
    constrainSlot(drag.index);
    drag.last = point;
    requestDraw();
  });

  const endDrag = (event) => {
    if (!drag) return;
    drag = null;
    try { canvas.releasePointerCapture(event.pointerId); } catch {}
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (event) => {
    const point = logicalPoint(event);
    const index = findSlotAtPoint(point.x, point.y);
    if (index >= 0) selectSlot(index);
    const target = index >= 0 ? index : selectedIndex;
    event.preventDefault();
    slots[target].zoom = clamp(slots[target].zoom - Math.sign(event.deltaY) * 0.08, 1, 3);
    constrainSlot(target);
    const slider = slotList.querySelector(`[data-zoom="${target}"]`);
    if (slider) slider.value = slots[target].zoom.toFixed(2);
    const label = slotList.querySelector(`[data-zoom-label="${target}"]`);
    if (label) label.textContent = `${slots[target].zoom.toFixed(2)}×`;
    requestDraw();
  }, { passive: false });

  slotList.addEventListener('click', (event) => {
    if (event.target.closest('input,select,option,label')) return;
    const card = event.target.closest('[data-slot-card]');
    if (card) selectSlot(Number(card.dataset.slotCard));
  });

  slotList.addEventListener('input', (event) => {
    const input = event.target.closest('[data-zoom]');
    if (!input) return;
    const index = Number(input.dataset.zoom);
    selectedIndex = index;
    slots[index].zoom = clamp(Number(input.value) || 1, 1, 3);
    constrainSlot(index);
    const label = slotList.querySelector(`[data-zoom-label="${index}"]`);
    if (label) label.textContent = `${slots[index].zoom.toFixed(2)}×`;
    for (const card of slotList.querySelectorAll('[data-slot-card]')) card.classList.toggle('active', Number(card.dataset.slotCard) === index);
    requestDraw();
  });

  slotList.addEventListener('change', (event) => {
    const select = event.target.closest('[data-swap]');
    if (!select || select.value === '') return;
    const from = Number(select.dataset.swap);
    const to = Number(select.value);
    if (from === to) return;
    [slots[from], slots[to]] = [slots[to], slots[from]];
    selectedIndex = from;
    for (let index = 0; index < slots.length; index += 1) {
      slots[index].slotId = FOUR_GRID_TEMPLATE.slots[index].id;
      constrainSlot(index);
    }
    refreshCards();
    requestDraw();
  });

  document.querySelector('#cover-editor-cancel')?.addEventListener('click', closeModal);
  document.querySelector('#cover-editor-confirm')?.addEventListener('click', async () => {
    const button = document.querySelector('#cover-editor-confirm');
    const status = document.querySelector('#cover-editor-status');
    if (!button) return;
    button.disabled = true;
    button.textContent = '正在生成…';
    if (status) status.textContent = '正在合成 1920×1080 主封面…';
    try {
      const output = document.createElement('canvas');
      output.width = COVER_MASTER.width;
      output.height = COVER_MASTER.height;
      drawFourGrid(output.getContext('2d'), {
        width: COVER_MASTER.width,
        height: COVER_MASTER.height,
        images: slots.map((slot) => slot.image),
        slots,
        showSelection: false,
      });
      const blob = await new Promise((resolve) => output.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob) throw new Error('浏览器无法生成主封面。');
      const design = buildDesignMetadata(FOUR_GRID_TEMPLATE_ID, slots.map((slot, index) => ({
        slotId: FOUR_GRID_TEMPLATE.slots[index].id,
        name: slot.name,
        sourceHash: slot.sourceHash,
        zoom: slot.zoom,
        offsetX: slot.offsetX,
        offsetY: slot.offsetY,
      })));
      await onConfirm({ blob, design });
    } catch (error) {
      if (status) status.textContent = error.message || '生成封面失败。';
      button.disabled = false;
      button.textContent = '生成 1920×1080 主封面';
    }
  });

  draw();
}
