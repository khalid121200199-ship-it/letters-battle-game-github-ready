const express = require('express');
const http = require('http');
const crypto = require('crypto');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 15;
const RECONNECT_GRACE_MS = 60 * 1000; // منح اللاعب فرصة 60 ثانية لإعادة الاتصال بعد الانقطاع
const rooms = new Map();

app.use(express.static(path.join(__dirname, 'public')));

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? makeRoomCode() : code;
}

function makeToken() {
  return crypto.randomBytes(18).toString('hex');
}

function sanitizeWord(word) {
  return (word || '').trim().replace(/\s+/g, ' ');
}

function getRoom(roomId) {
  return rooms.get(roomId);
}

function findPlayerByToken(room, token) {
  if (!room || !token) return null;
  for (const player of room.players.values()) {
    if (player.token === token) return player;
  }
  return null;
}

function countApprovedPlayers(room) {
  return [...room.players.values()].filter((p) => p.approved).length;
}

function hasDuplicateName(room, name, excludeToken = null) {
  const normalized = String(name || '').trim().toLowerCase();
  return [...room.players.values()].some((player) => player.token !== excludeToken && player.name.trim().toLowerCase() === normalized);
}

function publicPlayer(player) {
  return {
    id: player.id,
    name: player.name,
    team: player.team,
    requestedTeam: player.requestedTeam || player.team,
    isLeader: player.isLeader,
    approved: player.approved,
    online: !!player.online,
    personalScore: player.personalScore || 0,
    roundsWon: player.roundsWon || 0,
  };
}

function getPublicRoom(room) {
  return {
    id: room.id,
    targetScore: room.targetScore,
    teamScores: room.teamScores,
    players: [...room.players.values()].map(publicPlayer),
    pending: room.pending.map((p) => ({ id: p.id, name: p.name, requestedTeam: p.requestedTeam })),
    currentRound: room.currentRound
      ? {
          maskedWord: room.currentRound.maskedWord,
          missingCount: room.currentRound.missingLetters.length,
          contentType: room.currentRound.contentType,
          guessedBy: [...room.currentRound.guessedBy],
          revealedLetters: room.currentRound.revealedLetters,
          durationSeconds: room.currentRound.durationSeconds,
          startedAt: room.currentRound.startedAt,
        }
      : null,
    lastSolved: room.lastSolved,
    winner: room.winner,
  };
}

function emitRoom(roomId) {
  const room = getRoom(roomId);
  if (!room) return;
  io.to(roomId).emit('room-updated', getPublicRoom(room));
  const leader = [...room.players.values()].find((p) => p.isLeader);
  if (leader && leader.id) io.to(leader.id).emit('leader-panel', getPublicRoom(room));
}

function balanceTeam(room) {
  const counts = { A: 0, B: 0 };
  for (const player of room.players.values()) {
    if (player.approved && !player.isLeader) counts[player.team] += 1;
  }
  return counts.A <= counts.B ? 'A' : 'B';
}

function clearRoundTimer(room) {
  if (room?.roundTimer) {
    clearTimeout(room.roundTimer);
    room.roundTimer = null;
  }
}

function clearPlayerDisconnectTimer(player) {
  if (player?.disconnectTimer) {
    clearTimeout(player.disconnectTimer);
    player.disconnectTimer = null;
  }
}

function scheduleRemovalIfLeaderMissing(room) {
  const leader = [...room.players.values()].find((p) => p.isLeader);
  if (!leader) return;
  if (!leader.online) {
    // إذا انقطع اتصال القائد، ننتظر مدة الـ grace ثم نغلق الغرفة
    clearPlayerDisconnectTimer(leader);
    leader.disconnectTimer = setTimeout(() => {
      const stillLeader = [...room.players.values()].find((p) => p.isLeader && p.token === leader.token);
      if (stillLeader && !stillLeader.online) {
        clearRoundTimer(room);
        io.to(room.id).emit('system-message', 'تم إغلاق الغرفة بسبب انقطاع اتصال القائد لفترة طويلة');
        for (const player of room.players.values()) {
          if (player.id) io.to(player.id).emit('room-closed');
        }
        rooms.delete(room.id);
      }
    }, RECONNECT_GRACE_MS);
  }
}

function markPlayerDisconnected(socketId) {
  for (const room of rooms.values()) {
    for (const player of room.players.values()) {
      if (player.id === socketId) {
        player.online = false;
        player.id = null; // socket جديد سيُعاد ربطه لاحقًا بالتوكن
        // بدل الحذف الفوري، نعطي فرصة لإعادة الاتصال
        clearPlayerDisconnectTimer(player);
        if (player.isLeader) {
          scheduleRemovalIfLeaderMissing(room);
        }
        emitRoom(room.id);
        return;
      }
    }
    // البحث في قائمة الانتظار
    const pendingIndex = room.pending.findIndex((p) => p.id === socketId);
    if (pendingIndex !== -1) {
      // لاعب في الانتظار انقطع قبل الموافقة، نحذفه
      room.pending.splice(pendingIndex, 1);
      // نحذفه من players أيضًا إذا كان مضاف
      for (const [key, pl] of room.players.entries()) {
        if (pl.id === socketId && !pl.approved) {
          room.players.delete(key);
          break;
        }
      }
      emitRoom(room.id);
      return;
    }
  }
}

function forceExitPlayer(room, player) {
  if (!room || !player) return;
  clearPlayerDisconnectTimer(player);
  room.pending = room.pending.filter((p) => p.token !== player.token);
  if (room.currentRound && player.id) room.currentRound.guessedBy.delete(player.id);
  const targetSocket = player.id ? io.sockets.sockets.get(player.id) : null;
  if (targetSocket) {
    targetSocket.leave(room.id);
    targetSocket.data.roomId = null;
    targetSocket.data.playerToken = null;
  }
  // إزالته من الـ players Map
  for (const [key, pl] of room.players.entries()) {
    if (pl.token === player.token) {
      room.players.delete(key);
      break;
    }
  }
}

function buildMaskedWord(word, missingCount) {
  const candidates = [];
  for (let i = 0; i < word.length; i += 1) {
    if (word[i] !== ' ') candidates.push(i);
  }
  const count = Math.min(Math.max(1, missingCount), Math.min(3, candidates.length));
  const chosen = [];
  const temp = [...candidates];
  while (chosen.length < count && temp.length) {
    const index = Math.floor(Math.random() * temp.length);
    chosen.push(temp.splice(index, 1)[0]);
  }
  chosen.sort((a, b) => a - b);

  const chars = word.split('');
  const missingLetters = chosen.map((i) => word[i]);
  chosen.forEach((i) => {
    chars[i] = '_';
  });

  return {
    maskedWord: chars.join(''),
    missingIndices: chosen,
    missingLetters,
  };
}

function finishRoundDueToTimeout(room) {
  if (!room || !room.currentRound) return;
  const solvedWord = room.currentRound.originalWord;
  const contentType = room.currentRound.contentType;
  room.lastSolved = {
    playerName: 'انتهى الوقت',
    team: '—',
    fullWord: solvedWord,
    contentType,
  };
  room.currentRound = null;
  clearRoundTimer(room);
  io.to(room.id).emit('round-time-up', {
    fullWord: solvedWord,
    contentType,
  });
  io.to(room.id).emit('system-message', `انتهى وقت الجولة، والإجابة الصحيحة هي: ${solvedWord}`);
  emitRoom(room.id);
}

function lockRoundManually(room) {
  if (!room || !room.currentRound) return;
  const solvedWord = room.currentRound.originalWord;
  const contentType = room.currentRound.contentType;
  room.lastSolved = {
    playerName: 'القائد',
    team: '—',
    fullWord: solvedWord,
    contentType,
  };
  room.currentRound = null;
  clearRoundTimer(room);
  io.to(room.id).emit('round-locked', {
    fullWord: solvedWord,
    contentType,
  });
  io.to(room.id).emit('system-message', `القائد قفل الجولة، والإجابة الصحيحة هي: ${solvedWord}`);
  emitRoom(room.id);
}

io.on('connection', (socket) => {
  socket.on('create-room', ({ leaderName, targetScore, playerToken }) => {
    const roomId = makeRoomCode();
    const cleanName = (leaderName || 'القائد').trim().slice(0, 30) || 'القائد';
    const parsedTarget = Math.max(1, Math.min(1000, Number(targetScore) || 20));
    const token = playerToken && String(playerToken).length >= 16 ? String(playerToken) : makeToken();

    const room = {
      id: roomId,
      targetScore: parsedTarget,
      teamScores: { A: 0, B: 0 },
      players: new Map(),
      pending: [],
      currentRound: null,
      lastSolved: null,
      winner: null,
      roundTimer: null,
    };

    const leader = {
      id: socket.id,
      token,
      name: cleanName,
      team: 'A',
      approved: true,
      isLeader: true,
      online: true,
      personalScore: 0,
      roundsWon: 0,
      roomId,
    };

    room.players.set(token, leader);
    rooms.set(roomId, room);
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.playerToken = token;

    socket.emit('room-created', {
      roomId,
      playerToken: token,
      room: getPublicRoom(room),
    });
  });

  // إعادة الانضمام التلقائي بعد التحديث أو انقطاع الاتصال
  socket.on('resume-session', ({ roomId, playerToken }) => {
    const room = getRoom((roomId || '').toUpperCase().trim());
    if (!room) {
      socket.emit('resume-failed', 'الغرفة لم تعد موجودة');
      return;
    }
    const player = findPlayerByToken(room, playerToken);
    if (!player) {
      socket.emit('resume-failed', 'لم يتم العثور على جلستك في هذه الغرفة');
      return;
    }
    // إعادة ربط اللاعب بجلسة socket جديدة
    clearPlayerDisconnectTimer(player);
    player.id = socket.id;
    player.online = true;
    socket.join(room.id);
    socket.data.roomId = room.id;
    socket.data.playerToken = player.token;

    socket.emit('session-resumed', {
      roomId: room.id,
      playerToken: player.token,
      isLeader: !!player.isLeader,
      assignedTeam: player.team,
      approved: !!player.approved,
      requestedTeam: player.requestedTeam || player.team || 'A',
      room: getPublicRoom(room),
    });
    io.to(room.id).emit('system-message', `${player.name} عاد إلى الغرفة`);
    emitRoom(room.id);
  });

  socket.on('join-request', ({ roomId, playerName, preferredTeam, playerToken }) => {
    const room = getRoom((roomId || '').toUpperCase().trim());
    if (!room) {
      socket.emit('join-error', 'الغرفة غير موجودة');
      return;
    }

    // إذا كان اللاعب لديه توكن سابق في نفس الغرفة، نعيد ربطه بدل إنشاء طلب جديد
    if (playerToken) {
      const existingPlayer = findPlayerByToken(room, playerToken);
      if (existingPlayer) {
        clearPlayerDisconnectTimer(existingPlayer);
        existingPlayer.id = socket.id;
        existingPlayer.online = true;
        socket.join(room.id);
        socket.data.roomId = room.id;
        socket.data.playerToken = existingPlayer.token;

        if (existingPlayer.approved) {
          socket.emit('join-approved', {
            roomId: room.id,
            playerToken: existingPlayer.token,
            room: getPublicRoom(room),
            assignedTeam: existingPlayer.team,
          });
        } else {
          socket.emit('pending-approval', {
            roomId: room.id,
            playerToken: existingPlayer.token,
            room: getPublicRoom(room),
            requestedTeam: existingPlayer.requestedTeam,
          });
        }
        emitRoom(room.id);
        return;
      }
    }

    if (countApprovedPlayers(room) >= MAX_PLAYERS) {
      socket.emit('join-error', 'الغرفة ممتلئة، الحد الأقصى 15 لاعب');
      return;
    }

    const cleanName = (playerName || 'لاعب').trim().slice(0, 30) || 'لاعب';
    if (hasDuplicateName(room, cleanName)) {
      socket.emit('join-error', 'الاسم مستخدم بالفعل داخل الغرفة، اختر اسمًا آخر');
      return;
    }

    const requestedTeam = preferredTeam === 'B' ? 'B' : 'A';
    const token = makeToken();

    const player = {
      id: socket.id,
      token,
      name: cleanName,
      team: null,
      requestedTeam,
      approved: false,
      isLeader: false,
      online: true,
      personalScore: 0,
      roundsWon: 0,
      roomId: room.id,
    };

    room.players.set(token, player);
    room.pending.push({ id: socket.id, name: cleanName, requestedTeam, token });
    socket.data.roomId = room.id;
    socket.data.playerToken = token;

    socket.emit('pending-approval', {
      roomId: room.id,
      playerToken: token,
      room: getPublicRoom(room),
      requestedTeam,
    });
    const leader = [...room.players.values()].find((p) => p.isLeader);
    if (leader && leader.id) io.to(leader.id).emit('system-message', `طلب انضمام جديد من ${cleanName} إلى الفريق ${requestedTeam}`);
    emitRoom(room.id);
  });

  function requireLeader() {
    const room = getRoom(socket.data.roomId);
    if (!room) return null;
    const requester = findPlayerByToken(room, socket.data.playerToken);
    if (!requester || !requester.isLeader) return null;
    return room;
  }

  socket.on('leader-approve', ({ playerId, playerToken }) => {
    const room = requireLeader();
    if (!room) return;

    let player = null;
    if (playerToken) player = findPlayerByToken(room, playerToken);
    if (!player && playerId) {
      for (const p of room.players.values()) {
        if (p.id === playerId) { player = p; break; }
      }
    }
    if (!player || player.approved) return;

    if (countApprovedPlayers(room) >= MAX_PLAYERS) {
      socket.emit('action-error', 'لا يمكن قبول المزيد، الغرفة وصلت للحد الأقصى 15 لاعب');
      if (player.id) io.to(player.id).emit('join-error', 'امتلأت الغرفة قبل قبول طلبك');
      room.pending = room.pending.filter((p) => p.token !== player.token);
      room.players.delete(player.token);
      emitRoom(room.id);
      return;
    }

    player.approved = true;
    player.team = player.requestedTeam === 'B' ? 'B' : 'A';
    room.pending = room.pending.filter((p) => p.token !== player.token);

    if (player.id) {
      io.sockets.sockets.get(player.id)?.join(room.id);
      io.to(player.id).emit('join-approved', {
        roomId: room.id,
        playerToken: player.token,
        room: getPublicRoom(room),
        assignedTeam: player.team,
      });
      io.to(player.id).emit('system-message', `تم قبولك في الفريق ${player.team}`);
    }
    emitRoom(room.id);
  });

  socket.on('leader-reject', ({ playerId, playerToken }) => {
    const room = requireLeader();
    if (!room) return;
    let player = null;
    if (playerToken) player = findPlayerByToken(room, playerToken);
    if (!player && playerId) {
      for (const p of room.players.values()) {
        if (p.id === playerId) { player = p; break; }
      }
    }
    if (!player) return;
    forceExitPlayer(room, player);
    if (player.id) io.to(player.id).emit('join-rejected');
    emitRoom(room.id);
  });

  socket.on('leader-kick', ({ playerId, playerToken }) => {
    const room = requireLeader();
    if (!room) return;
    let player = null;
    if (playerToken) player = findPlayerByToken(room, playerToken);
    if (!player && playerId) {
      for (const p of room.players.values()) {
        if (p.id === playerId) { player = p; break; }
      }
    }
    if (!player || player.isLeader) return;
    const targetId = player.id;
    forceExitPlayer(room, player);
    if (targetId) io.to(targetId).emit('kicked');
    emitRoom(room.id);
  });

  socket.on('update-settings', ({ targetScore }) => {
    const room = requireLeader();
    if (!room) return;
    room.targetScore = Math.max(1, Math.min(1000, Number(targetScore) || room.targetScore));
    emitRoom(room.id);
  });

  socket.on('leader-lock-round', () => {
    const room = requireLeader();
    if (!room) return;
    if (!room.currentRound) {
      socket.emit('action-error', 'لا توجد جولة جارية حالياً لقفلها');
      return;
    }
    lockRoundManually(room);
  });

  socket.on('start-round', ({ word, missingCount, contentType, durationSeconds }) => {
    const room = requireLeader();
    if (!room) return;

    const approvedPlayers = [...room.players.values()].filter((p) => p.approved);
    if (approvedPlayers.length < 2) {
      socket.emit('action-error', 'لازم يكون فيه لاعبين على الأقل داخل الغرفة');
      return;
    }

    const cleanWord = sanitizeWord(word);
    if (!cleanWord || cleanWord.length < 2) {
      socket.emit('action-error', 'اكتب كلمة أو جملة صحيحة');
      return;
    }

    const parsedDuration = Math.max(10, Math.min(600, Number(durationSeconds) || 60));
    const built = buildMaskedWord(cleanWord, Number(missingCount) || 1);
    clearRoundTimer(room);
    room.lastSolved = null;
    room.currentRound = {
      originalWord: cleanWord,
      contentType: ['اسم', 'جملة', 'شعر', 'مثل'].includes(contentType) ? contentType : 'جملة',
      maskedWord: built.maskedWord,
      missingIndices: built.missingIndices,
      missingLetters: built.missingLetters,
      guessedBy: new Set(),
      attempts: new Map(), // عدد محاولات كل لاعب في هذه الجولة
      maxAttempts: 3,
      revealedLetters: Array(built.missingLetters.length).fill(false),
      durationSeconds: parsedDuration,
      startedAt: Date.now(),
    };
    room.winner = null;

    room.roundTimer = setTimeout(() => {
      finishRoundDueToTimeout(room);
    }, parsedDuration * 1000);

    io.to(room.id).emit('round-started', {
      maskedWord: built.maskedWord,
      missingCount: built.missingLetters.length,
      contentType: room.currentRound.contentType,
      durationSeconds: parsedDuration,
      startedAt: room.currentRound.startedAt,
    });
    emitRoom(room.id);
  });

  socket.on('submit-guess', ({ letters }) => {
    const room = getRoom(socket.data.roomId);
    if (!room || !room.currentRound) return;
    if (room.winner) {
      socket.emit('action-error', 'انتهت المباراة، اطلب من القائد بدء لعبة جديدة');
      return;
    }
    const player = findPlayerByToken(room, socket.data.playerToken);
    if (!player || !player.approved) return;
    if (room.currentRound.guessedBy.has(player.token)) {
      socket.emit('action-error', 'أنت جاوبت بالفعل في هذه الجولة');
      return;
    }

    // تحقق من عدد المحاولات المستخدمة
    const maxAttempts = room.currentRound.maxAttempts || 3;
    const usedAttempts = room.currentRound.attempts.get(player.token) || 0;
    if (usedAttempts >= maxAttempts) {
      socket.emit('action-error', `استنفدت محاولاتك الثلاث في هذه الجولة`);
      return;
    }

    const guessArray = Array.isArray(letters)
      ? letters.map((x) => String(x || '').trim().charAt(0))
      : [];

    if (guessArray.length !== room.currentRound.missingLetters.length) {
      socket.emit('action-error', 'عدد الحروف المدخلة غير صحيح');
      return;
    }
    if (guessArray.some((letter) => !letter)) {
      socket.emit('action-error', 'يرجى تعبئة كل الحروف الناقصة');
      return;
    }

    // تسجيل المحاولة
    const newAttemptCount = usedAttempts + 1;
    room.currentRound.attempts.set(player.token, newAttemptCount);
    const attemptsLeft = maxAttempts - newAttemptCount;

    let gained = 0;
    const isPerfectAnswer = guessArray.every((guess, index) => guess === room.currentRound.missingLetters[index]);

    guessArray.forEach((guess, index) => {
      if (!room.currentRound.revealedLetters[index] && guess === room.currentRound.missingLetters[index]) {
        room.currentRound.revealedLetters[index] = true;
        gained += 1;
      }
    });

    // إذا حصل على نقاط أو استنفد المحاولات، أنهينا دوره في هذه الجولة
    if (gained > 0 || attemptsLeft <= 0) {
      room.currentRound.guessedBy.add(player.token);
    }

    room.teamScores[player.team] += gained;
    player.personalScore = (player.personalScore || 0) + gained;

    let solvedWordForMessage = null;
    if (isPerfectAnswer) {
      solvedWordForMessage = room.currentRound.originalWord;
      player.roundsWon = (player.roundsWon || 0) + 1;
      room.lastSolved = {
        playerName: player.name,
        team: player.team,
        fullWord: room.currentRound.originalWord,
        contentType: room.currentRound.contentType,
      };
      clearRoundTimer(room);
      io.to(room.id).emit('round-solved', {
        playerName: player.name,
        team: player.team,
        fullWord: room.currentRound.originalWord,
        contentType: room.currentRound.contentType,
        gained,
      });
      room.currentRound = null;
    }

    let winner = null;
    if (room.teamScores[player.team] >= room.targetScore) {
      winner = player.team;
      room.winner = winner;
      io.to(room.id).emit('game-winner', {
        team: winner,
        score: room.teamScores[winner],
      });
    }

    // يقدر يعيد المحاولة فقط إذا: إجابة خاطئة تمامًا + ما فاز فريق + الجولة ما زالت + باقي محاولات
    const canRetry = gained === 0 && !isPerfectAnswer && !winner && !!room.currentRound && attemptsLeft > 0;

    socket.emit('guess-result', {
      gained,
      canRetry,
      attemptsLeft,
      maxAttempts,
      attemptNumber: newAttemptCount,
      correctLetters: room.currentRound?.missingLetters || [],
      winner,
    });

    if (isPerfectAnswer && solvedWordForMessage) {
      io.to(room.id).emit('system-message', `${player.name} حل الجولة وكشف الكلمة: ${solvedWordForMessage}`);
    } else {
      io.to(room.id).emit('system-message', `${player.name} حصل على ${gained} نقطة للفريق ${player.team}`);
    }
    emitRoom(room.id);
  });

  socket.on('reset-game', () => {
    const room = requireLeader();
    if (!room) return;
    clearRoundTimer(room);
    room.teamScores = { A: 0, B: 0 };
    room.currentRound = null;
    room.lastSolved = null;
    room.winner = null;
    // تصفير النقاط الفردية لكل اللاعبين
    for (const p of room.players.values()) {
      p.personalScore = 0;
      p.roundsWon = 0;
    }
    io.to(room.id).emit('system-message', 'تم تصفير النقاط وبدء لعبة جديدة');
    emitRoom(room.id);
  });

  // خروج طوعي فقط (زر خروج من اللعبة)
  socket.on('leave-room', () => {
    const room = getRoom(socket.data.roomId);
    if (!room) return;
    const player = findPlayerByToken(room, socket.data.playerToken);
    if (!player) return;

    if (player.isLeader) {
      // القائد يغلق الغرفة
      clearRoundTimer(room);
      io.to(room.id).emit('system-message', 'تم إغلاق الغرفة لأن القائد خرج من اللعبة');
      for (const p of room.players.values()) {
        if (p.id) io.to(p.id).emit('room-closed');
      }
      rooms.delete(room.id);
      return;
    }

    const targetId = player.id;
    forceExitPlayer(room, player);
    if (targetId) io.to(targetId).emit('you-left');
    io.to(room.id).emit('system-message', `${player.name} خرج من اللعبة`);
    emitRoom(room.id);
  });

  socket.on('disconnect', () => {
    // بدل الحذف الفوري، نعتبر اللاعب "غير متصل مؤقتًا" ونحفظ حالته
    markPlayerDisconnected(socket.id);
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
