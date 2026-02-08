const STATE_KEY = "trackerState";
const USAGE_KEY = "usageByDate";
const REPORTS_KEY = "dailyReports";
const SETTINGS_KEY = "settings";

const DEFAULT_SETTINGS = {
  idleCutoffSeconds: 60,
  keepTrackingOnMedia: true,
  excludeDomains: [],
  resetTime: "00:00",
  showBadgeTimer: false,
  retentionDays: 90,
  trackingPaused: false
};

const SETTINGS_CACHE_TTL_MS = 15000;
let cachedSettings = null;
let cachedSettingsAt = 0;
let currentIdleInterval = null;
const USAGE_CACHE_TTL_MS = 300000;
const USAGE_FLUSH_MS = 60000;
let usageCache = null;
let usageCacheAt = 0;
let usageDirty = false;
let lastUsageFlushAt = 0;

function getLocalDateKey(ms, resetOffsetMs = 0) {
  const d = new Date(ms - resetOffsetMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getStartOfNextLocalDay(ms, resetOffsetMs = 0) {
  const shifted = new Date(ms - resetOffsetMs);
  const next = new Date(
    shifted.getFullYear(),
    shifted.getMonth(),
    shifted.getDate() + 1,
    0,
    0,
    0,
    0
  ).getTime();
  return next + resetOffsetMs;
}

function normalizeDomain(url, excludeDomains = []) {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    let host = u.hostname.toLowerCase();
    if (host.startsWith("www.")) host = host.slice(4);
    if (!host) return null;
    if (excludeDomains.includes(host)) return null;
    return host;
  } catch {
    return null;
  }
}

function addUsage(usageByDate, dateKey, domain, deltaMs) {
  if (!domain || deltaMs <= 0) return;
  if (!usageByDate[dateKey]) usageByDate[dateKey] = {};
  usageByDate[dateKey][domain] = (usageByDate[dateKey][domain] || 0) + deltaMs;
}

function allocateDeltaAcrossDays(usageByDate, domain, startMs, endMs, resetOffsetMs) {
  let t = startMs;
  while (t < endMs) {
    const dayKey = getLocalDateKey(t, resetOffsetMs);
    const next = Math.min(getStartOfNextLocalDay(t, resetOffsetMs), endMs);
    addUsage(usageByDate, dayKey, domain, next - t);
    t = next;
  }
}

function storageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}

function storageSet(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
}

async function loadState() {
  const data = await storageGet([STATE_KEY]);
  return (
    data[STATE_KEY] || {
      activeDomain: null,
      activeTabId: null,
      windowFocused: true,
      mediaPlaying: false,
      lastTimestamp: Date.now()
    }
  );
}

async function saveState(state) {
  await storageSet({ [STATE_KEY]: state });
}

async function applyDelta(state, nowMs) {
  if (!state.windowFocused || !state.activeDomain || !state.lastTimestamp) return;
  const settings = await loadSettings();
  if (settings.trackingPaused) return;

  const resetOffsetMs = parseResetOffset(settings.resetTime);
  const usageByDate = await getUsageCache();
  allocateDeltaAcrossDays(
    usageByDate,
    state.activeDomain,
    state.lastTimestamp,
    nowMs,
    resetOffsetMs
  );
  pruneOldData(usageByDate, settings.retentionDays, resetOffsetMs);
  markUsageDirty();
  if (settings.showBadgeTimer) {
    await updateBadgeTotal(usageByDate, resetOffsetMs);
  } else {
    chrome.action.setBadgeText({ text: "" });
  }
}

async function handleActivityChange({ tabId, url, windowFocused, mediaPlaying }) {
  const now = Date.now();
  const state = await loadState();

  await applyDelta(state, now);

  if (typeof mediaPlaying === "boolean") state.mediaPlaying = mediaPlaying;
  if (typeof windowFocused === "boolean") state.windowFocused = windowFocused;
  if (typeof tabId === "number") state.activeTabId = tabId;
  if (typeof url === "string") {
    const settings = await loadSettings();
    state.activeDomain = normalizeDomain(url, settings.excludeDomains);
  }
  if (url === null) state.activeDomain = null;

  state.lastTimestamp = now;
  await saveState(state);
}

async function updateFromActiveTab(windowId, windowFocused = true) {
  const tabs = await chrome.tabs.query({ active: true, windowId });
  const tab = tabs && tabs[0];
  const url = tab ? tab.url : null;
  await handleActivityChange({
    tabId: tab ? tab.id : null,
    url,
    windowFocused
  });
}

async function scheduleDailyAlarm() {
  const settings = await loadSettings();
  const [hour, minute] = settings.resetTime.split(":").map((v) => parseInt(v, 10));
  const now = new Date();
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    hour || 0,
    minute || 0,
    5,
    0
  );
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  chrome.alarms.create("daily", { when: next.getTime() });
  chrome.alarms.create("heartbeat", { periodInMinutes: 1 });
}

async function generateDailyReport(forDateKey) {
  const data = await storageGet([REPORTS_KEY]);
  const usageByDate = await getUsageCache();
  const reports = data[REPORTS_KEY] || {};

  const dayUsage = usageByDate[forDateKey] || {};
  const totalMs = Object.values(dayUsage).reduce((a, b) => a + b, 0);

  const report = {
    date: forDateKey,
    totalMs,
    domains: dayUsage,
    generatedAt: new Date().toISOString()
  };

  reports[forDateKey] = report;
  await storageSet({ [REPORTS_KEY]: reports });
  return report;
}

async function handleDailyAlarm() {
  const now = Date.now();
  const state = await loadState();
  await applyDelta(state, now);
  state.lastTimestamp = now;
  await saveState(state);
  await flushUsageCache(true);

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const settings = await loadSettings();
  const dateKey = getLocalDateKey(yesterday.getTime(), parseResetOffset(settings.resetTime));

  await generateDailyReport(dateKey);

  scheduleDailyAlarm();
}

chrome.runtime.onInstalled.addListener(async () => {
  const data = await storageGet([SETTINGS_KEY]);
  if (!data[SETTINGS_KEY]) {
    await storageSet({ [SETTINGS_KEY]: DEFAULT_SETTINGS });
  }
  const settings = await loadSettings();
  setIdleIntervalIfNeeded(settings.idleCutoffSeconds);
  scheduleDailyAlarm();
});

chrome.runtime.onStartup.addListener(async () => {
  scheduleDailyAlarm();
  const settings = await loadSettings();
  setIdleIntervalIfNeeded(settings.idleCutoffSeconds);
  const wins = await chrome.windows.getAll({ populate: true });
  const focused = wins.find((w) => w.focused);
  if (focused) {
    const activeTab = focused.tabs.find((t) => t.active);
    if (activeTab) {
      await handleActivityChange({
        tabId: activeTab.id,
        url: activeTab.url,
        windowFocused: true,
        mediaPlaying: !!activeTab.audible
      });
    }
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "daily") handleDailyAlarm();
  if (alarm.name === "heartbeat") handleHeartbeat();
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    const settings = await loadSettings();
    const state = await loadState();
    if (settings.keepTrackingOnMedia && state.mediaPlaying) return;
    await handleActivityChange({ windowFocused: false });
    return;
  }

  await updateFromActiveTab(windowId, true);
});

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  const tab = await getTabSafe(tabId);
  if (!tab) return;
  await handleActivityChange({
    tabId,
    url: tab.url,
    windowFocused: true,
    mediaPlaying: !!tab.audible
  });
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const state = await loadState();
  if (state.activeTabId !== tabId) return;
  if (changeInfo.url) {
    await handleActivityChange({ tabId, url: changeInfo.url, mediaPlaying: !!tab.audible });
    return;
  }
  if (typeof changeInfo.audible === "boolean") {
    await handleActivityChange({ mediaPlaying: changeInfo.audible });
  }
});

chrome.webNavigation.onHistoryStateUpdated.addListener(async (details) => {
  const state = await loadState();
  if (state.activeTabId !== details.tabId) return;
  await handleActivityChange({ tabId: details.tabId, url: details.url });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await loadState();
  if (state.activeTabId !== tabId) return;
  await handleActivityChange({ tabId: null, url: null });
});

chrome.runtime.onSuspend.addListener(async () => {
  const now = Date.now();
  const state = await loadState();
  await applyDelta(state, now);
  state.lastTimestamp = now;
  await saveState(state);
  await flushUsageCache(true);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  if (msg.type === "settings-updated") {
    loadSettings(true).then((settings) => {
      scheduleDailyAlarm();
      setIdleIntervalIfNeeded(settings.idleCutoffSeconds);
    });
  }
  if (msg.type === "clear-data") {
    storageSet({ [USAGE_KEY]: {}, [REPORTS_KEY]: {} });
    resetUsageCache();
  }
  sendResponse && sendResponse({ ok: true });
});

setIdleIntervalIfNeeded(DEFAULT_SETTINGS.idleCutoffSeconds);
chrome.idle.onStateChanged.addListener(async (newState) => {
  const settings = await loadSettings();
  setIdleIntervalIfNeeded(settings.idleCutoffSeconds);
  const state = await loadState();
  if (newState === "idle" || newState === "locked") {
    if (settings.keepTrackingOnMedia && state.mediaPlaying) return;
    await handleActivityChange({ windowFocused: false });
  } else {
    if (state.activeTabId) {
      const tab = await getTabSafe(state.activeTabId);
      if (!tab) return;
      await handleActivityChange({
        tabId: tab.id,
        url: tab.url,
        windowFocused: true,
        mediaPlaying: !!tab.audible
      });
      return;
    }
    await handleActivityChange({ windowFocused: true });
  }
});

async function loadSettings(force = false) {
  const now = Date.now();
  if (!force && cachedSettings && now - cachedSettingsAt < SETTINGS_CACHE_TTL_MS) {
    return cachedSettings;
  }
  const data = await storageGet([SETTINGS_KEY]);
  cachedSettings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
  cachedSettingsAt = now;
  return cachedSettings;
}

function parseResetOffset(resetTime) {
  const [hour, minute] = resetTime.split(":").map((v) => parseInt(v, 10) || 0);
  return (hour * 60 + minute) * 60 * 1000;
}

function setIdleIntervalIfNeeded(seconds) {
  if (currentIdleInterval === seconds) return;
  chrome.idle.setDetectionInterval(seconds);
  currentIdleInterval = seconds;
}

async function getTabSafe(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

function pruneOldData(usageByDate, retentionDays, resetOffsetMs = 0) {
  if (!retentionDays || retentionDays <= 0) return;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - retentionDays);
  const cutoffKey = getLocalDateKey(cutoff.getTime(), resetOffsetMs);
  Object.keys(usageByDate).forEach((key) => {
    if (key < cutoffKey) delete usageByDate[key];
  });
}

async function updateBadgeTotal(usageByDate, resetOffsetMs) {
  const todayKey = getLocalDateKey(Date.now(), resetOffsetMs);
  const dayUsage = usageByDate[todayKey] || {};
  const total = Object.values(dayUsage).reduce((a, b) => a + b, 0);
  const mins = Math.floor(total / 60000);
  chrome.action.setBadgeBackgroundColor({ color: "#14532d" });
  chrome.action.setBadgeText({ text: mins > 0 ? `${mins}m` : "" });
}

async function handleHeartbeat() {
  const state = await loadState();
  const now = Date.now();
  await applyDelta(state, now);
  state.lastTimestamp = now;
  await saveState(state);
  await flushUsageCache(false);
}

async function getUsageCache(force = false) {
  const now = Date.now();
  if (!force && usageCache && now - usageCacheAt < USAGE_CACHE_TTL_MS) {
    return usageCache;
  }
  const data = await storageGet([USAGE_KEY]);
  usageCache = data[USAGE_KEY] || {};
  usageCacheAt = now;
  return usageCache;
}

function markUsageDirty() {
  usageDirty = true;
}

async function flushUsageCache(force) {
  if (!usageCache || !usageDirty) return;
  const now = Date.now();
  if (!force && now - lastUsageFlushAt < USAGE_FLUSH_MS) return;
  await storageSet({ [USAGE_KEY]: usageCache });
  usageDirty = false;
  lastUsageFlushAt = now;
}

function resetUsageCache() {
  usageCache = {};
  usageCacheAt = Date.now();
  usageDirty = false;
  lastUsageFlushAt = 0;
}
