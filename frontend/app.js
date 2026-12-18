const API_BASE = "/api/v1";

const state = {
  allEvents: [],
  genres: {},
  districts: {},
  genreStats: new Map(),
  filteredEvents: [],
  page: 1,
  pageSize: 20,
};

const els = {
  datasetBadge: document.getElementById("datasetBadge"),
  alertBox: document.getElementById("alertBox"),
  filterForm: document.getElementById("filterForm"),
  thresholdInput: document.getElementById("thresholdInput"),
  directionFilter: document.getElementById("directionFilter"),
  genreFilter: document.getElementById("genreFilter"),
  districtFilter: document.getElementById("districtFilter"),
  statusFilter: document.getElementById("statusFilter"),
  searchInput: document.getElementById("searchInput"),
  sortSelect: document.getElementById("sortSelect"),
  includeFreeCheckbox: document.getElementById("includeFreeCheckbox"),
  resetBtn: document.getElementById("resetBtn"),
  exportCsvBtn: document.getElementById("exportCsvBtn"),
  kpiTotal: document.getElementById("kpiTotal"),
  kpiMatched: document.getElementById("kpiMatched"),
  kpiMaxDiff: document.getElementById("kpiMaxDiff"),
  kpiGenres: document.getElementById("kpiGenres"),
  genreSummaryBody: document.getElementById("genreSummaryBody"),
  eventsBody: document.getElementById("eventsBody"),
  prevPageBtn: document.getElementById("prevPageBtn"),
  nextPageBtn: document.getElementById("nextPageBtn"),
  pageInfo: document.getElementById("pageInfo"),
};

const intFmt = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const floatFmt = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

function fmtRub(val) {
  const num = Number(val) || 0;
  return Number.isInteger(num) ? `${intFmt.format(num)} ₽` : `${floatFmt.format(num)} ₽`;
}

function fmtSignedRub(val) {
  const num = Number(val) || 0;
  const formatted = Number.isInteger(num)
    ? intFmt.format(Math.abs(num))
    : floatFmt.format(Math.abs(num));
  if (num > 0) return `+${formatted} ₽`;
  if (num < 0) return `−${formatted} ₽`;
  return "0 ₽";
}

function formatMskDateTime(isoString) {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(isoString));
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showAlert(msg) {
  if (!msg) {
    els.alertBox.textContent = "";
    els.alertBox.classList.add("hidden");
    return;
  }
  els.alertBox.textContent = msg;
  els.alertBox.classList.remove("hidden");
}

async function apiGet(path, params = {}) {
  const url = new URL(`${API_BASE}${path}`, window.location.origin);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  });
  const resp = await fetch(url.toString());
  if (!resp.ok) {
    throw new Error(`Ошибка API (${resp.status}) при запросе ${path}`);
  }
  return resp.json();
}

function calcMedian(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

async function fetchAllEvents() {
  const pageSize = 100;
  const firstPage = await apiGet("/events", {
    include: "venue,artist",
    page: 1,
    page_size: pageSize,
  });

  const all = [...(firstPage.data || [])];
  const total = firstPage.meta?.total || all.length;
  const totalPages = Math.ceil(total / pageSize);

  if (totalPages > 1) {
    const requests = [];
    for (let p = 2; p <= totalPages; p += 1) {
      requests.push(
        apiGet("/events", {
          include: "venue,artist",
          page: p,
          page_size: pageSize,
        })
      );
    }
    const responses = await Promise.all(requests);
    for (const resp of responses) {
      all.push(...(resp.data || []));
    }
  }

  return all;
}

function computeGenreStats() {
  const includeFree = els.includeFreeCheckbox.checked;
  const byGenre = new Map();

  for (const ev of state.allEvents) {
    const code = ev.genre_code || "unknown";
    if (!byGenre.has(code)) {
      byGenre.set(code, { allPrices: [], medianPrices: [] });
    }
    const price = Number(ev.price_rub) || 0;
    const bucket = byGenre.get(code);
    bucket.allPrices.push(price);
    if (includeFree || price > 0) {
      bucket.medianPrices.push(price);
    }
  }

  const stats = new Map();
  for (const [code, bucket] of byGenre.entries()) {
    const pricesForMedian = bucket.medianPrices.length ? bucket.medianPrices : bucket.allPrices;
    stats.set(code, {
      code,
      name: state.genres[code] || code,
      count: bucket.allPrices.length,
      min: Math.min(...bucket.allPrices),
      max: Math.max(...bucket.allPrices),
      median: calcMedian(pricesForMedian),
      matchedCount: 0,
    });
  }

  state.genreStats = stats;
}

function applyFilters() {
  const threshold = Math.max(0, Number(els.thresholdInput.value) || 0);
  const direction = els.directionFilter.value;
  const selectedGenre = els.genreFilter.value;
  const selectedDistrict = els.districtFilter.value;
  const selectedStatus = els.statusFilter.value;
  const query = els.searchInput.value.trim().toLowerCase();
  const sortBy = els.sortSelect.value;

  computeGenreStats();

  const matched = [];
  let maxAbsDiff = 0;
  const matchedGenres = new Set();

  for (const ev of state.allEvents) {
    const genreStat = state.genreStats.get(ev.genre_code);
    const median = genreStat ? genreStat.median : 0;
    const price = Number(ev.price_rub) || 0;
    const diff = price - median;
    const absDiff = Math.abs(diff);

    // Основное условие варианта 46: строго больше заданной суммы
    let passesThreshold = false;
    if (direction === "any") passesThreshold = absDiff > threshold;
    else if (direction === "above") passesThreshold = diff > threshold;
    else if (direction === "below") passesThreshold = -diff > threshold;

    if (!passesThreshold) continue;

    if (genreStat) {
      genreStat.matchedCount += 1;
    }

    if (selectedGenre && ev.genre_code !== selectedGenre) continue;
    if (selectedDistrict && ev.venue?.district_code !== selectedDistrict) continue;
    if (selectedStatus && ev.status !== selectedStatus) continue;

    if (query) {
      const haystack = [
        ev.title,
        ev.artist?.name,
        ev.venue?.name,
        state.genres[ev.genre_code],
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    if (absDiff > maxAbsDiff) maxAbsDiff = absDiff;
    matchedGenres.add(ev.genre_code);

    matched.push({
      ...ev,
      _median: median,
      _diff: diff,
      _absDiff: absDiff,
    });
  }

  matched.sort((a, b) => {
    if (sortBy === "abs_diff_desc") return b._absDiff - a._absDiff;
    if (sortBy === "diff_desc") return b._diff - a._diff;
    if (sortBy === "diff_asc") return a._diff - b._diff;
    if (sortBy === "price_desc") return (b.price_rub || 0) - (a.price_rub || 0);
    if (sortBy === "price_asc") return (a.price_rub || 0) - (b.price_rub || 0);
    if (sortBy === "date_asc") return new Date(a.starts_at) - new Date(b.starts_at);
    return 0;
  });

  state.filteredEvents = matched;
  state.page = 1;

  els.kpiTotal.textContent = intFmt.format(state.allEvents.length);
  els.kpiMatched.textContent = intFmt.format(matched.length);
  els.kpiMaxDiff.textContent = matched.length ? fmtRub(maxAbsDiff) : "—";
  els.kpiGenres.textContent = intFmt.format(matchedGenres.size);
  els.exportCsvBtn.disabled = matched.length === 0;

  renderGenreSummary();
  renderEventsTable();
}

function renderGenreSummary() {
  const rows = Array.from(state.genreStats.values()).sort(
    (a, b) => b.matchedCount - a.matchedCount || b.median - a.median
  );

  if (!rows.length) {
    els.genreSummaryBody.innerHTML = `<tr><td colspan="6" class="empty-cell">Нет данных по жанрам</td></tr>`;
    return;
  }

  const activeGenre = els.genreFilter.value;

  els.genreSummaryBody.innerHTML = rows
    .map(
      (g) => `
      <tr class="clickable-row ${activeGenre === g.code ? "selected-row" : ""}" data-genre="${escapeHtml(g.code)}">
        <td><strong>${escapeHtml(g.name)}</strong></td>
        <td class="num">${intFmt.format(g.count)}</td>
        <td class="num">${fmtRub(g.min)}</td>
        <td class="num"><strong>${fmtRub(g.median)}</strong></td>
        <td class="num">${fmtRub(g.max)}</td>
        <td class="num">${intFmt.format(g.matchedCount)}</td>
      </tr>
    `
    )
    .join("");

  els.genreSummaryBody.querySelectorAll("tr[data-genre]").forEach((tr) => {
    tr.addEventListener("click", () => {
      const code = tr.dataset.genre;
      els.genreFilter.value = els.genreFilter.value === code ? "" : code;
      applyFilters();
    });
  });
}

function renderEventsTable() {
  const total = state.filteredEvents.length;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;

  const start = (state.page - 1) * state.pageSize;
  const pageItems = state.filteredEvents.slice(start, start + state.pageSize);

  if (!pageItems.length) {
    els.eventsBody.innerHTML = `<tr><td colspan="8" class="empty-cell">Событий с таким отклонением от медианы не найдено</td></tr>`;
  } else {
    els.eventsBody.innerHTML = pageItems
      .map((ev) => {
        const genreName = state.genres[ev.genre_code] || ev.genre_code;
        const districtCode = ev.venue?.district_code || "";
        const districtName = state.districts[districtCode] || districtCode;
        const venueName = ev.venue?.name || "—";
        const diffClass = ev._diff >= 0 ? "diff-above" : "diff-below";

        return `
          <tr>
            <td>${escapeHtml(formatMskDateTime(ev.starts_at))}</td>
            <td>
              <strong>${escapeHtml(ev.title)}</strong>
              ${ev.artist?.name ? `<div class="muted-note">${escapeHtml(ev.artist.name)}</div>` : ""}
            </td>
            <td>${escapeHtml(genreName)}</td>
            <td>
              ${escapeHtml(venueName)}
              ${districtName ? `<div class="muted-note">${escapeHtml(districtName)}</div>` : ""}
            </td>
            <td><span class="status-pill status-${escapeHtml(ev.status)}">${escapeHtml(ev.status)}</span></td>
            <td class="num"><strong>${ev.price_rub === 0 ? "Бесплатно" : fmtRub(ev.price_rub)}</strong></td>
            <td class="num">${fmtRub(ev._median)}</td>
            <td class="num"><span class="diff-pill ${diffClass}">${fmtSignedRub(ev._diff)}</span></td>
          </tr>
        `;
      })
      .join("");
  }

  els.pageInfo.textContent = `Страница ${state.page} из ${totalPages} (всего: ${intFmt.format(total)})`;
  els.prevPageBtn.disabled = state.page <= 1;
  els.nextPageBtn.disabled = state.page >= totalPages;
}

function exportCsv() {
  if (!state.filteredEvents.length) return;
  const sep = ";";
  const header = [
    "Дата (МСК)",
    "Событие",
    "Артист",
    "Жанр",
    "Площадка",
    "Округ",
    "Статус",
    "Цена билета (₽)",
    "Медиана жанра (₽)",
    "Отклонение (₽)",
  ].join(sep);

  const lines = state.filteredEvents.map((ev) =>
    [
      formatMskDateTime(ev.starts_at),
      ev.title,
      ev.artist?.name || "",
      state.genres[ev.genre_code] || ev.genre_code,
      ev.venue?.name || "",
      state.districts[ev.venue?.district_code] || "",
      ev.status,
      ev.price_rub,
      ev._median,
      ev._diff,
    ]
      .map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`)
      .join(sep)
  );

  const blob = new Blob(["\uFEFF" + [header, ...lines].join("\r\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `moscow-events-median-diff-${els.thresholdInput.value}rub.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function init() {
  try {
    const [genresResp, districtsResp, allEvents] = await Promise.all([
      apiGet("/meta/genres"),
      apiGet("/meta/districts"),
      fetchAllEvents(),
    ]);

    for (const item of genresResp.data || []) {
      state.genres[item.code] = item.name;
      const opt = document.createElement("option");
      opt.value = item.code;
      opt.textContent = item.name;
      els.genreFilter.appendChild(opt);
    }

    for (const item of districtsResp.data || []) {
      state.districts[item.code] = item.name;
      const opt = document.createElement("option");
      opt.value = item.code;
      opt.textContent = item.name;
      els.districtFilter.appendChild(opt);
    }

    state.allEvents = allEvents;
    els.datasetBadge.textContent = `Загружено событий: ${intFmt.format(allEvents.length)}`;
    applyFilters();
  } catch (err) {
    els.datasetBadge.textContent = "Ошибка API";
    showAlert(`Не удалось загрузить данные: ${err.message}`);
  }
}

els.filterForm.addEventListener("submit", (e) => {
  e.preventDefault();
  applyFilters();
});

[
  els.directionFilter,
  els.genreFilter,
  els.districtFilter,
  els.statusFilter,
  els.sortSelect,
  els.includeFreeCheckbox,
].forEach((el) => el.addEventListener("change", applyFilters));

els.searchInput.addEventListener("input", applyFilters);

document.querySelectorAll(".chip[data-threshold]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".chip[data-threshold]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    els.thresholdInput.value = btn.dataset.threshold;
    applyFilters();
  });
});

els.thresholdInput.addEventListener("input", () => {
  document.querySelectorAll(".chip[data-threshold]").forEach((b) => {
    b.classList.toggle("active", b.dataset.threshold === els.thresholdInput.value);
  });
});

els.resetBtn.addEventListener("click", () => {
  els.thresholdInput.value = "1000";
  els.directionFilter.value = "any";
  els.genreFilter.value = "";
  els.districtFilter.value = "";
  els.statusFilter.value = "";
  els.searchInput.value = "";
  els.sortSelect.value = "abs_diff_desc";
  els.includeFreeCheckbox.checked = true;
  document.querySelectorAll(".chip[data-threshold]").forEach((b) => {
    b.classList.toggle("active", b.dataset.threshold === "1000");
  });
  applyFilters();
});

els.prevPageBtn.addEventListener("click", () => {
  if (state.page > 1) {
    state.page -= 1;
    renderEventsTable();
  }
});

els.nextPageBtn.addEventListener("click", () => {
  state.page += 1;
  renderEventsTable();
});

els.exportCsvBtn.addEventListener("click", exportCsv);

init();
