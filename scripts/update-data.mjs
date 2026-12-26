#!/usr/bin/env node
/**
 * 台灣串流即將下架雷達 — 每日自動資料更新腳本（零外部依賴，Node 20+）
 *
 * 支援資料來源：
 * 1. Enjoy Movie 台灣區 Netflix 即將下架電影頁面（免 API Key）
 * 2. Movie of the Night Streaming Availability API（需 MOTN_API_KEY）
 *    抓取香港（hk）亞太區 HBO Max / Disney+ / Apple TV+ 未來 30 天即將下架預警
 * 3. 可選 TMDB API（需 TMDB_API_KEY）自動將英文片名轉為台灣繁體中文官方譯名
 * 4. data/manual-overrides.json 手動補充片單（永遠優先保留）
 *
 * 安全防呆：任何來源失敗時都會保留既有未過期資料，絕不清空片單。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_PATH = path.join(ROOT, "data", "leaving-soon.json");
const OVERRIDES_PATH = path.join(ROOT, "data", "manual-overrides.json");

const DRY_RUN = process.argv.includes("--dry-run");
const COVERAGE_DAYS = 30;
const MOTN_COUNTRY = (process.env.MOTN_COUNTRY || "hk").toLowerCase();
const MOTN_API_KEY = process.env.MOTN_API_KEY || "";
const MOTN_USE_RAPIDAPI = process.env.MOTN_USE_RAPIDAPI === "true";
const TMDB_API_KEY = process.env.TMDB_API_KEY || "";

const SERVICE_MAP = {
  hbo: "HBO Max",
  disney: "Disney+",
  apple: "Apple TV+",
  netflix: "Netflix",
};

function getTodayTaipeiIso() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function isoToUtcMs(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function unixToTaipeiIso(unixSeconds) {
  const dt = new Date(unixSeconds * 1000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(dt);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function daysBetween(targetIso, baseIso) {
  return Math.round((isoToUtcMs(targetIso) - isoToUtcMs(baseIso)) / 86400000);
}

function slugify(str) {
  return String(str || "item")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

// ===========================================================================
// 1. Movie of the Night API (HBO Max / Disney+ / Apple TV+ APAC HK/SG proxy)
// ===========================================================================

async function fetchTmdbZhTitle(tmdbIdRaw) {
  if (!TMDB_API_KEY || !tmdbIdRaw) return null;
  // Format from MOTN: "movie/12345" or "tv/67890"
  const match = String(tmdbIdRaw).match(/^(movie|tv)\/(\d+)$/);
  if (!match) return null;
  const [, kind, id] = match;
  const url = `https://api.themoviedb.org/3/${kind}/${id}?language=zh-TW&api_key=${encodeURIComponent(TMDB_API_KEY)}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const json = await res.json();
    return kind === "movie" ? json.title || null : json.name || null;
  } catch {
    return null;
  }
}

async function fetchMotnApacExpiring(todayIso, existingByTitleEn) {
  if (!MOTN_API_KEY) {
    console.log("[MOTN] 未設定 MOTN_API_KEY，略過 API 抓取並保留既有未過期亞太預警資料。");
    return { fetched: false, items: [] };
  }

  const baseHost = MOTN_USE_RAPIDAPI
    ? "https://streaming-availability.p.rapidapi.com"
    : "https://api.movieofthenight.com/v4";

  const headers = MOTN_USE_RAPIDAPI
    ? {
        "X-RapidAPI-Key": MOTN_API_KEY,
        "X-RapidAPI-Host": "streaming-availability.p.rapidapi.com",
      }
    : {
        "X-API-Key": MOTN_API_KEY,
      };

  const catalogs = "hbo.subscription,disney.subscription,apple.subscription";
  const itemTypes = ["show", "season"];
  const maxPages = 6; // up to 150 changes per itemType
  const collected = new Map();
  const tmdbCache = new Map();

  for (const itemType of itemTypes) {
    let cursor = null;

    for (let page = 1; page <= maxPages; page += 1) {
      const params = new URLSearchParams({
        country: MOTN_COUNTRY,
        change_type: "expiring",
        item_type: itemType,
        catalogs,
        order_direction: "asc",
        output_language: "en",
      });
      if (cursor) params.set("cursor", cursor);

      const url = `${baseHost}/changes?${params.toString()}`;
      console.log(`[MOTN] Fetching ${itemType} page ${page}...`);
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`MOTN HTTP ${res.status}: ${body.slice(0, 200)}`);
      }

      const payload = await res.json();
      const changes = payload.changes || [];
      const showsMap = payload.shows || {};

      let reachedBeyondWindow = false;

      for (const ch of changes) {
        if (!ch.timestamp) continue;
        const leaveDate = unixToTaipeiIso(ch.timestamp);
        const diff = daysBetween(leaveDate, todayIso);
        if (diff < 0) continue;
        if (diff > COVERAGE_DAYS) {
          reachedBeyondWindow = true;
          continue;
        }

        const serviceId = ch.service?.id;
        const platform = SERVICE_MAP[serviceId];
        if (!platform || platform === "Netflix") continue;

        const show = showsMap[ch.showId];
        if (!show) continue;

        const baseTitleEn = show.title || show.originalTitle || "";
        const seasonSuffixEn = itemType === "season" && ch.season ? ` (Season ${ch.season})` : "";
        const seasonSuffixZh = itemType === "season" && ch.season ? `（第 ${ch.season} 季）` : "";
        const titleEn = `${baseTitleEn}${seasonSuffixEn}`;

        const existingMatch =
          existingByTitleEn.get(titleEn.toLowerCase()) ||
          existingByTitleEn.get(baseTitleEn.toLowerCase());
        let titleZh = existingByTitleEn.get(titleEn.toLowerCase())?.titleZh || null;

        if (!titleZh && existingMatch?.titleZh) {
          const cleanBaseZh = existingMatch.titleZh.replace(/（第\s*\d+\s*季）$/, "");
          titleZh = `${cleanBaseZh}${seasonSuffixZh}`;
        }

        if (!titleZh && show.tmdbId && TMDB_API_KEY) {
          if (!tmdbCache.has(show.tmdbId)) {
            tmdbCache.set(show.tmdbId, await fetchTmdbZhTitle(show.tmdbId));
          }
          const tmdbZh = tmdbCache.get(show.tmdbId);
          if (tmdbZh) titleZh = `${tmdbZh}${seasonSuffixZh}`;
        }

        const type = show.showType === "series" || itemType === "season" ? "影集" : "電影";
        const year = show.releaseYear || show.firstAirYear || null;
        const seasonSlug = itemType === "season" && ch.season ? `-s${ch.season}` : "";
        const itemId = `${slugify(platform)}-${slugify(baseTitleEn || show.id)}${seasonSlug}-${leaveDate.replace(/-/g, "")}`;

        if (!collected.has(itemId)) {
          collected.set(itemId, {
            id: itemId,
            titleZh: titleZh || titleEn,
            titleEn,
            platform,
            type,
            regionScope: "APAC",
            leaveDate,
            ...(year ? { year } : {}),
            note:
              existingByTitleEn.get(titleEn.toLowerCase())?.note ||
              `香港／新加坡 ${platform} 亞太區下架預警（實際日期請以台灣區 App 為準）`,
            sourceName: "Movie of the Night",
            sourceUrl: `https://www.movieofthenight.com/show/${show.id}?country=${MOTN_COUNTRY}`,
          });
        }
      }

      if (reachedBeyondWindow || !payload.hasMore || !payload.nextCursor) {
        break;
      }
      cursor = payload.nextCursor;
    }
  }

  const items = [...collected.values()];
  console.log(`[MOTN] 取得 ${items.length} 筆未來 ${COVERAGE_DAYS} 天內亞太預警片單。`);
  return { fetched: true, items };
}

// ===========================================================================
// 2. Enjoy Movie Taiwan Netflix Leaving Soon (Public HTML, no API key)
// ===========================================================================

function stripTags(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchEnjoyMovieNetflixTw(todayIso, existingByTitleZh) {
  const url = "https://enjoymovie.net/zh-tw/movies/leaving-netflix";
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; TWStreamingLeavingRadar/0.2; +https://github.com/lwc1129/tw-streaming-leaving)",
        "Accept-Language": "zh-TW,zh;q=0.9",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const html = await res.text();
    const sections = html.split(/(?=\d{4}年\d{1,2}月\d{1,2}日\s*Netflix下架電影)/);
    const items = [];
    const seen = new Set();

    for (const sec of sections) {
      const dateMatch = sec.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日\s*Netflix下架電影/);
      if (!dateMatch) continue;
      const leaveDate = `${dateMatch[1]}-${String(dateMatch[2]).padStart(2, "0")}-${String(
        dateMatch[3]
      ).padStart(2, "0")}`;
      const diff = daysBetween(leaveDate, todayIso);
      if (diff < 0 || diff > COVERAGE_DAYS) continue;

      // Match alt/title patterns like "電影XXX的資料"
      const titleRegex = /電影\s*([^"<>]{1,60}?)\s*的資料/g;
      let m;
      while ((m = titleRegex.exec(sec)) !== null) {
        const titleZh = stripTags(m[1]).replace(/\u200b/g, "").trim();
        if (!titleZh) continue;
        const key = `${titleZh}|${leaveDate}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const existing = existingByTitleZh.get(titleZh);
        const id =
          existing?.id ||
          `netflix-${slugify(existing?.titleEn || titleZh) || "movie"}-${leaveDate.replace(/-/g, "")}`;

        items.push({
          id,
          titleZh,
          titleEn: existing?.titleEn || "",
          platform: "Netflix",
          type: "電影",
          regionScope: "TW",
          leaveDate,
          ...(existing?.year ? { year: existing.year } : {}),
          ...(existing?.note ? { note: existing.note } : {}),
          sourceName: "Enjoy Movie",
          sourceUrl: url,
        });
      }
    }

    // Safety threshold: only accept parsed list if it looks healthy
    if (items.length < 5) {
      console.warn(`[EnjoyMovie] 僅解析到 ${items.length} 筆（低於安全門檻），保留既有 Netflix 電影資料。`);
      return { fetched: false, items: [] };
    }

    console.log(`[EnjoyMovie] 解析到 ${items.length} 筆台灣 Netflix 即將下架電影。`);
    return { fetched: true, items };
  } catch (err) {
    console.warn(`[EnjoyMovie] 抓取略過（${err.message}），將保留既有未過期 Netflix 資料。`);
    return { fetched: false, items: [] };
  }
}

// ===========================================================================
// Deduplication & Season Collapsing
// ===========================================================================

function extractSeasonNumber(item) {
  const enMatch = String(item.titleEn || "").match(/\(Season\s+(\d+)\)\s*$/i);
  if (enMatch) return Number(enMatch[1]);
  const zhMatch = String(item.titleZh || "").match(/（第\s*(\d+)\s*季）\s*$/);
  if (zhMatch) return Number(zhMatch[1]);
  const idMatch = String(item.id || "").match(/-s(\d+)-\d{8}$/);
  if (idMatch) return Number(idMatch[1]);
  return null;
}

function stripSeasonSuffixEn(title) {
  return String(title || "")
    .replace(/\s*\(Seasons?\s+\d+(?:[–\-～,、]\d+)*\)\s*$/i, "")
    .trim();
}

function stripSeasonSuffixZh(title) {
  return String(title || "")
    .replace(/（第\s*\d+(?:[–\-～,、]\d+)*\s*季）\s*$/, "")
    .trim();
}

function getShowDedupeKey(item) {
  const motnMatch = String(item.sourceUrl || "").match(/movieofthenight\.com\/show\/(\d+)/);
  if (motnMatch) {
    return `${item.platform}|motn:${motnMatch[1]}|${item.leaveDate}`;
  }
  const baseEn = stripSeasonSuffixEn(item.titleEn).toLowerCase().replace(/[^a-z0-9]/g, "");
  const baseZh = stripSeasonSuffixZh(item.titleZh).toLowerCase().replace(/\s+/g, "");
  return `${item.platform}|${baseEn || baseZh}|${item.leaveDate}`;
}

function formatSeasonRangeZh(nums) {
  if (nums.length === 1) return `（第 ${nums[0]} 季）`;
  const isConsecutive = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  if (isConsecutive) return `（第 ${nums[0]}～${nums[nums.length - 1]} 季）`;
  return `（第 ${nums.join("、")} 季）`;
}

function formatSeasonRangeEn(nums) {
  if (nums.length === 1) return ` (Season ${nums[0]})`;
  const isConsecutive = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  if (isConsecutive) return ` (Seasons ${nums[0]}–${nums[nums.length - 1]})`;
  return ` (Seasons ${nums.join(", ")})`;
}

function scoreItemPriority(item, overrideIds) {
  let score = 0;
  if (overrideIds.has(item.id)) score += 1000;
  if (item.regionScope === "TW") score += 100;
  if (/[\u4e00-\u9fff]/.test(item.titleZh || "")) score += 10;
  if (item.note && !item.note.includes("亞太區下架預警（實際日期")) score += 5;
  return score;
}

function deduplicateAndCollapseItems(items, overrideIds) {
  const groups = new Map();
  for (const item of items) {
    const key = getShowDedupeKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const result = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      result.push(group[0]);
      continue;
    }

    const wholeShowItems = group.filter((it) => extractSeasonNumber(it) === null);
    if (wholeShowItems.length > 0) {
      // Whole show is leaving on this date: keep the best whole-show entry and drop season duplicates
      wholeShowItems.sort(
        (a, b) => scoreItemPriority(b, overrideIds) - scoreItemPriority(a, overrideIds)
      );
      result.push(wholeShowItems[0]);
      continue;
    }

    // Only specific seasons are leaving on this date: collapse multiple seasons into 1 clean card
    const seasonEntries = group
      .map((it) => ({ item: it, season: extractSeasonNumber(it) }))
      .filter((e) => e.season !== null);

    const uniqueSeasons = [...new Set(seasonEntries.map((e) => e.season))].sort((a, b) => a - b);
    const best = [...group].sort(
      (a, b) => scoreItemPriority(b, overrideIds) - scoreItemPriority(a, overrideIds)
    )[0];

    if (uniqueSeasons.length <= 1) {
      result.push(best);
      continue;
    }

    const baseZh = stripSeasonSuffixEn(stripSeasonSuffixZh(best.titleZh));
    const baseEn = stripSeasonSuffixEn(stripSeasonSuffixZh(best.titleEn));
    const isSameTitle = !baseEn || baseZh === baseEn;
    const seasonSlug = `s${uniqueSeasons[0]}-${uniqueSeasons[uniqueSeasons.length - 1]}`;
    const collapsedId = `${slugify(best.platform)}-${slugify(baseEn || baseZh)}-${seasonSlug}-${best.leaveDate.replace(/-/g, "")}`;

    result.push({
      ...best,
      id: collapsedId,
      titleZh: isSameTitle
        ? `${baseEn}${formatSeasonRangeEn(uniqueSeasons)}`
        : `${baseZh}${formatSeasonRangeZh(uniqueSeasons)}`,
      titleEn: baseEn ? `${baseEn}${formatSeasonRangeEn(uniqueSeasons)}` : best.titleEn,
    });
  }

  return result;
}

// ===========================================================================
// Main Merge & Write Pipeline
// ===========================================================================

async function main() {
  const todayIso = getTodayTaipeiIso();
  console.log(`[Update] 台灣時間今日：${todayIso}${DRY_RUN ? " (DRY RUN)" : ""}`);

  const currentData = readJsonSafe(DATA_PATH, { items: [], platformStatus: {}, sources: [] });
  const overridesData = readJsonSafe(OVERRIDES_PATH, { items: [] });

  const existingItems = (currentData.items || [])
    .map((it) => ({
      ...it,
      platform: it.platform === "Max" ? "HBO Max" : it.platform,
      regionScope: it.regionScope || "TW",
    }))
    .filter((it) => {
      const diff = daysBetween(it.leaveDate, todayIso);
      return diff >= 0 && diff <= COVERAGE_DAYS;
    });

  const existingByTitleEn = new Map();
  const existingByTitleZh = new Map();
  for (const it of existingItems) {
    if (it.titleEn) existingByTitleEn.set(it.titleEn.toLowerCase(), it);
    if (it.titleZh) existingByTitleZh.set(it.titleZh, it);
  }

  const [motnResult, enjoyResult] = await Promise.all([
    fetchMotnApacExpiring(todayIso, existingByTitleEn).catch((err) => {
      console.error(`[MOTN] 抓取失敗：${err.message}（保留既有亞太預警資料）`);
      return { fetched: false, items: [] };
    }),
    fetchEnjoyMovieNetflixTw(todayIso, existingByTitleZh),
  ]);

  const mergedById = new Map();

  // Keep existing non-expired items as baseline unless replaced by a fresh source
  for (const item of existingItems) {
    const isApacNonNetflix = item.regionScope === "APAC" && item.platform !== "Netflix";
    const isEnjoyMovieNetflix =
      item.platform === "Netflix" && item.type === "電影" && item.sourceName === "Enjoy Movie";

    if (isApacNonNetflix && motnResult.fetched) continue;
    if (isEnjoyMovieNetflix && enjoyResult.fetched) continue;

    mergedById.set(item.id, item);
  }

  // Merge fresh Enjoy Movie Netflix TW movies (limit to curated 60 soonest to keep payload lightweight)
  if (enjoyResult.fetched) {
    const sortedNetflix = enjoyResult.items
      .sort((a, b) => a.leaveDate.localeCompare(b.leaveDate))
      .slice(0, 60);
    for (const item of sortedNetflix) {
      mergedById.set(item.id, item);
    }
  }

  // Merge fresh MOTN APAC items (HBO Max / Disney+ / Apple TV+)
  if (motnResult.fetched) {
    for (const item of motnResult.items) {
      mergedById.set(item.id, item);
    }
  }

  // Always apply manual overrides on top (highest priority)
  const overrideIds = new Set();
  for (const raw of overridesData.items || []) {
    if (!raw.id || !raw.leaveDate) continue;
    const diff = daysBetween(raw.leaveDate, todayIso);
    if (diff < 0) continue;
    overrideIds.add(raw.id);
    mergedById.set(raw.id, {
      ...raw,
      platform: raw.platform === "Max" ? "HBO Max" : raw.platform,
      regionScope: raw.regionScope || "TW",
    });
  }

  const finalItems = deduplicateAndCollapseItems([...mergedById.values()], overrideIds).sort(
    (a, b) => {
      if (a.leaveDate !== b.leaveDate) return a.leaveDate.localeCompare(b.leaveDate);
      if (a.regionScope !== b.regionScope) return a.regionScope === "TW" ? -1 : 1;
      return a.titleZh.localeCompare(b.titleZh, "zh-Hant");
    }
  );

  if (finalItems.length === 0) {
    throw new Error("安全保護觸發：合併後結果為 0 筆，中止寫入以防清空網站。");
  }

  // Update platformStatus dynamically based on merged results
  const countByPlatform = {
    Netflix: finalItems.filter((i) => i.platform === "Netflix").length,
    "HBO Max": finalItems.filter((i) => i.platform === "HBO Max").length,
    "Disney+": finalItems.filter((i) => i.platform === "Disney+").length,
    "Apple TV+": finalItems.filter((i) => i.platform === "Apple TV+").length,
  };

  const nextStatus = { ...(currentData.platformStatus || {}) };
  for (const [plat, count] of Object.entries(countByPlatform)) {
    const hasApac = finalItems.some((i) => i.platform === plat && i.regionScope === "APAC");
    const hasTw = finalItems.some((i) => i.platform === plat && i.regionScope !== "APAC");
    nextStatus[plat] = {
      ...(nextStatus[plat] || { label: plat }),
      label: plat,
      hasData: count > 0,
      checkedDate: todayIso,
      ...(count === 0 ? { emptyTitle: "本期暫無公開公告下架片單" } : {}),
      note:
        plat === "Netflix"
          ? `已彙整台灣區未來 ${COVERAGE_DAYS} 天內公開追蹤之即將下架熱門影集與電影（來源：Enjoy Movie、awwrated、風傳媒）。`
          : count > 0 && hasApac && !hasTw
            ? `台灣區 ${plat} 未發布官方公開下架清單；本站已接入 Movie of the Night 香港／新加坡同步即將下架片單作為「亞太預警 (HK/SG)」參考（實際下架請以台灣區 App 內標示為準）。`
            : count > 0
              ? `已收錄 ${plat} 未來 ${COVERAGE_DAYS} 天內即將下架片單，實際異動請以台灣區 App 公告為準。`
              : `截至 ${todayIso.replace(/-/g, "/")}，${plat} 台灣區與港星亞太區（Movie of the Night）均查無未來 ${COVERAGE_DAYS} 天之公開下架清單，實際異動請以平台 App 內公告為準。`,
    };
  }

  const nextData = {
    lastUpdated: todayIso,
    region: "TW",
    coverageDays: COVERAGE_DAYS,
    platformStatus: nextStatus,
    sources: currentData.sources || [],
    items: finalItems,
  };

  console.log("[Summary]", {
    total: finalItems.length,
    byPlatform: countByPlatform,
    motnFetched: motnResult.fetched,
    enjoyFetched: enjoyResult.fetched,
  });

  if (DRY_RUN) {
    console.log("[DRY RUN] 驗證完成，未寫入磁碟。");
    return;
  }

  fs.writeFileSync(DATA_PATH, JSON.stringify(nextData, null, 2) + "\n", "utf8");
  console.log(`[Write] 已更新 ${DATA_PATH}`);
}

main().catch((err) => {
  console.error("[Error]", err);
  process.exit(1);
});
