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
    rec: null, recStarting: false,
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
    let device = localStorage.getItem('minidiscord-device');
    if (!device) {
      device = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('minidiscord-device', device);
    }
    headers.set('X-Device', device);
    const response = await fetch(path, { ...options, headers, cache: 'no-store' });
    const type = response.headers.get('content-type') || '';
    let body;
    if (type.includes('application/json')) body = await response.json();
    else body = await response.text();
    if (!response.ok) {
      const message = body && typeof body === 'object' ? body.error || 'Não foi possível concluir.' : 'Não foi possível concluir.';
      if (response.status === 423) showBlocked(message.startsWith('A sala foi trancada') ? 'locked' : 'kick', message);
      if (response.status === 403 && message.startsWith('Sua conta foi banida')) showBlocked('ban', message);
      if (response.status === 401 && state.token && state.active) goToRegister();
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

  function decoratePasswords() {
    const eye = '<path d="M2 12c3-5 6-7 10-7s7 2 10 7c-3 5-6 7-10 7s-7-2-10-7z"/><circle cx="12" cy="12" r="3"/>';
    for (const input of document.querySelectorAll('#entry-screen input[type="password"]')) {
      const field = document.createElement('span');
      field.className = 'campo';
      input.before(field);
      field.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';
      const button = document.createElement('button');
      button.type = 'button';
      const paint = () => {
        const hidden = input.type === 'password';
        button.setAttribute('aria-label', hidden ? 'Mostrar senha' : 'Esconder senha');
        button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${eye}${hidden ? '<path d="M3 3l18 18"/>' : ''}</svg>`;
      };
      button.addEventListener('click', () => {
        input.type = input.type === 'password' ? 'text' : 'password';
        paint();
      });
      field.append(input, button);
      paint();
    }
  }
  decoratePasswords();

  for (const input of document.querySelectorAll('#setup-name, #login-name, #register-name')) {
    const field = document.createElement('span');
    field.className = 'campo';
    input.before(field);
    field.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.5-7 8-7s8 3 8 7"/></svg>';
    field.append(input);
  }

  function setEntryMode(mode) {
    const visibleForm = mode === 'legacy' ? 'legacy-password-form' : `${mode}-form`;
    for (const id of ['setup-form', 'login-form', 'register-form', 'legacy-password-form']) {
      $(id).hidden = id !== visibleForm;
    }
    $('entry-error').textContent = '';
    const tabs = $('entry-tabs');
    tabs.hidden = mode !== 'login' && mode !== 'register';
    tabs.classList.toggle('register', mode === 'register');
    $('show-login').setAttribute('aria-pressed', String(mode === 'login'));
    $('show-register').setAttribute('aria-pressed', String(mode === 'register'));
    const titles = { setup: 'Configurar sala', login: 'Entrar', register: 'Criar conta', legacy: 'Definir senha' };
    const descriptions = { setup: 'Crie a conta do proprietário.', login: 'Entre com seu nome de usuário e senha.',
      register: 'Escolha um nome de usuário e uma senha.', legacy: 'Sua conta antiga precisa de uma senha para continuar.' };
    $('entry-screen').classList.toggle('simples', mode === 'login' || mode === 'register');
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
        if (error.status === 423 || (error.status === 403 && !$('blocked-screen').hidden)) return;
        if (error.status === 401) sessionStorage.setItem('minidiscord-register', '1');
        if (error.status !== 401) $('entry-error').textContent = error.message;
        state.token = '';
        localStorage.removeItem(TOKEN_KEY);
      }
    }
    try {
      const status = await get('/api/status');
      setEntryMode(status.owner_setup_needed ? 'setup' : sessionStorage.getItem('minidiscord-register') ? 'register' : 'login');
      sessionStorage.removeItem('minidiscord-register');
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
      const fresh = await openMicrophone();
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

  let noiseKit = null;

  async function loadNoiseKit() {
    const context = new AudioContext({ sampleRate: 48000 });
    try {
      const lib = await import('/rnnoise/index.js');
      const wasmBinary = await lib.loadRnnoise({ url: '/rnnoise/rnnoise.wasm', simdUrl: '/rnnoise/rnnoise_simd.wasm' });
      await context.audioWorklet.addModule('/rnnoise/rnnoise-worklet.js');
      await context.audioWorklet.addModule('/rnnoise/gate-worklet.js');
      return { context, lib, wasmBinary };
    } catch (error) {
      context.close();
      throw error;
    }
  }

  function cleanStream(raw, kit) {
    const { context, lib, wasmBinary } = kit;
    const source = context.createMediaStreamSource(raw);
    const denoise = new lib.RnnoiseWorkletNode(context, { maxChannels: 1, wasmBinary });
    const gate = new lib.NoiseGateWorkletNode(context, { openThreshold: -48, closeThreshold: -55, holdMs: 400, maxChannels: 1 });
    const output = context.createMediaStreamDestination();
    output.channelCount = 1;
    source.connect(denoise).connect(gate).connect(output);
    const track = output.stream.getAudioTracks()[0];
    const stop = track.stop.bind(track);
    track.stop = () => {
      stop();
      raw.getTracks().forEach((item) => item.stop());
      source.disconnect();
      denoise.destroy();
      denoise.disconnect();
      gate.disconnect();
    };
    raw.getAudioTracks()[0].addEventListener('ended', () => track.dispatchEvent(new Event('ended')), { once: true });
    return output.stream;
  }

  async function openMicrophone() {
    const plain = audioConstraints();
    if (state.audioMode !== 'voice' || !window.AudioWorkletNode) {
      return navigator.mediaDevices.getUserMedia({ audio: plain });
    }
    let raw = null;
    try {
      noiseKit ||= loadNoiseKit();
      const kit = await noiseKit;
      await Promise.race([kit.context.resume(), new Promise((resolve) => window.setTimeout(resolve, 600))]);
      if (kit.context.state !== 'running') throw new Error('Filtro de ruído suspenso.');
      raw = await navigator.mediaDevices.getUserMedia({ audio: { ...plain, noiseSuppression: false } });
      return cleanStream(raw, kit);
    } catch (error) {
      console.warn('RNNoise indisponível:', error);
      raw?.getTracks().forEach((track) => track.stop());
      if (!raw) noiseKit = null;
      return navigator.mediaDevices.getUserMedia({ audio: plain });
    }
  }

  async function applyAudioMode(mode) {
    state.audioMode = mode === 'ambient' ? 'ambient' : 'voice';
    localStorage.setItem(AUDIO_MODE_KEY, state.audioMode);
    if (!state.micStream) return;
    try {
      const fresh = await openMicrophone();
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

  const screenAudios = new Map();

  function addScreenAudio(peer) {
    const track = state.screenStream?.getAudioTracks()[0];
    if (!track || peer.screenAudioSender) return;
    peer.screenAudioSender = peer.pc.addTransceiver(track, { direction: 'sendonly', streams: [state.screenStream] }).sender;
  }

  function stopScreenAudio(userId) {
    screenAudios.get(userId)?.remove();
    screenAudios.delete(userId);
  }

  function playScreenAudio(userId, track) {
    stopScreenAudio(userId);
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.muted = state.audioMuted;
    audio.srcObject = new MediaStream([track]);
    document.body.append(audio);
    screenAudios.set(userId, audio);
    track.addEventListener('ended', () => stopScreenAudio(userId), { once: true });
    audio.play().catch(() => {});
  }

  async function createPeer(userId) {
    if (state.peers.has(userId) || userId === state.me.id) return state.peers.get(userId);
    const pc = new RTCPeerConnection({ iceServers: state.iceServers });
    const peer = { pc, audioSender: null, screenSender: null, makingOffer: false,
      ignoreOffer: false, settingRemoteAnswer: false, polite: state.me.id.localeCompare(userId) > 0,
      signalQueue: Promise.resolve(), audioEl: null, pendingCandidates: [] };
    state.peers.set(userId, peer);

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
    pc.ontrack = (event) => {
      if (event.track.kind === 'audio' && event.streams.length) playScreenAudio(userId, event.track);
      else handleRemoteTrack(userId, event);
    };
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
      addScreenAudio(peer);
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

  function userAudio(userId) {
    try {
      const saved = JSON.parse(localStorage.getItem(VOLUME_KEY) || '{}')[userId];
      if (saved) return saved;
    } catch (_) {}
    const saved = Number(localStorage.getItem(`minidiscord-volume-${userId}`) ?? 1);
    return state.userAudio.get(userId) || { volume: Math.min(1, Math.max(0, saved)), muted: false };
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
    const shared = screenAudios.get(userId);
    if (shared) shared.muted = state.audioMuted;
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
    $('user-force-mute').hidden = $('user-kick').hidden = $('user-ban').hidden = !state.me.owner || Boolean(person.owner);
    $('user-force-mute').querySelector('span').textContent = person.force_muted ? 'Liberar microfone' : 'Silenciar para todos';
    $('user-force-mute').querySelector('use').setAttribute('href', person.force_muted ? '#i-unmute-all' : '#i-mute-all');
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
    localStorage.setItem(`minidiscord-volume-${menuUserId}`, String(Number(event.target.value) / 100));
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

  function goToRegister() {
    state.active = false;
    state.token = '';
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.setItem('minidiscord-register', '1');
    window.location.reload();
  }

  function showBlocked(kind, message) {
    if (!$('blocked-screen').hidden) return;
    state.active = false;
    state.session += 1;
    stopOwnerArrival();
    clearCall();
    state.micStream?.getTracks().forEach((track) => track.stop());
    state.screenStream?.getTracks().forEach((track) => track.stop());
    if (kind === 'ban') { state.token = ''; localStorage.removeItem(TOKEN_KEY); }
    const locked = kind === 'locked';
    $('blocked-icon').setAttribute('href', { ban: '#i-ban', kick: '#i-kick', locked: '#i-lock-room' }[kind]);
    $('blocked-title').textContent = locked ? message : kind === 'ban' ? 'Conta banida' : 'Você saiu da chamada';
    $('blocked-text').textContent = locked ? 'Tente novamente mais tarde.' : message;
    $('blocked-button').hidden = locked;
    $('blocked-button').textContent = kind === 'ban' ? 'Voltar ao início' : 'Entrar novamente';
    $('blocked-screen').hidden = false;
    if (locked) {
      window.setInterval(async () => {
        const status = await get('/api/status').catch(() => null);
        if (status && !status.locked) window.location.reload();
      }, 3000);
    }
  }
  $('blocked-button').addEventListener('click', () => window.location.reload());

  async function applyForceMute(on) {
    const next = on && !state.me.owner;
    if (next !== Boolean(state.forceMute)) { state.forceMute = next; updateDock(); }
    if (!state.forceMute) return;
    const tracks = state.micStream?.getAudioTracks() || [];
    if (state.micMuted && !tracks.some((track) => track.enabled)) return;
    state.micMuted = true;
    tracks.forEach((track) => { track.enabled = false; });
    updateDock();
    await post('/api/presence', { mic_muted: true, sharing: Boolean(state.screenStream) }).catch(() => {});
  }

  function askOwner(title, text, options) {
    $('ask-title').textContent = title;
    $('ask-text').textContent = text;
    return new Promise((resolve) => {
      const done = (value) => { $('ask-screen').hidden = true; resolve(value); };
      $('ask-buttons').replaceChildren(...[...options, ['Cancelar', null]].map(([label, value]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        if (value !== null) button.className = 'danger';
        button.addEventListener('click', () => done(value));
        return button;
      }));
      $('ask-screen').hidden = false;
    });
  }

  async function ownerAction(action, userId, name) {
    const choice = action === 'kick'
      ? await askOwner(`Tirar ${name} da chamada?`, 'A pessoa pode voltar quando quiser.', [['Sim, tirar', 'yes']])
      : await askOwner(`Banir ${name}?`, 'Deseja bloquear a criação de outras contas dessa pessoa? O bloqueio usa o aparelho e a rede.', [['Banir e bloquear novas contas', 'block'], ['Só banir esta conta', 'only']]);
    if (!choice) return;
    try {
      await post(`/api/admin/${action}`, { user_id: userId, block_new: choice === 'block' });
    } catch (error) { toast(error.message, 'error'); }
  }
  for (const action of ['kick', 'ban']) {
    $(`user-${action}`).addEventListener('click', () => {
      const person = state.people.get(menuUserId);
      closeUserMenu();
      if (person) ownerAction(action, person.id, person.name);
    });
  }

  function ownerRow(account, detail, label, action) {
    const row = document.createElement('li');
    const avatar = document.createElement('span');
    avatar.className = 'owner-avatar';
    loadParticipantPhoto(account.id, account.has_photo, avatar);
    const info = document.createElement('span');
    info.className = 'owner-info';
    info.append(Object.assign(document.createElement('strong'), { textContent: account.name }),
      Object.assign(document.createElement('small'), { textContent: detail }));
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = `<svg><use href="#i-${label[0]}"/></svg>${label[1]}`;
    button.addEventListener('click', action);
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.append(avatar, info.firstChild);
    details.append(summary, info, button);
    row.append(details);
    return row;
  }

  async function ownerPost(action, body) {
    await post(`/api/admin/${action}`, body).catch((error) => toast(error.message, 'error'));
    renderOwnerPanel();
  }

  async function renderOwnerPanel() {
    try {
      const data = await get('/api/admin/panel');
      const when = (seconds) => new Date(seconds * 1000).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
      const banned = data.accounts.filter((account) => account.banned_at);
      const accounts = data.accounts.map((account) => ownerRow(account, `Criada em ${when(account.created_at)}`, ['delete-user', 'Excluir'], async () => {
        const warning = account.block_new ? ' O bloqueio de novas contas dessa pessoa também será removido.' : '';
        if (await askOwner(`Excluir ${account.name}?`, `A conta e as mensagens serão apagadas. Não dá para desfazer.${warning}`, [['Sim, excluir', 'yes']])) ownerPost('delete', { user_id: account.id });
      }));
      const bans = banned.map((account) => ownerRow(account, `Banido em ${when(account.banned_at)}${account.block_new ? ' · novas contas bloqueadas' : ''}`, ['unmute-ban', 'Desbanir'], async () => {
        if (await askOwner(`Desbanir ${account.name}?`, 'A conta volta a poder entrar.', [['Sim, desbanir', 'yes']])) ownerPost('unban', { user_id: account.id });
      }));
      const fill = (id, rows, empty) => {
        $(`${id}-count`).textContent = rows.length;
        $(`${id}-list`).replaceChildren(...(rows.length ? rows : [Object.assign(document.createElement('li'), { textContent: empty })]));
      };
      fill('account', accounts, 'Nenhuma conta.');
      fill('ban', bans, 'Ninguém banido.');
      const toggle = (id, on, icon, text) => {
        $(id).dataset.on = on ? '1' : '';
        $(id).querySelector('use').setAttribute('href', `#i-${icon}`);
        $(id).querySelector('span').textContent = text;
      };
      toggle('lock-room', data.locked, data.locked ? 'unlock-room' : 'lock-room', data.locked ? 'Destrancar sala' : 'Trancar sala');
      toggle('entry-effect', data.entry_effect, 'effect', `Efeito de entrada: ${data.entry_effect ? 'ligado' : 'desligado'}`);
    } catch (error) { toast(error.message, 'error'); }
  }
  $('owner-button').addEventListener('click', () => { $('owner-panel').hidden = false; renderOwnerPanel(); });
  $('owner-close').addEventListener('click', () => { $('owner-panel').hidden = true; });
  $('lock-room').addEventListener('click', async () => {
    const on = !$('lock-room').dataset.on;
    if (on && !await askOwner('Trancar a sala?', 'Todos, menos você, serão removidos da chamada e do chat.', [['Sim, trancar', 'yes']])) return;
    ownerPost('lock', { on });
  });
  $('entry-effect').addEventListener('click', () => ownerPost('effect', { on: !$('entry-effect').dataset.on }));
  $('user-force-mute').addEventListener('click', async () => {
    const person = state.people.get(menuUserId);
    closeUserMenu();
    if (person) await post('/api/admin/mute', { user_id: person.id, on: !person.force_muted }).catch((error) => toast(error.message, 'error'));
  });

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
      $('owner-button').hidden = !state.me.owner;
      await applyForceMute(Boolean(data.force_mute));
      state.entryEffect = data.entry_effect !== false;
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
    stopScreenAudio(id);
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
    stopOwnerArrival();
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
    clearUnread();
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
    if (userId !== state.me.id) watch(userId);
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
    fullscreen.addEventListener('click', () => {
      watch(share.userId);
      screen.orientation?.lock?.('landscape').catch(() => {});
    });
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'eye-button';
    eye.dataset.sharer = share.userId;
    eye.setAttribute('aria-label', 'Quem está assistindo');
    eye.addEventListener('click', () => showViewers(share.userId));
    const pip = document.createElement('button');
    pip.type = 'button';
    pip.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M13 12h5v4h-5z"/></svg>';
    pip.setAttribute('aria-label', 'Janelinha');
    pip.hidden = !document.pictureInPictureEnabled;
    pip.addEventListener('click', () => video.requestPictureInPicture().catch(() => {}));
    video.addEventListener('click', () => {
      watch(share.userId);
      toolbar.classList.toggle('visivel');
    });
    paintEye(eye);
    toolbar.append(zoomButton, fullscreen, pip, eye);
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
    if (watching) watch('');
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
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { width: { max: maxWidth }, height: { max: maxHeight }, frameRate: { ideal: 30, max: 30 } }, audio: true });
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
      addScreenAudio(peer);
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
      if (peer.screenAudioSender) {
        try { peer.pc.removeTrack(peer.screenAudioSender); } catch (_) {}
        peer.screenAudioSender = null;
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
    if (state.forceMute) return;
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
    $('mic-button').querySelector('span').textContent = state.forceMute ? 'Bloqueado' : 'Microfone';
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
      if (state.entryEffect === false) playEventSound('join');
      else playOwnerArrival();
      return;
    }
    if (event.kind === 'member_join') playEventSound('join');
    if (event.kind === 'member_leave') { playEventSound('leave'); }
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
      unread.delete(payload.message_id);
      updateBadge();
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

  let arrivalRun = null;

  function stopOwnerArrival() {
    const run = arrivalRun;
    if (!run) return;
    arrivalRun = null;
    cancelAnimationFrame(run.frame);
    run.timers.forEach(clearTimeout);
    run.output?.disconnect();
    navigator.vibrate?.(0);
    run.avatar?.classList.remove('owner-photo-hidden');
    $('owner-arrival').classList.remove('chegou', 'treme');
    $('owner-arrival').hidden = true;
  }

  async function playOwnerArrival() {
    stopOwnerArrival();
    const run = arrivalRun = { timers: [], frame: 0 };
    const later = (ms, fn) => run.timers.push(window.setTimeout(fn, ms));
    later(8000, stopOwnerArrival);
    if (document.visibilityState === 'visible') showOwnerArrival(run, later);
    const context = await ensureAudioContext();
    if (context && arrivalRun === run) playPortalSound(context, run);
  }

  function playPortalSound(context, run) {
    const out = run.output = context.createGain();
    const limiter = context.createDynamicsCompressor();
    out.gain.value = .6;
    out.connect(limiter).connect(context.destination);
    const now = context.currentTime;
    const play = (source, at, length, volume, attack = .02) => {
      const gain = context.createGain();
      gain.gain.setValueAtTime(.0001, at);
      gain.gain.exponentialRampToValueAtTime(volume, at + attack);
      gain.gain.exponentialRampToValueAtTime(.0001, at + length);
      source.connect(gain).connect(out);
      source.start(at); source.stop(at + length);
    };
    const tone = (from, delay, length, volume, type = 'sine', to = from) => {
      const osc = context.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(from, now + delay);
      osc.frequency.exponentialRampToValueAtTime(to, now + delay + length);
      play(osc, now + delay, length, volume);
    };
    const noise = (delay, length, volume, from, to, attack = .01) => {
      const buffer = context.createBuffer(1, Math.floor(context.sampleRate * length), context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const source = context.createBufferSource();
      const filter = context.createBiquadFilter();
      source.buffer = buffer;
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(from, now + delay);
      filter.frequency.exponentialRampToValueAtTime(to, now + delay + length);
      source.connect(filter);
      const gain = context.createGain();
      gain.gain.setValueAtTime(.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(volume, now + delay + attack);
      gain.gain.exponentialRampToValueAtTime(.0001, now + delay + length);
      filter.connect(gain).connect(out);
      source.start(now + delay);
    };
    tone(60, 0, 2, .25, 'sawtooth', 900);
    tone(90, 0, 2, .2, 'square', 1350);
    noise(0, 2, .4, 100, 8000, 1.9);
    tone(130, 2, 1.6, .8, 'sine', 30);
    noise(2, 1.2, .5, 3000, 80);
    [523, 659, 784, 988, 1175, 1568].forEach((f, i) => {
      tone(f, 2.2 + i * .12, 2, .12, 'triangle');
      tone(f * 2, 2.9 + i * .12, .8, .05);
    });
  }

  function showOwnerArrival(run, later) {
    const overlay = $('owner-arrival');
    const owner = [...state.people.values()].find((person) => person.owner);
    run.avatar = [...state.participantNodes.values()].find((node) => node.dataset.owner === '1')?.querySelector('.avatar-placeholder');
    run.avatar?.classList.add('owner-photo-hidden');
    $('arrival-name').textContent = owner?.name || 'O proprietário';
    loadParticipantPhoto(owner?.id, Boolean(owner?.has_photo), overlay.querySelector('.arrival-avatar'));
    overlay.hidden = false;

    const canvas = overlay.querySelector('canvas');
    const g = canvas.getContext('2d');
    const W = canvas.width = window.innerWidth;
    const H = canvas.height = window.innerHeight;
    const cx = W / 2;
    const cy = H / 2;
    const rand = (n) => Math.random() * n;
    const start = performance.now();
    let sparks = [];
    let bolts = [];
    const bolt = () => {
      let x = rand(W);
      const points = [[x, 0]];
      for (let y = 35; y < H + 35; y += 35) points.push([x += rand(90) - 45, y]);
      bolts.push({ points, life: 1 });
    };
    navigator.vibrate?.([40, 300, 50, 250, 60, 200, 80, 150, 100, 100, 150]);
    later(2000, () => {
      overlay.classList.add('chegou', 'treme');
      navigator.vibrate?.([300, 60, 200]);
      for (let i = 0; i < 180; i++) {
        const a = rand(6.283);
        const v = 2 + rand(14);
        sparks.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, size: 2 + rand(6), color: '#ffc83d' });
      }
      for (let i = 0; i < 4; i++) bolt();
    });
    for (let ms = 2500; ms < 7000; ms += 450) later(ms, () => { bolt(); navigator.vibrate?.(60); });

    const draw = (time) => {
      const t = Math.max(0, time - start);
      g.clearRect(0, 0, W, H);
      g.globalAlpha = 1;
      if (t < 2000) {
        for (let i = 0; i < 220; i++) {
          const d = ((i * 37 - t * .5) % 500 + 500) % 500;
          const a = i * 2.4 + t / 250 + d / 90;
          g.fillStyle = `hsl(${180 + i % 110} 100% 65%)`;
          g.fillRect(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 5, 5);
        }
        g.lineWidth = 8;
        for (let i = 0; i < 5; i++) {
          g.strokeStyle = `hsl(${180 + i * 25} 100% 60%)`;
          g.beginPath();
          g.arc(cx, cy, (20 + i * 22) * Math.min(1, t / 1200), t / 200 + i, t / 200 + i + 4);
          g.stroke();
        }
      } else {
        g.save();
        g.translate(cx, cy);
        g.rotate(t / 2500);
        g.fillStyle = '#ffc83d';
        g.globalAlpha = .1;
        for (let i = 0; i < 14; i++) {
          g.rotate(6.283 / 14);
          g.beginPath(); g.moveTo(0, 0); g.lineTo(W + H, -60); g.lineTo(W + H, 60); g.fill();
        }
        g.restore();
        for (let i = 0; i < 3; i++) sparks.push({ x: rand(W), y: -10, vx: rand(2) - 1, vy: 2, size: 4 + rand(6), color: i % 2 ? '#ffc83d' : '#fff1b0' });
      }
      sparks = sparks.filter((s) => s.y < H + 20 && s.size > .6);
      for (const s of sparks) {
        s.x += s.vx; s.y += s.vy; s.vx *= .98; s.vy += .14; s.size *= .99;
        g.fillStyle = s.color;
        g.fillRect(s.x, s.y, s.size, s.size * 1.6);
      }
      bolts = bolts.filter((b) => b.life > 0);
      g.shadowColor = '#9d7bff'; g.shadowBlur = 25; g.strokeStyle = '#fff'; g.lineWidth = 4;
      for (const b of bolts) {
        g.globalAlpha = b.life;
        g.beginPath();
        b.points.forEach(([x, y]) => g.lineTo(x, y));
        g.stroke();
        b.life -= .05;
      }
      g.shadowBlur = 0;
      run.frame = requestAnimationFrame(draw);
    };
    run.frame = requestAnimationFrame(draw);
  }

  async function fetchMessages(initial) {
    if (!state.active) return;
    try {
      const path = initial || state.messageCursor === 0 ? '/api/messages' : `/api/messages?after=${state.messageCursor}`;
      const data = await get(path);
      let changed = false;
      if (!initial) notifyNewMessages(data.messages || []);
      if (initial || state.messageCursor === 0) {
        state.messages = data.messages || [];
        changed = true;
      } else if (data.messages?.length) {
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

  const unread = new Set();

  function chatIsVisible() {
    return document.visibilityState === 'visible' && $('chat-panel').getClientRects().length > 0;
  }

  function updateBadge() {
    const badge = $('chat-badge');
    badge.hidden = unread.size === 0;
    badge.textContent = unread.size > 9 ? '9+' : String(unread.size);
    $('chat-button').setAttribute('aria-label', unread.size ? `Abrir conversa, ${unread.size} não lidas` : 'Abrir conversa');
  }

  function clearUnread() { unread.clear(); updateBadge(); }

  function notifyNewMessages(messages) {
    const known = new Set(state.messages.map((message) => message.id));
    const fresh = messages.filter((message) => !known.has(message.id) && message.sender_id !== state.me.id);
    if (!fresh.length) return;
    if (!chatIsVisible()) fresh.forEach((message) => unread.add(message.id));
    updateBadge();
    playMessageSound();
  }

  async function playMessageSound() {
    if (state.audioMuted) return;
    const context = await ensureAudioContext();
    if (!context || context.state !== 'running') return;
    const now = context.currentTime;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(1320, now);
    gain.gain.setValueAtTime(.0001, now);
    gain.gain.exponentialRampToValueAtTime(.09, now + .012);
    gain.gain.exponentialRampToValueAtTime(.0001, now + .14);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + .16);
  }

  document.addEventListener('visibilitychange', () => { if (chatIsVisible()) clearUnread(); });

  let watching = '';
  let wakeLock = null;
  let wasOffline = false;

  function watch(userId) {
    if (watching === userId) return;
    watching = userId;
    post('/api/watch', { user_id: userId }).catch(() => {});
  }

  function viewersOf(userId) {
    return [...state.people.values()].filter((person) => person.watching === userId && person.id !== userId);
  }

  function paintEye(button) {
    button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12c3-5 6-7 10-7s7 2 10 7c-3 5-6 7-10 7s-7-2-10-7z"/><circle cx="12" cy="12" r="3"/></svg><span>${viewersOf(button.dataset.sharer).length}</span>`;
  }

  function showViewers(userId) {
    const dialog = document.createElement('dialog');
    dialog.className = 'viewers';
    const viewers = viewersOf(userId);
    dialog.append(Object.assign(document.createElement('h3'), { textContent: `Assistindo (${viewers.length})` }));
    for (const person of viewers) {
      const row = document.createElement('div');
      const avatar = document.createElement('span');
      avatar.className = 'owner-avatar';
      loadParticipantPhoto(person.id, person.has_photo, avatar);
      row.append(avatar, Object.assign(document.createElement('span'), { textContent: person.name }));
      dialog.append(row);
    }
    const close = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Fechar' });
    close.addEventListener('click', () => dialog.close());
    dialog.append(close);
    dialog.addEventListener('close', () => dialog.remove());
    (document.fullscreenElement || document.body).append(dialog);
    dialog.showModal();
  }

  function dayGroup(seconds) {
    const start = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = start(new Date(seconds * 1000));
    const today = start(new Date());
    const days = Math.round((today - day) / 86400000);
    if (days <= 0) return 'Hoje';
    if (days === 1) return 'Ontem';
    if (days === 2) return 'Antes de ontem';
    const monday = new Date(today);
    monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    if (day >= monday) return 'Esta semana';
    monday.setDate(monday.getDate() - 7);
    if (day >= monday) return 'Semana passada';
    const months = (today.getFullYear() - day.getFullYear()) * 12 + today.getMonth() - day.getMonth();
    if (months === 0) return 'Este mês';
    if (months === 1) return 'Mês passado';
    if (day.getFullYear() === today.getFullYear()) return 'Este ano';
    return day.getFullYear() === today.getFullYear() - 1 ? 'Ano passado' : 'Antigo';
  }

  const older = Object.assign(document.createElement('button'), { type: 'button', className: 'older-button', hidden: true, textContent: 'Você está vendo mensagens antigas ↓' });
  $('chat-list').after(older);
  older.addEventListener('click', () => $('chat-list').scrollTo({ top: $('chat-list').scrollHeight, behavior: 'smooth' }));
  $('chat-list').addEventListener('scroll', () => {
    const list = $('chat-list');
    older.hidden = list.scrollHeight - list.scrollTop - list.clientHeight < 200;
  }, { passive: true });

  async function keepAwake() {
    const wanted = state.active && state.people.size > 1 && document.visibilityState === 'visible';
    if (wanted && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen').catch(() => null);
      wakeLock?.addEventListener('release', () => { wakeLock = null; });
    } else if (!wanted && wakeLock) {
      await wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }
  window.setInterval(() => {
    keepAwake();
    document.querySelectorAll('.eye-button').forEach(paintEye);
  }, 2000);
  window.addEventListener('offline', () => { wasOffline = true; });
  window.addEventListener('online', () => {
    if (state.active && wasOffline) rejoin().catch(() => {});
    wasOffline = false;
  });
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) screen.orientation?.unlock?.();
  });

  function renderMessages() {
    const list = $('chat-list');
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 55;
    list.replaceChildren();
    if (!state.messages.length) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty'; empty.textContent = 'As mensagens da chamada aparecem aqui.';
      list.append(empty); return;
    }
    let previous = '';
    for (const message of state.messages) {
      const group = dayGroup(message.created_at);
      if (group !== previous) list.append(Object.assign(document.createElement('div'), { className: 'day-group', textContent: group }));
      previous = group;
      list.append(createMessageNode(message));
    }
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
    updateSendButton();
    trackTyping(event.target.value);
    event.target.style.height = 'auto';
    event.target.style.height = `${Math.min(event.target.scrollHeight, 115)}px`;
  });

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

  let activityKey = '';

  function renderTyping() {
    const others = [...state.people.values()].filter((person) => person.id !== state.me?.id);
    const groups = [
      ['recording', others.filter((person) => person.recording)],
      ['typing', others.filter((person) => person.typing && !person.recording)],
    ].filter(([, people]) => people.length);
    const photo = (id) => state.participantNodes.get(id)?.querySelector('.avatar-image');
    const key = JSON.stringify(groups.map(([kind, people]) => [kind, people.map((p) => [p.id, p.name, photo(p.id)?.src])]));
    if (key === activityKey) return;
    activityKey = key;
    const box = $('typing-indicator');
    box.hidden = groups.length === 0;
    box.replaceChildren(...groups.map(([kind, people]) => {
      const row = document.createElement('div');
      row.className = `activity ${kind}`;
      const avatars = document.createElement('div');
      avatars.className = 'activity-avatars';
      for (const person of people.slice(0, 2)) {
        const avatar = document.createElement('span');
        avatar.className = 'activity-avatar';
        const image = photo(person.id);
        if (image) avatar.append(image.cloneNode());
        else avatar.innerHTML = ICON_USER;
        avatars.append(avatar);
      }
      if (people.length > 2) {
        const more = document.createElement('span');
        more.className = 'activity-avatar';
        more.textContent = `+${people.length - 2}`;
        avatars.append(more);
      }
      const bubble = document.createElement('div');
      bubble.className = 'activity-bubble';
      bubble.innerHTML = `${kind === 'recording' ? '<svg aria-hidden="true"><use href="#i-mic"></use></svg>' : ''}<span class="dots"><i></i><i></i><i></i></span><span class="activity-text"></span>`;
      const names = people.length > 2 ? `${people.length} pessoas` : people.map((p) => p.name).join(' e ');
      const verb = people.length > 1 ? 'estão' : 'está';
      bubble.querySelector('.activity-text').textContent = `${names} ${verb} ${kind === 'recording' ? 'gravando áudio' : 'digitando'}`;
      row.append(avatars, bubble);
      return row;
    }));
  }

  function updateSendButton() {
    const hasText = $('message-input').value !== '';
    const button = $('send-button');
    button.querySelector('use').setAttribute('href', hasText ? '#i-send' : '#i-mic');
    button.setAttribute('aria-label', hasText ? 'Enviar mensagem' : 'Gravar áudio');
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
      input.value = ''; input.style.height = 'auto'; typingLength = 0; clearReply(); updateSendButton();
      await fetchMessages(false);
    } catch (error) { toast(error.message, 'error'); }
    finally { submit.disabled = false; input.focus(); }
  }

  $('send-button').addEventListener('click', (event) => {
    if ($('message-input').value !== '') return;
    event.preventDefault();
    beginRecording();
  });
  $('record-delete').addEventListener('click', cancelRecording);
  $('record-pause').addEventListener('click', togglePause);
  $('record-send').addEventListener('click', sendRecordedAudio);

  for (let i = 0; i < 36; i++) $('record-wave').append(document.createElement('i'));

  async function beginRecording() {
    if (state.rec || state.recStarting) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      toast('Gravação de áudio não disponível neste navegador.', 'error'); return;
    }
    state.recStarting = true;
    const session = state.session;
    let stream = null;
    try {
      stream = await openMicrophone();
      if (!state.active || session !== state.session) { stream.getTracks().forEach((t) => t.stop()); return; }
      const mime = ['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type)) || '';
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const rec = { recorder, stream, chunks: [], mime: mime || 'audio/webm', elapsed: 0, since: Date.now(), levels: new Array(36).fill(0), sending: false };
      rec.done = new Promise((resolve) => { recorder.onstop = resolve; });
      recorder.ondataavailable = (event) => { if (event.data?.size) rec.chunks.push(event.data); };
      recorder.start(250);
      state.rec = rec;
      const context = await ensureAudioContext();
      if (context && state.rec === rec) {
        rec.source = context.createMediaStreamSource(stream);
        rec.analyser = context.createAnalyser();
        rec.analyser.fftSize = 256;
        rec.source.connect(rec.analyser);
      }
      if (state.rec !== rec) return;
      $('message-form').hidden = true;
      $('record-panel').hidden = false;
      rec.timer = setInterval(() => tickRecording(rec), 100);
      updatePauseButton();
      tickRecording(rec);
    } catch (error) {
      stream?.getTracks().forEach((t) => t.stop());
      toast(stream ? 'Não foi possível iniciar a gravação.' : microphoneError(error), 'error');
    } finally { state.recStarting = false; }
  }

  function recordedSeconds(rec) {
    return Math.min(MAX_RECORD_SECONDS, (rec.elapsed + (rec.since ? Date.now() - rec.since : 0)) / 1000);
  }

  function tickRecording(rec) {
    const seconds = recordedSeconds(rec);
    $('recording-time').textContent = formatDuration(seconds);
    if (rec.since && rec.recorder.state === 'recording') {
      let level = 0;
      if (rec.analyser) {
        const samples = new Uint8Array(rec.analyser.fftSize);
        rec.analyser.getByteTimeDomainData(samples);
        level = Math.min(1, Math.max(...samples.map((v) => Math.abs(v - 128))) / 64);
      }
      rec.levels.push(level);
      rec.levels.shift();
      if (Date.now() - (rec.sentAt || 0) > 900) { rec.sentAt = Date.now(); sendRecordingState(true); }
      if (seconds >= MAX_RECORD_SECONDS) { pauseRecording(rec); toast('Limite de 1 minuto. Envie ou apague.'); }
    } else if (rec.since) {
      pauseRecording(rec); 
    }
    [...$('record-wave').children].forEach((bar, i) => { bar.style.height = `${3 + rec.levels[i] * 21}px`; });
  }

  function sendRecordingState(recording) {
    typingQueue = typingQueue.then(() => post('/api/typing', { typing: false, recording })).catch(() => {});
  }

  function pauseRecording(rec) {
    rec.elapsed = recordedSeconds(rec) * 1000;
    rec.since = 0;
    if (rec.recorder.state === 'recording') rec.recorder.pause();
    sendRecordingState(false);
    updatePauseButton();
  }

  function togglePause() {
    const rec = state.rec;
    if (!rec) return;
    if (rec.since) return pauseRecording(rec);
    if (rec.recorder.state !== 'paused' || recordedSeconds(rec) >= MAX_RECORD_SECONDS) return;
    rec.recorder.resume();
    rec.since = Date.now();
    rec.sentAt = 0;
    updatePauseButton();
  }

  function updatePauseButton() {
    const rec = state.rec;
    if (!rec) return;
    const paused = !rec.since;
    const button = $('record-pause');
    button.querySelector('use').setAttribute('href', paused ? '#i-play' : '#i-pause');
    button.querySelector('span').textContent = paused ? 'Continuar' : 'Pausar';
    button.setAttribute('aria-label', paused ? 'Continuar gravação' : 'Pausar gravação');
    button.disabled = paused && (rec.recorder.state !== 'paused' || recordedSeconds(rec) >= MAX_RECORD_SECONDS);
  }

  function stopCapture(rec) {
    clearInterval(rec.timer);
    if (rec.recorder.state !== 'inactive') rec.recorder.stop();
    rec.stream.getTracks().forEach((t) => t.stop());
    try { rec.source?.disconnect(); } catch (_) {}
  }

  function cancelRecording() {
    const rec = state.rec;
    if (!rec) return;
    state.rec = null;
    stopCapture(rec);
    if (state.active) sendRecordingState(false);
    $('record-panel').hidden = true;
    $('message-form').hidden = false;
  }

  async function sendRecordedAudio() {
    const rec = state.rec;
    if (!rec || rec.sending) return;
    rec.sending = true;
    $('record-send').disabled = true;
    if (rec.since) pauseRecording(rec);
    stopCapture(rec);
    $('record-pause').disabled = true;
    try {
      await rec.done;
      if (state.rec !== rec) return;
      const blob = new Blob(rec.chunks, { type: rec.mime });
      await rawPost('/api/audio', blob, {
        'Content-Type': rec.mime.split(';')[0],
        'X-Audio-Duration': String(recordedSeconds(rec)),
        'X-Reply-To': state.replyTo || '',
      });
      cancelRecording(); clearReply(); await fetchMessages(false);
    } catch (error) { toast(error.message, 'error'); }
    finally { rec.sending = false; $('record-send').disabled = false; }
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
    if (chatIsVisible()) clearUnread();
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

(() => {
  const alvos = [...document.querySelectorAll('.control-dock, .entry-thumb')];
  if (!window.ResizeObserver || !/Chrome\//.test(navigator.userAgent)) return;

  function mapa(w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(w, h);
    const r = Math.min(w, h) / 2;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const px = x + .5 - w / 2;
        const py = y + .5 - h / 2;
        const qx = Math.abs(px) - (w / 2 - r);
        const qy = Math.abs(py) - (h / 2 - r);
        const dentro = r - Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - Math.min(Math.max(qx, qy), 0);
        let nx = 0;
        let ny = 0;
        if (qx > 0 && qy > 0) {
          const d = Math.hypot(qx, qy);
          nx = qx / d;
          ny = qy / d;
        } else if (qx > qy) nx = 1;
        else ny = 1;
        const forca = Math.pow(Math.max(0, 1 - Math.max(dentro, 0) / r), 2);
        const i = (y * w + x) * 4;
        img.data[i] = 128 - nx * Math.sign(px) * forca * 127;
        img.data[i + 1] = 128 - ny * Math.sign(py) * forca * 127;
        img.data[i + 2] = 128;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL();
  }

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:absolute;width:0;height:0';
  document.body.appendChild(svg);

  alvos.forEach((alvo, n) => {
    const filtro = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.appendChild(filtro);
    new ResizeObserver(() => {
      const w = alvo.offsetWidth;
      const h = alvo.offsetHeight;
      if (!w || !h) return;
      filtro.innerHTML = `<filter id="vidro-${n}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
        <feImage href="${mapa(w, h)}" x="0" y="0" width="${w}" height="${h}" result="mapa"/>
        <feDisplacementMap in="SourceGraphic" in2="mapa" scale="${h * .8}" xChannelSelector="R" yChannelSelector="G"/>
      </filter>`;
      alvo.style.backdropFilter = `url(#vidro-${n}) blur(${alvo.classList.contains('entry-thumb') ? 1 : 3}px) saturate(180%)`;
    }).observe(alvo);
  });
})();
