'use strict';

const eqBands = [
  {hz:60, label:'60 Hz', name:'Sub-bass', type:'lowshelf'},
  {hz:120, label:'120 Hz', name:'Bass', type:'peaking'},
  {hz:250, label:'250 Hz', name:'Low mids', type:'peaking'},
  {hz:500, label:'500 Hz', name:'Mids', type:'peaking'},
  {hz:1000, label:'1 kHz', name:'Upper mids', type:'peaking'},
  {hz:4000, label:'4 kHz', name:'Presence', type:'peaking'},
  {hz:10000, label:'10 kHz', name:'Treble', type:'highshelf'}
];
const eqPresets = new Map([
  ['Flat',         [0, 0, 0, 0, 0, 0, 0]],
  ['Bass Boost',   [8, 5, 2, 0, 0, 0, 0]],
  ['Jazz',         [3, 2, 0,-1, 1, 3, 3]],
  ['Pop',          [-1, 1, 2, 3, 3, 2, 0]],
  ['Vocal',        [-3,-2,-1, 1, 4, 3, 1]],
  ['Treble Boost', [0, 0, 0, 0, 1, 4, 7]]
]);
const eqEnabled = byId('eqEnabled'), eqPreset = byId('eqPreset');
const eqSliders = [], eqOutputs = [];
let localEqualizer = null;
const eqSaved = storedJson('equalizer', {});
let eqGains = eqBands.map((_, i) => Number.isFinite(eqSaved?.gains?.[i])
  ? Math.max(-12,Math.min(12,Math.round(eqSaved.gains[i]))) : 0);
eqEnabled.checked = eqSaved?.enabled !== false;
for (const name of eqPresets.keys()) eqPreset.add(new Option(name));
eqPreset.add(new Option('Custom'));

function updateEqualizerStatus() {
  const status = byId('eqScope');
  const curve = !eqEnabled.checked ? 'Bypassed' : eqGains.some(Boolean) ? 'EQ active' : 'Flat';
  if (localPlayback) {
    status.textContent = lighting.playing ? curve + ' · Local audio' : 'Local audio is ready. Press Play.';
  } else if (currentVideo) {
    status.textContent = 'YouTube uses its own audio. Open a local audio file to apply this EQ.';
  } else {
    status.textContent = 'Set your curve for local audio and idle beats.';
  }
}

function applyEqualizer(commit, immediately = false) {
  eqPreset.value = [...eqPresets].find(([, gains]) => gains.every((gain, i) => gain === eqGains[i]))?.[0] || 'Custom';
  const gains = eqEnabled.checked ? eqGains : eqPresets.get('Flat');
  for (const [i, slider] of eqSliders.entries()) {
    const gain = eqGains[i], label = (gain > 0 ? '+' : '') + gain + ' dB';
    slider.value = gain;
    slider.disabled = !eqEnabled.checked;
    slider.setAttribute('aria-valuetext', label);
    eqOutputs[i].value = label;
    fillRange(slider);
  }
  eqPreset.disabled = !eqEnabled.checked;
  localEqualizer?.setGains(gains, immediately || !lighting.playing);
  updateEqualizerStatus();
  if (commit && !companionView) {
    save('equalizer', JSON.stringify({enabled:eqEnabled.checked, gains:eqGains}));
    host.postMessage('idleEqualizer:' + gains.join(','));
  }
}

eqBands.forEach(({label, name}, i) => {
  const row = document.createElement('div');
  row.className = 'eq-band';
  const slider = document.createElement('input');
  slider.type = 'range'; slider.id = 'eqBand' + i; slider.min = -12; slider.max = 12; slider.step = 1;
  slider.setAttribute('aria-label', name + ', ' + label);
  const caption = document.createElement('label');
  caption.htmlFor = slider.id; caption.textContent = label;
  const output = document.createElement('output');
  output.setAttribute('for', slider.id);
  slider.oninput = () => { eqGains[i] = slider.valueAsNumber; applyEqualizer(false); };
  slider.onchange = () => applyEqualizer(true);
  eqSliders.push(slider);
  eqOutputs.push(output);
  row.append(caption, slider, output);
  byId('eqBands').append(row);
});
eqPreset.onchange = () => {
  if (eqPresets.has(eqPreset.value)) eqGains = [...eqPresets.get(eqPreset.value)];
  applyEqualizer(true);
};
eqEnabled.onchange = () => applyEqualizer(true);
applyEqualizer(true);

function createAudioEqualizer(context, source) {
  const filters = eqBands.map(({hz, type}) => {
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = hz;
    filter.Q.value = .95;
    return filter;
  });
  const output = context.createGain();
  output.connect(context.destination);
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.knee.value = 2;
  limiter.ratio.value = 20;
  limiter.attack.value = .002;
  limiter.release.value = .12;
  let active = false;
  source.connect(output);
  for (let i=0; i<filters.length-1; i++) filters[i].connect(filters[i+1]);
  filters.at(-1).connect(limiter).connect(output);
  return {
    setGains(gains, immediately = false) {
      const enabled = gains.some(Boolean);
      if (active !== enabled) {
        source.disconnect();
        source.connect(enabled ? filters[0] : output);
        active = enabled;
      }
      const now = context.currentTime;
      for (const [i, filter] of filters.entries()) {
        filter.gain.cancelScheduledValues(now);
        if (immediately) filter.gain.setValueAtTime(gains[i], now);
        else filter.gain.setTargetAtTime(gains[i], now, .015);
      }
    }
  };
}

const eqFile = byId('eqFile');
byId('eqOpenFile').onclick = () => eqFile.click();
eqFile.onchange = () => {
  const file = eqFile.files[0];
  if (file) startLocalAudio(file);
  eqFile.value = '';
};

function startLocalAudio(file) {
  closeQuickPlaylist();
  endPlaylistSession(); clearSuggestions(); radioStyle=radioQuery=null;
  const continuing = active;
  const token = ++session;
  cancelSongSearch();
  clearPlayer();
  rememberCurrent();
  currentVideo = null;
  renderPlaylists();
  refreshRelated();
  resetTrackScene();
  active = localPlayback = lyricsMode = true;
  note.textContent = '';
  showPlayback(true);
  byId('title').textContent = file.name.replace(/\.[^.]+$/, '') || file.name;
  byId('title').title = byId('title').textContent;
  sceneStyle.value = 'waveform';
  lighting.preview = byId('preview').checked = false;
  showLyricTrack(null, '');
  syncLyricView();
  if (!continuing) {
    host.postMessage(fullscreen ? 'fullscreen' : 'windowed');
  }

  const audio = new Audio();
  const context = new AudioContext();
  const url = URL.createObjectURL(file);
  const playAudio = async () => {
    try {
      await context.resume();
      if (token === session) await audio.play();
    } catch (error) {
      if (token === session && error.name !== 'AbortError') home('Couldn’t play this audio file.');
    }
  };
  player = {
    getCurrentTime: () => audio.currentTime,
    getDuration: () => audio.duration,
    getPlayerState: () => audio.paused ? 2 : 1,
    getVolume: () => Math.round(audio.volume * 100),
    isMuted: () => audio.muted,
    setVolume: value => { audio.volume = value / 100; },
    mute: () => { audio.muted = true; },
    unMute: () => { audio.muted = false; },
    seekTo: time => { if (Number.isFinite(audio.duration)) audio.currentTime = Math.min(time, audio.duration); },
    playVideo: playAudio,
    pauseVideo: () => audio.pause(),
    destroy() {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(url);
      void context.close().catch(() => {});
      localEqualizer = null;
    }
  };
  localEqualizer = createAudioEqualizer(context, context.createMediaElementSource(audio));
  applyEqualizer(false, true);
  const onTransport = () => {
    if (token !== session) return;
    lighting.playing = !audio.paused && !audio.ended;
    setTransport(lighting.playing);
    updateEqualizerStatus();
    publishSceneDisplay();
  };
  audio.addEventListener('playing', onTransport);
  audio.addEventListener('pause', onTransport);
  audio.onended = () => {
    if (token !== session) return;
    onTransport();
    playFromQueue();
  };
  audio.onerror = () => { if (token === session) home('This audio file could not be decoded.'); };
  audio.onloadedmetadata = () => {
    if (token !== session) return;
    volumeReady = true;
    if (volumePreference) applyPlayerVolume(volumePreference.level, volumePreference.muted);
    showVolume();
    updateTimeline();
  };
  audio.src = url;
  picture.append(audio);
  timelineTimer = setInterval(updateTimeline, 250);
}
