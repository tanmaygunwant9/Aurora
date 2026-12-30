'use strict';

const library = byId('library');
const lyricStage = byId('lyricStage');
const lyricMessage = byId('lyricMessage');
const lyricLines = byId('lyricLines');
const heartbeatVolume = byId('heartbeatVolume');
const starsEnabled = byId('starsEnabled');
let currentVideo = null;
let past = [];
let lyricsMode = load('playerView') === 'lyrics';
let explicitPlayerView = load('playerView');
let lyricTrack = [];
let shownLine = -2, shownWord = -2, seekPreviewUntil = 0;
let lyricTimer, sceneRevision = 0, sceneTrackState = {}, sceneSeekPosition = 0;

function storedJson(key, fallback) {
  try { return JSON.parse(load(key)) ?? fallback; }
  catch { return fallback; }
}
function storedLinks(key) {
  const entries = storedJson(key, []);
  if (!Array.isArray(entries)) return [];
  return entries.filter(entry => typeof entry?.id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(entry.id) &&
    Number.isFinite(entry.start) && entry.start >= 0 &&
    ['title','artist','lookupTitle','lookupArtist','videoTitle','album'].every(key =>
      entry[key] == null || typeof entry[key] === 'string')).slice(0,40);
}
const queue = storedLinks('upNext');
const recent = storedLinks('recentLinks');
const relatedPlay = byId('relatedPlay');
relatedPlay.checked = load('relatedAutoplay') !== 'off';
let relatedRequest = null, relatedTracks = [], relatedStatus = '', waitingForNext = null;
let relatedLoading = false;

// Playlists are stored separately from the temporary queue. Playback uses a private snapshot.
const playlistSelect=byId('playlistSelect'), playlistStatus=byId('playlistStatus');
const playlistPage=byId('playlistPage'), queuePage=byId('queuePage');
let libraryMode='queue', playlistSession=null;
const storedPlaylists=storedJson('userPlaylists',[]);
const playlists=Array.isArray(storedPlaylists)?storedPlaylists.filter(list=>typeof list?.id==='string' && typeof list.name==='string' && Array.isArray(list.tracks)).slice(0,100).map(list=>({...list,tracks:list.tracks.filter(track=>typeof track?.id==='string' && /^[\w-]{11}$/.test(track.id) && Number.isFinite(track.start)).slice(0,1000)})):[];
let selectedPlaylistId=load('selectedPlaylist') || playlists[0]?.id || '';
const quickPlaylistDialog=byId('quickPlaylistDialog'), quickPlaylistSelect=byId('quickPlaylistSelect');
const quickPlaylistStatus=byId('quickPlaylistStatus'), quickPlaylistButton=byId('quickPlaylistButton');
let quickPlaylistTrack=null;
function closeQuickPlaylist() { if (quickPlaylistDialog.open) quickPlaylistDialog.close(); quickPlaylistTrack=null; }
function renderQuickPlaylist() {
  quickPlaylistButton.hidden=!currentVideo || companionView;
  if (!quickPlaylistDialog.open) return;
  const previous=quickPlaylistSelect.value || selectedPlaylistId;
  quickPlaylistSelect.replaceChildren();
  if (!playlists.length) {const option=document.createElement('option');option.value='';option.textContent='No playlists yet';quickPlaylistSelect.append(option);}
  for (const list of playlists) {const option=document.createElement('option');option.value=list.id;option.textContent=list.name+' ('+list.tracks.length+')';quickPlaylistSelect.append(option);}
  quickPlaylistSelect.value=playlists.some(list=>list.id===previous)?previous:playlists[0]?.id || '';
  quickPlaylistSelect.disabled=!playlists.length;
  byId('quickPlaylistAdd').disabled=!playlists.length;
  byId('quickPlaylistCreateAdd').disabled=playlists.length>=100;
}
quickPlaylistButton.onclick=()=>{
  if (!currentVideo || companionView || quickPlaylistDialog.open) return;
  quickPlaylistTrack={...currentVideo};
  byId('quickPlaylistSong').textContent=linkLabel(quickPlaylistTrack)+(quickPlaylistTrack.lookupArtist || quickPlaylistTrack.artist ? ' - '+(quickPlaylistTrack.lookupArtist || quickPlaylistTrack.artist) : '');
  quickPlaylistStatus.textContent=''; byId('quickPlaylistName').value='';
  quickPlaylistDialog.showModal(); renderQuickPlaylist();
  (playlists.length?quickPlaylistSelect:byId('quickPlaylistName')).focus();
};
byId('quickPlaylistClose').onclick=closeQuickPlaylist;
quickPlaylistDialog.addEventListener('cancel',event=>{event.preventDefault();}); // The Windows host handles Escape.
quickPlaylistDialog.addEventListener('close',()=>{quickPlaylistTrack=null;});
byId('quickPlaylistAdd').onclick=()=>{
  if (!quickPlaylistTrack) return;
  addPlaylistTrack(quickPlaylistTrack,playlists.find(list=>list.id===quickPlaylistSelect.value),quickPlaylistStatus);
};
byId('quickPlaylistCreate').onsubmit=event=>{
  event.preventDefault(); const field=byId('quickPlaylistName');
  if (!quickPlaylistTrack) return;
  const list=createPlaylist(field.value,quickPlaylistStatus);
  if (!list) return;
  field.value=''; quickPlaylistSelect.value=list.id;
  addPlaylistTrack(quickPlaylistTrack,list,quickPlaylistStatus);
};
function selectedPlaylist() { return playlists.find(list=>list.id===selectedPlaylistId); }
function savePlaylists() { save('userPlaylists',JSON.stringify(playlists)); save('selectedPlaylist',selectedPlaylistId); renderPlaylists(); }
function endPlaylistSession() { if (playlistSession) { playlistSession=null; renderPlaylists(); } }
function renderPlaylists() {
  const list=selectedPlaylist();
  renderQuickPlaylist();
  playlistSelect.replaceChildren();
  if (!playlists.length) { const option=document.createElement('option'); option.textContent='No playlists yet'; option.value=''; playlistSelect.append(option); }
  for (const item of playlists) { const option=document.createElement('option'); option.value=item.id; option.textContent=item.name+' ('+item.tracks.length+')'; playlistSelect.append(option); }
  playlistSelect.value=list?.id || '';
  playlistSelect.disabled=!playlists.length;
  byId('playlistPlay').disabled=!list?.tracks.length;
  byId('playlistSaveCurrent').disabled=!list || !currentVideo;
  byId('playlistDelete').disabled=!list;
  const songs=byId('playlistTracks'); songs.replaceChildren();
  if (list) list.tracks.forEach((track,index)=>{
    const row=document.createElement('li'), label=linkLabel(track);
    row.setAttribute('aria-current',String(playlistSession?.id===list.id && currentVideo?.id===track.id));
    const play=linkButton(label,'Play '+label+' in '+list.name,()=>startPlaylist(list,index)); play.className='link-title';
    if (track.lookupArtist || track.artist) {const credit=document.createElement('small'); credit.textContent=track.lookupArtist || track.artist; play.append(credit);}
    const remove=linkButton('Remove','Remove '+label+' from '+list.name,()=>{list.tracks.splice(index,1);savePlaylists();});
    row.append(play,remove); songs.append(row);
  });
  playlistStatus.textContent=playlistSession ? 'Playing '+playlistSession.name+' - '+(playlistSession.index+1)+' / '+playlistSession.tracks.length : list ? (list.tracks.length?'':'Play a song and use + Playlist to add it.') : 'Create a playlist to save your songs.';
}
function addPlaylistTrack(track, list=selectedPlaylist(), status=playlistStatus) {
  if (!list) { status.textContent='Create or choose a playlist first.'; return false; }
  if (list.tracks.some(item=>item.id===track.id)) {status.textContent='Already in '+list.name+'.'; return false;}
  if (list.tracks.length>=1000) {status.textContent='This playlist is full.'; return false;}
  list.tracks.push({...track});savePlaylists();status.textContent='Added '+linkLabel(track)+' to '+list.name+'.';return true;
}
function startPlaylist(list,index=0) {
  if (!list.tracks[index]) return;
  playlistSession={id:list.id,name:list.name,tracks:list.tracks.map(track=>({...track})),index};
  startVideo(playlistSession.tracks[index],true,true,false,true);
}
function advancePlaylist(step) {
  if (!playlistSession) return false;
  const next=playlistSession.index+step;
  if (next<0) return true;
  if (next>=playlistSession.tracks.length) {const name=playlistSession.name;endPlaylistSession();home(name+' finished.');return true;}
  playlistSession.index=next;startVideo(playlistSession.tracks[next],true,false,false,true);return true;
}
function createPlaylist(value,status) {
  const name=value.trim().slice(0,60);
  if (!name) {status.textContent='Enter a playlist name.';return null;}
  if (playlists.length>=100) {status.textContent='Playlist limit reached.';return null;}
  const item={id:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),name,tracks:[]};
  playlists.push(item);selectedPlaylistId=item.id;savePlaylists();return item;
}
byId('playlistCreate').onsubmit=event=>{
  event.preventDefault(); const field=byId('playlistName');
  if (createPlaylist(field.value,playlistStatus)) field.value='';
};
playlistSelect.onchange=()=>{selectedPlaylistId=playlistSelect.value;savePlaylists();};
byId('playlistPlay').onclick=()=>{const list=selectedPlaylist();if(list)startPlaylist(list);};
byId('playlistSaveCurrent').onclick=()=>{if(currentVideo)addPlaylistTrack(currentVideo);};
byId('playlistDelete').onclick=()=>{
  const list=selectedPlaylist();if(!list || !confirm('Delete playlist "'+list.name+'"?'))return;
  playlists.splice(playlists.indexOf(list),1);selectedPlaylistId=playlists[0]?.id || '';savePlaylists();
};
const recommendationMode=byId('recommendationMode');
recommendationMode.value=load('recommendationMode') || 'auto';
if (!recommendationMode.value) recommendationMode.value='auto';
recommendationMode.onchange=()=>{save('recommendationMode',recommendationMode.value);radioStyle=radioQuery=null;resetRelated();refreshRelated();};

function resetRelated(keepList = false) {
  relatedRequest?.abort();
  relatedRequest = null;
  relatedLoading = false;
  if (!keepList) relatedTracks = [];
  renderRelated();
  relatedStatus = '';
  waitingForNext = null;
}
function renderRelated() {
  const list = byId('relatedList');
  list.replaceChildren();
  for (const track of relatedTracks) {
    const row = document.createElement('li');
    const label = linkLabel(track);
    const add = linkButton(label, 'Add ' + label + ' to queue', () => {
      if (enqueue(track)) {
        (list.querySelector('button') || byId('queueItems').querySelector('.link-title'))?.focus();
      }
    });
    add.className = 'related-add';
    const icon = document.createElement('span');
    icon.textContent = '+';
    icon.setAttribute('aria-hidden', 'true');
    add.prepend(icon);
    row.append(add);
    list.append(row);
  }
}
function refreshRelated() {
  const hint = byId('relatedHint');
  if (playlistSession) { resetRelated(); hint.textContent = 'Playlist playback - radio is paused.'; return; }
  if ((!relatedPlay.checked && waitingForNext !== 'skip') || !currentVideo || companionView) {
    resetRelated();
    hint.textContent = relatedPlay.checked ? 'After your queue, play similar music from different artists.' : 'Playback stops when your queue ends.';
    return;
  }
  hint.textContent = relatedTracks.length ? 'Click a suggestion to add it to Up Next.' :
    relatedStatus || 'Waiting for track information…';
  if (relatedTracks.length || relatedRequest || !(currentVideo.lookupArtist || currentVideo.artist)) return;
  const request = new AbortController();
  relatedRequest = request;
  relatedLoading = true;
  hint.textContent = relatedStatus = 'Finding a related song…';
  relatedSongs(currentVideo, request.signal).then(tracks => {
    if (relatedRequest !== request) return;
    relatedTracks = tracks.filter(track => !queue.some(entry => entry.id === track.id));
    renderRelated();
    relatedStatus = relatedTracks.length ? '' : 'No new songs found for this style.';
  }, () => {
    if (relatedRequest === request) relatedStatus = 'Related songs could not load.';
  }).finally(() => {
    if (relatedRequest !== request) return;
    relatedLoading = false;
    refreshRelated();
    if (waitingForNext) advanceTrack(waitingForNext);
  });
}
function advanceTrack(reason) {
  if (advancePlaylist(1)) return;
  if (playFromQueue()) return;
  if (relatedTracks.length) {
    startVideo(relatedTracks.shift(), true, false, true);
    return;
  }
  if (relatedLoading) {
    waitingForNext = reason;
    if (reason === 'skip') note.textContent = 'Finding the next song…';
    return;
  }
  waitingForNext = null;
  if (reason === 'skip') {
    note.textContent = relatedStatus || 'Add another song to the queue to skip.';
    return;
  }
  home(relatedStatus);
}
function nextTrack() {
  if (advancePlaylist(1)) return;
  if (queue.length) { playFromQueue(); return; }
  if (!currentVideo) return;
  if (relatedRequest && !relatedLoading && !relatedTracks.length) resetRelated();
  waitingForNext = 'skip';
  refreshRelated();
  advanceTrack('skip');
}
function finishTrack() {
  advanceTrack(waitingForNext === 'skip' ? 'skip' : 'ended');
}
relatedPlay.onchange = () => {
  save('relatedAutoplay', relatedPlay.checked ? 'on' : 'off');
  if (waitingForNext === 'ended' && !relatedPlay.checked) home();
  refreshRelated();
};
const cachedLyrics = storedJson('timedLyrics', {});
const lyricFiles = cachedLyrics && typeof cachedLyrics === 'object' && !Array.isArray(cachedLyrics) ? cachedLyrics : {};

function updateHeartbeatVolume(commit) {
  fillRange(heartbeatVolume);
  heartbeatVolume.title = heartbeatVolume.value + '%';
  heartbeatVolume.setAttribute('aria-valuetext', heartbeatVolume.title);
  if (commit) {
    save('heartbeatVolume', heartbeatVolume.value);
    host.postMessage('heartbeatVolume:' + heartbeatVolume.value);
  }
}
heartbeatVolume.value = load('heartbeatVolume') ?? '100';
heartbeatVolume.oninput = () => updateHeartbeatVolume(false);
heartbeatVolume.onchange = () => updateHeartbeatVolume(true);
updateHeartbeatVolume(true);
sendIdleBeatStyle();
sendHeartbeatPreference();

function syncPanelLayout() {
  document.body.classList.toggle('panel', !sidebar.hidden || !library.hidden || !equalizerPanel.hidden);
  document.body.classList.toggle('playlist-panel', !library.hidden && libraryMode==='playlist');
}
function showLibrary(show) {
  if (show && !byId('effects').hidden) byId('fxMusic').click();
  if (show && !sidebar.hidden) showSidebar(false);
  if (show && !equalizerPanel.hidden) showEqualizer(false);
  library.hidden = !show;
  byId('libraryButton').setAttribute('aria-expanded', String(show && libraryMode==='queue'));
  byId('playlistsButton').setAttribute('aria-expanded', String(show && libraryMode==='playlist'));
  syncPanelLayout();
}
function openLibraryMode(mode) {
  if (!library.hidden && libraryMode===mode) {showLibrary(false);return;}
  libraryMode=mode;playlistPage.hidden=mode!=='playlist';queuePage.hidden=mode!=='queue';
  byId('libraryTitle').textContent=mode==='playlist'?'Playlists':'Queue';
  resetQueueSearch();renderPlaylists();showLibrary(true);
  byId(mode==='playlist' ? (playlists.length?'playlistSelect':'playlistName') : 'queueLink').focus();
}
byId('libraryButton').onclick=()=>openLibraryMode('queue');
byId('playlistsButton').onclick=()=>openLibraryMode('playlist');
byId('closeLibrary').onclick=()=>{showLibrary(false);byId(libraryMode==='playlist'?'playlistsButton':'libraryButton').focus();};

function linkLabel(entry) {
  return entry.lookupTitle || entry.title || 'YouTube · ' + entry.id;
}
function linkButton(label, tooltip, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.title = tooltip;
  button.setAttribute('aria-label', tooltip);
  button.onclick = action;
  return button;
}
function renderLinks(listId, entries, upcoming) {
  const list = byId(listId);
  list.replaceChildren();
  if (entries.length === 0) {
    const item = document.createElement('li');
    item.className = 'empty';
    item.textContent = upcoming ? 'Queue is empty.' : 'Played links will appear here.';
    list.append(item);
  }
  entries.forEach((entry, index) => {
    const item = document.createElement('li');
    const label = linkLabel(entry);
    const play = linkButton(label, 'Play ' + label, () => {
      if (upcoming) playFromQueue(index);
      else startVideo(entry);
    });
    play.className = 'link-title';
    if (entry.lookupArtist || entry.artist) {
      const credit = document.createElement('small');
      credit.textContent = entry.lookupArtist || entry.artist;
      play.append(credit);
    }
    const action = upcoming ? linkButton('×', 'Remove ' + label, () => {
      queue.splice(index, 1);
      storeQueue();
    }) : linkButton('+', 'Queue ' + label, () => enqueue(entry));
    item.append(play, action);
    list.append(item);
  });
}
function storeQueue() {
  save('upNext', JSON.stringify(queue));
  renderLinks('queueItems', queue, true);
  byId('queueCount').textContent = queue.length;
  refreshRelated();
}
function enqueue(entry) {
  if (queue.length >= 40) {
    byId('queueMessage').textContent = 'Queue is full.';
    return false;
  }
  relatedTracks = relatedTracks.filter(track => track.id !== entry.id);
  renderRelated();
  queue.push(entry);
  if (waitingForNext && !playlistSession) {
    playFromQueue();
    byId('queueMessage').textContent = '';
    return true;
  }
  storeQueue();
  byId('queueMessage').textContent = '';
  return true;
}
function playFromQueue(index = 0) {
  const [entry] = queue.splice(index, 1);
  if (!entry) return false;
  storeQueue();
  startVideo(entry);
  return true;
}
function previousTrack() {
  if (advancePlaylist(-1)) return;
  if (!currentVideo) return;
  while (past.length && past[past.length - 1].id === currentVideo.id) past.pop();
  const previous = past.pop() || recent.find(track => track.id !== currentVideo.id);
  if (!previous) {
    nextTrack();
    return;
  }
  if (currentVideo && queue.length < 40) {
    queue.unshift(currentVideo);
    storeQueue();
  }
  startVideo(previous, false);
}
byId('previousTrack').onclick = previousTrack;
byId('nextTrack').onclick = nextTrack;
function rememberCurrent() {
  if (!currentVideo) return;
  past.push(currentVideo);
  if (past.length > 40) past.shift();
}
function recordRecent(details) {
  if (!currentVideo || !details.title) return;
  const entry = {...currentVideo, title:(currentVideo.lookupTitle || details.title).slice(0,250),
    artist:(currentVideo.lookupArtist || details.author || '').slice(0,150)};
  currentVideo = entry;
  renderPlaylists();
  refreshRelated();
  if (recent[0]?.id === entry.id && recent[0].start === entry.start && recent[0].title === entry.title) return;
  const previous = recent.findIndex(item => item.id === entry.id);
  if (previous >= 0) recent.splice(previous, 1);
  recent.unshift(entry);
  recent.splice(20);
  save('recentLinks', JSON.stringify(recent));
  renderLinks('recentItems', recent, false);
}
const queueInput = byId('queueLink'), queueSubmit = byId('queueSubmit');
const queueMessage = byId('queueMessage'), queueSearchResults = byId('queueSearchResults');
let queueSearchRequest;

function resetQueueSearch() {
  queueSearchRequest?.abort();
  queueSearchRequest = null;
  queueSearchResults.replaceChildren();
  queueSearchResults.hidden = true;
  queueMessage.textContent = '';
}
function renderQueueMatches(tracks) {
  for (const track of tracks) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'queue-match';
    label.textContent = track.lookupTitle;
    if (track.lookupArtist) {
      const artist = document.createElement('small');
      artist.textContent = track.lookupArtist;
      label.append(artist);
    }
    const credit = track.lookupArtist ? ' by ' + track.lookupArtist : '';
    const add = linkButton('Add', 'Add ' + track.lookupTitle + credit + ' to queue', () => {
      if (enqueue(track)) queueMessage.textContent = 'Added ' + track.lookupTitle + '.';
    });
    item.append(label, add);
    queueSearchResults.append(item);
  }
  queueSearchResults.hidden = !tracks.length;
  queueMessage.textContent = tracks.length ? 'Search results' : 'No songs found. Try the title with the artist name.';
}
queueInput.oninput = () => {
  resetQueueSearch();
  queueSubmit.textContent = parseLink(queueInput.value) ? 'Add' : 'Search';
};
byId('queueForm').onsubmit = async event => {
  event.preventDefault();
  if (libraryMode!=='queue') return;
  resetQueueSearch();
  const query = queueInput.value.trim();
  const entry = parseLink(query);
  if (entry) {
    if (enqueue(entry)) {
      queueInput.value = '';
      queueSubmit.textContent = 'Search';
    }
    return;
  }
  if (!query || /^(?:https?:\/\/|www\.)/i.test(query)) {
    queueMessage.textContent = 'Enter a song name or a link to a specific YouTube video.';
    return;
  }

  const request = new AbortController();
  queueSearchRequest = request;
  queueMessage.textContent = 'Searching…';
  const options = {resolveDurations:false};
  try {
    let tracks = await searchCatalog(query.slice(0,160), 'song', request.signal, options);
    if (queueSearchRequest !== request) return;
    if (!tracks.length) tracks = await searchCatalog(query.slice(0,160), 'video', request.signal, options);
    if (queueSearchRequest === request) renderQueueMatches(tracks);
  } catch {
    if (queueSearchRequest === request) queueMessage.textContent = 'Couldn’t search songs. Try again.';
  } finally {
    if (queueSearchRequest === request) queueSearchRequest = null;
  }
};
renderLinks('queueItems', queue, true);
byId('queueCount').textContent = queue.length;
refreshRelated();
renderLinks('recentItems', recent, false);
renderPlaylists();

function parseLrc(source) {
  const offset = Number(source.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/im)?.[1] || 0) / 1000;
  const marks = [];
  const stamp = '(\\d{1,4}):([0-5]\\d)(?:[.:](\\d{1,3}))?';
  const linePattern = new RegExp('^\\[' + stamp + '\\]');
  const wordPattern = new RegExp('<' + stamp + '>', 'g');
  const seconds = match => +match[1] * 60 + +match[2] + Number('0.' + (match[3] || '0'));
  for (const line of source.split(/\r?\n/)) {
    let rest = line.trim();
    const timestamps = [];
    for (let match; (match = linePattern.exec(rest));) {
      timestamps.push(seconds(match));
      rest = rest.slice(match[0].length);
    }
    if (!timestamps.length) continue;
    const markers = Array.from(rest.matchAll(wordPattern));
    const text = rest.replace(wordPattern, '').trim();
    for (const time of timestamps) {
      const lead = markers.length ? rest.slice(0, markers[0].index) : '';
      const words = markers.map((marker, index) => ({
        time: Math.max(0, seconds(marker) + time - timestamps[0] - offset),
        text: rest.slice(marker.index + marker[0].length, markers[index + 1]?.index)
      })).filter(word => word.text);
      marks.push({time: Math.max(0, time - offset), text, lead, words});
    }
  }
  return marks.sort((a,b) => a.time - b.time);
}
function indexAt(items, time) {
  let low = 0, high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (items[middle].time <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
function showLyricTrack(source, message = 'Finding lyrics…', plain = '') {
  byId('lyricSource').hidden = true;
  const validSource = typeof source === 'string' && source.length <= 128 * 1024 ? source : null;
  lyricTrack = validSource ? parseLrc(validSource) : [];
  sceneTrackState = {Revision:++sceneRevision, Source:validSource, Message:message, Plain:plain};
  shownLine = shownWord = -2;
  seekPreviewUntil = 0;
  lyricLines.hidden = lyricTrack.length === 0;
  lyricMessage.hidden = lyricTrack.length > 0;
  lyricMessage.textContent = message;
  const plainText = byId('lyricPlain');
  plainText.textContent = plain;
  plainText.hidden = !plain || lyricTrack.length > 0;
  plainText.scrollTop = 0;
  renderLyrics(player?.getCurrentTime?.() || 0);
  syncConstellation();
  publishSceneDisplay();
}
function renderLyrics(position) {
  if ((!lyricsMode && !displayOpen) || !lyricTrack.length) return;
  position = lyricPlaybackPosition(position);
  showTimingAvailability(position);
  const index = indexAt(lyricTrack, position);
  const line = lyricTrack[index];
  const current = byId('lyricCurrent');
  const wordIndex = line ? indexAt(line.words, position) : -1;
  const lineChanged = shownLine !== index;
  if (lineChanged) {
    shownLine = index;
    shownWord = -2;
    byId('lyricPrevious').textContent = lyricTrack[index - 1]?.text || '';
    byId('lyricNext').textContent = lyricTrack[index + 1]?.text || '';
    current.replaceChildren();
    if (line?.words.length) {
      current.append(line.lead);
      for (const word of line.words) {
        const span = document.createElement('span');
        span.className = 'verse-word';
        span.textContent = word.text;
        current.append(span);
      }
    } else current.textContent = line?.text || '';
  }
  const wordChanged = shownWord !== wordIndex;
  if (wordChanged) {
    current.querySelector('.active')?.classList.remove('active');
    if (wordIndex >= 0) current.children[wordIndex]?.classList.add('active');
    shownWord = wordIndex;
  }
  if (lineChanged || wordChanged) {
    animateSceneVerse(lineChanged, wordChanged, wordIndex);
    publishSceneDisplay();
  }
}
function syncLyricView() {
  lyricStage.hidden = !active || !lyricsMode;
  document.querySelector('.view-switch').hidden = localPlayback;
  document.body.classList.toggle('lyric-mode', !lyricStage.hidden);
  byId('videoMode').setAttribute('aria-pressed', String(!lyricsMode));
  byId('lyricsMode').setAttribute('aria-pressed', String(lyricsMode));
  clearInterval(lyricTimer);
  syncScene();
  if (active && (!lyricStage.hidden || displayOpen)) {
    renderLyrics(player?.getCurrentTime?.() || 0);
    lyricTimer = setInterval(() => {
      if (performance.now() >= seekPreviewUntil)
        renderLyrics(player?.getCurrentTime?.() || 0);
      publishSceneDisplay();
    }, 75);
  }
}
function previewLyricSeek(position) {
  sceneSeekPosition = position;
  seekPreviewUntil = performance.now() + 350;
  renderLyrics(position);
}
function choosePlayerView(mode) {
  explicitPlayerView = mode;
  save('playerView', mode);
  lyricsMode = mode === 'lyrics';
  syncLyricView();
}
byId('videoMode').onclick = () => choosePlayerView('video');
byId('lyricsMode').onclick = () => choosePlayerView('lyrics');

const stars = byId('stars');
const starPoints = [[10,27],[27,12],[83,20],[91,38],[17,72],[32,85],[72,79],[88,67]];
const starElements = starPoints.map(([x,y]) => {
  const star = document.createElement('span');
  star.className = 'star';
  star.style.setProperty('--star-x', x + '%');
  star.style.setProperty('--star-y', y + '%');
  stars.append(star);
  return star;
});
const reduceStars = matchMedia('(prefers-reduced-motion: reduce)');
let lastStarBeat = 0, starBeatReady = true, starIndex = 0;
function updateStars() {
  stars.hidden = !starsEnabled.checked;
  const palette = lighting.colors();
  starElements.forEach((star,index) => {
    star.style.setProperty('--star-color', palette[index % palette.length]);
  });
}
function respondToBeat(level) {
  if (level < .27) starBeatReady = true;
  const now = performance.now();
  if (level < .43 || !starBeatReady || now - lastStarBeat < 125 ||
      lyricStage.hidden || (stars.hidden && constellation.hidden) || reduceStars.matches || !lighting.playing) return;
  starBeatReady = false;
  lastStarBeat = now;
  pulseConstellation(now);
  if (stars.hidden) return;
  const star = starElements[starIndex++ % starElements.length];
  star.animate([
    {opacity:.2, transform:'translate(-50%,-50%) scale(1)'},
    {opacity:.97, transform:'translate(-50%,-50%) scale(1.65)', offset:.16},
    {opacity:.2, transform:'translate(-50%,-50%) scale(1)'}
  ], {duration:460, easing:'ease-out'});
}
starsEnabled.checked = load('starsEnabled') !== 'off';
starsEnabled.onchange = () => {
  save('starsEnabled', starsEnabled.checked ? 'on' : 'off');
  updateStars();
  syncConstellation();
  publishSceneDisplay();
};
updateStars();
showSidebar(!companionView);
