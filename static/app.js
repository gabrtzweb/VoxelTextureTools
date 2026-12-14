const STORAGE_KEY = 'voxeltools_state_v1';

let allTextures = [];
let allCategories = [];
let selectedCategories = new Set();
let allSelected = true;
let groupByPrefix = true;
let currentFolder = '';
let isDefaultFolder = true;

let selectedTexture = null;
let donorTexture = null;
let isPickingDonor = false;
let currentPreviewUrl = null;

let multiSelectMode = false;
let multiSelectedPaths = new Set();
let batchTransferMode = 'prefix';
let batchTransferAffix = '';
let batchAffixManual = false;
let batchRenameMode = 'add_prefix';
let batchRenameArg1 = '';
let batchRenameArg2 = '';

// Per-texture tools state (reset when changing selectedTexture)
let swapSourceColor = null;
let swapTargetColor = '#ffffff';
let swapDebounceTimer = null;

let adjState = { hue: 0, saturation: 100, brightness: 100, contrast: 100 };
let adjDebounceTimer = null;

let bgRemoveColor = '#ffffff';
let bgRemoveMode = 'flood';
let bgRemoveTolerance = 0;
let bgRemoveColorInitialized = false;
let isPickingBgPixel = false;
let bgDebounceTimer = null;

let batchBgAuto = true;
let batchBgColor = '#ffffff';
let batchBgMode = 'flood';
let batchBgTolerance = 0;
let batchBgSaveAsNew = true;
let batchBgSuffix = '_nobg';

const openInspectorSections = new Set(['preview', 'organize']);
const openBatchSections = new Set(['batch-organize']);

function ic(name, size = 14, className = '') {
  return window.Icons ? window.Icons.svg(name, size, className) : '';
}

function renderAccordion(id, title, iconName, contentHtml, isOpen, extraClass = '', badge = '') {
  const badgeHtml = badge !== '' ? `<span class="accordion-badge">${escapeHtml(badge)}</span>` : '';
  return `
    <details class="accordion-section ${extraClass}" data-section="${escapeHtml(id)}" ${isOpen ? 'open' : ''}>
      <summary class="accordion-header">
        <span class="accordion-header-left">
          ${ic(iconName, 15)}
          <span>${escapeHtml(title)}</span>
        </span>
        <span class="accordion-header-right">
          ${badgeHtml}
          ${ic('chevron-down', 15, 'accordion-chevron')}
        </span>
      </summary>
      <div class="accordion-body">
        ${contentHtml}
      </div>
    </details>
  `;
}

function bindAccordionState(container, stateSet) {
  container.querySelectorAll('details.accordion-section').forEach((detailsEl) => {
    detailsEl.addEventListener('toggle', () => {
      const key = detailsEl.dataset.section;
      if (!key) return;
      if (detailsEl.open) {
        stateSet.add(key);
      } else {
        stateSet.delete(key);
      }
    });
  });
}

const inspectCache = new Map();
const imageCache = new Map();
const textureVersions = new Map();
const visibleAnimatedCards = new Set();

let zoomSize = 88;
let animTimer = null;
let animFrameIndex = 0;
let animPlaying = true;
let animFps = 8;
let currentFramePx = 16;
let currentAnimFrameIdx = 0;
const compareAnimTimers = new Set();

let protectedTransferColors = new Set();
let batchProtectedColors = new Set();
let excludedDonorColors = new Set();
const openProtectPanels = new Set();

function bindProtectDetailsState(container) {
  if (!container) return;
  container.querySelectorAll('details.protect-box[data-protect-id]').forEach((detailsEl) => {
    detailsEl.addEventListener('toggle', () => {
      const id = detailsEl.dataset.protectId;
      if (!id) return;
      if (detailsEl.open) {
        openProtectPanels.add(id);
      } else {
        openProtectPanels.delete(id);
      }
    });
  });
}

async function loadDonorExcludeSwatches(listId, countLabelId) {
  const listEl = document.getElementById(listId);
  const countEl = document.getElementById(countLabelId);
  if (countEl) {
    countEl.textContent = `Exclude Donor Colors (${excludedDonorColors.size})`;
  }
  if (!listEl) return;

  if (!donorTexture) {
    listEl.innerHTML = '<span class="helper-note">Select a donor texture to exclude colors from its palette.</span>';
    return;
  }

  const targetDonorPath = donorTexture.path;
  listEl.innerHTML = '<span class="helper-note">Loading donor palette...</span>';
  const palette = await getTexturePalette(targetDonorPath).catch(() => []);

  if (!donorTexture || donorTexture.path !== targetDonorPath) return;
  const currentListEl = document.getElementById(listId);
  if (!currentListEl) return;

  if (!palette.length) {
    currentListEl.innerHTML = '<span class="helper-note">Donor has no visible colors.</span>';
    return;
  }

  currentListEl.innerHTML = palette.map((swatch) => {
    const safeHex = escapeHtml(swatch.hex);
    const isExcl = excludedDonorColors.has(swatch.hex);
    return `
      <button type="button" class="protect-swatch ${isExcl ? 'protected' : ''}" data-hex="${safeHex}" title="${swatch.count} px — click to ${isExcl ? 'include' : 'exclude'}">
        <span class="swatch-color" style="background:${safeHex}"></span>
        <span>${safeHex}</span>
      </button>
    `;
  }).join('');

  currentListEl.querySelectorAll('.protect-swatch').forEach((btn) => {
    btn.onclick = () => {
      const hex = btn.dataset.hex;
      if (!hex) return;
      if (excludedDonorColors.has(hex)) {
        excludedDonorColors.delete(hex);
        btn.classList.remove('protected');
      } else {
        excludedDonorColors.add(hex);
        btn.classList.add('protected');
      }
      const lbl = document.getElementById(countLabelId);
      if (lbl) lbl.textContent = `Exclude Donor Colors (${excludedDonorColors.size})`;
      if (!multiSelectMode && selectedTexture && donorTexture) {
        updateColorPreview();
      }
    };
  });
}

function normalizeHexColor(raw) {
  const clean = (raw || '').trim().replace(/^#+/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return `#${clean.toLowerCase()}`;
}

function stopCompareAnimLoops() {
  compareAnimTimers.forEach((timerId) => clearInterval(timerId));
  compareAnimTimers.clear();
}

function mountCompareImages(origSlotEl, previewSlotEl, origUrl, previewUrl, tex) {
  if (!origSlotEl || !previewSlotEl) return;
  const isAnim = tex && (tex.is_animated || tex.height > tex.width);
  if (!isAnim) {
    origSlotEl.innerHTML = `<img class="checkerboard preview-img" src="${origUrl}">`;
    previewSlotEl.innerHTML = `<img class="checkerboard preview-img" src="${previewUrl}">`;
    return;
  }

  const frameW = Math.max(1, tex.width || 16);
  const frameH = Math.max(1, Math.min(currentFramePx || tex.frame_size || frameW, tex.height || frameW));
  const totalFrames = Math.max(1, Math.floor((tex.height || frameH) / frameH));

  const origCanvas = document.createElement('canvas');
  origCanvas.width = frameW;
  origCanvas.height = frameH;
  origCanvas.className = 'checkerboard preview-img';

  const prevCanvas = document.createElement('canvas');
  prevCanvas.width = frameW;
  prevCanvas.height = frameH;
  prevCanvas.className = 'checkerboard preview-img';

  origSlotEl.innerHTML = '';
  origSlotEl.appendChild(origCanvas);
  previewSlotEl.innerHTML = '';
  previewSlotEl.appendChild(prevCanvas);

  const origCtx = origCanvas.getContext('2d');
  const prevCtx = prevCanvas.getContext('2d');
  origCtx.imageSmoothingEnabled = false;
  prevCtx.imageSmoothingEnabled = false;

  const origImg = new Image();
  const prevImg = new Image();
  let frameIdx = 0;

  const drawBoth = () => {
    if (origImg.complete && origImg.naturalWidth > 0) {
      origCtx.clearRect(0, 0, frameW, frameH);
      origCtx.drawImage(origImg, 0, frameIdx * frameH, frameW, frameH, 0, 0, frameW, frameH);
    }
    if (prevImg.complete && prevImg.naturalWidth > 0) {
      prevCtx.clearRect(0, 0, frameW, frameH);
      prevCtx.drawImage(prevImg, 0, frameIdx * frameH, frameW, frameH, 0, 0, frameW, frameH);
    }
  };

  origImg.onload = drawBoth;
  prevImg.onload = drawBoth;
  origImg.src = origUrl;
  prevImg.src = previewUrl;

  if (totalFrames > 1) {
    const intervalMs = Math.max(20, Math.round(1000 / Math.max(1, animFps)));
    const timerId = setInterval(() => {
      if (!origCanvas.isConnected || !prevCanvas.isConnected) {
        clearInterval(timerId);
        compareAnimTimers.delete(timerId);
        return;
      }
      frameIdx = (frameIdx + 1) % totalFrames;
      drawBoth();
    }, intervalMs);
    compareAnimTimers.add(timerId);
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getTextureUrl(path) {
  const version = textureVersions.get(path) || 0;
  const encodedPath = path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return version ? `/textures/${encodedPath}?v=${version}` : `/textures/${encodedPath}`;
}

function invalidateTextureCache(path, bumpVersion = false) {
  inspectCache.delete(path);
  imageCache.delete(path);
  if (bumpVersion) {
    textureVersions.set(path, (textureVersions.get(path) || 0) + 1);
  }
}

function resetEditToolsState() {
  swapSourceColor = null;
  swapTargetColor = '#ffffff';
  adjState = { hue: 0, saturation: 100, brightness: 100, contrast: 100 };
  bgRemoveColor = '#ffffff';
  bgRemoveMode = 'flood';
  bgRemoveTolerance = 0;
  bgRemoveColorInitialized = false;
  isPickingBgPixel = false;
  protectedTransferColors.clear();
  stopCompareAnimLoops();
  if (swapDebounceTimer) {
    clearTimeout(swapDebounceTimer);
    swapDebounceTimer = null;
  }
  if (adjDebounceTimer) {
    clearTimeout(adjDebounceTimer);
    adjDebounceTimer = null;
  }
  if (bgDebounceTimer) {
    clearTimeout(bgDebounceTimer);
    bgDebounceTimer = null;
  }
}

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveState() {
  try {
    const payload = {
      search: document.getElementById('searchInput').value || '',
      allSelected,
      selectedCategories: Array.from(selectedCategories),
      zoomSize,
      groupByPrefix,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

function updateGroupPrefixButton() {
  const btn = document.getElementById('groupPrefixBtn');
  if (!btn) return;
  const iconName = groupByPrefix ? 'layers' : 'layout-grid';
  const label = groupByPrefix ? 'Group: Prefix' : 'Group: Flat';
  btn.innerHTML = `${ic(iconName, 14)}<span>${label}</span>`;
  btn.classList.toggle('active-toggle', groupByPrefix);
}

function togglePrefixGrouping() {
  groupByPrefix = !groupByPrefix;
  updateGroupPrefixButton();
  saveState();
  rebuildGrid();
}

const savedState = loadSavedState();
if (savedState) {
  if (typeof savedState.search === 'string') {
    document.getElementById('searchInput').value = savedState.search;
  }
  if (typeof savedState.zoomSize === 'number') {
    zoomSize = Math.max(56, Math.min(168, savedState.zoomSize));
    document.documentElement.style.setProperty('--card-size', `${zoomSize}px`);
    document.getElementById('zoomLabel').textContent = `${zoomSize}px`;
  }
  allSelected = savedState.allSelected !== false;
  if (Array.isArray(savedState.selectedCategories)) {
    selectedCategories = new Set(savedState.selectedCategories);
  }
  if (typeof savedState.groupByPrefix === 'boolean') {
    groupByPrefix = savedState.groupByPrefix;
  }
}
updateGroupPrefixButton();

const gridObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    const card = entry.target;
    if (entry.isIntersecting) {
      visibleAnimatedCards.add(card);
    } else {
      visibleAnimatedCards.delete(card);
    }
  });
}, {
  root: document.getElementById('textureGrid'),
  rootMargin: '80px',
  threshold: 0.01,
});

setInterval(() => {
  visibleAnimatedCards.forEach((card) => {
    if (!card.isConnected || !card._animState) {
      visibleAnimatedCards.delete(card);
      return;
    }
    const st = card._animState;
    st.frame = (st.frame + 1) % st.totalFrames;
    st.draw();
  });
}, 125);

function loadCachedImage(path) {
  if (imageCache.has(path)) {
    return Promise.resolve(imageCache.get(path));
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      imageCache.set(path, img);
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = getTextureUrl(path);
  });
}

function adjustZoom(delta) {
  zoomSize = Math.max(56, Math.min(168, zoomSize + delta));
  document.documentElement.style.setProperty('--card-size', `${zoomSize}px`);
  document.getElementById('zoomLabel').textContent = `${zoomSize}px`;
  saveState();
}

function toggleCategoryDropdown(event) {
  event.stopPropagation();
  document.getElementById('categoryDropdown').classList.toggle('open');
}

document.addEventListener('click', (event) => {
  const box = document.getElementById('categoryFilterBox');
  if (box && !box.contains(event.target)) {
    document.getElementById('categoryDropdown').classList.remove('open');
  }
});

function renderCategoryDropdown() {
  const dropdown = document.getElementById('categoryDropdown');
  const allChecked = allSelected || selectedCategories.size === allCategories.length;

  let html = `
    <label class="check-item">
      <input type="checkbox" id="catAllCheckbox" ${allChecked ? 'checked' : ''}>
      <strong>All categories</strong>
    </label>
    <div class="check-divider"></div>
  `;

  allCategories.forEach((category) => {
    const checked = allChecked || selectedCategories.has(category);
    const safeCat = escapeHtml(category);
    html += `
      <label class="check-item">
        <input type="checkbox" class="cat-item-checkbox" value="${safeCat}" ${checked ? 'checked' : ''}>
        <span>${safeCat}</span>
      </label>
    `;
  });

  dropdown.innerHTML = html;

  const allCb = document.getElementById('catAllCheckbox');
  const itemCbs = Array.from(dropdown.querySelectorAll('.cat-item-checkbox'));

  allCb.addEventListener('change', () => {
    if (allCb.checked) {
      allSelected = true;
      selectedCategories = new Set(allCategories);
      itemCbs.forEach((cb) => { cb.checked = true; });
    } else {
      allSelected = false;
      selectedCategories.clear();
      itemCbs.forEach((cb) => { cb.checked = false; });
    }
    updateCategoryButtonLabel();
    saveState();
    rebuildGrid();
  });

  itemCbs.forEach((cb) => {
    cb.addEventListener('change', () => {
      if (allSelected) {
        allSelected = false;
        selectedCategories = new Set(allCategories);
      }
      if (cb.checked) {
        selectedCategories.add(cb.value);
      } else {
        selectedCategories.delete(cb.value);
      }

      if (selectedCategories.size === allCategories.length) {
        allSelected = true;
        allCb.checked = true;
      } else {
        allSelected = false;
        allCb.checked = false;
      }
      updateCategoryButtonLabel();
      saveState();
      rebuildGrid();
    });
  });

  updateCategoryButtonLabel();
}

function updateCategoryButtonLabel() {
  const labelEl = document.getElementById('categoryFilterLabel') || document.getElementById('categoryFilterBtn');
  if (!labelEl) return;
  if (allSelected || selectedCategories.size === allCategories.length) {
    labelEl.textContent = 'Categories (All)';
  } else if (selectedCategories.size === 0) {
    labelEl.textContent = 'Categories (None)';
  } else {
    labelEl.textContent = `Categories (${selectedCategories.size})`;
  }
}

function toggleMultiSelectMode(forceState) {
  multiSelectMode = typeof forceState === 'boolean' ? forceState : !multiSelectMode;
  const btn = document.getElementById('multiSelectBtn');
  btn.classList.toggle('active-multi', multiSelectMode);
  document.getElementById('multiBanner').classList.toggle('visible', multiSelectMode);

  if (multiSelectMode && selectedTexture && multiSelectedPaths.size === 0) {
    multiSelectedPaths.add(selectedTexture.path);
  }

  updateMultiBanner();
  rebuildGrid();
  renderInspector();
}

function clearMultiSelection() {
  multiSelectedPaths.clear();
  updateMultiBanner();
  syncCardSelectionClasses();
  syncSectionSelectButtons();
  renderInspector();
}

function toggleTextureInMulti(path) {
  if (multiSelectedPaths.has(path)) {
    multiSelectedPaths.delete(path);
  } else {
    multiSelectedPaths.add(path);
  }
  updateMultiBanner();
  syncCardSelectionClasses();
  syncSectionSelectButtons();
  renderInspector();
}

function toggleSectionSelection(paths) {
  if (!paths || paths.length === 0) return;
  const allInSection = paths.every((p) => multiSelectedPaths.has(p));
  if (allInSection) {
    paths.forEach((p) => multiSelectedPaths.delete(p));
  } else {
    paths.forEach((p) => multiSelectedPaths.add(p));
  }
  updateMultiBanner();
  syncCardSelectionClasses();
  syncSectionSelectButtons();
  renderInspector();
}

function syncSectionSelectButtons() {
  document.querySelectorAll('.section-select-btn').forEach((btn) => {
    const raw = btn.dataset.paths || '';
    const paths = raw ? JSON.parse(raw) : [];
    const allIn = paths.length > 0 && paths.every((p) => multiSelectedPaths.has(p));
    btn.textContent = allIn ? 'Deselect Section' : 'Select Section';
  });
}

function updateMultiBanner() {
  const el = document.getElementById('multiBannerText');
  if (el) {
    el.textContent = `Multi-select active: ${multiSelectedPaths.size} selected. Click cards or checkboxes to select.`;
  }
}

function setPickingDonor(active) {
  isPickingDonor = active;
  document.getElementById('pickingBanner').classList.toggle('visible', active);
  const btn = document.getElementById('pickDonorBtn') || document.getElementById('batchPickDonorBtn');
  if (btn) {
    btn.classList.toggle('active-mode', active);
    btn.innerHTML = `${ic('pipette', 14)}<span>${active ? 'Picking...' : 'Pick from Grid'}</span>`;
  }
}

function clearDonorTexture() {
  donorTexture = null;
  currentPreviewUrl = null;
  excludedDonorColors.clear();
  setPickingDonor(false);
  syncCardSelectionClasses();

  const selectEl = document.getElementById('donorSelect') || document.getElementById('batchDonorSelect');
  const labelEl = document.getElementById('donorPathLabel') || document.getElementById('batchDonorPathLabel');
  const compareEl = document.getElementById('compareContainer');

  if (selectEl) selectEl.value = '';
  if (labelEl) {
    labelEl.textContent = 'Donor: none';
    labelEl.classList.add('none');
  }
  if (compareEl) compareEl.innerHTML = '';

  const useBtn = document.getElementById('useAsDonorBtn');
  if (useBtn) {
    useBtn.classList.remove('active-mode');
    useBtn.innerHTML = `${ic('pipette', 14)}<span>Use as Donor</span>`;
  }
  if (multiSelectMode) {
    if (!batchAffixManual) {
      batchTransferAffix = '';
    }
    updateBatchTransferPreview();
    loadDonorExcludeSwatches('batchDonorExcludeColorsList', 'batchDonorExcludeCountLabel');
  } else {
    loadDonorExcludeSwatches('donorExcludeColorsList', 'donorExcludeCountLabel');
  }
}

function deselectTexture() {
  selectedTexture = null;
  currentPreviewUrl = null;
  resetEditToolsState();
  setPickingDonor(false);
  stopAnimationLoop();
  syncCardSelectionClasses();
  renderInspector();
}

async function loadTextures(forceClearCache = false) {
  if (forceClearCache) {
    inspectCache.clear();
    imageCache.clear();
    allTextures.forEach((t) => {
      textureVersions.set(t.path, (textureVersions.get(t.path) || 0) + 1);
    });
  }

  const res = await fetch('/api/textures');
  const data = await res.json();
  allTextures = data.textures;
  currentFolder = data.current_folder || '';
  isDefaultFolder = data.is_default_folder !== false;
  updateFolderControls();

  const prevCategories = new Set(selectedCategories);
  allCategories = data.categories;

  if (allSelected) {
    selectedCategories = new Set(allCategories);
  } else {
    selectedCategories = new Set([...prevCategories].filter((c) => allCategories.includes(c)));
  }

  const validPaths = new Set(allTextures.map((t) => t.path));
  multiSelectedPaths = new Set([...multiSelectedPaths].filter((p) => validPaths.has(p)));
  if (selectedTexture) {
    selectedTexture = allTextures.find((t) => t.path === selectedTexture.path) || null;
    if (!selectedTexture) {
      resetEditToolsState();
    }
  }
  if (donorTexture) {
    donorTexture = allTextures.find((t) => t.path === donorTexture.path) || null;
  }

  renderCategoryDropdown();
  rebuildGrid();
  renderInspector();
}

function syncCardSelectionClasses() {
  const grid = document.getElementById('textureGrid');
  const cards = grid.querySelectorAll('.texture-card');
  cards.forEach((card) => {
    const p = card.dataset.path;
    card.classList.toggle('active', Boolean(!multiSelectMode && selectedTexture && selectedTexture.path === p));
    card.classList.toggle('multi-selected', Boolean(multiSelectMode && multiSelectedPaths.has(p)));
    card.classList.toggle('donor', Boolean(donorTexture && donorTexture.path === p));

    const cb = card.querySelector('.multi-check');
    if (cb) cb.checked = multiSelectedPaths.has(p);
  });
}

function getPrefixGroup(filename) {
  const base = filename.replace(/\.png$/i, '');
  const underscoreIdx = base.indexOf('_');
  if (underscoreIdx > 0) {
    const rawPrefix = base.slice(0, underscoreIdx).toLowerCase();
    return {
      key: rawPrefix,
      title: rawPrefix.charAt(0).toUpperCase() + rawPrefix.slice(1),
    };
  }
  return {
    key: '_other',
    title: 'Other',
  };
}

function createTextureCard(tex) {
  const card = document.createElement('div');
  card.dataset.path = tex.path;
  const isSelected = !multiSelectMode && selectedTexture && selectedTexture.path === tex.path;
  const isMulti = multiSelectMode && multiSelectedPaths.has(tex.path);
  const isDonor = donorTexture && donorTexture.path === tex.path;

  card.className = 'texture-card'
    + (isSelected ? ' active' : '')
    + (isMulti ? ' multi-selected' : '')
    + (isDonor ? ' donor' : '');

  card.onclick = (e) => {
    if (e.target && e.target.classList.contains('multi-check')) return;
    if (isPickingDonor) {
      chooseDonorTexture(tex);
    } else if (multiSelectMode || e.ctrlKey || e.metaKey) {
      if (!multiSelectMode) {
        toggleMultiSelectMode(true);
      }
      toggleTextureInMulti(tex.path);
    } else {
      selectTexture(tex);
    }
  };

  if (multiSelectMode) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'multi-check';
    cb.checked = multiSelectedPaths.has(tex.path);
    cb.onchange = () => toggleTextureInMulti(tex.path);
    card.appendChild(cb);
  }

  if (tex.is_animated) {
    const badge = document.createElement('span');
    badge.className = 'anim-badge';
    badge.textContent = `${tex.frame_count}f`;
    card.appendChild(badge);

    const canvas = document.createElement('canvas');
    canvas.className = 'grid-anim checkerboard';
    const frameW = tex.width || 16;
    const frameH = tex.frame_size || tex.width || 16;
    const totalFrames = Math.max(1, tex.frame_count || 1);
    canvas.width = frameW;
    canvas.height = frameH;

    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    const state = {
      frame: 0,
      totalFrames,
      draw: () => {},
    };

    loadCachedImage(tex.path).then((img) => {
      if (!img) return;
      state.draw = () => {
        ctx.clearRect(0, 0, frameW, frameH);
        ctx.drawImage(img, 0, state.frame * frameH, frameW, frameH, 0, 0, frameW, frameH);
      };
      state.draw();
    });

    card._animState = state;
    card.appendChild(canvas);
    gridObserver.observe(card);
  } else {
    const img = document.createElement('img');
    img.className = 'checkerboard';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = getTextureUrl(tex.path);
    card.appendChild(img);
  }

  const label = document.createElement('div');
  label.className = 'texture-name';
  label.textContent = tex.name;
  label.title = tex.path;

  card.appendChild(label);
  return card;
}

function rebuildGrid() {
  gridObserver.disconnect();
  visibleAnimatedCards.clear();

  const grid = document.getElementById('textureGrid');
  const rawSearch = document.getElementById('searchInput').value.toLowerCase();
  const searchTerms = rawSearch
    .split(',')
    .map((term) => term.trim())
    .filter(Boolean);
  const showAll = allSelected || selectedCategories.size === allCategories.length;

  const fragment = document.createDocumentFragment();

  const filtered = allTextures
    .filter((tex) => {
      const lowerName = tex.name.toLowerCase();
      const matchesName = searchTerms.length === 0
        || searchTerms.some((term) => lowerName.includes(term));
      const matchesCategory = showAll || selectedCategories.has(tex.category);
      return matchesName && matchesCategory;
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-grid';
    empty.textContent = 'No textures match the active search or category filters.';
    fragment.appendChild(empty);
    grid.innerHTML = '';
    grid.appendChild(fragment);
    return;
  }

  if (!groupByPrefix) {
    const flatGrid = document.createElement('div');
    flatGrid.className = 'prefix-cards';
    filtered.forEach((tex) => flatGrid.appendChild(createTextureCard(tex)));
    fragment.appendChild(flatGrid);
    grid.innerHTML = '';
    grid.appendChild(fragment);
    return;
  }

  // Group dynamically by first prefix (e.g. rock_, tree_, soil_)
  const groupsMap = new Map();
  filtered.forEach((tex) => {
    const grp = getPrefixGroup(tex.name);
    if (!groupsMap.has(grp.key)) {
      groupsMap.set(grp.key, {
        key: grp.key,
        title: grp.title,
        items: [],
      });
    }
    groupsMap.get(grp.key).items.push(tex);
  });

  const sortedGroups = Array.from(groupsMap.values()).sort((a, b) => {
    if (a.key === '_other') return 1;
    if (b.key === '_other') return -1;
    return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  });

  sortedGroups.forEach((group) => {
    const section = document.createElement('section');
    section.className = 'prefix-section';

    const header = document.createElement('div');
    header.className = 'prefix-header';

    const leftEl = document.createElement('div');
    leftEl.className = 'prefix-header-left';

    const titleEl = document.createElement('div');
    titleEl.className = 'prefix-title';
    titleEl.textContent = group.title;

    const countEl = document.createElement('div');
    countEl.className = 'prefix-count';
    countEl.textContent = `${group.items.length}`;

    leftEl.appendChild(titleEl);
    leftEl.appendChild(countEl);
    header.appendChild(leftEl);

    if (multiSelectMode) {
      const rightEl = document.createElement('div');
      rightEl.className = 'prefix-header-right';

      const sectionPaths = group.items.map((t) => t.path);
      const allInSection = sectionPaths.every((p) => multiSelectedPaths.has(p));

      const secBtn = document.createElement('button');
      secBtn.type = 'button';
      secBtn.className = 'secondary section-select-btn';
      secBtn.dataset.paths = JSON.stringify(sectionPaths);
      secBtn.textContent = allInSection ? 'Deselect Section' : 'Select Section';
      secBtn.onclick = () => toggleSectionSelection(sectionPaths);

      rightEl.appendChild(secBtn);
      header.appendChild(rightEl);
    }

    section.appendChild(header);

    const cardsGrid = document.createElement('div');
    cardsGrid.className = 'prefix-cards';
    group.items.forEach((tex) => cardsGrid.appendChild(createTextureCard(tex)));

    section.appendChild(cardsGrid);
    fragment.appendChild(section);
  });

  grid.innerHTML = '';
  grid.appendChild(fragment);
}

function stopAnimationLoop() {
  if (animTimer) {
    clearInterval(animTimer);
    animTimer = null;
  }
}

function setupAnimatedPreview(tex, imgElement) {
  stopAnimationLoop();
  const canvas = document.getElementById('animCanvas');
  const strip = document.getElementById('framesStrip');
  const frameSizeInput = document.getElementById('frameSizeInput');
  const frameInfo = document.getElementById('animFrameInfo');
  const singleCanvas = document.getElementById('previewSingleCanvas');
  const tilingCanvas = document.getElementById('previewTilingCanvas');
  if (!canvas || !strip || !frameSizeInput || !frameInfo) return;

  frameSizeInput.value = tex.frame_size || 16;

  const rebuildFrames = () => {
    stopAnimationLoop();
    animFrameIndex = 0;

    const fSize = Math.max(1, parseInt(frameSizeInput.value, 10) || tex.frame_size || 16);
    currentFramePx = fSize;
    const totalFrames = Math.max(1, Math.floor(tex.height / fSize));
    const frameWidth = tex.width;
    const frameHeight = Math.min(fSize, tex.height);

    canvas.width = frameWidth;
    canvas.height = frameHeight;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    let singleCtx = null;
    if (singleCanvas) {
      singleCanvas.width = frameWidth;
      singleCanvas.height = frameHeight;
      singleCtx = singleCanvas.getContext('2d');
      singleCtx.imageSmoothingEnabled = false;
    }

    let tilingCtx = null;
    if (tilingCanvas) {
      tilingCanvas.width = frameWidth * 3;
      tilingCanvas.height = frameHeight * 3;
      tilingCtx = tilingCanvas.getContext('2d');
      tilingCtx.imageSmoothingEnabled = false;
    }

    strip.innerHTML = '';
    for (let i = 0; i < totalFrames; i++) {
      const thumb = document.createElement('canvas');
      thumb.width = frameWidth;
      thumb.height = frameHeight;
      thumb.className = 'checkerboard';
      const tCtx = thumb.getContext('2d');
      tCtx.imageSmoothingEnabled = false;
      tCtx.drawImage(imgElement, 0, i * frameHeight, frameWidth, frameHeight, 0, 0, frameWidth, frameHeight);
      thumb.onclick = () => {
        animPlaying = false;
        updatePlayButton();
        animFrameIndex = i;
        drawFrame(i);
      };
      strip.appendChild(thumb);
    }

    function drawFrame(idx) {
      currentAnimFrameIdx = idx;
      ctx.clearRect(0, 0, frameWidth, frameHeight);
      ctx.drawImage(imgElement, 0, idx * frameHeight, frameWidth, frameHeight, 0, 0, frameWidth, frameHeight);

      if (singleCtx) {
        singleCtx.clearRect(0, 0, frameWidth, frameHeight);
        singleCtx.drawImage(imgElement, 0, idx * frameHeight, frameWidth, frameHeight, 0, 0, frameWidth, frameHeight);
      }

      if (tilingCtx) {
        tilingCtx.clearRect(0, 0, frameWidth * 3, frameHeight * 3);
        for (let ty = 0; ty < 3; ty += 1) {
          for (let tx = 0; tx < 3; tx += 1) {
            tilingCtx.drawImage(
              imgElement,
              0,
              idx * frameHeight,
              frameWidth,
              frameHeight,
              tx * frameWidth,
              ty * frameHeight,
              frameWidth,
              frameHeight,
            );
          }
        }
      }

      frameInfo.textContent = `Frame ${idx + 1}/${totalFrames} (${frameWidth}x${frameHeight})`;
      Array.from(strip.children).forEach((el, i) => {
        el.style.borderColor = i === idx ? 'var(--accent)' : 'var(--border)';
      });
    }

    drawFrame(0);

    if (animPlaying && totalFrames > 1) {
      const intervalMs = Math.max(20, Math.round(1000 / Math.max(1, animFps)));
      animTimer = setInterval(() => {
        animFrameIndex = (animFrameIndex + 1) % totalFrames;
        drawFrame(animFrameIndex);
      }, intervalMs);
    }
  };

  if (imgElement.complete && imgElement.naturalWidth > 0) {
    rebuildFrames();
  } else {
    imgElement.onload = rebuildFrames;
  }

  frameSizeInput.onchange = rebuildFrames;
  document.getElementById('fpsInput').onchange = (e) => {
    animFps = Math.max(1, parseInt(e.target.value, 10) || 8);
    rebuildFrames();
  };
  document.getElementById('toggleAnimBtn').onclick = () => {
    animPlaying = !animPlaying;
    updatePlayButton();
    rebuildFrames();
  };
}

function updatePlayButton() {
  const btn = document.getElementById('toggleAnimBtn');
  if (!btn) return;
  btn.innerHTML = animPlaying
    ? `${ic('pause', 14)}<span>Pause</span>`
    : `${ic('play', 14)}<span>Play</span>`;
}

async function getTexturePalette(path) {
  if (inspectCache.has(path)) {
    return inspectCache.get(path);
  }
  const res = await fetch(`/api/inspect?path=${encodeURIComponent(path)}`);
  const data = await res.json();
  const palette = data.palette || [];
  inspectCache.set(path, palette);
  return palette;
}

function buildDefaultCopyName(baseTex, donorTex) {
  if (!baseTex) return '';
  const baseStem = baseTex.name.replace(/\.png$/i, '');
  if (!donorTex) return `${baseStem}_copy.png`;
  const donorStem = donorTex.name.replace(/\.png$/i, '');
  return `${baseStem}_${donorStem}.png`;
}

function buildDefaultSuffixName(baseTex, suffix) {
  if (!baseTex) return '';
  const baseStem = baseTex.name.replace(/\.png$/i, '');
  return `${baseStem}_${suffix}.png`;
}

function updateFolderControls() {
  const openBtn = document.getElementById('openFolderBtn');
  const resetBtn = document.getElementById('resetFolderBtn');
  if (openBtn) {
    openBtn.title = currentFolder
      ? `Current folder: ${currentFolder} (click to open another folder)`
      : 'Open a texture folder on your computer';
  }
  if (resetBtn) {
    resetBtn.style.display = isDefaultFolder ? 'none' : '';
  }
}

async function switchFolderResetState() {
  selectedTexture = null;
  donorTexture = null;
  currentPreviewUrl = null;
  multiSelectedPaths.clear();
  allSelected = true;
  selectedCategories.clear();
  resetEditToolsState();
  setPickingDonor(false);
  stopAnimationLoop();
  updateMultiBanner();
  await loadTextures(true);
}

async function openFolderPicker() {
  const res = await fetch('/api/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }
  if (data.cancelled) return;
  await switchFolderResetState();
}

async function resetToDefaultFolder() {
  const res = await fetch('/api/reset-folder', { method: 'POST' });
  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }
  await switchFolderResetState();
}

function getDefaultBatchAffix(mode, donorTex) {
  if (!donorTex) return '';
  const stem = donorTex.name.replace(/\.png$/i, '');
  if (mode === 'prefix') return `${stem}_`;
  if (mode === 'suffix') return `_${stem}`;
  return '';
}

function computeBatchTransferTargetName(texName, mode, affix) {
  const stem = texName.replace(/\.png$/i, '');
  if (mode === 'overwrite') return texName;
  const cleanAffix = (affix || '').trim();
  const effective = cleanAffix || getDefaultBatchAffix(mode, donorTexture);
  if (mode === 'prefix') return `${effective}${stem}.png`;
  return `${stem}${effective}.png`;
}

function computeRenamedFilename(origName, mode, arg1, arg2) {
  const stem = origName.replace(/\.png$/i, '');
  const a1 = (arg1 || '').trim();
  const a2 = (arg2 || '').trim();
  let nextStem = stem;

  if (mode === 'add_prefix') {
    nextStem = a1 ? `${a1}${stem}` : stem;
  } else if (mode === 'remove_prefix') {
    if (a1 && stem.startsWith(a1)) {
      nextStem = stem.slice(a1.length) || stem;
    }
  } else if (mode === 'replace_prefix') {
    if (a1 && stem.startsWith(a1)) {
      nextStem = `${a2}${stem.slice(a1.length)}` || stem;
    }
  } else if (mode === 'add_suffix') {
    nextStem = a1 ? `${stem}${a1}` : stem;
  } else if (mode === 'remove_suffix') {
    if (a1 && stem.endsWith(a1)) {
      nextStem = stem.slice(0, stem.length - a1.length) || stem;
    }
  } else if (mode === 'find_replace') {
    if (a1) {
      nextStem = stem.split(a1).join(a2) || stem;
    }
  }

  return `${nextStem}.png`;
}

function buildBatchRenamePlan(selectedItems) {
  const texByPath = new Map(allTextures.map((t) => [t.path, t]));
  const selectedSet = new Set(selectedItems);
  const existingByDirAndLower = new Set(
    allTextures
      .filter((t) => !selectedSet.has(t.path))
      .map((t) => {
        const dir = t.path.includes('/') ? t.path.slice(0, t.path.lastIndexOf('/')) : '';
        return `${dir}::${t.name.toLowerCase()}`;
      }),
  );

  const plan = selectedItems.map((p) => {
    const tex = texByPath.get(p);
    const oldName = tex ? tex.name : p.split('/').pop();
    const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    const newName = computeRenamedFilename(oldName, batchRenameMode, batchRenameArg1, batchRenameArg2);
    const invalidChars = /[\\/]/.test(newName) || newName === '.png';
    return {
      path: p,
      dir,
      oldName,
      newName,
      targetKey: `${dir}::${newName.toLowerCase()}`,
      changed: newName !== oldName,
      invalidChars,
      collisionReason: '',
    };
  });

  const targetCounts = new Map();
  plan.forEach((row) => {
    targetCounts.set(row.targetKey, (targetCounts.get(row.targetKey) || 0) + 1);
  });

  plan.forEach((row) => {
    if (row.invalidChars) {
      row.collisionReason = 'invalid name';
    } else if (targetCounts.get(row.targetKey) > 1) {
      row.collisionReason = 'duplicate target';
    } else if (row.changed && existingByDirAndLower.has(row.targetKey)) {
      row.collisionReason = 'already exists';
    }
  });

  return plan;
}

function updateBatchTransferPreview() {
  const previewEl = document.getElementById('batchTransferPreview');
  const affixGroup = document.getElementById('batchAffixGroup');
  const affixInput = document.getElementById('batchTransferAffix');
  if (affixGroup) {
    affixGroup.style.display = batchTransferMode === 'overwrite' ? 'none' : 'flex';
  }
  if (affixInput && !batchAffixManual) {
    batchTransferAffix = getDefaultBatchAffix(batchTransferMode, donorTexture);
    affixInput.value = batchTransferAffix;
  }
  if (!previewEl) return;

  const selectedItems = Array.from(multiSelectedPaths);
  if (selectedItems.length === 0) {
    previewEl.textContent = 'Select textures to see output filenames.';
    return;
  }
  if (!donorTexture) {
    previewEl.textContent = 'Choose a donor texture to enable batch color transfer.';
    return;
  }

  const samples = selectedItems.slice(0, 3).map((p) => {
    const oldName = p.split('/').pop();
    const newName = computeBatchTransferTargetName(oldName, batchTransferMode, batchTransferAffix);
    return `${oldName} -> ${newName}`;
  });
  const extra = selectedItems.length > 3 ? ` (+${selectedItems.length - 3} more)` : '';
  previewEl.textContent = `${samples.join(' | ')}${extra}`;
}

function renderBatchRenamePreview() {
  const previewList = document.getElementById('batchRenamePreview');
  const applyBtn = document.getElementById('batchRenameApplyBtn');
  if (!previewList) return;

  const selectedItems = Array.from(multiSelectedPaths);
  if (selectedItems.length === 0) {
    previewList.innerHTML = '<div class="rename-row">No textures selected.</div>';
    if (applyBtn) applyBtn.disabled = true;
    return;
  }

  const plan = buildBatchRenamePlan(selectedItems);
  const hasCollisions = plan.some((r) => Boolean(r.collisionReason));
  const changedCount = plan.filter((r) => r.changed).length;

  previewList.innerHTML = plan.map((row) => {
    const cls = row.collisionReason ? 'collision' : (row.changed ? 'changed' : '');
    const badge = row.collisionReason
      ? `<span class="badge-collision">${escapeHtml(row.collisionReason)}</span>`
      : '';
    return `
      <div class="rename-row ${cls}">
        <span>${escapeHtml(row.oldName)} &rarr; ${escapeHtml(row.newName)}</span>
        ${badge}
      </div>
    `;
  }).join('');

  if (applyBtn) {
    applyBtn.disabled = hasCollisions || changedCount === 0;
  }
}

function syncBatchRenameInputs() {
  const arg1Group = document.getElementById('batchRenameArg1Group');
  const arg2Group = document.getElementById('batchRenameArg2Group');
  const arg1Label = document.getElementById('batchRenameArg1Label');
  const arg2Label = document.getElementById('batchRenameArg2Label');
  const arg1Input = document.getElementById('batchRenameArg1');
  const arg2Input = document.getElementById('batchRenameArg2');
  if (!arg1Group || !arg2Group || !arg1Label || !arg2Label || !arg1Input || !arg2Input) return;

  if (batchRenameMode === 'add_prefix') {
    arg1Label.textContent = 'Prefix to add';
    arg1Input.placeholder = 'e.g. mask_';
    arg2Group.style.display = 'none';
  } else if (batchRenameMode === 'remove_prefix') {
    arg1Label.textContent = 'Prefix to remove';
    arg1Input.placeholder = 'e.g. old_';
    arg2Group.style.display = 'none';
  } else if (batchRenameMode === 'replace_prefix') {
    arg1Label.textContent = 'Current prefix';
    arg1Input.placeholder = 'e.g. rock_';
    arg2Label.textContent = 'New prefix';
    arg2Input.placeholder = 'e.g. stone_';
    arg2Group.style.display = 'flex';
  } else if (batchRenameMode === 'add_suffix') {
    arg1Label.textContent = 'Suffix to add';
    arg1Input.placeholder = 'e.g. _v2';
    arg2Group.style.display = 'none';
  } else if (batchRenameMode === 'remove_suffix') {
    arg1Label.textContent = 'Suffix to remove';
    arg1Input.placeholder = 'e.g. _copy';
    arg2Group.style.display = 'none';
  } else {
    arg1Label.textContent = 'Find text';
    arg1Input.placeholder = 'e.g. moss';
    arg2Label.textContent = 'Replace with';
    arg2Input.placeholder = 'e.g. lichen';
    arg2Group.style.display = 'flex';
  }
}

async function applyBatchColorTransfer() {
  const paths = Array.from(multiSelectedPaths);
  if (paths.length === 0) {
    alert('Select at least one texture first.');
    return;
  }

  const donorPath = donorTexture ? donorTexture.path : document.getElementById('batchDonorSelect').value;
  if (!donorPath) {
    alert('Select a donor texture first.');
    return;
  }

  if (batchTransferMode === 'overwrite') {
    if (!confirm(`Overwrite ${paths.length} selected texture(s) with colors from "${donorPath}"? This cannot be undone.`)) {
      return;
    }
  }

  const affixVal = batchTransferMode === 'overwrite'
    ? ''
    : (document.getElementById('batchTransferAffix').value || '');

  const res = await fetch('/api/batch-transfer-colors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      paths,
      palette_path: donorPath,
      output_mode: batchTransferMode,
      affix: affixVal,
      protected_colors: Array.from(batchProtectedColors),
      excluded_donor_colors: Array.from(excludedDonorColors),
    }),
  });
  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  paths.forEach((p) => invalidateTextureCache(p, batchTransferMode === 'overwrite'));
  (data.processed || []).forEach((item) => invalidateTextureCache(item.new_path, true));

  await loadTextures();

  if (data.errors && data.errors.length > 0) {
    alert(`Transferred ${data.processed.length} item(s), with some issues:\n${data.errors.join('\n')}`);
  }
}

async function applyBatchRename() {
  const selectedItems = Array.from(multiSelectedPaths);
  if (selectedItems.length === 0) return;

  const plan = buildBatchRenamePlan(selectedItems);
  const changed = plan.filter((r) => r.changed);
  if (changed.length === 0) return;
  if (plan.some((r) => Boolean(r.collisionReason))) {
    alert('Resolve filename collisions before applying batch rename.');
    return;
  }

  const res = await fetch('/api/batch-rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      renames: changed.map((r) => ({ path: r.path, new_name: r.newName })),
    }),
  });
  const data = await res.json();
  if (data.error) {
    const details = data.collisions ? `\n${data.collisions.join('\n')}` : '';
    alert(`${data.error}${details}`);
    return;
  }

  const renamedMap = new Map((data.renamed || []).map((r) => [r.old_path, r.new_path]));
  const nextSelection = new Set();
  selectedItems.forEach((p) => {
    invalidateTextureCache(p, true);
    const updatedPath = renamedMap.get(p) || p;
    invalidateTextureCache(updatedPath, true);
    nextSelection.add(updatedPath);
  });
  multiSelectedPaths = nextSelection;
  batchRenameArg1 = '';
  batchRenameArg2 = '';
  updateMultiBanner();
  await loadTextures();
}

async function applyBatchRemoveBg() {
  const paths = Array.from(multiSelectedPaths);
  if (paths.length === 0) {
    alert('Select at least one texture first.');
    return;
  }

  if (!batchBgAuto && !/^#[0-9a-fA-F]{6}$/.test(batchBgColor.trim())) {
    alert('Enter a valid hex color such as #ffffff.');
    return;
  }

  if (!batchBgSaveAsNew) {
    if (!confirm(`Overwrite ${paths.length} selected texture(s) with background removed? This cannot be undone.`)) {
      return;
    }
  }

  const res = await fetch('/api/batch-remove-bg', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      paths,
      bg_color: batchBgAuto ? 'auto' : batchBgColor.trim(),
      mode: batchBgMode,
      tolerance: batchBgTolerance,
      save_as_new: batchBgSaveAsNew,
      suffix: batchBgSuffix || '_nobg',
    }),
  });
  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  paths.forEach((p) => invalidateTextureCache(p, !batchBgSaveAsNew));
  (data.processed || []).forEach((item) => invalidateTextureCache(item.new_path, true));

  await loadTextures();

  if (data.errors && data.errors.length > 0) {
    alert(`Processed ${data.processed.length} item(s), with some issues:\n${data.errors.join('\n')}`);
  }
}

async function loadBatchProtectSwatches(selectedItems) {
  const listEl = document.getElementById('batchProtectColorsList');
  const countEl = document.getElementById('batchProtectCountLabel');
  if (!listEl) return;

  if (countEl) countEl.textContent = `Protect Base Colors (${batchProtectedColors.size})`;

  if (selectedItems.length === 0 && batchProtectedColors.size === 0) {
    listEl.innerHTML = '<span class="helper-note">Select textures to load shared palette swatches.</span>';
    return;
  }

  listEl.innerHTML = '<span class="helper-note">Loading palettes...</span>';
  const samplePaths = selectedItems.slice(0, 20);
  const palettes = await Promise.all(samplePaths.map((p) => getTexturePalette(p).catch(() => [])));

  if (!multiSelectMode) return;
  const currentListEl = document.getElementById('batchProtectColorsList');
  if (!currentListEl) return;

  const totals = new Map();
  palettes.forEach((pal) => {
    pal.forEach((item) => {
      totals.set(item.hex, (totals.get(item.hex) || 0) + (item.count || 1));
    });
  });

  const sortedHexes = Array.from(totals.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 36)
    .map((entry) => entry[0]);

  batchProtectedColors.forEach((hex) => {
    if (!sortedHexes.includes(hex)) sortedHexes.unshift(hex);
  });

  if (sortedHexes.length === 0) {
    currentListEl.innerHTML = '<span class="helper-note">No visible colors detected.</span>';
    return;
  }

  currentListEl.innerHTML = sortedHexes.map((hex) => {
    const safeHex = escapeHtml(hex);
    const isProt = batchProtectedColors.has(hex);
    return `
      <button type="button" class="protect-swatch ${isProt ? 'protected' : ''}" data-hex="${safeHex}" title="Click to ${isProt ? 'unprotect' : 'protect'} ${safeHex}">
        <span class="swatch-color" style="background:${safeHex}"></span>
        <span>${safeHex}</span>
      </button>
    `;
  }).join('');

  currentListEl.querySelectorAll('.protect-swatch').forEach((btn) => {
    btn.onclick = () => {
      const hex = btn.dataset.hex;
      if (!hex) return;
      if (batchProtectedColors.has(hex)) {
        batchProtectedColors.delete(hex);
        btn.classList.remove('protected');
      } else {
        batchProtectedColors.add(hex);
        btn.classList.add('protected');
      }
      const lbl = document.getElementById('batchProtectCountLabel');
      if (lbl) lbl.textContent = `Protect Base Colors (${batchProtectedColors.size})`;
    };
  });
}

async function renderInspector() {
  const panel = document.getElementById('inspectorPanel');

  if (multiSelectMode) {
    stopAnimationLoop();
    const selectedItems = Array.from(multiSelectedPaths);
    const donorOptions = [
      `<option value="" ${!donorTexture ? 'selected' : ''}>-- None (unselected) --</option>`,
      ...allTextures.map((t) => {
        const safePath = escapeHtml(t.path);
        const selectedAttr = donorTexture && donorTexture.path === t.path ? 'selected' : '';
        return `<option value="${safePath}" ${selectedAttr}>${safePath}</option>`;
      }),
    ].join('');

    if (!batchAffixManual) {
      batchTransferAffix = getDefaultBatchAffix(batchTransferMode, donorTexture);
    }

    const organizeBatchHtml = `
      <div class="batch-list">
        ${selectedItems.length
          ? selectedItems.map((p) => `<div>&bull; ${escapeHtml(p)}</div>`).join('')
          : '<div>No textures selected yet.</div>'}
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label for="batchCategoryInput">Move all selected to category (subfolder)</label>
        <input type="text" id="batchCategoryInput" placeholder="e.g. blocks or items/tools">
      </div>
      <button type="button" class="btn-icon" id="batchMoveBtn" style="width:100%" ${selectedItems.length === 0 ? 'disabled' : ''}>
        ${ic('folder-input', 14)}<span>Move Selected Textures</span>
      </button>
    `;

    const batchTransferHtml = `
      <div class="form-group" style="margin-bottom:0;">
        <label for="batchDonorSelect">Donor texture (palette source)</label>
        <select id="batchDonorSelect" style="width:100%">${donorOptions}</select>
        <div class="inline-row" style="margin-top:6px;">
          <button type="button" class="secondary btn-icon ${isPickingDonor ? 'active-mode' : ''}" id="batchPickDonorBtn" style="flex:1">
            ${ic('pipette', 14)}<span>${isPickingDonor ? 'Picking...' : 'Pick from Grid'}</span>
          </button>
          <button type="button" class="secondary btn-icon" id="batchClearDonorBtn">
            ${ic('x', 14)}<span>Clear</span>
          </button>
        </div>
        <div class="donor-tag ${donorTexture ? '' : 'none'}" id="batchDonorPathLabel" style="margin-top:6px;">
          Donor: ${donorTexture ? escapeHtml(donorTexture.path) : 'none'}
        </div>
      </div>

      <div class="form-group" style="margin-bottom:0;">
        <label for="batchTransferMode">Output mode</label>
        <select id="batchTransferMode" style="width:100%">
          <option value="prefix" ${batchTransferMode === 'prefix' ? 'selected' : ''}>Create copies with prefix (e.g. arctic_moss0.png)</option>
          <option value="suffix" ${batchTransferMode === 'suffix' ? 'selected' : ''}>Create copies with suffix (e.g. moss0_arctic.png)</option>
          <option value="overwrite" ${batchTransferMode === 'overwrite' ? 'selected' : ''}>Overwrite original files</option>
        </select>
      </div>

      <div class="form-group" id="batchAffixGroup" style="margin-bottom:0;">
        <label for="batchTransferAffix">${batchTransferMode === 'prefix' ? 'Prefix text' : 'Suffix text'}</label>
        <input type="text" id="batchTransferAffix" value="${escapeHtml(batchTransferAffix)}" placeholder="${batchTransferMode === 'prefix' ? 'e.g. arctic_' : 'e.g. _arctic'}">
      </div>

      <details class="protect-box" data-protect-id="batch-protect-base" ${openProtectPanels.has('batch-protect-base') ? 'open' : ''}>
        <summary class="protect-header">
          <span class="btn-icon">${ic('shield', 14)}<span id="batchProtectCountLabel">Protect Base Colors (${batchProtectedColors.size})</span></span>
          ${ic('chevron-down', 14, 'accordion-chevron')}
        </summary>
        <div class="protect-body">
          <div class="inline-row" style="justify-content:space-between;">
            <span class="helper-note">Keep base colors untouched during transfer.</span>
            <button type="button" class="secondary" id="clearBatchProtectedBtn" style="padding:2px 8px; font-size:11px;">Clear</button>
          </div>
          <div class="inline-row">
            <input type="text" id="batchProtectHexInput" placeholder="Add hex (e.g. 6b4226)" maxlength="7" style="flex:1;">
            <button type="button" class="secondary" id="batchProtectAddBtn" style="padding:6px 10px;">Add</button>
          </div>
          <div class="palette-list" id="batchProtectColorsList"></div>
        </div>
      </details>

      <details class="protect-box" data-protect-id="batch-exclude-donor" ${openProtectPanels.has('batch-exclude-donor') ? 'open' : ''}>
        <summary class="protect-header">
          <span class="btn-icon">${ic('filter', 14)}<span id="batchDonorExcludeCountLabel">Exclude Donor Colors (${excludedDonorColors.size})</span></span>
          ${ic('chevron-down', 14, 'accordion-chevron')}
        </summary>
        <div class="protect-body">
          <div class="inline-row" style="justify-content:space-between;">
            <span class="helper-note">Skip specific colors from the donor texture.</span>
            <button type="button" class="secondary" id="clearBatchDonorExcludeBtn" style="padding:2px 8px; font-size:11px;">Clear</button>
          </div>
          <div class="palette-list" id="batchDonorExcludeColorsList"></div>
        </div>
      </details>

      <div class="helper-note" id="batchTransferPreview"></div>
      <button type="button" class="btn-icon" id="batchTransferApplyBtn" style="width:100%" ${selectedItems.length === 0 || !donorTexture ? 'disabled' : ''}>
        ${ic('arrow-left-right', 14)}<span>Transfer Colors to Selected (${selectedItems.length})</span>
      </button>
    `;

    const batchRenameHtml = `
      <div class="form-group" style="margin-bottom:0;">
        <label for="batchRenameMode">Rename operation</label>
        <select id="batchRenameMode" style="width:100%">
          <option value="add_prefix" ${batchRenameMode === 'add_prefix' ? 'selected' : ''}>Add prefix (e.g. mask_moss)</option>
          <option value="remove_prefix" ${batchRenameMode === 'remove_prefix' ? 'selected' : ''}>Remove prefix</option>
          <option value="replace_prefix" ${batchRenameMode === 'replace_prefix' ? 'selected' : ''}>Replace prefix</option>
          <option value="add_suffix" ${batchRenameMode === 'add_suffix' ? 'selected' : ''}>Add suffix</option>
          <option value="remove_suffix" ${batchRenameMode === 'remove_suffix' ? 'selected' : ''}>Remove suffix</option>
          <option value="find_replace" ${batchRenameMode === 'find_replace' ? 'selected' : ''}>Find &amp; replace</option>
        </select>
      </div>

      <div class="form-group" id="batchRenameArg1Group" style="margin-bottom:0;">
        <label id="batchRenameArg1Label" for="batchRenameArg1">Prefix to add</label>
        <input type="text" id="batchRenameArg1" value="${escapeHtml(batchRenameArg1)}">
      </div>

      <div class="form-group" id="batchRenameArg2Group" style="margin-bottom:0; display:none;">
        <label id="batchRenameArg2Label" for="batchRenameArg2">Replace with</label>
        <input type="text" id="batchRenameArg2" value="${escapeHtml(batchRenameArg2)}">
      </div>

      <div class="rename-preview-list" id="batchRenamePreview"></div>
      <button type="button" class="btn-icon" id="batchRenameApplyBtn" style="width:100%" disabled>
        ${ic('text-cursor-input', 14)}<span>Apply Batch Rename</span>
      </button>
    `;

    const batchRemoveBgHtml = `
      <label class="check-item" style="padding:2px 0;">
        <input type="checkbox" id="batchBgAutoCheck" ${batchBgAuto ? 'checked' : ''}>
        <span>Auto-detect border color per texture</span>
      </label>
      <div class="color-picker-row" id="batchBgCustomRow" style="display:${batchBgAuto ? 'none' : 'flex'};">
        <input type="color" id="batchBgPicker" value="${escapeHtml(batchBgColor)}">
        <input type="text" id="batchBgHex" value="${escapeHtml(batchBgColor)}" maxlength="7" style="width:92px;">
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label for="batchBgMode">Removal mode</label>
        <select id="batchBgMode" style="width:100%">
          <option value="flood" ${batchBgMode === 'flood' ? 'selected' : ''}>Flood fill from edges (keep interior details)</option>
          <option value="global" ${batchBgMode === 'global' ? 'selected' : ''}>Global color match (all matching pixels)</option>
        </select>
      </div>
      <div class="slider-row">
        <label for="batchBgTol">Tolerance</label>
        <input type="range" id="batchBgTol" min="0" max="100" step="1" value="${batchBgTolerance}">
        <span class="slider-value" id="batchBgTolVal">${batchBgTolerance}</span>
      </div>
      <label class="check-item" style="padding:2px 0;">
        <input type="checkbox" id="batchBgCopyCheck" ${batchBgSaveAsNew ? 'checked' : ''}>
        <span>Save as copies (suffix: _nobg)</span>
      </label>
      <button type="button" class="btn-icon" id="batchBgApplyBtn" style="width:100%" ${selectedItems.length === 0 ? 'disabled' : ''}>
        ${ic('eraser', 14)}<span>Remove Background on Selected (${selectedItems.length})</span>
      </button>
    `;

    const batchDeleteHtml = `
      <button type="button" class="danger btn-icon" id="batchDeleteBtn" style="width:100%" ${selectedItems.length === 0 ? 'disabled' : ''}>
        ${ic('trash-2', 14)}<span>Delete Selected Textures (${selectedItems.length})</span>
      </button>
    `;

    panel.innerHTML = `
      <div class="batch-stack">
        ${renderAccordion('batch-organize', 'Organize Files', 'folder-input', organizeBatchHtml, openBatchSections.has('batch-organize'), '', `${selectedItems.length} selected`)}
        ${renderAccordion('batch-transfer', 'Batch Color Transfer', 'arrow-left-right', batchTransferHtml, openBatchSections.has('batch-transfer'))}
        ${renderAccordion('batch-rename', 'Batch Rename', 'text-cursor-input', batchRenameHtml, openBatchSections.has('batch-rename'))}
        ${renderAccordion('batch-remove-bg', 'Batch Remove Background', 'eraser', batchRemoveBgHtml, openBatchSections.has('batch-remove-bg'))}
        ${renderAccordion('batch-delete', 'Delete Selected', 'trash-2', batchDeleteHtml, openBatchSections.has('batch-delete'), 'danger-accordion')}
      </div>
    `;
    bindAccordionState(panel, openBatchSections);

    document.getElementById('batchMoveBtn').onclick = applyBatchOrganization;
    document.getElementById('batchDeleteBtn').onclick = deleteSelectedBatch;
    document.getElementById('batchDonorSelect').onchange = (e) => onDonorSelectChange(e.target.value);
    document.getElementById('batchPickDonorBtn').onclick = () => setPickingDonor(!isPickingDonor);
    document.getElementById('batchClearDonorBtn').onclick = clearDonorTexture;
    document.getElementById('batchTransferMode').onchange = (e) => {
      batchTransferMode = e.target.value;
      batchAffixManual = false;
      const affixLabel = document.querySelector('#batchAffixGroup label');
      if (affixLabel) affixLabel.textContent = batchTransferMode === 'prefix' ? 'Prefix text' : 'Suffix text';
      const affixInput = document.getElementById('batchTransferAffix');
      if (affixInput) affixInput.placeholder = batchTransferMode === 'prefix' ? 'e.g. arctic_' : 'e.g. _arctic';
      updateBatchTransferPreview();
    };
    document.getElementById('batchTransferAffix').oninput = (e) => {
      batchAffixManual = true;
      batchTransferAffix = e.target.value;
      updateBatchTransferPreview();
    };
    document.getElementById('batchTransferApplyBtn').onclick = applyBatchColorTransfer;

    const addBatchProtectedHex = () => {
      const input = document.getElementById('batchProtectHexInput');
      if (!input) return;
      const norm = normalizeHexColor(input.value);
      if (!norm) {
        alert('Enter a valid 6-digit hex color (e.g. 6b4226 or #6b4226).');
        return;
      }
      batchProtectedColors.add(norm);
      input.value = '';
      loadBatchProtectSwatches(selectedItems);
    };
    document.getElementById('batchProtectAddBtn').onclick = addBatchProtectedHex;
    document.getElementById('batchProtectHexInput').onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addBatchProtectedHex();
      }
    };
    document.getElementById('clearBatchProtectedBtn').onclick = () => {
      batchProtectedColors.clear();
      loadBatchProtectSwatches(selectedItems);
    };
    document.getElementById('clearBatchDonorExcludeBtn').onclick = () => {
      excludedDonorColors.clear();
      loadDonorExcludeSwatches('batchDonorExcludeColorsList', 'batchDonorExcludeCountLabel');
    };
    bindProtectDetailsState(panel);

    document.getElementById('batchRenameMode').onchange = (e) => {
      batchRenameMode = e.target.value;
      syncBatchRenameInputs();
      renderBatchRenamePreview();
    };
    document.getElementById('batchRenameArg1').oninput = (e) => {
      batchRenameArg1 = e.target.value;
      renderBatchRenamePreview();
    };
    document.getElementById('batchRenameArg2').oninput = (e) => {
      batchRenameArg2 = e.target.value;
      renderBatchRenamePreview();
    };
    document.getElementById('batchRenameApplyBtn').onclick = applyBatchRename;

    document.getElementById('batchBgAutoCheck').onchange = (e) => {
      batchBgAuto = e.target.checked;
      document.getElementById('batchBgCustomRow').style.display = batchBgAuto ? 'none' : 'flex';
    };
    document.getElementById('batchBgPicker').oninput = (e) => {
      batchBgColor = e.target.value;
      document.getElementById('batchBgHex').value = batchBgColor;
    };
    const handleBatchHex = () => {
      const norm = normalizeHexColor(document.getElementById('batchBgHex').value);
      if (norm) {
        batchBgColor = norm;
        document.getElementById('batchBgHex').value = norm;
        document.getElementById('batchBgPicker').value = norm;
      }
    };
    document.getElementById('batchBgHex').oninput = handleBatchHex;
    document.getElementById('batchBgHex').onpaste = () => setTimeout(handleBatchHex, 0);
    document.getElementById('batchBgMode').onchange = (e) => {
      batchBgMode = e.target.value;
    };
    document.getElementById('batchBgTol').oninput = (e) => {
      batchBgTolerance = parseInt(e.target.value, 10) || 0;
      document.getElementById('batchBgTolVal').textContent = `${batchBgTolerance}`;
    };
    document.getElementById('batchBgCopyCheck').onchange = (e) => {
      batchBgSaveAsNew = e.target.checked;
    };
    document.getElementById('batchBgApplyBtn').onclick = applyBatchRemoveBg;

    updateBatchTransferPreview();
    syncBatchRenameInputs();
    renderBatchRenamePreview();
    loadBatchProtectSwatches(selectedItems);
    loadDonorExcludeSwatches('batchDonorExcludeColorsList', 'batchDonorExcludeCountLabel');
    return;
  }

  if (!selectedTexture) {
    stopAnimationLoop();
    panel.innerHTML = '<div class="empty-state">Select a texture from the grid to inspect, organize, animate, edit colors, or delete.</div>';
    return;
  }

  const tex = selectedTexture;
  const palette = await getTexturePalette(tex.path);
  if (!selectedTexture || selectedTexture.path !== tex.path) return;

  const imgUrl = getTextureUrl(tex.path);

  const donorOptions = [
    `<option value="" ${!donorTexture ? 'selected' : ''}>-- None (unselected) --</option>`,
    ...allTextures.map((t) => {
      const safePath = escapeHtml(t.path);
      const selectedAttr = donorTexture && donorTexture.path === t.path ? 'selected' : '';
      return `<option value="${safePath}" ${selectedAttr}>${safePath}</option>`;
    }),
  ].join('');

  const paletteHtml = palette.map((swatch) => {
    const safeHex = escapeHtml(swatch.hex);
    const isSel = swapSourceColor === swatch.hex;
    return `
      <button type="button" class="swatch ${isSel ? 'selected' : ''}" data-hex="${safeHex}" title="${swatch.count} px — click to swap">
        <span class="swatch-color" style="background:${safeHex}"></span>
        <span>${safeHex}</span>
      </button>
    `;
  }).join('');

  const showAnimSection = tex.is_animated || tex.height > tex.width;
  const defaultCopyName = buildDefaultCopyName(tex, donorTexture);
  const defaultSwapName = buildDefaultSuffixName(tex, 'swap');
  const defaultAdjName = buildDefaultSuffixName(tex, 'adj');
  const defaultNoBgName = buildDefaultSuffixName(tex, 'nobg');

  if (!bgRemoveColorInitialized) {
    bgRemoveColor = palette.length ? palette[0].hex : '#ffffff';
    bgRemoveColorInitialized = true;
  }

  const bgSwatchesHtml = palette.slice(0, 12).map((swatch) => {
    const safeHex = escapeHtml(swatch.hex);
    return `<button type="button" class="mini-swatch bg-quick-swatch" data-hex="${safeHex}" title="Set background color ${safeHex}" style="background:${safeHex}"></button>`;
  }).join('');

  const isCurrentDonor = Boolean(donorTexture && donorTexture.path === tex.path);

  const organizeHtml = `
    <div class="form-group" style="margin-bottom:0;">
      <label for="editName">File name</label>
      <input type="text" id="editName" value="${escapeHtml(tex.name)}">
    </div>
    <div class="form-group" style="margin-bottom:0;">
      <label for="editCategory">Category (subfolder)</label>
      <input type="text" id="editCategory" value="${escapeHtml(tex.category)}" placeholder="e.g. blocks/wood">
    </div>
    <button type="button" class="btn-icon" id="saveOrgBtn" style="width:100%">
      ${ic('save', 14)}<span>Save Organization</span>
    </button>
  `;

  stopCompareAnimLoops();
  const previewHtml = `
    <div class="preview-row">
      ${showAnimSection ? `
        <img id="baseSourceImg" src="${imgUrl}" style="display:none;">
        <canvas id="previewSingleCanvas" class="single-preview checkerboard" title="Animated single-frame preview"></canvas>
        <canvas id="previewTilingCanvas" class="tiling-grid checkerboard" style="display:block; background:#121214;" title="Animated 3x3 tiling preview"></canvas>
      ` : `
        <img id="baseSourceImg" class="single-preview checkerboard" src="${imgUrl}">
        <div class="tiling-grid checkerboard">
          ${Array(9).fill(`<div style="background-image:url('${imgUrl}')"></div>`).join('')}
        </div>
      `}
      <div style="font-size:12px; color:var(--muted);">
        <div><strong style="color:#fff">${tex.width}x${tex.height}</strong> px</div>
        <div style="margin-top:4px;">Folder: ${escapeHtml(tex.category)}</div>
        <div style="margin-top:4px;">${tex.is_animated ? `Animated (${tex.frame_count} frames)` : 'Static texture'}</div>
      </div>
    </div>

    ${showAnimSection ? `
      <div class="anim-controls">
        <div class="anim-bar">
          <canvas id="animCanvas" class="anim-canvas checkerboard"></canvas>
          <div style="display:flex; flex-direction:column; gap:6px; flex:1;">
            <div id="animFrameInfo" style="color:#fff; font-weight:600;"></div>
            <div class="inline-row">
              <button type="button" class="secondary btn-icon" id="toggleAnimBtn">
                ${animPlaying ? `${ic('pause', 14)}<span>Pause</span>` : `${ic('play', 14)}<span>Play</span>`}
              </button>
              <label for="fpsInput">FPS:</label>
              <input type="number" id="fpsInput" value="${animFps}" min="1" max="60">
            </div>
            <div class="inline-row">
              <label for="frameSizeInput">Frame px:</label>
              <input type="number" id="frameSizeInput" value="${tex.frame_size}" min="1" max="512">
            </div>
          </div>
        </div>
        <div class="frames-strip" id="framesStrip"></div>
      </div>
    ` : ''}
  `;

  const paletteSectionHtml = `
    <div class="palette-list" id="paletteList">${paletteHtml || '<span style="font-size:12px;color:var(--muted)">Transparent</span>'}</div>
    <div class="helper-note">Click a palette swatch to replace all matching pixels.</div>
    <div id="colorSwapBox" class="tool-card" style="display:${swapSourceColor ? 'flex' : 'none'}; margin-top:0;"></div>
  `;

  const colorAdjHtml = `
    <div class="slider-row">
      <label for="adjHue">Hue</label>
      <input type="range" id="adjHue" min="-180" max="180" step="1" value="${adjState.hue}">
      <span class="slider-value" id="adjHueVal">${adjState.hue}&deg;</span>
    </div>
    <div class="slider-row">
      <label for="adjSat">Saturation</label>
      <input type="range" id="adjSat" min="0" max="200" step="1" value="${adjState.saturation}">
      <span class="slider-value" id="adjSatVal">${adjState.saturation}%</span>
    </div>
    <div class="slider-row">
      <label for="adjBright">Brightness</label>
      <input type="range" id="adjBright" min="0" max="200" step="1" value="${adjState.brightness}">
      <span class="slider-value" id="adjBrightVal">${adjState.brightness}%</span>
    </div>
    <div class="slider-row">
      <label for="adjContrast">Contrast</label>
      <input type="range" id="adjContrast" min="0" max="200" step="1" value="${adjState.contrast}">
      <span class="slider-value" id="adjContrastVal">${adjState.contrast}%</span>
    </div>

    <div id="adjCompareContainer"></div>

    <div class="form-group" style="margin-bottom:0;">
      <label for="adjCopyNameInput">Copy file name</label>
      <input type="text" id="adjCopyNameInput" value="${escapeHtml(defaultAdjName)}">
    </div>
    <div class="inline-row">
      <button type="button" class="btn-icon" id="adjCopyBtn" style="flex:1">${ic('copy', 14)}<span>Create Copy</span></button>
      <button type="button" class="secondary btn-icon" id="adjOverwriteBtn">${ic('save', 14)}<span>Overwrite</span></button>
      <button type="button" class="secondary btn-icon" id="adjResetBtn">${ic('rotate-ccw', 14)}<span>Reset</span></button>
    </div>
  `;

  const protectSwatchesHtml = palette.map((swatch) => {
    const safeHex = escapeHtml(swatch.hex);
    const isProt = protectedTransferColors.has(swatch.hex);
    return `
      <button type="button" class="protect-swatch ${isProt ? 'protected' : ''}" data-hex="${safeHex}" title="${swatch.count} px — click to ${isProt ? 'unprotect' : 'protect'}">
        <span class="swatch-color" style="background:${safeHex}"></span>
        <span>${safeHex}</span>
      </button>
    `;
  }).join('');

  const transferHtml = `
    <div class="form-group" style="margin-bottom:0;">
      <label for="donorSelect">Pull color palette from:</label>
      <select id="donorSelect" style="width:100%">${donorOptions}</select>
      <div class="inline-row" style="margin-top:6px;">
        <button type="button" class="secondary btn-icon ${isPickingDonor ? 'active-mode' : ''}" id="pickDonorBtn" style="flex:1">
          ${ic('pipette', 14)}<span>${isPickingDonor ? 'Picking...' : 'Pick from Grid'}</span>
        </button>
        <button type="button" class="secondary btn-icon" id="clearDonorBtn">${ic('x', 14)}<span>Clear</span></button>
      </div>
      <div class="donor-tag ${donorTexture ? '' : 'none'}" id="donorPathLabel" style="margin-top:6px;">
        Donor: ${donorTexture ? escapeHtml(donorTexture.path) : 'none'}
      </div>
    </div>

    ${palette.length ? `
      <details class="protect-box" data-protect-id="single-protect-base" ${openProtectPanels.has('single-protect-base') ? 'open' : ''}>
        <summary class="protect-header">
          <span class="btn-icon">${ic('shield', 14)}<span id="singleProtectCountLabel">Protect Base Colors (${protectedTransferColors.size})</span></span>
          ${ic('chevron-down', 14, 'accordion-chevron')}
        </summary>
        <div class="protect-body">
          <div class="inline-row" style="justify-content:space-between;">
            <span class="helper-note">Keep base colors untouched during transfer (e.g. dirt edges).</span>
            <button type="button" class="secondary" id="clearProtectedBtn" style="padding:2px 8px; font-size:11px;">Clear</button>
          </div>
          <div class="palette-list" id="protectColorsList">${protectSwatchesHtml}</div>
        </div>
      </details>
    ` : ''}

    <details class="protect-box" data-protect-id="single-exclude-donor" ${openProtectPanels.has('single-exclude-donor') ? 'open' : ''}>
      <summary class="protect-header">
        <span class="btn-icon">${ic('filter', 14)}<span id="donorExcludeCountLabel">Exclude Donor Colors (${excludedDonorColors.size})</span></span>
        ${ic('chevron-down', 14, 'accordion-chevron')}
      </summary>
      <div class="protect-body">
        <div class="inline-row" style="justify-content:space-between;">
          <span class="helper-note">Skip specific colors from the donor texture.</span>
          <button type="button" class="secondary" id="clearDonorExcludeBtn" style="padding:2px 8px; font-size:11px;">Clear</button>
        </div>
        <div class="palette-list" id="donorExcludeColorsList"></div>
      </div>
    </details>

    <div id="compareContainer"></div>

    <div class="form-group" style="margin-bottom:0;">
      <label for="copyNameInput">Copy file name</label>
      <input type="text" id="copyNameInput" value="${escapeHtml(defaultCopyName)}" placeholder="e.g. rock_moss.png">
    </div>

    <div style="display:flex; gap:8px;">
      <button type="button" class="btn-icon" id="transferCopyBtn" style="flex:1">${ic('copy', 14)}<span>Create Copy</span></button>
      <button type="button" class="secondary btn-icon" id="transferOverwriteBtn">${ic('save', 14)}<span>Overwrite</span></button>
    </div>
  `;

  const removeBgHtml = `
    <div class="color-picker-row">
      <input type="color" id="bgRemoveColor" value="${escapeHtml(bgRemoveColor)}">
      <input type="text" id="bgRemoveHex" value="${escapeHtml(bgRemoveColor)}" maxlength="7" style="width:92px;">
      <button type="button" class="secondary btn-icon ${isPickingBgPixel ? 'active-mode' : ''}" id="bgPickFromPreviewBtn" style="flex:1;">
        ${ic('pipette', 14)}<span>${isPickingBgPixel ? 'Click Preview...' : 'Pick from Preview'}</span>
      </button>
    </div>

    ${bgSwatchesHtml ? `<div class="mini-palette">${bgSwatchesHtml}</div>` : ''}

    <div class="form-group" style="margin-bottom:0;">
      <label for="bgRemoveMode">Removal mode</label>
      <select id="bgRemoveMode" style="width:100%">
        <option value="flood" ${bgRemoveMode === 'flood' ? 'selected' : ''}>Flood fill from edges (keep interior details)</option>
        <option value="global" ${bgRemoveMode === 'global' ? 'selected' : ''}>Global color match (all matching pixels)</option>
      </select>
    </div>

    <div class="slider-row">
      <label for="bgRemoveTolerance">Tolerance</label>
      <input type="range" id="bgRemoveTolerance" min="0" max="100" step="1" value="${bgRemoveTolerance}">
      <span class="slider-value" id="bgRemoveTolVal">${bgRemoveTolerance}</span>
    </div>

    <div id="bgRemoveCompareContainer"></div>

    <div class="form-group" style="margin-bottom:0;">
      <label for="bgRemoveCopyNameInput">Copy file name</label>
      <input type="text" id="bgRemoveCopyNameInput" value="${escapeHtml(defaultNoBgName)}">
    </div>
    <div class="inline-row">
      <button type="button" class="btn-icon" id="bgRemoveCopyBtn" style="flex:1">${ic('copy', 14)}<span>Create Copy</span></button>
      <button type="button" class="secondary btn-icon" id="bgRemoveOverwriteBtn">${ic('save', 14)}<span>Overwrite</span></button>
    </div>
  `;

  const deleteHtml = `
    <button type="button" class="danger btn-icon" id="deleteSingleBtn" style="width:100%">
      ${ic('trash-2', 14)}<span>Delete Texture</span>
    </button>
  `;

  panel.innerHTML = `
    <div class="inspector-top">
      <div style="font-size:13px; font-weight:700; color:#fff; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1;" title="${escapeHtml(tex.path)}">
        ${escapeHtml(tex.name)}
      </div>
      <div class="inline-row">
        <button type="button" class="btn-icon" id="editPixelsBtn" title="Open built-in Pixel Art Editor">
          ${ic('pencil', 14)}<span>Edit Pixels</span>
        </button>
        <button type="button" class="secondary btn-icon ${isCurrentDonor ? 'active-mode' : ''}" id="useAsDonorBtn" title="Set this texture as the active color transfer donor">
          ${ic('pipette', 14)}<span>${isCurrentDonor ? 'Active Donor' : 'Use as Donor'}</span>
        </button>
        <button type="button" class="secondary btn-icon" id="deselectBtn" title="Deselect texture">
          ${ic('x', 14)}<span>Deselect</span>
        </button>
      </div>
    </div>

    ${renderAccordion('preview', 'Preview & Tiling (3x3)', 'eye', previewHtml, openInspectorSections.has('preview'), '', `${tex.width}x${tex.height}`)}
    ${renderAccordion('organize', 'Organize Files', 'folder-open', organizeHtml, openInspectorSections.has('organize'))}
    ${renderAccordion('palette', 'Detected Palette & Color Swap', 'palette', paletteSectionHtml, openInspectorSections.has('palette'), '', `${palette.length}`)}
    ${renderAccordion('adjust', 'Color Adjustments', 'sliders-horizontal', colorAdjHtml, openInspectorSections.has('adjust'))}
    ${renderAccordion('transfer', 'Transfer Colors (Gradient Map)', 'arrow-left-right', transferHtml, openInspectorSections.has('transfer'))}
    ${renderAccordion('remove-bg', 'Remove Background', 'eraser', removeBgHtml, openInspectorSections.has('remove-bg'))}
    ${renderAccordion('delete', 'Delete Texture', 'trash-2', deleteHtml, openInspectorSections.has('delete'), 'danger-accordion')}
  `;
  bindAccordionState(panel, openInspectorSections);

  document.getElementById('deselectBtn').onclick = deselectTexture;
  document.getElementById('editPixelsBtn').onclick = () => {
    if (window.PixelEditor) {
      window.PixelEditor.open(tex, palette, {
        onSaved: async (newPath, saveAsNew) => {
          invalidateTextureCache(tex.path, !saveAsNew);
          invalidateTextureCache(newPath, !saveAsNew);
          resetEditToolsState();
          await loadTextures();
          const updated = allTextures.find((t) => t.path === newPath);
          if (updated) selectTexture(updated);
        },
      });
    }
  };
  document.getElementById('useAsDonorBtn').onclick = () => chooseDonorTexture(tex);
  document.getElementById('donorSelect').onchange = (e) => onDonorSelectChange(e.target.value);
  document.getElementById('pickDonorBtn').onclick = () => setPickingDonor(!isPickingDonor);
  document.getElementById('clearDonorBtn').onclick = clearDonorTexture;
  document.getElementById('transferCopyBtn').onclick = () => applyColorTransfer(true);
  document.getElementById('transferOverwriteBtn').onclick = () => applyColorTransfer(false);
  document.getElementById('saveOrgBtn').onclick = saveOrganization;
  document.getElementById('deleteSingleBtn').onclick = deleteCurrentTexture;

  const protectListEl = document.getElementById('protectColorsList');
  if (protectListEl) {
    protectListEl.querySelectorAll('.protect-swatch').forEach((btn) => {
      btn.onclick = () => {
        const hex = btn.dataset.hex;
        if (!hex) return;
        if (protectedTransferColors.has(hex)) {
          protectedTransferColors.delete(hex);
          btn.classList.remove('protected');
        } else {
          protectedTransferColors.add(hex);
          btn.classList.add('protected');
        }
        const hdr = document.getElementById('singleProtectCountLabel');
        if (hdr) hdr.textContent = `Protect Base Colors (${protectedTransferColors.size})`;
        if (donorTexture) updateColorPreview();
      };
    });
  }
  const clearProtBtn = document.getElementById('clearProtectedBtn');
  if (clearProtBtn) {
    clearProtBtn.onclick = () => {
      protectedTransferColors.clear();
      document.querySelectorAll('#protectColorsList .protect-swatch').forEach((el) => el.classList.remove('protected'));
      const hdr = document.getElementById('singleProtectCountLabel');
      if (hdr) hdr.textContent = 'Protect Base Colors (0)';
      if (donorTexture) updateColorPreview();
    };
  }
  const clearDonorExclBtn = document.getElementById('clearDonorExcludeBtn');
  if (clearDonorExclBtn) {
    clearDonorExclBtn.onclick = () => {
      excludedDonorColors.clear();
      loadDonorExcludeSwatches('donorExcludeColorsList', 'donorExcludeCountLabel');
      if (donorTexture) updateColorPreview();
    };
  }
  bindProtectDetailsState(panel);
  loadDonorExcludeSwatches('donorExcludeColorsList', 'donorExcludeCountLabel');

  // Bind palette swatches for quick single-color swap
  const paletteListEl = document.getElementById('paletteList');
  paletteListEl.querySelectorAll('.swatch').forEach((swatchEl) => {
    swatchEl.onclick = () => {
      const hex = swatchEl.dataset.hex;
      if (!hex) return;
      swapSourceColor = hex;
      swapTargetColor = hex;
      paletteListEl.querySelectorAll('.swatch').forEach((el) => {
        el.classList.toggle('selected', el.dataset.hex === hex);
      });
      renderColorSwapBox(defaultSwapName);
    };
  });

  if (swapSourceColor) {
    renderColorSwapBox(defaultSwapName);
  }

  // Bind color adjustment sliders
  bindAdjustmentControls();

  // Bind background color remover controls
  bindBgRemoverControls();

  const sourceImg = document.getElementById('baseSourceImg');
  if (showAnimSection) {
    setupAnimatedPreview(tex, sourceImg);
  } else {
    stopAnimationLoop();
  }

  if (donorTexture) {
    await updateColorPreview();
  }
}

function renderColorSwapBox(defaultSwapName) {
  const box = document.getElementById('colorSwapBox');
  if (!box) return;
  if (!swapSourceColor || !selectedTexture) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }

  box.style.display = 'flex';
  box.innerHTML = `
    <div class="inline-row" style="justify-content:space-between;">
      <span style="font-size:12px; color:#fff; font-weight:600;">Quick Color Swap</span>
      <button type="button" class="secondary" id="swapResetBtn" style="padding:3px 8px; font-size:11px;">Cancel</button>
    </div>
    <div class="color-picker-row">
      <span class="swatch-color" style="background:${escapeHtml(swapSourceColor)}"></span>
      <span style="font-size:12px; color:var(--muted);">${escapeHtml(swapSourceColor)} &rarr;</span>
      <input type="color" id="swapColorPicker" value="${escapeHtml(swapTargetColor)}">
      <input type="text" id="swapHexInput" value="${escapeHtml(swapTargetColor)}" maxlength="7" style="width:92px;">
    </div>
    <div id="swapCompareContainer"></div>
    <div class="form-group" style="margin-bottom:0;">
      <label for="swapCopyNameInput">Copy file name</label>
      <input type="text" id="swapCopyNameInput" value="${escapeHtml(defaultSwapName || buildDefaultSuffixName(selectedTexture, 'swap'))}">
    </div>
    <div class="inline-row">
      <button type="button" id="swapCopyBtn" style="flex:1">Create Copy</button>
      <button type="button" class="secondary" id="swapOverwriteBtn">Overwrite</button>
    </div>
  `;

  const picker = document.getElementById('swapColorPicker');
  const hexInput = document.getElementById('swapHexInput');

  const scheduleSwapPreview = () => {
    if (swapDebounceTimer) clearTimeout(swapDebounceTimer);
    swapDebounceTimer = setTimeout(updateSwapPreview, 120);
  };

  picker.oninput = () => {
    swapTargetColor = picker.value;
    hexInput.value = swapTargetColor;
    scheduleSwapPreview();
  };

  const handleSwapHex = () => {
    const norm = normalizeHexColor(hexInput.value);
    if (norm) {
      swapTargetColor = norm;
      hexInput.value = norm;
      picker.value = norm;
      scheduleSwapPreview();
    }
  };
  hexInput.oninput = handleSwapHex;
  hexInput.onpaste = () => setTimeout(handleSwapHex, 0);

  document.getElementById('swapResetBtn').onclick = () => {
    swapSourceColor = null;
    document.querySelectorAll('#paletteList .swatch').forEach((el) => el.classList.remove('selected'));
    renderColorSwapBox();
  };
  document.getElementById('swapCopyBtn').onclick = () => applyColorSwap(true);
  document.getElementById('swapOverwriteBtn').onclick = () => applyColorSwap(false);

  updateSwapPreview();
}

async function updateSwapPreview() {
  const container = document.getElementById('swapCompareContainer');
  if (!container || !selectedTexture || !swapSourceColor) return;

  const activePath = selectedTexture.path;
  const origUrl = getTextureUrl(activePath);

  container.innerHTML = `
    <div class="compare-box" style="margin-top:0;">
      <div class="compare-col">
        <span>Original</span>
        <div id="swapOrigSlot"></div>
      </div>
      <div class="compare-col">
        <span>Swapped</span>
        <div id="swapPreviewSlot" style="color:var(--muted); padding: 40px 0;">Loading...</div>
      </div>
    </div>
  `;

  const res = await fetch('/api/preview-swap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: activePath,
      source_color: swapSourceColor,
      target_color: swapTargetColor,
    }),
  });
  const data = await res.json();

  if (!selectedTexture || selectedTexture.path !== activePath) return;
  const origSlot = document.getElementById('swapOrigSlot');
  const slot = document.getElementById('swapPreviewSlot');
  if (!origSlot || !slot) return;

  if (data.error) {
    slot.textContent = data.error;
    return;
  }

  slot.style.padding = '0';
  mountCompareImages(origSlot, slot, origUrl, data.preview_data_url, selectedTexture);
}

async function applyColorSwap(saveAsNew) {
  if (!selectedTexture || !swapSourceColor) return;
  const target = normalizeHexColor(document.getElementById('swapHexInput').value);
  if (!target) {
    alert('Enter a valid hex color such as #ff8800.');
    return;
  }

  const copyInput = document.getElementById('swapCopyNameInput');
  const customName = saveAsNew && copyInput ? copyInput.value : '';

  const res = await fetch('/api/swap-color', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: selectedTexture.path,
      source_color: swapSourceColor,
      target_color: target,
      save_as_new: saveAsNew,
      custom_name: customName,
    }),
  });
  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  invalidateTextureCache(selectedTexture.path, !saveAsNew);
  invalidateTextureCache(data.new_path, !saveAsNew);
  resetEditToolsState();

  await loadTextures();
  const updated = allTextures.find((t) => t.path === data.new_path);
  if (updated) selectTexture(updated);
}

function isAdjustmentDefault() {
  return (
    adjState.hue === 0
    && adjState.saturation === 100
    && adjState.brightness === 100
    && adjState.contrast === 100
  );
}

function bindAdjustmentControls() {
  const hueEl = document.getElementById('adjHue');
  const satEl = document.getElementById('adjSat');
  const brightEl = document.getElementById('adjBright');
  const contrastEl = document.getElementById('adjContrast');
  if (!hueEl || !satEl || !brightEl || !contrastEl) return;

  const syncFromInputs = () => {
    adjState = {
      hue: parseInt(hueEl.value, 10) || 0,
      saturation: parseInt(satEl.value, 10),
      brightness: parseInt(brightEl.value, 10),
      contrast: parseInt(contrastEl.value, 10),
    };
    document.getElementById('adjHueVal').innerHTML = `${adjState.hue}&deg;`;
    document.getElementById('adjSatVal').textContent = `${adjState.saturation}%`;
    document.getElementById('adjBrightVal').textContent = `${adjState.brightness}%`;
    document.getElementById('adjContrastVal').textContent = `${adjState.contrast}%`;

    if (adjDebounceTimer) clearTimeout(adjDebounceTimer);
    adjDebounceTimer = setTimeout(updateAdjustPreview, 120);
  };

  [hueEl, satEl, brightEl, contrastEl].forEach((input) => {
    input.oninput = syncFromInputs;
  });

  document.getElementById('adjResetBtn').onclick = () => {
    adjState = { hue: 0, saturation: 100, brightness: 100, contrast: 100 };
    hueEl.value = '0';
    satEl.value = '100';
    brightEl.value = '100';
    contrastEl.value = '100';
    document.getElementById('adjHueVal').innerHTML = '0&deg;';
    document.getElementById('adjSatVal').textContent = '100%';
    document.getElementById('adjBrightVal').textContent = '100%';
    document.getElementById('adjContrastVal').textContent = '100%';
    const container = document.getElementById('adjCompareContainer');
    if (container) container.innerHTML = '';
  };

  document.getElementById('adjCopyBtn').onclick = () => applyColorAdjustment(true);
  document.getElementById('adjOverwriteBtn').onclick = () => applyColorAdjustment(false);

  if (!isAdjustmentDefault()) {
    updateAdjustPreview();
  }
}

async function updateAdjustPreview() {
  const container = document.getElementById('adjCompareContainer');
  if (!container || !selectedTexture) return;
  if (isAdjustmentDefault()) {
    container.innerHTML = '';
    return;
  }

  const activePath = selectedTexture.path;
  const origUrl = getTextureUrl(activePath);

  container.innerHTML = `
    <div class="compare-box" style="margin-top:0;">
      <div class="compare-col">
        <span>Original</span>
        <div id="adjOrigSlot"></div>
      </div>
      <div class="compare-col">
        <span>Adjusted</span>
        <div id="adjPreviewSlot" style="color:var(--muted); padding: 40px 0;">Loading...</div>
      </div>
    </div>
  `;

  const res = await fetch('/api/preview-adjust', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: activePath,
      hue: adjState.hue,
      saturation: adjState.saturation / 100,
      brightness: adjState.brightness / 100,
      contrast: adjState.contrast / 100,
    }),
  });
  const data = await res.json();

  if (!selectedTexture || selectedTexture.path !== activePath) return;
  const origSlot = document.getElementById('adjOrigSlot');
  const slot = document.getElementById('adjPreviewSlot');
  if (!origSlot || !slot) return;

  if (data.error) {
    slot.textContent = data.error;
    return;
  }

  slot.style.padding = '0';
  mountCompareImages(origSlot, slot, origUrl, data.preview_data_url, selectedTexture);
}

async function applyColorAdjustment(saveAsNew) {
  if (!selectedTexture) return;
  const copyInput = document.getElementById('adjCopyNameInput');
  const customName = saveAsNew && copyInput ? copyInput.value : '';

  const res = await fetch('/api/adjust-color', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: selectedTexture.path,
      hue: adjState.hue,
      saturation: adjState.saturation / 100,
      brightness: adjState.brightness / 100,
      contrast: adjState.contrast / 100,
      save_as_new: saveAsNew,
      custom_name: customName,
    }),
  });
  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  invalidateTextureCache(selectedTexture.path, !saveAsNew);
  invalidateTextureCache(data.new_path, !saveAsNew);
  resetEditToolsState();

  await loadTextures();
  const updated = allTextures.find((t) => t.path === data.new_path);
  if (updated) selectTexture(updated);
}

function samplePixelHexFromEl(previewEl, event) {
  if (!previewEl) return null;
  if (previewEl.tagName && previewEl.tagName.toLowerCase() === 'canvas') {
    const rect = previewEl.getBoundingClientRect();
    const px = Math.floor(((event.clientX - rect.left) / rect.width) * previewEl.width);
    const py = Math.floor(((event.clientY - rect.top) / rect.height) * previewEl.height);
    const cx = Math.max(0, Math.min(previewEl.width - 1, px));
    const cy = Math.max(0, Math.min(previewEl.height - 1, py));
    const pixel = previewEl.getContext('2d').getImageData(cx, cy, 1, 1).data;
    if (pixel[3] === 0) return null;
    const toHex = (v) => v.toString(16).padStart(2, '0');
    return `#${toHex(pixel[0])}${toHex(pixel[1])}${toHex(pixel[2])}`;
  }

  if (!previewEl.naturalWidth || !previewEl.naturalHeight) return null;
  const rect = previewEl.getBoundingClientRect();
  const px = Math.floor(((event.clientX - rect.left) / rect.width) * previewEl.naturalWidth);
  const py = Math.floor(((event.clientY - rect.top) / rect.height) * previewEl.naturalHeight);
  const cx = Math.max(0, Math.min(previewEl.naturalWidth - 1, px));
  const cy = Math.max(0, Math.min(previewEl.naturalHeight - 1, py));

  const off = document.createElement('canvas');
  off.width = previewEl.naturalWidth;
  off.height = previewEl.naturalHeight;
  const ctx = off.getContext('2d');
  ctx.drawImage(previewEl, 0, 0);
  const pixel = ctx.getImageData(cx, cy, 1, 1).data;
  if (pixel[3] === 0) return null;
  const toHex = (v) => v.toString(16).padStart(2, '0');
  return `#${toHex(pixel[0])}${toHex(pixel[1])}${toHex(pixel[2])}`;
}

function setPickingBgPixel(active) {
  isPickingBgPixel = active;
  if (active) {
    openInspectorSections.add('preview');
    const previewDetails = document.querySelector('details.accordion-section[data-section="preview"]');
    if (previewDetails) previewDetails.open = true;
  }
  const btn = document.getElementById('bgPickFromPreviewBtn');
  const previewTarget = document.getElementById('previewSingleCanvas') || document.getElementById('baseSourceImg');
  if (btn) {
    btn.classList.toggle('active-mode', active);
    btn.innerHTML = `${ic('pipette', 14)}<span>${active ? 'Click Preview...' : 'Pick from Preview'}</span>`;
  }
  if (previewTarget) {
    previewTarget.classList.toggle('preview-pick-active', active);
  }
}

function bindBgRemoverControls() {
  const picker = document.getElementById('bgRemoveColor');
  const hexInput = document.getElementById('bgRemoveHex');
  const modeSelect = document.getElementById('bgRemoveMode');
  const tolSlider = document.getElementById('bgRemoveTolerance');
  const tolVal = document.getElementById('bgRemoveTolVal');
  const pickBtn = document.getElementById('bgPickFromPreviewBtn');
  const previewTarget = document.getElementById('previewSingleCanvas') || document.getElementById('baseSourceImg');
  if (!picker || !hexInput || !modeSelect || !tolSlider) return;

  const scheduleBgPreview = () => {
    if (bgDebounceTimer) clearTimeout(bgDebounceTimer);
    bgDebounceTimer = setTimeout(updateBgRemovePreview, 120);
  };

  const applyBgHex = (hex) => {
    bgRemoveColor = hex.toLowerCase();
    picker.value = bgRemoveColor;
    hexInput.value = bgRemoveColor;
    scheduleBgPreview();
  };

  picker.oninput = () => applyBgHex(picker.value);
  const handleBgHex = () => {
    const norm = normalizeHexColor(hexInput.value);
    if (norm) applyBgHex(norm);
  };
  hexInput.oninput = handleBgHex;
  hexInput.onpaste = () => setTimeout(handleBgHex, 0);
  modeSelect.onchange = () => {
    bgRemoveMode = modeSelect.value;
    scheduleBgPreview();
  };
  tolSlider.oninput = () => {
    bgRemoveTolerance = parseInt(tolSlider.value, 10) || 0;
    if (tolVal) tolVal.textContent = `${bgRemoveTolerance}`;
    scheduleBgPreview();
  };

  document.querySelectorAll('.bg-quick-swatch').forEach((btn) => {
    btn.onclick = () => {
      if (btn.dataset.hex) applyBgHex(btn.dataset.hex);
    };
  });

  if (pickBtn) {
    pickBtn.onclick = () => setPickingBgPixel(!isPickingBgPixel);
  }
  if (previewTarget) {
    previewTarget.onclick = (event) => {
      if (!isPickingBgPixel) return;
      const sampled = samplePixelHexFromEl(previewTarget, event);
      setPickingBgPixel(false);
      if (!sampled) {
        alert('Clicked pixel is already transparent.');
        return;
      }
      applyBgHex(sampled);
    };
  }

  document.getElementById('bgRemoveCopyBtn').onclick = () => applyBgRemoval(true);
  document.getElementById('bgRemoveOverwriteBtn').onclick = () => applyBgRemoval(false);

  setPickingBgPixel(isPickingBgPixel);
  updateBgRemovePreview();
}

async function updateBgRemovePreview() {
  const container = document.getElementById('bgRemoveCompareContainer');
  if (!container || !selectedTexture) return;
  if (!/^#[0-9a-fA-F]{6}$/.test(bgRemoveColor)) return;

  const activePath = selectedTexture.path;
  const origUrl = getTextureUrl(activePath);

  container.innerHTML = `
    <div class="compare-box" style="margin-top:0;">
      <div class="compare-col">
        <span>Original</span>
        <div id="bgRemoveOrigSlot"></div>
      </div>
      <div class="compare-col">
        <span id="bgRemovePreviewLabel">Transparent</span>
        <div id="bgRemovePreviewSlot" style="color:var(--muted); padding: 40px 0;">Loading...</div>
      </div>
    </div>
  `;

  const res = await fetch('/api/preview-remove-bg', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: activePath,
      bg_color: bgRemoveColor,
      mode: bgRemoveMode,
      tolerance: bgRemoveTolerance,
    }),
  });
  const data = await res.json();

  if (!selectedTexture || selectedTexture.path !== activePath) return;
  const origSlot = document.getElementById('bgRemoveOrigSlot');
  const slot = document.getElementById('bgRemovePreviewSlot');
  if (!origSlot || !slot) return;

  if (data.error) {
    slot.textContent = data.error;
    return;
  }

  const label = document.getElementById('bgRemovePreviewLabel');
  if (label && typeof data.removed_pixels === 'number') {
    label.textContent = `Preview (-${data.removed_pixels} px)`;
  }
  slot.style.padding = '0';
  mountCompareImages(origSlot, slot, origUrl, data.preview_data_url, selectedTexture);
}

async function applyBgRemoval(saveAsNew) {
  if (!selectedTexture) return;
  const hex = normalizeHexColor(document.getElementById('bgRemoveHex').value);
  if (!hex) {
    alert('Enter a valid hex color such as #ffffff.');
    return;
  }

  if (!saveAsNew && !confirm(`Overwrite "${selectedTexture.path}" with background removed? This cannot be undone.`)) {
    return;
  }

  const copyInput = document.getElementById('bgRemoveCopyNameInput');
  const customName = saveAsNew && copyInput ? copyInput.value : '';

  const res = await fetch('/api/remove-bg', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: selectedTexture.path,
      bg_color: hex,
      mode: bgRemoveMode,
      tolerance: bgRemoveTolerance,
      save_as_new: saveAsNew,
      custom_name: customName,
    }),
  });
  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  invalidateTextureCache(selectedTexture.path, !saveAsNew);
  invalidateTextureCache(data.new_path, !saveAsNew);
  resetEditToolsState();

  await loadTextures();
  const updated = allTextures.find((t) => t.path === data.new_path);
  if (updated) selectTexture(updated);
}

async function selectTexture(tex) {
  if (!selectedTexture || selectedTexture.path !== tex.path) {
    resetEditToolsState();
  }
  selectedTexture = tex;
  currentPreviewUrl = null;
  syncCardSelectionClasses();
  await renderInspector();
}

function chooseDonorTexture(tex) {
  const donorChanged = !donorTexture || donorTexture.path !== tex.path;
  donorTexture = tex;
  if (donorChanged) {
    excludedDonorColors.clear();
  }
  setPickingDonor(false);
  syncCardSelectionClasses();

  const selectEl = document.getElementById('donorSelect') || document.getElementById('batchDonorSelect');
  const labelEl = document.getElementById('donorPathLabel') || document.getElementById('batchDonorPathLabel');
  const copyInput = document.getElementById('copyNameInput');
  if (selectEl) selectEl.value = tex.path;
  if (labelEl) {
    labelEl.textContent = `Donor: ${tex.path}`;
    labelEl.classList.remove('none');
  }
  if (copyInput && selectedTexture) {
    copyInput.value = buildDefaultCopyName(selectedTexture, donorTexture);
  }

  const useBtn = document.getElementById('useAsDonorBtn');
  if (useBtn && selectedTexture) {
    const isSelf = selectedTexture.path === tex.path;
    useBtn.classList.toggle('active-mode', isSelf);
    useBtn.innerHTML = `${ic('pipette', 14)}<span>${isSelf ? 'Active Donor' : 'Use as Donor'}</span>`;
  }

  if (multiSelectMode) {
    if (!batchAffixManual) {
      batchTransferAffix = getDefaultBatchAffix(batchTransferMode, donorTexture);
    }
    const batchApplyBtn = document.getElementById('batchTransferApplyBtn');
    if (batchApplyBtn) batchApplyBtn.disabled = multiSelectedPaths.size === 0;
    updateBatchTransferPreview();
    loadDonorExcludeSwatches('batchDonorExcludeColorsList', 'batchDonorExcludeCountLabel');
    return;
  }

  loadDonorExcludeSwatches('donorExcludeColorsList', 'donorExcludeCountLabel');
  updateColorPreview();
}

function onDonorSelectChange(newPath) {
  if (!newPath) {
    clearDonorTexture();
    return;
  }
  const found = allTextures.find((t) => t.path === newPath);
  if (found) {
    chooseDonorTexture(found);
  }
}

async function updateColorPreview() {
  const container = document.getElementById('compareContainer');
  if (!container) return;

  if (!selectedTexture || !donorTexture) {
    container.innerHTML = '';
    return;
  }

  const activeBasePath = selectedTexture.path;
  const activeDonorPath = donorTexture.path;
  const origUrl = getTextureUrl(activeBasePath);

  container.innerHTML = `
    <div class="compare-box">
      <div class="compare-col">
        <span id="origCompareLabel">Original</span>
        <div id="transferOrigSlot"></div>
      </div>
      <div class="compare-col">
        <span id="previewCompareLabel">Preview (${escapeHtml(donorTexture.name)})</span>
        <div id="previewSlot" style="color:var(--muted); padding: 40px 0;">Loading...</div>
      </div>
    </div>
  `;

  const res = await fetch('/api/preview-transfer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      base_path: activeBasePath,
      palette_path: activeDonorPath,
      protected_colors: Array.from(protectedTransferColors),
      excluded_donor_colors: Array.from(excludedDonorColors),
    }),
  });
  const data = await res.json();

  if (!selectedTexture || !donorTexture || selectedTexture.path !== activeBasePath || donorTexture.path !== activeDonorPath) {
    return;
  }

  const origSlot = document.getElementById('transferOrigSlot');
  const slot = document.getElementById('previewSlot');
  if (!origSlot || !slot) return;

  if (data.error) {
    slot.textContent = data.error;
    return;
  }

  if (data.stats) {
    const origLbl = document.getElementById('origCompareLabel');
    const prevLbl = document.getElementById('previewCompareLabel');
    if (origLbl) origLbl.textContent = `Original (${data.stats.base_colors} colors)`;
    if (prevLbl) prevLbl.textContent = `Preview (${data.stats.result_colors} colors)`;
  }

  currentPreviewUrl = data.preview_data_url;
  slot.style.padding = '0';
  mountCompareImages(origSlot, slot, origUrl, currentPreviewUrl, selectedTexture);
}

async function saveOrganization() {
  if (!selectedTexture) return;
  const oldPath = selectedTexture.path;
  const newName = document.getElementById('editName').value;
  const newCategory = document.getElementById('editCategory').value;

  const res = await fetch('/api/organize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: oldPath,
      new_name: newName,
      new_category: newCategory,
    }),
  });

  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  invalidateTextureCache(oldPath, true);
  invalidateTextureCache(data.new_path, true);

  await loadTextures();
  const updated = allTextures.find((t) => t.path === data.new_path);
  if (updated) selectTexture(updated);
}

async function applyBatchOrganization() {
  const paths = Array.from(multiSelectedPaths);
  if (paths.length === 0) {
    alert('Select at least one texture first.');
    return;
  }

  const newCategory = document.getElementById('batchCategoryInput').value;
  const res = await fetch('/api/batch-organize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      paths,
      new_category: newCategory,
    }),
  });

  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  paths.forEach((p) => invalidateTextureCache(p, true));

  multiSelectedPaths.clear();
  updateMultiBanner();
  await loadTextures();
  renderInspector();

  if (data.errors && data.errors.length > 0) {
    alert(`Moved ${data.moved.length} item(s), with some issues:\n${data.errors.join('\n')}`);
  }
}

async function deleteCurrentTexture() {
  if (!selectedTexture) return;
  const targetPath = selectedTexture.path;
  if (!confirm(`Permanently delete "${targetPath}" from disk? This cannot be undone.`)) {
    return;
  }

  const res = await fetch('/api/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: targetPath }),
  });

  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  invalidateTextureCache(targetPath, true);
  if (donorTexture && donorTexture.path === targetPath) {
    donorTexture = null;
  }
  selectedTexture = null;
  resetEditToolsState();
  stopAnimationLoop();
  await loadTextures();
}

async function deleteSelectedBatch() {
  const paths = Array.from(multiSelectedPaths);
  if (paths.length === 0) {
    alert('Select at least one texture first.');
    return;
  }

  const previewList = paths.slice(0, 6).join('\n') + (paths.length > 6 ? `\n...and ${paths.length - 6} more` : '');
  if (!confirm(`Permanently delete ${paths.length} texture(s) from disk?\n\n${previewList}\n\nThis cannot be undone.`)) {
    return;
  }

  const res = await fetch('/api/batch-delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths }),
  });

  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  paths.forEach((p) => invalidateTextureCache(p, true));
  multiSelectedPaths.clear();
  updateMultiBanner();
  await loadTextures();

  if (data.errors && data.errors.length > 0) {
    alert(`Deleted ${data.deleted.length} item(s), with some issues:\n${data.errors.join('\n')}`);
  }
}

async function applyColorTransfer(saveAsNew) {
  if (!selectedTexture) return;
  const donorPath = donorTexture ? donorTexture.path : document.getElementById('donorSelect').value;
  if (!donorPath) {
    alert('Select a donor texture first.');
    return;
  }

  const copyNameInput = document.getElementById('copyNameInput');
  const customName = saveAsNew && copyNameInput ? copyNameInput.value : '';

  const res = await fetch('/api/transfer-colors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      base_path: selectedTexture.path,
      palette_path: donorPath,
      save_as_new: saveAsNew,
      custom_name: customName,
      protected_colors: Array.from(protectedTransferColors),
      excluded_donor_colors: Array.from(excludedDonorColors),
    }),
  });

  const data = await res.json();
  if (data.error) {
    alert(data.error);
    return;
  }

  invalidateTextureCache(selectedTexture.path, !saveAsNew);
  invalidateTextureCache(data.new_path, !saveAsNew);

  await loadTextures();
  const updated = allTextures.find((t) => t.path === data.new_path);
  if (updated) selectTexture(updated);
}

// Topbar & banner event listeners
document.getElementById('searchInput').addEventListener('input', () => {
  saveState();
  rebuildGrid();
});
document.getElementById('openFolderBtn').addEventListener('click', openFolderPicker);
document.getElementById('resetFolderBtn').addEventListener('click', resetToDefaultFolder);
document.getElementById('categoryFilterBtn').addEventListener('click', toggleCategoryDropdown);
document.getElementById('groupPrefixBtn').addEventListener('click', togglePrefixGrouping);
document.getElementById('multiSelectBtn').addEventListener('click', () => toggleMultiSelectMode());
document.getElementById('zoomOutBtn').addEventListener('click', () => adjustZoom(-16));
document.getElementById('zoomInBtn').addEventListener('click', () => adjustZoom(16));
document.getElementById('refreshBtn').addEventListener('click', () => loadTextures(true));
document.getElementById('cancelPickingBtn').addEventListener('click', () => setPickingDonor(false));
document.getElementById('clearMultiBtn').addEventListener('click', clearMultiSelection);
document.getElementById('exitMultiBtn').addEventListener('click', () => toggleMultiSelectMode(false));

loadTextures();
