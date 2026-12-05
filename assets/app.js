// VoiceClonerWebDemo - Dual-Mode Testing Client (Voice Server 8001 vs App Server 8000)

let targetMode = localStorage.getItem('vc_target_mode') || 'voice'; // 'voice' or 'app'
let currentTab = 'tts';
let authTab = 'login';
let availableVoices = [];
let currentUser = null;
let recordedChunks = [];
let recordedAudioBlob = null;
let recordingTimer = null;
let recordingSeconds = 0;
let mediaRecorder = null;
let currentClonedNpzBase64 = null;
let connectionCheckSeq = 0;

// Debounce helper for reactive user input
function debounce(fn, delay = 400) {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

// Config getters reading directly from DOM (no credentials stored in localStorage)
function getServerUrl() {
  const el = document.getElementById('inputServerUrl');
  let val = el ? el.value.trim() : '';
  if (!val) {
    return '';
  }
  if (!/^https?:\/\//i.test(val)) {
    val = 'http://' + val;
  }
  return val.replace(/\/+$/, '');
}

function getApiKey() {
  const el = document.getElementById('inputApiKey');
  return el ? el.value.trim() : '';
}

function getUserToken() {
  return localStorage.getItem('vc_user_access_token') || '';
}

function setUserToken(token) {
  if (token) {
    localStorage.setItem('vc_user_access_token', token);
  } else {
    localStorage.removeItem('vc_user_access_token');
  }
}

// Reactive connection change handler
const handleConnectionChange = debounce(() => {
  checkConnection();
}, 400);

function initConnectionListeners() {
  const inputServerUrl = document.getElementById('inputServerUrl');
  const inputApiKey = document.getElementById('inputApiKey');

  const onInputEvent = () => {
    updateConnectionBadge('checking', 'Đang kiểm tra...');
    handleConnectionChange();
  };

  if (inputServerUrl) {
    inputServerUrl.addEventListener('input', onInputEvent);
    inputServerUrl.addEventListener('change', handleConnectionChange);
  }
  if (inputApiKey) {
    inputApiKey.addEventListener('input', onInputEvent);
    inputApiKey.addEventListener('change', handleConnectionChange);
  }
}

function updateVoiceCountDisplays(totalCount) {
  const subtitle = document.getElementById('librarySubtitle');
  const badge = document.getElementById('voiceCountBadge');
  const count = typeof totalCount === 'number' ? totalCount : availableVoices.length;

  if (badge) {
    badge.textContent = `${count} giọng`;
    badge.classList.remove('hidden');
  }

  if (subtitle) {
    if (targetMode === 'voice') {
      subtitle.textContent = `Danh mục ${count} giọng đọc AI bản ngữ sẵn sàng trên Voice Server.`;
    } else {
      const customCount = availableVoices.filter(v => !v.is_builtin).length;
      const builtinCount = count - customCount;
      subtitle.textContent = `Danh mục ${count} giọng đọc (${builtinCount} preset + ${customCount} clone) từ App Server.`;
    }
  }
}

function resetVoiceCatalog(placeholderMsg = 'Chưa nạp được danh mục giọng...') {
  availableVoices = [];
  const sel = document.getElementById('selectVoice');
  if (sel) {
    sel.innerHTML = `<option value="" disabled selected>${placeholderMsg}</option>`;
  }
  updateVoiceCountDisplays(0);
  if (currentTab === 'library') renderLibrary();
}

function fillSampleText() {
  const sel = document.getElementById('selectVoice');
  const voiceId = sel ? sel.value : null;
  const voiceObj = availableVoices.find(v => (v.id === voiceId || v.name === voiceId));
  const text = (voiceObj && voiceObj.sample_text)
    ? voiceObj.sample_text
    : "Chào bạn! Đây là đoạn văn bản mẫu kiểm tra chất lượng tổng hợp giọng nói AI chuẩn 48kHz.";
  document.getElementById('inputTtsText').value = text;
}

function setTargetMode(mode) {
  targetMode = mode;
  localStorage.setItem('vc_target_mode', mode);

  const btnVoice = document.getElementById('modeBtnVoice');
  const btnApp = document.getElementById('modeBtnApp');
  const userAccountSection = document.getElementById('userAccountSection');
  const voiceModeActions = document.getElementById('voiceModeActions');
  const appModeActions = document.getElementById('appModeActions');

  if (mode === 'voice') {
    btnVoice.className = 'px-2.5 py-1 rounded-md font-semibold transition bg-indigo-600 text-white flex items-center space-x-1';
    btnApp.className = 'px-2.5 py-1 rounded-md font-semibold transition text-slate-400 hover:text-white flex items-center space-x-1';
    userAccountSection.classList.add('hidden');
    document.getElementById('userQuotaBar').classList.add('hidden');
    voiceModeActions.classList.remove('hidden');
    appModeActions.classList.add('hidden');
  } else {
    btnApp.className = 'px-2.5 py-1 rounded-md font-semibold transition bg-indigo-600 text-white flex items-center space-x-1';
    btnVoice.className = 'px-2.5 py-1 rounded-md font-semibold transition text-slate-400 hover:text-white flex items-center space-x-1';
    userAccountSection.classList.remove('hidden');
    voiceModeActions.classList.add('hidden');
    appModeActions.classList.remove('hidden');
  }

  const defaultUrl = mode === 'voice' ? 'http://localhost:8001' : 'http://localhost:8000';
  const inputServerUrl = document.getElementById('inputServerUrl');
  const inputApiKey = document.getElementById('inputApiKey');

  if (inputServerUrl) {
    inputServerUrl.placeholder = defaultUrl;
    if (!inputServerUrl.value || inputServerUrl.value === 'http://localhost:8001' || inputServerUrl.value === 'http://localhost:8000') {
      inputServerUrl.value = defaultUrl;
    }
  }

  if (inputApiKey) {
    inputApiKey.value = '';
  }

  resetVoiceCatalog();
  checkConnection();
}

// Server data (voice names, descriptions, error details) is user-controlled:
// escape it before it reaches innerHTML.
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// A JS string literal safe to embed in an inline event-handler attribute.
function jsArg(value) {
  return escapeHtml(JSON.stringify(String(value ?? '')));
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  const bg = type === 'success' ? 'bg-emerald-600' : (type === 'error' ? 'bg-rose-600' : 'bg-indigo-600');
  toast.className = `${bg} text-white px-4 py-2.5 rounded-lg shadow-xl text-xs font-semibold flex items-center space-x-2 transition-all duration-300 transform translate-y-2 opacity-0`;
  toast.innerHTML = `<i class="fa-solid fa-${type === 'success' ? 'check' : (type === 'error' ? 'circle-exclamation' : 'circle-info')}"></i><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => toast.classList.remove('translate-y-2', 'opacity-0'), 10);
  setTimeout(() => {
    toast.classList.add('opacity-0');
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

async function serverFetch(endpoint, options = {}) {
  const base = getServerUrl();
  const key = getApiKey();
  const headers = {
    'X-API-Key': key,
    ...(options.headers || {}),
  };
  const token = getUserToken();
  if (targetMode === 'app' && token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return fetch(`${base}${endpoint}`, { ...options, headers });
}

function updateConnectionBadge(state, text) {
  const badge = document.getElementById('connectionBadge');
  const statusText = document.getElementById('connectionStatusText');
  const dot = badge ? badge.querySelector('span:first-child') : null;

  if (statusText) statusText.textContent = text;
  if (!badge) return;

  switch (state) {
    case 'neutral':
      badge.className = 'flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-800 text-slate-400 border border-slate-700';
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-slate-500';
      break;
    case 'checking':
      badge.className = 'flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-indigo-500/10 text-indigo-400 border border-indigo-500/30';
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-indigo-400 animate-pulse';
      break;
    case 'error':
      badge.className = 'flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-rose-500/10 text-rose-400 border border-rose-500/30';
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-rose-500';
      break;
    case 'auth-error':
      badge.className = 'flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30';
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-amber-400';
      break;
    case 'success':
      badge.className = 'flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30';
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
      break;
  }
}

async function checkConnection() {
  const currentSeq = ++connectionCheckSeq;
  const expectedUrl = getServerUrl();
  const expectedKey = getApiKey();
  const pnaBanner = document.getElementById('pnaNoticeBanner');

  const isStale = () => currentSeq !== connectionCheckSeq || getServerUrl() !== expectedUrl || getApiKey() !== expectedKey;

  if (!expectedUrl && !expectedKey) {
    updateConnectionBadge('neutral', 'Chưa nhập thông tin');
    resetVoiceCatalog('Vui lòng nhập URL và API Key...');
    return;
  }

  if (!expectedUrl) {
    updateConnectionBadge('neutral', 'Chưa nhập URL');
    resetVoiceCatalog('Vui lòng nhập URL Server...');
    return;
  }

  if (!expectedKey) {
    updateConnectionBadge('neutral', 'Chưa nhập API Key');
    resetVoiceCatalog('Vui lòng nhập API Key...');
    return;
  }

  try {
    new URL(expectedUrl);
  } catch (e) {
    updateConnectionBadge('neutral', 'URL không hợp lệ');
    resetVoiceCatalog('Vui lòng nhập URL hợp lệ...');
    return;
  }

  updateConnectionBadge('checking', 'Đang kiểm tra...');

  // Step 1: Health check & service discovery
  let detectedService = null;
  try {
    const healthEndpoint = targetMode === 'voice' ? '/internal/v1/health' : '/health';
    let healthRes;
    try {
      healthRes = await serverFetch(healthEndpoint);
      if (isStale()) return;
      if (!healthRes.ok) {
        const altEndpoint = healthEndpoint === '/health' ? '/internal/v1/health' : '/health';
        const altRes = await serverFetch(altEndpoint);
        if (isStale()) return;
        if (altRes.ok) {
          healthRes = altRes;
        }
      }
    } catch (netErr) {
      if (healthEndpoint !== '/health') {
        try {
          const fallbackRes = await serverFetch('/health');
          if (isStale()) return;
          if (fallbackRes.ok) {
            healthRes = fallbackRes;
          }
        } catch (e2) {}
      }

      if (!healthRes) {
        if (isStale()) return;
        updateConnectionBadge('error', 'Mất kết nối Server');
        resetVoiceCatalog('Mất kết nối Server...');
        if (pnaBanner && window.location.protocol === 'https:' && (expectedUrl.includes('localhost') || expectedUrl.includes('127.0.0.1'))) {
          pnaBanner.classList.remove('hidden');
        }
        return;
      }
    }

    if (isStale()) return;

    if (!healthRes || !healthRes.ok) {
      updateConnectionBadge('error', 'Mất kết nối Server');
      resetVoiceCatalog('Mất kết nối Server...');
      return;
    }

    const healthData = await healthRes.json().catch(() => ({}));
    if (isStale()) return;
    detectedService = healthData.service;
  } catch (e) {
    if (isStale()) return;
    updateConnectionBadge('error', 'Mất kết nối Server');
    resetVoiceCatalog('Mất kết nối Server...');
    return;
  }

  // Step 2: Auth check via voices catalog endpoint
  try {
    let voiceEndpoint;
    if (detectedService === 'VoiceClonerAppServer') {
      voiceEndpoint = '/v1/voices';
    } else if (detectedService === 'vienueTTS_server') {
      voiceEndpoint = '/internal/v1/voices';
    } else {
      voiceEndpoint = targetMode === 'voice' ? '/internal/v1/voices' : '/v1/voices';
    }

    let voiceRes = await serverFetch(voiceEndpoint);
    if (isStale()) return;
    if (!voiceRes.ok && (voiceRes.status === 404 || voiceRes.status === 405)) {
      const altVoiceEndpoint = voiceEndpoint === '/v1/voices' ? '/internal/v1/voices' : '/v1/voices';
      const altRes = await serverFetch(altVoiceEndpoint);
      if (isStale()) return;
      if (altRes.ok || altRes.status === 401 || altRes.status === 403) {
        voiceRes = altRes;
      }
    }

    if (voiceRes.status === 401 || voiceRes.status === 403) {
      if (isStale()) return;
      updateConnectionBadge('auth-error', `Sai API Key (${voiceRes.status})`);
      resetVoiceCatalog('API Key không hợp lệ');
      return;
    }

    if (!voiceRes.ok) {
      if (isStale()) return;
      updateConnectionBadge('error', `Lỗi HTTP ${voiceRes.status}`);
      resetVoiceCatalog(`Lỗi HTTP ${voiceRes.status}`);
      return;
    }

    const data = await voiceRes.json();
    if (isStale()) return;

    availableVoices = data.voices || data.data || (Array.isArray(data) ? data : []);
    const count = data.total_voices ?? availableVoices.length;

    const isApp = detectedService === 'VoiceClonerAppServer' || targetMode === 'app';
    const statusMsg = !isApp ? `Voice Server (${count} giọng)` : 'App Server Online';
    updateConnectionBadge('success', statusMsg);
    if (pnaBanner) pnaBanner.classList.add('hidden');

    populateVoiceSelect();
    updateVoiceCountDisplays(availableVoices.length);
    if (currentTab === 'library') renderLibrary();

    if (isApp && getUserToken()) {
      fetchUserProfile();
    }
  } catch (err) {
    if (isStale()) return;
    updateConnectionBadge('error', 'Mất kết nối Server');
    resetVoiceCatalog('Mất kết nối Server...');
  }
}

// User Profile & Auth
async function fetchUserProfile() {
  try {
    const res = await serverFetch('/v1/auth/me');
    if (res.ok) {
      currentUser = await res.json();
      document.getElementById('userAccountBtnText').textContent = currentUser.full_name || currentUser.email;
      document.getElementById('infoUserName').textContent = currentUser.full_name;
      document.getElementById('infoUserEmail').textContent = currentUser.email;
      document.getElementById('infoClonedSlots').textContent = `${currentUser.cloned_voices_count}/${currentUser.max_cloned_slots}`;
      document.getElementById('infoCharsUsed').textContent = (currentUser.daily_tts_chars_used || 0).toLocaleString();
      document.getElementById('infoCharsLimit').textContent = (currentUser.daily_tts_chars_limit || 100000).toLocaleString();
      document.getElementById('userQuotaBar').classList.remove('hidden');
    } else {
      logoutUser();
    }
  } catch (e) {
    console.error('fetchUserProfile error', e);
  }
}

function openAuthModal() {
  document.getElementById('modalUserAuth').classList.remove('hidden');
}

function closeAuthModal() {
  document.getElementById('modalUserAuth').classList.add('hidden');
}

function switchAuthTab(tab) {
  authTab = tab;
  const btnLogin = document.getElementById('authTabLogin');
  const btnReg = document.getElementById('authTabRegister');
  const groupFullName = document.getElementById('groupFullName');
  const btnSubmit = document.getElementById('btnSubmitAuth');
  const title = document.getElementById('authModalTitle');

  if (tab === 'login') {
    btnLogin.className = 'py-2 px-4 border-b-2 border-indigo-500 text-white font-bold';
    btnReg.className = 'py-2 px-4 text-slate-400 hover:text-white';
    groupFullName.classList.add('hidden');
    btnSubmit.textContent = 'Đăng Nhập';
    title.textContent = 'Đăng Nhập Tài Khoản App Server';
  } else {
    btnReg.className = 'py-2 px-4 border-b-2 border-indigo-500 text-white font-bold';
    btnLogin.className = 'py-2 px-4 text-slate-400 hover:text-white';
    groupFullName.classList.remove('hidden');
    btnSubmit.textContent = 'Đăng Ký Tài Khoản';
    title.textContent = 'Đăng Ký Tài Khoản Mới';
  }
}

async function submitAuthForm() {
  const email = document.getElementById('inputEmail').value.trim();
  const password = document.getElementById('inputPassword').value.trim();
  const fullName = document.getElementById('inputFullName').value.trim();

  if (!email || !password) {
    showToast('Vui lòng điền đầy đủ email và mật khẩu!', 'error');
    return;
  }

  const endpoint = authTab === 'login' ? '/v1/auth/login' : '/v1/auth/register';
  const body = authTab === 'login' ? { email, password } : { email, password, full_name: fullName || 'Tester' };

  try {
    const res = await serverFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const data = await res.json();
    if (res.ok && data.access_token) {
      setUserToken(data.access_token);
      showToast(authTab === 'login' ? 'Đăng nhập thành công!' : 'Đăng ký thành công!', 'success');
      closeAuthModal();
      fetchUserProfile();
      loadVoices();
    } else {
      showToast(`Thất bại: ${data.detail || 'Lỗi xác thực'}`, 'error');
    }
  } catch (e) {
    showToast('Lỗi khi gửi yêu cầu xác thực', 'error');
  }
}

async function logoutUser() {
  try {
    await serverFetch('/v1/auth/logout', { method: 'POST' });
  } catch (e) {}
  setUserToken('');
  currentUser = null;
  document.getElementById('userAccountBtnText').textContent = 'Đăng Nhập';
  document.getElementById('userQuotaBar').classList.add('hidden');
  showToast('Đã đăng xuất tài khoản!', 'info');
  loadVoices();
}

function switchTab(tabId) {
  currentTab = tabId;
  document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));

  const target = document.getElementById(`tab-content-${tabId}`);
  const btn = document.getElementById(`tab-btn-${tabId}`);
  if (target) target.classList.remove('hidden');
  if (btn) btn.classList.add('active');

  if (tabId === 'library') renderLibrary();
}

async function loadVoices() {
  const key = getApiKey();
  if (!key) return;
  try {
    const endpoint = targetMode === 'voice' ? '/internal/v1/voices' : '/v1/voices';
    let res = await serverFetch(endpoint);
    if (!res.ok && targetMode === 'voice') {
      res = await serverFetch('/v1/voices');
    }
    if (res.ok) {
      const data = await res.json();
      availableVoices = data.voices || data.data || (Array.isArray(data) ? data : []);
      populateVoiceSelect();
      updateVoiceCountDisplays(availableVoices.length);
      if (currentTab === 'library') renderLibrary();
    }
  } catch (e) {
    console.error('loadVoices failed', e);
  }
}

function populateVoiceSelect() {
  const sel = document.getElementById('selectVoice');
  if (!sel) return;

  let optionsHtml = '';
  if (targetMode === 'voice' && currentClonedNpzBase64) {
    optionsHtml += `<option value="__cloned_voice__" selected>🌟 [Giọng Clone Tức Thì .npz]</option>`;
  }

  if (!availableVoices.length) {
    optionsHtml += `<option value="" disabled selected>Chưa nạp được danh mục giọng...</option>`;
  } else {
    optionsHtml += availableVoices.map((v, idx) => {
      const prefix = !v.is_builtin ? '⭐ [Clone] ' : '';
      const selected = idx === 0 && !currentClonedNpzBase64 ? 'selected' : '';
      return `<option value="${escapeHtml(v.id || v.name)}" ${selected}>${prefix}${escapeHtml(v.name)} (${escapeHtml(v.accent || v.gender || 'Chuẩn')})</option>`;
    }).join('');
  }

  sel.innerHTML = optionsHtml;
}

async function synthesizeSpeech() {
  const key = getApiKey();
  const selectVoice = document.getElementById('selectVoice');
  const voiceVal = selectVoice ? selectVoice.value : '';

  if (!key || !voiceVal || !availableVoices.length) {
    showToast('Vui lòng nhập API Key hợp lệ và chọn giọng đọc!', 'error');
    return;
  }

  const text = document.getElementById('inputTtsText').value.trim();
  if (!text) {
    showToast('Vui lòng nhập văn bản cần tổng hợp!', 'error');
    return;
  }

  const speed = parseFloat(document.getElementById('inputSpeed').value) || 1.0;
  const pitch = parseInt(document.getElementById('inputPitch').value) || 0;
  const emotion = parseInt(document.getElementById('inputEmotion').value) || 0;
  const denoise = document.getElementById('checkDenoise').checked;
  const smartPause = document.getElementById('checkSmartPause').checked;

  const btn = document.getElementById('btnSynthesize');
  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-2"></i> Đang tổng hợp âm thanh...`;

  const payload = {
    text,
    speed,
    pitch,
    emotion,
    denoise,
    smart_pause: smartPause,
    format: 'wav'
  };

  if (targetMode === 'voice' && voiceVal === '__cloned_voice__' && currentClonedNpzBase64) {
    payload.ref_npz_base64 = currentClonedNpzBase64;
  } else {
    payload.voice = voiceVal;
    payload.voice_id = voiceVal;
  }

  try {
    const endpoint = targetMode === 'voice' ? '/internal/v1/synthesize' : '/v1/audio/speech';
    let res = await serverFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Lỗi HTTP ${res.status}`);
    }

    const audioBlob = await res.blob();
    const audioUrl = URL.createObjectURL(audioBlob);
    // The gateway renders neutral audio (speed/pitch are player-side, so one
    // cached recording serves every setting); apply speed here. The worker
    // endpoint applies speed itself.
    playGeneratedAudio(audioUrl, targetMode === 'app' ? speed : 1.0);
    showToast('Tổng hợp âm thanh thành công!', 'success');
    if (targetMode === 'app' && currentUser) {
      fetchUserProfile();
    }
  } catch (err) {
    showToast(`Thất bại: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-play mr-2"></i> Tổng Hợp & Nghe Thử`;
  }
}

function playGeneratedAudio(url, playbackRate = 1.0) {
  const player = document.getElementById('audioPlayer');
  const downloadLink = document.getElementById('btnDownloadAudio');
  if (player) {
    player.src = url;
    player.preservesPitch = true;
    // Assigning src resets playbackRate to defaultPlaybackRate, so set both.
    player.defaultPlaybackRate = playbackRate;
    player.playbackRate = playbackRate;
    player.play();
  }
  if (downloadLink) {
    downloadLink.href = url;
    downloadLink.classList.remove('hidden');
  }
}

async function previewVoice(voiceId) {
  const key = getApiKey();
  if (!key) {
    showToast('Vui lòng nhập API Key hợp lệ để nghe thử!', 'error');
    return;
  }

  try {
    showToast('Đang phát bản nghe thử...', 'info');
    let res;
    const voiceObj = availableVoices.find(v => (v.id === voiceId || v.name === voiceId));
    const sampleText = (voiceObj && voiceObj.sample_text)
      ? voiceObj.sample_text
      : "Chào bạn! Đây là bản nghe thử được kết xuất trực tiếp bằng công nghệ AI Neural chuẩn 48kHz.";

    if (targetMode === 'voice') {
      res = await serverFetch('/internal/v1/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: sampleText,
          voice: voiceId,
          voice_id: voiceId,
          format: "wav"
        })
      });
    } else {
      res = await serverFetch('/v1/voices/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice_id: voiceId, text: sampleText })
      });
    }

    if (res.ok) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.play();
      showToast('Đang phát âm thanh mẫu!', 'success');
    } else {
      showToast('Lỗi khi nghe thử giọng', 'error');
    }
  } catch (e) {
    showToast('Lỗi kết nối khi nghe thử', 'error');
  }
}

async function deleteCustomVoice(voiceId) {
  if (!confirm('Bạn có chắc chắn muốn xóa giọng clone này không?')) return;
  try {
    const res = await serverFetch(`/v1/voices/${voiceId}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('Đã xóa giọng clone thành công!', 'success');
      loadVoices();
      if (currentUser) fetchUserProfile();
    } else {
      const data = await res.json().catch(() => ({}));
      showToast(`Xóa thất bại: ${data.detail || 'Lỗi'}`, 'error');
    }
  } catch (e) {
    showToast('Lỗi khi xóa giọng clone', 'error');
  }
}

function renderLibrary() {
  const container = document.getElementById('voiceCardsGrid');
  if (!container) return;

  if (!availableVoices.length) {
    container.innerHTML = `<div class="col-span-3 text-center py-12 text-slate-500">Đang nạp danh mục giọng đọc hoặc chưa kết nối server...</div>`;
    return;
  }

  container.innerHTML = availableVoices.map(v => {
    const isCustom = !v.is_builtin;
    return `
      <div class="glass-panel p-5 rounded-2xl border ${isCustom ? 'border-amber-500/50 bg-amber-500/5' : 'border-slate-800'} hover:border-indigo-500/50 transition space-y-3">
        <div class="flex items-center justify-between">
          <div class="flex items-center space-x-3">
            <div class="w-10 h-10 rounded-xl ${isCustom ? 'bg-amber-600/20 text-amber-400' : 'bg-indigo-600/20 text-indigo-400'} flex items-center justify-center font-bold text-sm">
              ${escapeHtml((v.name || '?')[0])}
            </div>
            <div>
              <h4 class="font-bold text-sm text-white flex items-center gap-1.5">
                <span>${escapeHtml(v.name)}</span>
                ${isCustom ? '<span class="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">Clone</span>' : ''}
              </h4>
              <span class="text-[11px] text-slate-400">${escapeHtml(v.accent || v.gender || 'Chuẩn 48kHz')}</span>
            </div>
          </div>
          ${isCustom && targetMode === 'app' ? `
            <button onclick="deleteCustomVoice(${jsArg(v.id)})" class="text-slate-500 hover:text-rose-400 text-xs px-2 py-1" title="Xóa giọng clone">
              <i class="fa-solid fa-trash-can"></i>
            </button>
          ` : ''}
        </div>
        <p class="text-xs text-slate-400 italic">"${escapeHtml(v.description || v.sample_text || 'Giọng đọc AI tiêu chuẩn')}"</p>
        <div class="flex items-center justify-between pt-2 border-t border-slate-800">
          <span class="text-[10px] text-indigo-300 font-semibold px-2 py-0.5 rounded bg-indigo-500/10">${escapeHtml(v.spec || '48kHz HQ')}</span>
          <button onclick="previewVoice(${jsArg(v.id || v.name)})" class="px-3 py-1 text-xs font-semibold rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 transition flex items-center space-x-1">
            <i class="fa-solid fa-play text-[10px]"></i>
            <span>Nghe thử 3s</span>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

// Studio Voice Recording
async function toggleRecording() {
  const btn = document.getElementById('btnRecord');
  const timerLabel = document.getElementById('recordTimer');

  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    clearInterval(recordingTimer);
    btn.className = 'w-14 h-14 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center shadow-lg shadow-rose-600/30 transition text-lg';
    btn.innerHTML = `<i class="fa-solid fa-microphone"></i>`;
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedChunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) recordedChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      recordedAudioBlob = new Blob(recordedChunks, { type: 'audio/wav' });
      const url = URL.createObjectURL(recordedAudioBlob);
      document.getElementById('recordedAudioPreview').src = url;
      document.getElementById('recordedAudioContainer').classList.remove('hidden');
      showToast('Đã thu âm xong mẫu giọng!', 'success');
    };

    mediaRecorder.start();
    recordingSeconds = 0;
    recordingTimer = setInterval(() => {
      recordingSeconds++;
      const m = String(Math.floor(recordingSeconds / 60)).padStart(2, '0');
      const s = String(recordingSeconds % 60).padStart(2, '0');
      timerLabel.textContent = `${m}:${s}`;
    }, 1000);

    btn.className = 'w-14 h-14 rounded-full bg-slate-800 border-2 border-rose-500 text-rose-400 flex items-center justify-center animate-pulse transition text-lg';
    btn.innerHTML = `<i class="fa-solid fa-stop"></i>`;
    showToast('Đang thu âm... Hãy đọc đoạn văn mẫu bên trên.', 'info');
  } catch (err) {
    showToast('Không thể truy cập microphone!', 'error');
  }
}

// Mode 1 Action: Extract embedding .npz on Voice Server
async function extractRecordedEmbedding() {
  const key = getApiKey();
  if (!key) {
    showToast('Vui lòng nhập API Key hợp lệ!', 'error');
    return;
  }

  if (!recordedAudioBlob) {
    showToast('Chưa có mẫu âm thanh để trích xuất!', 'error');
    return;
  }

  const btn = document.getElementById('btnExtractEmbedding');
  const badge = document.getElementById('embeddingStatusBadge');
  const btnUse = document.getElementById('btnUseClonedVoice');

  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1.5"></i> Đang trích xuất đặc trưng (.npz)...`;

  try {
    const formData = new FormData();
    formData.append('audio_file', recordedAudioBlob, 'voice_sample.wav');

    let res = await serverFetch('/internal/v1/embed', { method: 'POST', body: formData });
    if (!res.ok) {
      res = await serverFetch('/v1/embed', { method: 'POST', body: formData });
    }

    if (!res.ok) throw new Error(`Voice Server trả về mã ${res.status}`);

    const npzBlob = await res.blob();
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64Data = reader.result.split(',')[1];
      currentClonedNpzBase64 = base64Data;
      populateVoiceSelect();

      badge.textContent = '✓ Đã trích xuất thành công đặc trưng speaker embedding (.npz)!';
      badge.classList.remove('hidden');
      btnUse.classList.remove('hidden');
      showToast('Trích xuất đặc trưng giọng clone thành công!', 'success');
    };
    reader.readAsDataURL(npzBlob);
  } catch (err) {
    showToast(`Trích xuất thất bại: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-dna"></i> <span>Trích Xuất Đặc Trưng Giọng (.npz)</span>`;
  }
}

function useClonedVoiceForTts() {
  switchTab('tts');
  const sel = document.getElementById('selectVoice');
  if (sel) sel.value = '__cloned_voice__';
  showToast('Đã kích hoạt giọng clone trong TTS Studio!', 'success');
}

// Mode 2 Action: Clone voice officially to User Account on App Server
async function saveCloneToAccount() {
  if (!recordedAudioBlob) {
    showToast('Vui lòng thu âm mẫu giọng trước khi lưu!', 'error');
    return;
  }
  if (!currentUser) {
    showToast('Vui lòng Đăng nhập tài khoản trên App Server để lưu giọng clone!', 'error');
    openAuthModal();
    return;
  }

  const name = document.getElementById('inputCloneName').value.trim();
  if (!name) {
    showToast('Vui lòng nhập tên cho giọng clone!', 'error');
    return;
  }

  const [gender, region] = document.getElementById('selectCloneGenderRegion').value.split('_');
  const btn = document.getElementById('btnSaveCloneToAccount');
  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1.5"></i> Đang huấn luyện & lưu vào tài khoản...`;

  try {
    const formData = new FormData();
    formData.append('audio_file', recordedAudioBlob, 'clone_sample.wav');
    formData.append('name', name);
    formData.append('gender', gender);
    formData.append('region', region);
    formData.append('category', 'Thuyết minh');
    formData.append('denoise', 'true');

    const res = await serverFetch('/v1/voices/clone', { method: 'POST', body: formData });
    const data = await res.json();
    if (res.ok) {
      showToast(`Đã nhân bản thành công giọng '${name}'!`, 'success');
      loadVoices();
      fetchUserProfile();
      switchTab('library');
    } else {
      showToast(`Nhân bản thất bại: ${data.detail || 'Lỗi server'}`, 'error');
    }
  } catch (e) {
    showToast('Lỗi khi gửi yêu cầu nhân bản giọng', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa-solid fa-cloud-arrow-up mr-1.5"></i> <span>Lưu Giọng Clone Vào Tài Khoản App Server</span>`;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initConnectionListeners();
  setTargetMode(targetMode);
});
