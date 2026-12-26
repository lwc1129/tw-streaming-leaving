(() => {
  "use strict";

  const DATA_URL = "./data/leaving-soon.json";
  const STORAGE_KEY = "tw-streaming-radar:watchlist:v1";
  const PLATFORMS = ["HBO Max", "Netflix", "Disney+", "Apple TV+"];
  const WEEKDAYS_ZH = ["日", "一", "二", "三", "四", "五", "六"];

  const state = {
    data: null,
    items: [],
    platform: "all",
    type: "all",
    query: "",
    watchlistOnly: false,
    includeApac: true,
    savedIds: new Set(),
  };

  let toastTimer = null;

  // DOM References
  const el = {
    lastUpdatedDate: document.getElementById("last-updated-date"),
    statTotal: document.getElementById("stat-total"),
    statUrgent: document.getElementById("stat-urgent"),
    statSaved: document.getElementById("stat-saved"),
    searchInput: document.getElementById("search-input"),
    clearSearchBtn: document.getElementById("clear-search-btn"),
    platformFilters: document.getElementById("platform-filters"),
    typeFilters: document.getElementById("type-filters"),
    watchlistOnlyBtn: document.getElementById("watchlist-only-btn"),
    watchlistToggleCount: document.getElementById("watchlist-toggle-count"),
    apacToggleBtn: document.getElementById("apac-toggle-btn"),
    apacToggleCount: document.getElementById("apac-toggle-count"),
    coverageStrip: document.getElementById("coverage-strip"),
    resultsSummary: document.getElementById("results-summary"),
    cardsGrid: document.getElementById("cards-grid"),
    emptyState: document.getElementById("empty-state"),
    emptyTitle: document.getElementById("empty-title"),
    emptyDesc: document.getElementById("empty-desc"),
    resetFiltersBtn: document.getElementById("reset-filters-btn"),
    footerSourceList: document.getElementById("footer-source-list"),
    toast: document.getElementById("toast"),
  };

  // =========================================================================
  // Date & Time Utilities (Asia/Taipei UTC+8)
  // =========================================================================

  function getTodayTaipeiIso() {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const map = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }
    return `${map.year}-${map.month}-${map.day}`;
  }

  function parseIsoDateToUtcMs(isoDate) {
    const [y, m, d] = isoDate.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }

  function calcDaysLeft(leaveDateIso, todayIso) {
    const diffMs = parseIsoDateToUtcMs(leaveDateIso) - parseIsoDateToUtcMs(todayIso);
    return Math.round(diffMs / 86400000);
  }

  function formatDisplayDate(isoDate) {
    const [y, m, d] = isoDate.split("-").map(Number);
    const weekday = WEEKDAYS_ZH[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${y}/${String(m).padStart(2, "0")}/${String(d).padStart(2, "0")}（${weekday}）`;
  }

  function shiftIsoDate(isoDate, deltaDays) {
    const ms = parseIsoDateToUtcMs(isoDate) + deltaDays * 86400000;
    const dt = new Date(ms);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dt.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function getUrgencyMeta(daysLeft) {
    if (daysLeft <= 7) {
      let label = `剩 ${daysLeft} 天`;
      if (daysLeft === 0) label = "今天下架";
      else if (daysLeft === 1) label = "明天最後";
      return { tier: "tier-urgent", label };
    }
    if (daysLeft <= 14) {
      return { tier: "tier-soon", label: `剩 ${daysLeft} 天` };
    }
    return { tier: "tier-later", label: `剩 ${daysLeft} 天` };
  }

  function isApacItem(item) {
    return item.regionScope === "APAC";
  }

  function getScopeVisibleItems() {
    if (state.includeApac) return state.items;
    return state.items.filter((item) => !isApacItem(item));
  }

  // =========================================================================
  // LocalStorage Watchlist
  // =========================================================================

  function loadWatchlist() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((id) => typeof id === "string"));
      }
    } catch {
      // Ignore storage read errors in restricted environments
    }
    return new Set();
  }

  function saveWatchlist() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...state.savedIds]));
    } catch {
      // Ignore storage write errors
    }
  }

  function toggleSaved(itemId, titleZh) {
    if (state.savedIds.has(itemId)) {
      state.savedIds.delete(itemId);
      showToast(`已從追劇清單移除《${titleZh}》`);
    } else {
      state.savedIds.add(itemId);
      showToast(`已加入我在追 / 待看：《${titleZh}》`);
    }
    saveWatchlist();
    updateSavedCounters();
    renderCards();
  }

  // =========================================================================
  // ICS Calendar Generator (RFC 5545, default 3 days before leaveDate)
  // =========================================================================

  function escapeIcsText(str) {
    return String(str || "")
      .replace(/\\/g, "\\\\")
      .replace(/\r?\n/g, "\\n")
      .replace(/,/g, "\\,")
      .replace(/;/g, "\\;");
  }

  function formatUtcTimestamp(date) {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    const d = String(date.getUTCDate()).padStart(2, "0");
    const hh = String(date.getUTCHours()).padStart(2, "0");
    const mm = String(date.getUTCMinutes()).padStart(2, "0");
    const ss = String(date.getUTCSeconds()).padStart(2, "0");
    return `${y}${m}${d}T${hh}${mm}${ss}Z`;
  }

  function getReminderDateIso(leaveDate) {
    const todayIso = getTodayTaipeiIso();
    const threeDaysBefore = shiftIsoDate(leaveDate, -3);
    const clamped = threeDaysBefore < todayIso;
    return {
      reminderDateIso: clamped ? todayIso : threeDaysBefore,
      clamped,
    };
  }

  function buildEventDetails(item) {
    const regionLabel = isApacItem(item) ? "亞太區 HK/SG 預警" : "台灣區";
    const summary = `[下架提醒] ${item.platform}《${item.titleZh}》將於 ${item.leaveDate} 下架`;
    const descLines = [
      `片名：${item.titleZh}${item.titleEn ? ` (${item.titleEn})` : ""}`,
      `平台：${item.platform}｜類型：${item.type}`,
      `預計下架日：${item.leaveDate}（${regionLabel}）`,
      `消息來源：${item.sourceName} (${item.sourceUrl})`,
      "台灣區實際下架時間請以各平台 App 內官方公告為準。",
    ];
    return { summary, description: descLines.join("\n") };
  }

  function buildGoogleCalendarUrl(item) {
    const { reminderDateIso } = getReminderDateIso(item.leaveDate);
    const compactDate = reminderDateIso.replace(/-/g, "");
    // 20:00–20:30 Asia/Taipei (UTC+8) = 12:00–12:30 UTC
    const dates = `${compactDate}T120000Z/${compactDate}T123000Z`;
    const { summary, description } = buildEventDetails(item);
    const params = new URLSearchParams({
      action: "TEMPLATE",
      text: summary,
      dates,
      ctz: "Asia/Taipei",
      details: description,
    });
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  function downloadIcs(item) {
    const { reminderDateIso, clamped } = getReminderDateIso(item.leaveDate);
    const compactDate = reminderDateIso.replace(/-/g, "");

    // 20:00 Asia/Taipei (UTC+8) = 12:00 UTC
    const dtStart = `${compactDate}T120000Z`;
    const dtEnd = `${compactDate}T123000Z`;
    const dtStamp = formatUtcTimestamp(new Date());
    const uid = `${item.id}@tw-streaming-leaving.pages.dev`;

    const { summary, description } = buildEventDetails(item);

    const icsLines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Taiwan Streaming Leaving Radar//v0.2//ZH-TW",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      `UID:${uid}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(description)}`,
      `URL:${item.sourceUrl}`,
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(summary)}`,
      "TRIGGER:-PT30M",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
    ];

    const blob = new Blob([icsLines.join("\r\n") + "\r\n"], {
      type: "text/calendar;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeSlug = item.id.replace(/[^a-zA-Z0-9-_]/g, "");
    link.href = url;
    link.download = `leaving-soon-${safeSlug}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    const reminderNote = clamped
      ? `已下載行事曆（提醒設於今日 ${reminderDateIso} 20:00）`
      : `已下載行事曆（下架前 3 天 ${reminderDateIso} 20:00 提醒）`;
    showToast(reminderNote);
  }

  // =========================================================================
  // Rendering
  // =========================================================================

  function platformCssClass(platform) {
    switch (platform) {
      case "Netflix":
        return "plat-netflix";
      case "HBO Max":
      case "Max":
        return "plat-max";
      case "Disney+":
        return "plat-disney";
      case "Apple TV+":
        return "plat-apple";
      default:
        return "";
    }
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 3200);
  }

  function updateSavedCounters() {
    const activeIds = new Set(getScopeVisibleItems().map((item) => item.id));
    let activeSavedCount = 0;
    for (const id of state.savedIds) {
      if (activeIds.has(id)) activeSavedCount += 1;
    }
    el.statSaved.textContent = String(activeSavedCount);
    el.watchlistToggleCount.textContent = String(activeSavedCount);
  }

  function updatePlatformCounts() {
    const visibleItems = getScopeVisibleItems();
    const counts = { all: visibleItems.length };
    for (const p of PLATFORMS) counts[p] = 0;
    for (const item of visibleItems) {
      if (counts[item.platform] !== undefined) {
        counts[item.platform] += 1;
      }
    }

    document.querySelectorAll("[data-count-platform]").forEach((node) => {
      const key = node.getAttribute("data-count-platform");
      node.textContent = String(counts[key] ?? 0);
    });

    const urgentCount = visibleItems.filter((item) => item.daysLeft <= 7).length;
    el.statTotal.textContent = String(visibleItems.length);
    el.statUrgent.textContent = String(urgentCount);

    const apacCount = state.items.filter(isApacItem).length;
    if (el.apacToggleCount) {
      el.apacToggleCount.textContent = String(apacCount);
    }
  }

  function renderCoverageStrip() {
    const statusMap = state.data?.platformStatus || {};
    const visibleItems = getScopeVisibleItems();
    const twPlatforms = [];
    const apacPlatforms = [];
    const withoutData = [];

    for (const p of PLATFORMS) {
      const itemsForPlat = visibleItems.filter((it) => it.platform === p);
      if (itemsForPlat.length > 0) {
        const hasTw = itemsForPlat.some((it) => !isApacItem(it));
        const hasApac = itemsForPlat.some(isApacItem);
        if (hasTw) twPlatforms.push(`${p}（${itemsForPlat.length} 部）`);
        else if (hasApac) apacPlatforms.push(`${p}（${itemsForPlat.length} 部）`);
      } else {
        const label = statusMap[p]?.label || p;
        withoutData.push(label);
      }
    }

    if (state.platform !== "all" && statusMap[state.platform]) {
      const info = statusMap[state.platform];
      el.coverageStrip.innerHTML = "";
      const strong = document.createElement("strong");
      strong.textContent = `${info.label} 狀態：`;
      el.coverageStrip.appendChild(strong);
      el.coverageStrip.appendChild(document.createTextNode(info.note));
      return;
    }

    el.coverageStrip.innerHTML = "";
    const lead = document.createElement("strong");
    lead.textContent = "各平台資料覆蓋現況：";
    el.coverageStrip.appendChild(lead);

    const parts = [];
    if (twPlatforms.length > 0) {
      parts.push(`台灣確認 ${twPlatforms.join("、")}`);
    }
    if (apacPlatforms.length > 0) {
      parts.push(`亞太預警 (HK/SG) ${apacPlatforms.join("、")}`);
    }
    if (withoutData.length > 0) {
      parts.push(`${withoutData.join("、")} 本期暫無公開公告下架片單`);
    }
    el.coverageStrip.appendChild(document.createTextNode(parts.join(" ｜ ")));
  }

  function renderSources() {
    const sources = state.data?.sources || [];
    el.footerSourceList.innerHTML = "";
    for (const src of sources) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = src.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = `${src.name} ↗`;
      li.appendChild(a);
      el.footerSourceList.appendChild(li);
    }
  }

  function getFilteredItems() {
    const q = state.query.trim().toLowerCase();
    return getScopeVisibleItems().filter((item) => {
      if (state.platform !== "all" && item.platform !== state.platform) return false;
      if (state.type !== "all" && item.type !== state.type) return false;
      if (state.watchlistOnly && !state.savedIds.has(item.id)) return false;
      if (q) {
        const zh = (item.titleZh || "").toLowerCase();
        const en = (item.titleEn || "").toLowerCase();
        const note = (item.note || "").toLowerCase();
        if (!zh.includes(q) && !en.includes(q) && !note.includes(q)) return false;
      }
      return true;
    });
  }

  function buildCardElement(item) {
    const urgency = getUrgencyMeta(item.daysLeft);
    const isSaved = state.savedIds.has(item.id);
    const isApac = isApacItem(item);

    const article = document.createElement("article");
    article.className = `media-card ${urgency.tier}`;
    article.dataset.itemId = item.id;

    // Top badges row
    const top = document.createElement("div");
    top.className = "card-top";

    const badges = document.createElement("div");
    badges.className = "card-badges";

    const platBadge = document.createElement("span");
    platBadge.className = `platform-badge ${platformCssClass(item.platform)}`;
    platBadge.textContent = item.platform;
    badges.appendChild(platBadge);

    const typeBadge = document.createElement("span");
    typeBadge.className = "type-badge";
    typeBadge.textContent = item.year ? `${item.type} · ${item.year}` : item.type;
    badges.appendChild(typeBadge);

    const regionBadge = document.createElement("span");
    regionBadge.className = `region-badge ${isApac ? "scope-apac" : "scope-tw"}`;
    regionBadge.textContent = isApac ? "亞太預警 HK/SG" : "台灣確認";
    if (isApac) {
      regionBadge.title = "香港／新加坡同步即將下架預警，台灣區請以平台 App 標示為準";
    }
    badges.appendChild(regionBadge);

    const countdownBadge = document.createElement("span");
    countdownBadge.className = `countdown-badge mono ${urgency.tier}`;
    countdownBadge.textContent = urgency.label;

    top.appendChild(badges);
    top.appendChild(countdownBadge);

    // Title & Note
    const body = document.createElement("div");
    body.className = "card-body";

    const titleZh = document.createElement("h2");
    titleZh.className = "card-title-zh";
    titleZh.textContent = item.titleZh;
    body.appendChild(titleZh);

    if (item.titleEn && item.titleEn !== item.titleZh) {
      const titleEn = document.createElement("p");
      titleEn.className = "card-title-en";
      titleEn.textContent = item.titleEn;
      body.appendChild(titleEn);
    }

    if (item.note) {
      const note = document.createElement("p");
      note.className = "card-note";
      note.textContent = item.note;
      body.appendChild(note);
    }

    // Meta row (leaveDate + source link)
    const metaRow = document.createElement("div");
    metaRow.className = "card-meta-row";

    const dateSpan = document.createElement("span");
    dateSpan.className = "leave-date-info";
    dateSpan.innerHTML = `預計下架 <strong class="mono">${formatDisplayDate(item.leaveDate)}</strong>`;

    const sourceLink = document.createElement("a");
    sourceLink.className = "source-link";
    sourceLink.href = item.sourceUrl;
    sourceLink.target = "_blank";
    sourceLink.rel = "noopener noreferrer";
    sourceLink.innerHTML = `
      <span>來源：${escapeHtml(item.sourceName)}</span>
      <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M3.5 8.5L8.5 3.5M8.5 3.5H4.5M8.5 3.5V7.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;

    metaRow.appendChild(dateSpan);
    metaRow.appendChild(sourceLink);

    // Actions row
    const actions = document.createElement("div");
    actions.className = "card-actions";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = `action-btn${isSaved ? " is-saved" : ""}`;
    saveBtn.setAttribute("aria-pressed", String(isSaved));
    saveBtn.dataset.action = "toggle-save";
    saveBtn.innerHTML = `
      <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M4.25 2.75H13.75C14.1642 2.75 14.5 3.08579 14.5 3.5V15.25L9 12.1L3.5 15.25V3.5C3.5 3.08579 3.83579 2.75 4.25 2.75Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
      </svg>
      <span>${isSaved ? "已在追劇清單" : "我在追 / 待看"}</span>
    `;
    saveBtn.addEventListener("click", () => toggleSaved(item.id, item.titleZh));

    const gcalLink = document.createElement("a");
    gcalLink.className = "action-btn";
    gcalLink.href = buildGoogleCalendarUrl(item);
    gcalLink.target = "_blank";
    gcalLink.rel = "noopener noreferrer";
    gcalLink.dataset.action = "google-calendar";
    gcalLink.title = "開啟 Google 日曆預填提醒（預設下架前 3 天，按儲存即可）";
    gcalLink.innerHTML = `
      <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="2.75" y="3.75" width="12.5" height="11.5" rx="2" stroke="currentColor" stroke-width="1.5"/>
        <path d="M6 2.25V4.75M12 2.25V4.75M2.75 7.25H15.25M9 9.5V13M7.25 11.25H10.75" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
      </svg>
      <span>Google 日曆</span>
    `;

    const icsBtn = document.createElement("button");
    icsBtn.type = "button";
    icsBtn.className = "action-btn action-ics";
    icsBtn.dataset.action = "download-ics";
    icsBtn.title = "下載 Apple / Outlook 通用行事曆檔 (.ics)";
    icsBtn.setAttribute("aria-label", `下載《${item.titleZh}》.ics 行事曆檔`);
    icsBtn.innerHTML = `<span>.ics</span>`;
    icsBtn.addEventListener("click", () => downloadIcs(item));

    actions.appendChild(saveBtn);
    actions.appendChild(gcalLink);
    actions.appendChild(icsBtn);

    const footerWrap = document.createElement("div");
    footerWrap.style.display = "flex";
    footerWrap.style.flexDirection = "column";
    footerWrap.style.gap = "12px";
    footerWrap.appendChild(metaRow);
    footerWrap.appendChild(actions);

    const upperWrap = document.createElement("div");
    upperWrap.style.display = "flex";
    upperWrap.style.flexDirection = "column";
    upperWrap.style.gap = "10px";
    upperWrap.appendChild(top);
    upperWrap.appendChild(body);

    article.appendChild(upperWrap);
    article.appendChild(footerWrap);

    return article;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderCards() {
    updatePlatformCounts();
    updateSavedCounters();
    renderCoverageStrip();
    const filtered = getFilteredItems();

    el.resultsSummary.innerHTML = `顯示 <strong>${filtered.length}</strong> 部即將下架作品（依下架日由近到遠排序）`;
    el.cardsGrid.innerHTML = "";

    if (filtered.length === 0) {
      el.cardsGrid.hidden = true;
      el.emptyState.hidden = false;
      renderEmptyStateCopy();
      return;
    }

    el.cardsGrid.hidden = false;
    el.emptyState.hidden = true;

    const fragment = document.createDocumentFragment();
    for (const item of filtered) {
      fragment.appendChild(buildCardElement(item));
    }
    el.cardsGrid.appendChild(fragment);
  }

  function renderEmptyStateCopy() {
    const statusMap = state.data?.platformStatus || {};
    const platInfo = state.platform !== "all" ? statusMap[state.platform] : null;
    const allItemsForPlatform =
      state.platform !== "all"
        ? state.items.filter((it) => it.platform === state.platform)
        : [];
    const visibleItemsForPlatform =
      state.platform !== "all"
        ? getScopeVisibleItems().filter((it) => it.platform === state.platform)
        : [];

    if (state.watchlistOnly && state.savedIds.size === 0) {
      el.emptyTitle.textContent = "你尚未標記任何追劇清單";
      el.emptyDesc.textContent =
        "點擊卡片上的「我在追 / 待看」即可將作品收藏到本機瀏覽器，不需登入帳號也能隨時追蹤下架倒數。";
      el.resetFiltersBtn.textContent = "瀏覽全部即將下架片單";
      return;
    }

    if (
      state.platform !== "all" &&
      !state.includeApac &&
      allItemsForPlatform.length > 0 &&
      visibleItemsForPlatform.length === 0 &&
      !state.query.trim() &&
      !state.watchlistOnly
    ) {
      el.emptyTitle.textContent = `${platInfo?.label || state.platform}：目前僅有亞太區預警片單`;
      el.emptyDesc.textContent =
        `已關閉「含亞太預警」，目前隱藏了 ${allItemsForPlatform.length} 筆來自香港／新加坡同步的即將下架預警。開啟「含亞太預警」即可查看。`;
      el.resetFiltersBtn.textContent = "開啟亞太預警並顯示";
      return;
    }

    if (
      state.platform !== "all" &&
      visibleItemsForPlatform.length === 0 &&
      !state.query.trim() &&
      !state.watchlistOnly
    ) {
      el.emptyTitle.textContent = `${platInfo?.label || state.platform}：本期暫無公開公告下架片單`;
      el.emptyDesc.textContent =
        platInfo?.note ||
        "該平台本期未查獲公開公告之台灣區下架日期，實際下架資訊請以各平台 App 內公告為準。";
      el.resetFiltersBtn.textContent = "切換回全部平台";
      return;
    }

    el.emptyTitle.textContent = "找不到符合篩選條件的片單";
    el.emptyDesc.textContent =
      "試著調整關鍵字、切換類型或平台篩選條件，即可查看目前 30 天內即將下架的作品。";
    el.resetFiltersBtn.textContent = "重設篩選條件";
  }

  // =========================================================================
  // Event Binding
  // =========================================================================

  function syncFilterButtons() {
    el.platformFilters.querySelectorAll(".pill-btn").forEach((btn) => {
      const isActive = btn.dataset.platform === state.platform;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });

    el.typeFilters.querySelectorAll(".seg-btn").forEach((btn) => {
      const isActive = btn.dataset.type === state.type;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });

    el.watchlistOnlyBtn.classList.toggle("active", state.watchlistOnly);
    el.watchlistOnlyBtn.setAttribute("aria-pressed", String(state.watchlistOnly));

    if (el.apacToggleBtn) {
      el.apacToggleBtn.classList.toggle("active", state.includeApac);
      el.apacToggleBtn.setAttribute("aria-pressed", String(state.includeApac));
    }
  }

  function bindEvents() {
    el.platformFilters.addEventListener("click", (e) => {
      const btn = e.target.closest(".pill-btn");
      if (!btn) return;
      state.platform = btn.dataset.platform;
      syncFilterButtons();
      renderCards();
    });

    el.typeFilters.addEventListener("click", (e) => {
      const btn = e.target.closest(".seg-btn");
      if (!btn) return;
      state.type = btn.dataset.type;
      syncFilterButtons();
      renderCards();
    });

    el.watchlistOnlyBtn.addEventListener("click", () => {
      state.watchlistOnly = !state.watchlistOnly;
      syncFilterButtons();
      renderCards();
    });

    if (el.apacToggleBtn) {
      el.apacToggleBtn.addEventListener("click", () => {
        state.includeApac = !state.includeApac;
        syncFilterButtons();
        renderCards();
      });
    }

    el.searchInput.addEventListener("input", () => {
      state.query = el.searchInput.value;
      el.clearSearchBtn.hidden = state.query.length === 0;
      renderCards();
    });

    el.clearSearchBtn.addEventListener("click", () => {
      state.query = "";
      el.searchInput.value = "";
      el.clearSearchBtn.hidden = true;
      el.searchInput.focus();
      renderCards();
    });

    el.resetFiltersBtn.addEventListener("click", () => {
      if (!state.includeApac && state.platform !== "all") {
        state.includeApac = true;
        syncFilterButtons();
        renderCards();
        return;
      }
      state.platform = "all";
      state.type = "all";
      state.query = "";
      state.watchlistOnly = false;
      state.includeApac = true;
      el.searchInput.value = "";
      el.clearSearchBtn.hidden = true;
      syncFilterButtons();
      renderCards();
    });
  }

  // =========================================================================
  // Initialization
  // =========================================================================

  async function init() {
    state.savedIds = loadWatchlist();
    bindEvents();

    try {
      const res = await fetch(DATA_URL, { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.data = data;

      const todayIso = getTodayTaipeiIso();
      el.lastUpdatedDate.textContent = data.lastUpdated || todayIso;

      // Normalize legacy "Max" -> "HBO Max", compute daysLeft in Asia/Taipei, keep upcoming items
      state.items = (data.items || [])
        .map((item) => ({
          ...item,
          platform: item.platform === "Max" ? "HBO Max" : item.platform,
          regionScope: item.regionScope || "TW",
          daysLeft: calcDaysLeft(item.leaveDate, todayIso),
        }))
        .filter((item) => item.daysLeft >= 0)
        .sort((a, b) => {
          if (a.daysLeft !== b.daysLeft) return a.daysLeft - b.daysLeft;
          if (a.regionScope !== b.regionScope) {
            return a.regionScope === "TW" ? -1 : 1;
          }
          return a.titleZh.localeCompare(b.titleZh, "zh-Hant");
        });

      renderSources();
      renderCards();
    } catch (err) {
      el.resultsSummary.textContent = "片單資料載入失敗，請稍後重新整理頁面。";
      el.cardsGrid.hidden = true;
      el.emptyState.hidden = false;
      el.emptyTitle.textContent = "無法讀取片單資料";
      el.emptyDesc.textContent = `讀取 data/leaving-soon.json 時發生錯誤（${err.message}）。`;
      el.resetFiltersBtn.hidden = true;
    }
  }

  init();
})();
