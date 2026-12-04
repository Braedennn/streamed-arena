// Renderer-side desktop chrome for the existing TV player. The HLS player and
// feed recovery stay untouched; only the Windows shell's controls are replaced.
function installDesktopPlayer() {
  if (window.__arenaDesktopPlayer) return;
  window.__arenaDesktopPlayer = true;

  const style = document.createElement('style');
  style.id = 'arena-desktop-player-style';
  style.textContent = `
    .arena-desktop-video video::-webkit-media-controls { display: none !important; }
    .arena-desktop-video [data-tv-controls],
    .arena-desktop-video > div.pointer-events-none.absolute.inset-x-0.top-0,
    .arena-desktop-video .arena-tv-top { display: none !important; }
    .arena-desktop-video.arena-desktop-controls-hidden { cursor: none; }
    .arena-desktop-player-dock {
      position: absolute;
      left: 50%;
      bottom: 22px;
      z-index: 30;
      width: min(780px, calc(100% - 48px));
      box-sizing: border-box;
      padding: 16px 18px 14px;
      border: 1px solid rgba(255,255,255,.13);
      border-radius: 18px;
      background: linear-gradient(115deg, rgba(24,25,31,.92), rgba(8,9,12,.88));
      box-shadow: 0 22px 70px rgba(0,0,0,.48), inset 0 1px 0 rgba(255,255,255,.045);
      color: white;
      opacity: 0;
      pointer-events: none;
      transform: translate(-50%, 14px);
      transition: opacity .22s ease, transform .22s ease;
      backdrop-filter: blur(22px) saturate(125%);
      font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    }
    .arena-desktop-player-dock.arena-desktop-player-visible {
      opacity: 1;
      pointer-events: auto;
      transform: translate(-50%, 0);
    }
    .arena-desktop-player-heading {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 20px;
      padding: 0 2px 13px;
    }
    .arena-desktop-player-copy {
      min-width: 0;
      padding-left: 12px;
      border-left: 2px solid #e62b3b;
    }
    .arena-desktop-player-kicker {
      margin-bottom: 5px;
      color: rgba(255,255,255,.4);
      font-size: 9px;
      font-weight: 700;
      letter-spacing: .19em;
      text-transform: uppercase;
    }
    .arena-desktop-player-title {
      overflow: hidden;
      color: rgba(255,255,255,.94);
      font-size: 15px;
      font-weight: 650;
      letter-spacing: -.015em;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .arena-desktop-player-live {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      flex-shrink: 0;
      padding-top: 4px;
      color: rgba(255,255,255,.68);
      font-size: 9px;
      font-weight: 750;
      letter-spacing: .17em;
    }
    .arena-desktop-player-live::before {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #ef4352;
      box-shadow: 0 0 14px rgba(239,67,82,.7);
      content: '';
    }
    .arena-desktop-player-row { display: flex; align-items: center; gap: 8px; }
    .arena-desktop-player-row button {
      display: inline-grid;
      place-items: center;
      width: 38px;
      height: 38px;
      flex-shrink: 0;
      padding: 0;
      border: 1px solid transparent;
      border-radius: 10px;
      outline: none;
      background: transparent;
      color: rgba(255,255,255,.66);
      cursor: pointer;
      transition: color .16s ease, background .16s ease, border-color .16s ease;
    }
    .arena-desktop-player-row button:hover {
      border-color: rgba(255,255,255,.09);
      background: rgba(255,255,255,.07);
      color: white;
    }
    .arena-desktop-player-row button:focus-visible {
      border-color: rgba(239,67,82,.8);
      box-shadow: 0 0 0 2px rgba(239,67,82,.2);
      color: white;
    }
    .arena-desktop-player-row button svg { width: 17px; height: 17px; }
    .arena-desktop-player-row .arena-desktop-player-play {
      width: 42px;
      height: 42px;
      margin-right: 3px;
      border-radius: 50%;
      background: #e62b3b;
      color: white;
      box-shadow: 0 7px 22px rgba(230,43,59,.25);
    }
    .arena-desktop-player-row .arena-desktop-player-play:hover { background: #f03a49; }
    .arena-desktop-player-volume {
      width: 76px;
      height: 3px;
      margin: 0 8px 0 2px;
      border-radius: 99px;
      outline: none;
      accent-color: #e62b3b;
      cursor: pointer;
    }
    .arena-desktop-player-spacer { flex: 1; }
    .arena-desktop-player-row .arena-desktop-player-back {
      width: auto;
      padding: 0 12px;
      color: rgba(255,255,255,.5);
      font-size: 10px;
      font-weight: 650;
      letter-spacing: .08em;
      text-transform: uppercase;
    }
    @media (max-width: 760px) {
      .arena-desktop-player-dock { width: calc(100% - 28px); bottom: 14px; }
      .arena-desktop-player-volume { width: 52px; }
      .arena-desktop-player-row .arena-desktop-player-back { padding: 0 7px; font-size: 9px; }
    }
  `;
  document.head.appendChild(style);

  const icons = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.4v13.2c0 .8.9 1.3 1.6.8l10-6.6c.6-.4.6-1.3 0-1.7l-10-6.6C8.9 4.1 8 4.6 8 5.4Z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h3v14H7zm7 0h3v14h-3z"/></svg>',
    volume: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15 9a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12"/></svg>',
    muted: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m16 9 5 6m0-6-5 6"/></svg>',
    fullscreen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/></svg>',
  };

  let currentVideo = null;
  let currentParent = null;
  let currentTop = null;
  let currentDock = null;
  let currentTitle = null;
  let currentPlay = null;
  let currentMute = null;
  let currentVolume = null;
  let idleTimer = null;
  let cleanupTasks = [];

  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    cleanupTasks.push(() => target.removeEventListener(type, handler, options));
  };

  const clear = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
    for (const cleanup of cleanupTasks) cleanup();
    cleanupTasks = [];
    if (currentVideo) currentVideo.controls = false;
    currentParent?.classList.remove('arena-desktop-video', 'arena-desktop-controls-hidden');
    currentTop?.classList.remove('arena-tv-top');
    currentDock?.remove();
    currentVideo = null;
    currentParent = null;
    currentTop = null;
    currentDock = null;
    currentTitle = null;
    currentPlay = null;
    currentMute = null;
    currentVolume = null;
  };

  const setVisible = (visible) => {
    if (!currentDock || !currentParent) return;
    currentDock.classList.toggle('arena-desktop-player-visible', visible);
    currentDock.setAttribute('aria-hidden', visible ? 'false' : 'true');
    currentParent.classList.toggle('arena-desktop-controls-hidden', !visible && !currentVideo?.paused);
    if (!visible && currentDock.contains(document.activeElement)) {
      document.activeElement.blur();
      currentVideo?.focus({ preventScroll: true });
    }
  };

  const armIdle = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
    if (!currentVideo || currentVideo.paused) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      setVisible(false);
    }, 4000);
  };

  const wake = () => {
    setVisible(true);
    armIdle();
  };

  const updatePlayback = () => {
    if (!currentVideo || !currentPlay) return;
    const paused = currentVideo.paused;
    currentPlay.innerHTML = paused ? icons.play : icons.pause;
    currentPlay.setAttribute('aria-label', paused ? 'Play' : 'Pause');
    if (paused) {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = null;
      setVisible(true);
    } else {
      armIdle();
    }
  };

  const updateVolume = () => {
    if (!currentVideo || !currentMute || !currentVolume) return;
    const muted = currentVideo.muted || currentVideo.volume === 0;
    currentMute.innerHTML = muted ? icons.muted : icons.volume;
    currentMute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
    currentVolume.value = String(muted ? 0 : currentVideo.volume);
  };

  const sync = () => {
    const video = location.pathname.startsWith('/tv/watch')
      ? document.querySelector('video')
      : null;
    if (video === currentVideo) {
      const title = video?.getAttribute('aria-label') || 'Live match';
      // MutationObserver also sees our own DOM writes. Assign only on a real
      // change so an unchanged title cannot keep scheduling sync forever.
      if (currentTitle && currentTitle.textContent !== title) currentTitle.textContent = title;
      if (currentDock && !currentDock.isConnected) currentParent?.appendChild(currentDock);
      return;
    }
    clear();
    if (!(video instanceof HTMLVideoElement) || !video.parentElement) return;

    currentVideo = video;
    currentParent = video.parentElement;
    currentParent.classList.add('arena-desktop-video');
    currentTop = currentParent.querySelector(':scope > div.pointer-events-none.absolute.inset-x-0.top-0');
    currentTop?.classList.add('arena-tv-top');

    video.controls = false;
    video.controlsList = 'nodownload';
    video.disableRemotePlayback = true;

    currentDock = document.createElement('section');
    currentDock.className = 'arena-desktop-player-dock';
    currentDock.setAttribute('aria-label', 'Player controls');
    currentDock.innerHTML = `
      <div class="arena-desktop-player-heading">
        <div class="arena-desktop-player-copy">
          <div class="arena-desktop-player-kicker">Live coverage</div>
          <div class="arena-desktop-player-title"></div>
        </div>
        <span class="arena-desktop-player-live">Live</span>
      </div>
      <div class="arena-desktop-player-row">
        <button type="button" class="arena-desktop-player-play" aria-label="Pause"></button>
        <button type="button" class="arena-desktop-player-mute" aria-label="Mute"></button>
        <input class="arena-desktop-player-volume" type="range" min="0" max="1" step="0.05" aria-label="Volume">
        <span class="arena-desktop-player-spacer"></span>
        <button type="button" class="arena-desktop-player-back">Back to browse</button>
        <button type="button" class="arena-desktop-player-fullscreen" aria-label="Fullscreen">${icons.fullscreen}</button>
      </div>`;
    currentTitle = currentDock.querySelector('.arena-desktop-player-title');
    currentTitle.textContent = video.getAttribute('aria-label') || 'Live match';
    currentPlay = currentDock.querySelector('.arena-desktop-player-play');
    currentMute = currentDock.querySelector('.arena-desktop-player-mute');
    currentVolume = currentDock.querySelector('.arena-desktop-player-volume');
    currentParent.appendChild(currentDock);

    listen(currentPlay, 'click', () => {
      // Route through TvPlayer's own toggle so its deliberate-pause state and
      // opening-buffer guard stay in sync with the desktop button.
      video.click();
      wake();
    });
    listen(currentMute, 'click', () => {
      video.muted = !video.muted;
      if (!video.muted && video.volume === 0) video.volume = 0.5;
      wake();
    });
    listen(currentVolume, 'input', () => {
      video.volume = Number(currentVolume.value);
      video.muted = video.volume === 0;
      wake();
    });
    listen(currentDock.querySelector('.arena-desktop-player-back'), 'click', () => location.assign('/tv'));
    listen(currentDock.querySelector('.arena-desktop-player-fullscreen'), 'click', () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void currentParent.requestFullscreen().catch(() => {});
      wake();
    });
    listen(video, 'play', updatePlayback);
    listen(video, 'playing', updatePlayback);
    listen(video, 'pause', updatePlayback);
    listen(video, 'volumechange', updateVolume);
    listen(currentParent, 'pointermove', wake);
    listen(currentParent, 'pointerdown', wake);
    listen(currentParent, 'wheel', wake, { passive: true });
    listen(currentParent, 'keydown', wake);
    listen(currentDock, 'focusin', wake);

    updatePlayback();
    updateVolume();
    wake();
  };

  const observer = new MutationObserver(sync);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  sync();
}

module.exports = { installDesktopPlayer };
