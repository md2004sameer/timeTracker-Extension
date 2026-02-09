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

function getLocalDateKey(ms, resetOffsetMs = 0) {
  const d = new Date(ms - resetOffsetMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDuration(ms) {
  const totalSec = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

function formatHMS(ms) {
  const totalSec = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSec / 3600)
    .toString()
    .padStart(2, "0");
  const mins = Math.floor((totalSec % 3600) / 60)
    .toString()
    .padStart(2, "0");
  const secs = Math.floor(totalSec % 60)
    .toString()
    .padStart(2, "0");
  return `${hrs}h ${mins}m ${secs}s`;
}

function formatPercent(value, total) {
  if (total <= 0) return "0.00%";
  return `${((value / total) * 100).toFixed(2)}%`;
}

function storageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}

function storageSet(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
}

function parseResetOffset(resetTime) {
  const [hour, minute] = resetTime.split(":").map((v) => parseInt(v, 10) || 0);
  return (hour * 60 + minute) * 60 * 1000;
}

function initTabs() {
  const tabs = Array.from(document.querySelectorAll(".nav-item"));
  const sections = Array.from(document.querySelectorAll(".tab"));
  tabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      tabs.forEach((b) => b.classList.remove("active"));
      sections.forEach((s) => s.classList.remove("active"));
      btn.classList.add("active");
      const section = document.querySelector(`.tab[data-tab="${target}"]`);
      if (section) section.classList.add("active");
    });
  });

  const closeBtn = document.getElementById("close-popup");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => window.close());
  }
}

async function render() {
  const data = await storageGet([STATE_KEY, USAGE_KEY, SETTINGS_KEY]);
  const state = data[STATE_KEY] || {};
  const usageByDate = data[USAGE_KEY] || {};
  const settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
  const resetOffsetMs = parseResetOffset(settings.resetTime);

  const targetKey = selectedDateKey || getLocalDateKey(Date.now(), resetOffsetMs);
  const targetUsage = usageByDate[targetKey] || {};
  const totalMs = Object.values(targetUsage).reduce((a, b) => a + b, 0);

  const dateButton = document.getElementById("date-button");
  const domainDateButton = document.getElementById("domain-date-button");
  const todayKey = getLocalDateKey(Date.now(), resetOffsetMs);
  if (dateButton) {
    dateButton.textContent = targetKey === todayKey ? "Today" : targetKey;
  }
  if (domainDateButton) {
    domainDateButton.textContent = targetKey === todayKey ? "Today" : targetKey;
  }
  const totalEl = document.getElementById("today-total");
  if (totalEl) totalEl.textContent = formatDuration(totalMs);
  const activeEl = document.getElementById("active-domain");
  if (activeEl) activeEl.textContent = state.activeDomain || "--";

  const topSites = Object.entries(targetUsage)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  const list = document.getElementById("top-sites");
  if (list) list.innerHTML = "";

  if (list) {
    if (!topSites.length) {
      const empty = document.createElement("div");
      empty.className = "item";
      empty.textContent = "No activity yet";
      list.appendChild(empty);
    } else {
      topSites.forEach(([domain, ms]) => {
        const item = document.createElement("div");
        item.className = "item";
        const name = document.createElement("span");
        name.textContent = domain;
        const time = document.createElement("span");
        time.textContent = formatDuration(ms);
        item.appendChild(name);
        item.appendChild(time);
        list.appendChild(item);
      });
    }
  }

  renderStats(usageByDate, resetOffsetMs);
  renderDomains(targetUsage, totalMs);
  renderTrends(usageByDate, resetOffsetMs);
  renderSettings(settings);
}

let selectedDateKey = null;
const dateInput = document.getElementById("date-input");
const dateButton = document.getElementById("date-button");
const domainDateButton = document.getElementById("domain-date-button");

function setDateInputLimits(settings) {
  const resetOffsetMs = parseResetOffset(settings.resetTime);
  const todayKey = getLocalDateKey(Date.now(), resetOffsetMs);
  dateInput.max = todayKey;
  if (!selectedDateKey) {
    dateInput.value = todayKey;
  } else {
    dateInput.value = selectedDateKey;
  }
}

if (dateButton && dateInput) {
  dateButton.addEventListener("click", () => {
    storageGet([SETTINGS_KEY]).then((data) => {
      const settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
      setDateInputLimits(settings);
      if (dateInput.showPicker) {
        dateInput.showPicker();
      } else {
        dateInput.click();
      }
    });
  });
}

if (domainDateButton && dateInput) {
  domainDateButton.addEventListener("click", () => {
    storageGet([SETTINGS_KEY]).then((data) => {
      const settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
      setDateInputLimits(settings);
      if (dateInput.showPicker) {
        dateInput.showPicker();
      } else {
        dateInput.click();
      }
    });
  });
}

if (dateInput) {
  dateInput.addEventListener("change", () => {
    if (!dateInput.value) return;
    selectedDateKey = dateInput.value;
    render();
  });
}

function renderStats(usageByDate, resetOffsetMs) {
  const dayKeys = Object.keys(usageByDate).sort();
  const totalsByDay = dayKeys.map((key) => {
    const dayUsage = usageByDate[key] || {};
    const total = Object.values(dayUsage).reduce((a, b) => a + b, 0);
    return { key, total };
  });

  if (!totalsByDay.length) {
    const ids = [
      "stat-today",
      "stat-all-time",
      "stat-daily-avg",
      "stat-weekly-avg"
    ];
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.textContent = "--";
    });
    return;
  }

  const activeDays = totalsByDay.filter((d) => d.total > 0).length;
  const allTime = totalsByDay.reduce((a, b) => a + b.total, 0);

  const todayKey = getLocalDateKey(Date.now(), resetOffsetMs);
  const todayTotal = (usageByDate[todayKey] &&
    Object.values(usageByDate[todayKey]).reduce((a, b) => a + b, 0)) || 0;

  const dailyAvg = activeDays > 0 ? allTime / activeDays : 0;
  const weekStart = new Date();
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - 6);
  const weekStartKey = getLocalDateKey(weekStart.getTime(), resetOffsetMs);
  const weekTotals = totalsByDay.filter((d) => d.key >= weekStartKey);
  const weekAll = weekTotals.reduce((a, b) => a + b.total, 0);
  const weekAvg = weekTotals.length > 0 ? weekAll / weekTotals.length : 0;
  const set = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  set("stat-today", formatHMS(todayTotal));
  set("stat-all-time", formatHMS(allTime));
  set("stat-daily-avg", formatHMS(dailyAvg));
  set("stat-weekly-avg", formatHMS(weekAvg));
}

function renderDomains(targetUsage, totalMs) {
  const container = document.getElementById("domain-list");
  if (!container) return;
  container.innerHTML = "";
  const rows = Object.entries(targetUsage).sort((a, b) => b[1] - a[1]);

  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "item";
    empty.textContent = "No domain data for this date";
    container.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  rows.forEach(([domain, ms]) => {
    const row = document.createElement("div");
    row.className = "domain-row";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.textContent = "⬤";
    const name = document.createElement("span");
    name.className = "domain-name";
    name.textContent = domain;
    const percent = document.createElement("span");
    percent.className = "domain-percent";
    percent.textContent = formatPercent(ms, totalMs);
    const time = document.createElement("span");
    time.className = "domain-time";
    time.textContent = formatHMS(ms);
    row.appendChild(dot);
    row.appendChild(name);
    row.appendChild(percent);
    row.appendChild(time);
    frag.appendChild(row);
  });

  const totalRow = document.createElement("div");
  totalRow.className = "domain-total";
  const totalLabel = document.createElement("span");
  totalLabel.textContent = "Total";
  const totalPercent = document.createElement("span");
  totalPercent.textContent = formatPercent(totalMs, totalMs);
  const totalTime = document.createElement("span");
  totalTime.textContent = formatHMS(totalMs);
  totalRow.appendChild(totalLabel);
  totalRow.appendChild(totalPercent);
  totalRow.appendChild(totalTime);
  frag.appendChild(totalRow);
  container.appendChild(frag);
}

function renderTrends(usageByDate, resetOffsetMs) {
  const container = document.getElementById("trend-list");
  if (!container) return;
  container.innerHTML = "";

  const days = [];
  const today = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = getLocalDateKey(d.getTime(), resetOffsetMs);
    const dayUsage = usageByDate[key] || {};
    const total = Object.values(dayUsage).reduce((a, b) => a + b, 0);
    const label = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    days.push({ key, label, total });
  }

  const frag = document.createDocumentFragment();
  days.forEach((d) => {
    const row = document.createElement("div");
    row.className = "trend-row";
    const label = document.createElement("span");
    label.textContent = d.label;
    const time = document.createElement("span");
    time.textContent = formatHMS(d.total);
    row.appendChild(label);
    row.appendChild(time);
    frag.appendChild(row);
  });
  container.appendChild(frag);

  const allTime = Object.values(usageByDate).reduce((sum, day) => {
    return sum + Object.values(day).reduce((a, b) => a + b, 0);
  }, 0);

  const activeDays = Object.values(usageByDate).filter((day) => {
    return Object.values(day).reduce((a, b) => a + b, 0) > 0;
  }).length;

  const dailyAvg = activeDays > 0 ? allTime / activeDays : 0;
  const summary = document.createElement("div");
  summary.className = "trend-summary";
  summary.textContent = `Daily average: ${formatHMS(dailyAvg)} • All-time: ${formatHMS(allTime)}`;
  container.appendChild(summary);
}

function renderSettings(settings) {
  const idleDisplay = document.getElementById("setting-idle-display");
  const mediaToggle = document.getElementById("setting-media");
  const excludeDisplay = document.getElementById("setting-exclude-display");
  const resetDisplay = document.getElementById("setting-reset-display");
  const badgeToggle = document.getElementById("setting-badge");
  const retentionDisplay = document.getElementById("setting-retention-display");
  const pauseToggle = document.getElementById("setting-pause");

  if (!idleDisplay) return;

  idleDisplay.textContent = `${settings.idleCutoffSeconds}s`;
  mediaToggle.checked = settings.keepTrackingOnMedia;
  excludeDisplay.textContent = `${settings.excludeDomains.length} domains`;
  resetDisplay.textContent = settings.resetTime;
  badgeToggle.checked = settings.showBadgeTimer;
  retentionDisplay.textContent = `${settings.retentionDays} days`;
  pauseToggle.checked = settings.trackingPaused;
}

async function saveSettingsFromUI() {
  const mediaToggle = document.getElementById("setting-media");
  const badgeToggle = document.getElementById("setting-badge");
  const pauseToggle = document.getElementById("setting-pause");

  const data = await storageGet([SETTINGS_KEY]);
  const current = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
  const settings = {
    ...current,
    keepTrackingOnMedia: !!mediaToggle.checked,
    showBadgeTimer: !!badgeToggle.checked,
    trackingPaused: !!pauseToggle.checked
  };

  await storageSet({ [SETTINGS_KEY]: settings });
  chrome.runtime.sendMessage({ type: "settings-updated" });
  render();
}

function bindSettingsUI() {
  const ids = [
    "setting-media",
    "setting-badge",
    "setting-pause"
  ];
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("change", saveSettingsFromUI);
  });

  const idleBtn = document.getElementById("setting-idle");
  const resetTimeBtn = document.getElementById("setting-reset");
  const retentionBtn = document.getElementById("setting-retention");
  const excludeBtn = document.getElementById("setting-exclude");

  if (idleBtn) idleBtn.addEventListener("click", promptIdle);
  if (resetTimeBtn) resetTimeBtn.addEventListener("click", promptReset);
  if (retentionBtn) retentionBtn.addEventListener("click", promptRetention);
  if (excludeBtn) excludeBtn.addEventListener("click", promptExclude);

  const exportBtn = document.getElementById("setting-export");
  const csvBtn = document.getElementById("setting-csv");
  const backupBtn = document.getElementById("setting-backup");
  const restoreBtn = document.getElementById("setting-restore");
  const restoreInput = document.getElementById("setting-restore-input");
  const clearBtn = document.getElementById("setting-clear");
  const resetSettingsBtn = document.getElementById("setting-reset-settings");

  if (exportBtn) exportBtn.addEventListener("click", exportData);
  if (csvBtn) csvBtn.addEventListener("click", exportCsv);
  if (backupBtn) backupBtn.addEventListener("click", exportData);
  if (restoreBtn) restoreBtn.addEventListener("click", () => restoreInput.click());
  if (restoreInput) restoreInput.addEventListener("change", importData);
  if (clearBtn) clearBtn.addEventListener("click", clearData);
  if (resetSettingsBtn) resetSettingsBtn.addEventListener("click", resetSettings);
}

async function exportData() {
  const data = await storageGet(null);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `usage-tracker-backup-${getLocalDateKey(Date.now())}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function exportCsv() {
  const data = await storageGet([USAGE_KEY, SETTINGS_KEY]);
  const usageByDate = data[USAGE_KEY] || {};
  const settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
  const resetOffsetMs = parseResetOffset(settings.resetTime);
  const targetKey = selectedDateKey || getLocalDateKey(Date.now(), resetOffsetMs);
  const dayUsage = usageByDate[targetKey] || {};
  const rows = [["domain", "seconds", "hours"]];
  Object.entries(dayUsage).forEach(([domain, ms]) => {
    rows.push([domain, Math.floor(ms / 1000), (ms / 3600000).toFixed(4)]);
  });
  const csv = rows.map((r) => r.join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `usage-tracker-${targetKey}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

async function importData(evt) {
  const file = evt.target.files && evt.target.files[0];
  if (!file) return;
  const text = await file.text();
  try {
    const data = JSON.parse(text);
    await storageSet(data);
    chrome.runtime.sendMessage({ type: "settings-updated" });
    render();
  } catch {
    // ignore parse errors
  }
  evt.target.value = "";
}

async function clearData() {
  await storageSet({ [USAGE_KEY]: {}, [REPORTS_KEY]: {} });
  chrome.runtime.sendMessage({ type: "clear-data" });
  render();
}

async function resetSettings() {
  await storageSet({ [SETTINGS_KEY]: DEFAULT_SETTINGS });
  chrome.runtime.sendMessage({ type: "settings-updated" });
  render();
}

async function promptIdle() {
  const data = await storageGet([SETTINGS_KEY]);
  const settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
  const value = window.prompt("Lock detection interval (seconds):", settings.idleCutoffSeconds);
  if (value === null) return;
  const idle = Math.max(10, parseInt(value, 10) || settings.idleCutoffSeconds);
  await storageSet({ [SETTINGS_KEY]: { ...settings, idleCutoffSeconds: idle } });
  chrome.runtime.sendMessage({ type: "settings-updated" });
  render();
}

async function promptReset() {
  const data = await storageGet([SETTINGS_KEY]);
  const settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
  const value = window.prompt("Daily reset time (HH:MM, 24h):", settings.resetTime);
  if (value === null) return;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.test(value) ? value : settings.resetTime;
  await storageSet({ [SETTINGS_KEY]: { ...settings, resetTime: match } });
  chrome.runtime.sendMessage({ type: "settings-updated" });
  render();
}

async function promptRetention() {
  const data = await storageGet([SETTINGS_KEY]);
  const settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
  const value = window.prompt("Data retention (days):", settings.retentionDays);
  if (value === null) return;
  const days = Math.max(1, parseInt(value, 10) || settings.retentionDays);
  await storageSet({ [SETTINGS_KEY]: { ...settings, retentionDays: days } });
  chrome.runtime.sendMessage({ type: "settings-updated" });
  render();
}

async function promptExclude() {
  const data = await storageGet([SETTINGS_KEY]);
  const settings = { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
  const value = window.prompt(
    "Exclude domains (comma or newline separated):",
    settings.excludeDomains.join(",")
  );
  if (value === null) return;
  const exclude = value
    .split(/[\n,]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => (s.startsWith("www.") ? s.slice(4) : s));
  await storageSet({ [SETTINGS_KEY]: { ...settings, excludeDomains: exclude } });
  chrome.runtime.sendMessage({ type: "settings-updated" });
  render();
}

initTabs();
bindSettingsUI();
render();
