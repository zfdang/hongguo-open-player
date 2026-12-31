// SPDX-License-Identifier: GPL-3.0-only
const { createApp, ref, computed, onMounted, onUnmounted, nextTick, watch } = Vue;

// 自动识别 macOS / Windows / Linux 宿主平台并注入 root class
const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.userAgentData && navigator.userAgentData.platform === 'macOS');
const isDesktop = /Electron\//.test(navigator.userAgent);
document.documentElement.classList.add(isDesktop ? (isMac ? 'platform-mac' : /Windows/i.test(navigator.userAgent) ? 'platform-win' : 'platform-linux') : 'platform-browser');

const app = createApp({
  setup() {
    // 视图模式与导航状态
    const viewMode = ref('catalog'); // 'catalog' | 'theater'
    const currentTab = ref('hot-drama'); // 'hot-drama' | 'real-drama' | 'comic-drama' | 'ai-drama' | 'history' | 'favorites' | 'search'
    const searchKeyword = ref('');
    const searchHistory = ref([]);
    const showSearchHistory = ref(false);
    let searchHistoryRevision = 0;
    let searchHistoryQueue = Promise.resolve();
    const hotTags = ref(['离婚', '战神', '重生', '逆袭', '神医', '千金', '豪门', '甜宠']);

    // 目录与短剧列表
    const currentDramas = ref([]);
    const currentPage = ref(1);
    const loadingCatalog = ref(false);
    const catalogError = ref(null);
    const hasMore = ref(false);
    let catalogRequest = 0;
    let submittedKeyword = '';

    // 剧星榜（演员排行榜）状态
    const actors = ref([]);
    const actorPage = ref(1);
    const actorGender = ref('all'); // 'all' | 'male' | 'female'
    const actorHasMore = ref(false);
    const actorRankDate = ref('');
    const loadingActors = ref(false);
    const activeActor = ref(null);
    const activeActorDetail = ref(null);
    const actorWorks = ref([]);
    const actorWorksOffset = ref(0);
    const actorWorksTotal = ref(0);
    const actorWorksHasMore = ref(false);
    const loadingActorWorks = ref(false);
    const loadingMoreWorks = ref(false);
    const actorWorksError = ref('');
    let currentActorRequestId = 0;
    let actorRankingRequestId = 0;

    // 剧场模式与播放器
    const videoEl = ref(null);
    const activeSeries = ref(null);
    const activeEpisodes = ref([]);
    const activeEpisodeIndex = ref(1);
    const isFavorited = ref(false);
    const isPlaying = ref(false);
    const isBuffering = ref(false);
    const loadingSeries = ref(false);
    let lastRequestedDrama = null;
    const videoErrorMessage = ref('');
    const currentTime = ref(0);
    const duration = ref(0);
    const bufferedPercent = ref(0);
    const playbackRate = ref('1.0');
    const showSpeedMenu = ref(false);
    function selectSpeed(rate) {
      playbackRate.value = rate;
      savePreferences({ playbackRate: rate });
      showSpeedMenu.value = false;
      changeSpeed();
    }
    const volume = ref(1.0);
    const isMuted = ref(false);
    const videoResolution = ref({ width: 0, height: 0 });

    const resolutionText = computed(() => {
      const w = videoResolution.value.width;
      const h = videoResolution.value.height;
      if (!w || !h) return '';
      const minDim = Math.min(w, h);
      if (minDim >= 2160) return '4K';
      if (minDim >= 1440) return '2K';
      if (minDim >= 1080) return '1080p';
      if (minDim >= 720) return '720p';
      if (minDim >= 540) return '540p';
      if (minDim >= 480) return '480p';
      if (minDim >= 360) return '360p';
      return `${minDim}p`;
    });

    const resolutionTitle = computed(() => {
      const w = videoResolution.value.width;
      const h = videoResolution.value.height;
      if (!w || !h) return '分辨率加载中';
      return `当前视频分辨率：${w} × ${h} (${resolutionText.value})`;
    });
    const watchedMap = ref(new Map()); // seriesId -> Set(epIndexes)
    let progressTimer = null;
    let stallCheckTimer = null;
    let pendingResumeSec = 0;
    let progressReady = false;
    let lastNearEndPrefetch = 0;
    let prefetchedMediaVid = '';
    // 播放停滞自动重试：记录最后一次播放进度推进的时刻与已重试次数。
    const STALL_TIMEOUT_MS = 8000;
    const STALL_MAX_RETRIES = 2;
    let lastProgressAt = 0;
    let lastProgressSec = 0;
    let lastBufferedEnd = 0;
    let stallRetries = 0;
    let stallNotified = false;
    // 首帧加载停滞自动重试：元数据到达前 duration 仍为 0，基于播放进度的看门狗不适用。
    const INITIAL_LOAD_TIMEOUT_MS = 8000;
    const INITIAL_LOAD_MAX_RETRIES = 2;
    let initialLoadStartedAt = 0;
    let initialLoadRetries = 0;
    let initialLoadNotified = false;
    // CDN 302 自动刷新：与停滞重试相互独立，仅在片源探测明确报 CDN_REDIRECT 时使用。
    const CDN_REDIRECT_MAX_RETRIES = 1;
    let cdnRedirectRetries = 0;
    // 连续快退/快进时以最近一次主动 seek 目标为基准，避免 media 元素尚未完成 seek 时重复定位到同一点。
    let lastSeekTarget = null;
    let lastSeekAt = 0;
    let theaterRequest = 0;
    let catalogScrollTop = 0;
    let fullscreenExitAt = 0;
    const toastText = ref('');
    const osdMessage = ref('');
    // 切集时在画面上方中间短暂显示当前集数（如 80/100），连播隐藏控件时用户仍能看到进度。
    const episodeOsd = ref('');
    let toastTimer, osdTimer, episodeOsdTimer;
    const sidebarOpen = ref(true);
    const isScrubbing = ref(false);
    const isFullscreen = ref(false);
    const isControlsHidden = ref(false);
    let controlsHideTimer = null;
    // 自动连播切集状态锁：切集后保持控件隐藏，直到用户真实交互才解除。
    // 用布尔锁而非固定时间窗口——短剧切集需解密加载，新 video 的 play 事件可能迟到数秒；
    // 时间窗口会在 play 到达前过期导致控件弹出，状态锁则与加载耗时无关。
    let autoAdvanceControlsLocked = false;
    // 鼠标位置基线：首次收到有效坐标只建立基线，不视为用户位移，
    // 避免切集时合成事件（坐标为 0,0 或与上次相同）被误判为真实移动而提前解锁。
    let lastMouseX = -1;
    let lastMouseY = -1;
    const previewTime = ref(0);
    const previewPercent = ref(0);
    const showPreview = ref(false);
    const showDramaDetailModal = ref(false);
    const relatedSeasons = ref([]);
    const isCheckingSeasons = ref(false);
    const seriesBaseTitle = ref('');
    const showSeasonsModal = ref(false);
    const sidebarTab = ref('episodes'); // 'episodes' | 'seasons'
    const titleCopied = ref(false);
    let titleCopiedTimer = null;
    const seasonsCache = new Map();
    let currentSeasonsRequest = 0;
    let relatedSeasonsPromise = null;
    const showAppMenu = ref(false);
    const currentDeviceId = ref('');
    const isResettingDevice = ref(false);
    const danmakuEnabled = ref(true);
    const showDanmakuSettings = ref(false);
    const danmakuLayer = ref(null);
    let danmakuEngine = null;
    let danmakuResizeObserver = null;
    function stopDanmakuAnimation() {
      danmakuResizeObserver?.disconnect();
      danmakuResizeObserver = null;
      danmakuEngine?.destroy();
      danmakuEngine = null;
    }

    // 根据文本长度和点赞标识预估弹幕的物理渲染像素宽度
    function estimateDanmakuWidth(text, likes = 0) {
      let width = 12; // 基础边距
      const str = String(text || '');
      for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        // ASCII 半角字符约 10px，全角/中文约 20px (对应 font-size: 20px)
        width += (code >= 0x20 && code <= 0x7e) ? 10 : 20;
      }
      if (likes > 0) {
        const likeStr = '+' + likes;
        width += 6 + likeStr.length * 8;
      }
      return width;
    }

    // 计算两相邻弹幕在同一轨道上不发生碰撞（间距 >= 8px）所需的最小时间差（秒）
    function calculateRequiredGap(wPrev, wNext, screenWidth, duration) {
      const gapPrev = duration * (wPrev + 8) / (screenWidth + wPrev);
      const gapNext = duration * (wNext + 8) / (screenWidth + wNext);
      return Math.max(gapPrev, gapNext);
    }

    // 基于真实物理时空长度与多轨道连续调度的弹幕“高赞优先”优选算法
    function prioritizeDanmakuItems(items, options = {}) {
      if (!Array.isArray(items) || !items.length) return [];
      const likesPriority = options.likesPriority !== false;
      if (!likesPriority) return [...items];

      const rows = Math.max(1, Number(options.rows) || 3);
      const screenWidth = Math.max(320, Number(options.screenWidth) || 800);
      const speedOption = options.speed || 'medium';
      const speedFactor = { fast: 12, medium: 16, slow: 20 }[speedOption] || 16;
      const duration = speedFactor;

      // 提取并预估每条弹幕的物理属性
      const candidates = items.map((item, index) => {
        const likes = Number.isSafeInteger(item.likes) && item.likes > 0 ? item.likes : 0;
        const time = Number(item.time) || 0;
        const width = estimateDanmakuWidth(item.text, likes);
        return {
          raw: item,
          time,
          likes,
          width,
          index
        };
      });

      // 严格按时间先后排序；同时间点按点赞数降序优先
      candidates.sort((a, b) => {
        if (a.time !== b.time) return a.time - b.time;
        if (b.likes !== a.likes) return b.likes - a.likes;
        return a.index - b.index;
      });

      // 初始化每一条轨道的排期列表
      const tracks = Array.from({ length: rows }, () => ({ items: [] }));

      for (const c of candidates) {
        let freeTrackIndex = -1;
        let minGapToLast = Infinity;

        // 1. 查找是否存在无需发生阻挡冲突即可容纳 c 的空闲轨道
        for (let k = 0; k < rows; k++) {
          const trackItems = tracks[k].items;
          if (trackItems.length === 0) {
            freeTrackIndex = k;
            break;
          }
          const prev = trackItems[trackItems.length - 1];
          const reqGap = calculateRequiredGap(prev.width, c.width, screenWidth, duration);
          if (c.time >= prev.time + reqGap) {
            const gap = c.time - (prev.time + reqGap);
            if (gap < minGapToLast) {
              minGapToLast = gap;
              freeTrackIndex = k;
            }
          }
        }

        if (freeTrackIndex !== -1) {
          tracks[freeTrackIndex].items.push(c);
          continue;
        }

        // 2. 所有轨道均处于阻挡期（发生同屏碰撞冲突！）
        // 若当前弹幕拥有更高的点赞数，则淘汰正在阻挡它的低赞/0赞弹幕
        if (c.likes > 0) {
          let bestReplaceTrack = -1;
          let minIncumbentLikes = c.likes; // 必须严格低于 c 的点赞数
          let maxRemainingBlock = -Infinity;

          for (let k = 0; k < rows; k++) {
            const trackItems = tracks[k].items;
            const incumbent = trackItems[trackItems.length - 1];
            if (incumbent.likes >= c.likes) continue; // 现有弹幕点赞数不低于 c，不能替代

            // 检查剔除现有弹幕后，c 与该轨道倒数第二条弹幕是否无冲突
            let canReplace = true;
            if (trackItems.length >= 2) {
              const prevBefore = trackItems[trackItems.length - 2];
              const reqGapWithPrev = calculateRequiredGap(prevBefore.width, c.width, screenWidth, duration);
              if (c.time < prevBefore.time + reqGapWithPrev) {
                canReplace = false;
              }
            }

            if (canReplace) {
              const reqGap = calculateRequiredGap(incumbent.width, c.width, screenWidth, duration);
              const remainingBlock = (incumbent.time + reqGap) - c.time;

              // 优选原则：优先淘汰点赞最低的；若同为 0 赞，淘汰阻挡时间最长的
              if (incumbent.likes < minIncumbentLikes ||
                  (incumbent.likes === minIncumbentLikes && remainingBlock > maxRemainingBlock)) {
                minIncumbentLikes = incumbent.likes;
                maxRemainingBlock = remainingBlock;
                bestReplaceTrack = k;
              }
            }
          }

          if (bestReplaceTrack !== -1) {
            // 舍弃并替换该轨道上的低赞/0赞弹幕，让高赞弹幕上屏
            tracks[bestReplaceTrack].items.pop();
            tracks[bestReplaceTrack].items.push(c);
          }
        }
      }

      // 收集所有成功上轨的弹幕并恢复严格的时间戳顺序
      const result = [];
      for (let k = 0; k < rows; k++) {
        for (const entry of tracks[k].items) {
          result.push(entry.raw);
        }
      }

      result.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));
      return result;
    }

    function startDanmakuAnimation() {
      if (!danmakuEnabled.value || !videoEl.value || !danmakuLayer.value || typeof Danmaku === 'undefined') return;
      if (danmakuEngine) {
        if (videoEl.value && !videoEl.value.paused) {
          danmakuEngine.play?.();
        }
        return;
      }
      const layer = danmakuLayer.value;
      const prioritized = prioritizeDanmakuItems(danmakuItems.value, {
        rows: danmakuRows.value,
        speed: danmakuSpeed.value,
        screenWidth: layer.offsetWidth || 800,
        likesPriority: danmakuLikesPriority.value
      });
      const comments = prioritized.map(item => ({
        time: item.time,
        likes: Number(item.likes) || 0,
        render() {
          const text = document.createElement('span');
          text.className = 'danmaku-item';
          text.style.color = danmakuColor(item);
          text.textContent = item.text;
          if (item.likes > 0) {
            const likes = document.createElement('sup');
            likes.className = 'danmaku-likes';
            likes.textContent = '+' + item.likes;
            text.appendChild(likes);
          }
          return text;
        }
      }));
      danmakuEngine = new Danmaku({ container: layer, media: videoEl.value, comments, speed: danmakuSpeedForWidth(layer.offsetWidth) });
      if (videoEl.value && !videoEl.value.paused) {
        danmakuEngine.seek?.();
        danmakuEngine.play?.();
      }
      const resize = () => {
        if (!danmakuEngine || !layer.offsetWidth || !layer.offsetHeight) return;
        danmakuEngine.speed = danmakuSpeedForWidth(layer.offsetWidth);
        danmakuEngine.resize();
      };
      if (typeof ResizeObserver !== 'undefined') {
        danmakuResizeObserver = new ResizeObserver(resize);
        danmakuResizeObserver.observe(layer);
      }
    }
    function refreshDanmakuEngine() {
      stopDanmakuAnimation();
      nextTick(startDanmakuAnimation);
    }
    const changedPreferences = new Set();
    let preferencesQueue = Promise.resolve();
    function savePreferences(values) {
      Object.keys(values).forEach(key => changedPreferences.add(key));
      preferencesQueue = preferencesQueue.then(async () => {
        const response = await fetch('/api/preferences', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) });
        if (!response.ok) throw new Error('保存失败');
      }).catch(() => notify('播放器设置保存失败'));
    }
    async function loadPreferences() {
      try {
        const response = await fetch('/api/preferences');
        if (!response.ok) throw new Error('读取失败');
        const prefs = await response.json();
        const refs = { danmakuEnabled, danmakuRows, danmakuOpacity, danmakuSpeed, danmakuLikesPriority, volume, isMuted, playbackRate, fitMode };
        for (const [key, value] of Object.entries(prefs)) {
          if (refs[key] && !changedPreferences.has(key)) refs[key].value = value;
        }
        if (!danmakuEnabled.value) stopDanmakuAnimation();
        if (videoEl.value) {
          videoEl.value.volume = Number(volume.value);
          videoEl.value.muted = isMuted.value;
          videoEl.value.playbackRate = Number(playbackRate.value);
        }
      } catch (_) { /* Keep defaults when stored preferences cannot be read. */ }
    }
    const danmakuSpeed = ref('medium');
    function danmakuSpeedForWidth(width) {
      return Math.max(1, width / ({ fast: 12, medium: 16, slow: 20 }[danmakuSpeed.value] || 16));
    }
    watch(danmakuSpeed, () => {
      if (danmakuEngine && danmakuLayer.value?.offsetWidth) danmakuEngine.speed = danmakuSpeedForWidth(danmakuLayer.value.offsetWidth);
    });
    const danmakuRows = ref(3);
    const danmakuLikesPriority = ref(true);
    function toggleLikesPriority() {
      danmakuLikesPriority.value = !danmakuLikesPriority.value;
      savePreferences({ danmakuLikesPriority: danmakuLikesPriority.value });
      refreshDanmakuEngine();
    }
    const danmakuOpacity = ref(0.8);
    const danmakuItems = ref([]);
    const danmakuStatus = ref('');
    let danmakuKey = '';
    let danmakuRequest = 0;
    async function loadDanmaku(force = false) {
      const vid = activeEpisodes.value.find(e => e.vid_index === activeEpisodeIndex.value)?.vid;
      const seriesId = activeSeries.value?.series_id;
      const key = `${seriesId}:${vid}`;
      if (!danmakuEnabled.value || !vid || !seriesId || (!force && key === danmakuKey)) return;
      danmakuKey = key;
      const request = ++danmakuRequest;
      danmakuItems.value = [];
      refreshDanmakuEngine();
      danmakuStatus.value = '弹幕加载中';
      try {
        const response = await fetch(`/api/danmaku/${encodeURIComponent(seriesId)}/${encodeURIComponent(vid)}${force ? '?fresh=1' : ''}`);
        if (!response.ok) throw new Error('请求失败');
        const data = await response.json();
        if (request !== danmakuRequest) return;
        danmakuItems.value = Array.isArray(data.items) ? data.items : [];
        refreshDanmakuEngine();
        danmakuStatus.value = data.notice || (data.success ? `弹幕 ${danmakuItems.value.length} 条` : '弹幕加载失败');
      } catch (_) {
        if (request === danmakuRequest) danmakuStatus.value = '弹幕加载失败';
      }
    }
    function toggleDanmaku() {
      danmakuEnabled.value = !danmakuEnabled.value;
      savePreferences({ danmakuEnabled: danmakuEnabled.value });
      if (danmakuEnabled.value) { loadDanmaku(true); nextTick(startDanmakuAnimation); }
      else { stopDanmakuAnimation(); danmakuRequest++; danmakuKey = ''; danmakuItems.value = []; }
    }
    // 全剧统一点赞数档位，500 赞及以上使用最高热度颜色。
    function danmakuColor(item) {
      const likes = Number.isSafeInteger(item.likes) && item.likes > 0 ? item.likes : 0;
      if (likes >= 500) return '#ff7777';
      if (likes >= 100) return '#ffad72';
      if (likes >= 20) return '#ffd87a';
      if (likes >= 1) return '#a8dcff';
      return '#ffffff';
    }
    watch([danmakuLayer, videoEl, danmakuRows, danmakuSpeed, danmakuLikesPriority], refreshDanmakuEngine, { flush: 'post' });
    const showAboutModal = ref(false);
    const appVersion = ref('');
    // 右上角菜单：手工检查更新。仅在启动时与用户主动点击时调用，不做定时轮询。
    const updateState = ref('idle'); // idle / checking / latest / available / error
    const updateInfo = ref(null);
    const updateError = ref('');

    async function checkForUpdate() {
      if (updateState.value === 'checking') return;
      updateState.value = 'checking';
      updateError.value = '';
      try {
        const res = await fetch('/api/system/update-check');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : '检查更新失败');
        updateInfo.value = data;
        updateState.value = data.hasUpdate ? 'available' : 'latest';
      } catch (error) {
        updateError.value = error.message || '检查更新失败，请稍后重试';
        updateState.value = 'error';
      }
    }

    const showShortcutsModal = ref(false);

    function toggleAppMenu() {
      showAppMenu.value = !showAppMenu.value;
    }

    function closeAppMenu() {
      showAppMenu.value = false;
    }

    async function fetchDeviceInfo() {
      try {
        const response = await fetch('/api/device');
        const data = await response.json();
        if (data?.device_id) {
          currentDeviceId.value = data.device_id;
        }
      } catch (_) {}
    }

    // 手动更换匿名设备：注册一个全新的设备身份，用于设备鉴权受限/被限流时自助恢复。
    async function resetDevice() {
      showAppMenu.value = false;
      if (isResettingDevice.value) return;
      isResettingDevice.value = true;
      notify('正在注册并生成新设备信息...');
      try {
        const response = await fetch('/api/device/reset', { method: 'POST' });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data?.success || !data?.device?.device_id) {
          throw new Error(data?.error || '更换设备信息失败，请稍后重试');
        }
        currentDeviceId.value = data.device.device_id;
        notify(`已更换设备信息：${data.device.device_id}`);
        reportClientLog('INFO', `用户通过菜单手动更换设备信息: ${data.device.device_id}`);
        // 若正处于剧场且当前剧集加载失败，换设备后自动重试当前剧集
        if (viewMode.value === 'theater' && videoErrorMessage.value && lastRequestedDrama) {
          openTheater(lastRequestedDrama);
        }
      } catch (err) {
        notify('更换设备信息失败：' + (err.message || '请稍后重试'));
      } finally {
        isResettingDevice.value = false;
      }
    }

    function openAboutModal() {
      showAppMenu.value = false;
      showAboutModal.value = true;
      fetch('/api/system/version').then(res => {
        if (!res.ok) throw new Error('version unavailable');
        return res.json();
      }).then(data => { appVersion.value = typeof data.version === 'string' ? data.version : ''; }).catch(() => { appVersion.value = ''; });
      fetchDeviceInfo();
    }

    function closeAboutModal() {
      showAboutModal.value = false;
    }

    function openShortcutsModal() {
      showAppMenu.value = false;
      showShortcutsModal.value = true;
    }

    function closeShortcutsModal() {
      showShortcutsModal.value = false;
    }

    async function openLogDir() {
      showAppMenu.value = false;
      try {
        const response = await fetch('/api/system/open-log-dir', { method: 'POST' });
        const res = await response.json();
        if (res?.success) {
          notify('已打开系统日志目录');
        } else {
          notify(res?.error || '未能打开日志目录');
        }
      } catch (e) {
        notify('打开日志目录失败');
      }
    }

    async function openLogFile() {
      showAppMenu.value = false;
      try {
        const response = await fetch('/api/system/open-log-file', { method: 'POST' });
        const res = await response.json();
        if (res?.success) {
          notify('已打开当前运行日志');
        } else {
          notify(res?.error || '未能打开运行日志');
        }
      } catch (e) {
        notify('打开运行日志失败');
      }
    }

    function openGithubRepo() {
      showAppMenu.value = false;
      window.open('https://github.com/zfdang/hongguo-open-player', '_blank');
    }

    function setControlsHidden(hidden) {
      isControlsHidden.value = hidden;
      if (typeof document !== 'undefined' && document.body?.classList) {
        document.body.classList.toggle('hide-cursor', Boolean(hidden && isFullscreen.value));
      }
    }

    function handleWindowMouseMove(event) {
      // 真实鼠标位移视为用户主动交互，解除连播锁；合成事件（切集时元素替换）坐标不变，不解除。
      // 首次有效坐标仅建立基线：lastMouseX/Y 为 -1 时若直接判定位移，会把切集后停在播放器上的
      // 首个鼠标事件误判为用户移动，导致锁被提前解除、播放条弹出。
      const x = event?.clientX;
      const y = event?.clientY;
      if (typeof x === 'number' && typeof y === 'number') {
        if (lastMouseX < 0 || lastMouseY < 0) {
          lastMouseX = x;
          lastMouseY = y;
        } else if (x !== lastMouseX || y !== lastMouseY) {
          lastMouseX = x;
          lastMouseY = y;
          autoAdvanceControlsLocked = false;
        }
      }
      if (isFullscreen.value && isControlsHidden.value) {
        resetControlsTimer();
      }
    }

    function clearControlsTimer() {
      clearTimeout(controlsHideTimer);
    }

    function lockControlsForAutoAdvance() {
      autoAdvanceControlsLocked = true;
    }

    function unlockControls() {
      autoAdvanceControlsLocked = false;
    }

    // 仅重置“空闲后自动隐藏”计时器，不改变当前控件显隐状态。
    function armControlsHideTimer() {
      clearTimeout(controlsHideTimer);
      if (isFullscreen.value && isPlaying.value && !isScrubbing.value) {
        controlsHideTimer = setTimeout(() => {
          if (isFullscreen.value && isPlaying.value && !isScrubbing.value) {
            setControlsHidden(true);
          }
        }, 2500);
      }
    }

    function resetControlsTimer() {
      // 自动连播锁存在期间：只重排自动隐藏计时，不唤醒控件；用户主动操作会先解锁再走到这里。
      if (isControlsHidden.value && !autoAdvanceControlsLocked) {
        setControlsHidden(false);
      }
      armControlsHideTimer();
    }
    function previewSeek(event) {
      const rect = event.currentTarget.getBoundingClientRect();
      const fraction = rect.width ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0;
      previewPercent.value = fraction * 100;
      previewTime.value = fraction * duration.value;
      showPreview.value = true;
    }
    function seekFromSlider(event) {
      if (!videoEl.value || !Number.isFinite(duration.value) || duration.value <= 0) return;
      seekToTime(Number(event.target.value));
      danmakuEngine?.seek?.();
    }
    function startScrubbing(event) {
      isScrubbing.value = true;
      setControlsHidden(false);
      clearTimeout(controlsHideTimer);
      event.target.setPointerCapture?.(event.pointerId);
    }
    function finishScrubbing(event) {
      isScrubbing.value = false;
      showPreview.value = false;
      saveProgressNow();
      event?.target?.blur?.();
      keepPlayerFocus();
      danmakuEngine?.seek?.();
      resetControlsTimer();
    }
    function notify(message) {
      toastText.value = message;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastText.value = ''; }, 4000);
    }
    function showOSD(message) {
      osdMessage.value = message;
      clearTimeout(osdTimer);
      osdTimer = setTimeout(() => { osdMessage.value = ''; }, 1000);
    }
    function showEpisodeOsd() {
      const total = activeSeries.value?.total || activeEpisodes.value.length;
      if (!activeEpisodeIndex.value || !total) return;
      episodeOsd.value = `${activeEpisodeIndex.value}/${total}`;
      clearTimeout(episodeOsdTimer);
      episodeOsdTimer = setTimeout(() => { episodeOsd.value = ''; }, 2000);
    }
    function fullscreenChanged() {
      const active = Boolean(typeof document !== 'undefined' && document.fullscreenElement);
      isFullscreen.value = active;
      unlockControls();
      if (!active) {
        fullscreenExitAt = Date.now();
        setControlsHidden(false);
        clearTimeout(controlsHideTimer);
      } else {
        resetControlsTimer();
      }
    }
    function reportClientLog(level, message, extra) {
      try {
        fetch('/api/client-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ level, tag: 'ClientPlayer', message, extra })
        }).catch(() => {});
      } catch (_) {}
    }

    // 当前选集分组
    const currentGroup = ref({ start: 1, end: 30 });
    const streamRefreshTick = ref(0);
    let bytevc2Session = null;
    let bytevc2Fallback = null;
    let bytevc2FallbackActive = false;

    function probeHevcSupportSync() {
      try {
        const probe = document?.createElement?.('video');
        if (!probe || typeof probe.canPlayType !== 'function') return true;
        return Boolean(
          probe.canPlayType('video/mp4; codecs="hvc1.1.6.L120.90"') ||
          probe.canPlayType('video/mp4; codecs="hev1.1.6.L120.90"')
        );
      } catch (_) {
        return true;
      }
    }

    const hevcSupported = ref(probeHevcSupportSync());
    let runtimeHevcFallbackTriggered = false;

    if (hevcSupported.value && typeof navigator !== 'undefined' && typeof navigator.mediaCapabilities?.decodingInfo === 'function') {
      navigator.mediaCapabilities.decodingInfo({
        type: 'file',
        video: {
          contentType: 'video/mp4; codecs="hvc1.1.6.L120.90"',
          width: 1080,
          height: 1920,
          bitrate: 400000,
          framerate: 30
        }
      }).then(info => {
        if (info && info.supported === false) {
          hevcSupported.value = false;
        }
      }).catch(() => {});
    }

    // 当前播放直链 (通过本地边下边解代理)
    const currentStreamUrl = computed(() => {
      const ep = activeEpisodes.value.find(e => e.vid_index === activeEpisodeIndex.value);
      if (!ep || !ep.vid) return '';
      // 仅预热紧邻的下一集，video_tab 每次只解析一集。
      const nextEp = activeEpisodes.value.find(e => e.vid_index === activeEpisodeIndex.value + 1);
      const params = [];
      if (window.Bytevc2Stream?.supported()) params.push('mse=1');
      if (!hevcSupported.value) params.push('hevc=0');
      if (nextEp?.vid) params.push(`next_vid=${encodeURIComponent(nextEp.vid)}`);
      if (streamRefreshTick.value > 0) params.push(`refresh=${streamRefreshTick.value}`);
      return `/api/stream/${ep.vid}${params.length ? '?' + params.join('&') : ''}`;
    });

    const playedPercent = computed(() => {
      if (!duration.value || duration.value <= 0) return 0;
      return Math.min(100, (currentTime.value / duration.value) * 100);
    });

    // 分集按 30 集一组分组
    const episodeGroups = computed(() => {
      const total = activeEpisodes.value.length;
      if (total === 0) return [];
      const groups = [];
      const size = 30;
      for (let i = 1; i <= total; i += size) {
        groups.push({
          start: i,
          end: Math.min(i + size - 1, total)
        });
      }
      return groups;
    });

    // 当前分组下的集数列表
    const currentGroupEpisodes = computed(() => {
      const { start, end } = currentGroup.value;
      return activeEpisodes.value.filter(e => e.vid_index >= start && e.vid_index <= end);
    });

    // ================= 目录与数据获取 =================

    async function loadCatalog() {
      const request = ++catalogRequest;
      loadingCatalog.value = true;
      catalogError.value = null;
      try {
        const tab = currentTab.value;
        let url;
        if (submittedKeyword) {
          url = `/api/search?keyword=${encodeURIComponent(submittedKeyword)}&page=${currentPage.value}`;
        } else if (tab === 'history' || tab === 'favorites') {
          url = `/api/${tab}`;
        } else {
          url = `/api/catalog?category=${tab}&page=${currentPage.value}`;
        }
        const response = await fetch(url);
        if (!response.ok) throw new Error(`加载失败 (${response.status})`);
        const data = await response.json();
        if (request !== catalogRequest) return;
        if (Array.isArray(data)) {
          currentDramas.value = data.map(item => ({ ...item, watched_index: item.episode_index }));
          hasMore.value = false;
        } else {
          if (data.error || data.success === false) throw new Error(data.error || '加载失败');
          currentDramas.value = data.results || [];
          hasMore.value = !!data.hasMore;
        }
      } catch (err) {
        if (request !== catalogRequest) return;
        console.error('加载短剧列表失败:', err);
        catalogError.value = err.message || '加载短剧列表失败，请重试';
        currentDramas.value = [];
        hasMore.value = false;
      } finally {
        if (request === catalogRequest) loadingCatalog.value = false;
      }
    }

    function loadSearchHistory() {
      const revision = searchHistoryRevision;
      searchHistoryQueue = searchHistoryQueue.then(async () => {
        const response = await fetch('/api/search-history');
        if (!response.ok) throw new Error('搜索历史读取失败');
        const data = await response.json();
        if (revision === searchHistoryRevision && Array.isArray(data)) searchHistory.value = data;
      }).catch(() => {});
    }

    function updateSearchHistory(action, keyword = '') {
      if (action !== 'clear' && (!keyword || keyword.length > 200)) return;
      const revision = ++searchHistoryRevision;
      const rest = searchHistory.value.filter(item => item !== keyword);
      searchHistory.value = action === 'clear' ? [] : action === 'add' ? [keyword, ...rest].slice(0, 10) : rest;
      searchHistoryQueue = searchHistoryQueue.then(async () => {
        const response = await fetch('/api/search-history', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, keyword })
        });
        if (!response.ok) throw new Error('搜索历史保存失败');
        const data = await response.json();
        if (revision === searchHistoryRevision && Array.isArray(data)) searchHistory.value = data;
      }).catch(() => { notify('搜索历史保存失败'); });
    }

    function selectSearchHistory(keyword) {
      searchKeyword.value = keyword;
      handleSearch();
    }

    function onSearchFocusOut(event) {
      if (!event.currentTarget.contains(event.relatedTarget)) showSearchHistory.value = false;
    }

    async function handleSearch() {
      if (!searchKeyword.value.trim()) return;
      submittedKeyword = searchKeyword.value.trim();
      showSearchHistory.value = false;
      updateSearchHistory('add', submittedKeyword);
      currentTab.value = 'search';
      currentPage.value = 1;
      catalogError.value = null;
      leaveTheater();
      return loadCatalog();
    }

    function quickSearch(tag) {
      searchKeyword.value = tag;
      handleSearch();
    }

    function switchTab(tab) {
      currentTab.value = tab;
      catalogError.value = null;
      leaveTheater();
      closeActorDetail();
      searchKeyword.value = '';
      submittedKeyword = '';
      if (tab === 'actors') {
        actorPage.value = 1;
        loadActorRankings();
      } else {
        // 切出剧星榜时立即使进行中的榜单请求失效，避免晚到数据污染
        actorRankingRequestId++;
        loadingActors.value = false;
        currentPage.value = 1;
        loadCatalog();
      }
    }

    function changePage(delta) {
      currentPage.value = Math.max(1, currentPage.value + delta);
      loadCatalog();
    }

    function goHome() {
      switchTab('hot-drama');
    }

    // ================= 剧星榜（演员排行榜）逻辑 =================

    async function loadActorRankings() {
      const requestId = ++actorRankingRequestId;
      const targetPage = actorPage.value;
      const targetGender = actorGender.value;
      loadingActors.value = true;
      try {
        const query = targetGender && targetGender !== 'all'
          ? `/api/actors/ranking?page=${targetPage}&limit=20&gender=${targetGender}`
          : `/api/actors/ranking?page=${targetPage}`;
        const response = await fetch(query);
        const data = await response.json();

        // 校验请求新鲜度：若已被新请求取代、已切出剧星榜、当前展示页码或筛选性别已变更，丢弃旧响应
        if (requestId !== actorRankingRequestId || currentTab.value !== 'actors' || actorPage.value !== targetPage || actorGender.value !== targetGender) {
          return;
        }

        if (!response.ok || !data.success || !Array.isArray(data.actors)) {
          throw new Error(data.error || `加载剧星榜失败 (${response.status})`);
        }
        actors.value = data.actors;
        actorRankDate.value = data.rank_date || '';
        actorHasMore.value = !!data.has_more;
      } catch (err) {
        if (requestId !== actorRankingRequestId || currentTab.value !== 'actors' || actorPage.value !== targetPage || actorGender.value !== targetGender) {
          return;
        }
        console.error('加载剧星榜失败:', err);
        notify(err.message || '剧星榜加载失败，请重试');
        if (actorPage.value > 1) {
          // 若跨页或会话失效失败，安全返回第 1 页并刷新
          actorPage.value = 1;
          await loadActorRankings();
          return;
        }
        actors.value = [];
        actorHasMore.value = false;
      } finally {
        if (requestId === actorRankingRequestId) {
          loadingActors.value = false;
        }
      }
    }

    function switchActorGender(gender) {
      if (actorGender.value === gender) return;
      actorGender.value = gender;
      actorPage.value = 1;
      loadActorRankings();
    }

    function changeActorPage(delta) {
      actorPage.value = Math.max(1, actorPage.value + delta);
      loadActorRankings();
      window.scrollTo?.({ top: 0, behavior: 'smooth' });
    }

    let lastFocusedBeforeActorModal = null;

    async function openActorDetail(actor) {
      if (!actor || !actor.actor_id) return;
      lastFocusedBeforeActorModal = typeof document !== 'undefined' ? document.activeElement : null;
      const requestId = ++currentActorRequestId;
      const targetActorId = String(actor.actor_id);

      activeActor.value = actor;
      activeActorDetail.value = null;
      actorWorks.value = [];
      actorWorksOffset.value = 0;
      actorWorksTotal.value = 0;
      actorWorksHasMore.value = false;
      loadingActorWorks.value = true;
      loadingMoreWorks.value = false;
      actorWorksError.value = '';
      reportClientLog('INFO', `打开演员主页: ${actor.name} (actorId=${targetActorId})`);

      nextTick(() => {
        if (typeof document?.querySelector === 'function') {
          const modal = document.querySelector('.actor-modal');
          const closeBtn = document.querySelector('.modal-close-btn');
          (closeBtn || modal)?.focus?.();
        }
      });

      try {
        const [detailRes, worksRes] = await Promise.allSettled([
          fetch(`/api/actors/${encodeURIComponent(targetActorId)}`).then(async r => {
            const json = await r.json();
            if (!r.ok || !json.success) throw new Error(json.error || `获取演员详情失败 (${r.status})`);
            return json;
          }),
          fetch(`/api/actors/${encodeURIComponent(targetActorId)}/works?count=20&offset=0`).then(async r => {
            const json = await r.json();
            if (!r.ok || !json.success) throw new Error(json.error || `获取演员作品失败 (${r.status})`);
            return json;
          })
        ]);

        // 校验请求是否仍有效且仍属于当前打开的演员
        if (requestId !== currentActorRequestId || !activeActor.value || String(activeActor.value.actor_id) !== targetActorId) {
          return;
        }

        if (detailRes.status === 'fulfilled' && detailRes.value?.success) {
          activeActorDetail.value = detailRes.value.actor;
          if (detailRes.value.actor?.avatar && activeActor.value) {
            activeActor.value.avatar = detailRes.value.actor.avatar;
          }
        }

        if (worksRes.status === 'fulfilled' && worksRes.value?.success) {
          const worksData = worksRes.value;
          actorWorks.value = worksData.works || [];
          actorWorksTotal.value = Number(worksData.total_count) || actorWorks.value.length;
          actorWorksOffset.value = actorWorks.value.length;
          actorWorksHasMore.value = !!worksData.has_more && actorWorks.value.length < actorWorksTotal.value;
          actorWorksError.value = '';
        } else {
          const errReason = worksRes.status === 'rejected' ? worksRes.reason?.message : (worksRes.value?.error || '作品列表加载失败');
          actorWorksError.value = errReason || '获取演员作品失败';
          actorWorks.value = [];
          actorWorksHasMore.value = false;
        }
      } catch (err) {
        if (requestId === currentActorRequestId) {
          console.error('获取演员详情失败:', err);
          actorWorksError.value = err.message || '获取演员数据失败';
        }
      } finally {
        if (requestId === currentActorRequestId) {
          loadingActorWorks.value = false;
        }
      }
    }

    async function loadMoreActorWorks() {
      if (!activeActor.value || loadingMoreWorks.value || !actorWorksHasMore.value) return;
      const requestId = currentActorRequestId;
      const targetActorId = String(activeActor.value.actor_id);
      const currentOffset = actorWorks.value.length;
      loadingMoreWorks.value = true;
      actorWorksError.value = '';

      try {
        const response = await fetch(`/api/actors/${encodeURIComponent(targetActorId)}/works?count=20&offset=${currentOffset}`);
        const data = await response.json();
        if (requestId !== currentActorRequestId || !activeActor.value || String(activeActor.value.actor_id) !== targetActorId) {
          return;
        }
        if (response.ok && data.success && Array.isArray(data.works)) {
          const existingIds = new Set(actorWorks.value.map(w => w.series_id));
          const newWorks = data.works.filter(w => !existingIds.has(w.series_id));
          actorWorks.value = [...actorWorks.value, ...newWorks];
          actorWorksTotal.value = Number(data.total_count) || actorWorks.value.length;
          actorWorksOffset.value = actorWorks.value.length;
          actorWorksHasMore.value = !!data.has_more && actorWorks.value.length < actorWorksTotal.value;
        } else {
          throw new Error(data.error || '加载更多作品失败');
        }
      } catch (err) {
        if (requestId === currentActorRequestId) {
          console.error('加载更多作品失败:', err);
          notify(err.message || '加载更多作品失败，请重试');
        }
      } finally {
        if (requestId === currentActorRequestId) {
          loadingMoreWorks.value = false;
        }
      }
    }

    async function retryLoadActorWorks() {
      if (!activeActor.value) return;
      const requestId = ++currentActorRequestId;
      const targetActorId = String(activeActor.value.actor_id);
      loadingActorWorks.value = true;
      actorWorksError.value = '';

      try {
        const response = await fetch(`/api/actors/${encodeURIComponent(targetActorId)}/works?count=20&offset=0`);
        const data = await response.json();
        if (requestId !== currentActorRequestId || !activeActor.value || String(activeActor.value.actor_id) !== targetActorId) {
          return;
        }
        if (response.ok && data.success && Array.isArray(data.works)) {
          actorWorks.value = data.works;
          actorWorksTotal.value = Number(data.total_count) || actorWorks.value.length;
          actorWorksOffset.value = actorWorks.value.length;
          actorWorksHasMore.value = !!data.has_more && actorWorks.value.length < actorWorksTotal.value;
          actorWorksError.value = '';
        } else {
          throw new Error(data.error || '获取演员作品失败');
        }
      } catch (err) {
        if (requestId === currentActorRequestId) {
          actorWorksError.value = err.message || '获取演员作品失败，请重试';
        }
      } finally {
        if (requestId === currentActorRequestId) {
          loadingActorWorks.value = false;
        }
      }
    }

    function closeActorDetail() {
      currentActorRequestId++;
      activeActor.value = null;
      activeActorDetail.value = null;
      actorWorks.value = [];
      actorWorksOffset.value = 0;
      actorWorksTotal.value = 0;
      actorWorksHasMore.value = false;
      actorWorksError.value = '';
      loadingActorWorks.value = false;
      loadingMoreWorks.value = false;
      if (lastFocusedBeforeActorModal && typeof lastFocusedBeforeActorModal.focus === 'function') {
        try { lastFocusedBeforeActorModal.focus(); } catch (_) {}
      }
      lastFocusedBeforeActorModal = null;
    }

    function onActorModalKeydown(e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        closeActorDetail();
        return;
      }
      if (e.key === 'Tab' && typeof document?.querySelector === 'function') {
        const modal = document.querySelector('.actor-modal');
        if (!modal) return;
        const focusables = Array.from(modal.querySelectorAll(
          'button:not([disabled]), [tabindex]:not([tabindex="-1"]), a[href], input:not([disabled])'
        )).filter(el => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !modal.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last || !modal.contains(document.activeElement)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    }

    let lastFocusedBeforeDramaModal = null;

    function openDramaDetail() {
      if (!activeSeries.value) return;
      if (typeof document !== 'undefined') {
        lastFocusedBeforeDramaModal = document.activeElement;
      }
      showDramaDetailModal.value = true;
      if (typeof nextTick === 'function') {
        nextTick(() => {
          const closeBtn = document?.querySelector?.('.drama-modal .modal-close-btn');
          closeBtn?.focus?.();
        });
      }
    }

    function closeDramaDetail() {
      showDramaDetailModal.value = false;
      if (lastFocusedBeforeDramaModal && typeof lastFocusedBeforeDramaModal.focus === 'function') {
        try { lastFocusedBeforeDramaModal.focus(); } catch (_) {}
      }
      lastFocusedBeforeDramaModal = null;
    }

    function openActorFromDrama(actor) {
      if (!actor || !actor.actor_id) return;
      closeDramaDetail();
      openActorDetail({
        actor_id: actor.actor_id,
        name: actor.name,
        avatar: actor.avatar,
        score: ''
      });
    }

    function onDramaModalKeydown(e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        closeDramaDetail();
        return;
      }
      if (e.key === 'Tab' && typeof document?.querySelector === 'function') {
        const modal = document.querySelector('.drama-modal');
        if (!modal) return;
        const focusables = Array.from(modal.querySelectorAll(
          'button:not([disabled]), [tabindex]:not([tabindex="-1"]), a[href], input:not([disabled])'
        )).filter(el => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !modal.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last || !modal.contains(document.activeElement)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    }

    function switchToRelatedActor(rel) {
      if (!rel || !rel.actor_id) return;
      openActorDetail({
        actor_id: rel.actor_id,
        name: rel.name,
        avatar: rel.avatar,
        intro: rel.intro,
        score: ''
      });
    }

    function playActorWork(work) {
      closeActorDetail();
      return openTheater(work);
    }

    function getRankChangeClass(change) {
      if (!change) return 'same';
      if (change.type === 1) return 'up';
      if (change.type === 2) return 'down';
      return 'same';
    }

    function onAvatarError(e) {
      e.target.src = '/assets/app-icon.png';
    }

    async function copyToClipboard(text, successMsg) {
      if (!text) return false;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
        } else if (typeof document !== 'undefined' && typeof document.createElement === 'function' && document.body) {
          const el = document.createElement('textarea');
          el.value = text;
          el.style.position = 'fixed';
          el.style.opacity = '0';
          document.body.appendChild(el);
          el.select();
          if (typeof document.execCommand === 'function') {
            document.execCommand('copy');
          }
          document.body.removeChild(el);
        }
        notify(successMsg || '已复制到剪贴板');
        return true;
      } catch (err) {
        console.warn('复制失败:', err);
        notify('复制失败，请手动选中文本复制');
        return false;
      }
    }

    async function copyDramaTitle() {
      const title = activeSeries.value?.series_title || '';
      if (!title) return;
      const ok = await copyToClipboard(title, `已复制剧名: 《${title}》`);
      if (ok) {
        titleCopied.value = true;
        clearTimeout(titleCopiedTimer);
        titleCopiedTimer = setTimeout(() => { titleCopied.value = false; }, 2000);
      }
    }

    const CHINESE_NUMS = {
      '零': 0, '〇': 0,
      '一': 1, '壹': 1,
      '二': 2, '两': 2, '兩': 2, '贰': 2, '貳': 2,
      '三': 3, '叁': 3, '參': 3,
      '四': 4, '肆': 4,
      '五': 5, '伍': 5,
      '六': 6, '陆': 6, '陸': 6,
      '七': 7, '柒': 7,
      '八': 8, '捌': 8,
      '九': 9, '玖': 9,
      '十': 10, '拾': 10
    };

    const ROMAN_NUMS = {
      'I': 1, 'II': 2, 'III': 3, 'IV': 4, 'V': 5,
      'VI': 6, 'VII': 7, 'VIII': 8, 'IX': 9, 'X': 10
    };

    function isChineseTen(ch) {
      return ch === '十' || ch === '拾';
    }

    function parseChineseNumber(str) {
      if (!str) return null;
      str = String(str).normalize('NFKC').trim();
      if (!str) return null;
      if (/^\d+$/.test(str)) return parseInt(str, 10);
      const upper = str.toUpperCase();
      if (ROMAN_NUMS[upper] !== undefined) return ROMAN_NUMS[upper];
      if (str === '一百' || str === '壹百') return 100;
      if (str.length === 1 && CHINESE_NUMS[str] !== undefined) return CHINESE_NUMS[str];
      if (str.length === 2) {
        if (isChineseTen(str[0])) {
          const ones = CHINESE_NUMS[str[1]];
          if (ones !== undefined && ones > 0 && ones < 10) return 10 + ones;
          return null;
        }
        if (isChineseTen(str[1])) {
          const tens = CHINESE_NUMS[str[0]];
          if (tens !== undefined && tens > 0 && tens < 10) return tens * 10;
          return null;
        }
      }
      if (str.length === 3 && isChineseTen(str[1])) {
        const tens = CHINESE_NUMS[str[0]];
        const ones = CHINESE_NUMS[str[2]];
        if (tens !== undefined && tens > 0 && tens < 10 && ones !== undefined && ones > 0 && ones < 10) {
          return tens * 10 + ones;
        }
        return null;
      }
      return null;
    }

    function cleanBaseTitle(raw) {
      if (!raw || typeof raw !== 'string') return '';
      let text = raw.trim();
      if (text.startsWith('《') && text.endsWith('》') && !text.slice(1, -1).includes('》')) {
        text = text.slice(1, -1).trim();
      }
      return text.replace(/^[\s:：·_—–\-~～、,，.。]+|[\s:：·_—–\-~～、,，.。]+$/g, '').trim();
    }

    const CN_NUM_CHARS = '0-9０-９零〇一二两兩三四五六七八九十百壹贰貳叁參肆伍陆陸柒捌玖拾';
    const BRACKET_WRAPPER_RE = /^\s*[（(【\[［〔][^）)】\]］〕]+[）)】\]］〕]\s*$/;

    const TIER1_SUFFIX_RE = new RegExp(`[（(【\\[［〔\\s:：·_—–\\-~～、之]*第\\s*([${CN_NUM_CHARS}]+)\\s*(?:季|部|期|辑)[）)】\\]］〕\\s]*$`, 'i');
    const TIER1_PREFIX_BRACKET_RE = new RegExp(`^\\s*[（(【\\[［〔]\\s*第\\s*([${CN_NUM_CHARS}]+)\\s*(?:季|部|期|辑)\\s*[）)】\\]］〕][\\s:：·_—–\\-~～、之]*`, 'i');
    const TIER1_PREFIX_RE = new RegExp(`^\\s*第\\s*([${CN_NUM_CHARS}]+)\\s*(?:季(?!度)|部(?![队长门落分署属下位件])|期(?![间末中初限望待刊货])|辑)[\\s:：·_—–\\-~～、之]*`, 'i');

    const TIER2_SUFFIX_RE = /[（(【\[［〔\s:：·_—–\-]*(?<![a-zA-Z])(?:Season|S)\s*([0-9０-９]+)[）)】\]］〕\s]*$/i;
    const TIER2_PREFIX_BRACKET_RE = /^\s*[（(【\[［〔]\s*(?:Season|S)\s*([0-9０-９]+)\s*[）)】\]］〕][\s:：·_—–\-~～、之]*/i;
    const TIER2_PREFIX_RE = /^\s*(?:Season|S)\s*([0-9０-９]+)(?![a-zA-Z0-9０-９])[\s:：·_—–\-~～、之]*/i;

    const TIER3_PATTERNS = [
      new RegExp(`[（(【\\[［〔]\\s*第?\\s*([${CN_NUM_CHARS}]+)\\s*(?:季|部|期|辑)\\s*[）)】\\]］〕]`, 'i'),
      /[（(【\[［〔]\s*(?:Season|S)\s*([0-9０-９]+)\s*[）)】\]］〕]/i,
      new RegExp(`第\\s*([${CN_NUM_CHARS}]+)\\s*(?:季(?!度)|部(?![队长门落分署属下位件])|期(?![间末中初限望待刊货])|辑)`, 'i'),
      /(?<![a-zA-Z])(?:Season|S)\s*([0-9０-９]+)(?![a-zA-Z0-9０-９])/i
    ];

    const TIER4_SUFFIX_RE = new RegExp(`[（(【\\[［〔\\s:：·_—–\\-~～、]*([${CN_NUM_CHARS}]+)\\s*(?:季|部|期|辑)[）)】\\]］〕\\s]*$`, 'i');
    const TIER4_PREFIX_BRACKET_RE = new RegExp(`^\\s*[（(【\\[［〔]\\s*([${CN_NUM_CHARS}]+)\\s*(?:季|部|期|辑)\\s*[）)】\\]］〕][\\s:：·_—–\\-~～、之]*`, 'i');
    const TIER4_PREFIX_SEP_RE = new RegExp(`^\\s*([${CN_NUM_CHARS}]+)\\s*(?:季|部|期|辑)[\\s:：·_—–\\-~～、]+之?`, 'i');
    const TIER4_PREFIX_ARABIC_RE = /^\s*([1-9１-９][0-9０-９]?)\s*季(?!度)[\s:：·_—–\-~～、之]*/;

    const TIER5_BRACKET_RE = new RegExp(`[（(【\\[［〔]\\s*([${CN_NUM_CHARS}ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+)\\s*[）)】\\]］〕]\\s*$`);
    const TIER5_UNICODE_ROMAN_RE = /[\s:：·_—–\-]*([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])\s*$/;
    const TIER5_ASCII_ROMAN_RE = /(?<![a-zA-Z0-9])[\s:：·_—–\-]*(II|III|IV|VI|VII|VIII|IX)\s*$/;
    const TIER5_BARE_DIGIT_RE = /(?<![a-zA-Z0-9０-９.。])[\s:：·_—–\-]*([1-9１-９])\s*$/;
    const TIER5_MID_DIGIT_RE = /^(.{2,}?)(?<![a-zA-Z0-9０-９.。])[\s]*([1-9１-９])\s*[:：·—–\-]\s*(.+)$/;

    function makeSeasonResult(base, num) {
      if (num && num > 0 && num <= 100 && base) {
        return { baseTitle: base, seasonNum: num, seasonLabel: `第${num}季`, isExplicit: true };
      }
      return null;
    }

    function parseSeasonInfo(rawTitle) {
      if (!rawTitle || typeof rawTitle !== 'string') {
        return { baseTitle: '', seasonNum: 1, seasonLabel: '第1季', isExplicit: false };
      }
      const title = rawTitle.trim();

      // Tier 1: Explicit 第<num><季|部|期|辑> at suffix or prefix
      let match = title.match(TIER1_SUFFIX_RE);
      if (match) {
        const res = makeSeasonResult(cleanBaseTitle(title.slice(0, match.index)), parseChineseNumber(match[1]));
        if (res) return res;
      }
      for (const re of [TIER1_PREFIX_BRACKET_RE, TIER1_PREFIX_RE]) {
        match = title.match(re);
        if (match) {
          const res = makeSeasonResult(cleanBaseTitle(title.slice(match[0].length)), parseChineseNumber(match[1]));
          if (res) return res;
        }
      }

      // Tier 2: Explicit Season <num> / S<num> at suffix or prefix
      match = title.match(TIER2_SUFFIX_RE);
      if (match) {
        const res = makeSeasonResult(cleanBaseTitle(title.slice(0, match.index)), parseChineseNumber(match[1]));
        if (res) return res;
      }
      for (const re of [TIER2_PREFIX_BRACKET_RE, TIER2_PREFIX_RE]) {
        match = title.match(re);
        if (match) {
          const res = makeSeasonResult(cleanBaseTitle(title.slice(match[0].length)), parseChineseNumber(match[1]));
          if (res) return res;
        }
      }

      // Tier 3: Explicit season marker in the middle of the title
      for (const re of TIER3_PATTERNS) {
        match = title.match(re);
        if (match) {
          const num = parseChineseNumber(match[1]);
          const before = title.slice(0, match.index);
          const after = title.slice(match.index + match[0].length);
          const beforeClean = cleanBaseTitle(before.replace(/之+$/, ''));
          const afterClean = cleanBaseTitle(after.replace(/^之+/, ''));
          const base = BRACKET_WRAPPER_RE.test(before) && afterClean
            ? afterClean
            : (beforeClean || afterClean);
          const res = makeSeasonResult(base, num);
          if (res) return res;
        }
      }

      // Tier 4: Unit without 第 (<num><季|部|期|辑>) at suffix or guarded prefix
      match = title.match(TIER4_SUFFIX_RE);
      if (match) {
        const rawBefore = title.slice(0, match.index);
        if (!/第\s*$/.test(rawBefore)) {
          const res = makeSeasonResult(cleanBaseTitle(rawBefore), parseChineseNumber(match[1]));
          if (res) return res;
        }
      }
      for (const re of [TIER4_PREFIX_BRACKET_RE, TIER4_PREFIX_SEP_RE, TIER4_PREFIX_ARABIC_RE]) {
        match = title.match(re);
        if (match) {
          const res = makeSeasonResult(cleanBaseTitle(title.slice(match[0].length)), parseChineseNumber(match[1]));
          if (res) return res;
        }
      }

      // Tier 5: Bracketed number / Roman numeral / bare single digit 1..9
      match = title.match(TIER5_BRACKET_RE);
      if (match && !/^[0０]/.test(match[1])) {
        const num = parseChineseNumber(match[1]);
        if (num && num >= 1 && num <= 99) {
          const res = makeSeasonResult(cleanBaseTitle(title.slice(0, match.index)), num);
          if (res) return res;
        }
      }
      for (const re of [TIER5_UNICODE_ROMAN_RE, TIER5_ASCII_ROMAN_RE, TIER5_BARE_DIGIT_RE]) {
        match = title.match(re);
        if (match) {
          const base = cleanBaseTitle(title.slice(0, match.index));
          if (base.length >= 2) {
            const res = makeSeasonResult(base, parseChineseNumber(match[1]));
            if (res) return res;
          }
        }
      }
      match = title.match(TIER5_MID_DIGIT_RE);
      if (match) {
        const base = cleanBaseTitle(match[1]);
        if (base.length >= 2) {
          const res = makeSeasonResult(base, parseChineseNumber(match[2]));
          if (res) return res;
        }
      }

      const cleaned = cleanBaseTitle(title) || title;
      return { baseTitle: cleaned, seasonNum: 1, seasonLabel: '第1季', isExplicit: false };
    }

    function normalizeBaseTitle(title) {
      return (title || '')
        .normalize('NFKC')
        .trim()
        .toLowerCase()
        .replace(/[《》]/g, '')
        .replace(/[—–]/g, '-')
        .replace(/[：:]/g, ':')
        .replace(/[，,]/g, ',')
        .replace(/[！!]/g, '!')
        .replace(/[？?]/g, '')
        .replace(/[“”"']/g, '')
        .replace(/\s+/g, '');
    }

    async function fetchRelatedSeasons(series) {
      if (!series || !series.series_title) {
        relatedSeasonsPromise = null;
        relatedSeasons.value = [];
        seriesBaseTitle.value = '';
        return;
      }
      const requestId = ++currentSeasonsRequest;
      const { baseTitle, seasonNum, seasonLabel, isExplicit } = parseSeasonInfo(series.series_title);
      seriesBaseTitle.value = baseTitle;

      const currentItem = {
        series_id: series.series_id,
        series_title: series.series_title,
        cover: series.cover,
        total: series.episodes?.length || series.total || series.episode_count || 0,
        social_info: series.social_info,
        tags: series.tags,
        seasonNum,
        seasonLabel,
        isExplicit
      };

      const normBase = normalizeBaseTitle(baseTitle);
      const cacheKey = normBase || baseTitle;
      const cached = seasonsCache.get(cacheKey);
      if (cached && Array.isArray(cached) && cached.length > 0 && cached.some(s => String(s.series_id) === String(currentItem.series_id))) {
        relatedSeasonsPromise = null;
        relatedSeasons.value = cached;
        return;
      }

      isCheckingSeasons.value = true;
      const task = (async () => {
        try {
          const res1 = await fetch(`/api/search?keyword=${encodeURIComponent(baseTitle)}&page=1`).then(r => r.json());
          if (requestId !== currentSeasonsRequest) return;
          let list = Array.isArray(res1?.results) ? [...res1.results] : [];

          if (res1?.hasMore && list.length >= 5) {
            try {
              const res2 = await fetch(`/api/search?keyword=${encodeURIComponent(baseTitle)}&page=2`).then(r => r.json());
              if (requestId === currentSeasonsRequest && Array.isArray(res2?.results)) {
                list = list.concat(res2.results);
              }
            } catch (_) {}
          }
          if (requestId !== currentSeasonsRequest) return;

          const seenIds = new Set();
          const exactBaseIds = new Set([currentItem.series_id]);
          const result = [];

          seenIds.add(currentItem.series_id);
          result.push(currentItem);

          for (const item of list) {
            if (!item || !item.series_id || seenIds.has(item.series_id)) continue;
            const parsed = parseSeasonInfo(item.series_title);
            const itemNormBase = normalizeBaseTitle(parsed.baseTitle);

            if (itemNormBase === normBase || (normBase.length >= 4 && itemNormBase.includes(normBase))) {
              seenIds.add(item.series_id);
              if (itemNormBase === normBase) exactBaseIds.add(item.series_id);
              result.push({
                series_id: item.series_id,
                series_title: item.series_title,
                cover: item.cover,
                total: Number(item.total || item.episode_count) || 0,
                social_info: item.social_info,
                tags: item.tags,
                seasonNum: parsed.seasonNum,
                seasonLabel: parsed.seasonLabel,
                isExplicit: parsed.isExplicit
              });
            }
          }

          // 必须严格按季升序排好序: 1, 2, 3, ..., N
          result.sort((a, b) => {
            if (a.seasonNum !== b.seasonNum) return a.seasonNum - b.seasonNum;
            if (a.isExplicit && !b.isExplicit) return -1;
            if (!a.isExplicit && b.isExplicit) return 1;
            const aExact = exactBaseIds.has(a.series_id);
            const bExact = exactBaseIds.has(b.series_id);
            if (aExact && !bExact) return -1;
            if (!aExact && bExact) return 1;
            return (b.total || 0) - (a.total || 0);
          });

          seasonsCache.set(cacheKey, result);
          relatedSeasons.value = result;
        } catch (err) {
          if (requestId !== currentSeasonsRequest) return;
          console.warn('获取系列各季失败:', err);
          relatedSeasons.value = [currentItem];
        } finally {
          if (requestId === currentSeasonsRequest) {
            isCheckingSeasons.value = false;
            relatedSeasonsPromise = null;
          }
        }
      })();
      relatedSeasonsPromise = task;
      return task;
    }

    function getNextSeason() {
      const currentId = String(activeSeries.value?.series_id || '');
      if (!currentId || !Array.isArray(relatedSeasons.value) || relatedSeasons.value.length <= 1) {
        return null;
      }
      const current = relatedSeasons.value.find(s => String(s?.series_id || '') === currentId);
      if (!current || !Number.isInteger(current.seasonNum)) {
        return null;
      }
      return relatedSeasons.value.find(
        s => s && String(s.series_id || '') !== currentId && s.seasonNum === current.seasonNum + 1
      ) || null;
    }

    const nextSeason = computed(() => getNextSeason());
    const hasNextEpisode = computed(() => activeEpisodes.value.some(ep => ep.vid_index === activeEpisodeIndex.value + 1));

    function playNextSeason(season, { autoAdvance = false } = {}) {
      if (!season || !season.series_id) return false;
      if (showSeasonsModal.value) closeSeasonsModal();
      if (showDramaDetailModal.value) closeDramaDetail();
      if (autoAdvance) lockControlsForAutoAdvance();
      const label = season.seasonLabel || '下一季';
      const title = season.series_title ? `：《${season.series_title}》` : '';
      notify(autoAdvance ? `本季已播完，自动切换至${label}${title}` : `切换至${label}${title}`);
      reportClientLog('INFO', `${autoAdvance ? '本季播放完成，自动' : '手动'}切换至下一季: ${label}${title} (seriesId=${season.series_id})`);
      openTheater(season, { autoAdvance, startFromFirst: true });
      return true;
    }

    function selectSeason(season) {
      if (!season || !season.series_id) return;
      if (season.series_id === activeSeries.value?.series_id) {
        closeSeasonsModal();
        return;
      }
      closeSeasonsModal();
      closeDramaDetail();
      sidebarTab.value = 'episodes';
      return openTheater(season);
    }

    function openSeasonsModal() {
      showSeasonsModal.value = true;
      if (typeof nextTick === 'function') {
        nextTick(() => {
          const modal = document?.querySelector?.('.seasons-modal');
          modal?.focus?.();
        });
      }
    }

    function closeSeasonsModal() {
      showSeasonsModal.value = false;
      keepPlayerFocus();
    }

    function onSeasonsModalKeydown(e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        closeSeasonsModal();
      }
    }

    function searchSeriesGlobally(keyword) {
      closeSeasonsModal();
      closeDramaDetail();
      leaveTheater();
      searchKeyword.value = keyword || seriesBaseTitle.value;
      handleSearch();
    }

    function openSeasonsModalFromDetail() {
      closeDramaDetail();
      openSeasonsModal();
    }

    // ================= 沉浸式剧场与播放逻辑 =================

    function resetPlayback() {
      bytevc2Session?.stop();
      bytevc2Session = null;
      bytevc2Fallback = null;
      bytevc2FallbackActive = false;
      runtimeHevcFallbackTriggered = false;
      lastNearEndPrefetch = 0;
      prefetchedMediaVid = '';
      stopDanmakuAnimation();
      danmakuKey = '';
      progressReady = false;
      pendingResumeSec = 0;
      lastSeekTarget = null;
      resetStallWatchdog();
      currentTime.value = 0;
      duration.value = 0;
      bufferedPercent.value = 0;
      isPlaying.value = false;
    }

    function leaveTheater() {
      theaterRequest++;
      currentSeasonsRequest++;
      relatedSeasonsPromise = null;
      isCheckingSeasons.value = false;
      unlockControls();
      saveProgressNow();
      if (videoEl.value && typeof videoEl.value.pause === 'function') videoEl.value.pause();
      resetPlayback();
      loadingSeries.value = false;
      isBuffering.value = false;
      videoErrorMessage.value = '';
      lastRequestedDrama = null;
      videoResolution.value = { width: 0, height: 0 };
      setControlsHidden(false);
      clearTimeout(controlsHideTimer);
      showDramaDetailModal.value = false;
      showSeasonsModal.value = false;
      sidebarTab.value = 'episodes';
      viewMode.value = 'catalog';
      if (navigator.mediaSession) { navigator.mediaSession.playbackState = 'none'; navigator.mediaSession.metadata = null; }
    }

    async function openTheater(drama, options = {}) {
      const request = ++theaterRequest;
      const autoAdvance = Boolean(options?.autoAdvance);
      const startFromFirst = Boolean(options?.startFromFirst ?? autoAdvance);
      releaseRightHold();
      if (autoAdvance) {
        lockControlsForAutoAdvance();
      } else {
        unlockControls();
        lastMouseX = -1;
        lastMouseY = -1;
      }
      lastRequestedDrama = drama;
      if (viewMode.value !== 'theater') {
        catalogScrollTop = window.scrollY || 0;
      }
      saveProgressNow();
      if (videoEl.value && typeof videoEl.value.pause === 'function') videoEl.value.pause();
      resetPlayback();
      videoResolution.value = { width: 0, height: 0 };
      streamRefreshTick.value = 0;
      videoErrorMessage.value = '';
      loadingSeries.value = true;
      isBuffering.value = true;
      activeEpisodes.value = [];
      activeEpisodeIndex.value = startFromFirst ? 1 : (Number(drama?.watched_index) || 1);
      isFavorited.value = false;
      relatedSeasonsPromise = null;
      relatedSeasons.value = [];
      seriesBaseTitle.value = '';
      sidebarTab.value = 'episodes';
      currentGroup.value = { start: 1, end: 30 };
      activeSeries.value = {
        series_id: String(drama?.series_id || ''),
        series_title: drama?.series_title || '加载中...',
        cover: drama?.cover || '',
        total: Number(drama?.episode_count || drama?.total) || 0,
        intro: drama?.description || drama?.intro || '',
        tags: Array.isArray(drama?.tags) ? drama.tags : [],
        social_info: drama?.social_info || null,
        celebrities: []
      };
      viewMode.value = 'theater';
      reportClientLog('INFO', `打开短剧剧场: 《${drama.series_title || ''}》(seriesId=${drama.series_id})`);
      try {
        const detail = await fetch(`/api/series/${encodeURIComponent(drama.series_id)}`).then(r => r.json());
        if (request !== theaterRequest) return;
        if (!detail || !Array.isArray(detail.episodes) || detail.episodes.length === 0) {
          throw new Error(detail?.error || '获取该短剧分集失败，请重试');
        }

        if (!detail.intro && drama?.description) {
          detail.intro = drama.description;
        }
        if ((!detail.tags || detail.tags.length === 0) && Array.isArray(drama?.tags)) {
          detail.tags = drama.tags;
        }
        loadingSeries.value = false;
        activeSeries.value = detail;
        fetchRelatedSeasons(detail);
        const watched = detail.saved_progress?.watched_indexes || [detail.saved_progress?.episode_index];
        watchedMap.value.set(detail.series_id, new Set(watched.filter(index => Number.isInteger(index) && index > 0)));
        activeEpisodes.value = detail.episodes;
        isFavorited.value = !!detail.is_favorite;

        // 计算初始选集分组
        const groups = episodeGroups.value;
        currentGroup.value = groups[0] || { start: 1, end: 30 };

        // 默认恢复上次观看进度或第一集
        let targetIndex = detail.episodes[0].vid_index;
        let resumeSec = 0;
        if (!startFromFirst && detail.saved_progress) {
          targetIndex = Number(detail.saved_progress.episode_index) || 1;
          resumeSec = Number(detail.saved_progress.position_sec) || 0;
        }

        if (!detail.episodes.some(ep => ep.vid_index === targetIndex)) {
          targetIndex = detail.episodes[0].vid_index;
          resumeSec = 0;
        }
        activeEpisodeIndex.value = targetIndex;
        showEpisodeOsd();
        resetStallWatchdog();
        loadDanmaku();
        // 定位所属分组
        const matchedGroup = groups.find(g => targetIndex >= g.start && targetIndex <= g.end);
        if (matchedGroup) currentGroup.value = matchedGroup;

        pendingResumeSec = resumeSec;

        await nextTick();
        keepPlayerFocus();
        if (videoEl.value) {
          videoEl.value.play().catch(e => {
            console.log('自动播放需要用户交互唤醒:', e.message);
            isBuffering.value = false;
            if (autoAdvance) {
              unlockControls();
              setControlsHidden(false);
            }
          });
        }
      } catch (err) {
        if (request !== theaterRequest) return;
        console.error('打开剧场失败:', err);
        loadingSeries.value = false;
        isBuffering.value = false;
        if (autoAdvance) {
          unlockControls();
          setControlsHidden(false);
        }
        videoErrorMessage.value = '加载剧集失败：' + (err.message || '请稍后重试') + '；若反复失败，可通过右上角菜单「更换设备信息」手动刷新设备后重试';
        notify('加载剧集失败: ' + err.message);
      }
    }

    function closeTheater() {
      releaseRightHold();
      leaveTheater();
      if (['history', 'favorites'].includes(currentTab.value)) loadCatalog();
      nextTick(() => window.scrollTo?.(0, catalogScrollTop));
    }

    function switchEpisode(ep) {
      if (activeEpisodeIndex.value === ep.vid_index) return;
      releaseRightHold();
      saveProgressNow();
      resetPlayback();
      videoErrorMessage.value = '';
      streamRefreshTick.value = 0;
      isBuffering.value = true;
      activeEpisodeIndex.value = ep.vid_index;
      showEpisodeOsd();
      loadDanmaku();
      currentTime.value = 0;



      nextTick(() => {
        if (videoEl.value) {
          videoEl.value.currentTime = 0;
          videoEl.value.play().catch(e => {
            console.log('播放被策略拦截，等待用户交互:', e.message);
            isBuffering.value = false;
          });
        }
        keepPlayerFocus();
      });
    }

    function playPrevEpisode() {
      if (activeEpisodeIndex.value <= 1) return;
      const prev = activeEpisodes.value.find(e => e.vid_index === activeEpisodeIndex.value - 1);
      if (prev) {
        // 同步分组
        const group = episodeGroups.value.find(g => prev.vid_index >= g.start && prev.vid_index <= g.end);
        if (group) currentGroup.value = group;
        switchEpisode(prev);
      }
    }

    function playNextEpisode() {
      const next = activeEpisodes.value.find(e => e.vid_index === activeEpisodeIndex.value + 1);
      if (next) {
        // 同步分组
        const group = episodeGroups.value.find(g => next.vid_index >= g.start && next.vid_index <= g.end);
        if (group) currentGroup.value = group;
        switchEpisode(next);
        return true;
      }
      const upcomingSeason = getNextSeason();
      if (upcomingSeason) {
        return playNextSeason(upcomingSeason, { autoAdvance: false });
      }
      return false;
    }

    function togglePlay() {
      if (!videoEl.value) return;
      if (videoEl.value.paused) {
        videoEl.value.play().catch(console.error);
      } else {
        videoEl.value.pause();
      }
      keepPlayerFocus();
    }

    // 以“最近一次主动 seek 的目标”为基准计算位移，避免 media 元素尚未完成上一次 seek 时反复定位到同一点。
    function seekToTime(target) {
      const video = videoEl.value;
      if (!video) return;
      if (Number.isFinite(duration.value) && duration.value > 0) {
        target = Math.max(0, Math.min(duration.value, target));
      } else {
        target = Math.max(0, target);
      }
      lastSeekTarget = target;
      lastSeekAt = Date.now();
      video.currentTime = target;
      currentTime.value = target;
      lastProgressAt = Date.now();
      lastProgressSec = target;
    }

    function seekByDelta(delta) {
      const video = videoEl.value;
      if (!video) return;
      // 连续按键间隔很短时沿用上一次目标，保证多次快退可以持续累加。
      const base = lastSeekTarget !== null && Date.now() - lastSeekAt < 1500
        ? lastSeekTarget
        : (Number(video.currentTime) || 0);
      seekToTime(base + delta);
    }

    function seekByClick(e) {
      if (!videoEl.value || !duration.value) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const clickX = e.clientX - rect.left;
      const targetPercent = Math.max(0, Math.min(1, clickX / rect.width));
      seekToTime(targetPercent * duration.value);
      keepPlayerFocus();
    }

    function changeSpeed(event) {
      if (videoEl.value) {
        videoEl.value.playbackRate = parseFloat(playbackRate.value);
      }
      event?.target?.blur?.();
      keepPlayerFocus();
    }

    function changeVolume(event) {
      if (videoEl.value) {
        videoEl.value.volume = parseFloat(volume.value);
        isMuted.value = (videoEl.value.volume === 0);
        videoEl.value.muted = isMuted.value;
      }
      event?.target?.blur?.();
      keepPlayerFocus();
    }

    function toggleMute() {
      if (!videoEl.value) return;
      isMuted.value = !isMuted.value;
      savePreferences({ isMuted: isMuted.value });
      videoEl.value.muted = isMuted.value;
      keepPlayerFocus();
    }

    // 画面自适应模式: 'contain' (完整居中) | 'cover' (铺满视口)
    const fitMode = ref('contain');
    function toggleFitMode() {
      fitMode.value = fitMode.value === 'contain' ? 'cover' : 'contain';
      savePreferences({ fitMode: fitMode.value });
      keepPlayerFocus();
    }

    // 单击播放/暂停，双击切换全屏 (250ms 消抖防冲突)
    let videoClickTimer = null;
    function handleVideoClick() {
      if (videoClickTimer) {
        clearTimeout(videoClickTimer);
        videoClickTimer = null;
        toggleFullscreen();
      } else {
        videoClickTimer = setTimeout(() => {
          videoClickTimer = null;
          togglePlay();
        }, 250);
      }
    }

    function toggleFullscreen() {
      if (!videoEl.value) return;
      if (!document.fullscreenElement) {
        const target = videoEl.value.closest?.('.player-container') || videoEl.value;
        target.requestFullscreen().catch(err => {
          notify('全屏模式调用失败: ' + err.message);
        });
      } else {
        document.exitFullscreen().catch(console.error);
      }
      keepPlayerFocus();
    }

    async function toggleFavCurrent() {
      if (!activeSeries.value) return;
      try {
        const res = await fetch('/api/favorites/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            series_id: activeSeries.value.series_id,
            series_title: activeSeries.value.series_title,
            cover: activeSeries.value.cover,
            episode_count: activeSeries.value.total
          })
        }).then(r => r.json());
        if (res.error) throw new Error(res.error);
        isFavorited.value = !!res.is_favorite;
      } catch (err) {
        console.error('收藏切换失败:', err);
        notify('收藏保存失败，请稍后重试');
      } finally {
        keepPlayerFocus();
      }
    }

    // ================= 播放器事件回调 =================

    function onPlay(event) {
      if (event && event.target !== videoEl.value) return;
      isPlaying.value = true;
      loadDanmaku();
      startDanmakuAnimation();
      danmakuEngine?.play?.();
      markWatched(activeEpisodeIndex.value);
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing';
      isBuffering.value = false;
      notePlaybackProgress();
      // play 事件只代表播放指令生效，不能等同于首帧/元数据已就绪，避免排障时误判。
      reportClientLog('INFO', `播放器起播: 《${activeSeries.value?.series_title || ''}》 第 ${activeEpisodeIndex.value} 集, playEventOnly=true, duration=${duration.value}, readyState=${videoEl.value?.readyState ?? 'n/a'}`);
      // resetControlsTimer 会按静默期决定是否唤醒控件：自动连播切集静默期内保持隐藏，用户主动起播则正常唤醒。
      resetControlsTimer();
    }

    function checkVideoDimensionsFallback(video) {
      if (!video || !hevcSupported.value || runtimeHevcFallbackTriggered) return false;
      if (bytevc2Session || bytevc2FallbackActive) return false;
      if (typeof video.videoWidth !== 'number' || typeof video.videoHeight !== 'number') return false;
      if ((video.videoWidth > 0 && video.videoHeight > 0) || !(Number(video.duration) > 0)) return false;
      runtimeHevcFallbackTriggered = true;
      if (Number(video.currentTime) > 0) pendingResumeSec = Number(video.currentTime);
      isBuffering.value = true;
      reportClientLog('WARN', '检测到视频画面尺寸为 0x0，当前环境可能不支持 HEVC 解码，自动切换至兼容片源或转码播放');
      hevcSupported.value = false;
      prefetchedMediaVid = '';
      if (typeof nextTick === 'function') {
        nextTick(() => {
          videoEl.value?.play?.().catch(() => {});
        });
      }
      return true;
    }

    function onCanPlay(event) {
      if (event && event.target !== videoEl.value) return;
      if (checkVideoDimensionsFallback(videoEl.value)) return;
      isBuffering.value = false;
      if (videoEl.value?.videoWidth && videoEl.value?.videoHeight) {
        videoResolution.value = {
          width: videoEl.value.videoWidth,
          height: videoEl.value.videoHeight
        };
      }
    }

    function onPause(event) {
      if (event && event.target !== videoEl.value) return;
      isPlaying.value = false;
      danmakuEngine?.pause?.();
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused';
      saveProgressNow();
      // 自动连播切集间隙旧 video 可能触发 pause，锁存在期间不唤醒控件。
      if (!autoAdvanceControlsLocked) setControlsHidden(false);
      clearTimeout(controlsHideTimer);
    }

    function onLoadedMetadata(event) {
      if (event && event.target !== videoEl.value) return;
      if (videoEl.value) {
        progressReady = true;
        duration.value = videoEl.value.duration || 0;
        if (duration.value > 0) {
          // 元数据到达后交由基于播放进度的看门狗接管，首帧阶段的计时与预算作废。
          initialLoadStartedAt = 0;
          initialLoadRetries = 0;
          initialLoadNotified = false;
          lastBufferedEnd = 0;
          lastProgressAt = Date.now();
        }
        if (videoEl.value.videoWidth && videoEl.value.videoHeight) {
          videoResolution.value = {
            width: videoEl.value.videoWidth,
            height: videoEl.value.videoHeight
          };
        }
        videoEl.value.volume = Number(volume.value);
        videoEl.value.muted = isMuted.value;
        if (navigator.mediaSession && typeof MediaMetadata !== 'undefined') {
          navigator.mediaSession.metadata = new MediaMetadata({ title: `${activeSeries.value?.series_title || ''} · 第 ${activeEpisodeIndex.value} 集`, artist: '红果开源播放器' });
        }
        reportClientLog('INFO', `视频元数据解析就绪: 《${activeSeries.value?.series_title || ''}》 第 ${activeEpisodeIndex.value} 集, 时长=${formatTime(duration.value)}, 画面=${videoEl.value.videoWidth || 0}x${videoEl.value.videoHeight || 0}`);
        videoEl.value.playbackRate = parseFloat(playbackRate.value);
        if (pendingResumeSec > 0 && pendingResumeSec < duration.value) {
          try {
            videoEl.value.currentTime = pendingResumeSec;
            danmakuEngine?.seek?.();
          } catch (e) {
            console.warn('恢复历史播放位置失败:', e);
          }
        }
        pendingResumeSec = 0;
      }
    }

    function maybePrefetchNextMedia(remaining) {
      if (viewMode.value !== 'theater' || !isPlaying.value || loadingSeries.value) return;
      const shouldPrefetch = currentTime.value >= 2 || (Number.isFinite(remaining) && remaining > 0 && remaining <= 45);
      if (!shouldPrefetch) return;
      const next = activeEpisodes.value.find(ep => ep.vid_index === activeEpisodeIndex.value + 1);
      if (!next?.vid || prefetchedMediaVid === String(next.vid)) return;
      const vid = String(next.vid);
      prefetchedMediaVid = vid;
      const query = hevcSupported.value ? '' : '?hevc=0';
      fetch(`/api/prefetch-media/${encodeURIComponent(vid)}${query}`, { method: 'POST' })
        .then(res => { if (res && !res.ok && prefetchedMediaVid === vid) prefetchedMediaVid = ''; })
        .catch(() => { if (prefetchedMediaVid === vid) prefetchedMediaVid = ''; });
    }

    function onTimeUpdate(event) {
      if (isScrubbing.value) return;
      if (event && event.target !== videoEl.value) return;
      if (videoEl.value) {
        currentTime.value = videoEl.value.currentTime || 0;
        notePlaybackProgress();
        const rate = Number(videoEl.value.playbackRate) || 1;
        const remaining = (duration.value - currentTime.value) / rate;
        maybePrefetchNextMedia(remaining);
        if (isPlaying.value && Number.isFinite(remaining) && remaining > 0 && remaining <= 45 && Date.now() - lastNearEndPrefetch >= 20000) {
          const next = activeEpisodes.value.find(ep => ep.vid_index === activeEpisodeIndex.value + 1);
          if (next?.vid) {
            lastNearEndPrefetch = Date.now();
            const query = hevcSupported.value ? '' : '?hevc=0';
            fetch(`/api/prefetch/${encodeURIComponent(next.vid)}${query}`, { method: 'POST' }).catch(() => {});
          }
        }
        // 计算缓冲进度
        if (videoEl.value.buffered.length > 0 && duration.value > 0) {
          const bufferedEnd = videoEl.value.buffered.end(videoEl.value.buffered.length - 1);
          bufferedPercent.value = Math.min(100, (bufferedEnd / duration.value) * 100);
        }
      }
    }

    function onEnded(event) {
      if (event && event.target !== videoEl.value) return;
      // 仅当确实存在下一集时才上锁；末集若存在下一季则无缝切换，否则保持原行为。
      const hasNext = activeEpisodes.value.some(ep => ep.vid_index === activeEpisodeIndex.value + 1);
      if (hasNext) {
        console.log('[Player] 本集播放完成，正在无感自动切入下一集...');
        lockControlsForAutoAdvance();
        playNextEpisode();
        return;
      }
      const upcomingSeason = getNextSeason();
      if (upcomingSeason) {
        console.log('[Player] 本季播放完成，正在无感自动切入下一季...');
        playNextSeason(upcomingSeason, { autoAdvance: true });
        return;
      }
      if (isCheckingSeasons.value && relatedSeasonsPromise) {
        const snapshotRequest = theaterRequest;
        const snapshotSeriesId = String(activeSeries.value?.series_id || '');
        const snapshotEpisodeIndex = activeEpisodeIndex.value;
        relatedSeasonsPromise.then(() => {
          if (viewMode.value !== 'theater') return;
          if (theaterRequest !== snapshotRequest) return;
          if (String(activeSeries.value?.series_id || '') !== snapshotSeriesId) return;
          if (activeEpisodeIndex.value !== snapshotEpisodeIndex) return;
          if (isPlaying.value) return;
          const lateNext = getNextSeason();
          if (lateNext) {
            console.log('[Player] 系列各季加载完成，正在无感自动切入下一季...');
            playNextSeason(lateNext, { autoAdvance: true });
          } else {
            unlockControls();
            setControlsHidden(false);
          }
        }).catch(() => {});
        return;
      }
      console.log('[Player] 本集播放完成，已到达末集');
      unlockControls();
    }

    async function onVideoError(e) {
      isBuffering.value = false;
      if (e?.target && e.target !== videoEl.value) return;
      if (loadingSeries.value) return;
      if (bytevc2Session && bytevc2Fallback) { bytevc2Fallback(); return; }
      const code = videoEl.value?.error?.code;
      const message = videoEl.value?.error?.message || '';
      if (bytevc2FallbackActive) {
        reportClientLog('ERROR', `ByteVC2 完整转换播放失败: code=${code}, message=${message}`);
        videoErrorMessage.value = 'ByteVC2 视频转换或播放失败，请重试本集';
        return;
      }
      if (code !== 4) reportClientLog('ERROR', `播放器解码/渲染报错: code=${code}, message=${message}`);
      if (code === 3) {
        videoErrorMessage.value = '视频解码失败；请重试或更换分集，Windows 用户请确认已安装 HEVC 视频扩展';
      } else if (code === 4) {
        videoErrorMessage.value = '视频源加载或格式异常；请检查网络/代理设置，或重试切换分集';
        const streamUrl = currentStreamUrl.value;
        const currentEpIndex = activeEpisodeIndex.value;
        if (streamUrl) {
          try {
            const probeRes = await fetch(streamUrl, {
              method: 'GET',
              headers: { Range: 'bytes=0-0' }
            });
            if (!probeRes.ok && activeEpisodeIndex.value === currentEpIndex) {
              const errData = await probeRes.json().catch(() => null);
              if (activeEpisodeIndex.value !== currentEpIndex || currentStreamUrl.value !== streamUrl) return;
              if (errData?.code !== 'BYTEVC2_PROGRESSIVE') reportClientLog('ERROR', `播放器解码/渲染报错: code=${code}, message=${message}`);
              if (errData?.code === 'BYTEVC2_PROGRESSIVE' && window.Bytevc2Stream?.supported() && Number(errData.duration) > 0) {
                videoErrorMessage.value = '';
                isBuffering.value = true;
                const video = videoEl.value;
                const progressiveUrl = streamUrl.replace(/([?&])mse=1(?=&|$)/, '$1mse=stream');
                bytevc2Session?.stop();
                bytevc2Fallback = () => {
                  if (video !== videoEl.value || currentStreamUrl.value !== streamUrl) return;
                  reportClientLog('WARN', 'ByteVC2 分片播放失败，回退至完整转换');
                  const position = video.currentTime || 0;
                  pendingResumeSec = position;
                  bytevc2Session?.stop();
                  bytevc2Session = null;
                  bytevc2Fallback = null;
                  bytevc2FallbackActive = true;
                  video.src = streamUrl.replace(/([?&])mse=1(?=&|$)/, '$1mse=buffered');
                  video.load();
                  video.play().catch(() => {});
                };
                try {
                  bytevc2Session = window.Bytevc2Stream.start(video, progressiveUrl, Number(errData.duration), bytevc2Fallback);
                } catch (_) { bytevc2Fallback(); return; }
                video.play().catch(() => {});
              } else if (errData?.code === 'EMPTY_RESPONSE' || /返回空响应/.test(errData?.error || '')) {
                videoErrorMessage.value = '上游接口返回空响应，可能是当前设备鉴权受限；请稍后重试，或通过右上角菜单「更换设备信息」手动刷新设备后重试';
              } else if (errData?.code === 'RATE_LIMIT_COOLDOWN' || /风控冷却/.test(errData?.error || '')) {
                // 上游限流是按设备/通道维度的 60s 窗口，换设备或反复切集会制造新请求、延长限流。
                // 提示用户等待自动恢复，而不是诱导其狂点重试。
                videoErrorMessage.value = (errData?.fallbackCode === 'MISSING_MODEL' || errData?.fallbackCode === 'QUALITY_UNAVAILABLE')
                  ? '主通道被上游限流，备用通道也没有当前环境可直接解码的片源（仅 HEVC / ByteVC2）；请切换其他分集或稍后重试'
                  : '上游风控冷却中，约 1 分钟后自动恢复；请稍候，期间不必反复换设备或切换分集';
              } else if (errData?.code === 'DEVICE_REGISTRATION_FAILED' || /匿名播放设备注册失败|ERR_NETWORK/i.test(errData?.error || '')) {
                videoErrorMessage.value = '播放设备注册受阻（ERR_NETWORK）；请检查网络连接、代理软件（Clash/去广告规则）或 DNS 设置';
                reportClientLog('WARN', '播放器源探测提示: 设备注册受阻（ERR_NETWORK），已展示网络/代理排查指引');
              } else if (errData?.code === 'SECURITY_BLOCKED') {
                videoErrorMessage.value = '视频源地址未通过安全检查；请切换分集重试';
              } else if (errData?.code === 'UNSUPPORTED_BYTEVC2') {
                videoErrorMessage.value = '本集使用 ByteVC2 编码，当前播放器暂不支持';
              } else if (errData?.code === 'MISSING_MODEL' || errData?.code === 'QUALITY_UNAVAILABLE') {
                // 备用通道也不再有兼容片源：通常是本机不能硬解 HEVC、而转码又没生效。
                videoErrorMessage.value = '本集只有 HEVC / ByteVC2 片源，当前环境无法直接解码，本地转码未生效；请确认安装包内的 ffmpeg 可用，或切换其他分集';
              } else if (errData?.code === 'UNSUPPORTED_HEVC') {
                videoErrorMessage.value = errData.error || '当前设备不支持 HEVC (H.265) 硬件解码，且本集暂无兼容片源';
              } else if (errData?.code === 'BYTEVC2_TRANSCODER_UNAVAILABLE' || errData?.code === 'BYTEVC2_TRANSCODE_FAILED') {
                videoErrorMessage.value = errData.error || 'ByteVC2 视频转换失败，请重试';
              } else if (errData?.code === 'CDN_REDIRECT') {
                if (cdnRedirectRetries < CDN_REDIRECT_MAX_RETRIES) {
                  cdnRedirectRetries++;
                  reportClientLog('WARN', `片源地址跳转(302)，自动刷新重试 ${cdnRedirectRetries}/${CDN_REDIRECT_MAX_RETRIES}`);
                  reloadCurrentStream();
                } else {
                  videoErrorMessage.value = '片源地址跳转异常，自动重试未恢复；请点击“重试本集”或切换分集';
                }
              } else if (errData?.error) {
                videoErrorMessage.value = `${errData.error}；请检查网络或重试切换分集`;
              }
            } else if (probeRes.ok && activeEpisodeIndex.value === currentEpIndex) {
              reportClientLog('ERROR', `播放器解码/渲染报错: code=${code}, message=${message}`);
            }
          } catch (_) {
            if (activeEpisodeIndex.value === currentEpIndex && typeof navigator !== 'undefined' && navigator.onLine === false) {
              videoErrorMessage.value = '网络连接已断开，请检查网络设置后重试';
            }
          }
        }
      } else if (code === 2) {
        videoErrorMessage.value = '视频流读取中断（网络或取流异常）；请点击“重试本集”或切换分集';
      } else {
        videoErrorMessage.value = '视频加载失败，请检查网络后重试';
      }
    }

    function notePlaybackProgress() {
      const t = Number(videoEl.value?.currentTime) || 0;
      if (t > lastProgressSec + 0.05) {
        lastProgressSec = t;
        lastProgressAt = Date.now();
        stallRetries = 0;
        stallNotified = false;
      } else if (lastProgressAt === 0) {
        lastProgressAt = Date.now();
      }
    }

    function resetStallWatchdog() {
      lastProgressAt = 0;
      lastProgressSec = 0;
      lastBufferedEnd = 0;
      stallRetries = 0;
      stallNotified = false;
      initialLoadRetries = 0;
      initialLoadNotified = false;
      initialLoadStartedAt = Date.now();
      cdnRedirectRetries = 0;
    }

    function checkPlaybackStall() {
      if (viewMode.value !== 'theater' || !isPlaying.value || isScrubbing.value || videoErrorMessage.value || loadingSeries.value) return;
      const video = videoEl.value;
      if (!video || bytevc2Session || bytevc2FallbackActive) return;

      // 首帧加载阶段：loadedmetadata 尚未到达，duration 仍为 0，无法用播放进度判断停滞。
      if (!Number.isFinite(duration.value) || duration.value <= 0) {
        if (!initialLoadStartedAt) return;
        const waitedMs = Date.now() - initialLoadStartedAt;
        if (waitedMs < INITIAL_LOAD_TIMEOUT_MS) return;
        let bufferedEnd = 0;
        try {
          if (video.buffered && video.buffered.length > 0) {
            bufferedEnd = Number(video.buffered.end(video.buffered.length - 1)) || 0;
          }
        } catch (_) {}
        if (bufferedEnd > lastBufferedEnd + 0.5) {
          lastBufferedEnd = bufferedEnd;
          initialLoadStartedAt = Date.now();
          return;
        }
        const context = `phase=initial, ep=${activeEpisodeIndex.value}, buffered=${bufferedEnd.toFixed(1)}, `
          + `readyState=${video.readyState ?? 'n/a'}, networkState=${video.networkState ?? 'n/a'}, `
          + `err=${video.error?.code ?? 'none'}, duration=${duration.value}, waitedMs=${waitedMs}`;
        if (initialLoadRetries >= INITIAL_LOAD_MAX_RETRIES) {
          if (!initialLoadNotified) {
            initialLoadNotified = true;
            reportClientLog('ERROR', `首帧加载停滞，自动重试已达上限，停止重试: ${context}`);
            videoErrorMessage.value = '视频长时间无法加载，自动重试未恢复；请点击“重试本集”或切换分集';
          }
          return;
        }
        initialLoadRetries++;
        reportClientLog('WARN', `首帧加载停滞，自动重试 ${initialLoadRetries}/${INITIAL_LOAD_MAX_RETRIES}: ${context}`);
        showOSD(`视频加载停滞，自动重试 ${initialLoadRetries}/${INITIAL_LOAD_MAX_RETRIES}`);
        initialLoadStartedAt = Date.now();
        reloadCurrentStream();
        return;
      }

      if (video.paused) return;
      const stalledMs = Date.now() - lastProgressAt;
      if (lastProgressAt === 0 || stalledMs < STALL_TIMEOUT_MS) return;
      // 缓冲末端仍在增长时属于正常慢速加载，不触发重试；缓冲不动且进度不动才是卡死。
      let bufferedEnd = 0;
      try {
        if (video.buffered && video.buffered.length > 0) {
          bufferedEnd = Number(video.buffered.end(video.buffered.length - 1)) || 0;
        }
      } catch (_) {}
      if (bufferedEnd > lastBufferedEnd + 0.5) {
        lastBufferedEnd = bufferedEnd;
        lastProgressAt = Date.now();
        return;
      }
      const position = Number(video.currentTime) || 0;
      const context = `ep=${activeEpisodeIndex.value}, pos=${position.toFixed(1)}/${Number(duration.value).toFixed(1)}, buffered=${bufferedEnd.toFixed(1)}, readyState=${video.readyState ?? 'n/a'}, networkState=${video.networkState ?? 'n/a'}, err=${video.error?.code ?? 'none'}, stalledMs=${stalledMs}`;
      if (stallRetries >= STALL_MAX_RETRIES) {
        if (!stallNotified) {
          stallNotified = true;
          reportClientLog('ERROR', `播放停滞，自动重试已达上限，停止重试: ${context}`);
          videoErrorMessage.value = '播放长时间停滞，自动重试未恢复；请点击“重试本集”或切换分集';
        }
        return;
      }
      stallRetries++;
      reportClientLog('WARN', `播放停滞，自动重试 ${stallRetries}/${STALL_MAX_RETRIES}: ${context}`);
      showOSD(`播放停滞，自动重试 ${stallRetries}/${STALL_MAX_RETRIES}`);
      lastProgressAt = Date.now();
      lastProgressSec = position;
      if (position > 0) pendingResumeSec = position;
      reloadCurrentStream();
    }

    function reloadCurrentStream() {
      bytevc2Session?.stop();
      bytevc2Session = null;
      bytevc2Fallback = null;
      bytevc2FallbackActive = false;
      videoErrorMessage.value = '';
      lastSeekTarget = null;
      streamRefreshTick.value++;
      if (videoEl.value) {
        videoEl.value.load();
        videoEl.value.play().catch(console.error);
      }
    }

    function retryCurrentEpisode() {
      if (activeEpisodes.value.length === 0 && lastRequestedDrama) {
        return openTheater(lastRequestedDrama);
      }
      resetStallWatchdog();
      reloadCurrentStream();
    }

    // ================= 辅助工具方法 =================

    function formatTime(seconds) {
      const s = Math.floor(seconds || 0);
      const m = Math.floor(s / 60);
      const rem = s % 60;
      return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    }

    function markWatched(index) {
      if (!activeSeries.value) return;
      const sid = activeSeries.value.series_id;
      if (!watchedMap.value.has(sid)) {
        watchedMap.value.set(sid, new Set());
      }
      watchedMap.value.get(sid).add(index);
    }

    function isEpisodeWatched(index) {
      if (!activeSeries.value) return false;
      const set = watchedMap.value.get(activeSeries.value.series_id);
      return set ? set.has(index) : false;
    }

    function saveProgressNow() {
      if (!activeSeries.value || !progressReady || viewMode.value !== 'theater') return;
      const curEp = activeEpisodes.value.find(e => e.vid_index === activeEpisodeIndex.value);
      fetch('/api/progress', {
        keepalive: true,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          series_id: activeSeries.value.series_id,
          series_title: activeSeries.value.series_title,
          cover: activeSeries.value.cover,
          episode_index: activeEpisodeIndex.value,
          vid: curEp?.vid || '',
          position_sec: currentTime.value,
          duration_sec: duration.value,
          watched_indexes: [...(watchedMap.value.get(activeSeries.value.series_id) || [])]
        })
      }).then(async response => {
        if (!response.ok) {
          let detail = '';
          try {
            const payload = await response.json();
            if (payload && typeof payload.error === 'string' && payload.error) detail = payload.error;
          } catch (_) {}
          throw new Error(detail || `请求失败 (${response.status})`);
        }
      }).catch(err => notify(`观看进度保存失败：${err?.message || '网络异常，请稍后重试'}`));
    }

    function onImageError(e) {
      e.target.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400" viewBox="0 0 300 400"><rect fill="%23222" width="100%" height="100%"/><text fill="%23777" font-size="20" font-family="sans-serif" x="50%" y="50%" text-anchor="middle">暂无封面</text></svg>';
    }

    // ================= 键盘快捷键监听与焦点管理 =================

    // 右键短按快进 5 秒；按住约 0.3 秒进入 2 倍速，累计超过 5 秒升级到 3 倍速；松开后恢复用户设定的倍速。
    const RIGHT_HOLD_DELAY_MS = 300;
    const RIGHT_HOLD_3X_DELAY_MS = 5000;
    const RIGHT_HOLD_RATE = 2;
    const RIGHT_HOLD_3X_RATE = 3;
    const isFastForwardHold = ref(false);
    const holdRate = ref(0); // 0 表示未加速，否则为当前临时的 2x / 3x
    let rightHoldTimer = null;
    let rightHold3xTimer = null;
    let rightHoldActive = false;
    let rightKeyDownTracked = false;

    function isArrowRight(e) {
      return e?.code === 'ArrowRight' || e?.key === 'ArrowRight';
    }

    function restoreHoldRate() {
      if (videoEl.value) videoEl.value.playbackRate = Number(playbackRate.value) || 1;
    }

    function cancelRightHold() {
      if (rightHoldTimer !== null) {
        clearTimeout(rightHoldTimer);
        rightHoldTimer = null;
      }
      if (rightHold3xTimer !== null) {
        clearTimeout(rightHold3xTimer);
        rightHold3xTimer = null;
      }
      const wasActive = rightHoldActive;
      rightHoldActive = false;
      rightKeyDownTracked = false;
      isFastForwardHold.value = false;
      holdRate.value = 0;
      return wasActive;
    }

    function beginRightHold() {
      // 浏览器长按会自动重复 keydown；只在首次按下时启动计时，避免反复重置阈值。
      if (rightHoldTimer !== null || rightHold3xTimer !== null || rightHoldActive || rightKeyDownTracked) return;
      rightKeyDownTracked = true;
      rightHoldTimer = setTimeout(() => {
        rightHoldTimer = null;
        rightHoldActive = true;
        isFastForwardHold.value = true;
        holdRate.value = RIGHT_HOLD_RATE;
        if (videoEl.value) videoEl.value.playbackRate = RIGHT_HOLD_RATE;
        showOSD('2 倍速播放 · 松开恢复');
      }, RIGHT_HOLD_DELAY_MS);
      // 从按下开始累计 5 秒，升级到 3 倍速；重复 keydown 不会重置该计时。
      rightHold3xTimer = setTimeout(() => {
        rightHold3xTimer = null;
        if (!rightHoldActive) return;
        holdRate.value = RIGHT_HOLD_3X_RATE;
        if (videoEl.value) videoEl.value.playbackRate = RIGHT_HOLD_3X_RATE;
        showOSD('3 倍速播放 · 松开恢复');
      }, RIGHT_HOLD_3X_DELAY_MS);
    }

    function releaseRightHold() {
      if (cancelRightHold()) restoreHoldRate();
    }

    function handleKeyUp(e) {
      // 只处理被本播放器接管的 keydown；输入框等场景忽略 keydown 后不能被 keyup 误触发。
      if (!isArrowRight(e) || !rightKeyDownTracked) return;
      if (rightHoldTimer !== null) {
        // 短按保留原有快进 5 秒行为；同时清掉尚未触发的 5 秒升级计时。
        cancelRightHold();
        seekByDelta(5);
        showOSD('快进 5 秒');
        return;
      }
      if (cancelRightHold()) {
        restoreHoldRate();
        showOSD('已恢复正常速度');
      }
    }

    function handleWindowBlur() {
      // 切走窗口时可能收不到 keyup，必须兜底恢复倍速。
      releaseRightHold();
    }

    function keepPlayerFocus() {
      if (viewMode.value !== 'theater') return;
      const container = document.querySelector?.('.player-container');
      if (container && document.activeElement !== container) {
        container.focus?.({ preventScroll: true });
      }
    }

    function isTextEditingTarget(target) {
      if (!target) return false;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      if (tag === 'TEXTAREA') return true;
      if (tag === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(target.type)) return true;
      return false;
    }

    const canSaveFrames = typeof window.saveFrameBurst === 'function';
    let capturing = false;
    async function captureFrames() {
      if (capturing) return;
      const video = videoEl.value;
      if (!video?.videoWidth || !video.videoHeight || video.readyState < 2 || video.seeking) {
        notify('画面尚未就绪，请稍后再试');
        return;
      }
      const episode = activeEpisodeIndex.value;
      // MediaSource 的 blob URL 不能重复读取，改用对应的分片 MP4 地址。
      const url = bytevc2Session
        ? currentStreamUrl.value.replace(/([?&])mse=1(?=&|$)/, '$1mse=stream')
        : video.currentSrc;
      capturing = true;
      try {
        notify('正在连拍…');
        const frames = await window.captureFrameBurst(video, url);
        const count = await window.saveFrameBurst(episode, frames);
        notify(`已保存 ${count} 张到「图片/hongguo」`);
      } catch (error) {
        console.error('连拍失败', error);
        notify('连拍失败，请检查图片目录权限和磁盘空间');
      } finally {
        capturing = false;
      }
    }

    function handleKeyDown(e) {
      if (isTextEditingTarget(e.target)) return;
      if (e.target?.tagName === 'SELECT') return;

      if ((e.code === 'Escape' || e.key === 'Escape') && showSpeedMenu.value) { showSpeedMenu.value = false; e.preventDefault(); return; }
      if (e.code === 'Escape' || e.key === 'Escape') {
        if (showAppMenu.value) {
          e.preventDefault();
          closeAppMenu();
          return;
        }
        if (showShortcutsModal.value) {
          e.preventDefault();
          closeShortcutsModal();
          return;
        }
        if (showAboutModal.value) {
          e.preventDefault();
          closeAboutModal();
          return;
        }
        if (showDramaDetailModal.value) {
          e.preventDefault();
          closeDramaDetail();
          return;
        }
        if (showSeasonsModal.value) {
          e.preventDefault();
          closeSeasonsModal();
          return;
        }
        if (activeActor.value) {
          e.preventDefault();
          closeActorDetail();
          return;
        }
      }

      if (viewMode.value === 'theater') {
        if (canSaveFrames && e.key?.toLowerCase() === 'p') {
          if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || e.repeat ||
              showAppMenu.value || showShortcutsModal.value || showAboutModal.value ||
              showDramaDetailModal.value || showSeasonsModal.value || activeActor.value) return;
          e.preventDefault();
          captureFrames();
          return;
        }
        unlockControls();
        resetControlsTimer();
        const isSpace = e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar' || e.key?.toLowerCase() === 'k';
        if (isSpace) {
          e.preventDefault();
          e.target?.blur?.();
          togglePlay();
          showOSD(videoEl.value?.paused ? '已暂停' : '继续播放');
        } else if (e.code === 'ArrowUp' || e.code === 'PageUp' || e.key === 'ArrowUp' || e.key === 'PageUp') {
          e.preventDefault();
          e.target?.blur?.();
          playPrevEpisode();
        } else if (e.code === 'ArrowDown' || e.code === 'PageDown' || e.key === 'ArrowDown' || e.key === 'PageDown') {
          e.preventDefault();
          e.target?.blur?.();
          playNextEpisode();
        } else if (e.code === 'ArrowLeft' || e.key === 'ArrowLeft') {
          e.preventDefault();
          seekByDelta(-5);
          showOSD('快退 5 秒');
        } else if (isArrowRight(e)) {
          e.preventDefault();
          beginRightHold();
        } else if (e.key?.toLowerCase() === 'm') {
          e.preventDefault();
          toggleMute();
          showOSD(isMuted.value ? '静音' : '开启声音');
        } else if (e.key?.toLowerCase() === 'j') {
          e.preventDefault();
          e.target?.blur?.();
          sidebarOpen.value = !sidebarOpen.value;
          showOSD(sidebarOpen.value ? '显示选集侧栏' : '隐藏选集侧栏');
        } else if (e.key?.toLowerCase() === 'f') {
          e.preventDefault();
          e.target?.blur?.();
          toggleFullscreen();
        } else if (e.code === 'Escape' || e.key === 'Escape') {
          if (document.fullscreenElement) { document.exitFullscreen().catch(console.error); return; }
          if (Date.now() - fullscreenExitAt < 300) return;
          closeTheater();
        }
      }
    }

    function handleGlobalPointerDown(e) {
      if (showDanmakuSettings.value && !e.target?.closest?.('.danmaku-control')) showDanmakuSettings.value = false;
      if (viewMode.value !== 'theater') return;
      if (isTextEditingTarget(e.target) || e.target?.closest?.('.search-box')) return;
      const btn = e.target?.closest?.('button');
      if (btn) {
        btn.blur?.();
      }
    }

    function handleGlobalFocusIn(e) {
      if (viewMode.value !== 'theater') return;
      if (isTextEditingTarget(e.target) || e.target?.closest?.('.search-box')) return;
      // 避免控制按钮、全屏按钮、选集方块或滑块截留焦点，保持焦点常驻在播放器主体上
      if (e.target?.tagName === 'BUTTON' || (e.target?.tagName === 'INPUT' && e.target.type === 'range') || e.target?.tagName === 'SELECT') {
        e.target.blur?.();
        keepPlayerFocus();
      }
    }

    function handleGlobalClick(e) {
      if (showSpeedMenu.value && !e.target?.closest?.('.speed-selector')) showSpeedMenu.value = false;
      if (showAppMenu.value && !e.target?.closest?.('.header-menu-container')) {
        showAppMenu.value = false;
      }
      if (viewMode.value !== 'theater') return;
      if (isTextEditingTarget(e.target) || e.target?.closest?.('.search-box')) return;
      const btn = e.target?.closest?.('button');
      if (btn) {
        btn.blur?.();
      }
      keepPlayerFocus();
    }

    onMounted(() => {
      fetchDeviceInfo();
      // 启动时静默检查一次更新；结果供菜单红点与手工检查入口复用。
      checkForUpdate();
      loadPreferences();
      loadSearchHistory();
      loadCatalog();
      window.addEventListener('keydown', handleKeyDown);
      window.addEventListener('keyup', handleKeyUp);
      window.addEventListener('blur', handleWindowBlur);
      window.addEventListener('click', handleGlobalClick);
      window.addEventListener('mousemove', handleWindowMouseMove);
      document.addEventListener?.('pointerdown', handleGlobalPointerDown, true);
      document.addEventListener?.('focusin', handleGlobalFocusIn);
      window.addEventListener('pagehide', saveProgressNow);
      document.addEventListener?.('fullscreenchange', fullscreenChanged);
      if (navigator.mediaSession) {
        const actions = { play: () => videoEl.value?.play(), pause: () => videoEl.value?.pause(), previoustrack: playPrevEpisode, nexttrack: playNextEpisode };
        for (const [name, handler] of Object.entries(actions)) {
          try { navigator.mediaSession.setActionHandler(name, handler); } catch (_) {}
        }
      }
      // 定时每 4 秒静默上报进度
      progressTimer = setInterval(() => {
        if (viewMode.value === 'theater' && isPlaying.value) {
          saveProgressNow();
        }
      }, 4000);
      // 每 2 秒检查一次播放进度，停滞超时后自动重试本集
      stallCheckTimer = setInterval(checkPlaybackStall, 2000);
    });

    onUnmounted(() => {
      bytevc2Session?.stop();
      clearInterval(stallCheckTimer);
      stopDanmakuAnimation();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
      cancelRightHold();
      window.removeEventListener('click', handleGlobalClick);
      window.removeEventListener('mousemove', handleWindowMouseMove);
      document.removeEventListener?.('pointerdown', handleGlobalPointerDown, true);
      document.removeEventListener?.('focusin', handleGlobalFocusIn);
      window.removeEventListener('pagehide', saveProgressNow);
      document.removeEventListener?.('fullscreenchange', fullscreenChanged);
      clearTimeout(toastTimer); clearTimeout(osdTimer); clearTimeout(episodeOsdTimer);
      setControlsHidden(false);
      clearTimeout(controlsHideTimer);
      if (navigator.mediaSession) for (const name of ['play', 'pause', 'previoustrack', 'nexttrack']) {
        try { navigator.mediaSession.setActionHandler(name, null); } catch (_) {}
      }
      if (progressTimer) clearInterval(progressTimer);
    });

    return {
      savePreferences, danmakuEnabled, showDanmakuSettings, danmakuRows, danmakuOpacity, danmakuSpeed, danmakuLikesPriority, toggleLikesPriority, prioritizeDanmakuItems, estimateDanmakuWidth, calculateRequiredGap, danmakuStatus, danmakuLayer, danmakuColor, toggleDanmaku, loadDanmaku,
      toastText, osdMessage, episodeOsd, showEpisodeOsd, canSaveFrames, sidebarOpen, isScrubbing, previewTime, previewPercent, showPreview,
      isFullscreen, isControlsHidden, resetControlsTimer, clearControlsTimer, setControlsHidden, handleWindowMouseMove,
      previewSeek, seekFromSlider, startScrubbing, finishScrubbing,
      viewMode,
      currentTab,
      searchKeyword, searchHistory, showSearchHistory, updateSearchHistory, selectSearchHistory, onSearchFocusOut,
      hotTags,
      currentDramas,
      currentPage,
      loadingCatalog,
      hasMore,
      videoEl,
      activeSeries,
      activeEpisodes,
      activeEpisodeIndex,
      isFavorited,
      isPlaying,
      isBuffering,
      loadingSeries,
      videoErrorMessage,
      currentTime,
      duration,
      bufferedPercent,
      playedPercent,
      playbackRate, isFastForwardHold, holdRate, showSpeedMenu, selectSpeed,
      volume,
      isMuted,
      videoResolution, resolutionText, resolutionTitle, hevcSupported,
      currentGroup,
      currentStreamUrl,
      episodeGroups,
      currentGroupEpisodes,
      loadCatalog,
      handleSearch,
      quickSearch,
      switchTab,
      changePage,
      goHome,
      openTheater,
      closeTheater,
      switchEpisode,
      playPrevEpisode,
      playNextEpisode,
      togglePlay,
      seekByClick,
      changeSpeed,
      changeVolume,
      toggleMute,
      toggleFullscreen,
      fitMode,
      toggleFitMode,
      handleVideoClick,
      toggleFavCurrent,
      onPlay,
      onPause,
      onCanPlay,
      onLoadedMetadata,
      onTimeUpdate,
      onEnded,
      onVideoError,
      checkPlaybackStall,
      notePlaybackProgress,
      resetStallWatchdog,
      retryCurrentEpisode,
      formatTime,
      isEpisodeWatched,
      onImageError,
      keepPlayerFocus,
      actors,
      actorPage,
      actorGender,
      actorHasMore,
      actorRankDate,
      loadingActors,
      activeActor,
      activeActorDetail,
      actorWorks,
      actorWorksOffset,
      actorWorksTotal,
      actorWorksHasMore,
      loadingActorWorks,
      loadingMoreWorks,
      actorWorksError,
      loadActorRankings,
      changeActorPage,
      switchActorGender,
      openActorDetail,
      closeActorDetail,
      loadMoreActorWorks,
      retryLoadActorWorks,
      switchToRelatedActor,
      playActorWork,
      getRankChangeClass,
      onAvatarError,
      catalogError,
      onActorModalKeydown,
      showDramaDetailModal,
      openDramaDetail,
      closeDramaDetail,
      openActorFromDrama,
      onDramaModalKeydown,
      relatedSeasons,
      isCheckingSeasons,
      seriesBaseTitle,
      nextSeason,
      hasNextEpisode,
      getNextSeason,
      showSeasonsModal,
      sidebarTab,
      titleCopied,
      copyDramaTitle,
      openSeasonsModal,
      closeSeasonsModal,
      onSeasonsModalKeydown,
      selectSeason,
      searchSeriesGlobally,
      openSeasonsModalFromDetail,
      parseSeasonInfo,
      fetchRelatedSeasons,
      showAppMenu,
      showAboutModal, appVersion,
      updateState, updateInfo, updateError, checkForUpdate,
      showShortcutsModal,
      toggleAppMenu,
      closeAppMenu,
      openAboutModal,
      closeAboutModal,
      openShortcutsModal,
      closeShortcutsModal,
      openLogDir,
      openLogFile,
      openGithubRepo,
      currentDeviceId,
      resetDevice,
      isResettingDevice
    };
  }
});
if (typeof window !== 'undefined') {
  window.__app = app.mount('#app');
} else {
  app.mount('#app');
}
