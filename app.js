// ========================================================
// KONFIGURASI API GOOGLE APPS SCRIPT
// Tempelkan URL Web App hasil Deploy Apps Script di bawah ini:
// ========================================================
const API_URL = "https://script.google.com/macros/s/AKfycbyqSZi5BN4p3h1idFkJ365uwpUwYOBhCMvJutX48tLTvq0P6fAr6JqBo380aYJQZurL5Q/exec";

const STORAGE_PIN_KEY = "tml_session_pin";
const IDLE_TIMEOUT_MS = 60 * 1000; // 1 menit tanpa interaksi -> refresh & kunci ulang

// State Aplikasi
const state = {
  pin: "",
  omset: [],
  belanja: [],
  pelanggan: [],
  hutang: [],
  tabungan: [],
  clientIpCache: null,
  newCustomerTarget: null,
  editingContext: null,
  idleTimer: null,
  lastActivityAt: Date.now()
};

// ========================================================
// INISIALISASI
// ========================================================
document.addEventListener("DOMContentLoaded", () => {
  initDefaults();
  bindEvents();
  setupIdleAutoLock();

  const savedPin = localStorage.getItem(STORAGE_PIN_KEY);
  if (savedPin) {
    state.pin = savedPin;
    showAppShell();
    resetIdleTimer();
    loadAllData();
  } else {
    showPinScreen();
  }
});

function initDefaults() {
  const today = getTodayYMD();
  const currentMonth = today.slice(0, 7);

  ["omset-tanggal", "belanja-tanggal", "hutang-tanggal", "tabungan-tanggal"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = today;
  });

  const filterOmset = document.getElementById("filter-omset-bulan");
  const filterBelanja = document.getElementById("filter-belanja-bulan");
  if (filterOmset) filterOmset.value = currentMonth;
  if (filterBelanja) filterBelanja.value = currentMonth;

  document.getElementById("today-label").textContent = formatTanggalIndo(today);
  document.getElementById("month-label").textContent = formatBulanIndo(currentMonth);
}

// ========================================================
// AUTO LOCK & REFRESH OTOMATIS 1 MENIT TANPA INTERAKSI
// ========================================================
function setupIdleAutoLock() {
  const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "input", "click"];
  events.forEach((evt) => {
    document.addEventListener(evt, () => {
      if (state.pin) resetIdleTimer();
    }, { passive: true });
  });

  // Tangani jika HP/tab sempat ditinggal di background >= 1 menit
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.pin) {
      if (Date.now() - state.lastActivityAt >= IDLE_TIMEOUT_MS) {
        forceIdleRefresh();
      } else {
        resetIdleTimer();
      }
    }
  });
}

function resetIdleTimer() {
  state.lastActivityAt = Date.now();
  clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    if (state.pin) forceIdleRefresh();
  }, IDLE_TIMEOUT_MS);
}

function forceIdleRefresh() {
  localStorage.removeItem(STORAGE_PIN_KEY);
  state.pin = "";
  window.location.reload();
}

// ========================================================
// EVENT LISTENERS
// ========================================================
function bindEvents() {
  // Login PIN
  document.getElementById("pin-form").addEventListener("submit", handleLogin);

  // Header refresh
  document.getElementById("btn-refresh").addEventListener("click", () => loadAllData(true));

  // Bottom Navigation (5 Tab)
  document.querySelectorAll(".bottom-nav .nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Sub-tabs (Hutang & Tabungan)
  document.querySelectorAll(".subtab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const bar = btn.closest(".subtab-bar");
      const moduleName = bar.dataset.module;
      bar.querySelectorAll(".subtab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");

      const section = document.getElementById(`tab-${moduleName}`);
      section.querySelectorAll(".subtab-panel").forEach((p) => p.classList.remove("active"));
      document.getElementById(btn.dataset.subtab).classList.add("active");
    });
  });

  // Format Rupiah Otomatis saat mengetik
  document.addEventListener("input", (e) => {
    if (e.target.classList.contains("rupiah-input")) {
      formatRupiahInput(e.target);
      if (e.target.id === "omset-tunai" || e.target.id === "omset-saldo") {
        updateOmsetPreview();
      }
    }
  });

  // Submit Forms
  document.getElementById("form-omset").addEventListener("submit", submitOmset);
  document.getElementById("form-belanja").addEventListener("submit", submitBelanja);
  document.getElementById("form-hutang").addEventListener("submit", submitHutang);
  document.getElementById("form-tabungan").addEventListener("submit", submitTabungan);
  document.getElementById("form-pelanggan-baru").addEventListener("submit", submitPelangganBaru);
  document.getElementById("form-edit").addEventListener("submit", submitEditModal);

  // Filter & Pencarian Riwayat
  document.getElementById("filter-omset-bulan").addEventListener("change", renderOmsetList);
  document.getElementById("filter-belanja-jenis").addEventListener("change", renderBelanjaList);
  document.getElementById("filter-belanja-bulan").addEventListener("change", renderBelanjaList);
  document.getElementById("search-hutang").addEventListener("input", renderHutangViews);
  document.getElementById("search-tabungan").addEventListener("input", renderTabunganViews);

  // Tombol + Pelanggan Baru
  document.querySelectorAll("[data-open-new-customer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.newCustomerTarget = btn.dataset.openNewCustomer;
      document.getElementById("form-pelanggan-baru").reset();
      openModal("modal-pelanggan");
    });
  });

  // Tutup Modal
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll(".modal-overlay").forEach((overlay) => {
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeModal(overlay.id);
    });
  });

  // Autocomplete Dropdown: Pelanggan (Hutang & Tabungan) + Supplier (Belanja)
  setupCustomerAutocomplete("hutang");
  setupCustomerAutocomplete("tabungan");
  setupSupplierAutocomplete();
}

// ========================================================
// AUTENTIKASI & API COMMUNICATION (ANTI-CORS)
// ========================================================
async function handleLogin(e) {
  e.preventDefault();
  const pinInput = document.getElementById("pin-input");
  const errorEl = document.getElementById("pin-error");
  const btn = document.getElementById("btn-login");
  const pin = pinInput.value.trim();

  if (!pin) return;
  if (API_URL.includes("https://script.google.com/macros/s/AKfycbyqSZi5BN4p3h1idFkJ365uwpUwYOBhCMvJutX48tLTvq0P6fAr6JqBo380aYJQZurL5Q/exec")) {
    errorEl.textContent = "URL Web App belum diisi di file app.js.";
    errorEl.classList.remove("hidden");
    return;
  }

  errorEl.classList.add("hidden");
  setButtonLoading(btn, true, "Memeriksa PIN...");

  try {
    const url = `${API_URL}?action=verifyPin&pin=${encodeURIComponent(pin)}`;
    const res = await fetch(url);
    const json = await res.json();

    if (json.status === "success") {
      state.pin = pin;
      localStorage.setItem(STORAGE_PIN_KEY, pin);
      pinInput.value = "";
      showAppShell();
      resetIdleTimer();
      await loadAllData();
    } else {
      errorEl.textContent = json.message || "PIN salah.";
      errorEl.classList.remove("hidden");
    }
  } catch (err) {
    errorEl.textContent = "Gagal terhubung ke server. Periksa koneksi internet atau API_URL.";
    errorEl.classList.remove("hidden");
  } finally {
    setButtonLoading(btn, false, "Buka Catatan Toko");
  }
}

function handleSessionExpired() {
  localStorage.removeItem(STORAGE_PIN_KEY);
  state.pin = "";
  clearTimeout(state.idleTimer);
  showPinScreen();
}

async function loadAllData(showNotif = false) {
  const refreshBtn = document.getElementById("btn-refresh");
  refreshBtn.classList.add("spinning");

  try {
    const url = `${API_URL}?action=getAll&pin=${encodeURIComponent(state.pin)}`;
    const res = await fetch(url);
    const json = await res.json();

    if (json.code === "UNAUTHORIZED") {
      handleSessionExpired();
      showToast("PIN berubah atau tidak valid. Silakan masuk ulang.", true);
      return;
    }

    if (json.status !== "success") {
      throw new Error(json.message || "Gagal memuat data.");
    }

    state.omset = json.data.omset || [];
    state.belanja = json.data.belanja || [];
    state.pelanggan = json.data.pelanggan || [];
    state.hutang = json.data.hutang || [];
    state.tabungan = json.data.tabungan || [];

    renderAll();
    if (showNotif) showToast("Data berhasil diperbarui.");
  } catch (err) {
    showToast(err.message || "Gagal memuat data dari Google Sheets.", true);
  } finally {
    refreshBtn.classList.remove("spinning");
  }
}

/**
 * Semua request POST memakai Content-Type: text/plain;charset=utf-8
 * agar bebas CORS preflight di Google Apps Script.
 */
async function postToApi(action, data, submitBtn, defaultBtnText) {
  setButtonLoading(submitBtn, true, "Menyimpan...");
  try {
    const meta = await collectClientMetadata();
    const res = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify({
        pin: state.pin,
        action: action,
        data: data,
        meta: meta
      })
    });

    const json = await res.json();
    if (json.code === "UNAUTHORIZED") {
      handleSessionExpired();
      throw new Error("Sesi tidak valid. Silakan masukkan PIN kembali.");
    }
    if (json.status !== "success") {
      throw new Error(json.message || "Gagal menyimpan data.");
    }

    return json;
  } finally {
    setButtonLoading(submitBtn, false, defaultBtnText);
  }
}

// ========================================================
// AUDIT METADATA (CLIENT-SIDE: OS/BROWSER & IP LOKASI)
// ========================================================
function detectDeviceInfo() {
  const ua = navigator.userAgent || "";
  let os = "Lainnya";
  if (/Android/i.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X/i.test(ua)) os = "macOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  let browser = "Browser";
  if (/Edg/i.test(ua)) browser = "Edge";
  else if (/OPR|Opera/i.test(ua)) browser = "Opera";
  else if (/Chrome/i.test(ua)) browser = "Chrome";
  else if (/Safari/i.test(ua)) browser = "Safari";
  else if (/Firefox/i.test(ua)) browser = "Firefox";

  return `${os} - ${browser}`;
}

async function getClientIpLocation() {
  if (state.clientIpCache) return state.clientIpCache;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 2000);

  try {
    const res = await fetch("https://ipapi.co/json/", { signal: controller.signal });
    clearTimeout(timeoutId);
    if (!res.ok) return "Tidak terdeteksi";
    const info = await res.json();
    const parts = [info.ip, info.city, info.org].filter(Boolean);
    const result = parts.length ? parts.join(" | ") : "Tidak terdeteksi";
    state.clientIpCache = result;
    return result;
  } catch (e) {
    clearTimeout(timeoutId);
    return "Tidak terdeteksi";
  }
}

async function collectClientMetadata() {
  const lokasiIp = await getClientIpLocation();
  return {
    perangkat: detectDeviceInfo(),
    lokasiIp: lokasiIp
  };
}

// ========================================================
// SUBMIT HANDLERS (5 MODUL + PELANGGAN BARU)
// ========================================================
async function submitOmset(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("[data-submit-btn]");

  const payload = {
    Tanggal: document.getElementById("omset-tanggal").value,
    Omset_Tunai: parseRupiah(document.getElementById("omset-tunai").value),
    Omset_Saldo: parseRupiah(document.getElementById("omset-saldo").value),
    Catatan: document.getElementById("omset-catatan").value.trim()
  };

  try {
    const res = await postToApi("addOmset", payload, btn, "Simpan Omset");
    showToast(res.message);
    form.reset();
    document.getElementById("omset-tanggal").value = getTodayYMD();
    updateOmsetPreview();
    await loadAllData();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function submitBelanja(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("[data-submit-btn]");
  const sumberChecked = form.querySelector('input[name="belanja-sumber"]:checked');

  const nominal = parseRupiah(document.getElementById("belanja-nominal").value);
  if (nominal <= 0) {
    showToast("Nominal belanja harus lebih dari Rp 0.", true);
    return;
  }

  const payload = {
    Tanggal: document.getElementById("belanja-tanggal").value,
    Jenis: document.getElementById("belanja-jenis").value,
    Supplier: document.getElementById("belanja-supplier").value.trim(),
    Nominal: nominal,
    Sumber_Dana: sumberChecked ? sumberChecked.value : "Uang Laci",
    Keterangan: document.getElementById("belanja-keterangan").value.trim()
  };

  try {
    const res = await postToApi("addBelanja", payload, btn, "Simpan Belanja");
    showToast(res.message);
    form.reset();
    document.getElementById("belanja-tanggal").value = getTodayYMD();
    form.querySelector('input[name="belanja-sumber"][value="Uang Laci"]').checked = true;
    await loadAllData();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function submitHutang(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("[data-submit-btn]");

  const idPelanggan = document.getElementById("hutang-pelanggan-id").value.trim();
  const namaPelanggan = document.getElementById("hutang-pelanggan-input").value.trim();
  const nominal = parseRupiah(document.getElementById("hutang-nominal").value);

  if (!idPelanggan) {
    showToast("Pilih pelanggan dari daftar atau klik '+ Pelanggan Baru'.", true);
    return;
  }
  if (nominal <= 0) {
    showToast("Nominal harus lebih dari Rp 0.", true);
    return;
  }

  const payload = {
    Tanggal: document.getElementById("hutang-tanggal").value,
    ID_Pelanggan: idPelanggan,
    Nama_Pelanggan: namaPelanggan,
    Tipe: document.getElementById("hutang-tipe").value,
    Nominal: nominal,
    Keterangan: document.getElementById("hutang-keterangan").value.trim()
  };

  try {
    const res = await postToApi("addHutang", payload, btn, "Simpan Hutang");
    showToast(res.message);
    form.reset();
    document.getElementById("hutang-pelanggan-id").value = "";
    document.getElementById("hutang-tanggal").value = getTodayYMD();
    await loadAllData();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function submitTabungan(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("[data-submit-btn]");

  const idPelanggan = document.getElementById("tabungan-pelanggan-id").value.trim();
  const namaPelanggan = document.getElementById("tabungan-pelanggan-input").value.trim();
  const nominal = parseRupiah(document.getElementById("tabungan-nominal").value);

  if (!idPelanggan) {
    showToast("Pilih peserta dari daftar atau klik '+ Pelanggan Baru'.", true);
    return;
  }
  if (nominal <= 0) {
    showToast("Nominal harus lebih dari Rp 0.", true);
    return;
  }

  const payload = {
    Tanggal: document.getElementById("tabungan-tanggal").value,
    ID_Pelanggan: idPelanggan,
    Nama_Pelanggan: namaPelanggan,
    Tipe: document.getElementById("tabungan-tipe").value,
    Nominal: nominal,
    Keterangan: document.getElementById("tabungan-keterangan").value.trim()
  };

  try {
    const res = await postToApi("addTabungan", payload, btn, "Simpan Tabungan");
    showToast(res.message);
    form.reset();
    document.getElementById("tabungan-pelanggan-id").value = "";
    document.getElementById("tabungan-tanggal").value = getTodayYMD();
    await loadAllData();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function submitPelangganBaru(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("[data-submit-btn]");

  const payload = {
    Nama: document.getElementById("new-pelanggan-nama").value.trim(),
    Catatan_Alamat: document.getElementById("new-pelanggan-alamat").value.trim()
  };

  try {
    const res = await postToApi("addPelanggan", payload, btn, "Simpan Pelanggan");
    const newCustomer = res.record;
    state.pelanggan.push(newCustomer);

    if (state.newCustomerTarget === "hutang" || state.newCustomerTarget === "tabungan") {
      document.getElementById(`${state.newCustomerTarget}-pelanggan-id`).value = newCustomer.ID_Pelanggan;
      document.getElementById(`${state.newCustomerTarget}-pelanggan-input`).value = newCustomer.Nama;
    }

    closeModal("modal-pelanggan");
    showToast(res.message);
    await loadAllData();
  } catch (err) {
    showToast(err.message, true);
  }
}

// ========================================================
// RENDER DASHBOARD & LISTS
// ========================================================
function renderAll() {
  renderDashboard();
  renderOmsetList();
  renderBelanjaList();
  renderHutangViews();
  renderTabunganViews();
}

function renderDashboard() {
  const today = getTodayYMD();
  const monthPrefix = today.slice(0, 7);

  // Omset Hari Ini
  const omsetToday = state.omset.filter((r) => r.Tanggal === today);
  const tunaiToday = omsetToday.reduce((sum, r) => sum + Number(r.Omset_Tunai || 0), 0);
  const saldoToday = omsetToday.reduce((sum, r) => sum + Number(r.Omset_Saldo || 0), 0);
  const totalOmsetToday = tunaiToday + saldoToday;

  document.getElementById("kpi-omset-tunai").textContent = formatRp(tunaiToday);
  document.getElementById("kpi-omset-saldo").textContent = formatRp(saldoToday);
  document.getElementById("kpi-omset-total").textContent = formatRp(totalOmsetToday);

  // Belanja Hari Ini
  const belanjaToday = state.belanja.filter((r) => r.Tanggal === today);
  const totalBelanjaToday = belanjaToday.reduce((sum, r) => sum + Number(r.Nominal || 0), 0);
  document.getElementById("kpi-belanja-today").textContent = formatRp(totalBelanjaToday);
  document.getElementById("kpi-belanja-count").textContent = `${belanjaToday.length} transaksi hari ini`;

  // Total Piutang Aktif
  const debtors = computeDebtorsSummary().filter((d) => d.sisa > 0);
  const totalPiutang = debtors.reduce((sum, d) => sum + d.sisa, 0);
  document.getElementById("kpi-piutang-aktif").textContent = formatRp(totalPiutang);
  document.getElementById("kpi-piutang-orang").textContent = `${debtors.length} pelanggan`;

  // Total Saldo Tabungan
  const savers = computeSaversSummary().filter((s) => s.saldo !== 0 || s.setor > 0);
  const totalTabungan = savers.reduce((sum, s) => sum + s.saldo, 0);
  document.getElementById("kpi-tabungan-saldo").textContent = formatRp(totalTabungan);
  document.getElementById("kpi-tabungan-orang").textContent = `${savers.length} peserta`;

  // Rekap Bulan Berjalan
  const omsetBulan = state.omset
    .filter((r) => String(r.Tanggal || "").startsWith(monthPrefix))
    .reduce((sum, r) => sum + Number(r.Total_Omset || 0), 0);
  const belanjaBulan = state.belanja
    .filter((r) => String(r.Tanggal || "").startsWith(monthPrefix))
    .reduce((sum, r) => sum + Number(r.Nominal || 0), 0);
  const selisih = omsetBulan - belanjaBulan;

  document.getElementById("rekap-omset-bulan").textContent = formatRp(omsetBulan);
  document.getElementById("rekap-belanja-bulan").textContent = formatRp(belanjaBulan);
  const selisihEl = document.getElementById("rekap-selisih-bulan");
  selisihEl.textContent = formatRp(selisih);
  selisihEl.className = selisih >= 0 ? "text-green" : "text-danger";
}

function renderOmsetList() {
  const container = document.getElementById("list-omset");
  const monthFilter = document.getElementById("filter-omset-bulan").value;

  const items = state.omset
    .filter((r) => !monthFilter || String(r.Tanggal || "").startsWith(monthFilter))
    .slice()
    .sort((a, b) => String(b.Tanggal).localeCompare(String(a.Tanggal)));

  if (!items.length) {
    container.innerHTML = `<div class="empty-state">Belum ada catatan omset pada periode ini.</div>`;
    return;
  }

  container.innerHTML = items.map((r) => `
    <div class="history-card">
      <div class="history-top">
        <div>
          <div class="history-title">${formatTanggalIndo(r.Tanggal)}</div>
          <div class="history-date">Tunai: ${formatRp(r.Omset_Tunai)} • Saldo: ${formatRp(r.Omset_Saldo)}</div>
        </div>
        <div class="history-amount text-green">${formatRp(r.Total_Omset)}</div>
      </div>
      ${r.Catatan ? `<div class="history-meta">${escapeHtml(r.Catatan)}</div>` : ""}
      <div class="history-bottom">
        <span class="history-date">Update: ${escapeHtml(r.Updated_At || "-")}</span>
        <button type="button" class="btn-edit" onclick="openEditModal('omset', '${escapeHtml(r.ID_Omset)}')">Edit</button>
      </div>
    </div>
  `).join("");
}

function renderBelanjaList() {
  const container = document.getElementById("list-belanja");
  const jenisFilter = document.getElementById("filter-belanja-jenis").value;
  const monthFilter = document.getElementById("filter-belanja-bulan").value;

  const items = state.belanja
    .filter((r) => (!jenisFilter || r.Jenis === jenisFilter) && (!monthFilter || String(r.Tanggal || "").startsWith(monthFilter)))
    .slice()
    .sort((a, b) => String(b.Tanggal).localeCompare(String(a.Tanggal)));

  if (!items.length) {
    container.innerHTML = `<div class="empty-state">Belum ada catatan belanja pada filter ini.</div>`;
    return;
  }

  container.innerHTML = items.map((r) => {
    const sumberBadgeClass =
      r.Sumber_Dana === "Uang Laci" ? "badge-green" :
      r.Sumber_Dana === "Uang Dalam" ? "badge-blue" : "badge-amber";

    return `
      <div class="history-card">
        <div class="history-top">
          <div>
            <div class="history-title">${escapeHtml(r.Supplier || r.Jenis)}</div>
            <div class="history-date">${formatTanggalIndo(r.Tanggal)}</div>
          </div>
          <div class="history-amount text-danger">${formatRp(r.Nominal)}</div>
        </div>
        <div class="history-meta">${escapeHtml(r.Keterangan)}</div>
        <div class="history-bottom">
          <div class="badges-wrap">
            <span class="badge badge-gray">${escapeHtml(r.Jenis)}</span>
            <span class="badge ${sumberBadgeClass}">${escapeHtml(r.Sumber_Dana)}</span>
          </div>
          <button type="button" class="btn-edit" onclick="openEditModal('belanja', '${escapeHtml(r.ID_Belanja)}')">Edit</button>
        </div>
      </div>
    `;
  }).join("");
}

function matchesSearchQuery(query, fields) {
  if (!query) return true;
  const q = query.toLowerCase();
  const qDigits = q.replace(/\D/g, "");

  return fields.some((val) => {
    const str = String(val ?? "").toLowerCase();
    if (str.includes(q)) return true;
    if (qDigits && typeof val === "number" && String(val).includes(qDigits)) return true;
    return false;
  });
}

function computeDebtorsSummary() {
  const map = {};
  state.hutang.forEach((h) => {
    const id = h.ID_Pelanggan;
    if (!map[id]) {
      map[id] = {
        ID_Pelanggan: id,
        Nama_Pelanggan: h.Nama_Pelanggan,
        tambah: 0,
        bayar: 0,
        sisa: 0,
        keterangans: [],
        nominals: []
      };
    }
    const nom = Number(h.Nominal || 0);
    if (h.Tipe === "TAMBAH") map[id].tambah += nom;
    else if (h.Tipe === "BAYAR") map[id].bayar += nom;
    map[id].sisa = map[id].tambah - map[id].bayar;
    if (h.Keterangan) map[id].keterangans.push(h.Keterangan);
    map[id].nominals.push(nom, formatRp(nom));
  });
  return Object.values(map).sort((a, b) => b.sisa - a.sisa);
}

function renderHutangViews() {
  const query = (document.getElementById("search-hutang").value || "").trim();

  // Sub-tampilan 1: Daftar Penghutang aktif > Rp 0 (atau hasil pencarian)
  const debtorsEl = document.getElementById("list-penghutang");
  const debtors = computeDebtorsSummary()
    .filter((d) => d.sisa > 0)
    .filter((d) => matchesSearchQuery(query, [
      d.Nama_Pelanggan,
      d.sisa,
      formatRp(d.sisa),
      d.tambah,
      d.bayar,
      ...d.keterangans,
      ...d.nominals
    ]));

  if (!debtors.length) {
    debtorsEl.innerHTML = `<div class="empty-state">${query ? "Tidak ada penghutang yang cocok dengan pencarian." : "Tidak ada pelanggan yang memiliki hutang aktif."}</div>`;
  } else {
    debtorsEl.innerHTML = debtors.map((d) => `
      <div class="history-card clickable" onclick="openCustomerDetail('hutang', '${escapeHtml(d.ID_Pelanggan)}')">
        <div class="history-top">
          <div>
            <div class="history-title">${escapeHtml(d.Nama_Pelanggan)}</div>
            <div class="history-date">Total Bon: ${formatRp(d.tambah)} • Terbayar: ${formatRp(d.bayar)}</div>
          </div>
          <div class="history-amount text-amber">${formatRp(d.sisa)}</div>
        </div>
        <div class="history-bottom">
          <span class="badge badge-amber">Klik untuk lihat rincian</span>
        </div>
      </div>
    `).join("");
  }

  // Sub-tampilan 2: Semua Riwayat Transaksi Hutang
  const historyEl = document.getElementById("list-hutang-riwayat");
  const items = state.hutang
    .filter((r) => matchesSearchQuery(query, [
      r.Nama_Pelanggan,
      r.Nominal,
      formatRp(r.Nominal),
      r.Keterangan,
      r.Tipe,
      r.Tanggal
    ]))
    .slice()
    .sort((a, b) => String(b.Tanggal).localeCompare(String(a.Tanggal)));

  if (!items.length) {
    historyEl.innerHTML = `<div class="empty-state">${query ? "Tidak ada riwayat hutang yang cocok dengan pencarian." : "Belum ada riwayat transaksi hutang."}</div>`;
  } else {
    historyEl.innerHTML = items.map((r) => `
      <div class="history-card">
        <div class="history-top">
          <div>
            <div class="history-title">${escapeHtml(r.Nama_Pelanggan)}</div>
            <div class="history-date">${formatTanggalIndo(r.Tanggal)}</div>
          </div>
          <div class="history-amount ${r.Tipe === "TAMBAH" ? "text-amber" : "text-green"}">
            ${r.Tipe === "TAMBAH" ? "+" : "-"} ${formatRp(r.Nominal)}
          </div>
        </div>
        ${r.Keterangan ? `<div class="history-meta">${escapeHtml(r.Keterangan)}</div>` : ""}
        <div class="history-bottom">
          <span class="badge ${r.Tipe === "TAMBAH" ? "badge-amber" : "badge-green"}">${escapeHtml(r.Tipe)}</span>
          <button type="button" class="btn-edit" onclick="openEditModal('hutang', '${escapeHtml(r.ID_Hutang)}')">Edit</button>
        </div>
      </div>
    `).join("");
  }
}

function computeSaversSummary() {
  const map = {};
  state.tabungan.forEach((t) => {
    const id = t.ID_Pelanggan;
    if (!map[id]) {
      map[id] = {
        ID_Pelanggan: id,
        Nama_Pelanggan: t.Nama_Pelanggan,
        setor: 0,
        terpakai: 0,
        saldo: 0,
        keterangans: [],
        nominals: []
      };
    }
    const nom = Number(t.Nominal || 0);
    if (t.Tipe === "SETOR") map[id].setor += nom;
    else map[id].terpakai += nom;
    map[id].saldo = map[id].setor - map[id].terpakai;
    if (t.Keterangan) map[id].keterangans.push(t.Keterangan);
    map[id].nominals.push(nom, formatRp(nom));
  });
  return Object.values(map).sort((a, b) => b.saldo - a.saldo);
}

function renderTabunganViews() {
  const query = (document.getElementById("search-tabungan").value || "").trim();

  // Sub-tampilan 1: Daftar Penabung
  const saversEl = document.getElementById("list-penabung");
  const savers = computeSaversSummary().filter((s) =>
    matchesSearchQuery(query, [
      s.Nama_Pelanggan,
      s.saldo,
      formatRp(s.saldo),
      s.setor,
      s.terpakai,
      ...s.keterangans,
      ...s.nominals
    ])
  );

  if (!savers.length) {
    saversEl.innerHTML = `<div class="empty-state">${query ? "Tidak ada penabung yang cocok dengan pencarian." : "Belum ada peserta tabungan."}</div>`;
  } else {
    saversEl.innerHTML = savers.map((s) => `
      <div class="history-card clickable" onclick="openCustomerDetail('tabungan', '${escapeHtml(s.ID_Pelanggan)}')">
        <div class="history-top">
          <div>
            <div class="history-title">${escapeHtml(s.Nama_Pelanggan)}</div>
            <div class="history-date">Total Setor: ${formatRp(s.setor)} • Terpakai: ${formatRp(s.terpakai)}</div>
          </div>
          <div class="history-amount text-green">${formatRp(s.saldo)}</div>
        </div>
        <div class="history-bottom">
          <span class="badge badge-green">Sisa Saldo • Klik rincian</span>
        </div>
      </div>
    `).join("");
  }

  // Sub-tampilan 2: Riwayat Mutasi Tabungan
  const historyEl = document.getElementById("list-tabungan-riwayat");
  const items = state.tabungan
    .filter((r) => matchesSearchQuery(query, [
      r.Nama_Pelanggan,
      r.Nominal,
      formatRp(r.Nominal),
      r.Keterangan,
      r.Tipe,
      r.Tanggal
    ]))
    .slice()
    .sort((a, b) => String(b.Tanggal).localeCompare(String(a.Tanggal)));

  if (!items.length) {
    historyEl.innerHTML = `<div class="empty-state">${query ? "Tidak ada riwayat mutasi yang cocok dengan pencarian." : "Belum ada riwayat mutasi tabungan."}</div>`;
  } else {
    historyEl.innerHTML = items.map((r) => {
      const isSetor = r.Tipe === "SETOR";
      return `
        <div class="history-card">
          <div class="history-top">
            <div>
              <div class="history-title">${escapeHtml(r.Nama_Pelanggan)}</div>
              <div class="history-date">${formatTanggalIndo(r.Tanggal)}</div>
            </div>
            <div class="history-amount ${isSetor ? "text-green" : "text-danger"}">
              ${isSetor ? "+" : "-"} ${formatRp(r.Nominal)}
            </div>
          </div>
          ${r.Keterangan ? `<div class="history-meta">${escapeHtml(r.Keterangan)}</div>` : ""}
          <div class="history-bottom">
            <span class="badge ${isSetor ? "badge-green" : "badge-red"}">${escapeHtml(r.Tipe)}</span>
            <button type="button" class="btn-edit" onclick="openEditModal('tabungan', '${escapeHtml(r.ID_Tabungan)}')">Edit</button>
          </div>
        </div>
      `;
    }).join("");
  }
}

// ========================================================
// AUTOCOMPLETE DROPDOWN (PELANGGAN & SUPPLIER BELANJA)
// ========================================================
function setupCustomerAutocomplete(target) {
  const input = document.getElementById(`${target}-pelanggan-input`);
  const hiddenId = document.getElementById(`${target}-pelanggan-id`);
  const dropdown = document.getElementById(`${target}-pelanggan-dropdown`);

  function renderDropdown(query) {
    const q = query.trim().toLowerCase();
    const matches = state.pelanggan
      .filter((p) => String(p.Nama || "").toLowerCase().includes(q))
      .slice(0, 15);

    if (!matches.length) {
      dropdown.innerHTML = `<div class="autocomplete-item"><small>Tidak ditemukan. Klik "+ Pelanggan Baru".</small></div>`;
    } else {
      dropdown.innerHTML = matches.map((p) => `
        <div class="autocomplete-item" data-id="${escapeHtml(p.ID_Pelanggan)}" data-nama="${escapeHtml(p.Nama)}">
          <strong>${escapeHtml(p.Nama)}</strong>
          <small>${escapeHtml(p.Catatan_Alamat || "")}</small>
        </div>
      `).join("");
    }
    dropdown.classList.remove("hidden");
  }

  input.addEventListener("focus", () => renderDropdown(input.value));
  input.addEventListener("input", () => {
    hiddenId.value = "";
    renderDropdown(input.value);
  });

  dropdown.addEventListener("click", (e) => {
    const item = e.target.closest(".autocomplete-item");
    if (!item || !item.dataset.id) return;
    input.value = item.dataset.nama;
    hiddenId.value = item.dataset.id;
    dropdown.classList.add("hidden");
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".autocomplete-wrap")) {
      dropdown.classList.add("hidden");
    }
  });
}

function setupSupplierAutocomplete() {
  const input = document.getElementById("belanja-supplier");
  const dropdown = document.getElementById("belanja-supplier-dropdown");

  function renderDropdown(query) {
    const q = query.trim().toLowerCase();
    const allSuppliers = [...new Set(
      state.belanja.map((b) => String(b.Supplier || "").trim()).filter(Boolean)
    )].sort();

    const matches = allSuppliers.filter((s) => s.toLowerCase().includes(q)).slice(0, 15);

    if (!matches.length) {
      if (q) {
        dropdown.innerHTML = `<div class="autocomplete-item"><small>Supplier baru: "${escapeHtml(query.trim())}" akan tersimpan</small></div>`;
        dropdown.classList.remove("hidden");
      } else {
        dropdown.classList.add("hidden");
      }
      return;
    }

    dropdown.innerHTML = matches.map((s) => `
      <div class="autocomplete-item" data-supplier="${escapeHtml(s)}">
        <strong>${escapeHtml(s)}</strong>
        <small>Pilih</small>
      </div>
    `).join("");
    dropdown.classList.remove("hidden");
  }

  input.addEventListener("focus", () => renderDropdown(input.value));
  input.addEventListener("input", () => renderDropdown(input.value));

  dropdown.addEventListener("click", (e) => {
    const item = e.target.closest(".autocomplete-item");
    if (!item || !item.dataset.supplier) return;
    input.value = item.dataset.supplier;
    dropdown.classList.add("hidden");
  });
}

// ========================================================
// MODAL DETAIL PELANGGAN
// ========================================================
window.openCustomerDetail = function(moduleName, idPelanggan) {
  const customer = state.pelanggan.find((p) => p.ID_Pelanggan === idPelanggan) || {};
  document.getElementById("detail-nama").textContent = customer.Nama || "Pelanggan";
  document.getElementById("detail-alamat").textContent = customer.Catatan_Alamat || "Tanpa catatan alamat";

  const summaryBox = document.getElementById("detail-summary-box");
  const listEl = document.getElementById("detail-history-list");

  if (moduleName === "hutang") {
    const txs = state.hutang
      .filter((h) => h.ID_Pelanggan === idPelanggan)
      .sort((a, b) => String(b.Tanggal).localeCompare(String(a.Tanggal)));

    const totalBon = txs.filter((t) => t.Tipe === "TAMBAH").reduce((s, t) => s + Number(t.Nominal || 0), 0);
    const totalBayar = txs.filter((t) => t.Tipe === "BAYAR").reduce((s, t) => s + Number(t.Nominal || 0), 0);
    const sisa = totalBon - totalBayar;

    summaryBox.innerHTML = `
      <div>
        <div class="history-date">Sisa Hutang Saat Ini</div>
        <strong class="text-amber" style="font-size:1.15rem">${formatRp(sisa)}</strong>
      </div>
      <div style="text-align:right;font-size:0.8rem">
        <div>Bon: ${formatRp(totalBon)}</div>
        <div>Bayar: ${formatRp(totalBayar)}</div>
      </div>
    `;

    listEl.innerHTML = txs.map((r) => `
      <div class="history-card">
        <div class="history-top">
          <div>
            <span class="badge ${r.Tipe === "TAMBAH" ? "badge-amber" : "badge-green"}">${escapeHtml(r.Tipe)}</span>
            <span class="history-date" style="margin-left:6px">${formatTanggalIndo(r.Tanggal)}</span>
          </div>
          <div class="history-amount ${r.Tipe === "TAMBAH" ? "text-amber" : "text-green"}">${formatRp(r.Nominal)}</div>
        </div>
        ${r.Keterangan ? `<div class="history-meta">${escapeHtml(r.Keterangan)}</div>` : ""}
      </div>
    `).join("");
  } else {
    const txs = state.tabungan
      .filter((t) => t.ID_Pelanggan === idPelanggan)
      .sort((a, b) => String(b.Tanggal).localeCompare(String(a.Tanggal)));

    const totalSetor = txs.filter((t) => t.Tipe === "SETOR").reduce((s, t) => s + Number(t.Nominal || 0), 0);
    const totalPakai = txs.filter((t) => t.Tipe !== "SETOR").reduce((s, t) => s + Number(t.Nominal || 0), 0);
    const saldo = totalSetor - totalPakai;

    summaryBox.innerHTML = `
      <div>
        <div class="history-date">Saldo Tabungan Saat Ini</div>
        <strong class="text-green" style="font-size:1.15rem">${formatRp(saldo)}</strong>
      </div>
      <div style="text-align:right;font-size:0.8rem">
        <div>Setor: ${formatRp(totalSetor)}</div>
        <div>Terpakai: ${formatRp(totalPakai)}</div>
      </div>
    `;

    listEl.innerHTML = txs.map((r) => `
      <div class="history-card">
        <div class="history-top">
          <div>
            <span class="badge ${r.Tipe === "SETOR" ? "badge-green" : "badge-red"}">${escapeHtml(r.Tipe)}</span>
            <span class="history-date" style="margin-left:6px">${formatTanggalIndo(r.Tanggal)}</span>
          </div>
          <div class="history-amount ${r.Tipe === "SETOR" ? "text-green" : "text-danger"}">${formatRp(r.Nominal)}</div>
        </div>
        ${r.Keterangan ? `<div class="history-meta">${escapeHtml(r.Keterangan)}</div>` : ""}
      </div>
    `).join("");
  }

  openModal("modal-detail-pelanggan");
};

// ========================================================
// MODAL EDIT DATA LANGSUNG
// ========================================================
window.openEditModal = function(moduleName, recordId) {
  const container = document.getElementById("edit-fields-container");
  const titleEl = document.getElementById("edit-modal-title");
  state.editingContext = { moduleName, recordId };

  const customerOptions = state.pelanggan
    .map((p) => `<option value="${escapeHtml(p.ID_Pelanggan)}">${escapeHtml(p.Nama)}</option>`)
    .join("");

  if (moduleName === "omset") {
    const rec = state.omset.find((r) => r.ID_Omset === recordId);
    if (!rec) return;
    titleEl.textContent = "Edit Omset Harian";
    container.innerHTML = `
      <div class="form-group">
        <label>Tanggal</label>
        <input type="date" id="edit-tanggal" value="${escapeHtml(rec.Tanggal)}" required />
      </div>
      <div class="form-group">
        <label>Omset Tunai (Rp)</label>
        <input type="text" id="edit-tunai" class="rupiah-input" inputmode="numeric" value="${formatNumberOnly(rec.Omset_Tunai)}" required />
      </div>
      <div class="form-group">
        <label>Omset Saldo / Non-Tunai (Rp)</label>
        <input type="text" id="edit-saldo" class="rupiah-input" inputmode="numeric" value="${formatNumberOnly(rec.Omset_Saldo)}" required />
      </div>
      <div class="form-group">
        <label>Catatan</label>
        <input type="text" id="edit-catatan" value="${escapeHtml(rec.Catatan || "")}" />
      </div>
    `;
  } else if (moduleName === "belanja") {
    const rec = state.belanja.find((r) => r.ID_Belanja === recordId);
    if (!rec) return;
    titleEl.textContent = "Edit Belanja";
    container.innerHTML = `
      <div class="form-group">
        <label>Tanggal</label>
        <input type="date" id="edit-tanggal" value="${escapeHtml(rec.Tanggal)}" required />
      </div>
      <div class="form-group">
        <label>Jenis</label>
        <select id="edit-jenis" required>
          <option value="Kulakan" ${rec.Jenis === "Kulakan" ? "selected" : ""}>Kulakan</option>
          <option value="Operasional" ${rec.Jenis === "Operasional" ? "selected" : ""}>Operasional</option>
        </select>
      </div>
      <div class="form-group">
        <label>Supplier</label>
        <input type="text" id="edit-supplier" value="${escapeHtml(rec.Supplier || "")}" />
      </div>
      <div class="form-group">
        <label>Nominal (Rp)</label>
        <input type="text" id="edit-nominal" class="rupiah-input" inputmode="numeric" value="${formatNumberOnly(rec.Nominal)}" required />
      </div>
      <div class="form-group">
        <label>Sumber Dana</label>
        <select id="edit-sumber" required>
          <option value="Uang Laci" ${rec.Sumber_Dana === "Uang Laci" ? "selected" : ""}>Uang Laci</option>
          <option value="Uang Dalam" ${rec.Sumber_Dana === "Uang Dalam" ? "selected" : ""}>Uang Dalam</option>
          <option value="Campuran" ${rec.Sumber_Dana === "Campuran" ? "selected" : ""}>Campuran</option>
        </select>
      </div>
      <div class="form-group">
        <label>Keterangan</label>
        <textarea id="edit-keterangan" rows="2" required>${escapeHtml(rec.Keterangan || "")}</textarea>
      </div>
    `;
  } else if (moduleName === "hutang") {
    const rec = state.hutang.find((r) => r.ID_Hutang === recordId);
    if (!rec) return;
    titleEl.textContent = "Edit Transaksi Hutang";
    container.innerHTML = `
      <div class="form-group">
        <label>Pelanggan</label>
        <select id="edit-pelanggan" required>${customerOptions}</select>
      </div>
      <div class="form-group">
        <label>Tanggal</label>
        <input type="date" id="edit-tanggal" value="${escapeHtml(rec.Tanggal)}" required />
      </div>
      <div class="form-group">
        <label>Tipe</label>
        <select id="edit-tipe" required>
          <option value="TAMBAH" ${rec.Tipe === "TAMBAH" ? "selected" : ""}>TAMBAH</option>
          <option value="BAYAR" ${rec.Tipe === "BAYAR" ? "selected" : ""}>BAYAR</option>
        </select>
      </div>
      <div class="form-group">
        <label>Nominal (Rp)</label>
        <input type="text" id="edit-nominal" class="rupiah-input" inputmode="numeric" value="${formatNumberOnly(rec.Nominal)}" required />
      </div>
      <div class="form-group">
        <label>Keterangan</label>
        <input type="text" id="edit-keterangan" value="${escapeHtml(rec.Keterangan || "")}" />
      </div>
    `;
    document.getElementById("edit-pelanggan").value = rec.ID_Pelanggan;
  } else if (moduleName === "tabungan") {
    const rec = state.tabungan.find((r) => r.ID_Tabungan === recordId);
    if (!rec) return;
    titleEl.textContent = "Edit Mutasi Tabungan";
    container.innerHTML = `
      <div class="form-group">
        <label>Peserta</label>
        <select id="edit-pelanggan" required>${customerOptions}</select>
      </div>
      <div class="form-group">
        <label>Tanggal</label>
        <input type="date" id="edit-tanggal" value="${escapeHtml(rec.Tanggal)}" required />
      </div>
      <div class="form-group">
        <label>Tipe Mutasi</label>
        <select id="edit-tipe" required>
          <option value="SETOR" ${rec.Tipe === "SETOR" ? "selected" : ""}>SETOR</option>
          <option value="BELANJA_LEBARAN" ${rec.Tipe === "BELANJA_LEBARAN" ? "selected" : ""}>BELANJA_LEBARAN</option>
          <option value="TARIK_TUNAI" ${rec.Tipe === "TARIK_TUNAI" ? "selected" : ""}>TARIK_TUNAI</option>
        </select>
      </div>
      <div class="form-group">
        <label>Nominal (Rp)</label>
        <input type="text" id="edit-nominal" class="rupiah-input" inputmode="numeric" value="${formatNumberOnly(rec.Nominal)}" required />
      </div>
      <div class="form-group">
        <label>Keterangan</label>
        <input type="text" id="edit-keterangan" value="${escapeHtml(rec.Keterangan || "")}" />
      </div>
    `;
    document.getElementById("edit-pelanggan").value = rec.ID_Pelanggan;
  }

  openModal("modal-edit");
};

async function submitEditModal(e) {
  e.preventDefault();
  if (!state.editingContext) return;
  const { moduleName, recordId } = state.editingContext;
  const btn = e.target.querySelector("[data-submit-btn]");

  let action = "";
  let payload = {};

  if (moduleName === "omset") {
    action = "editOmset";
    payload = {
      ID_Omset: recordId,
      Tanggal: document.getElementById("edit-tanggal").value,
      Omset_Tunai: parseRupiah(document.getElementById("edit-tunai").value),
      Omset_Saldo: parseRupiah(document.getElementById("edit-saldo").value),
      Catatan: document.getElementById("edit-catatan").value.trim()
    };
  } else if (moduleName === "belanja") {
    action = "editBelanja";
    payload = {
      ID_Belanja: recordId,
      Tanggal: document.getElementById("edit-tanggal").value,
      Jenis: document.getElementById("edit-jenis").value,
      Supplier: document.getElementById("edit-supplier").value.trim(),
      Nominal: parseRupiah(document.getElementById("edit-nominal").value),
      Sumber_Dana: document.getElementById("edit-sumber").value,
      Keterangan: document.getElementById("edit-keterangan").value.trim()
    };
  } else if (moduleName === "hutang") {
    const sel = document.getElementById("edit-pelanggan");
    action = "editHutang";
    payload = {
      ID_Hutang: recordId,
      ID_Pelanggan: sel.value,
      Nama_Pelanggan: sel.options[sel.selectedIndex].text,
      Tanggal: document.getElementById("edit-tanggal").value,
      Tipe: document.getElementById("edit-tipe").value,
      Nominal: parseRupiah(document.getElementById("edit-nominal").value),
      Keterangan: document.getElementById("edit-keterangan").value.trim()
    };
  } else if (moduleName === "tabungan") {
    const sel = document.getElementById("edit-pelanggan");
    action = "editTabungan";
    payload = {
      ID_Tabungan: recordId,
      ID_Pelanggan: sel.value,
      Nama_Pelanggan: sel.options[sel.selectedIndex].text,
      Tanggal: document.getElementById("edit-tanggal").value,
      Tipe: document.getElementById("edit-tipe").value,
      Nominal: parseRupiah(document.getElementById("edit-nominal").value),
      Keterangan: document.getElementById("edit-keterangan").value.trim()
    };
  }

  try {
    const res = await postToApi(action, payload, btn, "Simpan Perubahan");
    closeModal("modal-edit");
    showToast(res.message);
    await loadAllData();
  } catch (err) {
    showToast(err.message, true);
  }
}

// ========================================================
// UI HELPERS & FORMATTERS
// ========================================================
function showPinScreen() {
  document.getElementById("pin-screen").classList.remove("hidden");
  document.getElementById("app-shell").classList.add("hidden");
}

function showAppShell() {
  document.getElementById("pin-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");
}

function switchTab(tabName) {
  document.querySelectorAll(".bottom-nav .nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tabName}`);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function openModal(id) {
  document.getElementById(id).classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id).classList.add("hidden");
}

function setButtonLoading(btn, isLoading, text) {
  if (!btn) return;
  btn.disabled = isLoading;
  btn.textContent = text;
}

function showToast(message, isError = false) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.toggle("toast-error", isError);
  toast.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add("hidden"), 3200);
}

function updateOmsetPreview() {
  const tunai = parseRupiah(document.getElementById("omset-tunai").value);
  const saldo = parseRupiah(document.getElementById("omset-saldo").value);
  document.getElementById("omset-total-preview").textContent = formatRp(tunai + saldo);
}

function formatRupiahInput(input) {
  const digits = input.value.replace(/\D/g, "");
  input.value = digits ? Number(digits).toLocaleString("id-ID") : "";
}

function parseRupiah(str) {
  const digits = String(str || "0").replace(/\D/g, "");
  return digits ? parseInt(digits, 10) : 0;
}

function formatNumberOnly(num) {
  const n = Number(num || 0);
  return n ? n.toLocaleString("id-ID") : "0";
}

function formatRp(num) {
  const n = Number(num || 0);
  const prefix = n < 0 ? "-Rp " : "Rp ";
  return prefix + Math.abs(Math.round(n)).toLocaleString("id-ID");
}

function getTodayYMD() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatTanggalIndo(ymd) {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd || "-";
  const [y, m, d] = ymd.split("-").map(Number);
  const bulan = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  return `${d} ${bulan[m - 1]} ${y}`;
}

function formatBulanIndo(ym) {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || "";
  const [y, m] = ym.split("-").map(Number);
  const bulan = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
  return `${bulan[m - 1]} ${y}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
