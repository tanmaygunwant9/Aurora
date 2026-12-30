'use strict';
const main = document.querySelector('main'), stage = document.querySelector('#stage');
const input = document.querySelector('#link'), note = document.querySelector('#note');
const picture = document.querySelector('#picture');
let player, apiPromise, session = 0, startupTimeout, active = false;
const host = window.chrome.webview;
const companionView = location.pathname === '/display';
if (companionView) document.body.classList.add('companion-view');
const byId=id=>document.getElementById(id);
const sidebar=byId('settings'), form=document.querySelector('form');
const equalizerPanel=byId('equalizer');
const seek = byId('seek'), elapsed = byId('elapsed'), duration = byId('duration');
const expand = byId('expand'), volume = byId('volume'), mute = byId('mute');
let timelineTimer, scrubbing = false;
let fullscreen=false, localPlayback=false;
function save(key,value){if(companionView)return;try{localStorage.setItem(key,value);}catch{}}
function load(key){try{return localStorage.getItem(key);}catch{return null;}}
const heartbeatToggle = byId('heartbeat');
const idleBeatStyle = byId('idleBeatStyle');
heartbeatToggle.checked = load('idleHeartbeat') !== 'off';
idleBeatStyle.value = load('idleBeatStyle') || 'heartbeat';
if (!idleBeatStyle.value) idleBeatStyle.value = 'heartbeat';
function sendIdleBeatStyle() {
  host.postMessage('idleBeatPattern:' + idleBeatStyle.value);
}
idleBeatStyle.onchange = () => {
  save('idleBeatStyle', idleBeatStyle.value);
  sendIdleBeatStyle();
};
function sendHeartbeatPreference() {
  host.postMessage(heartbeatToggle.checked ? 'heartbeatOn' : 'heartbeatOff');
}
heartbeatToggle.onchange = () => {
  save('idleHeartbeat', heartbeatToggle.checked ? 'on' : 'off');
  sendHeartbeatPreference();
};
const prefs=lighting.options;
const desktopSwitch=byId('desktopGlow');
desktopSwitch.checked=load('desktopGlow')!=='off';
let lastDesktopPrefs='', desktopEffectTint=null, desktopEffectMotion=null;
function syncDesktopGlow() {
  if(companionView) return;
  const colors=desktopEffectTint ? Array(4).fill(desktopEffectTint) : lighting.colors();
  const setting=[Number(desktopSwitch.checked),prefs.thickness,prefs.spread,prefs.brightness,
    desktopEffectMotion || prefs.motion,...colors,Number(lighting.preview)].join('|');
  if(setting!==lastDesktopPrefs) {
    lastDesktopPrefs=setting;
    host.postMessage('desktopGlow:'+setting);
  }
}
desktopSwitch.onchange=()=>{
  byId('fxGlow').checked=desktopSwitch.checked;
  save('desktopGlow',desktopSwitch.checked?'on':'off');
  syncDesktopGlow();
};
window.addEventListener('DOMContentLoaded',syncDesktopGlow);
let stored;
try { stored=JSON.parse(load('lighting')) || {}; } catch { stored={}; }
for(const [id,initial] of Object.entries(lighting.defaults)){
  const control=byId(id), candidate=stored[id];
  if(control.type==='range' && Number.isFinite(candidate)) prefs[id]=Math.max(+control.min,Math.min(+control.max,candidate));
  else if(control.type==='checkbox' && typeof candidate==='boolean') prefs[id]=candidate;
  else if(control.type==='color' && /^#[0-9a-f]{6}$/i.test(candidate)) prefs[id]=candidate;
  else if(control.tagName==='SELECT' && Array.from(control.options).some(o=>o.value===candidate)) prefs[id]=candidate;
  if(control.type==='checkbox') control.checked=prefs[id]; else control.value=prefs[id];
  control.oninput=()=>{
    prefs[id]=control.type==='checkbox'?control.checked:control.type==='range'?control.valueAsNumber:control.value;
    if(control.type==='color' && !['custom','single'].includes(prefs.palette)) {
      const pair=lighting.manualColors();
      const other=id==='first'?'second':'first';
      byId(other).value=prefs[other]=other==='first'?pair[0]:pair[3];
      byId('palette').value=prefs.palette='custom';
    }
    if (active && lyricsMode && ['palette','first','second'].includes(id)) {
      scenePalette.value = 'lighting';
      rememberScene();
    }
    save('lighting',JSON.stringify(prefs)); syncLabels(); updateSceneColors();
  };
}
function syncLabels(){
  byId('secondPick').hidden=prefs.palette==='single';
  const stops=lighting.manualColors();
  for(const [id,color] of [['first',stops[0]],['second',stops[3]]]){
    byId(id).value=color;
    const [r,g,b]=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255);
    const max=Math.max(r,g,b),delta=max-Math.min(r,g,b);
    const hue=delta===0?0:max===r?(g-b)/delta:max===g?2+(b-r)/delta:4+(r-g)/delta;
    const radius=max?46*delta/max:0;
    const marker=document.querySelector('[data-color="'+id+'"] i');
    marker.style.left=(50+radius*Math.sin(hue*Math.PI/3))+'%';
    marker.style.top=(50-radius*Math.cos(hue*Math.PI/3))+'%';
  }
  for (const id of ['thickness','spread','brightness']) {
    document.querySelector('output[for="'+id+'"]').value=prefs[id]+(id==='thickness'?' px':'%');
    fillRange(byId(id));
  }
}
function fillRange(range) {
  const percent = (range.valueAsNumber - Number(range.min)) / (Number(range.max) - Number(range.min));
  range.style.setProperty('--fill', (100 * percent) + '%');
}
syncLabels();
for(const wheel of document.querySelectorAll('.wheel')){
  function choose(e){
    const rect=wheel.getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width-.5,y=(e.clientY-rect.top)/rect.height-.5;
    const h=(Math.atan2(x,-y)/(2*Math.PI)+1)%1,s=Math.min(1,2*Math.hypot(x,y));
    const channel=n=>{const k=(n+h*6)%6;return Math.round(255*(1-s*Math.max(0,Math.min(k,4-k,1)))).toString(16).padStart(2,'0');};
    const field=byId(wheel.dataset.color);
    field.value='#'+channel(5)+channel(3)+channel(1);field.dispatchEvent(new Event('input'));
  }
  wheel.onpointerdown=e=>{wheel.setPointerCapture(e.pointerId);choose(e);};
  wheel.onpointermove=e=>{if(wheel.hasPointerCapture(e.pointerId))choose(e);};
}
function toggleView(){
  fullscreen=!fullscreen;host.postMessage(fullscreen?'viewFull':'viewWindow');
  updateExpandButton();
}
function updateExpandButton() {
  const action = fullscreen ? 'Restore window' : 'Enter fullscreen';
  expand.setAttribute('aria-pressed', String(fullscreen));
  expand.setAttribute('aria-label', action);
  expand.title = action + ' (F11)';
}
function showSidebar(show){
  if (show && !byId('effects').hidden) byId('fxMusic').click();
  const restoreFocus = !show && sidebar.contains(document.activeElement);
  if (show && !library.hidden) showLibrary(false);
  if (show && !equalizerPanel.hidden) showEqualizer(false);
  sidebar.hidden=!show;
  byId('settingsHome').setAttribute('aria-expanded',String(show));
  syncPanelLayout();
  if (restoreFocus) byId('settingsHome').focus();
}
function showEqualizer(show) {
  if (show && !byId('effects').hidden) byId('fxMusic').click();
  if (show && !sidebar.hidden) showSidebar(false);
  if (show && !library.hidden) showLibrary(false);
  equalizerPanel.hidden = !show;
  byId('equalizerButton').setAttribute('aria-expanded', String(show));
  syncPanelLayout();
}
byId('equalizerButton').onclick = () => showEqualizer(equalizerPanel.hidden);
byId('closeEqualizer').onclick = () => {
  showEqualizer(false);
  byId('equalizerButton').focus();
};
byId('settingsHome').onclick=()=>showSidebar(sidebar.hidden);
byId('done').onclick=()=>{
  showSidebar(false);
  byId('settingsHome').focus();
};
byId('preview').onchange=()=>{lighting.preview=byId('preview').checked;syncDesktopGlow();};
expand.onclick=toggleView;
byId('back').onclick=()=>home();
let playbackRequested = false;
function requestPlayback(play) {
  if (!volumeReady) return;
  playbackRequested = play;
  updatePlaybackButton(play);
  if (play) player.playVideo();
  else player.pauseVideo();
}
function togglePlayback() {
  requestPlayback(!playbackRequested);
}
byId('toggle').onclick=togglePlayback;
function seekBy(step, button) {
  if (!volumeReady) return;
  const target = Math.max(0, Math.min(player.getDuration() || Infinity, player.getCurrentTime() + step));
  player.seekTo(target, true);
  previewLyricSeek(target);
  if (!reduceStars.matches) {
    const arrow = button.querySelector('.seek-arrow');
    for (const animation of arrow.getAnimations()) animation.cancel();
    arrow.animate([{rotate:'0deg'}, {rotate:(Math.sign(step) * 360) + 'deg'}],
      {duration:360, easing:'cubic-bezier(.22,.68,.28,1)'});
  }
}
byId('rewind').onclick=event=>seekBy(-10,event.currentTarget);
byId('forward').onclick=event=>seekBy(10,event.currentTarget);
function showPlayback(on){
  byId('effects').dispatchEvent(new Event('trackchange'));
  form.hidden=on;byId('tile').hidden=!on;
  document.body.classList.toggle('playing', on);
  for(const selector of ['.track-header','.timeline','.actions']) document.querySelector(selector).hidden=!on;
  updateEqualizerStatus();
  if(on){byId('title').textContent='Opening video…';byId('artist').textContent='';setTransport(false);}
}
function setTransport(playing){
  if(!companionView) host.postMessage(playing?'desktopPlayerOn':'desktopPlayerOff');
  document.body.classList.toggle('transport-playing', playing);
  playbackRequested = playing;
  updatePlaybackButton(playing);
}
function updatePlaybackButton(playing) {
  const button=byId('toggle');button.classList.toggle('playing', playing);
  button.title=playing?'Pause':'Play';button.setAttribute('aria-label',button.title);
}
function clockLabel(seconds) {
  const whole = Math.floor(Math.max(0, seconds));
  const tail = String(whole % 60).padStart(2,'0');
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return minutes + ':' + tail;
  return Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2,'0') + ':' + tail;
}
function updateTimeline() {
  readPlayerVolume();
  const end = player?.getDuration?.() || 0;
  const position = player?.getCurrentTime?.() || 0;
  if (volumeReady && end > 0) lookUpPlayerLyrics(end);
  seek.disabled = !Number.isFinite(end) || end <= 0;
  duration.textContent = seek.disabled ? '—' : clockLabel(end);
  if (scrubbing) return;
  seek.max = seek.disabled ? 1 : Math.max(1, Math.floor(end));
  seek.value = seek.disabled ? 0 : Math.floor(position);
  elapsed.textContent = clockLabel(position);
  fillRange(seek);
}
function readVolumePreference() {
  try {
    const saved = JSON.parse(load('playbackVolume'));
    if (saved && Number.isFinite(saved.level) && saved.level >= 0 && saved.level <= 100)
      return {level:Math.round(saved.level), muted: saved.muted === true};
  } catch {}
  return null;
}
let volumePreference = readVolumePreference(), volumeReady = false, readVolumeAfter = 0;
function showVolume() {
  volume.disabled = mute.disabled = !volumeReady;
  const state = volumePreference || {level:100, muted:false};
  const silent = state.muted || state.level === 0;
  volume.value = state.level;
  volume.title = state.level + '%';
  volume.setAttribute('aria-valuetext', volume.title);
  mute.setAttribute('aria-pressed', String(silent));
  mute.setAttribute('aria-label', silent ? 'Unmute' : 'Mute');
  mute.title = silent ? 'Unmute' : 'Mute';
  fillRange(volume);
}
function readPlayerVolume() {
  if (!volumeReady || performance.now() < readVolumeAfter) return;
  const level = player.getVolume();
  if (!Number.isFinite(level)) return;
  const muted = player.isMuted();
  if (volumePreference?.level === level && volumePreference.muted === muted) return;
  volumePreference = {level, muted};
  showVolume();
  save('playbackVolume', JSON.stringify(volumePreference));
}
function applyPlayerVolume(level, muted) {
  volumePreference = {level, muted};
  readVolumeAfter = performance.now() + 500;
  player.setVolume(level);
  if (muted) player.mute();
  else player.unMute();
  showVolume();
}
volume.oninput = () => {
  if (!volumeReady) return;
  const level = volume.valueAsNumber;
  applyPlayerVolume(level, level === 0);
  save('playbackVolume', JSON.stringify(volumePreference));
};
mute.onclick = () => {
  if (!volumeReady) return;
  const state = volumePreference || {level:100, muted:false};
  applyPlayerVolume(state.level || 50, state.level > 0 && !state.muted);
  save('playbackVolume', JSON.stringify(volumePreference));
};
showVolume();
seek.oninput = () => {
  scrubbing = true;
  elapsed.textContent = clockLabel(seek.valueAsNumber);
  fillRange(seek);
};
seek.onchange = () => {
  player?.seekTo?.(seek.valueAsNumber, true);
  previewLyricSeek(seek.valueAsNumber);
  scrubbing = false;
};
seek.onblur = () => { scrubbing = false; };
lighting.start();byId('preview').checked=true;lighting.preview=true;
document.addEventListener('keydown',e=>{
  if(e.key==='F2' && !active && byId('effects').hidden){e.preventDefault();if(!e.repeat)showSidebar(sidebar.hidden);}
  if(!active && !companionView && byId('effects').hidden &&
      (e.key==='F11' || (e.key==='Escape' && fullscreen))) {
    e.preventDefault();
    if(!e.repeat)toggleView();
  }
});
function parseLink(text) {
  let url;
  try { url = new URL(text.trim().replace(/^(?=(?:[\w-]+\.)*(?:youtube\.com|youtu\.be)\/)/i,'https://')); } catch { return null; }
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  let id;
  if (url.hostname === 'youtu.be' && parts.length === 1) id = parts[0];
  if (['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','www.youtube-nocookie.com'].includes(url.hostname)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    if (parts.length === 2 && ['embed','live','shorts'].includes(parts[0])) id = parts[1];
  }
  if (!/^[\w-]{11}$/.test(id || '')) return null;
  const raw = url.searchParams.get('t') || url.searchParams.get('start') || url.hash.slice(1).replace(/^t=/,'');
  const duration = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(raw);
  const seconds = /^\d+$/.test(raw) ? Number(raw) : duration ? (+duration[1]||0)*3600 + (+duration[2]||0)*60 + (+duration[3]||0) : 0;
  return {id, start: Math.min(2147483647,seconds)};
}
function clearPlayer() {
  clearTimeout(startupTimeout);
  clearInterval(timelineTimer);
  volumeReady = false;
  showVolume();
  scrubbing = false;
  seek.disabled = true;
  seek.value = 0;
  elapsed.textContent = '0:00';
  duration.textContent = '—';
  fillRange(seek);
  if (player) { player.destroy(); player = null; }
  if (localPlayback) lyricsMode = explicitPlayerView === 'lyrics';
  localPlayback = false;
  picture.replaceChildren();
  lighting.playing=false;lighting.level=0;lighting.bass=0;
  resetAutoLyrics();
}
function home(message = '') {
  closeQuickPlaylist();
  endPlaylistSession(); clearSuggestions(); radioStyle=radioQuery=null;
  ++session;
  active = false;
  clearPlayer();
  rememberCurrent();
  currentVideo=null;
  renderPlaylists();
  refreshRelated();
  resetTrackScene();
  showPlayback(false);
  syncLyricView();
  note.textContent = message;
  host.postMessage('home');
  if (byId('effects').classList.contains('immersive')) byId('fxFull').focus();
  else { input.focus(); input.select(); }
}
function loadAPI() {
  if (window.YT?.Player) return Promise.resolve();
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve,reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(fail,18000);
    function fail() {
      clearTimeout(timer);
      script.onerror = null;
      script.remove();
      apiPromise = null;
      reject(new Error('network'));
    }
    window.onYouTubeIframeAPIReady = () => {
      if (!window.YT?.Player) return fail();
      clearTimeout(timer);
      script.onerror = null;
      resolve();
    };
    script.onerror = fail;
    script.src = 'https://www.youtube.com/iframe_api';
    document.head.append(script);
  });
  return apiPromise;
}
function play() {
  if (active) return;
  if (chooseSuggestion(selectedSuggestion())) return;
  clearSuggestions();
  const video = parseLink(input.value);
  if (video) startVideo(video, true, true);
  else searchSongs(input.value);
}
async function startVideo(video, remember = true, openLyrics = false, keepRelated = false, fromPlaylist = false) {
  closeQuickPlaylist();
  if (!fromPlaylist) endPlaylistSession();
  if (!keepRelated && !fromPlaylist) radioStyle=radioQuery=null;
  clearSuggestions();
  const continuing = active;
  const token = ++session;
  cancelSongSearch();
  clearPlayer();
  if (remember) rememberCurrent();
  currentVideo = video;
  renderPlaylists();
  resetRelated(keepRelated);
  refreshRelated();
  resetTrackScene();
  active=true;note.textContent='';showPlayback(true);updateTimeline();lighting.preview=false;byId('preview').checked=false;
  if (openLyrics) lyricsMode = true;
  else if (!explicitPlayerView) lyricsMode = !!lyricFiles[video.id];
  showLyricTrack(lyricFiles[video.id]);
  syncLyricView();
  if (!continuing) {
    host.postMessage(fullscreen || byId('effects').classList.contains('immersive') ? 'fullscreen':'windowed');
  }
  try {
    try {
      await loadAPI();
    } catch (error) {
      if (session !== token) return;
      if (error.message !== 'network') throw error;
      await new Promise(resolve=>setTimeout(resolve, 500));
      if (session !== token) return;
      await loadAPI();
    }
    if (token !== session) return;
    const slot = document.createElement('div');
    picture.replaceChildren(slot);
    startupTimeout = setTimeout(() => { if (session === token) home('The video took too long to load. Try again.'); },22000);
    player = new YT.Player(slot,{
      videoId:video.id, width:'100%',height:'100%',
      playerVars:{origin:location.origin, playsinline:1, controls:0, disablekb:1, fs:0, rel:0, start:video.start},
      events:{
        onReady(e) {
          if (session !== token) return;
          clearTimeout(startupTimeout);
          volumeReady = true;
          readVolumeAfter = 0;
          if (volumePreference) applyPlayerVolume(volumePreference.level, volumePreference.muted);
          readPlayerVolume();
          showVolume();
          timelineTimer = setInterval(updateTimeline, 250);
          requestPlayback(true);
        },
        onStateChange(e) {
          if (session !== token) return;
          lighting.playing = e.data === 1;
          // YouTube can remain in BUFFERING after a pause during a seek.
          // Keep the requested transport state until it reports playing or paused.
          if (e.data !== 3) setTransport(lighting.playing);
          const data=e.target.getVideoData?.() || {};
          byId('title').textContent=video.lookupTitle || data.title || 'YouTube video';
          byId('title').title=byId('title').textContent;
          byId('artist').textContent=video.lookupArtist || data.author || '';
          publishSceneDisplay();
          if (lighting.playing) recordRecent(data);
          if (e.data === 0) finishTrack();
        },
        onError(e) {
          if (session !== token) return;
          if (video.fallback && [100,101,150,153].includes(e.data)) {
            startVideo({...video.fallback, fallback:null}, false, lyricsMode,true,!!playlistSession);
            return;
          }
          const messages = {100:'This video is private or unavailable.',101:'The owner has disabled playback in other apps.',150:'The owner has disabled playback in other apps.',153:'YouTube could not verify the embedded player.'};
          home(messages[e.data] || 'YouTube could not play this video. Try another link.');
        }
      }
    });
  } catch { if (session === token) home('Couldn’t connect to the YouTube player. Check your connection and try again.'); }
}
document.querySelector('form').onsubmit = e => { e.preventDefault(); play(); };
input.addEventListener('paste',() => setTimeout(() => { if (parseLink(input.value)) play(); },0));
input.addEventListener('input',() => { note.textContent = ''; });
host.addEventListener('message',e => {
  if (e.data === 'exit' && active) { if(quickPlaylistDialog.open)closeQuickPlaylist();else if(fullscreen)toggleView();else home(); }
  else if(e.data==='lighting' && active)showSidebar(sidebar.hidden);
  else if(e.data==='toggleView' && active)toggleView();
  else if(e.data==='mediaToggle' && active) togglePlayback();
  else if(e.data==='mediaPlay') requestPlayback(true);
  else if(e.data==='mediaPause') requestPlayback(false);
  else if(e.data==='mediaNext' && active) nextTrack();
  else if(e.data==='mediaPrevious' && active) previousTrack();
  else if(e.data==='mediaStop' && active) home();
  else if (e.data && typeof e.data === 'object' && Object.hasOwn(e.data,'idleHeartbeatPhase')) {
    lighting.setHeartbeat(e.data.idleHeartbeatPhase, e.data.period, e.data.hits);
  }
  else if (e.data && Number.isFinite(e.data.audioLevel)) {
    lighting.level = e.data.audioLevel;
    lighting.bass = e.data.bass;
    respondToBeat(lighting.level);
  }
});
