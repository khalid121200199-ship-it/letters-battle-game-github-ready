const socket = io({
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionAttempts: 10,
  reconnectionDelay: 1000,
});

let appState = {
  roomId: null,
  isLeader: false,
  currentRoundMissingCount: 0,
  assignedTeam: null,
  connected: false,
  soundEnabled: true,
  countdownTimer: null,
  roundEndsAt: null,
  playerToken: null,
  intentionalLeave: false,
  hasActiveSession: false,
};

// دوال حفظ واسترجاع جلسة اللاعب من localStorage
function saveSession(session) {
  try { localStorage.setItem('letters-game-session', JSON.stringify(session)); } catch (e) {}
}
function loadSession() {
  try {
    const raw = localStorage.getItem('letters-game-session');
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function clearSession() {
  try { localStorage.removeItem('letters-game-session'); } catch (e) {}
  appState.playerToken = null;
  appState.roomId = null;
  appState.hasActiveSession = false;
}

const $ = (id) => document.getElementById(id);
const setupPanel = $('setupPanel');
const roomPanel = $('roomPanel');
const messages = $('messages');
const roomIdText = $('roomIdText');
const targetScoreText = $('targetScoreText');
const currentTargetValue = $('currentTargetValue');
const contentType = $('contentType');
const scoreA = $('scoreA');
const scoreB = $('scoreB');
const playersList = $('playersList');
const pendingList = $('pendingList');
const leaderControls = $('leaderControls');
const joinLinkA = $('joinLinkA');
const joinLinkB = $('joinLinkB');
const qrBoxA = $('qrBoxA');
const qrBoxB = $('qrBoxB');
const joinBox = $('joinBox');
const maskedWord = $('maskedWord');
const guessArea = $('guessArea');
const guessInputs = $('guessInputs');
const winnerBanner = $('winnerBanner');
const roomCodeInput = $('roomCode');
const roundStatus = $('roundStatus');
const playersCount = $('playersCount');
const pendingCount = $('pendingCount');
const toast = $('toast');
const solutionCard = $('solutionCard');
const solutionPlayer = $('solutionPlayer');
const solutionTeam = $('solutionTeam');
const solutionWord = $('solutionWord');
const soundToggleBtn = $('soundToggleBtn');
const roundDuration = $('roundDuration');
const timerDisplay = $('timerDisplay');
const timerValue = $('timerValue');
const timerCircle = $('timerCircle');
const roundTypeLabel = $('roundTypeLabel');
const timeoutCard = $('timeoutCard');
const timeoutWord = $('timeoutWord');
const lockRoundBtn = $('lockRoundBtn');
const leaveRoomBtn = $('leaveRoomBtn');
const reconnectBanner = $('reconnectBanner');
const openLibraryBtn = $('openLibraryBtn');
const randomFromLibraryBtn = $('randomFromLibraryBtn');
const libraryModal = $('libraryModal');
const libraryModalTitle = $('libraryModalTitle');
const librarySearch = $('librarySearch');
const libraryList = $('libraryList');
const libraryCount = $('libraryCount');
const libraryRandomBtn = $('libraryRandomBtn');
const closeLibraryBtn = $('closeLibraryBtn');
const pickFromLibraryRow = $('pickFromLibraryRow');

let audioContext = null;

function getAudioContext() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!audioContext) audioContext = new AudioCtx();
  return audioContext;
}

function resumeAudio() {
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
}

function playTone(freq = 440, duration = 0.12, type = 'sine', volume = 0.03, delay = 0) {
  if (!appState.soundEnabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(volume, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

function playEventSound(name) {
  if (!appState.soundEnabled) return;
  if (name === 'start') {
    playTone(520, 0.12, 'triangle', 0.03, 0);
    playTone(660, 0.14, 'triangle', 0.03, 0.12);
  } else if (name === 'solved') {
    playTone(660, 0.1, 'sine', 0.04, 0);
    playTone(880, 0.12, 'sine', 0.04, 0.1);
    playTone(990, 0.16, 'sine', 0.04, 0.22);
  } else if (name === 'winner') {
    playTone(523, 0.12, 'triangle', 0.04, 0);
    playTone(659, 0.12, 'triangle', 0.04, 0.12);
    playTone(784, 0.18, 'triangle', 0.05, 0.24);
    playTone(1047, 0.24, 'triangle', 0.05, 0.42);
  } else if (name === 'save') {
    playTone(740, 0.09, 'sine', 0.02, 0);
  } else if (name === 'timeout') {
    playTone(220, 0.20, 'sawtooth', 0.05, 0);
    playTone(196, 0.22, 'sawtooth', 0.05, 0.18);
    playTone(174, 0.24, 'square', 0.055, 0.38);
    playTone(150, 0.34, 'square', 0.06, 0.62);
  } else if (name === 'lock') {
    playTone(520, 0.08, 'triangle', 0.03, 0);
    playTone(420, 0.10, 'triangle', 0.03, 0.08);
    playTone(320, 0.16, 'square', 0.04, 0.18);
  }
}

function showToast(text, duration = 3000) {
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove('show'), duration);
}

function showMessage(text) {
  const item = document.createElement('div');
  item.textContent = `• ${text}`;
  messages.prepend(item);
  while (messages.children.length > 30) messages.removeChild(messages.lastChild);
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = String(text);
  return div.innerHTML;
}

function formatSeconds(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function clearCountdown() {
  if (appState.countdownTimer) clearInterval(appState.countdownTimer);
  appState.countdownTimer = null;
  appState.roundEndsAt = null;
  timerDisplay.classList.add('hidden');
  timerCircle.classList.remove('warning', 'danger');
}

function startCountdown(durationSeconds, startedAt = Date.now()) {
  clearCountdown();
  const durationMs = Math.max(10000, Number(durationSeconds || 60) * 1000);
  appState.roundEndsAt = Number(startedAt) + durationMs;
  timerDisplay.classList.remove('hidden');

  const tick = () => {
    const remainingMs = Math.max(0, appState.roundEndsAt - Date.now());
    const remainingSec = Math.ceil(remainingMs / 1000);
    timerValue.textContent = formatSeconds(remainingSec);
    timerCircle.classList.toggle('warning', remainingSec <= 15 && remainingSec > 5);
    timerCircle.classList.toggle('danger', remainingSec <= 5);
    if (remainingMs <= 0) {
      clearCountdown();
      timerValue.textContent = '0:00';
    }
  };

  tick();
  appState.countdownTimer = setInterval(tick, 250);
}

function renderSolvedCard(lastSolved) {
  if (!lastSolved) {
    solutionCard.classList.add('hidden');
    solutionPlayer.textContent = '—';
    solutionTeam.textContent = '—';
    solutionWord.textContent = '—';
    return;
  }
  solutionPlayer.textContent = lastSolved.playerName;
  solutionTeam.textContent = lastSolved.team;
  solutionWord.textContent = lastSolved.fullWord;
  solutionCard.classList.remove('hidden');
}

function hideTimeoutCard() {
  timeoutCard.classList.add('hidden');
  timeoutWord.textContent = '';
}

function showTimeoutCard(word) {
  timeoutWord.textContent = word || '—';
  timeoutCard.classList.remove('hidden');
}

function renderPlayers(players = []) {
  playersList.innerHTML = '';
  const approvedPlayers = players.filter(p => p.approved);
  playersCount.textContent = approvedPlayers.length;
  if (!players.length) {
    playersList.innerHTML = '<div class="card muted">لا يوجد لاعبون بعد</div>';
    return;
  }

  players.forEach(player => {
    const card = document.createElement('div');
    card.className = 'card';
    const teamLabel = player.isLeader ? '👑 القائد' : player.team ? `🎯 الفريق ${player.team}` : `⏳ طلب الفريق ${player.requestedTeam || 'A'}`;
    card.innerHTML = `
      <div class="card-top">
        <div>
          <strong>${escapeHtml(player.name)}</strong>
          <div class="muted">${teamLabel}</div>
        </div>
        <span style="font-size:20px;">${player.approved ? '✅' : '⏳'}</span>
      </div>
    `;

    if (appState.isLeader && !player.isLeader) {
      const actionRow = document.createElement('div');
      actionRow.className = 'action-row';
      const kickBtn = document.createElement('button');
      kickBtn.className = 'danger';
      kickBtn.textContent = '🚫 طرد';
      kickBtn.onclick = () => {
        resumeAudio();
        if (confirm(`هل تريد طرد ${player.name}؟`)) socket.emit('leader-kick', { playerId: player.id });
      };
      actionRow.appendChild(kickBtn);
      card.appendChild(actionRow);
    }

    playersList.appendChild(card);
  });
}

function renderPending(pending = []) {
  pendingList.innerHTML = '';
  pendingCount.textContent = pending.length;
  if (!pending.length) {
    pendingList.innerHTML = '<div class="card muted">لا توجد طلبات حالياً</div>';
    return;
  }

  pending.forEach(player => {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="card-top">
        <div>
          <strong>${escapeHtml(player.name)}</strong>
          <div class="muted">⏳ بانتظار موافقة القائد • طلب الفريق ${escapeHtml(player.requestedTeam || 'A')}</div>
        </div>
      </div>
    `;

    const actions = document.createElement('div');
    actions.className = 'action-row';
    const approveBtn = document.createElement('button');
    approveBtn.className = 'primary';
    approveBtn.textContent = '✅ موافقة';
    approveBtn.onclick = () => { resumeAudio(); socket.emit('leader-approve', { playerId: player.id }); };
    const rejectBtn = document.createElement('button');
    rejectBtn.className = 'danger';
    rejectBtn.textContent = '❌ رفض';
    rejectBtn.onclick = () => { resumeAudio(); socket.emit('leader-reject', { playerId: player.id }); };
    actions.appendChild(approveBtn);
    actions.appendChild(rejectBtn);
    card.appendChild(actions);
    pendingList.appendChild(card);
  });
}

function renderLeaderboard(players = []) {
  const list = document.getElementById('leaderboardList');
  if (!list) return;
  const approved = players.filter((p) => p.approved);
  if (!approved.length) {
    list.innerHTML = '<div class="lb-empty">🎯 لا يوجد لاعبون موافق عليهم بعد</div>';
    return;
  }
  // ترتيب تنازلي: النقاط الفردية ثم عدد الجولات المحلولة ثم الاسم
  const ranked = [...approved].sort((a, b) => {
    const scoreDiff = (b.personalScore || 0) - (a.personalScore || 0);
    if (scoreDiff !== 0) return scoreDiff;
    const wonDiff = (b.roundsWon || 0) - (a.roundsWon || 0);
    if (wonDiff !== 0) return wonDiff;
    return a.name.localeCompare(b.name, 'ar');
  });

  list.innerHTML = '';
  ranked.forEach((player, index) => {
    const rank = index + 1;
    const row = document.createElement('div');
    row.className = 'lb-row' + (rank <= 3 ? ' rank-' + rank : '');
    const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `#${rank}`;
    const teamBadge = player.isLeader
      ? '<span class="lb-crown-badge">👑 القائد</span>'
      : player.team
        ? `<span class="lb-team-badge ${player.team.toLowerCase()}">فريق ${player.team}</span>`
        : '';
    const roundsWon = player.roundsWon || 0;
    const roundsBadge = roundsWon > 0 ? `<span>🎯 ${roundsWon} جولة محلولة</span>` : '';
    const points = player.personalScore || 0;
    row.innerHTML = `
      <div class="lb-rank">${medal}</div>
      <div class="lb-info">
        <div class="lb-name">${escapeHtml(player.name)}</div>
        <div class="lb-meta">${teamBadge} ${roundsBadge}</div>
      </div>
      <div class="lb-points">${points}</div>
    `;
    list.appendChild(row);
  });
}

function renderGuessInputs(count) {
  guessInputs.innerHTML = '';
  for (let i = 0; i < count; i++) {
    const input = document.createElement('input');
    input.maxLength = 1;
    input.placeholder = '?';
    input.dir = 'rtl';
    input.addEventListener('input', (e) => {
      if (e.target.value && i + 1 < count) guessInputs.children[i + 1]?.focus();
    });
    guessInputs.appendChild(input);
  }
  if (guessInputs.children[0]) guessInputs.children[0].focus();
}

function updateContentTypeUI() {
  if (!contentType) return;
  const type = contentType.value;
  const labels = {
    'اسم': ['📝 الاسم', 'اكتب الاسم كاملًا أو اختره من المكتبة'],
    'جملة': ['📝 الجملة', 'اكتب الجملة كاملة أو اخترها من المكتبة'],
    'شعر': ['📝 البيت الشعري', 'اكتب البيت الشعري أو اختره من المكتبة'],
    'مثل': ['📝 المثل', 'اكتب المثل كاملًا أو اختره من المكتبة'],
    'أخرى': ['📝 اكتب محتوى يدوي', 'اكتب أي نص تريده يدويًا'],
  };
  const [labelText, placeholder] = labels[type] || labels['جملة'];
  if ($('leaderWordLabel')) $('leaderWordLabel').textContent = labelText;
  if ($('leaderWord')) $('leaderWord').placeholder = placeholder;
  if (pickFromLibraryRow) pickFromLibraryRow.style.display = (type === 'أخرى') ? 'none' : 'flex';
}

// ربط أنواع المحتوى بمكتباتها
const LIBRARY_MAP = {
  'اسم': 'names',
  'جملة': 'sentences',
  'شعر': 'poetry',
  'مثل': 'proverbs',
};

function getCurrentLibrary() {
  const type = contentType?.value;
  const key = LIBRARY_MAP[type];
  const lib = (window.CONTENT_LIBRARY && key) ? window.CONTENT_LIBRARY[key] : null;
  return Array.isArray(lib) ? lib : [];
}

function openLibraryModal() {
  if (!libraryModal) return;
  const type = contentType?.value || 'جملة';
  if (type === 'أخرى') {
    showToast('ℹ️ خيار أخرى يدوي - اكتب محتواك مباشرة');
    return;
  }
  libraryModalTitle.textContent = `📚 اختر من مكتبة ${type} (500 عنصر)`;
  librarySearch.value = '';
  renderLibraryList('');
  libraryModal.classList.remove('hidden');
  setTimeout(() => librarySearch.focus(), 100);
}

function closeLibraryModal() {
  if (libraryModal) libraryModal.classList.add('hidden');
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightMatch(text, query) {
  if (!query) return escapeHtml(text);
  const regex = new RegExp('(' + escapeRegex(query) + ')', 'gi');
  return escapeHtml(text).replace(regex, '<mark>$1</mark>');
}

function renderLibraryList(query) {
  if (!libraryList) return;
  const library = getCurrentLibrary();
  const q = (query || '').trim();
  const filtered = q ? library.filter((item) => item.includes(q)) : library;
  libraryList.innerHTML = '';
  if (!filtered.length) {
    libraryList.innerHTML = '<div class="muted" style="text-align:center; padding:20px;">🔍 لا توجد نتائج مطابقة</div>';
  } else {
    // نعرض أول 200 عنصر للأداء
    const shown = filtered.slice(0, 200);
    shown.forEach((item) => {
      const div = document.createElement('div');
      div.className = 'library-item';
      div.innerHTML = highlightMatch(item, q);
      div.addEventListener('click', () => selectFromLibrary(item));
      libraryList.appendChild(div);
    });
  }
  if (libraryCount) {
    libraryCount.textContent = `📊 المعروض: ${Math.min(filtered.length, 200)} • الإجمالي: ${filtered.length}${filtered.length > 200 ? ' (ابحث لتدقيق النتائج)' : ''}`;
  }
}

function selectFromLibrary(item) {
  if ($('leaderWord')) {
    $('leaderWord').value = item;
    $('leaderWord').focus();
  }
  closeLibraryModal();
  showToast('✅ تم اختيار المحتوى');
}

function pickRandomFromLibrary() {
  const type = contentType?.value;
  if (type === 'أخرى') {
    showToast('ℹ️ خيار أخرى يدوي - لا توجد مكتبة للاختيار العشوائي');
    return;
  }
  const library = getCurrentLibrary();
  if (!library.length) return showToast('⚠️ المكتبة فارغة');
  const item = library[Math.floor(Math.random() * library.length)];
  selectFromLibrary(item);
  showToast('🎲 تم اختيار محتوى عشوائي');
}

openLibraryBtn?.addEventListener('click', () => { resumeAudio(); openLibraryModal(); });
randomFromLibraryBtn?.addEventListener('click', () => { resumeAudio(); pickRandomFromLibrary(); });
libraryRandomBtn?.addEventListener('click', () => { resumeAudio(); pickRandomFromLibrary(); });
closeLibraryBtn?.addEventListener('click', () => closeLibraryModal());
librarySearch?.addEventListener('input', (e) => renderLibraryList(e.target.value));
libraryModal?.addEventListener('click', (e) => { if (e.target === libraryModal) closeLibraryModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && libraryModal && !libraryModal.classList.contains('hidden')) closeLibraryModal();
});

function renderRoom(room) {
  if (!room) return;
  roomIdText.textContent = room.id;
  targetScoreText.textContent = room.targetScore;
  if (currentTargetValue) currentTargetValue.textContent = room.targetScore;
  const newTargetInput = $('newTargetScore');
  if (newTargetInput) newTargetInput.value = room.targetScore;
  scoreA.textContent = room.teamScores.A;
  scoreB.textContent = room.teamScores.B;
  renderPlayers(room.players);
  renderPending(room.pending);
  renderSolvedCard(room.lastSolved);
  renderLeaderboard(room.players);

  if (room.currentRound) {
    hideTimeoutCard();
    if (joinBox && !appState.isLeader) joinBox.classList.add('hidden');
    if (joinBox && appState.isLeader) joinBox.classList.remove('hidden');
    appState.currentRoundMissingCount = room.currentRound.missingCount;
    maskedWord.textContent = room.currentRound.maskedWord;
    roundStatus.textContent = `🎯 الجولة جارية • ${room.currentRound.contentType || 'نص'} • ${room.currentRound.missingCount} حرف ناقص`;
    roundTypeLabel.textContent = `🏷️ النوع: ${room.currentRound.contentType || 'نص'} • ⏱️ ${formatSeconds(room.currentRound.durationSeconds || 60)}`;
    roundTypeLabel.classList.remove('hidden');
    startCountdown(room.currentRound.durationSeconds || 60, room.currentRound.startedAt || Date.now());
    const alreadyGuessed = room.currentRound.guessedBy.includes(socket.id);
    const shouldShowGuessArea = !appState.isLeader && !alreadyGuessed && !room.winner;
    if (shouldShowGuessArea) {
      guessArea.classList.remove('hidden');
      if (guessInputs.children.length !== room.currentRound.missingCount) renderGuessInputs(room.currentRound.missingCount);
    } else {
      guessArea.classList.add('hidden');
    }
  } else {
    appState.currentRoundMissingCount = 0;
    clearCountdown();
    if (joinBox) joinBox.classList.remove('hidden');
    roundTypeLabel.classList.add('hidden');
    maskedWord.textContent = room.lastSolved ? room.lastSolved.fullWord : '— — —';
    roundStatus.textContent = room.lastSolved ? '✅ تم كشف الإجابة الصحيحة، القائد يقدر يبدأ جولة جديدة' : 'في انتظار القائد لبدء الجولة';
    guessInputs.innerHTML = '';
    guessArea.classList.add('hidden');
  }

  if (room.winner) {
    winnerBanner.classList.remove('hidden');
    winnerBanner.textContent = `🏆 الفريق ${room.winner} فاز بالمباراة`;
    guessArea.classList.add('hidden');
    roundStatus.textContent = '🎉 انتهت المباراة';
    clearCountdown();
  } else {
    winnerBanner.classList.add('hidden');
    winnerBanner.textContent = '';
  }
}

function openRoom(roomId, isLeader = false) {
  appState.roomId = roomId;
  appState.isLeader = isLeader;
  document.body.classList.add('game-open');
  setupPanel.classList.add('hidden');
  roomPanel.classList.remove('hidden');
  leaderControls.classList.toggle('hidden', !isLeader);
  const urlA = `${location.origin}/?room=${roomId}&team=A`;
  const urlB = `${location.origin}/?room=${roomId}&team=B`;
  if (joinLinkA) joinLinkA.value = urlA;
  if (joinLinkB) joinLinkB.value = urlB;
  roomCodeInput.value = roomId;
  if (qrBoxA) qrBoxA.innerHTML = '';
  if (qrBoxB) qrBoxB.innerHTML = '';
  try {
    if (qrBoxA) new QRCode(qrBoxA, { text: urlA, width: 150, height: 150, colorDark: '#0a0e27', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.H });
    if (qrBoxB) new QRCode(qrBoxB, { text: urlB, width: 150, height: 150, colorDark: '#0a0e27', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.H });
  } catch {
    if (qrBoxA) qrBoxA.textContent = urlA;
    if (qrBoxB) qrBoxB.textContent = urlB;
  }
}

contentType?.addEventListener('change', updateContentTypeUI);
updateContentTypeUI();

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (roundDuration) roundDuration.value = btn.dataset.sec;
    showToast(`⏱️ تم اختيار ${btn.textContent}`);
  });
});

document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(x => x.classList.remove('active'));
    btn.classList.add('active');
    $(`${btn.dataset.tab}Tab`).classList.add('active');
  });
});

soundToggleBtn?.addEventListener('click', () => {
  resumeAudio();
  appState.soundEnabled = !appState.soundEnabled;
  soundToggleBtn.textContent = appState.soundEnabled ? '🔊 الصوت مفعل' : '🔇 الصوت متوقف';
  showToast(appState.soundEnabled ? '🔊 تم تشغيل الصوت' : '🔇 تم إيقاف الصوت');
  if (appState.soundEnabled) playEventSound('save');
});

$('createRoomBtn').addEventListener('click', () => {
  resumeAudio();
  const leaderName = $('leaderName').value.trim();
  const targetScore = $('targetScore').value;
  if (!leaderName) return showToast('⚠️ أدخل اسم القائد');
  if (!appState.connected) return showToast('⏳ جاري الاتصال بالسيرفر...');
  appState.intentionalLeave = false;
  socket.emit('create-room', { leaderName, targetScore });
  showMessage('🔄 جاري إنشاء الغرفة...');
});

$('joinRoomBtn').addEventListener('click', () => {
  resumeAudio();
  const playerName = $('playerName').value.trim();
  const roomId = $('roomCode').value.trim().toUpperCase();
  const preferredTeam = $('preferredTeam')?.value || 'A';
  if (!playerName) return showToast('⚠️ أدخل اسم اللاعب');
  if (!roomId) return showToast('⚠️ أدخل رمز الغرفة');
  if (!appState.connected) return showToast('⏳ جاري الاتصال بالسيرفر...');
  appState.intentionalLeave = false;
  socket.emit('join-request', { roomId, playerName, preferredTeam, playerToken: appState.playerToken });
  showMessage(`📨 تم إرسال طلب الانضمام إلى الفريق ${preferredTeam}، بانتظار موافقة القائد`);
  showToast(`📨 تم إرسال طلبك إلى الفريق ${preferredTeam}`);
});

$('copyLinkABtn')?.addEventListener('click', async () => {
  resumeAudio();
  try {
    await navigator.clipboard.writeText(joinLinkA.value);
  } catch {
    joinLinkA.select();
    document.execCommand('copy');
  }
  showToast('✅ تم نسخ رابط الفريق A');
  playEventSound('save');
});

$('copyLinkBBtn')?.addEventListener('click', async () => {
  resumeAudio();
  try {
    await navigator.clipboard.writeText(joinLinkB.value);
  } catch {
    joinLinkB.select();
    document.execCommand('copy');
  }
  showToast('✅ تم نسخ رابط الفريق B');
  playEventSound('save');
});

$('saveSettingsBtn').addEventListener('click', () => {
  resumeAudio();
  socket.emit('update-settings', { targetScore: $('newTargetScore').value });
  showToast('💾 تم حفظ نقاط الفوز');
  playEventSound('save');
});

$('startRoundBtn').addEventListener('click', () => {
  resumeAudio();
  const word = $('leaderWord').value.trim();
  const missingCount = $('missingCount').value;
  const selectedType = contentType?.value || 'جملة';
  const durationSeconds = Number(roundDuration?.value || 60);
  if (!word || word.length < 2) {
    $('leaderWord').focus();
    return showToast('⚠️ اكتب كلمة أو جملة صحيحة');
  }
  if (!durationSeconds || durationSeconds < 10 || durationSeconds > 600) {
    roundDuration?.focus();
    return showToast('⚠️ مدة الجولة يجب تكون بين 10 و 600 ثانية');
  }
  if (!appState.connected) return showToast('⏳ جاري الاتصال بالسيرفر...');
  socket.emit('start-round', { word, missingCount, contentType: selectedType, durationSeconds });
  showMessage(`▶️ بدأ القائد الجولة • النوع: ${selectedType} • المدة: ${formatSeconds(durationSeconds)}`);
  showToast('▶️ تم بدء الجولة والعداد التنازلي');
  $('leaderWord').value = '';
  hideTimeoutCard();
  solutionCard.classList.add('hidden');
});

lockRoundBtn?.addEventListener('click', () => {
  resumeAudio();
  if (confirm('هل تريد قفل الجولة الحالية وإظهار الإجابة الصحيحة للجميع؟')) {
    socket.emit('leader-lock-round');
    showToast('🔒 تم إرسال أمر قفل الجولة');
  }
});

$('resetGameBtn').addEventListener('click', () => {
  resumeAudio();
  if (confirm('هل تريد تصفير النقاط وبدء لعبة جديدة؟')) {
    socket.emit('reset-game');
    showToast('🔄 تم تصفير اللعبة');
    clearCountdown();
    hideTimeoutCard();
  }
});

$('submitGuessBtn').addEventListener('click', () => {
  resumeAudio();
  const letters = [...guessInputs.querySelectorAll('input')].map(input => input.value.trim());
  if (letters.some(l => !l)) return showToast('⚠️ املأ كل الحروف الناقصة');
  socket.emit('submit-guess', { letters });
  showToast('📤 تم إرسال إجابتك');
});

leaveRoomBtn?.addEventListener('click', () => {
  resumeAudio();
  const msg = appState.isLeader
    ? 'هل تريد إغلاق الغرفة والخروج من اللعبة؟ (سيتم إخراج جميع اللاعبين)'
    : 'هل تريد الخروج من اللعبة؟';
  if (!confirm(msg)) return;
  appState.intentionalLeave = true;
  clearSession();
  socket.emit('leave-room');
  setTimeout(() => { location.href = location.origin + location.pathname; }, 400);
});

socket.on('connect', () => {
  appState.connected = true;
  showMessage('✅ متصل بالسيرفر');
  if (reconnectBanner) reconnectBanner.classList.remove('show');
  // محاولة استرجاع جلسة سابقة تلقائيًا من localStorage
  const saved = loadSession();
  if (saved && saved.roomId && saved.playerToken && !appState.intentionalLeave) {
    appState.playerToken = saved.playerToken;
    appState.roomId = saved.roomId;
    if (reconnectBanner) reconnectBanner.classList.add('show');
    socket.emit('resume-session', { roomId: saved.roomId, playerToken: saved.playerToken });
  }
});
socket.on('disconnect', () => {
  appState.connected = false;
  showMessage('⚠️ انقطع الاتصال... جاري إعادة الاتصال تلقائيًا');
  showToast('⚡ جاري إعادة الاتصال...');
  if (reconnectBanner && appState.hasActiveSession) reconnectBanner.classList.add('show');
});
socket.on('connect_error', (err) => showMessage(`⚠️ خطأ في الاتصال: ${err.message}`));

socket.on('room-created', ({ roomId, room, playerToken }) => {
  appState.playerToken = playerToken;
  appState.hasActiveSession = true;
  saveSession({ roomId, playerToken, isLeader: true });
  openRoom(roomId, true);
  renderRoom(room);
  showMessage(`✅ تم إنشاء الغرفة بنجاح: ${roomId}`);
  showToast(`🎉 الغرفة ${roomId} جاهزة`);
});

socket.on('session-resumed', ({ roomId, playerToken, isLeader, assignedTeam, approved, room }) => {
  appState.playerToken = playerToken;
  appState.hasActiveSession = true;
  appState.assignedTeam = assignedTeam;
  saveSession({ roomId, playerToken, isLeader });
  openRoom(roomId, !!isLeader);
  renderRoom(room);
  if (reconnectBanner) reconnectBanner.classList.remove('show');
  showMessage(`🔄 تم إعادة الاتصال والرجوع لللعبة${approved && assignedTeam ? ' • الفريق ' + assignedTeam : ''}`);
  showToast('✅ تم الرجوع لللعبة');
});

socket.on('resume-failed', (msg) => {
  if (reconnectBanner) reconnectBanner.classList.remove('show');
  clearSession();
  showMessage(`⚠️ ${msg || 'تعذر الرجوع للجلسة السابقة'}`);
});

socket.on('pending-approval', ({ roomId, playerToken, room, requestedTeam }) => {
  appState.playerToken = playerToken;
  appState.hasActiveSession = true;
  saveSession({ roomId, playerToken, isLeader: false });
  openRoom(roomId, false);
  if (room) renderRoom(room);
  if (reconnectBanner) reconnectBanner.classList.remove('show');
  showMessage(`⏳ طلبك للفريق ${requestedTeam} في انتظار موافقة القائد`);
});

socket.on('join-approved', ({ roomId, room, assignedTeam, playerToken }) => {
  if (playerToken) appState.playerToken = playerToken;
  appState.assignedTeam = assignedTeam;
  appState.hasActiveSession = true;
  saveSession({ roomId, playerToken: appState.playerToken, isLeader: false });
  openRoom(roomId, false);
  renderRoom(room);
  if (reconnectBanner) reconnectBanner.classList.remove('show');
  showMessage(`✅ تم قبولك في الفريق ${assignedTeam}`);
  showToast(`🎉 مرحباً بك في الفريق ${assignedTeam}`);
  playEventSound('save');
});

socket.on('join-error', (msg) => { showMessage(`❌ ${msg}`); showToast(`❌ ${msg}`); });
socket.on('action-error', (msg) => { showMessage(`⚠️ ${msg}`); showToast(`⚠️ ${msg}`); });
socket.on('system-message', (msg) => showMessage(msg));

socket.on('kicked', () => {
  clearSession();
  appState.intentionalLeave = true;
  alert('❌ تم طردك من الغرفة');
  location.href = location.origin + location.pathname;
});
socket.on('room-closed', () => {
  clearSession();
  appState.intentionalLeave = true;
  alert('🚪 تم إغلاق الغرفة');
  location.href = location.origin + location.pathname;
});
socket.on('you-left', () => {
  clearSession();
  appState.intentionalLeave = true;
  location.href = location.origin + location.pathname;
});
socket.on('join-rejected', () => {
  clearSession();
  appState.intentionalLeave = true;
  showToast('❌ تم رفض طلبك');
  setTimeout(() => location.href = location.origin + location.pathname, 1200);
});

socket.on('round-started', ({ maskedWord: word, missingCount, contentType: roundType, durationSeconds, startedAt }) => {
  winnerBanner.classList.add('hidden');
  winnerBanner.textContent = '';
  solutionCard.classList.add('hidden');
  hideTimeoutCard();
  if (joinBox && !appState.isLeader) joinBox.classList.add('hidden');
  maskedWord.textContent = word;
  appState.currentRoundMissingCount = missingCount;
  // تصفير عداد المحاولات في بداية كل جولة (3 محاولات لكل لاعب)
  if (!appState.isLeader) updateAttemptsBadge(3, 3);
  roundStatus.textContent = `🎯 الجولة بدأت • ${roundType || 'نص'} • ${missingCount} حرف ناقص`;
  roundTypeLabel.textContent = `🏷️ النوع: ${roundType || 'نص'} • ⏱️ ${formatSeconds(durationSeconds || 60)}`;
  roundTypeLabel.classList.remove('hidden');
  startCountdown(durationSeconds || 60, startedAt || Date.now());
  showToast('▶️ الجولة بدأت!');
  playEventSound('start');
  if (!appState.isLeader) {
    guessArea.classList.remove('hidden');
    renderGuessInputs(missingCount);
  }
});

socket.on('round-solved', ({ playerName, team, fullWord, gained }) => {
  clearCountdown();
  if (joinBox) joinBox.classList.remove('hidden');
  renderSolvedCard({ playerName, team, fullWord });
  hideTimeoutCard();
  maskedWord.textContent = fullWord;
  roundStatus.textContent = `✅ ${playerName} حل الجولة للفريق ${team}`;
  guessArea.classList.add('hidden');
  showMessage(`✅ ${playerName} كشف الإجابة الصحيحة: ${fullWord}`);
  showToast(gained > 0 ? `✅ ${playerName} حل الجولة` : '✅ تم حل الجولة');
  playEventSound('solved');
});

socket.on('round-time-up', ({ fullWord, contentType: roundType }) => {
  clearCountdown();
  solutionCard.classList.add('hidden');
  if (joinBox) joinBox.classList.remove('hidden');
  showTimeoutCard(fullWord);
  maskedWord.textContent = fullWord;
  roundStatus.textContent = `⏰ انتهى وقت الجولة • ${roundType || 'نص'}`;
  guessArea.classList.add('hidden');
  showMessage(`⏰ انتهى الوقت، والإجابة الصحيحة هي: ${fullWord}`);
  showToast('⏰ انتهى وقت الجولة', 4000);
  playEventSound('timeout');
});

socket.on('round-locked', ({ fullWord, contentType: roundType }) => {
  clearCountdown();
  solutionCard.classList.add('hidden');
  if (joinBox) joinBox.classList.remove('hidden');
  showTimeoutCard(fullWord);
  maskedWord.textContent = fullWord;
  roundStatus.textContent = `🔒 تم قفل الجولة بواسطة القائد • ${roundType || 'نص'}`;
  guessArea.classList.add('hidden');
  showMessage(`🔒 القائد قفل الجولة، والإجابة الصحيحة هي: ${fullWord}`);
  showToast('🔒 تم قفل الجولة وإظهار الإجابة', 4000);
  playEventSound('lock');
});

socket.on('guess-result', ({ gained, canRetry, attemptsLeft, maxAttempts, attemptNumber }) => {
  if (canRetry) {
    // إجابة خاطئة تمامًا: فرّغ الخانات واسمح بإعادة المحاولة
    const inputs = [...guessInputs.querySelectorAll('input')];
    inputs.forEach((inp) => { inp.value = ''; inp.classList.add('wrong-flash'); });
    setTimeout(() => inputs.forEach((inp) => inp.classList.remove('wrong-flash')), 700);
    if (inputs[0]) inputs[0].focus();

    // تنبيه حسب عدد المحاولات المتبقية
    let alertText = '❌ خطأ!';
    let messageText = '❌ إجابة خاطئة';
    if (attemptsLeft === 2) {
      alertText = '⚠️ خطأ! باقي لك محاولتين';
      messageText = `❌ محاولة ${attemptNumber} خاطئة • باقي لك محاولتين`;
    } else if (attemptsLeft === 1) {
      alertText = '⚠️ باقي لك محاولة واحدة فقط!';
      messageText = `❌ محاولة ${attemptNumber} خاطئة • باقي لك محاولة واحدة`;
    }

    // تحديث عداد المحاولات في الواجهة
    updateAttemptsBadge(attemptsLeft, maxAttempts);

    showMessage(messageText);
    showToast(alertText, 3500);
    return;
  }

  // إذا ما يقدر يعيد (إما حل، أو استنفد المحاولات، أو انتهت الجولة)
  guessArea.classList.add('hidden');
  updateAttemptsBadge(0, maxAttempts || 3);

  if (gained === 0 && attemptsLeft === 0) {
    showMessage(`❌ استنفدت محاولاتك الثلاث في هذه الجولة`);
    showToast('❌ انتهت محاولاتك في هذه الجولة', 4000);
  } else {
    showMessage(`🎯 حصلت على ${gained} نقطة لهذه الجولة`);
    showToast(gained > 0 ? `🎉 +${gained} نقطة!` : '❌ لم تصب أي حرف');
  }
});

// دالة تحديث عداد المحاولات المتبقية
function updateAttemptsBadge(attemptsLeft, maxAttempts) {
  const badge = document.getElementById('attemptsBadge');
  if (!badge) return;
  if (attemptsLeft > 0) {
    badge.classList.remove('hidden');
    const emoji = attemptsLeft === 1 ? '⚠️' : attemptsLeft === 2 ? '🔶' : '🎯';
    const text = attemptsLeft === 1
      ? 'أخر محاولة!'
      : attemptsLeft === 2
        ? 'باقي لك محاولتين'
        : `باقي لك ${attemptsLeft} محاولات`;
    badge.className = 'attempts-badge ' + (attemptsLeft === 1 ? 'danger' : attemptsLeft === 2 ? 'warning' : 'ok');
    badge.textContent = `${emoji} ${text}`;
  } else {
    badge.classList.add('hidden');
  }
}

socket.on('game-winner', ({ team, score }) => {
  clearCountdown();
  guessArea.classList.add('hidden');
  winnerBanner.classList.remove('hidden');
  winnerBanner.textContent = `🏆 الفريق ${team} فاز بعد وصوله إلى ${score} نقطة`;
  showToast(`🏆 الفريق ${team} فاز!`, 5000);
  playEventSound('winner');
});

socket.on('room-updated', (room) => renderRoom(room));
socket.on('leader-panel', (room) => renderRoom(room));

const params = new URLSearchParams(location.search);
const roomFromUrl = params.get('room');
const teamFromUrl = params.get('team');
if (roomFromUrl) {
  document.querySelector('[data-tab="join"]').click();
  roomCodeInput.value = roomFromUrl.toUpperCase();
  if (teamFromUrl === 'A' || teamFromUrl === 'B') {
    const preferredTeamSelect = $('preferredTeam');
    if (preferredTeamSelect) preferredTeamSelect.value = teamFromUrl;
    showMessage(`🔗 تم تعبئة رمز الغرفة واختيار الفريق ${teamFromUrl} من رابط الدعوة أو الـ QR`);
  } else {
    showMessage('🔗 تم تعبئة رمز الغرفة من رابط الدعوة أو الـ QR');
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (document.activeElement === $('leaderName') || document.activeElement === $('targetScore')) $('createRoomBtn').click();
  else if (document.activeElement === $('playerName') || document.activeElement === $('roomCode')) $('joinRoomBtn').click();
  else if (document.activeElement === $('leaderWord')) {
    if (!e.shiftKey) {
      e.preventDefault();
      $('startRoundBtn').click();
    }
  } else if (document.activeElement && document.activeElement.parentElement === guessInputs) {
    const allFilled = [...guessInputs.querySelectorAll('input')].every(i => i.value.trim());
    if (allFilled) $('submitGuessBtn').click();
  }
});
