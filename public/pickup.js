(function () {
  const TOKEN_KEY = 'faberx-pickup-token';
  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    dockets: [],
    current: null,
    photos: [],
    drive: false,
    drawing: false,
    ink: false,
    strokes: [],
    stroke: null,
    canvasCss: { w: 0, h: 0 },
  };

  const $ = id => document.getElementById(id);
  const errorEl = $('pickup-error');
  const okEl = $('pickup-ok');

  function show(id) {
    ['pickup-signin', 'pickup-list', 'pickup-sign'].forEach(name => $(name).classList.toggle('hidden', name !== id));
    document.body.classList.toggle('signing', id === 'pickup-sign');
    document.body.classList.remove('drawing');
    $('pickup-logout').classList.toggle('hidden', id === 'pickup-signin');
    if (typeof setKioskLogoVisible === 'function') setKioskLogoVisible(id !== 'pickup-signin');
  }

  async function loadPickupBranding() {
    if (!state.token) return;
    try {
      const res = await fetch('/api/pickup/branding', { headers: { Authorization: 'Bearer ' + state.token } });
      const row = res.ok ? await res.json() : null;
      if (row && typeof applyCompanyBranding === 'function') applyCompanyBranding(row);
    } catch (err) { /* keep the default logo after sign-in if branding cannot be read */ }
  }

  function signOut() {
    state.token = '';
    localStorage.removeItem(TOKEN_KEY);
    $('pickup-user').value = '';
    $('pickup-pass').value = '';
    show('pickup-signin');
  }

  function setError(message) {
    errorEl.textContent = message || '';
    if (message) okEl.textContent = '';
  }

  function setOk(message) {
    okEl.textContent = message || '';
    if (message) errorEl.textContent = '';
  }

  async function api(path, options) {
    const opts = options || {};
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    const res = await fetch(path, Object.assign({}, opts, { headers }));
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) signOut();
    if (!res.ok) {
      const err = new Error(data.error || 'Request failed');
      err.retry = !!data.retry;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function canvas() { return $('pickup-canvas'); }

  function paintCanvas() {
    const el = canvas();
    const ctx = el.getContext('2d');
    const rect = el.getBoundingClientRect();
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, rect.width, rect.height);
    ctx.strokeStyle = '#0E3438';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    state.strokes.forEach(stroke => {
      if (!stroke.length) return;
      ctx.beginPath();
      ctx.moveTo(stroke[0].x, stroke[0].y);
      for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i].x, stroke[i].y);
      ctx.stroke();
    });
    state.ink = state.strokes.some(stroke => stroke.length > 1) || state.strokes.some(stroke => stroke.length === 1);
  }

  function scaleStrokes(oldW, oldH, newW, newH) {
    if (!oldW || !oldH || (oldW === newW && oldH === newH)) return;
    const sx = newW / oldW;
    const sy = newH / oldH;
    state.strokes.forEach(stroke => {
      stroke.forEach(point => {
        point.x *= sx;
        point.y *= sy;
      });
    });
  }

  function sizeCanvas() {
    const el = canvas();
    const ratio = window.devicePixelRatio || 1;
    const rect = el.getBoundingClientRect();
    const cssW = Math.max(1, rect.width);
    const cssH = Math.max(1, rect.height);
    const nextW = Math.max(1, Math.round(cssW * ratio));
    const nextH = Math.max(1, Math.round(cssH * ratio));
    if (el.width === nextW && el.height === nextH && state.canvasCss.w === cssW && state.canvasCss.h === cssH) {
      paintCanvas();
      return;
    }
    scaleStrokes(state.canvasCss.w, state.canvasCss.h, cssW, cssH);
    el.width = nextW;
    el.height = nextH;
    const ctx = el.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    state.canvasCss = { w: cssW, h: cssH };
    paintCanvas();
  }

  function clearSignature() {
    state.strokes = [];
    state.stroke = null;
    state.ink = false;
    paintCanvas();
  }

  function point(event) {
    const rect = canvas().getBoundingClientRect();
    const src = event.touches ? event.touches[0] : event;
    return { x: src.clientX - rect.left, y: src.clientY - rect.top };
  }

  function startDraw(event) {
    event.preventDefault();
    state.drawing = true;
    document.body.classList.add('drawing');
    const p = point(event);
    state.stroke = [p];
    state.strokes.push(state.stroke);
    const ctx = canvas().getContext('2d');
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  }

  function moveDraw(event) {
    if (!state.drawing || !state.stroke) return;
    event.preventDefault();
    const ctx = canvas().getContext('2d');
    const p = point(event);
    state.stroke.push(p);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    state.ink = true;
  }

  function endDraw(event) {
    if (!state.drawing) return;
    event.preventDefault();
    state.drawing = false;
    state.stroke = null;
    document.body.classList.remove('drawing');
  }

  function bindCanvas() {
    const el = canvas();
    el.addEventListener('pointerdown', startDraw);
    el.addEventListener('pointermove', moveDraw);
    el.addEventListener('pointerup', endDraw);
    el.addEventListener('pointercancel', endDraw);
    el.addEventListener('touchstart', startDraw, { passive: false });
    el.addEventListener('touchmove', moveDraw, { passive: false });
    el.addEventListener('touchend', endDraw, { passive: false });
  }

  function renderList() {
    const q = $('pickup-search').value.trim().toLowerCase();
    const rows = state.dockets.filter(row => !q || [row.number, row.customer_name, row.order_number, row.pickup_state].join(' ').toLowerCase().includes(q));
    $('pickup-cards').innerHTML = rows.map(row => `<button type="button" class="docket-card" data-id="${row.id}"><strong>${escapeHtml(row.number)}</strong><span>${escapeHtml(row.customer_name || 'No customer')}</span><span>${escapeHtml(row.order_number || '')}</span>${row.pickup_state ? `<span class="pickup-state">${escapeHtml(row.pickup_state)}</span>` : ''}</button>`).join('') || '<p>No dockets waiting for pickup.</p>';
  }

  function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  async function loadList() {
    const status = await api('/api/pickup/status');
    state.drive = !!status.drive_connected;
    state.dockets = await api('/api/pickup/dockets');
    renderList();
    show('pickup-list');
  }

  function revokePhotos() {
    state.photos.forEach(photo => {
      if (photo.saved && photo.data && String(photo.data).startsWith('blob:')) URL.revokeObjectURL(photo.data);
    });
  }

  function nextPhotoIndex() {
    const used = new Set(state.photos.map(photo => Number(photo.index)));
    for (let i = 1; i <= 10; i++) if (!used.has(i)) return i;
    return 0;
  }

  async function loadSavedPhotos() {
    revokePhotos();
    state.photos = [];
    if (!state.drive || !state.current) return;
    const rows = await api('/api/pickup/dockets/' + state.current.id + '/photos');
    let missing = false;
    for (const row of rows || []) {
      // Keep the number even if the thumbnail cannot be downloaded, so a new photo cannot reuse it.
      const photo = { saved: true, uploaded: true, index: row.index, data: '' };
      try {
        const res = await fetch('/api/pickup/dockets/' + state.current.id + '/photos/' + row.index, {
          headers: { Authorization: 'Bearer ' + state.token },
        });
        if (res.status === 401) { signOut(); throw new Error('Sign in to continue'); }
        if (!res.ok) throw new Error('Photo could not be loaded');
        const blob = await res.blob();
        photo.data = URL.createObjectURL(blob);
      } catch (err) {
        state.photos.push(photo);
        if (!state.token) throw err;
        missing = true;
        continue;
      }
      state.photos.push(photo);
    }
    if (missing) setError('Some saved photos could not be loaded');
  }

  async function openDocket(id) {
    state.current = await api('/api/pickup/dockets/' + id);
    $('pickup-docket-title').textContent = state.current.number;
    $('pickup-docket-meta').textContent = [state.current.customer_name, state.current.order_number].filter(Boolean).join(' · ');
    $('pickup-lines').innerHTML = (state.current.lines || []).map(line => `<li><span><strong>${escapeHtml(line.part_number)}</strong> ${escapeHtml(line.part_name)}</span><span class="line-qty">${escapeHtml(line.quantity)} ${escapeHtml(line.unit)}</span></li>`).join('');
    $('pickup-collector').value = '';
    $('pickup-photo-status').textContent = '';
    $('pickup-photo-fail').classList.add('hidden');
    const stateEl = $('pickup-state');
    if (state.current.pickup_state) {
      stateEl.textContent = state.current.pickup_state;
      stateEl.classList.remove('hidden');
    } else {
      stateEl.textContent = '';
      stateEl.classList.add('hidden');
    }
    state.photosUnavailable = false;
    try {
      await loadSavedPhotos();
    } catch (err) {
      if (!state.token) throw err;
      state.photosUnavailable = true;
      revokePhotos();
      state.photos = [];
      setError('Saved photos could not be loaded. You can still sign this docket.');
    }
    renderThumbs();
    show('pickup-sign');
    clearSignature();
    sizeCanvas();
  }

  function compressPhoto(file) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      const url = URL.createObjectURL(file);
      image.onload = () => {
        const max = 1600;
        const scale = Math.min(1, max / Math.max(image.width, image.height));
        const canvasEl = document.createElement('canvas');
        canvasEl.width = Math.max(1, Math.round(image.width * scale));
        canvasEl.height = Math.max(1, Math.round(image.height * scale));
        canvasEl.getContext('2d').drawImage(image, 0, 0, canvasEl.width, canvasEl.height);
        URL.revokeObjectURL(url);
        resolve(canvasEl.toDataURL('image/jpeg', 0.72));
      };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read the photo')); };
      image.src = url;
    });
  }

  function renderThumbs() {
    $('pickup-thumbs').innerHTML = state.photos.map((photo, index) => {
      const remove = photo.saved ? '' : `<button type="button" data-remove="${index}" aria-label="Remove photo ${index + 1}">×</button>`;
      return photo.data
        ? `<div class="thumb"><img src="${photo.data}" alt="Photo ${index + 1}">${remove}</div>`
        : `<div class="thumb"><span>Photo ${photo.index} unavailable</span></div>`;
    }).join('');
    const unsaved = state.photos.some(photo => !photo.saved);
    $('pickup-photo-btn').classList.toggle('hidden', !state.drive || state.photosUnavailable || state.photos.length >= 10);
    $('pickup-save-photos').classList.toggle('hidden', !state.drive || !unsaved);
    $('pickup-photo-status').textContent = state.photos.length ? (state.photos.length + ' photo' + (state.photos.length === 1 ? '' : 's')) : '';
    if (!$('pickup-sign').classList.contains('hidden')) sizeCanvas();
  }

  async function uploadPhotos() {
    const pending = state.photos.filter(photo => !photo.uploaded);
    for (const photo of pending) {
      await api('/api/pickup/dockets/' + state.current.id + '/photos', {
        method: 'POST',
        body: JSON.stringify({ index: photo.index, photo: photo.data }),
      });
      photo.uploaded = true;
    }
  }

  async function savePhotos() {
    setError('');
    if (!state.photos.some(photo => !photo.saved)) {
      setError('Take a photo before saving');
      return;
    }
    try {
      $('pickup-save-photos').disabled = true;
      await uploadPhotos();
      await loadSavedPhotos();
      renderThumbs();
      state.current.photos_saved = true;
      state.current.pickup_state = 'Photos saved, awaiting signature';
      $('pickup-state').textContent = state.current.pickup_state;
      $('pickup-state').classList.remove('hidden');
      setOk(state.current.number + ' photos saved, awaiting signature');
    } catch (err) {
      setError(err.message);
    } finally {
      $('pickup-save-photos').disabled = false;
    }
  }

  async function confirmSign(skipPhoto) {
    setError('');
    const name = $('pickup-collector').value.trim();
    if (!name) { setError('Enter the collector name'); return; }
    if (!state.ink) { setError('Draw a signature before confirming'); return; }
    try {
      $('pickup-confirm').disabled = true;
      if (!skipPhoto && state.photos.some(photo => !photo.uploaded)) await uploadPhotos();
      await api('/api/pickup/dockets/' + state.current.id + '/sign', {
        method: 'POST',
        body: JSON.stringify({ collector_name: name, signature: canvas().toDataURL('image/png') }),
      });
      setOk(state.current.number + ' signed and marked delivered');
      await loadList();
    } catch (err) {
      setError(err.message);
      if (err.retry) $('pickup-photo-fail').classList.remove('hidden');
    } finally {
      $('pickup-confirm').disabled = false;
    }
  }

  const pickupSignError = $('pickup-signin-error');
  function setPickupSignError(message) {
    if (pickupSignError) pickupSignError.textContent = message || '';
    setError('');
  }
  if (typeof SignIn !== 'undefined') {
    SignIn.bindPasswordToggle($('pickup-pass'), $('pickup-pass-toggle'));
    SignIn.bindClearOnType([$('pickup-user'), $('pickup-pass')], () => setPickupSignError(''));
  }
  $('pickup-signin-btn').addEventListener('click', async () => {
    const button = $('pickup-signin-btn');
    if (button.disabled) return;
    button.disabled = true;
    setPickupSignError('');
    try {
      const res = await fetch('/api/pickup/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('pickup-user').value, password: $('pickup-pass').value }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(body.error || '');
        err.status = res.status;
        throw err;
      }
      state.token = body.token;
      localStorage.setItem(TOKEN_KEY, body.token);
      $('pickup-pass').value = '';
      $('pickup-user').value = '';
      await loadPickupBranding();
      await loadList();
    } catch (err) {
      const text = typeof SignIn !== 'undefined'
        ? SignIn.signInErrorText(err.status, err.message, SignIn.isNetworkError(err) && !err.status)
        : (err.message || 'Incorrect username or password');
      setPickupSignError(text);
    } finally {
      button.disabled = false;
    }
  });
  $('pickup-logout').addEventListener('click', signOut);

  $('pickup-search').addEventListener('input', renderList);
  $('pickup-cards').addEventListener('click', event => {
    const card = event.target.closest('[data-id]');
    if (card) openDocket(card.dataset.id).catch(err => setError(err.message));
  });
  $('pickup-back').addEventListener('click', () => { loadList().catch(err => setError(err.message)); });
  $('pickup-clear').addEventListener('click', clearSignature);
  $('pickup-confirm').addEventListener('click', () => confirmSign(false));
  $('pickup-save-photos').addEventListener('click', () => savePhotos());
  $('pickup-photo-retry').addEventListener('click', () => confirmSign(false));
  $('pickup-photo-skip').addEventListener('click', () => confirmSign(true));
  $('pickup-photo-btn').addEventListener('click', () => $('pickup-photo').click());
  $('pickup-thumbs').addEventListener('click', event => {
    const button = event.target.closest('[data-remove]');
    if (!button) return;
    const photo = state.photos[Number(button.dataset.remove)];
    if (!photo || photo.saved) return;
    state.photos.splice(Number(button.dataset.remove), 1);
    renderThumbs();
  });
  $('pickup-photo').addEventListener('change', async () => {
    const file = $('pickup-photo').files && $('pickup-photo').files[0];
    $('pickup-photo').value = '';
    if (!file) return;
    if (state.photos.length >= 10) { setError('You can add up to 10 photos'); return; }
    if (state.photosUnavailable) { setError('Reopen the docket to load saved photos first'); return; }
    const index = nextPhotoIndex();
    if (!index) { setError('You can add up to 10 photos'); return; }
    try {
      state.photos.push({ data: await compressPhoto(file), uploaded: false, saved: false, index });
      renderThumbs();
      $('pickup-photo-fail').classList.add('hidden');
    } catch (err) { setError(err.message); }
  });

  bindCanvas();
  function keepSignature() {
    if (!$('pickup-sign').classList.contains('hidden')) sizeCanvas();
  }
  window.addEventListener('resize', keepSignature);
  window.addEventListener('orientationchange', keepSignature);

  if (state.token) {
    loadPickupBranding();
    loadList().catch(err => setError(err.message));
  } else show('pickup-signin');
})();
