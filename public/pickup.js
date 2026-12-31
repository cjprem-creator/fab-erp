(function () {
  const TOKEN_KEY = 'faberx-pickup-token';
  const state = { token: localStorage.getItem(TOKEN_KEY) || '', dockets: [], current: null, photos: [], drive: false, drawing: false, ink: false };

  const $ = id => document.getElementById(id);
  const errorEl = $('pickup-error');
  const okEl = $('pickup-ok');

  function show(id) {
    ['pickup-signin', 'pickup-list', 'pickup-sign'].forEach(name => $(name).classList.toggle('hidden', name !== id));
    document.body.classList.toggle('signing', id === 'pickup-sign');
    document.body.classList.remove('drawing');
    $('pickup-logout').classList.toggle('hidden', id === 'pickup-signin');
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

  function sizeCanvas() {
    const el = canvas();
    const ratio = window.devicePixelRatio || 1;
    const rect = el.getBoundingClientRect();
    el.width = Math.max(1, Math.round(rect.width * ratio));
    el.height = Math.max(1, Math.round(rect.height * ratio));
    const ctx = el.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, rect.width, rect.height);
    ctx.strokeStyle = '#0E3438';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    state.ink = false;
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
    const ctx = canvas().getContext('2d');
    const p = point(event);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  }

  function moveDraw(event) {
    if (!state.drawing) return;
    event.preventDefault();
    const ctx = canvas().getContext('2d');
    const p = point(event);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    state.ink = true;
  }

  function endDraw(event) {
    if (!state.drawing) return;
    event.preventDefault();
    state.drawing = false;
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
    const rows = state.dockets.filter(row => !q || [row.number, row.customer_name, row.order_number].join(' ').toLowerCase().includes(q));
    $('pickup-cards').innerHTML = rows.map(row => `<button type="button" class="docket-card" data-id="${row.id}"><strong>${escapeHtml(row.number)}</strong><span>${escapeHtml(row.customer_name || 'No customer')}</span><span>${escapeHtml(row.order_number || '')}</span></button>`).join('') || '<p>No dockets waiting for pickup.</p>';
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

  async function openDocket(id) {
    state.current = await api('/api/pickup/dockets/' + id);
    state.photos = [];
    renderThumbs();
    $('pickup-docket-title').textContent = state.current.number;
    $('pickup-docket-meta').textContent = [state.current.customer_name, state.current.order_number].filter(Boolean).join(' · ');
    $('pickup-lines').innerHTML = (state.current.lines || []).map(line => `<li><span><strong>${escapeHtml(line.part_number)}</strong> ${escapeHtml(line.part_name)}</span><span class="line-qty">${escapeHtml(line.quantity)} ${escapeHtml(line.unit)}</span></li>`).join('');
    $('pickup-collector').value = '';
    $('pickup-photo-status').textContent = '';
    $('pickup-photo-fail').classList.add('hidden');
    $('pickup-photo-btn').classList.toggle('hidden', !state.drive);
    show('pickup-sign');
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
    $('pickup-thumbs').innerHTML = state.photos.map((photo, index) => `<div class="thumb"><img src="${photo.data}" alt="Photo ${index + 1}"><button type="button" data-remove="${index}" aria-label="Remove photo ${index + 1}">×</button></div>`).join('');
    $('pickup-photo-btn').classList.toggle('hidden', !state.drive || state.photos.length >= 10);
    $('pickup-photo-status').textContent = state.photos.length ? (state.photos.length + ' photo' + (state.photos.length === 1 ? '' : 's')) : '';
  }

  async function uploadPhotos() {
    for (let i = 0; i < state.photos.length; i++) {
      const photo = state.photos[i];
      if (photo.uploaded) continue;
      await api('/api/pickup/dockets/' + state.current.id + '/photos', {
        method: 'POST',
        body: JSON.stringify({ index: i + 1, photo: photo.data }),
      });
      photo.uploaded = true;
    }
  }

  async function confirmSign(skipPhoto) {
    setError('');
    const name = $('pickup-collector').value.trim();
    if (!name) { setError('Enter the collector name'); return; }
    if (!state.ink) { setError('Draw a signature before confirming'); return; }
    try {
      $('pickup-confirm').disabled = true;
      if (!skipPhoto && state.photos.length) await uploadPhotos();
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

  $('pickup-signin-btn').addEventListener('click', async () => {
    setError('');
    try {
      const data = await fetch('/api/pickup/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('pickup-user').value, password: $('pickup-pass').value }),
      }).then(async res => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || 'Could not sign in');
        return body;
      });
      state.token = data.token;
      localStorage.setItem(TOKEN_KEY, data.token);
      $('pickup-pass').value = '';
      $('pickup-user').value = '';
      await loadList();
    } catch (err) { setError(err.message); }
  });
  $('pickup-logout').addEventListener('click', signOut);

  $('pickup-search').addEventListener('input', renderList);
  $('pickup-cards').addEventListener('click', event => {
    const card = event.target.closest('[data-id]');
    if (card) openDocket(card.dataset.id).catch(err => setError(err.message));
  });
  $('pickup-back').addEventListener('click', () => { loadList().catch(err => setError(err.message)); });
  $('pickup-clear').addEventListener('click', sizeCanvas);
  $('pickup-confirm').addEventListener('click', () => confirmSign(false));
  $('pickup-photo-retry').addEventListener('click', () => confirmSign(false));
  $('pickup-photo-skip').addEventListener('click', () => confirmSign(true));
  $('pickup-photo-btn').addEventListener('click', () => $('pickup-photo').click());
  $('pickup-thumbs').addEventListener('click', event => {
    const button = event.target.closest('[data-remove]');
    if (!button) return;
    state.photos.splice(Number(button.dataset.remove), 1);
    renderThumbs();
  });
  $('pickup-photo').addEventListener('change', async () => {
    const file = $('pickup-photo').files && $('pickup-photo').files[0];
    $('pickup-photo').value = '';
    if (!file) return;
    if (state.photos.length >= 10) { setError('You can add up to 10 photos'); return; }
    try {
      state.photos.push({ data: await compressPhoto(file), uploaded: false });
      renderThumbs();
      $('pickup-photo-fail').classList.add('hidden');
    } catch (err) { setError(err.message); }
  });

  bindCanvas();
  window.addEventListener('resize', () => { if (!$('pickup-sign').classList.contains('hidden')) sizeCanvas(); });

  if (state.token) loadList().catch(err => setError(err.message));
  else show('pickup-signin');
})();
