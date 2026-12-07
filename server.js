const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: true, limit: '6mb' }));

let spotifyConfig = {
  clientId: process.env.SPOTIFY_CLIENT_ID || '',
  clientSecret: process.env.SPOTIFY_CLIENT_SECRET || '',
  accessToken: '',
  refreshToken: '',
  expiresAt: 0,
  cachedTrack: null,
  lastFetched: 0
};

let boardState = {
  invert: false,
  refreshSec: 15,
  background: {
    mode: 'solid',
    pattern: 'grid',
    imageUrl: '',
    cardOpacity: 'solid'
  },
  blocks: [
    { id: 'b1', type: 'header', title: 'DESK DISPLAY', subtitle: 'Live Status & Music' },
    { id: 'b2', type: 'spotify', showProgress: true },
    { id: 'b3', type: 'message', heading: 'CURRENT STATUS', body: 'Chilling / Working on projects' }
  ]
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
}

function formatMs(ms) {
  const totalSec = Math.floor((ms || 0) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

async function refreshSpotifyToken() {
  if (!spotifyConfig.refreshToken || !spotifyConfig.clientId || !spotifyConfig.clientSecret) {
    return false;
  }
  try {
    const basicAuth = Buffer.from(`${spotifyConfig.clientId}:${spotifyConfig.clientSecret}`).toString('base64');
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: spotifyConfig.refreshToken
    });
    const resp = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params.toString()
    });
    if (!resp.ok) return false;
    const data = await resp.json();
    spotifyConfig.accessToken = data.access_token;
    if (data.refresh_token) spotifyConfig.refreshToken = data.refresh_token;
    spotifyConfig.expiresAt = Date.now() + (data.expires_in - 60) * 1000;
    return true;
  } catch (err) {
    console.error('Spotify refresh error:', err.message);
    return false;
  }
}

async function getCurrentlyPlaying() {
  if (!spotifyConfig.refreshToken) {
    return { connected: false };
  }
  if (Date.now() - spotifyConfig.lastFetched < 4000 && spotifyConfig.cachedTrack) {
    return spotifyConfig.cachedTrack;
  }
  if (!spotifyConfig.accessToken || Date.now() >= spotifyConfig.expiresAt) {
    const ok = await refreshSpotifyToken();
    if (!ok) return { connected: false, error: 'Token refresh failed' };
  }
  try {
    const resp = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
      headers: { 'Authorization': `Bearer ${spotifyConfig.accessToken}` }
    });
    if (resp.status === 204) {
      const result = { connected: true, isPlaying: false };
      spotifyConfig.cachedTrack = result;
      spotifyConfig.lastFetched = Date.now();
      return result;
    }
    if (resp.status === 401) {
      await refreshSpotifyToken();
      return spotifyConfig.cachedTrack || { connected: true, isPlaying: false };
    }
    if (!resp.ok) return { connected: true, isPlaying: false };
    const data = await resp.json();
    if (!data || !data.item) {
      const result = { connected: true, isPlaying: false };
      spotifyConfig.cachedTrack = result;
      spotifyConfig.lastFetched = Date.now();
      return result;
    }
    const artists = Array.isArray(data.item.artists) ? data.item.artists.map(a => a.name).join(', ') : '';
    const result = {
      connected: true,
      isPlaying: Boolean(data.is_playing),
      title: data.item.name || 'Unknown Track',
      artist: artists,
      album: data.item.album ? data.item.album.name : '',
      progressMs: data.progress_ms || 0,
      durationMs: data.item.duration_ms || 0
    };
    spotifyConfig.cachedTrack = result;
    spotifyConfig.lastFetched = Date.now();
    return result;
  } catch (err) {
    console.error('Spotify fetch error:', err.message);
    return spotifyConfig.cachedTrack || { connected: true, isPlaying: false };
  }
}

function buildBackgroundCss(bgState, baseBg, lineColor) {
  if (!bgState || bgState.mode === 'solid') return `background-color: ${baseBg};`;
  if (bgState.mode === 'image' && bgState.imageUrl) {
    const safeUrl = bgState.imageUrl.replace(/"/g, '%22').replace(/\n/g, '');
    return `background-color: ${baseBg}; background-image: url("${safeUrl}"); background-size: cover; background-position: center center; background-repeat: no-repeat;`;
  }
  if (bgState.mode === 'pattern') {
    const p = bgState.pattern || 'grid';
    if (p === 'dots') return `background-color: ${baseBg}; background-image: radial-gradient(${lineColor} 2px, transparent 2px); background-size: 22px 22px;`;
    if (p === 'stripes') return `background-color: ${baseBg}; background-image: repeating-linear-gradient(-45deg, ${baseBg}, ${baseBg} 12px, ${lineColor} 12px, ${lineColor} 14px);`;
    if (p === 'waves') return `background-color: ${baseBg}; background-image: radial-gradient(circle at 100% 50%, transparent 18px, ${lineColor} 19px, ${lineColor} 21px, transparent 22px), radial-gradient(circle at 0% 50%, transparent 18px, ${lineColor} 19px, ${lineColor} 21px, transparent 22px); background-size: 44px 44px;`;
    return `background-color: ${baseBg}; background-image: linear-gradient(to right, ${lineColor} 1px, transparent 1px), linear-gradient(to bottom, ${lineColor} 1px, transparent 1px); background-size: 28px 28px;`;
  }
  return `background-color: ${baseBg};`;
}

app.get('/', async (req, res) => {
  const isDark = boardState.invert;
  const bg = isDark ? '#000000' : '#ffffff';
  const fg = isDark ? '#ffffff' : '#000000';
  const border = isDark ? '#ffffff' : '#000000';
  const mutedBg = isDark ? '#1a1a1a' : '#eeeeee';
  const patternLine = isDark ? '#333333' : '#cccccc';
  const cardBg = (boardState.background && boardState.background.cardOpacity === 'translucent')
    ? (isDark ? 'rgba(0,0,0,0.82)' : 'rgba(255,255,255,0.86)')
    : bg;
  const bodyBgCss = buildBackgroundCss(boardState.background, bg, patternLine);

  const hasSpotifyBlock = boardState.blocks.some(b => b.type === 'spotify');
  const spotifyData = hasSpotifyBlock ? await getCurrentlyPlaying() : null;

  const nowStr = new Date().toLocaleTimeString('en-US', {
    hour: '2-digit', minute: '2-digit', timeZone: 'America/Denver'
  });
  const dateStr = new Date().toLocaleDateString('en-US', {
    weekday: 'long', month: 'short', day: 'numeric', timeZone: 'America/Denver'
  });

  const renderedBlocks = boardState.blocks.map(block => {
    if (block.type === 'header') {
      return `<div class="block header-block"><div class="header-title">${escapeHtml(block.title)}</div>${block.subtitle ? `<div class="header-sub">${escapeHtml(block.subtitle)}</div>` : ''}</div>`;
    }
    if (block.type === 'message') {
      return `<div class="block">${block.heading ? `<div class="label">${escapeHtml(block.heading)}</div>` : ''}<div class="big-text">${escapeHtml(block.body).replace(/\n/g, '<br>')}</div></div>`;
    }
    if (block.type === 'checklist') {
      const items = (block.items || []).map(item => `<div class="todo-item"><span class="checkbox">${item.done ? '&#9745;' : '&#9744;'}</span><span class="${item.done ? 'done-text' : ''}">${escapeHtml(item.text)}</span></div>`).join('');
      return `<div class="block left-align">${block.heading ? `<div class="label">${escapeHtml(block.heading)}</div>` : ''}${items || '<div class="sub-text">No items yet</div>'}</div>`;
    }
    if (block.type === 'clock') {
      return `<div class="block"><div class="clock-time">${nowStr}</div><div class="sub-text">${dateStr}</div></div>`;
    }
    if (block.type === 'spotify') {
      if (!spotifyData || !spotifyData.connected) {
        return `<div class="block"><div class="label">SPOTIFY</div><div class="sub-text">Not connected yet. Open /admin on PC to link Spotify.</div></div>`;
      }
      if (!spotifyData.isPlaying && !spotifyData.title) {
        return `<div class="block"><div class="label">SPOTIFY</div><div class="sub-text">Nothing playing right now</div></div>`;
      }
      const pct = spotifyData.durationMs > 0 ? Math.min(100, Math.round((spotifyData.progressMs / spotifyData.durationMs) * 100)) : 0;
      const barHtml = block.showProgress ? `<div class="progress-wrap"><div class="progress-fill" style="width: ${pct}%;"></div></div><div class="time-row">${formatMs(spotifyData.progressMs)} / ${formatMs(spotifyData.durationMs)}</div>` : '';
      return `<div class="block"><div class="label">${spotifyData.isPlaying ? '&#9835; NOW PLAYING ON SPOTIFY' : '&#10074;&#10074; PAUSED ON SPOTIFY'}</div><div class="track-title">${escapeHtml(spotifyData.title)}</div><div class="track-artist">${escapeHtml(spotifyData.artist)}</div>${spotifyData.album ? `<div class="track-album">${escapeHtml(spotifyData.album)}</div>` : ''}${barHtml}</div>`;
    }
    return '';
  }).join('');

  res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Kindle Standby Board</title>
  <style>
    * { box-sizing: border-box; }
    html, body { min-height: 100%; margin: 0; padding: 0; }
    body { ${bodyBgCss} color: ${fg}; font-family: Helvetica, Arial, sans-serif; text-align: center; padding: 18px 22px 24px 22px; }
    .top-pull-zone { width: 100%; text-align: center; margin-bottom: 10px; }
    .top-pull-tab { display: inline-block; background-color: ${cardBg}; color: ${fg}; border: 2px solid ${border}; border-top: none; padding: 4px 22px 6px 22px; font-size: 13px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; cursor: pointer; }
    #topDrawer { display: none; background-color: ${bg}; color: ${fg}; border: 4px solid ${border}; padding: 18px; margin-bottom: 18px; text-align: left; }
    .drawer-header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid ${border}; padding-bottom: 10px; margin-bottom: 14px; }
    .drawer-title { font-size: 18px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; }
    .k-btn { background-color: ${bg}; color: ${fg}; border: 2px solid ${border}; padding: 8px 14px; font-size: 15px; font-weight: bold; cursor: pointer; margin: 3px 2px; }
    .k-btn-solid { background-color: ${fg}; color: ${bg}; border: 2px solid ${border}; padding: 8px 14px; font-size: 15px; font-weight: bold; cursor: pointer; margin: 3px 2px; }
    .tool-box { border: 2px solid ${border}; padding: 14px; margin-bottom: 12px; text-align: center; }
    .tool-label { font-size: 14px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; margin-bottom: 8px; }
    .big-counter { font-size: 46px; font-weight: bold; letter-spacing: 2px; margin: 8px 0; }
    .alarm-row { font-size: 26px; font-weight: bold; margin: 8px 0; }
    #alertOverlay { display: none; background-color: ${fg}; color: ${bg}; border: 6px solid ${border}; padding: 28px 18px; margin-bottom: 18px; text-align: center; }
    #alertTitle { font-size: 38px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; margin-bottom: 10px; }
    #alertSub { font-size: 20px; margin-bottom: 16px; }
    .block { background-color: ${cardBg}; border: 3px solid ${border}; padding: 22px 18px; margin-bottom: 18px; }
    .header-block { background-color: ${mutedBg}; }
    .header-title { font-size: 32px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; }
    .header-sub { font-size: 18px; margin-top: 6px; }
    .label { font-size: 15px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; border-bottom: 2px solid ${border}; padding-bottom: 8px; margin-bottom: 14px; }
    .big-text { font-family: Georgia, serif; font-size: 38px; font-weight: bold; line-height: 1.25; word-wrap: break-word; }
    .sub-text { font-size: 20px; margin-top: 6px; }
    .clock-time { font-size: 56px; font-weight: bold; letter-spacing: 1px; }
    .track-title { font-family: Georgia, serif; font-size: 34px; font-weight: bold; margin: 8px 0 6px 0; }
    .track-artist { font-size: 22px; font-weight: bold; }
    .track-album { font-size: 17px; margin-top: 4px; }
    .progress-wrap { border: 2px solid ${border}; height: 14px; margin: 16px auto 6px auto; width: 85%; text-align: left; }
    .progress-fill { background-color: ${fg}; height: 100%; }
    .time-row { font-size: 14px; font-weight: bold; }
    .left-align { text-align: left; }
    .todo-item { font-size: 24px; margin: 10px 0; }
    .checkbox { font-size: 26px; margin-right: 10px; }
    .done-text { text-decoration: line-through; }
    .footer { display: inline-block; background-color: ${cardBg}; border: 1px solid ${border}; padding: 4px 12px; font-size: 13px; margin-top: 6px; }
  </style>
</head>
<body>
  <div class="top-pull-zone">
    <button type="button" class="top-pull-tab" id="menuToggleBtn" onclick="toggleTopDrawer()">&#9776; TOOLS</button>
  </div>
  <div id="alertOverlay">
    <div id="alertTitle">TIME IS UP!</div>
    <div id="alertSub">Tap below to dismiss</div>
    <button type="button" class="k-btn" onclick="dismissAlert()">DISMISS ALERT</button>
  </div>
  <div id="topDrawer">
    <div class="drawer-header">
      <span class="drawer-title">Timer &amp; Alarm</span>
      <button type="button" class="k-btn" onclick="toggleTopDrawer()">CLOSE &#10005;</button>
    </div>
    <div class="tool-box">
      <div class="tool-label">Countdown Timer</div>
      <div class="big-counter" id="timerDisplay">00:00</div>
      <div>
        <button type="button" class="k-btn" onclick="addTimerSec(60)">+1m</button>
        <button type="button" class="k-btn" onclick="addTimerSec(300)">+5m</button>
        <button type="button" class="k-btn" onclick="addTimerSec(600)">+10m</button>
        <button type="button" class="k-btn" onclick="addTimerSec(1500)">+25m</button>
      </div>
      <div style="margin-top:8px;">
        <button type="button" class="k-btn-solid" id="timerStartBtn" onclick="toggleTimer()">START</button>
        <button type="button" class="k-btn" onclick="resetTimer()">RESET</button>
      </div>
    </div>
    <div class="tool-box" style="margin-bottom:0;">
      <div class="tool-label">Standby Alarm</div>
      <div class="alarm-row"><span id="alarmTimeText">07:00 AM</span> &nbsp;&bull;&nbsp; <span id="alarmStatusText">OFF</span></div>
      <div>
        <button type="button" class="k-btn" onclick="adjustAlarm(-60)">-1 Hr</button>
        <button type="button" class="k-btn" onclick="adjustAlarm(60)">+1 Hr</button>
        <button type="button" class="k-btn" onclick="adjustAlarm(-5)">-5 Min</button>
        <button type="button" class="k-btn" onclick="adjustAlarm(5)">+5 Min</button>
      </div>
      <div style="margin-top:8px;">
        <button type="button" class="k-btn-solid" id="alarmToggleBtn" onclick="toggleAlarm()">TURN ALARM ON</button>
      </div>
    </div>
  </div>
  ${renderedBlocks || '<div class="block"><div class="big-text">No widgets added yet. Open /admin on your PC!</div></div>'}
  <div><div class="footer">Synced ${nowStr} &bull; Auto-refresh: ${boardState.refreshSec}s</div></div>
  <script>
    var REFRESH_MS = ${boardState.refreshSec * 1000};
    var drawerOpen = false;
    function getStore(k, f) { try { var v = localStorage.getItem(k); return v !== null ? v : f; } catch (e) { return f; } }
    function setStore(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) {} }
    function toggleTopDrawer() { drawerOpen = !drawerOpen; document.getElementById('topDrawer').style.display = drawerOpen ? 'block' : 'none'; updateTabLabel(); }
    var timerEnd = parseInt(getStore('k_timerEnd', '0'), 10) || 0;
    var timerRem = parseInt(getStore('k_timerRem', '0'), 10) || 0;
    function addTimerSec(sec) { if (timerEnd > 0) { timerEnd += sec * 1000; setStore('k_timerEnd', timerEnd); } else { timerRem += sec; setStore('k_timerRem', timerRem); } renderClockTools(); }
    function toggleTimer() { if (timerEnd > 0) { var left = Math.max(0, Math.ceil((timerEnd - Date.now()) / 1000)); timerEnd = 0; timerRem = left; setStore('k_timerEnd', 0); setStore('k_timerRem', timerRem); } else if (timerRem > 0) { timerEnd = Date.now() + (timerRem * 1000); setStore('k_timerEnd', timerEnd); } renderClockTools(); }
    function resetTimer() { timerEnd = 0; timerRem = 0; setStore('k_timerEnd', 0); setStore('k_timerRem', 0); renderClockTools(); }
    var alarmMins = parseInt(getStore('k_alarmMins', '420'), 10); if (isNaN(alarmMins)) alarmMins = 420;
    var alarmOn = getStore('k_alarmOn', '0') === '1';
    var lastFiredMin = getStore('k_lastFired', '');
    function adjustAlarm(d) { alarmMins = (alarmMins + d + 1440) % 1440; setStore('k_alarmMins', alarmMins); renderClockTools(); }
    function toggleAlarm() { alarmOn = !alarmOn; setStore('k_alarmOn', alarmOn ? '1' : '0'); renderClockTools(); }
    function formatAlarmStr(mins) { var h24 = Math.floor(mins / 60), m = mins % 60, ampm = h24 >= 12 ? 'PM' : 'AM', h12 = h24 % 12; if (h12 === 0) h12 = 12; return (h12 < 10 ? '0' : '') + h12 + ':' + (m < 10 ? '0' : '') + m + ' ' + ampm; }
    function formatSec(s) { var m = Math.floor(s / 60), r = s % 60; return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r; }
    function triggerAlert(t, s) { document.getElementById('alertTitle').innerHTML = t; document.getElementById('alertSub').innerHTML = s; document.getElementById('alertOverlay').style.display = 'block'; }
    function dismissAlert() { document.getElementById('alertOverlay').style.display = 'none'; }
    function updateTabLabel() { var tab = document.getElementById('menuToggleBtn'), parts = ['&#9776; TOOLS']; if (timerEnd > 0) parts.push('TIMER ' + formatSec(Math.max(0, Math.ceil((timerEnd - Date.now()) / 1000)))); if (alarmOn) parts.push('ALARM ' + formatAlarmStr(alarmMins)); tab.innerHTML = parts.join(' &bull; '); }
    function renderClockTools() {
      var displaySec = timerRem;
      if (timerEnd > 0) { displaySec = Math.max(0, Math.ceil((timerEnd - Date.now()) / 1000)); if (displaySec === 0) { timerEnd = 0; timerRem = 0; setStore('k_timerEnd', 0); setStore('k_timerRem', 0); triggerAlert('TIMER FINISHED!', 'Your countdown timer reached 00:00.'); } }
      document.getElementById('timerDisplay').innerHTML = formatSec(displaySec);
      document.getElementById('timerStartBtn').innerHTML = timerEnd > 0 ? 'PAUSE' : 'START';
      var aStr = formatAlarmStr(alarmMins);
      document.getElementById('alarmTimeText').innerHTML = aStr;
      document.getElementById('alarmStatusText').innerHTML = alarmOn ? 'ON' : 'OFF';
      document.getElementById('alarmToggleBtn').innerHTML = alarmOn ? 'TURN ALARM OFF' : 'TURN ALARM ON';
      if (alarmOn) { var now = new Date(), curMins = now.getHours() * 60 + now.getMinutes(), stamp = now.toDateString() + '_' + curMins; if (curMins === alarmMins && lastFiredMin !== stamp) { lastFiredMin = stamp; setStore('k_lastFired', stamp); triggerAlert('ALARM: ' + aStr, 'Wake up / Scheduled reminder'); } }
      updateTabLabel();
    }
    renderClockTools();
    setInterval(renderClockTools, 1000);
    setInterval(function() { if (!drawerOpen) window.location.reload(); }, REFRESH_MS);
  </script>
</body>
</html>`);
});

app.get('/spotify/login', (req, res) => {
  if (!spotifyConfig.clientId) return res.status(400).send('Enter your Spotify Client ID and Secret in /admin first.');
  const redirectUri = `${getBaseUrl(req)}/spotify/callback`;
  const scope = 'user-read-currently-playing user-read-playback-state';
  res.redirect('https://accounts.spotify.com/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: spotifyConfig.clientId, scope, redirect_uri: redirectUri
  }).toString());
});

app.get('/spotify/callback', async (req, res) => {
  const { code, error } = req.query;
  if (error || !code) return res.status(400).send(`Spotify login failed: ${escapeHtml(error || 'No code returned')}`);
  const redirectUri = `${getBaseUrl(req)}/spotify/callback`;
  const basicAuth = Buffer.from(`${spotifyConfig.clientId}:${spotifyConfig.clientSecret}`).toString('base64');
  try {
    const resp = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Authorization': `Basic ${basicAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code), redirect_uri: redirectUri }).toString()
    });
    const data = await resp.json();
    if (!resp.ok) return res.status(400).send(`Spotify token error: ${escapeHtml(JSON.stringify(data))}`);
    spotifyConfig.accessToken = data.access_token;
    spotifyConfig.refreshToken = data.refresh_token;
    spotifyConfig.expiresAt = Date.now() + (data.expires_in - 60) * 1000;
    spotifyConfig.lastFetched = 0;
    res.redirect('/admin?spotify=connected');
  } catch (err) {
    res.status(500).send(`Server error: ${escapeHtml(err.message)}`);
  }
});

app.post('/spotify/config', (req, res) => {
  if (req.body.clientId !== undefined) spotifyConfig.clientId = req.body.clientId.trim();
  if (req.body.clientSecret !== undefined && req.body.clientSecret.trim() !== '') spotifyConfig.clientSecret = req.body.clientSecret.trim();
  res.json({ success: true });
});

app.post('/spotify/disconnect', (req, res) => {
  spotifyConfig.accessToken = '';
  spotifyConfig.refreshToken = '';
  spotifyConfig.cachedTrack = null;
  res.json({ success: true });
});

app.get('/admin', (req, res) => {
  const callbackUrl = `${getBaseUrl(req)}/spotify/callback`;
  const isSpotifyConnected = Boolean(spotifyConfig.refreshToken);
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Kindle Board Studio</title>
  <style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { background: #0b1120; color: #f8fafc; margin: 0; padding: 28px 16px 70px 16px; display: flex; justify-content: center; }
    .container { width: 100%; max-width: 720px; }
    .card { background: #162032; border: 1px solid #293548; border-radius: 14px; padding: 22px; margin-bottom: 20px; }
    h1 { margin: 0 0 4px 0; font-size: 24px; }
    h2 { margin: 0 0 14px 0; font-size: 17px; color: #e2e8f0; }
    p.sub { margin: 0 0 16px 0; color: #94a3b8; font-size: 14px; }
    label { display: block; font-size: 12px; font-weight: 600; color: #94a3b8; margin-bottom: 5px; text-transform: uppercase; letter-spacing: 0.5px; }
    input[type="text"], input[type="password"], input[type="number"], select, textarea { width: 100%; background: #0b1120; border: 1px solid #334155; color: #fff; padding: 10px 12px; border-radius: 8px; font-size: 14px; margin-bottom: 12px; }
    textarea { resize: vertical; min-height: 75px; }
    .btn { background: #3b82f6; color: #fff; border: none; padding: 10px 16px; border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
    .btn:hover { background: #2563eb; }
    .btn-green { background: #1db954; color: #000; }
    .btn-green:hover { background: #1ed760; }
    .btn-secondary { background: #334155; color: #f8fafc; }
    .btn-secondary:hover { background: #475569; }
    .btn-danger { background: #ef4444; color: #fff; padding: 6px 10px; font-size: 12px; }
    .btn-danger:hover { background: #dc2626; }
    .btn-small { padding: 6px 10px; font-size: 12px; }
    .add-bar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 18px; }
    .widget-item { background: #0f172a; border: 1px solid #334155; border-radius: 10px; padding: 16px; margin-bottom: 14px; }
    .widget-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid #1e293b; }
    .badge { background: #1e293b; color: #38bdf8; padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 700; text-transform: uppercase; }
    .widget-actions { display: flex; gap: 6px; }
    .todo-row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
    .todo-row input[type="text"] { margin-bottom: 0; }
    .code-box { background: #0b1120; border: 1px dashed #475569; padding: 10px 12px; border-radius: 8px; font-family: monospace; font-size: 13px; color: #38bdf8; word-break: break-all; margin-bottom: 14px; }
    .status-pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; margin-left: 8px; }
    .pill-ok { background: rgba(34,197,94,0.2); color: #4ade80; }
    .pill-no { background: rgba(248,113,113,0.2); color: #f87171; }
    .save-bar { position: sticky; bottom: 16px; background: #1e293b; border: 1px solid #3b82f6; padding: 14px 20px; border-radius: 12px; display: flex; justify-content: space-between; align-items: center; box-shadow: 0 10px 30px rgba(0,0,0,0.6); }
    #toast { color: #4ade80; font-size: 14px; font-weight: 600; }
    .preview-thumb { max-width: 100%; max-height: 150px; border-radius: 8px; border: 1px solid #334155; margin-bottom: 12px; display: none; }
  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      <h1>Kindle Board Studio</h1>
      <p class="sub">Customize your Kindle standby widgets, background wallpaper, and hidden top-bar tools.</p>
      <label>Add a Block to Your Kindle Screen</label>
      <div class="add-bar">
        <button type="button" class="btn btn-secondary" onclick="addBlock('header')">+ Title Banner</button>
        <button type="button" class="btn btn-secondary" onclick="addBlock('message')">+ Custom Text / Note</button>
        <button type="button" class="btn btn-secondary" onclick="addBlock('spotify')">+ Spotify Now Playing</button>
        <button type="button" class="btn btn-secondary" onclick="addBlock('checklist')">+ To-Do / Checklist</button>
        <button type="button" class="btn btn-secondary" onclick="addBlock('clock')">+ Clock &amp; Date</button>
      </div>
      <div id="blocksContainer"></div>
    </div>

    <div class="card">
      <h2>Standby Screen Background</h2>
      <p class="sub">Pick a solid E-Ink tone, geometric pattern, or upload a custom wallpaper image.</p>
      <label>Background Style</label>
      <select id="bgMode" onchange="toggleBgFields()">
        <option value="solid" ${boardState.background.mode === 'solid' ? 'selected' : ''}>Solid Clean Background</option>
        <option value="pattern" ${boardState.background.mode === 'pattern' ? 'selected' : ''}>E-Ink Pattern</option>
        <option value="image" ${boardState.background.mode === 'image' ? 'selected' : ''}>Custom Image / Wallpaper</option>
      </select>
      <div id="patternSection" style="display:none;">
        <label>Choose Pattern</label>
        <select id="bgPattern">
          <option value="grid" ${boardState.background.pattern === 'grid' ? 'selected' : ''}>Graph Grid</option>
          <option value="dots" ${boardState.background.pattern === 'dots' ? 'selected' : ''}>Polka Dots</option>
          <option value="stripes" ${boardState.background.pattern === 'stripes' ? 'selected' : ''}>Diagonal Stripes</option>
          <option value="waves" ${boardState.background.pattern === 'waves' ? 'selected' : ''}>Geometric Waves</option>
        </select>
      </div>
      <div id="imageSection" style="display:none;">
        <label>Upload Wallpaper Image from PC (Auto-converted to Grayscale for E-Ink)</label>
        <input type="file" id="bgFileInput" accept="image/*" style="margin-bottom:10px; color:#cbd5e1;" onchange="handleImageUpload(event)">
        <label>Or Paste Image URL</label>
        <input type="text" id="bgImageUrl" value="${escapeHtml(boardState.background.imageUrl)}" placeholder="https://example.com/wallpaper.jpg" oninput="updateImgPreview()">
        <img id="bgPreview" class="preview-thumb" alt="Wallpaper preview">
      </div>
      <label>Widget Card Background</label>
      <select id="cardOpacity">
        <option value="solid" ${boardState.background.cardOpacity === 'solid' ? 'selected' : ''}>Solid Cards (Maximum readability over patterns/images)</option>
        <option value="translucent" ${boardState.background.cardOpacity === 'translucent' ? 'selected' : ''}>Semi-Transparent Cards (Lets wallpaper show through)</option>
      </select>
    </div>

    <div class="card">
      <h2>Spotify Connection <span class="status-pill ${isSpotifyConnected ? 'pill-ok' : 'pill-no'}">${isSpotifyConnected ? 'Connected' : 'Not Connected'}</span></h2>
      <p class="sub">In the Spotify Developer Dashboard, add this exact <strong>Redirect URI</strong> to your app settings:</p>
      <div class="code-box">${escapeHtml(callbackUrl)}</div>
      <label>Spotify Client ID</label>
      <input type="text" id="spClientId" value="${escapeHtml(spotifyConfig.clientId)}" placeholder="Paste Client ID">
      <label>Spotify Client Secret</label>
      <input type="password" id="spClientSecret" placeholder="${spotifyConfig.clientSecret ? '•••••••••••••••• (Saved)' : 'Paste Client Secret'}">
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <button type="button" class="btn btn-secondary" onclick="saveSpotifyCreds()">Save Keys</button>
        <button type="button" class="btn btn-green" onclick="connectSpotify()">${isSpotifyConnected ? 'Reconnect Spotify' : 'Connect Spotify Account'}</button>
        ${isSpotifyConnected ? `<button type="button" class="btn btn-danger" onclick="disconnectSpotify()">Disconnect</button>` : ''}
      </div>
    </div>

    <div class="card">
      <h2>Display Settings</h2>
      <div style="display:flex; gap:20px; flex-wrap:wrap; align-items:center;">
        <div style="flex:1; min-width:180px;">
          <label>Auto-Refresh Rate (Seconds)</label>
          <input type="number" id="refreshSec" min="5" max="300" value="${boardState.refreshSec}">
        </div>
        <div style="flex:1; min-width:180px; padding-top:10px;">
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:14px; color:#fff; text-transform:none;">
            <input type="checkbox" id="invert" ${boardState.invert ? 'checked' : ''} style="width:18px;height:18px;">
            Dark Mode (White text on black)
          </label>
        </div>
      </div>
    </div>

    <div class="save-bar">
      <span id="toast">Ready</span>
      <button type="button" class="btn" onclick="saveBoard()">Push Changes to Kindle</button>
    </div>
  </div>

  <script>
    let blocks = ${JSON.stringify(boardState.blocks)};
    function toggleBgFields() {
      const mode = document.getElementById('bgMode').value;
      document.getElementById('patternSection').style.display = mode === 'pattern' ? 'block' : 'none';
      document.getElementById('imageSection').style.display = mode === 'image' ? 'block' : 'none';
      updateImgPreview();
    }
    function updateImgPreview() {
      const url = document.getElementById('bgImageUrl').value.trim();
      const img = document.getElementById('bgPreview');
      if (url && document.getElementById('bgMode').value === 'image') { img.src = url; img.style.display = 'block'; }
      else { img.style.display = 'none'; }
    }
    function handleImageUpload(e) {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function(ev) {
        const img = new Image();
        img.onload = function() {
          const maxW = 1072, scale = Math.min(1, maxW / img.width);
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext('2d');
          ctx.filter = 'grayscale(100%) contrast(115%)';
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          document.getElementById('bgImageUrl').value = canvas.toDataURL('image/jpeg', 0.8);
          updateImgPreview();
          document.getElementById('toast').textContent = 'Wallpaper ready — click Push Changes!';
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    }
    function renderBlocks() {
      const container = document.getElementById('blocksContainer');
      if (blocks.length === 0) { container.innerHTML = '<p class="sub">No blocks on screen. Click a "+ ..." button above to add one.</p>'; return; }
      container.innerHTML = blocks.map((b, idx) => {
        let fields = '';
        if (b.type === 'header') fields = `<label>Banner Title</label><input type="text" value="${esc(b.title)}" oninput="blocks[${idx}].title = this.value"><label>Subtitle (Optional)</label><input type="text" value="${esc(b.subtitle)}" oninput="blocks[${idx}].subtitle = this.value">`;
        else if (b.type === 'message') fields = `<label>Section Heading (Optional)</label><input type="text" value="${esc(b.heading)}" oninput="blocks[${idx}].heading = this.value"><label>Main Message</label><textarea oninput="blocks[${idx}].body = this.value">${esc(b.body)}</textarea>`;
        else if (b.type === 'spotify') fields = `<p class="sub" style="margin-bottom:10px;">Automatically displays your currently playing song, artist, and album from Spotify.</p><label style="display:flex; align-items:center; gap:8px; cursor:pointer; color:#fff; text-transform:none;"><input type="checkbox" ${b.showProgress ? 'checked' : ''} onchange="blocks[${idx}].showProgress = this.checked">Show song progress bar &amp; timestamps</label>`;
        else if (b.type === 'clock') fields = `<p class="sub" style="margin:0;">Displays the current time and date in Mountain Time.</p>`;
        else if (b.type === 'checklist') {
          const rows = (b.items || []).map((item, iIdx) => `<div class="todo-row"><input type="checkbox" ${item.done ? 'checked' : ''} onchange="blocks[${idx}].items[${iIdx}].done = this.checked" style="width:18px;height:18px;"><input type="text" value="${esc(item.text)}" oninput="blocks[${idx}].items[${iIdx}].text = this.value"><button type="button" class="btn btn-danger" onclick="removeTodo(${idx}, ${iIdx})">X</button></div>`).join('');
          fields = `<label>Checklist Heading</label><input type="text" value="${esc(b.heading)}" oninput="blocks[${idx}].heading = this.value"><label>Items</label>${rows}<button type="button" class="btn btn-secondary btn-small" onclick="addTodo(${idx})">+ Add Item</button>`;
        }
        return `<div class="widget-item"><div class="widget-header"><span class="badge">${b.type}</span><div class="widget-actions"><button type="button" class="btn btn-secondary btn-small" onclick="moveBlock(${idx}, -1)" ${idx === 0 ? 'disabled' : ''}>&uarr;</button><button type="button" class="btn btn-secondary btn-small" onclick="moveBlock(${idx}, 1)" ${idx === blocks.length - 1 ? 'disabled' : ''}>&darr;</button><button type="button" class="btn btn-danger" onclick="removeBlock(${idx})">Remove</button></div></div>${fields}</div>`;
      }).join('');
    }
    function esc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
    function addBlock(type) {
      const id = 'b_' + Date.now();
      if (type === 'header') blocks.push({ id, type, title: 'NEW BANNER', subtitle: '' });
      if (type === 'message') blocks.push({ id, type, heading: 'NOTE', body: 'Type your text here...' });
      if (type === 'spotify') blocks.push({ id, type, showProgress: true });
      if (type === 'clock') blocks.push({ id, type });
      if (type === 'checklist') blocks.push({ id, type, heading: 'TO-DO LIST', items: [{ text: 'First task', done: false }] });
      renderBlocks();
    }
    function removeBlock(idx) { blocks.splice(idx, 1); renderBlocks(); }
    function moveBlock(idx, dir) { const t = idx + dir; if (t < 0 || t >= blocks.length) return; const tmp = blocks[idx]; blocks[idx] = blocks[t]; blocks[t] = tmp; renderBlocks(); }
    function addTodo(bIdx) { blocks[bIdx].items.push({ text: '', done: false }); renderBlocks(); }
    function removeTodo(bIdx, iIdx) { blocks[bIdx].items.splice(iIdx, 1); renderBlocks(); }
    async function saveBoard() {
      const payload = {
        blocks,
        refreshSec: parseInt(document.getElementById('refreshSec').value, 10) || 15,
        invert: document.getElementById('invert').checked,
        background: {
          mode: document.getElementById('bgMode').value,
          pattern: document.getElementById('bgPattern').value,
          imageUrl: document.getElementById('bgImageUrl').value.trim(),
          cardOpacity: document.getElementById('cardOpacity').value
        }
      };
      const res = await fetch('/api/board', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (res.ok) { const toast = document.getElementById('toast'); toast.textContent = 'Saved! Kindle will update on next refresh.'; setTimeout(() => toast.textContent = 'Ready', 3500); }
    }
    async function saveSpotifyCreds() {
      await fetch('/spotify/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: document.getElementById('spClientId').value, clientSecret: document.getElementById('spClientSecret').value }) });
      document.getElementById('toast').textContent = 'Spotify keys saved!';
    }
    async function connectSpotify() { await saveSpotifyCreds(); window.location.href = '/spotify/login'; }
    async function disconnectSpotify() { await fetch('/spotify/disconnect', { method: 'POST' }); window.location.reload(); }
    renderBlocks();
    toggleBgFields();
  </script>
</body>
</html>`);
});

app.post('/api/board', (req, res) => {
  if (Array.isArray(req.body.blocks)) boardState.blocks = req.body.blocks;
  if (req.body.refreshSec !== undefined) boardState.refreshSec = Math.max(5, Number(req.body.refreshSec) || 15);
  if (req.body.invert !== undefined) boardState.invert = Boolean(req.body.invert);
  if (req.body.background && typeof req.body.background === 'object') {
    boardState.background = {
      mode: req.body.background.mode || 'solid',
      pattern: req.body.background.pattern || 'grid',
      imageUrl: req.body.background.imageUrl || '',
      cardOpacity: req.body.background.cardOpacity || 'solid'
    };
  }
  res.json({ success: true });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Kindle Display Server running on port ${PORT}`);
});
