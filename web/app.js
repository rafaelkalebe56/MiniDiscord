(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'miniDiscordTokenV1';
  const AUDIO_MODE_KEY = 'miniDiscordAudioModeV1';
  const MAX_PHOTO = 3 * 1024 * 1024;
  const MAX_RECORD_SECONDS = 60;
  const VOLUME_KEY = 'miniDiscordUserAudioV1';
  const ICON_USER = '<svg aria-hidden="true"><use href="#i-user"></use></svg>';
  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '', me: null, iceServers: [],
    active: false, syncing: false, syncTimer: null, messageTimer: null,
    eventCursor: 0, signalCursor: 0, messageCursor: 0,
    people: new Map(), participantNodes: new Map(), photoUrls: new Map(),
    messages: [], peers: new Map(), audioElements: new Map(), voiceMeters: new Map(),
    shares: new Map(), focusedShareId: null, screenStream: null,
    micStream: null, micMuted: false, audioMuted: false, audioMode: localStorage.getItem(AUDIO_MODE_KEY) || 'voice',
    audioContext: null, voiceFrame: null, replyTo: null,
    currentMessageAudio: null, audioUnlockNotice: false,
    recorder: null, recorderChunks: [], recorderStartedAt: 0, recorderTimer: null, recordingStream: null,
    recordingBlob: null, recordingMime: '', recordingDuration: 0, discardRecording: false,
    objectUrls: new Set(), syncFailures: 0, lastShareCount: 0, session: 0, rejoining: false, userAudio: new Map(),
  };

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  async function request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (state.token) headers.set('Authorization', `Bearer ${state.token}`);
    if (options.json !== undefined) {
      headers.set('Content-Type', 'application/json');
      options.body = JSON.stringify(options.json);
      delete options.json;
    }
    const response = await fetch(path, { ...options, headers, cache: 'no-store' });
    const type = response.headers.get('content-type') || '';
    let body;
    if (type.includes('application/json')) body = await response.json();
    else body = await response.text();
    if (!response.ok) {
      const message = body && typeof body === 'object' ? body.error || 'Não foi possível concluir.' : 'Não foi possível concluir.';
      throw new ApiError(message, response.status);
    }
    return body;
  }

  const get = (path) => request(path);
  const post = (path, json) => request(path, { method: 'POST', json: json || {} });
  const rawPost = (path, body, headers = {}) => request(path, { method: 'POST', body, headers });

  function toast(message, kind = '') {
    const node = document.createElement('div');
    node.className = `toast ${kind}`.trim();
    node.textContent = message;
    $('toast-region').append(node);
    window.setTimeout(() => node.remove(), 3600);
  }

  function setEntryMode(mode) {
    const visibleForm = mode === 'legacy' ? 'legacy-password-form' : `${mode}-form`;
    for (const id of ['setup-form', 'login-form', 'register-form', 'legacy-password-form']) {
      $(id).hidden = id !== visibleForm;
    }
    $('entry-error').textContent = '';
    const titles = { setup: 'Configurar sala', login: 'Entrar', register: 'Criar conta', legacy: 'Definir senha' };
    const descriptions = { setup: 'Crie a conta do proprietário.', login: 'Entre com seu nome de usuário e senha.',
      register: 'Escolha um nome de usuário e uma senha.', legacy: 'Sua conta antiga precisa de uma senha para continuar.' };
    $('entry-title').textContent = titles[mode] || 'Entrar';
    $('entry-description').textContent = descriptions[mode] || '';
  }

  async function acceptToken(token) {
    saveToken(token);
    state.me = await get('/api/me');
    if (state.me.needs_password) {
      setEntryMode('legacy');
      $('legacy-password').focus();
      return;
    }
    await enterRoom();
  }

  async function boot() {
    state.iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
    if (state.token) {
      try {
        state.me = await get('/api/me');
        if (state.me.needs_password) {
          setEntryMode('legacy');
          return;
        }
        await enterRoom();
        return;
      } catch (error) {
        if (error.status !== 401) $('entry-error').textContent = error.message;
        state.token = '';
        localStorage.removeItem(TOKEN_KEY);
      }
    }
    try {
      const status = await get('/api/status');
      setEntryMode(status.owner_setup_needed ? 'setup' : 'login');
    } catch (error) {
      setEntryMode('login');
      $('entry-error').textContent = error.message;
    }
  }

  $('setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('setup-form').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await post('/api/bootstrap', { name: $('setup-name').value,
        password: $('setup-password').value, code: $('setup-code').value });
      await acceptToken(result.token);
    } catch (error) { $('entry-error').textContent = error.message; }
    finally { button.disabled = false; }
  });

  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('login-form').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await post('/api/login', { name: $('login-name').value, password: $('login-password').value });
      await acceptToken(result.token);
    } catch (error) { $('entry-error').textContent = error.message; }
    finally { button.disabled = false; }
  });

  $('register-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('register-form').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await post('/api/register', { name: $('register-name').value, password: $('register-password').value });
      await acceptToken(result.token);
    } catch (error) { $('entry-error').textContent = error.message; }
    finally { button.disabled = false; }
  });

  $('legacy-password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('legacy-password-form').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await post('/api/account/password', { password: $('legacy-password').value });
      state.me = await get('/api/me');
      await enterRoom();
    } catch (error) { $('entry-error').textContent = error.message; }
    finally { button.disabled = false; }
  });

  $('show-register').addEventListener('click', () => setEntryMode('register'));
  $('show-login').addEventListener('click', () => setEntryMode('login'));

  function saveToken(token) {
    state.token = token;
    localStorage.setItem(TOKEN_KEY, token);
  }

  window.addEventListener('pagehide', () => {
    if (state.active && state.token) {
      fetch('/api/leave', { method: 'POST', keepalive: true,
        headers: { 'Authorization': `Bearer ${state.token}`, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    }
  });

  async function enterRoom() {
    const result = await post('/api/enter', {});
    state.session += 1;
    try {
      const config = await get('/api/config');
      state.iceServers = config.ice_servers || state.iceServers;
    } catch (_) {}
    state.me = result.profile || state.me;
    state.eventCursor = Number(result.event_cursor || 0);
    state.signalCursor = 0;
    state.active = true;
    $('entry-screen').hidden = true;
    $('left-screen').hidden = true;
    $('room-screen').hidden = false;
    $('connection-state').textContent = 'Conectado';
    $('connection-state').classList.remove('offline');
    $('reconnect-button').hidden = true;
    $('settings-current-name').textContent = state.me.name;
    $('profile-name').value = state.me.name;
    const modeInput = document.querySelector(`input[name="audio-mode"][value="${state.audioMode}"]`);
    if (modeInput) modeInput.checked = true;
    hideAppLoading();
    // Não bloqueie a entrada na sala enquanto o navegador aguarda a permissão do microfone.
    startMicrophone();
    await fetchMessages(true);
    beginLoops();
    await syncOnce();
  }

  async function startMicrophone() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('Este navegador não permite acesso ao microfone nesta conexão.', 'error');
      return false;
    }
    const currentTrack = state.micStream?.getAudioTracks().find((track) => track.readyState === 'live');
    if (currentTrack) {
      await replaceMicrophoneTracks();
      return true;
    }
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
      const track = fresh.getAudioTracks()[0];
      if (!track || track.readyState !== 'live') throw new Error('Nenhuma faixa de áudio ativa foi disponibilizada.');
      const previous = state.micStream;
      state.micStream = fresh;
      state.micMuted = false;
      track.addEventListener('ended', () => {
        if (state.micStream !== fresh) return;
        state.micMuted = true;
        updateDock();
        toast('O microfone foi desconectado. Toque em Microfone para tentar novamente.', 'error');
      }, { once: true });
      await replaceMicrophoneTracks();
      previous?.getTracks().forEach((oldTrack) => oldTrack.stop());
      startVoiceMeter(state.me.id, fresh);
      updateDock();
      return true;
    } catch (error) {
      console.warn('Microfone:', error);
      state.micStream = null;
      state.micMuted = true;
      updateDock();
      toast(microphoneError(error), 'error');
      return false;
    }
  }

  function microphoneError(error) {
    const reasons = {
      NotAllowedError: 'Microfone bloqueado. Libere no cadeado ao lado do endereço e nas permissões do sistema.',
      SecurityError: 'O navegador bloqueou o microfone nesta página.',
      NotFoundError: 'Nenhum microfone encontrado neste aparelho.',
      NotReadableError: 'O microfone está em uso por outro programa ou bloqueado pelo sistema.',
      OverconstrainedError: 'Este microfone não aceita a configuração pedida.',
    };
    return reasons[error?.name] || `Não foi possível ativar o microfone (${error?.name || 'erro'}).`;
  }

  function audioConstraints() {
    return { echoCancellation: true, noiseSuppression: state.audioMode === 'voice',
      autoGainControl: true, channelCount: 1 };
  }

  async function applyAudioMode(mode) {
    state.audioMode = mode === 'ambient' ? 'ambient' : 'voice';
    localStorage.setItem(AUDIO_MODE_KEY, state.audioMode);
    if (!state.micStream) return;
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
      const nextTrack = fresh.getAudioTracks()[0];
      if (!nextTrack || nextTrack.readyState !== 'live') {
        fresh.getTracks().forEach((track) => track.stop());
        throw new Error('Nenhuma faixa de áudio ativa foi disponibilizada.');
      }
      if (state.micMuted) nextTrack.enabled = false;
      const old = state.micStream;
      state.micStream = fresh;
      nextTrack.addEventListener('ended', () => {
        if (state.micStream !== fresh) return;
        state.micMuted = true; updateDock();
        toast('O microfone foi desconectado. Toque em Microfone para tentar novamente.', 'error');
      }, { once: true });
      await replaceMicrophoneTracks();
      old.getTracks().forEach((track) => track.stop());
      startVoiceMeter(state.me.id, fresh);
      toast(state.audioMode === 'voice' ? 'Foco na voz ativado.' : 'Voz e ambiente ativados.', 'success');
    } catch (_) {
      toast('Não foi possível alterar o tratamento do microfone.', 'error');
    }
  }

  async function replaceMicrophoneTracks() {
    const track = state.micStream?.getAudioTracks()[0] || null;
    if (track) track.enabled = !state.micMuted;
    for (const peer of state.peers.values()) {
      if (!peer.audioSender) continue;
      try { await peer.audioSender.replaceTrack(track); }
      catch (error) { console.warn('Não foi possível enviar a faixa do microfone:', error); }
    }
  }

  async function ensureAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!state.audioContext) state.audioContext = new AudioCtx();
    if (state.audioContext.state === 'suspended') {
      try { await state.audioContext.resume(); } catch (_) {}
    }
    return state.audioContext;
  }

  function startVoiceMeter(userId, stream) {
    ensureAudioContext().then((context) => {
      if (!context || !state.active) return;
      const old = state.voiceMeters.get(userId);
      if (old) {
        try { old.source.disconnect(); old.analyser.disconnect(); } catch (_) {}
      }
      try {
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = .72;
        source.connect(analyser);
        state.voiceMeters.set(userId, { source, analyser, samples: new Uint8Array(analyser.fftSize) });
        if (!state.voiceFrame) runVoiceDetection();
      } catch (_) {}
    });
  }

  function runVoiceDetection() {
    let lastSampleAt = 0;
    const frame = (now) => {
      if (!state.active) { state.voiceFrame = null; return; }
      if (now - lastSampleAt >= 75) {
        lastSampleAt = now;
        for (const [id, meter] of state.voiceMeters) {
          meter.analyser.getByteTimeDomainData(meter.samples);
          let sum = 0;
          for (let i = 0; i < meter.samples.length; i++) {
            const sample = (meter.samples[i] - 128) / 128;
            sum += sample * sample;
          }
          const level = Math.sqrt(sum / meter.samples.length);
          setSpeaking(id, level > .027 && !(id === state.me?.id && state.micMuted));
        }
      }
      state.voiceFrame = requestAnimationFrame(frame);
    };
    state.voiceFrame = requestAnimationFrame(frame);
  }

  function setSpeaking(userId, speaking) {
    const node = state.participantNodes.get(userId);
    if (node) node.classList.toggle('is-speaking', speaking);
  }

  async function createPeer(userId) {
    if (state.peers.has(userId) || userId === state.me.id) return state.peers.get(userId);
    const pc = new RTCPeerConnection({ iceServers: state.iceServers });
    const peer = { pc, audioSender: null, screenSender: null, makingOffer: false,
      ignoreOffer: false, settingRemoteAnswer: false, polite: state.me.id.localeCompare(userId) > 0,
      signalQueue: Promise.resolve(), audioEl: null, pendingCandidates: [] };
    state.peers.set(userId, peer);

    // Registre os eventos antes de adicionar transceivers/faixas, para não perder
    // o primeiro evento negotiationneeded em conexões recém-criadas.
    pc.onicecandidate = (event) => {
      if (event.candidate) sendSignal(userId, { candidate: event.candidate.toJSON() });
    };
    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        await sendSignal(userId, { description: pc.localDescription });
      } catch (error) {
        console.warn('Negociação WebRTC:', error);
      } finally { peer.makingOffer = false; }
    };
    pc.ontrack = (event) => handleRemoteTrack(userId, event);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        try { pc.restartIce(); } catch (_) {}
      }
      updateConnectionStatus();
    };

    const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    peer.audioSender = transceiver.sender;
    const microphoneTrack = state.micStream?.getAudioTracks().find((track) => track.readyState === 'live');
    if (microphoneTrack) {
      try { await peer.audioSender.replaceTrack(microphoneTrack); }
      catch (error) { console.warn('Não foi possível anexar o microfone à nova conexão:', error); }
    }
    const screenTrack = state.screenStream?.getVideoTracks().find((track) => track.readyState === 'live');
    if (screenTrack && !peer.screenSender) {
      peer.screenSender = pc.getSenders().find((sender) => sender.track === screenTrack)
        || pc.addTrack(screenTrack, state.screenStream);
    }
    return peer;
  }

  async function sendSignal(to, payload) {
    try { await post('/api/signal', { to, payload }); }
    catch (error) { console.warn('Falha ao enviar sinal WebRTC:', error); }
  }

  async function handleSignal(from, payload) {
    if (payload.type === 'shareQuality') {
      await applyOutgoingShareQuality(from, payload.quality);
      return;
    }
    const peer = await createPeer(from);
    const pc = peer.pc;
    if (payload.description) {
      const description = payload.description;
      const readyForOffer = !peer.makingOffer && (pc.signalingState === 'stable' || peer.settingRemoteAnswer);
      const offerCollision = description.type === 'offer' && !readyForOffer;
      peer.ignoreOffer = !peer.polite && offerCollision;
      if (peer.ignoreOffer) return;
      try {
        peer.settingRemoteAnswer = description.type === 'answer';
        await pc.setRemoteDescription(description);
        peer.settingRemoteAnswer = false;
        while (peer.pendingCandidates.length && pc.remoteDescription) {
          const candidate = peer.pendingCandidates.shift();
          try { await pc.addIceCandidate(candidate); }
          catch (error) { console.warn('Candidato ICE pendente:', error); }
        }
        if (description.type === 'offer') {
          await pc.setLocalDescription();
          await sendSignal(from, { description: pc.localDescription });
        }
      } catch (error) {
        peer.settingRemoteAnswer = false;
        console.warn('Descrição WebRTC:', error);
      }
    } else if (payload.candidate) {
      if (peer.ignoreOffer) return;
      if (!pc.remoteDescription) {
        peer.pendingCandidates.push(payload.candidate);
      } else {
        try { await pc.addIceCandidate(payload.candidate); }
        catch (error) { if (!peer.ignoreOffer) console.warn('ICE:', error); }
      }
    }
  }

  function handleRemoteTrack(userId, event) {
    const track = event.track;
    if (track.kind === 'audio') {
      let audio = state.audioElements.get(userId);
      let stream = audio?.srcObject instanceof MediaStream ? audio.srcObject : null;
      if (!audio) {
        audio = document.createElement('audio');
        audio.autoplay = true;
        audio.playsInline = true;
        stream = new MediaStream();
        audio.srcObject = stream;
        applyUserAudio(userId, audio);
        document.body.append(audio);
        state.audioElements.set(userId, audio);
      }
      if (stream && !stream.getTracks().includes(track)) stream.addTrack(track);
      audio.play().catch((error) => {
        if (!state.audioUnlockNotice) {
          state.audioUnlockNotice = true;
          toast('Toque na página uma vez para liberar o áudio da chamada.');
        }
        console.debug('Reprodução de voz bloqueada pelo navegador:', error);
      });
      startVoiceMeter(userId, stream || new MediaStream([track]));
      track.addEventListener('ended', () => {
        const liveTracks = stream?.getAudioTracks().filter((item) => item.readyState !== 'ended') || [];
        if (!liveTracks.length) {
          audio.pause();
          audio.remove();
          state.audioElements.delete(userId);
          state.voiceMeters.delete(userId);
          setSpeaking(userId, false);
        }
      }, { once: true });
      return;
    }
    if (track.kind === 'video') {
      const stream = event.streams?.[0] || new MediaStream([track]);
      const current = state.shares.get(userId);
      if (current && current.stream !== stream && !current.local) {
        for (const incoming of stream.getTracks()) {
          if (!current.stream.getTracks().includes(incoming)) current.stream.addTrack(incoming);
        }
      } else {
        state.shares.set(userId, { userId, stream, local: false });
      }
      track.addEventListener('unmute', () => renderShares(), { once: true });
      track.addEventListener('ended', () => {
        const currentShare = state.shares.get(userId);
        const activeTracks = currentShare?.stream.getVideoTracks().filter((item) => item.readyState !== 'ended') || [];
        if (!activeTracks.length) {
          state.shares.delete(userId);
          if (state.focusedShareId === userId) closeShareFocus();
          renderShares();
        }
      }, { once: true });
      stream.onremovetrack = () => {
        if (!stream.getVideoTracks().length) removeRemoteShare(userId);
      };
      renderShares();
    }
  }

  // Silenciar e volume valem só neste navegador.
  function userAudio(userId) {
    try {
      const saved = JSON.parse(localStorage.getItem(VOLUME_KEY) || '{}')[userId];
      if (saved) return saved;
    } catch (_) {}
    return state.userAudio.get(userId) || { volume: 1, muted: false };
  }

  function saveUserAudio(userId, changes) {
    const next = { ...userAudio(userId), ...changes };
    state.userAudio.set(userId, next);
    try {
      const all = JSON.parse(localStorage.getItem(VOLUME_KEY) || '{}');
      all[userId] = next;
      localStorage.setItem(VOLUME_KEY, JSON.stringify(all));
    } catch (_) {}
    applyUserAudio(userId);
  }

  function applyUserAudio(userId, audio = state.audioElements.get(userId)) {
    const setting = userAudio(userId);
    state.participantNodes.get(userId)?.classList.toggle('locally-muted', setting.muted);
    if (!audio) return;
    audio.volume = setting.volume;
    audio.muted = state.audioMuted || setting.muted;
  }

  let menuUserId = null;
  function openUserMenu(userId, x, y) {
    const person = state.people.get(userId);
    if (!person || userId === state.me.id) return;
    menuUserId = userId;
    $('context-menu').hidden = true;
    const menu = $('user-menu');
    $('user-menu-name').textContent = person.name;
    refreshUserMenu();
    menu.hidden = false;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, x))}px`;
    menu.style.top = `${Math.max(8, Math.min(window.innerHeight - menu.offsetHeight - 8, y))}px`;
  }

  function refreshUserMenu() {
    const setting = userAudio(menuUserId);
    $('user-mute').querySelector('span').textContent = setting.muted ? 'Ativar som' : 'Silenciar';
    $('user-volume').value = String(Math.round(setting.volume * 100));
    $('user-volume-value').textContent = `${$('user-volume').value}%`;
  }

  function closeUserMenu() {
    menuUserId = null;
    $('user-menu').hidden = true;
  }

  function attachUserMenu(node, userId) {
    let timer = null;
    let start = null;
    let held = false;
    const cancel = () => { clearTimeout(timer); timer = null; };
    node.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (timer) held = true;
      cancel();
      openUserMenu(userId, event.clientX, event.clientY);
    });
    node.addEventListener('pointerdown', (event) => {
      held = false;
      if (event.pointerType === 'mouse') return;
      start = { x: event.clientX, y: event.clientY };
      cancel();
      timer = setTimeout(() => { timer = null; held = true; openUserMenu(userId, start.x, start.y); }, 500);
    });
    node.addEventListener('pointermove', (event) => {
      if (timer && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) cancel();
    });
    node.addEventListener('pointerup', cancel);
    node.addEventListener('pointercancel', cancel);
    // Segurar não deve contar também como toque (abriria a tela compartilhada).
    node.addEventListener('click', (event) => {
      if (held) { event.stopImmediatePropagation(); event.preventDefault(); held = false; }
    }, true);
  }

  $('user-mute').addEventListener('click', () => {
    if (!menuUserId) return;
    saveUserAudio(menuUserId, { muted: !userAudio(menuUserId).muted });
    refreshUserMenu();
  });
  $('user-volume').addEventListener('input', (event) => {
    if (!menuUserId) return;
    saveUserAudio(menuUserId, { volume: Number(event.target.value) / 100 });
    $('user-volume-value').textContent = `${event.target.value}%`;
  });
  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('#user-menu')) closeUserMenu();
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeUserMenu(); });

  function removeRemoteShare(userId) {
    const share = state.shares.get(userId);
    if (!share || share.local) return;
    state.shares.delete(userId);
    if (state.focusedShareId === userId) closeShareFocus();
    renderShares();
  }

  async function syncOnce() {
    if (!state.active || state.syncing) return;
    state.syncing = true;
    const session = state.session;
    try {
      const query = `?events=${state.eventCursor}&signals=${state.signalCursor}`;
      const data = await get(`/api/sync${query}`);
      if (!state.active || session !== state.session) return;
      state.syncFailures = 0;
      state.eventCursor = data.event_cursor || state.eventCursor;
      state.signalCursor = data.signal_cursor || state.signalCursor;
      updatePeople(data.people || []);
      for (const event of data.events || []) handleEvent(event);
      for (const item of data.signals || []) {
        const peer = await createPeer(item.from);
        peer.signalQueue = peer.signalQueue.then(() => handleSignal(item.from, item.payload)).catch((error) => console.warn(error));
      }
      updateConnectionStatus();
    } catch (error) {
      if (!state.active || session !== state.session) return;
      state.syncFailures += 1;
      if (error.status === 410) { showOffline(); rejoin(); }
      else if (error.status === 401 || state.syncFailures >= 4) showOffline();
      else updateConnectionStatus(true);
    } finally { state.syncing = false; }
  }

  function beginLoops() {
    stopLoops();
    state.syncTimer = createTicker(syncOnce, 900);
    state.messageTimer = createTicker(() => fetchMessages(false), 1700);
  }

  // O relógio roda em um Worker porque o navegador atrasa timers de guias em segundo plano.
  function createTicker(callback, ms) {
    try {
      const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms});`], { type: 'text/javascript' }));
      const worker = new Worker(url);
      URL.revokeObjectURL(url);
      worker.onmessage = () => callback();
      return () => worker.terminate();
    } catch (_) {
      const timer = setInterval(callback, ms);
      return () => clearInterval(timer);
    }
  }

  function stopLoops() {
    state.syncTimer?.();
    state.messageTimer?.();
    state.syncTimer = null;
    state.messageTimer = null;
  }

  function dropPeer(id) {
    if (menuUserId === id) closeUserMenu();
    state.peers.get(id)?.pc.close();
    state.peers.delete(id);
    state.audioElements.get(id)?.remove();
    state.audioElements.delete(id);
    state.voiceMeters.delete(id);
    removeRemoteShare(id);
  }

  function clearCall() {
    for (const id of [...state.peers.keys()]) dropPeer(id);
    state.participantNodes.forEach((node) => node.remove());
    state.participantNodes.clear();
    state.people.clear();
    renderTyping();
    stopTyping();
    typingLength = 0;
  }

  async function rejoin() {
    if (!state.active || state.rejoining) return false;
    state.rejoining = true;
    const session = ++state.session;
    try {
      clearCall();
      const result = await post('/api/enter', {});
      if (!state.active || session !== state.session) {
        if (!state.active) await post('/api/leave', {}).catch(() => {});
        return false;
      }
      state.eventCursor = result.event_cursor || state.eventCursor;
      state.signalCursor = 0;
      state.syncFailures = 0;
      await post('/api/presence', { mic_muted: state.micMuted, sharing: Boolean(state.screenStream) });
      const micStream = state.micStream;
      if (micStream) startVoiceMeter(state.me.id, micStream);
      $('reconnect-button').hidden = true;
      $('connection-state').textContent = 'Conectado';
      $('connection-state').classList.remove('offline');
      toast('Conexão restabelecida.', 'success');
      return true;
    } catch (error) {
      if (error.status === 409) toast(error.message, 'error');
      showOffline();
      return false;
    } finally { state.rejoining = false; }
  }

  async function leaveCall() {
    if (!state.active) return;
    const button = $('leave-button');
    button.disabled = true;
    await stopSharing();
    state.active = false;
    state.session += 1;
    stopLoops();
    cancelRecording();
    stopMessageAudio();
    clearCall();
    renderShares();
    state.micStream?.getTracks().forEach((track) => track.stop());
    state.micStream = null;
    state.micMuted = false;
    state.audioMuted = false;
    updateDock();
    clearReply();
    $('chat-panel').classList.remove('open');
    $('room-screen').hidden = true;
    $('left-screen').hidden = false;
    await post('/api/leave', {}).catch(() => {});
    button.disabled = false;
  }

  function updateConnectionStatus(failure = false) {
    const peers = [...state.peers.values()];
    const allConnected = peers.every((p) => p.pc.connectionState === 'connected' || p.pc.connectionState === 'new' || p.pc.connectionState === 'connecting');
    const brokenPeer = peers.some((p) => p.pc.connectionState === 'disconnected' || p.pc.connectionState === 'failed' || p.pc.connectionState === 'closed');
    const offline = failure || !navigator.onLine || !allConnected;
    if (!offline) {
      $('connection-state').textContent = 'Conectado';
      $('connection-state').classList.remove('offline');
      $('reconnect-button').hidden = true;
    } else {
      $('connection-state').textContent = navigator.onLine ? 'Reconectando' : 'Sem internet';
      $('connection-state').classList.add('offline');
      if (failure || !navigator.onLine || brokenPeer) $('reconnect-button').hidden = false;
    }
  }

  function showOffline() {
    $('connection-state').textContent = 'Desconectado';
    $('connection-state').classList.add('offline');
    $('reconnect-button').hidden = false;
  }

  $('reconnect-button').addEventListener('click', async () => {
    $('reconnect-button').disabled = true;
    await rejoin();
    $('reconnect-button').disabled = false;
  });

  $('leave-button').addEventListener('click', leaveCall);
  $('rejoin-button').addEventListener('click', async () => {
    $('rejoin-button').disabled = true;
    try { await enterRoom(); }
    catch (error) { toast(error.message, 'error'); }
    finally { $('rejoin-button').disabled = false; }
  });
  $('left-logout').addEventListener('click', () => $('logout-button').click());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.active) syncOnce();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && state.active) rejoin();
  });

  function updatePeople(list) {
    const incoming = new Map(list.map((p) => [p.id, p]));
    let removedShare = false;
    for (const [id, node] of state.participantNodes) {
      if (!incoming.has(id)) {
        if (menuUserId === id) closeUserMenu();
        node.remove();
        state.participantNodes.delete(id);
        const peer = state.peers.get(id);
        if (peer) peer.pc.close();
        state.peers.delete(id);
        const audio = state.audioElements.get(id);
        if (audio) audio.remove();
        state.audioElements.delete(id);
        state.voiceMeters.delete(id);
        if (state.shares.has(id)) { state.shares.delete(id); removedShare = true; }
        const photo = state.photoUrls.get(id);
        if (photo) URL.revokeObjectURL(photo);
        state.photoUrls.delete(id);
      }
    }
    state.people = incoming;
    renderTyping();
    for (const person of list) {
      // Quem entrou de novo precisa de uma conexão WebRTC nova.
      const known = state.peers.get(person.id);
      if (known && known.conn && known.conn !== person.conn) dropPeer(person.id);
      let node = state.participantNodes.get(person.id);
      if (!node) {
        node = createParticipantNode(person);
        state.participantNodes.set(person.id, node);
        $('people-grid').append(node);
        attachUserMenu(node, person.id);
        applyUserAudio(person.id);
        loadParticipantPhoto(person.id, person.has_photo, node.querySelector('.avatar-placeholder'));
      }
      const nameNode = node.querySelector('.participant-name-text');
      if (nameNode.textContent !== person.name) nameNode.textContent = person.name;
      node.classList.toggle('owner-card', person.owner);
      const statusKey = person.mic_muted ? 'muted' : person.sharing ? 'sharing' : 'idle';
      if (node.dataset.status !== statusKey) {
        node.dataset.status = statusKey;
        node.querySelector('.participant-status').innerHTML = person.mic_muted
          ? '<svg class="muted-mark"><use href="#i-mic-off"></use></svg><span>Microfone desligado</span>'
          : person.sharing ? '<span class="status-dot"></span><span>Compartilhando tela</span>' : '';
      }
      node.dataset.owner = person.owner ? '1' : '0';
      if (person.id !== state.me.id) {
        createPeer(person.id).catch(() => {});
        const peer = state.peers.get(person.id);
        if (peer) peer.conn = person.conn;
      }
    }
    $('people-grid').dataset.count = String(list.length);
    $('room-count').textContent = `${list.length} / 5`;
    $('stage-subtitle').textContent = list.length === 1 ? 'Só você por enquanto.' : `${list.length} pessoas conectadas`;
    if (removedShare) renderShares();
  }

  function createParticipantNode(person) {
    const node = document.createElement('div');
    node.className = 'participant';
    node.dataset.userId = person.id;
    const avatar = document.createElement('div');
    avatar.className = 'avatar-ring';
    const inner = document.createElement('span');
    inner.className = 'avatar-placeholder';
    inner.innerHTML = ICON_USER;
    avatar.append(inner);
    if (person.owner) {
      const crown = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      crown.setAttribute('class', 'owner-crown-badge');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#i-crown');
      crown.append(use);
      avatar.append(crown);
    }
    const name = document.createElement('div');
    name.className = 'participant-name';
    const nameText = document.createElement('span');
    nameText.className = 'participant-name-text';
    nameText.textContent = person.name;
    name.append(nameText);
    const status = document.createElement('div');
    status.className = 'participant-status';
    node.append(avatar, name, status);
    return node;
  }

  async function loadParticipantPhoto(userId, hasPhoto, container) {
    if (!hasPhoto) {
      container.innerHTML = ICON_USER;
      return;
    }
    const cached = state.photoUrls.get(userId);
    if (cached) {
      const image = document.createElement('img');
      image.className = 'avatar-image'; image.alt = ''; image.src = cached;
      container.replaceChildren(image);
      return;
    }
    try {
      const response = await fetch(`/api/photo/${userId}?v=${Date.now()}`, { headers: { Authorization: `Bearer ${state.token}` }, cache: 'no-store' });
      if (!response.ok) throw new Error('foto indisponível');
      const url = URL.createObjectURL(await response.blob());
      const old = state.photoUrls.get(userId);
      if (old) URL.revokeObjectURL(old);
      state.photoUrls.set(userId, url);
      const image = document.createElement('img');
      image.className = 'avatar-image';
      image.alt = '';
      image.src = url;
      container.replaceChildren(image);
    } catch (_) { container.innerHTML = ICON_USER; }
  }

  async function refreshParticipantPhoto(userId) {
    const node = state.participantNodes.get(userId);
    const person = state.people.get(userId);
    if (!node || !person) return;
    await loadParticipantPhoto(userId, person.has_photo, node.querySelector('.avatar-placeholder'));
  }

  function renderShares() {
    const shares = [...state.shares.values()];
    $('share-stage').hidden = shares.length === 0;
    $('people-stage').hidden = shares.length > 0;
    if (shares.length === 0) {
      state.lastShareCount = 0;
      state.focusedShareId = null;
      $('share-grid').replaceChildren();
      $('share-focus').replaceChildren();
      $('share-focus').hidden = true;
      return;
    }
    $('share-grid').dataset.count = String(shares.length);
    if (shares.length !== state.lastShareCount) {
      state.lastShareCount = shares.length;
      if (shares.length >= 3) shares.filter((share) => !share.local).forEach((share) => setShareQuality(share.userId, 'low'));
      else if (shares.length > 0) shares.filter((share) => !share.local).forEach((share) => setShareQuality(share.userId, state.focusedShareId === share.userId ? 'high' : 'balanced'));
    }
    $('share-grid').replaceChildren();
    for (const share of shares) {
      const card = document.createElement('div');
      card.className = 'share-card';
      attachUserMenu(card, share.userId);
      card.addEventListener('click', () => openShareFocus(share.userId));
      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.controls = false;
      video.muted = true;
      video.srcObject = share.stream;
      video.play().catch(() => {});
      const label = document.createElement('div');
      label.className = 'share-label';
      const avatar = document.createElement('span');
      avatar.className = 'share-avatar';
      avatar.innerHTML = ICON_USER;
      const person = state.people.get(share.userId);
      if (person?.has_photo) loadParticipantPhoto(share.userId, true, avatar);
      const labelText = document.createElement('span');
      labelText.textContent = `${person?.name || state.me.name} · ${share.userId === state.me.id ? 'Sua tela' : 'Compartilhando'}`;
      label.append(avatar, labelText);
      card.append(video, label);
      $('share-grid').append(card);
    }
    if (state.focusedShareId && state.shares.has(state.focusedShareId)) buildFocusOverlay(state.focusedShareId);
  }

  async function openShareFocus(userId) {
    state.focusedShareId = userId;
    buildFocusOverlay(userId);
    for (const share of state.shares.values()) {
      if (!share.local) setShareQuality(share.userId, share.userId === userId ? 'high' : 'low');
    }
  }

  function buildFocusOverlay(userId) {
    const share = state.shares.get(userId);
    if (!share) return closeShareFocus();
    const overlay = $('share-focus');
    overlay.hidden = false;
    overlay.replaceChildren();
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.controls = false;
    video.muted = true;
    video.srcObject = share.stream;
    video.dataset.zoom = '1';
    video.play().catch(() => {});
    const toolbar = document.createElement('div');
    toolbar.className = 'focus-toolbar';
    let zoom = 1;
    const zoomButton = document.createElement('button');
    zoomButton.type = 'button';
    zoomButton.innerHTML = '<svg><use href="#i-zoom"></use></svg>';
    zoomButton.title = 'Ampliar';
    zoomButton.setAttribute('aria-label', 'Ampliar transmissão');
    const fullscreen = document.createElement('button');
    fullscreen.type = 'button'; fullscreen.innerHTML = '<svg><use href="#i-expand"></use></svg>';
    fullscreen.title = 'Tela cheia';
    fullscreen.setAttribute('aria-label', 'Tela cheia');
    fullscreen.addEventListener('click', () => {
      if (overlay.requestFullscreen) overlay.requestFullscreen().catch(() => {});
    });
    toolbar.append(zoomButton, fullscreen);
    overlay.append(video, toolbar);
    let lastDistance = 0;
    const applyZoom = () => {
      video.style.transform = `scale(${zoom})`;
      zoomButton.title = zoom === 1 ? 'Ampliar' : 'Reduzir';
      zoomButton.setAttribute('aria-label', zoom === 1 ? 'Ampliar transmissão' : 'Reduzir transmissão');
    };
    zoomButton.addEventListener('click', () => {
      zoom = zoom >= 3 ? 1 : Math.min(3, zoom + 1);
      applyZoom();
    });
    overlay.addEventListener('wheel', (event) => {
      if (event.target.closest('.focus-toolbar')) return;
      event.preventDefault();
      zoom = Math.max(1, Math.min(3.2, zoom + (event.deltaY < 0 ? .12 : -.12)));
      applyZoom();
    }, { passive: false });
    overlay.addEventListener('touchstart', (event) => {
      if (event.touches.length === 2) {
        const dx = event.touches[0].clientX - event.touches[1].clientX;
        const dy = event.touches[0].clientY - event.touches[1].clientY;
        lastDistance = Math.hypot(dx, dy);
      }
    }, { passive: true });
    overlay.addEventListener('touchmove', (event) => {
      if (event.touches.length !== 2 || !lastDistance) return;
      const dx = event.touches[0].clientX - event.touches[1].clientX;
      const dy = event.touches[0].clientY - event.touches[1].clientY;
      const distance = Math.hypot(dx, dy);
      zoom = Math.max(1, Math.min(3.2, zoom + (distance - lastDistance) / 180));
      lastDistance = distance;
      applyZoom();
    }, { passive: true });
    overlay.addEventListener('touchend', () => { lastDistance = 0; }, { passive: true });
  }

  function closeShareFocus() {
    state.focusedShareId = null;
    $('share-focus').hidden = true;
    $('share-focus').replaceChildren();
    const crowded = state.shares.size >= 3;
    for (const share of state.shares.values()) {
      if (!share.local) setShareQuality(share.userId, crowded ? 'low' : 'balanced');
    }
  }

  async function setShareQuality(userId, quality) {
    try { await post('/api/share-quality', { to: userId, quality }); } catch (_) {}
  }

  async function applyOutgoingShareQuality(userId, quality) {
    const peer = state.peers.get(userId);
    const sender = peer?.screenSender;
    if (!sender) return;
    const params = sender.getParameters();
    if (!params.encodings || !params.encodings.length) params.encodings = [{}];
    const settings = {
      low: { maxBitrate: 420000, scaleResolutionDownBy: 1.8 },
      balanced: { maxBitrate: 1200000, scaleResolutionDownBy: 1.15 },
      high: { maxBitrate: 2600000, scaleResolutionDownBy: 1 },
    }[quality] || { maxBitrate: 420000, scaleResolutionDownBy: 1.8 };
    Object.assign(params.encodings[0], settings);
    try { await sender.setParameters(params); } catch (_) {}
  }

  $('share-button').addEventListener('click', async () => {
    if (state.screenStream) return stopSharing();
    if (!navigator.mediaDevices?.getDisplayMedia) {
      toast('Este navegador não oferece compartilhamento de tela.', 'error');
      return;
    }
    let stream;
    try {
      const modestDevice = (navigator.deviceMemory && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);
      const maxWidth = modestDevice ? 1280 : 1920;
      const maxHeight = modestDevice ? 720 : 1080;
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { width: { max: maxWidth }, height: { max: maxHeight }, frameRate: { ideal: 30, max: 30 } }, audio: false });
    } catch (error) {
      if (error.name !== 'NotAllowedError') toast('Não foi possível iniciar o compartilhamento da tela.', 'error');
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (!track) {
      stream.getTracks().forEach((item) => item.stop());
      toast('O navegador não forneceu uma imagem para compartilhar.', 'error');
      return;
    }
    state.screenStream = stream;
    state.shares.set(state.me.id, { userId: state.me.id, stream, local: true });
    track.addEventListener('ended', stopSharing, { once: true });
    for (const [id, peer] of state.peers) {
      if (peer.screenSender) continue;
      try { peer.screenSender = peer.pc.getSenders().find((sender) => sender.track === track)
        || peer.pc.addTrack(track, stream); }
      catch (error) { console.warn(`Não foi possível compartilhar a tela com ${id}:`, error); }
    }
    $('share-button').classList.add('shared');
    $('share-button').querySelector('span').textContent = 'Parar tela';
    renderShares();
    await post('/api/presence', { mic_muted: state.micMuted, sharing: true })
      .catch((error) => console.warn('Falha ao atualizar presença do compartilhamento:', error));
    await post('/api/event', { kind: 'share_started' })
      .catch((error) => console.warn('Falha ao avisar início do compartilhamento:', error));
  });

  async function stopSharing() {
    if (!state.screenStream) return;
    const stream = state.screenStream;
    state.screenStream = null;
    stream.getTracks().forEach((track) => track.stop());
    for (const [id, peer] of state.peers) {
      if (peer.screenSender) {
        try { peer.pc.removeTrack(peer.screenSender); } catch (_) {}
        peer.screenSender = null;
      }
    }
    state.shares.delete(state.me.id);
    $('share-button').classList.remove('shared');
    $('share-button').querySelector('span').textContent = 'Tela';
    await post('/api/presence', { mic_muted: state.micMuted, sharing: false }).catch(() => {});
    await post('/api/event', { kind: 'share_stopped' }).catch(() => {});
    renderShares();
  }

  $('mic-button').addEventListener('click', async () => {
    const liveTrack = state.micStream?.getAudioTracks().find((track) => track.readyState === 'live');
    if (!liveTrack) {
      await startMicrophone();
      return;
    }
    state.micMuted = !state.micMuted;
    state.micStream.getAudioTracks().forEach((track) => { track.enabled = !state.micMuted; });
    await post('/api/presence', { mic_muted: state.micMuted, sharing: Boolean(state.screenStream) }).catch(() => {});
    await post('/api/event', { kind: 'mic_muted', muted: state.micMuted }).catch(() => {});
    updateDock();
  });

  $('audio-button').addEventListener('click', async () => {
    state.audioMuted = !state.audioMuted;
    state.audioElements.forEach((audio, id) => applyUserAudio(id, audio));
    await post('/api/event', { kind: 'audio_muted', muted: state.audioMuted }).catch(() => {});
    updateDock();
  });

  function updateDock() {
    const mic = $('mic-button');
    mic.classList.toggle('muted', state.micMuted);
    mic.classList.toggle('active', !state.micMuted);
    mic.querySelector('use').setAttribute('href', state.micMuted ? '#i-mic-off' : '#i-mic');
    mic.setAttribute('aria-label', state.micMuted ? 'Ligar microfone' : 'Silenciar microfone');
    const audio = $('audio-button');
    audio.classList.toggle('muted', state.audioMuted);
    audio.classList.toggle('active', !state.audioMuted);
    audio.querySelector('use').setAttribute('href', state.audioMuted ? '#i-headphones-off' : '#i-headphones');
    audio.setAttribute('aria-label', state.audioMuted ? 'Ativar áudio recebido' : 'Silenciar áudio recebido');
  }

  function handleEvent(event) {
    const payload = event.payload || {};
    if (event.kind === 'owner_join') {
      playOwnerArrival();
      return;
    }
    if (event.kind === 'member_join') playEventSound('join');
    if (event.kind === 'member_leave') { playEventSound('leave'); toast(payload.disconnected ? `${payload.name || 'Um participante'} perdeu a conexão.` : `${payload.name || 'Um participante'} saiu da chamada.`); }
    if (event.kind === 'share_started') playEventSound('shareOn');
    if (event.kind === 'share_stopped') { playEventSound('shareOff'); removeRemoteShare(payload.user_id); }
    if (event.kind === 'mic_muted' || event.kind === 'audio_muted') playEventSound(event.kind === 'mic_muted' ? 'mic' : 'audio', Boolean(payload.muted));
    if (event.kind === 'profile_photo') {
      const person = state.people.get(payload.user_id);
      if (person) person.has_photo = Boolean(payload.has_photo);
      const cached = state.photoUrls.get(payload.user_id);
      if (cached) URL.revokeObjectURL(cached);
      state.photoUrls.delete(payload.user_id);
      refreshParticipantPhoto(payload.user_id);
      renderMessages();
      if (state.shares.has(payload.user_id)) renderShares();
    }
    if (event.kind === 'profile_changed') {
      const person = state.people.get(payload.user_id);
      if (person) person.name = payload.name;
      const node = state.participantNodes.get(payload.user_id);
      if (node) node.querySelector('.participant-name-text').textContent = payload.name;
      state.messages.forEach((message) => {
        if (message.sender_id === payload.user_id) message.sender_name = payload.name;
        if (message.reply?.author_id === payload.user_id) message.reply.author = payload.name;
      });
      renderMessages();
      if (state.shares.has(payload.user_id)) renderShares();
    }
    if (event.kind === 'message_deleted') {
      if (state.currentMessageAudio?.messageId === payload.message_id) stopMessageAudio();
      state.messages = state.messages.filter((message) => message.id !== payload.message_id);
      renderMessages();
    }
    if (event.kind === 'message_new') fetchMessages(false);
  }

  async function playEventSound(kind, mutedState = null) {
    const context = await ensureAudioContext();
    if (!context) return;
    const now = context.currentTime;
    const muted = Boolean(mutedState);
    const profiles = {
      join: [[660, 0, .22, 'sine'], [880, .13, .28, 'sine']],
      leave: [[520, 0, .22, 'sine'], [390, .13, .3, 'sine']],
      shareOn: [[523, 0, .22, 'sine'], [659, .12, .22, 'sine'], [784, .24, .32, 'sine']],
      shareOff: [[784, 0, .2, 'sine'], [587, .12, .22, 'sine'], [440, .24, .32, 'sine']],
      mic: muted
        ? [[520, 0, .2, 'triangle'], [390, .14, .25, 'sine']]
        : [[440, 0, .2, 'sine'], [587, .13, .25, 'triangle'], [740, .26, .3, 'sine']],
      audio: muted
        ? [[440, 0, .2, 'triangle'], [330, .14, .27, 'sine']]
        : [[392, 0, .2, 'sine'], [494, .13, .25, 'triangle'], [659, .26, .32, 'sine']],
    };
    for (const [frequency, delay, duration, type] of (profiles[kind] || [])) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(frequency, now + delay);
      gain.gain.setValueAtTime(.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(.06, now + delay + .025);
      gain.gain.setTargetAtTime(.0001, now + delay + duration * .72, Math.max(.025, duration * .12));
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(now + delay);
      oscillator.stop(now + delay + duration + .08);
    }
  }

  async function playOwnerArrival() {
    const visible = document.visibilityState === 'visible';
    const overlay = $('owner-arrival');
    const ownerNode = [...state.participantNodes.values()].find((node) => node.dataset.owner === '1');
    const owner = [...state.people.values()].find((person) => person.owner);
    const ownerAvatar = ownerNode?.querySelector('.avatar-placeholder');
    if (visible) {
      if (ownerAvatar) ownerAvatar.classList.add('owner-photo-hidden');
      overlay.hidden = false;
      $('arrival-text').textContent = `${owner?.name || 'O proprietário'} entrou na chamada`;
      window.setTimeout(() => {
        if (ownerAvatar) {
          ownerAvatar.classList.remove('owner-photo-hidden');
          ownerAvatar.classList.add('owner-photo-reveal');
          window.setTimeout(() => ownerAvatar.classList.remove('owner-photo-reveal'), 1100);
        }
      }, 6100);
      window.setTimeout(() => { overlay.hidden = true; }, 10000);
    }
    // O efeito sonoro é independente do áudio da chamada e também é tentado em segundo plano.
    const context = await ensureAudioContext();
    if (!context) return;
    const now = context.currentTime;
    // Sinal sonoro original: abertura suave, clarão e grave curto.
    const shimmer = context.createOscillator();
    const shimmerGain = context.createGain();
    shimmer.type = 'sine';
    shimmer.frequency.setValueAtTime(940, now + .35);
    shimmer.frequency.exponentialRampToValueAtTime(310, now + 2.6);
    shimmerGain.gain.setValueAtTime(.0001, now + .35);
    shimmerGain.gain.exponentialRampToValueAtTime(.065, now + .75);
    shimmerGain.gain.exponentialRampToValueAtTime(.0001, now + 2.9);
    shimmer.connect(shimmerGain).connect(context.destination);
    shimmer.start(now + .35); shimmer.stop(now + 2.85);
    const sub = context.createOscillator();
    const subGain = context.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(92, now + 4.1);
    sub.frequency.exponentialRampToValueAtTime(38, now + 5.8);
    subGain.gain.setValueAtTime(.0001, now + 4.1);
    subGain.gain.exponentialRampToValueAtTime(.24, now + 4.35);
    subGain.gain.exponentialRampToValueAtTime(.0001, now + 6.05);
    sub.connect(subGain).connect(context.destination);
    sub.start(now + 4.1); sub.stop(now + 6.1);
    const tail = context.createOscillator();
    const tailGain = context.createGain();
    tail.type = 'triangle'; tail.frequency.setValueAtTime(330, now + 6.3);
    tail.frequency.exponentialRampToValueAtTime(165, now + 8.05);
    tailGain.gain.setValueAtTime(.0001, now + 6.3);
    tailGain.gain.exponentialRampToValueAtTime(.045, now + 6.65);
    tailGain.gain.exponentialRampToValueAtTime(.0001, now + 8.3);
    tail.connect(tailGain).connect(context.destination);
    tail.start(now + 6.3); tail.stop(now + 8.35);
    const finalLow = context.createOscillator();
    const finalGain = context.createGain();
    finalLow.type = 'sine'; finalLow.frequency.setValueAtTime(110, now + 7.8);
    finalLow.frequency.exponentialRampToValueAtTime(55, now + 9.55);
    finalGain.gain.setValueAtTime(.0001, now + 7.8);
    finalGain.gain.exponentialRampToValueAtTime(.055, now + 8.1);
    finalGain.gain.exponentialRampToValueAtTime(.0001, now + 9.8);
    finalLow.connect(finalGain).connect(context.destination);
    finalLow.start(now + 7.8); finalLow.stop(now + 9.82);
  }

  async function fetchMessages(initial) {
    if (!state.active) return;
    try {
      const path = initial || state.messageCursor === 0 ? '/api/messages' : `/api/messages?after=${state.messageCursor}`;
      const data = await get(path);
      let changed = false;
      if (initial || state.messageCursor === 0) {
        state.messages = data.messages || [];
        changed = true;
      } else if (data.messages?.length) {
        // Duas buscas simultâneas podem trazer a mesma mensagem.
        const known = new Set(state.messages.map((message) => message.id));
        const fresh = data.messages.filter((message) => !known.has(message.id));
        state.messages.push(...fresh);
        changed = fresh.length > 0;
        for (const message of fresh) {
          const sender = state.people.get(message.sender_id);
          if (sender) sender.typing = false;
        }
        renderTyping();
      }
      state.messageCursor = Math.max(state.messageCursor, Number(data.cursor || 0));
      if (state.messages.length > 130) state.messages = state.messages.slice(-130);
      if (changed) renderMessages();
    } catch (_) {}
  }

  function renderMessages() {
    const list = $('chat-list');
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 55;
    list.replaceChildren();
    if (!state.messages.length) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty'; empty.textContent = 'As mensagens da chamada aparecem aqui.';
      list.append(empty); return;
    }
    for (const message of state.messages) list.append(createMessageNode(message));
    if (nearBottom) list.scrollTop = list.scrollHeight;
    if (state.currentMessageAudio) updateMessageAudioUI(state.currentMessageAudio);
  }

  function createMessageNode(message) {
    const node = document.createElement('article');
    node.className = 'message-item';
    node.dataset.messageId = message.id;
    const avatar = document.createElement('div');
    avatar.className = 'message-avatar'; avatar.innerHTML = ICON_USER;
    const main = document.createElement('div'); main.className = 'message-main';
    const meta = document.createElement('div'); meta.className = 'message-meta';
    const author = document.createElement('span'); author.className = 'message-author'; author.textContent = message.sender_name;
    const time = document.createElement('time'); time.className = 'message-time'; time.textContent = formatDateTime(message.created_at);
    meta.append(author, time);
    main.append(meta);
    if (message.reply) {
      const preview = document.createElement('div');
      preview.className = 'message-reply-preview';
      const who = document.createElement('strong'); who.textContent = message.reply.author;
      const text = document.createElement('span'); text.textContent = message.reply.preview;
      preview.append(who, text); main.append(preview);
    }
    if (message.kind === 'audio') {
      const player = document.createElement('div');
      player.className = 'message-audio-card';
      player.dataset.audioMessage = message.id;
      const play = document.createElement('button');
      play.className = 'message-audio-play'; play.type = 'button';
      play.setAttribute('aria-label', 'Reproduzir áudio');
      play.innerHTML = '<svg><use href="#i-play"></use></svg>';
      const body = document.createElement('div'); body.className = 'message-audio-body';
      const label = document.createElement('span'); label.className = 'message-audio-label'; label.textContent = 'Áudio';
      const timeline = document.createElement('input');
      timeline.className = 'message-audio-progress'; timeline.type = 'range';
      timeline.min = '0'; timeline.max = '1000'; timeline.step = '1'; timeline.value = '0';
      timeline.setAttribute('aria-label', 'Posição do áudio');
      const meta = document.createElement('div'); meta.className = 'message-audio-meta';
      const elapsed = document.createElement('small'); elapsed.className = 'message-audio-elapsed'; elapsed.textContent = '0:00';
      const duration = document.createElement('small'); duration.className = 'message-audio-duration'; duration.textContent = formatDuration(message.duration || 0);
      meta.append(elapsed, duration);
      body.append(label, timeline, meta);
      player.append(play, body);
      play.addEventListener('click', () => toggleMessageAudio(message.id));
      timeline.addEventListener('input', () => seekMessageAudio(message.id, Number(timeline.value) / 1000));
      timeline.addEventListener('change', () => seekMessageAudio(message.id, Number(timeline.value) / 1000));
      main.append(player);
    } else {
      const content = document.createElement('div'); content.className = 'message-text'; content.textContent = message.content;
      main.append(content);
    }
    node.append(avatar, main);
    if (message.sender_has_photo) loadParticipantPhoto(message.sender_id, true, avatar);
    node.addEventListener('contextmenu', (event) => { event.preventDefault(); openContextMenu(message, event.clientX, event.clientY); });
    let pressTimer = null;
    let pressStart = null;
    node.addEventListener('touchstart', (event) => {
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      pressStart = { x: touch.clientX, y: touch.clientY };
      const x = touch.clientX, y = touch.clientY;
      pressTimer = setTimeout(() => {
        pressTimer = null;
        openContextMenu(message, x, y);
      }, 520);
    }, { passive: true });
    node.addEventListener('touchmove', (event) => {
      if (!pressStart || !event.touches.length) return;
      const touch = event.touches[0];
      if (Math.hypot(touch.clientX - pressStart.x, touch.clientY - pressStart.y) > 12) {
        clearTimeout(pressTimer); pressTimer = null; pressStart = null;
      }
    }, { passive: true });
    ['touchend', 'touchcancel'].forEach((name) => node.addEventListener(name, () => {
      clearTimeout(pressTimer); pressTimer = null; pressStart = null;
    }, { passive: true }));
    return node;
  }

  function updateMessageAudioUI(session) {
    if (!session) return;
    const player = document.querySelector(`[data-audio-message="${session.messageId}"]`);
    if (!player) return;
    const button = player.querySelector('.message-audio-play');
    const progress = player.querySelector('.message-audio-progress');
    const elapsed = player.querySelector('.message-audio-elapsed');
    const duration = player.querySelector('.message-audio-duration');
    const audio = session.audio;
    const playing = Boolean(audio && !audio.paused && !audio.ended);
    button.innerHTML = `<svg><use href="#${playing ? 'i-pause' : 'i-play'}"></use></svg>`;
    button.setAttribute('aria-label', playing ? 'Pausar áudio' : 'Reproduzir áudio');
    const total = audio?.duration || session.duration || 0;
    const current = audio?.currentTime || 0;
    progress.value = total > 0 ? String(Math.round((current / total) * 1000)) : '0';
    elapsed.textContent = formatDuration(current);
    duration.textContent = formatDuration(total);
  }

  function stopMessageAudio(session = state.currentMessageAudio) {
    if (!session) return;
    if (session.audio) {
      session.audio.pause();
      session.audio.removeAttribute('src');
      session.audio.load();
    }
    if (session.url) {
      URL.revokeObjectURL(session.url);
      state.objectUrls.delete(session.url);
    }
    if (state.currentMessageAudio === session) state.currentMessageAudio = null;
    const player = document.querySelector(`[data-audio-message="${session.messageId}"]`);
    if (player) {
      const button = player.querySelector('.message-audio-play');
      const progress = player.querySelector('.message-audio-progress');
      const elapsed = player.querySelector('.message-audio-elapsed');
      if (button) { button.innerHTML = '<svg><use href="#i-play"></use></svg>'; button.setAttribute('aria-label', 'Reproduzir áudio'); }
      if (progress) progress.value = '0';
      if (elapsed) elapsed.textContent = '0:00';
    }
  }

  async function toggleMessageAudio(messageId) {
    let session = state.currentMessageAudio;
    if (session?.messageId === messageId && session.audio) {
      if (session.audio.paused) {
        try { await session.audio.play(); } catch (error) { toast('Não foi possível retomar este áudio.', 'error'); }
      } else {
        session.audio.pause();
      }
      updateMessageAudioUI(session);
      return;
    }
    if (session) stopMessageAudio(session);
    const sourceMessage = state.messages.find((message) => message.id === messageId);
    session = { messageId, audio: null, url: null, duration: Number(sourceMessage?.duration || 0), pendingSeek: null };
    state.currentMessageAudio = session;
    updateMessageAudioUI(session);
    try {
      const response = await fetch(`/api/audio/${messageId}`, { headers: { Authorization: `Bearer ${state.token}` }, cache: 'no-store' });
      if (!response.ok) throw new Error('Áudio indisponível.');
      const blob = await response.blob();
      if (state.currentMessageAudio !== session) return;
      session.url = URL.createObjectURL(blob);
      state.objectUrls.add(session.url);
      session.audio = new Audio(session.url);
      session.audio.preload = 'auto';
      session.audio.addEventListener('loadedmetadata', () => {
        session.duration = Number.isFinite(session.audio.duration) ? session.audio.duration : 0;
        if (session.pendingSeek !== null && session.duration > 0) {
          session.audio.currentTime = Math.max(0, Math.min(session.duration, session.duration * session.pendingSeek));
          session.pendingSeek = null;
        }
        updateMessageAudioUI(session);
      });
      session.audio.addEventListener('timeupdate', () => updateMessageAudioUI(session));
      session.audio.addEventListener('play', () => updateMessageAudioUI(session));
      session.audio.addEventListener('pause', () => updateMessageAudioUI(session));
      session.audio.addEventListener('ended', () => stopMessageAudio(session), { once: true });
      session.audio.addEventListener('error', () => {
        if (state.currentMessageAudio === session) {
          stopMessageAudio(session);
          toast('Não foi possível decodificar este áudio neste navegador.', 'error');
        }
      }, { once: true });
      await session.audio.play();
      updateMessageAudioUI(session);
    } catch (error) {
      if (state.currentMessageAudio === session) stopMessageAudio(session);
      toast(error.message || 'Não foi possível reproduzir.', 'error');
    }
  }

  function seekMessageAudio(messageId, fraction) {
    const session = state.currentMessageAudio;
    if (!session || session.messageId !== messageId) return;
    const value = Math.max(0, Math.min(1, fraction));
    if (session.audio?.duration > 0) session.audio.currentTime = session.audio.duration * value;
    else session.pendingSeek = value;
    updateMessageAudioUI(session);
  }

  function formatDateTime(timestamp) {
    return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(timestamp * 1000));
  }
  function formatDuration(seconds) {
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  let contextMessage = null;
  function openContextMenu(message, x, y) {
    contextMessage = message;
    const menu = $('context-menu');
    const own = message.sender_id === state.me.id;
    const reply = menu.querySelector('[data-action="reply"]');
    const copy = menu.querySelector('[data-action="copy"]');
    const del = menu.querySelector('[data-action="delete"]');
    del.hidden = !own;
    if (own) menu.insertBefore(del, copy); else menu.insertBefore(copy, del);
    menu.hidden = false;
    const width = 174, height = own ? 128 : 88;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, x))}px`;
    menu.style.top = `${Math.max(8, Math.min(window.innerHeight - height - 8, y))}px`;
  }

  $('context-menu').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button || !contextMessage) return;
    const action = button.dataset.action;
    const message = contextMessage;
    $('context-menu').hidden = true;
    contextMessage = null;
    if (action === 'copy') {
      const text = message.kind === 'text' ? message.content : 'Áudio gravado';
      try { await navigator.clipboard.writeText(text); toast('Copiado.', 'success'); }
      catch (_) { toast('Não foi possível copiar neste navegador.', 'error'); }
    }
    if (action === 'reply') {
      state.replyTo = message.id;
      $('reply-author').textContent = message.sender_name;
      $('reply-preview').textContent = message.kind === 'text' ? message.content.slice(0, 150) : 'Áudio gravado';
      $('reply-composer').hidden = false;
      $('message-input').focus();
    }
    if (action === 'delete') {
      try {
        await post(`/api/messages/${message.id}/delete`, {});
        state.messages = state.messages.filter((item) => item.id !== message.id);
        renderMessages();
        toast('Mensagem apagada.', 'success');
      } catch (error) { toast(error.message, 'error'); }
    }
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#context-menu')) $('context-menu').hidden = true;
  });
  $('reply-cancel').addEventListener('click', clearReply);
  function clearReply() { state.replyTo = null; $('reply-composer').hidden = true; }

  $('message-form').addEventListener('submit', sendTextMessage);
  $('message-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('message-form').requestSubmit(); }
    if (event.key === 'Enter' && event.shiftKey) {
      const input = event.target;
      setTimeout(() => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 115)}px`; }, 0);
    }
  });
  $('message-input').addEventListener('input', (event) => {
    trackTyping(event.target.value);
    event.target.style.height = 'auto';
    event.target.style.height = `${Math.min(event.target.scrollHeight, 115)}px`;
  });

  // "Digitando": avisa enquanto entram letras e para após 2 s, ao enviar ou ao apagar tudo.
  let typingTimer = null;
  let typingSentAt = 0;
  let typingLength = 0;
  let typingQueue = Promise.resolve();

  function sendTyping(typing) {
    typingQueue = typingQueue.then(() => post('/api/typing', { typing })).catch(() => {});
  }

  function stopTyping() {
    clearTimeout(typingTimer);
    typingTimer = null;
    if (!typingSentAt) return;
    typingSentAt = 0;
    if (state.active) sendTyping(false);
  }

  function trackTyping(value) {
    const added = value.length > typingLength;
    typingLength = value.length;
    if (!value) return stopTyping();
    if (!added || !state.active) return;
    if (Date.now() - typingSentAt > 900) {
      typingSentAt = Date.now();
      sendTyping(true);
    }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(stopTyping, 2000);
  }

  function renderTyping() {
    const names = [...state.people.values()]
      .filter((person) => person.typing && person.id !== state.me.id)
      .map((person) => person.name);
    const node = $('typing-indicator');
    node.hidden = names.length === 0;
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}` : names[0];
    node.textContent = names.length ? `${list} ${names.length > 1 ? 'estão' : 'está'} digitando...` : '';
  }

  async function sendTextMessage(event) {
    event.preventDefault();
    const input = $('message-input');
    const content = input.value;
    if (content === '') return;
    stopTyping();
    const submit = $('message-form').querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      await post('/api/messages', { content, reply_to: state.replyTo });
      input.value = ''; input.style.height = 'auto'; typingLength = 0; clearReply();
      await fetchMessages(false);
    } catch (error) { toast(error.message, 'error'); }
    finally { submit.disabled = false; input.focus(); }
  }

  $('record-button').addEventListener('click', beginRecording);
  $('record-cancel').addEventListener('click', cancelRecording);
  $('record-stop').addEventListener('click', stopRecording);
  $('record-discard').addEventListener('click', discardRecording);
  $('record-send').addEventListener('click', sendRecordedAudio);

  async function beginRecording() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      toast('Gravação de áudio não disponível neste navegador.', 'error'); return;
    }
    try {
      // A gravação tem uma captura própria: mutar o microfone da chamada não silencia o áudio gravado.
      state.recordingStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
    } catch (_) { toast('Libere o microfone para gravar.', 'error'); return; }
    const mime = ['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type)) || '';
    try {
      state.recorderChunks = [];
      state.discardRecording = false;
      state.recordingStartedAt = Date.now();
      state.recorder = new MediaRecorder(state.recordingStream, mime ? { mimeType: mime } : undefined);
      state.recorderMime = mime || 'audio/webm';
      state.recorder.ondataavailable = (event) => { if (event.data?.size) state.recorderChunks.push(event.data); };
      state.recorder.onstop = handleRecordingStopped;
      $('recording-live').hidden = false;
      $('recording-preview').hidden = true;
      $('recording-modal').hidden = false;
      state.recorder.start(250);
      updateRecordingClock();
      state.recorderTimer = setInterval(updateRecordingClock, 250);
    } catch (_) {
      state.recordingStream?.getTracks().forEach((track) => track.stop());
      state.recordingStream = null;
      toast('Não foi possível iniciar a gravação.', 'error');
    }
  }

  function releaseRecordingStream() {
    state.recordingStream?.getTracks().forEach((track) => track.stop());
    state.recordingStream = null;
  }

  function updateRecordingClock() {
    const elapsed = Math.min(MAX_RECORD_SECONDS, (Date.now() - state.recordingStartedAt) / 1000);
    $('recording-time').textContent = `${formatDuration(elapsed)} / 1:00`;
    if (elapsed >= MAX_RECORD_SECONDS) stopRecording();
  }

  function stopRecording() {
    if (state.recorder && state.recorder.state !== 'inactive') state.recorder.stop();
    if (state.recorderTimer) clearInterval(state.recorderTimer);
    state.recorderTimer = null;
  }

  function cancelRecording() {
    state.discardRecording = true;
    stopRecording();
    $('recording-modal').hidden = true;
    state.recorder = null;
    state.recordingBlob = null;
    releaseRecordingStream();
  }

  function handleRecordingStopped() {
    if (state.recorderTimer) clearInterval(state.recorderTimer);
    state.recorderTimer = null;
    state.recordingDuration = Math.min(MAX_RECORD_SECONDS, (Date.now() - state.recordingStartedAt) / 1000);
    releaseRecordingStream();
    if (state.discardRecording) return;
    state.recordingBlob = new Blob(state.recorderChunks, { type: state.recorderMime });
    const url = URL.createObjectURL(state.recordingBlob);
    $('audio-preview').src = url;
    $('recording-live').hidden = true;
    $('recording-preview').hidden = false;
  }

  function discardRecording() {
    $('audio-preview').pause();
    if ($('audio-preview').src.startsWith('blob:')) URL.revokeObjectURL($('audio-preview').src);
    $('audio-preview').removeAttribute('src');
    $('recording-modal').hidden = true;
    state.recordingBlob = null;
    state.recorder = null;
    state.recorderChunks = [];
  }

  async function sendRecordedAudio() {
    if (!state.recordingBlob) return;
    const button = $('record-send'); button.disabled = true;
    const mime = state.recordingBlob.type.split(';')[0] || state.recorderMime.split(';')[0] || 'audio/webm';
    try {
      await rawPost('/api/audio', state.recordingBlob, {
        'Content-Type': mime,
        'X-Audio-Duration': String(state.recordingDuration),
        'X-Reply-To': state.replyTo || '',
      });
      discardRecording(); clearReply(); await fetchMessages(false);
    } catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  }

  $('logout-button').addEventListener('click', async () => {
    try { await post('/api/logout', {}); } catch (_) {}
    state.active = false;
    state.token = '';
    localStorage.removeItem(TOKEN_KEY);
    window.location.reload();
  });

  $('settings-button').addEventListener('click', () => {
    $('settings-modal').hidden = false;
    updateSettingsAvatar();
  });
  $('settings-modal').addEventListener('click', (event) => {
    if (event.target === $('settings-modal') || event.target.closest('[data-close-modal]')) $('settings-modal').hidden = true;
  });
  document.querySelectorAll('input[name="audio-mode"]').forEach((input) => {
    input.addEventListener('change', () => applyAudioMode(input.value));
  });
  $('name-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const result = await post('/api/profile/name', { name: $('profile-name').value });
      state.me.name = result.name;
      $('settings-current-name').textContent = result.name;
      toast('Nome atualizado.', 'success');
    } catch (error) { toast(error.message, 'error'); }
  });
  $('photo-button').addEventListener('click', () => $('photo-input').click());
  $('photo-input').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const blob = await compressPhoto(file);
      if (blob.size > MAX_PHOTO) throw new Error('A foto continua maior que 3 MB após a compressão. Escolha outra imagem.');
      await rawPost('/api/profile/photo', blob, { 'Content-Type': blob.type });
      state.me.has_photo = true;
      const own = state.people.get(state.me.id);
      if (own) own.has_photo = true;
      await refreshParticipantPhoto(state.me.id);
      updateSettingsAvatar();
      toast('Foto atualizada para todos.', 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { event.target.value = ''; }
  });

  async function compressPhoto(file) {
    if (!file.type.startsWith('image/')) throw new Error('Escolha um arquivo de imagem.');
    if (file.size > 18 * 1024 * 1024) throw new Error('A imagem original é grande demais para processar neste aparelho.');
    const bitmap = await createImageBitmap(file);
    const maxSide = 640;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#141522'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    let quality = .9;
    let blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    while (blob && blob.size > MAX_PHOTO && quality > .52) {
      quality -= .08;
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    }
    if (!blob || blob.type !== 'image/webp') {
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', .84));
    }
    return blob;
  }

  $('remove-photo').addEventListener('click', async () => {
    try {
      await post('/api/profile/photo/delete', {});
      state.me.has_photo = false;
      const own = state.people.get(state.me.id); if (own) own.has_photo = false;
      const old = state.photoUrls.get(state.me.id); if (old) URL.revokeObjectURL(old);
      state.photoUrls.delete(state.me.id);
      await refreshParticipantPhoto(state.me.id);
      updateSettingsAvatar();
      toast('Foto removida.', 'success');
    } catch (error) { toast(error.message, 'error'); }
  });

  async function updateSettingsAvatar() {
    const container = $('settings-avatar');
    container.innerHTML = ICON_USER;
    if (!state.me?.has_photo) return;
    try {
      const response = await fetch(`/api/photo/${state.me.id}?v=${Date.now()}`, { headers: { Authorization: `Bearer ${state.token}` } });
      if (!response.ok) return;
      const url = URL.createObjectURL(await response.blob());
      const image = document.createElement('img'); image.className = 'avatar-image'; image.alt = '';
      image.src = url; container.replaceChildren(image);
      state.objectUrls.add(url);
    } catch (_) {}
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.focusedShareId) closeShareFocus();
  });

  $('chat-button').addEventListener('click', () => {
    $('chat-panel').classList.toggle('open');
  });
  $('chat-close').addEventListener('click', () => $('chat-panel').classList.remove('open'));

  document.addEventListener('contextmenu', (event) => {
    if (event.target.closest('button, img, svg, .participant, .avatar-ring, .profile-photo-button')) event.preventDefault();
  });
  document.addEventListener('dragstart', (event) => {
    if (event.target.closest('img, svg, button, .participant, .profile-photo-button')) event.preventDefault();
  });
  function unlockRemoteAudio() {
    state.audioElements.forEach((audio) => {
      if (audio.paused) audio.play().catch((error) => console.debug('Áudio ainda bloqueado:', error));
    });
    state.audioUnlockNotice = false;
  }
  ['pointerdown', 'touchend', 'keydown'].forEach((name) => {
    document.addEventListener(name, unlockRemoteAudio, { passive: true });
  });

  window.addEventListener('online', () => updateConnectionStatus());
  window.addEventListener('offline', () => showOffline());

  function hideAppLoading() {
    const loading = $('app-loading');
    if (loading) loading.hidden = true;
  }

  boot().catch((error) => {
    $('entry-error').textContent = error.message || 'Não foi possível abrir a sala.';
    setEntryMode('login');
  }).finally(hideAppLoading);
})();
