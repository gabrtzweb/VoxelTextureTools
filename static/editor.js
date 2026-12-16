(() => {
  const MAX_HISTORY = 50;
  const MAX_RECENT = 12;

  const state = {
    isOpen: false,
    tex: null,
    callbacks: null,
    fullWidth: 0,
    fullHeight: 0,
    pixels: null, // Uint8ClampedArray for full texture RGBA
    frameSize: 16,
    frameCount: 1,
    activeFrame: 'all', // 'all' or 0-based frame index
    viewWidth: 0,
    viewHeight: 0,
    offsetY: 0,
    tool: 'pencil',
    brushSize: 1,
    activeColor: '#ffffff',
    activeAlpha: 255,
    bucketTolerance: 0,
    rectFilled: false,
    showGrid: false,
    zoom: 16,
    palette: [],
    recentColors: [],
    history: [],
    historyIndex: -1,
    isDrawing: false,
    startPt: null,
    lastPt: null,
    hoverPt: null,
    previewPoints: [],
    selection: null, // { x, y, w, h }
    isSelectingBg: false,
    bgColor: '#ffffff',
    bgMode: 'flood',
    bgTolerance: 0,
  };

  function normalizeHexColor(raw) {
    const clean = (raw || '').trim().replace(/^#+/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
    return `#${clean.toLowerCase()}`;
  }

  function hexToRgba(hex, alpha = state.activeAlpha) {
    const norm = normalizeHexColor(hex);
    if (!norm) return [255, 255, 255, alpha];
    const clean = norm.slice(1);
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
      Math.max(0, Math.min(255, alpha)),
    ];
  }

  function rgbaToCss(hex, alpha = state.activeAlpha) {
    const [r, g, b, a] = hexToRgba(hex, alpha);
    return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
  }

  function rgbaToHex(r, g, b) {
    const toHex = (v) => v.toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  function pushRecentColor(hex) {
    const norm = normalizeHexColor(hex);
    if (!norm) return;
    state.recentColors = [norm, ...state.recentColors.filter((c) => c !== norm)].slice(0, MAX_RECENT);
    renderRecentColors();
  }

  function updateAlphaPreview() {
    const swatch = document.getElementById('editorColorSwatchFill');
    const pctEl = document.getElementById('editorAlphaVal');
    const slider = document.getElementById('editorAlphaSlider');
    if (swatch) {
      swatch.style.background = rgbaToCss(state.activeColor, state.activeAlpha);
    }
    if (pctEl) {
      pctEl.textContent = `${Math.round((state.activeAlpha / 255) * 100)}%`;
    }
    if (slider) {
      slider.value = String(state.activeAlpha);
    }
  }

  function setActiveColor(hex, recordRecent = true) {
    const clean = normalizeHexColor(hex);
    if (!clean) return;
    state.activeColor = clean;
    const picker = document.getElementById('editorColorPicker');
    const hexInput = document.getElementById('editorColorHex');
    if (picker) picker.value = clean;
    if (hexInput) hexInput.value = clean;
    updateAlphaPreview();
    if (recordRecent) pushRecentColor(clean);
  }

  function pushHistory() {
    if (!state.pixels) return;
    const snapshot = new Uint8ClampedArray(state.pixels);
    if (state.historyIndex < state.history.length - 1) {
      state.history = state.history.slice(0, state.historyIndex + 1);
    }
    state.history.push(snapshot);
    if (state.history.length > MAX_HISTORY) {
      state.history.shift();
    }
    state.historyIndex = state.history.length - 1;
    updateHistoryButtons();
  }

  function undo() {
    if (state.historyIndex <= 0) return;
    state.historyIndex -= 1;
    state.pixels = new Uint8ClampedArray(state.history[state.historyIndex]);
    updateHistoryButtons();
    renderCanvas();
  }

  function redo() {
    if (state.historyIndex >= state.history.length - 1) return;
    state.historyIndex += 1;
    state.pixels = new Uint8ClampedArray(state.history[state.historyIndex]);
    updateHistoryButtons();
    renderCanvas();
  }

  function updateHistoryButtons() {
    const undoBtn = document.getElementById('editorUndoBtn');
    const redoBtn = document.getElementById('editorRedoBtn');
    if (undoBtn) undoBtn.disabled = state.historyIndex <= 0;
    if (redoBtn) redoBtn.disabled = state.historyIndex >= state.history.length - 1;
  }

  function computeActiveViewBounds() {
    if (state.activeFrame === 'all') {
      state.offsetY = 0;
      state.viewWidth = state.fullWidth;
      state.viewHeight = state.fullHeight;
    } else {
      const idx = Math.max(0, Math.min(state.frameCount - 1, Number(state.activeFrame) || 0));
      state.offsetY = idx * state.frameSize;
      state.viewWidth = state.fullWidth;
      state.viewHeight = Math.min(state.frameSize, state.fullHeight - state.offsetY);
    }
  }

  function autoFitZoom() {
    const stage = document.getElementById('editorStage');
    const maxW = stage ? Math.max(240, stage.clientWidth - 48) : 560;
    const maxH = stage ? Math.max(240, stage.clientHeight - 48) : 520;
    const fitW = Math.floor(maxW / Math.max(1, state.viewWidth));
    const fitH = Math.floor(maxH / Math.max(1, state.viewHeight));
    state.zoom = Math.max(2, Math.min(48, Math.min(fitW, fitH) || 12));
    updateZoomLabel();
  }

  function updateZoomLabel() {
    const el = document.getElementById('editorZoomLabel');
    if (el) el.textContent = `${state.zoom}x`;
  }

  function getPixelAt(vx, vy) {
    const fy = state.offsetY + vy;
    if (vx < 0 || vx >= state.viewWidth || fy < 0 || fy >= state.fullHeight) {
      return [0, 0, 0, 0];
    }
    const idx = (fy * state.fullWidth + vx) * 4;
    return [
      state.pixels[idx],
      state.pixels[idx + 1],
      state.pixels[idx + 2],
      state.pixels[idx + 3],
    ];
  }

  function setPixelAt(vx, vy, rgba) {
    if (vx < 0 || vx >= state.viewWidth || vy < 0 || vy >= state.viewHeight) return;
    const fy = state.offsetY + vy;
    if (fy < 0 || fy >= state.fullHeight) return;
    const idx = (fy * state.fullWidth + vx) * 4;
    state.pixels[idx] = rgba[0];
    state.pixels[idx + 1] = rgba[1];
    state.pixels[idx + 2] = rgba[2];
    state.pixels[idx + 3] = rgba[3];
  }

  function stampBrush(vx, vy, rgba, size) {
    const startOffset = -Math.floor((size - 1) / 2);
    for (let dy = 0; dy < size; dy += 1) {
      for (let dx = 0; dx < size; dx += 1) {
        setPixelAt(vx + startOffset + dx, vy + startOffset + dy, rgba);
      }
    }
  }

  function getLinePoints(x0, y0, x1, y1) {
    const pts = [];
    let cx = x0;
    let cy = y0;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
      pts.push([cx, cy]);
      if (cx === x1 && cy === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        cx += sx;
      }
      if (e2 < dx) {
        err += dx;
        cy += sy;
      }
    }
    return pts;
  }

  function getRectPoints(x0, y0, x1, y1, filled) {
    const minX = Math.max(0, Math.min(x0, x1));
    const maxX = Math.min(state.viewWidth - 1, Math.max(x0, x1));
    const minY = Math.max(0, Math.min(y0, y1));
    const maxY = Math.min(state.viewHeight - 1, Math.max(y0, y1));
    const pts = [];

    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        if (filled || x === minX || x === maxX || y === minY || y === maxY) {
          pts.push([x, y]);
        }
      }
    }
    return pts;
  }

  function floodFill(startX, startY, fillRgba, tolerance) {
    if (startX < 0 || startX >= state.viewWidth || startY < 0 || startY >= state.viewHeight) return false;
    const target = getPixelAt(startX, startY);
    if (
      target[0] === fillRgba[0]
      && target[1] === fillRgba[1]
      && target[2] === fillRgba[2]
      && target[3] === fillRgba[3]
    ) {
      return false;
    }

    const matches = (px) => (
      Math.abs(px[0] - target[0]) <= tolerance
      && Math.abs(px[1] - target[1]) <= tolerance
      && Math.abs(px[2] - target[2]) <= tolerance
      && Math.abs(px[3] - target[3]) <= tolerance
    );

    const visited = new Uint8Array(state.viewWidth * state.viewHeight);
    const queue = [[startX, startY]];
    visited[startY * state.viewWidth + startX] = 1;
    let changed = false;

    while (queue.length > 0) {
      const [x, y] = queue.shift();
      setPixelAt(x, y, fillRgba);
      changed = true;

      const neighbors = [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ];
      for (let i = 0; i < neighbors.length; i += 1) {
        const nx = neighbors[i][0];
        const ny = neighbors[i][1];
        if (nx < 0 || nx >= state.viewWidth || ny < 0 || ny >= state.viewHeight) continue;
        const vIdx = ny * state.viewWidth + nx;
        if (visited[vIdx]) continue;
        if (matches(getPixelAt(nx, ny))) {
          visited[vIdx] = 1;
          queue.push([nx, ny]);
        }
      }
    }
    return changed;
  }

  function renderCanvas() {
    const canvas = document.getElementById('editorCanvas');
    if (!canvas || !state.pixels) return;

    const zoom = state.zoom;
    const w = state.viewWidth;
    const h = state.viewHeight;
    canvas.width = w * zoom;
    canvas.height = h * zoom;

    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Draw the active view via an offscreen 1:1 canvas scaled with smoothing disabled
    const offscreen = document.createElement('canvas');
    offscreen.width = w;
    offscreen.height = h;
    const offCtx = offscreen.getContext('2d');
    const slice = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      const srcStart = ((state.offsetY + y) * state.fullWidth) * 4;
      const srcEnd = srcStart + w * 4;
      slice.set(state.pixels.subarray(srcStart, srcEnd), y * w * 4);
    }
    offCtx.putImageData(new ImageData(slice, w, h), 0, 0);

    ctx.drawImage(offscreen, 0, 0, canvas.width, canvas.height);

    // Draw uncommitted shape preview (line / rect)
    if (state.previewPoints.length > 0) {
      ctx.fillStyle = rgbaToCss(state.activeColor, state.activeAlpha);
      for (let i = 0; i < state.previewPoints.length; i += 1) {
        const [px, py] = state.previewPoints[i];
        if (px >= 0 && px < w && py >= 0 && py < h) {
          ctx.fillRect(px * zoom, py * zoom, zoom, zoom);
        }
      }
    }

    // Draw crisp 1px grid overlay
    if (state.showGrid && zoom >= 4) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 1) {
        const pos = x * zoom + 0.5;
        ctx.moveTo(pos, 0);
        ctx.lineTo(pos, canvas.height);
      }
      for (let y = 0; y <= h; y += 1) {
        const pos = y * zoom + 0.5;
        ctx.moveTo(0, pos);
        ctx.lineTo(canvas.width, pos);
      }
      ctx.stroke();
    }

    // Draw rectangular selection marquee
    if (state.selection && state.selection.w > 0 && state.selection.h > 0) {
      const sx = state.selection.x * zoom + 0.5;
      const sy = state.selection.y * zoom + 0.5;
      const sw = state.selection.w * zoom - 1;
      const sh = state.selection.h * zoom - 1;
      ctx.save();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.restore();
    }

    // Draw hover cursor outline
    if (state.hoverPt) {
      const [hx, hy] = state.hoverPt;
      const size = (state.tool === 'pencil' || state.tool === 'eraser') ? state.brushSize : 1;
      const startOffset = -Math.floor((size - 1) / 2);
      ctx.strokeStyle = state.isSelectingBg ? '#f59e0b' : 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1;
      ctx.strokeRect(
        (hx + startOffset) * zoom + 0.5,
        (hy + startOffset) * zoom + 0.5,
        size * zoom - 1,
        size * zoom - 1,
      );
    }

    updateStatusBar();
  }

  function updateStatusBar() {
    const infoEl = document.getElementById('editorStatusInfo');
    if (!infoEl) return;
    const coords = state.hoverPt ? `X: ${state.hoverPt[0]}, Y: ${state.hoverPt[1]}` : 'X: -, Y: -';
    const selInfo = state.selection ? ` | Sel: ${state.selection.w}x${state.selection.h}` : '';
    infoEl.textContent = `${coords}${selInfo} | View: ${state.viewWidth}x${state.viewHeight}px (Full: ${state.fullWidth}x${state.fullHeight}px)`;
  }

  function syncSelectionUi() {
    const box = document.getElementById('editorSelectionActions');
    const lbl = document.getElementById('editorSelectionLabel');
    if (box) {
      box.style.display = state.selection ? 'flex' : 'none';
    }
    if (lbl && state.selection) {
      lbl.textContent = `Selection (${state.selection.w}x${state.selection.h})`;
    }
  }

  function clearSelectionBox() {
    state.selection = null;
    syncSelectionUi();
    renderCanvas();
  }

  function clearSelectedPixels() {
    if (!state.selection) return;
    const { x, y, w, h } = state.selection;
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        setPixelAt(x + dx, y + dy, [0, 0, 0, 0]);
      }
    }
    pushHistory();
    renderCanvas();
    updateEditorBgPreview();
  }

  function fillSelectedPixels() {
    if (!state.selection) return;
    const { x, y, w, h } = state.selection;
    const rgba = hexToRgba(state.activeColor);
    pushRecentColor(state.activeColor);
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        setPixelAt(x + dx, y + dy, rgba);
      }
    }
    pushHistory();
    renderCanvas();
    updateEditorBgPreview();
  }

  function getActiveTransformBounds() {
    if (state.selection && state.selection.w > 0 && state.selection.h > 0) {
      return state.selection;
    }
    return { x: 0, y: 0, w: state.viewWidth, h: state.viewHeight };
  }

  function flipRegion(axis) {
    const { x, y, w, h } = getActiveTransformBounds();
    if (w <= 0 || h <= 0) return;
    const copy = [];
    for (let dy = 0; dy < h; dy += 1) {
      const row = [];
      for (let dx = 0; dx < w; dx += 1) {
        row.push(getPixelAt(x + dx, y + dy));
      }
      copy.push(row);
    }

    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        const srcX = axis === 'h' ? (w - 1 - dx) : dx;
        const srcY = axis === 'v' ? (h - 1 - dy) : dy;
        setPixelAt(x + dx, y + dy, copy[srcY][srcX]);
      }
    }
    pushHistory();
    renderCanvas();
    updateEditorBgPreview();
  }

  function rotate90CW() {
    const { x, y, w, h } = getActiveTransformBounds();
    if (w <= 0 || h <= 0) return;
    if (w !== h) {
      alert(`Rotate 90\u00b0 requires a square area (current: ${w}x${h}). Select a single square frame or square region first.`);
      return;
    }
    const copy = [];
    for (let dy = 0; dy < h; dy += 1) {
      const row = [];
      for (let dx = 0; dx < w; dx += 1) {
        row.push(getPixelAt(x + dx, y + dy));
      }
      copy.push(row);
    }

    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        setPixelAt(x + dx, y + dy, copy[h - 1 - dx][dy]);
      }
    }
    pushHistory();
    renderCanvas();
    updateEditorBgPreview();
  }

  function wrapHalfOffset() {
    const { x, y, w, h } = getActiveTransformBounds();
    if (w <= 1 && h <= 1) return;
    const halfX = Math.floor(w / 2);
    const halfY = Math.floor(h / 2);
    const copy = [];
    for (let dy = 0; dy < h; dy += 1) {
      const row = [];
      for (let dx = 0; dx < w; dx += 1) {
        row.push(getPixelAt(x + dx, y + dy));
      }
      copy.push(row);
    }

    for (let dy = 0; dy < h; dy += 1) {
      const srcY = (dy + halfY) % h;
      for (let dx = 0; dx < w; dx += 1) {
        const srcX = (dx + halfX) % w;
        setPixelAt(x + dx, y + dy, copy[srcY][srcX]);
      }
    }
    pushHistory();
    renderCanvas();
    updateEditorBgPreview();
  }

  function setBgPickingMode(active) {
    state.isSelectingBg = active;
    const btn = document.getElementById('editorBgPickBtn');
    if (btn) {
      btn.classList.toggle('active-mode', active);
      const span = btn.querySelector('span');
      if (span) span.textContent = active ? 'Click Canvas...' : 'Pick from Canvas';
    }
    renderCanvas();
  }

  function computeBgRemovalMask() {
    const w = state.viewWidth;
    const h = state.viewHeight;
    const norm = normalizeHexColor(state.bgColor);
    if (!norm || w <= 0 || h <= 0) return null;
    const [br, bg, bb] = hexToRgba(norm, 255);
    const tol = Math.max(0, Math.min(255, state.bgTolerance));

    const matchAt = (px, py) => {
      const [r, g, b, a] = getPixelAt(px, py);
      if (a === 0) return false;
      return (
        Math.abs(r - br) <= tol
        && Math.abs(g - bg) <= tol
        && Math.abs(b - bb) <= tol
      );
    };

    const removeMask = new Uint8Array(w * h);
    let removedCount = 0;

    if (state.bgMode === 'global') {
      for (let py = 0; py < h; py += 1) {
        for (let px = 0; px < w; px += 1) {
          if (matchAt(px, py)) {
            removeMask[py * w + px] = 1;
            removedCount += 1;
          }
        }
      }
      return { removeMask, removedCount };
    }

    const queue = [];
    const enqueue = (px, py) => {
      if (px < 0 || px >= w || py < 0 || py >= h) return;
      const idx = py * w + px;
      if (removeMask[idx]) return;
      if (matchAt(px, py)) {
        removeMask[idx] = 1;
        removedCount += 1;
        queue.push([px, py]);
      }
    };

    for (let px = 0; px < w; px += 1) {
      enqueue(px, 0);
      if (h > 1) enqueue(px, h - 1);
    }
    for (let py = 1; py < h - 1; py += 1) {
      enqueue(0, py);
      if (w > 1) enqueue(w - 1, py);
    }

    let head = 0;
    while (head < queue.length) {
      const [cx, cy] = queue[head++];
      enqueue(cx - 1, cy);
      enqueue(cx + 1, cy);
      enqueue(cx, cy - 1);
      enqueue(cx, cy + 1);
    }

    return { removeMask, removedCount };
  }

  function updateEditorBgPreview() {
    const previewCanvas = document.getElementById('editorBgPreviewCanvas');
    const infoEl = document.getElementById('editorBgPreviewInfo');
    if (!previewCanvas || !state.pixels) return;
    const res = computeBgRemovalMask();
    if (!res) return;

    const w = state.viewWidth;
    const h = state.viewHeight;
    previewCanvas.width = w;
    previewCanvas.height = h;
    const ctx = previewCanvas.getContext('2d');
    const slice = new Uint8ClampedArray(w * h * 4);
    for (let py = 0; py < h; py += 1) {
      for (let px = 0; px < w; px += 1) {
        const outIdx = (py * w + px) * 4;
        if (res.removeMask[py * w + px]) {
          slice[outIdx] = 0;
          slice[outIdx + 1] = 0;
          slice[outIdx + 2] = 0;
          slice[outIdx + 3] = 0;
        } else {
          const [r, g, b, a] = getPixelAt(px, py);
          slice[outIdx] = r;
          slice[outIdx + 1] = g;
          slice[outIdx + 2] = b;
          slice[outIdx + 3] = a;
        }
      }
    }
    ctx.putImageData(new ImageData(slice, w, h), 0, 0);
    if (infoEl) infoEl.textContent = `Preview (-${res.removedCount} px)`;
  }

  function applyEditorBgRemoval() {
    const res = computeBgRemovalMask();
    if (!res) return;
    if (res.removedCount === 0) {
      alert('No matching pixels found to remove.');
      return;
    }
    const w = state.viewWidth;
    const h = state.viewHeight;
    for (let py = 0; py < h; py += 1) {
      for (let px = 0; px < w; px += 1) {
        if (res.removeMask[py * w + px]) {
          setPixelAt(px, py, [0, 0, 0, 0]);
        }
      }
    }
    pushHistory();
    renderCanvas();
    updateEditorBgPreview();
  }

  function canvasEventToPixel(event) {
    const canvas = document.getElementById('editorCanvas');
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((event.clientX - rect.left) / rect.width) * state.viewWidth);
    const y = Math.floor(((event.clientY - rect.top) / rect.height) * state.viewHeight);
    return [
      Math.max(0, Math.min(state.viewWidth - 1, x)),
      Math.max(0, Math.min(state.viewHeight - 1, y)),
    ];
  }

  function handlePointerDown(event) {
    if (event.button !== 0) return;
    const [x, y] = canvasEventToPixel(event);

    if (state.isSelectingBg) {
      const [r, g, b, a] = getPixelAt(x, y);
      setBgPickingMode(false);
      if (a === 0) {
        alert('Clicked pixel is already transparent.');
        return;
      }
      const picked = rgbaToHex(r, g, b);
      state.bgColor = picked;
      const bgPicker = document.getElementById('editorBgColorPicker');
      const bgHex = document.getElementById('editorBgColorHex');
      if (bgPicker) bgPicker.value = picked;
      if (bgHex) bgHex.value = picked;
      updateEditorBgPreview();
      return;
    }

    if (state.tool === 'eyedropper') {
      const [r, g, b, a] = getPixelAt(x, y);
      if (a > 0) {
        state.activeAlpha = a;
        setActiveColor(rgbaToHex(r, g, b), true);
      }
      return;
    }

    if (state.tool === 'bucket') {
      const rgba = hexToRgba(state.activeColor);
      if (floodFill(x, y, rgba, state.bucketTolerance)) {
        pushRecentColor(state.activeColor);
        pushHistory();
        renderCanvas();
        updateEditorBgPreview();
      }
      return;
    }

    state.isDrawing = true;
    state.startPt = [x, y];
    state.lastPt = [x, y];

    if (state.tool === 'select') {
      state.selection = { x, y, w: 1, h: 1 };
      syncSelectionUi();
      renderCanvas();
    } else if (state.tool === 'pencil' || state.tool === 'eraser') {
      const rgba = state.tool === 'eraser' ? [0, 0, 0, 0] : hexToRgba(state.activeColor);
      if (state.tool === 'pencil') pushRecentColor(state.activeColor);
      stampBrush(x, y, rgba, state.brushSize);
      renderCanvas();
    } else if (state.tool === 'line' || state.tool === 'rect') {
      state.previewPoints = [[x, y]];
      renderCanvas();
    }
  }

  function handlePointerMove(event) {
    const [x, y] = canvasEventToPixel(event);
    state.hoverPt = [x, y];

    if (!state.isDrawing) {
      renderCanvas();
      return;
    }

    if (state.tool === 'select') {
      const x0 = Math.min(state.startPt[0], x);
      const y0 = Math.min(state.startPt[1], y);
      const x1 = Math.max(state.startPt[0], x);
      const y1 = Math.max(state.startPt[1], y);
      state.selection = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
      syncSelectionUi();
      renderCanvas();
    } else if (state.tool === 'pencil' || state.tool === 'eraser') {
      const rgba = state.tool === 'eraser' ? [0, 0, 0, 0] : hexToRgba(state.activeColor);
      const pts = getLinePoints(state.lastPt[0], state.lastPt[1], x, y);
      pts.forEach(([px, py]) => stampBrush(px, py, rgba, state.brushSize));
      state.lastPt = [x, y];
      renderCanvas();
    } else if (state.tool === 'line') {
      state.previewPoints = getLinePoints(state.startPt[0], state.startPt[1], x, y);
      renderCanvas();
    } else if (state.tool === 'rect') {
      state.previewPoints = getRectPoints(state.startPt[0], state.startPt[1], x, y, state.rectFilled);
      renderCanvas();
    }
  }

  function handlePointerUp() {
    if (!state.isDrawing) return;
    state.isDrawing = false;

    if (state.tool === 'select') {
      syncSelectionUi();
      renderCanvas();
      return;
    }

    if ((state.tool === 'line' || state.tool === 'rect') && state.previewPoints.length > 0) {
      const rgba = hexToRgba(state.activeColor);
      pushRecentColor(state.activeColor);
      state.previewPoints.forEach(([px, py]) => setPixelAt(px, py, rgba));
      state.previewPoints = [];
    }

    pushHistory();
    renderCanvas();
    updateEditorBgPreview();
  }

  function selectTool(toolName) {
    state.tool = toolName;
    document.querySelectorAll('.editor-tool-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === toolName);
    });
    const bucketGroup = document.getElementById('editorBucketOptions');
    const rectGroup = document.getElementById('editorRectOptions');
    const brushGroup = document.getElementById('editorBrushOptions');
    if (bucketGroup) bucketGroup.style.display = toolName === 'bucket' ? 'flex' : 'none';
    if (rectGroup) rectGroup.style.display = toolName === 'rect' ? 'flex' : 'none';
    if (brushGroup) {
      brushGroup.style.display = (toolName === 'pencil' || toolName === 'eraser') ? 'flex' : 'none';
    }
    renderCanvas();
  }

  function renderPaletteSwatches() {
    const container = document.getElementById('editorPaletteSwatches');
    if (!container) return;
    if (!state.palette.length) {
      container.innerHTML = '<span class="helper-note">No visible colors detected.</span>';
      return;
    }
    container.innerHTML = state.palette.map((item) => `
      <button type="button" class="mini-swatch" data-hex="${item.hex}" title="${item.hex} (${item.count} px)" style="background:${item.hex}"></button>
    `).join('');
    container.querySelectorAll('.mini-swatch').forEach((btn) => {
      btn.onclick = () => setActiveColor(btn.dataset.hex, true);
    });
  }

  function renderRecentColors() {
    const container = document.getElementById('editorRecentSwatches');
    if (!container) return;
    if (!state.recentColors.length) {
      container.innerHTML = '<span class="helper-note">None yet</span>';
      return;
    }
    container.innerHTML = state.recentColors.map((hex) => `
      <button type="button" class="mini-swatch" data-hex="${hex}" title="${hex}" style="background:${hex}"></button>
    `).join('');
    container.querySelectorAll('.mini-swatch').forEach((btn) => {
      btn.onclick = () => setActiveColor(btn.dataset.hex, false);
    });
  }

  function exportFullImageDataUrl() {
    const outCanvas = document.createElement('canvas');
    outCanvas.width = state.fullWidth;
    outCanvas.height = state.fullHeight;
    const ctx = outCanvas.getContext('2d');
    ctx.putImageData(new ImageData(state.pixels, state.fullWidth, state.fullHeight), 0, 0);
    return outCanvas.toDataURL('image/png');
  }

  async function savePixels(saveAsNew) {
    if (!state.tex) return;
    if (!saveAsNew && !confirm(`Overwrite "${state.tex.path}" with your pixel edits? This cannot be undone.`)) {
      return;
    }

    const customInput = document.getElementById('editorCopyNameInput');
    const customName = saveAsNew && customInput ? customInput.value : '';
    const dataUrl = exportFullImageDataUrl();

    const res = await fetch('/api/save-pixels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: state.tex.path,
        image_data_url: dataUrl,
        save_as_new: saveAsNew,
        custom_name: customName,
      }),
    });
    const data = await res.json();
    if (data.error) {
      alert(data.error);
      return;
    }

    const cb = state.callbacks;
    close();
    if (cb && typeof cb.onSaved === 'function') {
      await cb.onSaved(data.new_path, saveAsNew);
    }
  }

  function onKeyDown(event) {
    if (!state.isOpen) return;
    if (event.key === 'Escape') {
      if (state.isSelectingBg) {
        setBgPickingMode(false);
        return;
      }
      if (state.selection) {
        clearSelectionBox();
        return;
      }
      close();
      return;
    }

    const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
    const inInput = activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select';

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) {
        redo();
      } else {
        undo();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      redo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
      if (state.selection) {
        event.preventDefault();
        clearSelectionBox();
      }
      return;
    }

    if (inInput) return;
    if ((event.key === 'Delete' || event.key === 'Backspace') && state.selection) {
      event.preventDefault();
      clearSelectedPixels();
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'b') selectTool('pencil');
    else if (key === 'e') selectTool('eraser');
    else if (key === 'i') selectTool('eyedropper');
    else if (key === 'g') selectTool('bucket');
    else if (key === 'l') selectTool('line');
    else if (key === 'r') selectTool('rect');
    else if (key === 'm') selectTool('select');
  }

  function mountModalHtml() {
    const modal = document.getElementById('pixelEditorModal');
    if (!modal) return;
    const tex = state.tex;
    const isAnim = tex.is_animated || tex.height > tex.width;
    const stem = tex.name.replace(/\.png$/i, '');

    let frameOptions = '<option value="all">Full Strip</option>';
    if (isAnim) {
      for (let i = 0; i < state.frameCount; i += 1) {
        frameOptions += `<option value="${i}">Frame ${i + 1} (${state.fullWidth}x${state.frameSize})</option>`;
      }
    }

    const ic = (name, size = 14) => (window.Icons ? window.Icons.svg(name, size) : '');

    modal.innerHTML = `
      <div class="editor-shell">
        <div class="editor-topbar">
          <div class="inline-row">
            ${ic('pencil', 16)}
            <strong style="color:#fff;">Pixel Art Editor</strong>
            <span class="helper-note">${tex.path}</span>
          </div>
          <div class="inline-row">
            ${isAnim ? `<select id="editorFrameSelect">${frameOptions}</select>` : ''}
            <button type="button" class="secondary btn-icon" id="editorGridToggleBtn">${ic('grid-3x3', 14)}<span>${state.showGrid ? 'Grid: On' : 'Grid: Off'}</span></button>
            <div class="zoom-group">
              <button type="button" id="editorZoomOutBtn" title="Zoom out">${ic('minus', 14)}</button>
              <span class="zoom-label" id="editorZoomLabel">${state.zoom}x</span>
              <button type="button" id="editorZoomInBtn" title="Zoom in">${ic('plus', 14)}</button>
            </div>
            <button type="button" class="secondary btn-icon" id="editorUndoBtn" title="Undo (Ctrl+Z)">${ic('undo-2', 14)}<span>Undo</span></button>
            <button type="button" class="secondary btn-icon" id="editorRedoBtn" title="Redo (Ctrl+Y)">${ic('redo-2', 14)}<span>Redo</span></button>
            <button type="button" class="secondary btn-icon" id="editorCloseBtn">${ic('x', 14)}<span>Close</span></button>
          </div>
        </div>

        <div class="editor-body">
          <div class="editor-tools">
            <button type="button" class="secondary btn-icon editor-tool-btn active" data-tool="pencil" title="Pencil (B)">${ic('pencil', 15)}<span>Pencil (B)</span></button>
            <button type="button" class="secondary btn-icon editor-tool-btn" data-tool="eraser" title="Eraser (E)">${ic('eraser', 15)}<span>Eraser (E)</span></button>
            <button type="button" class="secondary btn-icon editor-tool-btn" data-tool="eyedropper" title="Eyedropper (I)">${ic('pipette', 15)}<span>Picker (I)</span></button>
            <button type="button" class="secondary btn-icon editor-tool-btn" data-tool="bucket" title="Flood Fill (G)">${ic('paint-bucket', 15)}<span>Fill (G)</span></button>
            <button type="button" class="secondary btn-icon editor-tool-btn" data-tool="line" title="Line (L)">${ic('slash', 15)}<span>Line (L)</span></button>
            <button type="button" class="secondary btn-icon editor-tool-btn" data-tool="rect" title="Rectangle (R)">${ic('square', 15)}<span>Rect (R)</span></button>
            <button type="button" class="secondary btn-icon editor-tool-btn" data-tool="select" title="Rectangular Selection (M)">${ic('box-select', 15)}<span>Select (M)</span></button>

            <div class="check-divider"></div>

            <div class="editor-tool-group-label">Transform</div>
            <div class="editor-transform-row">
              <button type="button" class="secondary btn-icon editor-tool-btn" id="editorFlipHBtn" title="Flip Horizontal">${ic('flip-horizontal-2', 14)}<span>Flip H</span></button>
              <button type="button" class="secondary btn-icon editor-tool-btn" id="editorFlipVBtn" title="Flip Vertical">${ic('flip-vertical-2', 14)}<span>Flip V</span></button>
              <button type="button" class="secondary btn-icon editor-tool-btn" id="editorRotateBtn" title="Rotate 90 degrees clockwise">${ic('rotate-cw', 14)}<span>Rotate 90&deg;</span></button>
              <button type="button" class="secondary btn-icon editor-tool-btn" id="editorWrapHalfBtn" title="Shift pixels by 50% (wrap) to inspect and paint tiling seams">${ic('grid-3x3', 14)}<span>Wrap 50%</span></button>
            </div>

            <div id="editorSelectionActions" class="editor-transform-row" style="display:none;">
              <div class="check-divider"></div>
              <div class="editor-tool-group-label" id="editorSelectionLabel">Selection</div>
              <button type="button" class="secondary btn-icon editor-tool-btn" id="editorSelFillBtn" title="Fill selection with active color">${ic('paint-bucket', 14)}<span>Fill Sel</span></button>
              <button type="button" class="secondary btn-icon editor-tool-btn" id="editorSelClearBtn" title="Clear selection to transparent (Del)">${ic('eraser', 14)}<span>Clear Sel</span></button>
              <button type="button" class="secondary btn-icon editor-tool-btn" id="editorSelDeselectBtn" title="Deselect (Esc)">${ic('x', 14)}<span>Deselect</span></button>
            </div>

            <div class="check-divider"></div>

            <div id="editorBrushOptions" class="form-group" style="margin-bottom:0;">
              <label for="editorBrushSelect">Brush size</label>
              <select id="editorBrushSelect">
                <option value="1" ${state.brushSize === 1 ? 'selected' : ''}>1px</option>
                <option value="2" ${state.brushSize === 2 ? 'selected' : ''}>2px</option>
                <option value="3" ${state.brushSize === 3 ? 'selected' : ''}>3px</option>
              </select>
            </div>

            <div id="editorBucketOptions" class="form-group" style="margin-bottom:0; display:none;">
              <label for="editorBucketTol">Fill tolerance: <span id="editorBucketTolVal">${state.bucketTolerance}</span></label>
              <input type="range" id="editorBucketTol" min="0" max="100" value="${state.bucketTolerance}">
            </div>

            <div id="editorRectOptions" class="check-item" style="display:none; padding:4px 0;">
              <input type="checkbox" id="editorRectFilled" ${state.rectFilled ? 'checked' : ''}>
              <label for="editorRectFilled" style="cursor:pointer;">Filled rect</label>
            </div>
          </div>

          <div class="editor-stage" id="editorStage">
            <canvas id="editorCanvas" class="checkerboard"></canvas>
          </div>

          <div class="editor-sidebar">
            <div class="form-group" style="margin-bottom:0;">
              <label>Active Color &amp; Opacity</label>
              <div class="color-picker-row">
                <div class="alpha-preview-swatch checkerboard" title="Active RGBA color preview">
                  <div id="editorColorSwatchFill" style="background:${rgbaToCss(state.activeColor, state.activeAlpha)};"></div>
                </div>
                <input type="color" id="editorColorPicker" value="${state.activeColor}">
                <input type="text" id="editorColorHex" value="${state.activeColor}" maxlength="7" style="flex:1;" placeholder="#rrggbb">
              </div>
              <div class="slider-row" style="margin-top:8px; grid-template-columns: 56px 1fr 40px;">
                <label for="editorAlphaSlider">Opacity</label>
                <input type="range" id="editorAlphaSlider" min="0" max="255" step="1" value="${state.activeAlpha}">
                <span class="slider-value" id="editorAlphaVal">${Math.round((state.activeAlpha / 255) * 100)}%</span>
              </div>
            </div>

            <div>
              <div class="section-title" style="margin-bottom:6px;">Texture Palette</div>
              <div class="mini-palette" id="editorPaletteSwatches"></div>
            </div>

            <div>
              <div class="section-title" style="margin-bottom:6px;">Recent Colors</div>
              <div class="mini-palette" id="editorRecentSwatches"></div>
            </div>

            <details class="protect-box" id="editorBgRemoveBox">
              <summary class="protect-header">
                <span class="btn-icon">${ic('eraser', 14)}<span>Remove Background</span></span>
                ${ic('chevron-down', 14, 'accordion-chevron')}
              </summary>
              <div class="protect-body">
                <div class="color-picker-row">
                  <input type="color" id="editorBgColorPicker" value="${state.bgColor}">
                  <input type="text" id="editorBgColorHex" value="${state.bgColor}" maxlength="7" style="flex:1;" placeholder="#rrggbb">
                </div>
                <button type="button" class="secondary btn-icon" id="editorBgPickBtn" style="width:100%;">${ic('pipette', 14)}<span>Pick from Canvas</span></button>
                <div class="mini-palette" id="editorBgSwatches"></div>
                <div class="form-group" style="margin-bottom:0;">
                  <label for="editorBgModeSelect">Removal mode</label>
                  <select id="editorBgModeSelect" style="width:100%;">
                    <option value="flood" ${state.bgMode === 'flood' ? 'selected' : ''}>Flood fill from edges</option>
                    <option value="global" ${state.bgMode === 'global' ? 'selected' : ''}>Global color match</option>
                  </select>
                </div>
                <div class="slider-row" style="grid-template-columns: 62px 1fr 32px;">
                  <label for="editorBgTolSlider">Tolerance</label>
                  <input type="range" id="editorBgTolSlider" min="0" max="100" step="1" value="${state.bgTolerance}">
                  <span class="slider-value" id="editorBgTolVal">${state.bgTolerance}</span>
                </div>
                <div class="compare-col" style="gap:4px;">
                  <span id="editorBgPreviewInfo">Preview</span>
                  <canvas id="editorBgPreviewCanvas" class="checkerboard editor-bg-preview"></canvas>
                </div>
                <button type="button" class="btn-icon" id="editorBgApplyBtn" style="width:100%;">${ic('eraser', 14)}<span>Apply to Canvas</span></button>
              </div>
            </details>

            <div class="check-divider"></div>

            <div class="form-group" style="margin-bottom:0;">
              <label for="editorCopyNameInput">Copy file name</label>
              <input type="text" id="editorCopyNameInput" value="${stem}_edit.png">
            </div>
            <button type="button" class="btn-icon" id="editorSaveCopyBtn" style="width:100%;">${ic('copy', 14)}<span>Save Copy</span></button>
            <button type="button" class="secondary btn-icon" id="editorOverwriteBtn" style="width:100%;">${ic('save', 14)}<span>Overwrite Original</span></button>
          </div>
        </div>

        <div class="editor-footer">
          <span id="editorStatusInfo" class="helper-note"></span>
          <span class="helper-note">Shortcuts: Ctrl+Z Undo | Ctrl+Y Redo | Esc Close</span>
        </div>
      </div>
    `;

    document.querySelectorAll('.editor-tool-btn[data-tool]').forEach((btn) => {
      btn.onclick = () => selectTool(btn.dataset.tool);
    });

    document.getElementById('editorFlipHBtn').onclick = () => flipRegion('h');
    document.getElementById('editorFlipVBtn').onclick = () => flipRegion('v');
    document.getElementById('editorRotateBtn').onclick = rotate90CW;
    document.getElementById('editorWrapHalfBtn').onclick = wrapHalfOffset;
    document.getElementById('editorSelFillBtn').onclick = fillSelectedPixels;
    document.getElementById('editorSelClearBtn').onclick = clearSelectedPixels;
    document.getElementById('editorSelDeselectBtn').onclick = clearSelectionBox;

    const frameSel = document.getElementById('editorFrameSelect');
    if (frameSel) {
      frameSel.onchange = (e) => {
        state.activeFrame = e.target.value === 'all' ? 'all' : parseInt(e.target.value, 10);
        state.selection = null;
        syncSelectionUi();
        computeActiveViewBounds();
        autoFitZoom();
        renderCanvas();
        updateEditorBgPreview();
      };
    }

    document.getElementById('editorGridToggleBtn').onclick = () => {
      state.showGrid = !state.showGrid;
      const btn = document.getElementById('editorGridToggleBtn');
      const span = btn ? btn.querySelector('span') : null;
      if (span) span.textContent = state.showGrid ? 'Grid: On' : 'Grid: Off';
      renderCanvas();
    };
    document.getElementById('editorZoomOutBtn').onclick = () => {
      state.zoom = Math.max(2, state.zoom - 2);
      updateZoomLabel();
      renderCanvas();
    };
    document.getElementById('editorZoomInBtn').onclick = () => {
      state.zoom = Math.min(48, state.zoom + 2);
      updateZoomLabel();
      renderCanvas();
    };
    document.getElementById('editorUndoBtn').onclick = undo;
    document.getElementById('editorRedoBtn').onclick = redo;
    document.getElementById('editorCloseBtn').onclick = close;
    document.getElementById('editorSaveCopyBtn').onclick = () => savePixels(true);
    document.getElementById('editorOverwriteBtn').onclick = () => savePixels(false);

    document.getElementById('editorBrushSelect').onchange = (e) => {
      state.brushSize = parseInt(e.target.value, 10) || 1;
    };
    document.getElementById('editorBucketTol').oninput = (e) => {
      state.bucketTolerance = parseInt(e.target.value, 10) || 0;
      document.getElementById('editorBucketTolVal').textContent = `${state.bucketTolerance}`;
    };
    document.getElementById('editorRectFilled').onchange = (e) => {
      state.rectFilled = e.target.checked;
    };

    const picker = document.getElementById('editorColorPicker');
    const hexInput = document.getElementById('editorColorHex');
    const alphaSlider = document.getElementById('editorAlphaSlider');
    picker.oninput = () => setActiveColor(picker.value, false);
    picker.onchange = () => setActiveColor(picker.value, true);
    const handleHexInput = () => {
      const norm = normalizeHexColor(hexInput.value);
      if (norm) {
        setActiveColor(norm, true);
      }
    };
    hexInput.oninput = handleHexInput;
    hexInput.onpaste = () => setTimeout(handleHexInput, 0);
    if (alphaSlider) {
      alphaSlider.oninput = () => {
        state.activeAlpha = Math.max(0, Math.min(255, parseInt(alphaSlider.value, 10) || 0));
        updateAlphaPreview();
      };
    }

    const canvas = document.getElementById('editorCanvas');
    canvas.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    canvas.addEventListener('pointerleave', () => {
      state.hoverPt = null;
      renderCanvas();
    });

    // Bind Remove Background inside editor
    const bgPicker = document.getElementById('editorBgColorPicker');
    const bgHex = document.getElementById('editorBgColorHex');
    const bgModeSel = document.getElementById('editorBgModeSelect');
    const bgTol = document.getElementById('editorBgTolSlider');
    const bgTolVal = document.getElementById('editorBgTolVal');
    const bgSwatches = document.getElementById('editorBgSwatches');

    const applyBgColorValue = (hex) => {
      state.bgColor = hex.toLowerCase();
      bgPicker.value = state.bgColor;
      bgHex.value = state.bgColor;
      updateEditorBgPreview();
    };

    if (bgSwatches) {
      bgSwatches.innerHTML = state.palette.slice(0, 12).map((item) => `
        <button type="button" class="mini-swatch" data-hex="${item.hex}" title="${item.hex}" style="background:${item.hex}"></button>
      `).join('');
      bgSwatches.querySelectorAll('.mini-swatch').forEach((btn) => {
        btn.onclick = () => applyBgColorValue(btn.dataset.hex);
      });
    }

    bgPicker.oninput = () => applyBgColorValue(bgPicker.value);
    const handleBgHex = () => {
      const norm = normalizeHexColor(bgHex.value);
      if (norm) applyBgColorValue(norm);
    };
    bgHex.oninput = handleBgHex;
    bgHex.onpaste = () => setTimeout(handleBgHex, 0);
    bgModeSel.onchange = () => {
      state.bgMode = bgModeSel.value;
      updateEditorBgPreview();
    };
    bgTol.oninput = () => {
      state.bgTolerance = parseInt(bgTol.value, 10) || 0;
      if (bgTolVal) bgTolVal.textContent = `${state.bgTolerance}`;
      updateEditorBgPreview();
    };
    document.getElementById('editorBgPickBtn').onclick = () => setBgPickingMode(!state.isSelectingBg);
    document.getElementById('editorBgApplyBtn').onclick = applyEditorBgRemoval;
    document.getElementById('editorBgRemoveBox').addEventListener('toggle', (e) => {
      if (e.target.open) updateEditorBgPreview();
    });

    renderPaletteSwatches();
    renderRecentColors();
    selectTool('pencil');
    updateHistoryButtons();
    syncSelectionUi();
  }

  function open(tex, palette, callbacks) {
    if (!tex) return;
    state.tex = tex;
    state.palette = Array.isArray(palette) ? palette : [];
    state.callbacks = callbacks || {};
    state.activeColor = state.palette.length ? state.palette[0].hex : '#ffffff';
    state.activeAlpha = 255;
    state.showGrid = false;
    state.selection = null;
    state.isSelectingBg = false;
    state.bgColor = state.palette.length ? state.palette[0].hex : '#ffffff';
    state.bgMode = 'flood';
    state.bgTolerance = 0;
    state.recentColors = state.palette.slice(0, 6).map((p) => p.hex);
    state.history = [];
    state.historyIndex = -1;
    state.isDrawing = false;
    state.previewPoints = [];
    state.hoverPt = null;

    const modal = document.getElementById('pixelEditorModal');
    if (!modal) return;

    const img = new Image();
    img.onload = () => {
      state.fullWidth = img.naturalWidth || tex.width || 16;
      state.fullHeight = img.naturalHeight || tex.height || 16;
      state.frameSize = Math.max(1, tex.frame_size || state.fullWidth);
      state.frameCount = Math.max(1, Math.floor(state.fullHeight / state.frameSize));
      state.activeFrame = state.frameCount > 1 ? 0 : 'all';

      const off = document.createElement('canvas');
      off.width = state.fullWidth;
      off.height = state.fullHeight;
      const offCtx = off.getContext('2d');
      offCtx.drawImage(img, 0, 0);
      state.pixels = new Uint8ClampedArray(
        offCtx.getImageData(0, 0, state.fullWidth, state.fullHeight).data,
      );

      computeActiveViewBounds();
      state.isOpen = true;
      modal.classList.add('open');
      mountModalHtml();
      autoFitZoom();
      pushHistory();
      renderCanvas();
      window.addEventListener('keydown', onKeyDown);
    };
    img.onerror = () => {
      alert('Failed to load texture pixels for editing.');
    };
    const encodedPath = tex.path.split('/').map((s) => encodeURIComponent(s)).join('/');
    const wsParam = window.getWorkspaceId ? `&ws=${encodeURIComponent(window.getWorkspaceId())}` : '';
    img.src = `/textures/${encodedPath}?editor_ts=${Date.now()}${wsParam}`;
  }

  function close() {
    state.isOpen = false;
    state.isDrawing = false;
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerup', handlePointerUp);
    const modal = document.getElementById('pixelEditorModal');
    if (modal) {
      modal.classList.remove('open');
      modal.innerHTML = '';
    }
  }

  window.PixelEditor = { open, close };
})();
